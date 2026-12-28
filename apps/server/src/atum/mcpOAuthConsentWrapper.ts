import { AuthMcpTokenError } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import { HttpServerRequest, HttpServerResponse } from "effect/http";
import * as HttpEffect from "effect/http/HttpEffect";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import {
  consentFingerprint,
  DESKTOP_CONNECTOR_UNRESPONSIVE_CODE,
  desktopConnectorUnresponsiveResponse,
  ForwardAdmissionError,
  forwardGrant,
  forwardGrantsFile,
  isDesktopConnectorUnresponsiveError,
  lookupAtumClient,
  serializeForwardGrant,
} from "../mcp/toolkits/atum/forwardAdmission.ts";

const AUTHORIZATION_CODE_TTL_MS = 10 * 60_000;
export const MAX_PENDING_OAUTH_CONSENTS = 1_024;

export function pruneAndCapPendingConsents<T extends { readonly expiresAtMs: number }>(
  current: ReadonlyMap<string, T>,
  nowMs: number,
  maxEntries = MAX_PENDING_OAUTH_CONSENTS,
): Map<string, T> {
  const next = new Map<string, T>();
  for (const [key, entry] of current) {
    if (entry.expiresAtMs > nowMs) {
      next.set(key, entry);
    }
  }
  while (next.size > maxEntries) {
    const oldestKey = next.keys().next().value;
    if (oldestKey === undefined) break;
    next.delete(oldestKey);
  }
  return next;
}

/**
 * Hook invoked by `EnvironmentAuth.issueMcpClientSession` during OAuth code exchange so
 * `wrapMcpOAuthForAtum` can verify owner consent AFTER upstream `McpOAuth.exchangeCode` validates
 * and spends the authorization code, attaching `nativeForwardConsent` to the issued session.
 */
export const AtumMcpExchangeConsentHook = Context.Reference<
  | (() => Effect.Effect<string | undefined, EnvironmentAuth.ServerAuthInvalidCredentialError>)
  | undefined
>("t3/atum/McpExchangeConsentHook", {
  defaultValue: () => undefined,
});

const checkConsent = <A, E>(
  request: HttpServerRequest.HttpServerRequest,
  phase: "oauth_approve" | "oauth_mint_code" | "oauth_exchange_code",
  check: () => Promise<A>,
  denied: E,
) =>
  Effect.tryPromise({
    try: check,
    catch: (error) =>
      isDesktopConnectorUnresponsiveError(error)
        ? error
        : new ForwardAdmissionError({ message: "Consent unavailable" }),
  }).pipe(
    Effect.catch((error) =>
      Effect.gen(function* () {
        const unavailable = isDesktopConnectorUnresponsiveError(error);
        if (unavailable) {
          yield* Effect.logWarning(DESKTOP_CONNECTOR_UNRESPONSIVE_CODE).pipe(
            Effect.annotateLogs({ phase, reason: error.causeReason, elapsedMs: error.elapsedMs }),
          );
        }
        yield* HttpEffect.appendPreResponseHandler((_request, response) =>
          Effect.succeed(
            unavailable
              ? desktopConnectorUnresponsiveResponse
              : HttpServerResponse.setStatus(response, 403),
          ),
        ).pipe(Effect.provideService(HttpServerRequest.HttpServerRequest, request));
        return yield* Effect.fail(denied);
      }),
    ),
  );

/**
 * Wraps upstream `McpOAuth.layer` to enforce Atum native forward-consent checks on OAuth
 * approval, code minting, and code exchange (including 503 `desktop_connector_unresponsive`
 * pre-response handling) while keeping `apps/server/src/auth/McpOAuth.ts` byte-identical to `v0.1.17`.
 */
export const wrapMcpOAuthForAtum = <E, R>(baseLayer: Layer.Layer<McpOAuth.McpOAuth, E, R>) =>
  Layer.effect(
    McpOAuth.McpOAuth,
    Effect.gen(function* () {
      const base = yield* McpOAuth.McpOAuth;
      const pendingConsents = yield* Ref.make(
        new Map<
          string,
          { readonly forwardConsent: string | undefined; readonly expiresAtMs: number }
        >(),
      );

      return McpOAuth.McpOAuth.of({
        ...base,
        approve: Effect.fn("McpOAuth.atum.approve")(function* (input) {
          const path = forwardGrantsFile;
          const { clientId, peerLink } = input.authorization.client;
          const forwardConsent =
            path && !peerLink
              ? yield* checkConsent(
                  input.request,
                  "oauth_approve",
                  async () =>
                    (await lookupAtumClient(path, clientId))
                      ? consentFingerprint(await forwardGrant(path, clientId))
                      : undefined,
                  new McpOAuth.McpOAuthPageError({
                    description: "Owner consent required. Reapprove this Mac.",
                  }),
                )
              : undefined;

          const redirectUrl = yield* base.approve(input);

          if (path && !peerLink) {
            // Never downgrade a known native client to ordinary OAuth if it disappears during approval.
            yield* checkConsent(
              input.request,
              "oauth_mint_code",
              async () => {
                if (forwardConsent === undefined) {
                  if (await lookupAtumClient(path, clientId)) throw new Error("Consent changed");
                  return;
                }
                const current = await forwardGrant(path, clientId);
                if (consentFingerprint(current) !== forwardConsent) {
                  throw new Error("Consent changed");
                }
              },
              new McpOAuth.McpOAuthPageError({
                description: "Owner consent changed. Reapprove this Mac.",
              }),
            );
          }

          const code = new URL(redirectUrl).searchParams.get("code");
          if (code !== null && forwardConsent !== undefined) {
            const now = yield* Clock.currentTimeMillis;
            yield* Ref.update(pendingConsents, (current) => {
              const next = pruneAndCapPendingConsents(current, now, MAX_PENDING_OAUTH_CONSENTS - 1);
              next.set(code, { forwardConsent, expiresAtMs: now + AUTHORIZATION_CODE_TTL_MS });
              return next;
            });
          }

          return redirectUrl;
        }),
        exchangeCode: Effect.fn("McpOAuth.atum.exchangeCode")(function* (input) {
          const code = input.token.code && Redacted.value(input.token.code);
          // Only read the binding here. Upstream rejects a malformed request without spending the
          // code, so dropping the binding now would let a valid retry mint a session that lost its
          // native consent. The hook below runs once upstream has spent the code.
          const nowForExchange = yield* Clock.currentTimeMillis;
          const pending = code ? (yield* Ref.get(pendingConsents)).get(code) : undefined;

          const path = forwardGrantsFile;
          const clientId = input.token.client_id;
          const consentHook =
            path && pending?.forwardConsent && clientId
              ? () =>
                  Ref.update(pendingConsents, (current) => {
                    const next = pruneAndCapPendingConsents(current, nowForExchange);
                    if (code) next.delete(code);
                    return next;
                  }).pipe(
                    Effect.andThen(
                      checkConsent(
                        input.request,
                        "oauth_exchange_code",
                        async () => {
                          const current = await forwardGrant(path, clientId);
                          if (consentFingerprint(current) !== pending.forwardConsent) {
                            throw new Error("Consent changed");
                          }
                          return serializeForwardGrant(current);
                        },
                        new EnvironmentAuth.ServerAuthInvalidCredentialError({}),
                      ),
                    ),
                  )
              : undefined;

          return yield* base.exchangeCode(input).pipe(
            Effect.provideService(AtumMcpExchangeConsentHook, consentHook),
            Effect.mapError((error) => (error instanceof AuthMcpTokenError ? error : error)),
          );
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));

/**
 * Wraps upstream `McpOAuth.layerMcpClientAuthenticator` so authenticated MCP clients retain
 * their persisted `nativeForwardConsent` on `McpInvocationScope.client`, keeping
 * `apps/server/src/auth/McpOAuth.ts` byte-identical to `v0.1.17`.
 */
export const layerAtumMcpClientAuthenticator = Layer.effect(
  McpHttpServer.McpClientAuthenticator,
  Effect.gen(function* () {
    const base = yield* McpHttpServer.McpClientAuthenticator;
    const environmentAuth = yield* EnvironmentAuth.EnvironmentAuth;
    return McpHttpServer.McpClientAuthenticator.of({
      authenticate: Effect.fn("McpHttpServer.AtumMcpClientAuthenticator.authenticate")(
        function* (request) {
          const scope = yield* base.authenticate(request);
          if (scope === undefined || scope.client === undefined) return scope;
          const existingConsent = (
            scope.client as { readonly nativeForwardConsent?: string | undefined }
          ).nativeForwardConsent;
          if (existingConsent !== undefined) return scope;
          const authed = yield* environmentAuth
            .authenticateMcpClient(request)
            .pipe(Effect.orElseSucceed(() => undefined));
          const authedConsent = (
            authed as { readonly nativeForwardConsent?: string | undefined } | undefined
          )?.nativeForwardConsent;
          if (authedConsent === undefined) return scope;
          return {
            ...scope,
            client: {
              ...scope.client,
              nativeForwardConsent: authedConsent,
            },
          };
        },
      ),
    });
  }),
).pipe(Layer.provide(McpOAuth.layerMcpClientAuthenticator));
