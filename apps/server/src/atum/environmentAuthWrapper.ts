import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  authScopeResponse,
  AuthSessionId,
  type AuthEnvironmentScope,
  type AuthSessionState,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { workServiceGrants } from "./workServiceTrust.ts";
import { isMainSubject, isWorkService, mainSubject } from "./workService.ts";
import { isValidDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import { isLocalLoopbackHost } from "@t3tools/shared/hostClassification";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Mac from "effect/crypto/Mac";
import * as Option from "effect/Option";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as EnvironmentAuthPolicy from "../auth/EnvironmentAuthPolicy.ts";
import * as PairingGrantStore from "../auth/PairingGrantStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ManagedLimits from "../policy/managedLimits.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import { MCP_APPROVAL_SUBJECT_PREFIX } from "../persistence/AuthPairingLinks.ts";
import { requestUrl } from "../requestUrl.ts";
import { getActiveCompanyMode } from "./company/companyMode.ts";
import {
  isCompanyDisallowedRemoteSubject,
  isCompanyLocalLoopbackHttpRequest,
} from "./company/companyRemoteSurface.ts";
import * as DesktopPeerAuthority from "./desktopPeer/authority.ts";
import { fenceRequest } from "./desktopPeer/gate.ts";
import {
  DESKTOP_PEER_PAIRING_SUBJECT,
  DesktopPeerUnavailableError,
  type DesktopPeerAction,
} from "./desktopPeer/protocol.ts";
import {
  AtumForceRenewableSession,
  AtumPendingDesktopPeerGrantId,
  AtumPendingNativeForwardConsent,
  AtumVerifiedConsent,
  DesktopPeerSessionManager,
  wrapSessionStoreForAtum,
  type AuthClientMetadataWithConsent,
} from "./desktopPeer/sessionStoreWrapper.ts";
import { RELAY_BINDING_PATH } from "./relayBindingProtocol.ts";
import { isDirectLoopbackRequest } from "./directLoopback.ts";
import { AtumMcpExchangeConsentHook } from "./mcpOAuthConsentWrapper.ts";

/** Direct loopback Desktop Main principal authenticated via desktopBootstrapToken/Secret. */
export const DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT = "desktop-bootstrap-loopback";
const DESKTOP_BOOTSTRAP_LOOPBACK_SESSION_ID = AuthSessionId.make("desktop-bootstrap-loopback");
const DESKTOP_BOOTSTRAP_LOOPBACK_SCOPES: ReadonlyArray<AuthEnvironmentScope> = [
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  AuthAccessReadScope,
];

/** Exact HTTP control route for the local personal-agent bridge (Contract C3). */
export const PERSONAL_AGENT_CONTROL_PATH = "/api/atum/personal-agent" as const;

export const isPersonalAgentControlRoute = (
  request: HttpServerRequest.HttpServerRequest,
): boolean => {
  if (request.method !== "POST") return false;
  const url = requestUrl(request);
  if (Option.isNone(url)) return false;
  return url.value.pathname === PERSONAL_AGENT_CONTROL_PATH && !url.value.search;
};

const RENEWABLE_SESSION_WINDOW = Duration.days(30);

/**
 * Company sockets represent the local host. A loopback address alone cannot establish
 * that provenance for a paired device, a CLI-issued token or an unfamiliar subject.
 */
export const isCompanyHostSessionSubject = (subject: string): boolean =>
  subject === "desktop-bootstrap" ||
  subject === DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT ||
  subject === EnvironmentAuth.INTERNAL_ADMINISTRATIVE_BOOTSTRAP_SUBJECT ||
  subject === "reusable-dev-token" ||
  subject === "reusable-dev-token-child";

const utf8Encoder = new TextEncoder();

const isLoopbackDesktopBootstrapAllowedHttpRoute = (
  request: HttpServerRequest.HttpServerRequest,
): boolean => {
  const url = requestUrl(request);
  if (Option.isNone(url)) return false;
  if (url.value.pathname === RELAY_BINDING_PATH && !url.value.search) {
    return request.method === "GET" || request.method === "POST";
  }
  if (request.method !== "GET") return false;
  return (
    url.value.pathname === "/api/connect/link-state" || url.value.pathname === "/api/auth/sessions"
  );
};

const parseBearerHeader = (request: HttpServerRequest.HttpServerRequest): string | null => {
  const header = request.headers.authorization;
  if (typeof header !== "string") return null;
  const match = /^Bearer\s+(.+)$/iu.exec(header.trim());
  return match?.[1]?.trim() || null;
};

const hasDpopHeader = (request: HttpServerRequest.HttpServerRequest): boolean => {
  const header = request.headers.authorization;
  return typeof header === "string" && /^DPoP\s+/iu.test(header.trim());
};

/** Wraps EnvironmentAuth with loopback bootstrap, Desktop peer gating, company mode, and MCP consent. */
export const wrapEnvironmentAuthForAtum = <E, R>(
  _baseLayer?: Layer.Layer<EnvironmentAuth.EnvironmentAuth, E, R>,
) => {
  const sessionStoreWrapped = wrapSessionStoreForAtum(SessionStore.layer);
  const makeAuth = Effect.gen(function* () {
    const grants = yield* PairingGrantStore.PairingGrantStore;
    if ((yield* getActiveCompanyMode) === null) {
      const { baseDir } = yield* ServerConfig.ServerConfig;
      const env = yield* HostProcess.Environment;
      if (!isWorkService(baseDir, env)) return yield* EnvironmentAuth.make;
      return yield* EnvironmentAuth.make.pipe(
        Effect.provideService(
          PairingGrantStore.PairingGrantStore,
          yield* workServiceGrants(grants, baseDir, env),
        ),
      );
    }
    // Check the actual consumed subject, including grants issued after startup cleanup.
    // A loopback address alone does not authorize a remote pairing grant.
    return yield* EnvironmentAuth.make.pipe(
      Effect.provideService(PairingGrantStore.PairingGrantStore, {
        ...grants,
        consume: (credential, input) =>
          grants.consume(credential, input).pipe(
            Effect.filterOrFail(
              (grant) => !isCompanyDisallowedRemoteSubject(grant.subject),
              () => new PairingGrantStore.UnavailableBootstrapCredentialError({}),
            ),
          ),
      }),
    );
  });
  const authBaseLayer = Layer.effect(EnvironmentAuth.EnvironmentAuth, makeAuth).pipe(
    Layer.provideMerge(PairingGrantStore.layer),
    Layer.provideMerge(sessionStoreWrapped),
    Layer.provideMerge(EnvironmentAuthPolicy.layer),
  );

  return Layer.effectContext(
    Effect.gen(function* () {
      const base = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const pairingLinks = yield* PairingGrantStore.PairingGrantStore;
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const desktopPeers = yield* DesktopPeerAuthority.DesktopPeerAuthority;
      const mac = yield* Mac.Mac;
      const config = yield* ServerConfig.ServerConfig;
      const managedPolicy = yield* ManagedPolicy.ManagedPolicy;
      const companyModeActive = yield* getActiveCompanyMode;

      const isValidLoopbackDesktopBootstrap = (
        request: HttpServerRequest.HttpServerRequest,
        presentedToken: string,
      ): Effect.Effect<boolean> => {
        if (!isDirectLoopbackRequest(request) || presentedToken.length === 0) {
          return Effect.succeed(false);
        }
        const secret = config.desktopBootstrapSecret;
        if (secret !== undefined) {
          return Clock.currentTimeMillis.pipe(
            Effect.flatMap((nowMs) =>
              isValidDesktopBootstrapToken(secret, presentedToken, nowMs).pipe(
                Effect.provideService(Mac.Mac, mac),
              ),
            ),
          );
        }
        const staticToken = config.desktopBootstrapToken;
        if (staticToken === undefined || staticToken.length === 0) {
          return Effect.succeed(false);
        }
        return Effect.succeed(
          Mac.timingSafeEqual(utf8Encoder.encode(staticToken), utf8Encoder.encode(presentedToken)),
        );
      };

      const tryLoopbackBootstrap = (
        request: HttpServerRequest.HttpServerRequest,
        allowed: boolean,
        error: EnvironmentAuth.ServerAuthInvalidCredentialError,
      ): Effect.Effect<
        EnvironmentAuth.AuthenticatedSession,
        EnvironmentAuth.ServerAuthInvalidCredentialError
      > => {
        if (!allowed || hasDpopHeader(request)) return Effect.fail(error);
        const token = parseBearerHeader(request);
        if (token === null) return Effect.fail(error);
        return isValidLoopbackDesktopBootstrap(request, token).pipe(
          Effect.flatMap((matched) =>
            matched
              ? Effect.succeed<EnvironmentAuth.AuthenticatedSession>({
                  sessionId: DESKTOP_BOOTSTRAP_LOOPBACK_SESSION_ID,
                  subject: DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT,
                  method: "bearer-access-token",
                  scopes: DESKTOP_BOOTSTRAP_LOOPBACK_SCOPES,
                })
              : Effect.fail(error),
          ),
        );
      };

      const requireDesktopPeer = Effect.fnUntraced(function* (
        ref: DesktopPeerAuthority.DesktopPeerRef,
        action: DesktopPeerAction,
      ) {
        const admission = yield* desktopPeerSessions.admitDesktopPeer(ref, action);
        switch (admission.status) {
          case "current":
            return;
          case "revoked":
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: `Desktop peer access was removed (${admission.reason}).`,
              credentialFailureReason: "session_revoked",
            });
          case "denied":
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "This Mac's Desktop does not let this peer in.",
            });
          case "unavailable":
            return yield* new EnvironmentAuth.ServerAuthSessionCredentialValidationError({
              cause: new DesktopPeerUnavailableError({}),
            });
        }
      });

      const gateDesktopPeer = Effect.fnUntraced(function* <
        S extends EnvironmentAuth.AuthenticatedSession,
      >(session: S, request: HttpServerRequest.HttpServerRequest, action: "http" | "ws") {
        if (session.subject !== DESKTOP_PEER_PAIRING_SUBJECT) return session;
        const ref = { sessionId: session.sessionId };
        yield* requireDesktopPeer(ref, action);
        yield* fenceRequest(request, (next) => desktopPeerSessions.admitDesktopPeer(ref, next));
        return session;
      });

      const admitDesktopPeerGrant = Effect.fnUntraced(function* (credential: string) {
        const grantId = yield* desktopPeers
          .grantOfCredential(credential)
          .pipe(
            Effect.mapError(
              (cause) =>
                new EnvironmentAuth.ServerAuthBootstrapCredentialValidationError({ cause }),
            ),
          );
        if (grantId !== undefined) yield* requireDesktopPeer({ grantId }, "redeem");
        return grantId;
      });

      const assertCompanySessionAllowed = (
        session: EnvironmentAuth.AuthenticatedSession,
      ): Effect.Effect<
        EnvironmentAuth.AuthenticatedSession,
        EnvironmentAuth.ServerAuthInvalidCredentialError
      > => {
        if (companyModeActive === null) return Effect.succeed(session);
        if (isCompanyDisallowedRemoteSubject(session.subject)) {
          return Effect.fail(
            new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "Remote client sessions are not accepted in company mode.",
            }),
          );
        }
        return Effect.succeed(session);
      };

      const localService = isWorkService(config.baseDir, yield* HostProcess.Environment);
      if (localService) {
        // A trial can restore an older database, including credentials revoked since backup.
        // All clients must obtain a fresh session, including trusted proof keys.
        yield* sessions.revokeAllExcept(DESKTOP_BOOTSTRAP_LOOPBACK_SESSION_ID);
      }

      // Startup cleanup: revoke disallowed remote clients in company mode and unbound desktop peers.
      if (companyModeActive !== null) {
        const activeSessions = (yield* sessions.listActive()).filter(
          (session) =>
            isCompanyDisallowedRemoteSubject(session.subject) ||
            (session.client.ipAddress !== undefined &&
              !isLocalLoopbackHost(session.client.ipAddress)) ||
            session.subject === "one-time-token" ||
            session.subject === EnvironmentAuth.CLOUD_CONNECT_SUBJECT,
        );
        const activeLinks = (yield* pairingLinks.listActive()).filter(
          (link) =>
            isCompanyDisallowedRemoteSubject(link.subject) ||
            link.subject === "one-time-token" ||
            link.subject === EnvironmentAuth.CLOUD_CONNECT_SUBJECT ||
            link.subject.startsWith(MCP_APPROVAL_SUBJECT_PREFIX),
        );
        yield* Effect.forEach(activeSessions, (s) => sessions.revoke(s.sessionId), {
          discard: true,
        });
        yield* Effect.forEach(activeLinks, (l) => pairingLinks.revoke(l.id), { discard: true });
        yield* pairingLinks.revokeConnectDevicesExcept(null).pipe(Effect.ignore);
      }

      const unboundPeers = yield* desktopPeerSessions.revokeUnboundDesktopPeers({
        all: companyModeActive !== null || managedPolicy.document !== undefined,
      });
      if (unboundPeers > 0) {
        yield* Effect.logInfo("Ended desktop peer sessions without a verified binding.", {
          sessions: unboundPeers,
        });
      }

      const wrapped = EnvironmentAuth.EnvironmentAuth.of({
        ...base,
        getSessionState: Effect.fn("EnvironmentAuth.atum.getSessionState")(function* (request) {
          const descriptor = yield* base.getDescriptor();
          if (companyModeActive !== null && !isCompanyLocalLoopbackHttpRequest(request)) {
            return { authenticated: false, auth: descriptor } satisfies AuthSessionState;
          }
          const sessionOpt = yield* base.authenticateHttpRequest(request).pipe(
            Effect.flatMap((session) =>
              (isMainSubject(session.subject)
                ? Effect.fail(new EnvironmentAuth.ServerAuthInvalidCredentialError({}))
                : assertCompanySessionAllowed(session)
              ).pipe(Effect.andThen(gateDesktopPeer(session, request, "http"))),
            ),
            Effect.asSome,
            Effect.catchIf(EnvironmentAuth.isServerAuthCredentialError, () => Effect.succeedNone),
          );
          if (Option.isNone(sessionOpt)) {
            return { authenticated: false, auth: descriptor } satisfies AuthSessionState;
          }
          const session = sessionOpt.value;
          return {
            authenticated: true,
            auth: descriptor,
            ...authScopeResponse(session.scopes),
            sessionMethod: session.method,
            sessionId: session.sessionId,
            ...(session.expiresAt ? { expiresAt: DateTime.toUtc(session.expiresAt) } : {}),
          } satisfies AuthSessionState;
        }),
        authenticateHttpRequest: Effect.fn("EnvironmentAuth.atum.authenticateHttpRequest")(
          function* (request) {
            if (companyModeActive !== null && !isCompanyLocalLoopbackHttpRequest(request)) {
              return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
                diagnostic: "Remote native sessions are not accepted in company mode.",
              });
            }
            const parsedUrl = requestUrl(request);
            const isPersonalAgentPath =
              Option.isSome(parsedUrl) && parsedUrl.value.pathname === PERSONAL_AGENT_CONTROL_PATH;
            if (isPersonalAgentControlRoute(request)) {
              if (
                !localService ||
                companyModeActive !== null ||
                !isDirectLoopbackRequest(request)
              ) {
                return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({});
              }
              const session = yield* base.authenticateHttpRequest(request);
              if (
                session.method !== "bearer-access-token" ||
                session.subject !== mainSubject(config.baseDir) ||
                session.scopes.length !== 1 ||
                session.scopes[0] !== AuthOrchestrationOperateScope
              ) {
                return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({});
              }
              return session;
            }
            if (isPersonalAgentPath) {
              return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({});
            }
            const allowLoopback = isLoopbackDesktopBootstrapAllowedHttpRoute(request);
            const session = yield* base.authenticateHttpRequest(request).pipe(
              Effect.catchTags({
                ServerAuthInvalidCredentialError: (error) =>
                  tryLoopbackBootstrap(request, allowLoopback, error),
              }),
            );
            if (
              isMainSubject(session.subject) ||
              (session.subject === DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT &&
                session.sessionId !== DESKTOP_BOOTSTRAP_LOOPBACK_SESSION_ID)
            ) {
              if (
                !localService ||
                companyModeActive !== null ||
                !allowLoopback ||
                !isDirectLoopbackRequest(request) ||
                session.method !== "bearer-access-token" ||
                session.subject !== mainSubject(config.baseDir) ||
                session.scopes.length !== DESKTOP_BOOTSTRAP_LOOPBACK_SCOPES.length ||
                !DESKTOP_BOOTSTRAP_LOOPBACK_SCOPES.every((scope) => session.scopes.includes(scope))
              ) {
                return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({});
              }
              return { ...session, subject: DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT };
            }
            yield* assertCompanySessionAllowed(session);
            return yield* gateDesktopPeer(session, request, "http");
          },
        ),
        authenticateWebSocketUpgrade: Effect.fn(
          "EnvironmentAuth.atum.authenticateWebSocketUpgrade",
        )(function* (request, use) {
          if (companyModeActive !== null && !isCompanyLocalLoopbackHttpRequest(request)) {
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "Remote WebSocket sessions are not accepted in company mode.",
            });
          }
          const allowLoopback = use === "rpc";
          const session = yield* base.authenticateWebSocketUpgrade(request, use).pipe(
            Effect.catchTags({
              ServerAuthInvalidCredentialError: (error) =>
                tryLoopbackBootstrap(request, allowLoopback, error),
            }),
          );
          if (isMainSubject(session.subject))
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({});
          if (companyModeActive !== null && !isCompanyHostSessionSubject(session.subject)) {
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "Remote client WebSocket sessions are not accepted in company mode.",
            });
          }
          return yield* gateDesktopPeer(session, request, "ws");
        }),
        createBrowserSession: Effect.fn("EnvironmentAuth.atum.createBrowserSession")(
          function* (credential, requestMetadata, previousSessionToken) {
            if (
              companyModeActive !== null &&
              requestMetadata.ipAddress !== undefined &&
              !isLocalLoopbackHost(requestMetadata.ipAddress)
            ) {
              return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
                diagnostic: "Remote client sessions cannot be minted in company mode.",
              });
            }
            const desktopPeerGrantId = yield* admitDesktopPeerGrant(credential);
            if (companyModeActive !== null && desktopPeerGrantId !== undefined) {
              return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
                diagnostic: "Remote client sessions cannot be minted in company mode.",
              });
            }
            return yield* base
              .createBrowserSession(credential, requestMetadata, previousSessionToken)
              .pipe(Effect.provideService(AtumPendingDesktopPeerGrantId, desktopPeerGrantId));
          },
        ),
        exchangeBootstrapCredentialForAccessToken: Effect.fn(
          "EnvironmentAuth.atum.exchangeBootstrapCredentialForAccessToken",
        )(function* (credential, requestedScopes, requestMetadata, input) {
          if (
            companyModeActive !== null &&
            requestMetadata.ipAddress !== undefined &&
            !isLocalLoopbackHost(requestMetadata.ipAddress)
          ) {
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "Remote client sessions cannot be minted in company mode.",
            });
          }
          const desktopPeerGrantId = yield* admitDesktopPeerGrant(credential);
          if (companyModeActive !== null && desktopPeerGrantId !== undefined) {
            return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
              diagnostic: "Remote client sessions cannot be minted in company mode.",
            });
          }
          const forceRenewable =
            desktopPeerGrantId !== undefined && input?.proofKeyThumbprint !== undefined;
          if (forceRenewable && input?.consumeProof !== undefined) {
            yield* input.consumeProof;
          }
          return yield* base
            .exchangeBootstrapCredentialForAccessToken(
              credential,
              requestedScopes,
              requestMetadata,
              input,
            )
            .pipe(
              Effect.provideService(AtumPendingDesktopPeerGrantId, desktopPeerGrantId),
              Effect.provideService(
                AtumForceRenewableSession,
                forceRenewable ? RENEWABLE_SESSION_WINDOW : undefined,
              ),
            );
        }),
        createPairingLink: (input) =>
          input?.purpose !== "startup" && companyModeActive !== null
            ? ManagedLimits.refuseRemoteClients(
                managedPolicy,
                "so this server cannot create pairing links",
              )
            : base.createPairingLink(input),
        issueConnectCredential: (input) =>
          companyModeActive !== null
            ? ManagedLimits.refuseRemoteClients(
                managedPolicy,
                "so this server cannot issue T3 Connect client credentials in company mode",
              )
            : base.issueConnectCredential(
                localService ? { ...input, requireApproval: true } : input,
              ),
        approveConnectDevice: Effect.fn("EnvironmentAuth.atum.approveConnectDevice")(
          function* (pairingLinkId) {
            return companyModeActive !== null
              ? false
              : yield* base.approveConnectDevice(pairingLinkId);
          },
        ),
        authenticateMcpClient: Effect.fn("EnvironmentAuth.atum.authenticateMcpClient")(
          function* (request) {
            if (companyModeActive !== null) {
              return yield* new EnvironmentAuth.ServerAuthInvalidCredentialError({
                diagnostic: "MCP client sessions are not served in company mode.",
              });
            }
            const capture: { value?: string } = {};
            const client = yield* base
              .authenticateMcpClient(request)
              .pipe(Effect.provideService(AtumVerifiedConsent, capture));
            const consent = capture.value;
            return consent
              ? ({
                  ...client,
                  nativeForwardConsent: consent,
                } as typeof client & { readonly nativeForwardConsent: string })
              : client;
          },
        ),
        issueMcpClientSession: Effect.fn("EnvironmentAuth.atum.issueMcpClientSession")(
          function* (input) {
            const consentHook = yield* AtumMcpExchangeConsentHook;
            const hookConsent = consentHook === undefined ? undefined : yield* consentHook();
            const nativeForwardConsent =
              (input.client as AuthClientMetadataWithConsent).nativeForwardConsent ?? hookConsent;
            return yield* base
              .issueMcpClientSession(input)
              .pipe(Effect.provideService(AtumPendingNativeForwardConsent, nativeForwardConsent));
          },
        ),
        consumeMcpApprovalCode: Effect.fn("EnvironmentAuth.atum.consumeMcpApprovalCode")(function* (
          code,
          access,
          peerLink = false,
        ) {
          if (companyModeActive !== null) {
            return yield* new EnvironmentAuth.ServerAuthMcpApprovalCodeError({
              reason: "unknown_or_used",
            });
          }
          const peerGrantId = yield* desktopPeers
            .grantOfCredential(code.trim())
            .pipe(
              Effect.mapError(
                (cause) =>
                  new EnvironmentAuth.ServerAuthBootstrapCredentialValidationError({ cause }),
              ),
            );
          if (peerGrantId !== undefined) {
            return yield* new EnvironmentAuth.ServerAuthMcpApprovalCodeError({
              reason: "unknown_or_used",
            });
          }
          return yield* base.consumeMcpApprovalCode(code, access, peerLink);
        }),
      });

      // Only export the replacement. Re-exporting the entire ambient context also shadows
      // unrelated services (including the HTTP client supplied by the transport).
      return Context.make(EnvironmentAuth.EnvironmentAuth, wrapped);
    }),
  ).pipe(Layer.provideMerge(authBaseLayer));
};
