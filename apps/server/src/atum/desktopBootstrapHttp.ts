import {
  AuthAccessReadScope,
  AuthClientSession,
  EnvironmentAuthenticatedAuth,
  EnvironmentAuthenticatedPrincipal,
  authScopeRequiredResponse,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import { HttpRouter, HttpServerRequest, HttpServerResponse } from "effect/http";

import { DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT } from "./environmentAuthWrapper.ts";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import { requestUrl } from "../requestUrl.ts";
import { CurrentDesktopPeerSession } from "./desktopPeer/gate.ts";
import { DESKTOP_PEER_PAIRING_SUBJECT } from "./desktopPeer/protocol.ts";

const DESKTOP_BOOTSTRAP_LOOPBACK_ALLOWED_HTTP_ROUTES: ReadonlySet<string> = new Set([
  "GET /api/connect/link-state",
  "GET /api/auth/sessions",
]);

const AuthClientSessionListResult = Schema.Struct({
  sessions: Schema.Array(AuthClientSession),
});

const encodeAuthClientSessionList = Schema.encodeEffect(AuthClientSessionListResult);

/**
 * Wraps upstream `EnvironmentAuthenticatedAuth` with Atum's desktop loopback
 * route allowlist and `CurrentDesktopPeerSession` binding so `auth/http.ts`
 * stays untouched upstream.
 */
export function wrapAuthenticatedAuthForAtum<E, R>(
  baseLayer: Layer.Layer<EnvironmentAuthenticatedAuth, E, R>,
): Layer.Layer<EnvironmentAuthenticatedAuth, E, R> {
  return Layer.effect(
    EnvironmentAuthenticatedAuth,
    Effect.gen(function* () {
      const baseMiddleware = yield* EnvironmentAuthenticatedAuth;
      return ((httpEffect, info) => {
        const guardedEffect = Effect.gen(function* () {
          const request = yield* HttpServerRequest.HttpServerRequest;
          const principal = yield* EnvironmentAuthenticatedPrincipal;
          if (principal.subject === DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT) {
            const pathname = Option.match(requestUrl(request), {
              onNone: () => "",
              onSome: (url) => url.pathname,
            });
            if (
              !DESKTOP_BOOTSTRAP_LOOPBACK_ALLOWED_HTTP_ROUTES.has(`${request.method} ${pathname}`)
            ) {
              return yield* AuthHttp.failEnvironmentAuthInvalid("invalid_credential");
            }
          }
          return yield* httpEffect.pipe(
            Effect.provideService(
              CurrentDesktopPeerSession,
              principal.subject === DESKTOP_PEER_PAIRING_SUBJECT ? principal.sessionId : undefined,
            ),
          );
        });
        // oxlint-disable-next-line effecttsgo/unsafe-effect-type-assertion -- HttpApiMiddleware models inner errors with a phantom `unhandled` channel handled by baseMiddleware.
        return baseMiddleware(guardedEffect as typeof httpEffect, info);
      }) as EnvironmentAuthenticatedAuth["Service"];
    }),
  ).pipe(Layer.provide(baseLayer));
}

/**
 * Standalone `GET /api/auth/sessions` route used by Desktop Main via loopback
 * bootstrap auth (or any authenticated caller with `AuthAccessReadScope`),
 * keeping `packages/contracts/src/environmentHttp.ts` and `apps/server/src/auth/http.ts`
 * untouched upstream.
 */
export const layerAuthSessionsRoute = Layer.unwrap(
  Effect.gen(function* () {
    const serverAuth = yield* EnvironmentAuth.EnvironmentAuth;
    return HttpRouter.add(
      "GET",
      "/api/auth/sessions",
      Effect.gen(function* () {
        const request = yield* HttpServerRequest.HttpServerRequest;
        const authResult = yield* serverAuth.authenticateHttpRequest(request).pipe(Effect.result);
        if (authResult._tag === "Failure") {
          const error = authResult.failure;
          if (EnvironmentAuth.isServerAuthCredentialError(error)) {
            const usesDpop =
              (request.originalUrl.startsWith("/oauth/token") &&
                request.headers.dpop !== undefined) ||
              /^DPoP /i.test(request.headers.authorization ?? "");
            return HttpServerResponse.jsonUnsafe(
              {
                code: "auth_invalid",
                reason: EnvironmentAuth.serverAuthCredentialReason(error),
              },
              {
                status: 401,
                headers: usesDpop ? { "www-authenticate": "DPoP" } : undefined,
              },
            );
          }
          return HttpServerResponse.jsonUnsafe(
            { code: "internal_error", reason: "internal_error" },
            { status: 500 },
          );
        }

        const session = authResult.success;
        const scopes = new Set(session.scopes);
        if (!scopes.has(AuthAccessReadScope)) {
          return HttpServerResponse.jsonUnsafe(authScopeRequiredResponse(AuthAccessReadScope), {
            status: 403,
          });
        }

        const listedResult = yield* serverAuth
          .listClientSessions(session.sessionId)
          .pipe(Effect.result);
        if (listedResult._tag === "Failure") {
          return HttpServerResponse.jsonUnsafe(
            { code: "internal_error", reason: "internal_error" },
            { status: 500 },
          );
        }

        const encoded = yield* encodeAuthClientSessionList({
          sessions: listedResult.success,
        }).pipe(Effect.orDie);
        return HttpServerResponse.jsonUnsafe(encoded, { status: 200 });
      }),
    );
  }),
);
