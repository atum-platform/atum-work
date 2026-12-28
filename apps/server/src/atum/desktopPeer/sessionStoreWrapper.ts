import type { AuthSessionId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import type * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";
import * as Stream from "effect/Stream";

import * as SessionStore from "../../auth/SessionStore.ts";
import * as AuthSessions from "../../persistence/AuthSessions.ts";
import * as DesktopPeerAuthority from "./authority.ts";
import {
  DESKTOP_PEER_PAIRING_SUBJECT,
  DesktopPeerUnavailableError,
  type DesktopPeerAction,
  type DesktopPeerRevocation,
} from "./protocol.ts";

/**
 * Carries an optional `desktopPeerGrantId` into `SessionStore.issue` so the new session row and
 * desktop peer grant binding commit in the same SQLite transaction (and roll back together on
 * failure), while keeping upstream `SessionStore.ts` untouched.
 */
export const AtumPendingDesktopPeerGrantId = Context.Reference<string | undefined>(
  "t3/atum/desktopPeer/PendingDesktopPeerGrantId",
  { defaultValue: () => undefined },
);

/**
 * Carries an optional `nativeForwardConsent` snapshot into `AuthSessionRepository.create` so
 * upstream `SessionStore.ts` does not need to thread it through `CreateAuthSessionInput`.
 */
export const AtumPendingNativeForwardConsent = Context.Reference<string | undefined>(
  "t3/atum/desktopPeer/PendingNativeForwardConsent",
  { defaultValue: () => undefined },
);

/**
 * Forces a renewable sliding TTL window on `SessionStore.issue` for Desktop Peer DPoP exchanges
 * while keeping upstream `EnvironmentAuth.ts` untouched.
 */
export const AtumForceRenewableSession = Context.Reference<Duration.Input | undefined>(
  "t3/atum/desktopPeer/ForceRenewableSession",
  { defaultValue: () => undefined },
);

export class DesktopPeerSessionManager extends Context.Service<
  DesktopPeerSessionManager,
  {
    readonly admitDesktopPeer: (
      ref: DesktopPeerAuthority.DesktopPeerRef,
      action: DesktopPeerAction,
    ) => Effect.Effect<DesktopPeerAuthority.DesktopPeerRefAdmission>;
    readonly revokeUnboundDesktopPeers: (input: {
      readonly all: boolean;
    }) => Effect.Effect<number, SqlError>;
    readonly endDesktopPeers: (notice: DesktopPeerRevocation) => Effect.Effect<void, SqlError>;
    readonly reconcileDesktopPeers: Effect.Effect<void>;
    readonly markDesktopPeerThreads: DesktopPeerAuthority.DesktopPeerAuthority["Service"]["markThreads"];
  }
>()("t3/atum/desktopPeer/DesktopPeerSessionManager") {}

export type AuthClientMetadataWithConsent<T extends object = object> = T & {
  readonly nativeForwardConsent?: string | undefined;
};

const readNativeForwardConsentFromClient = (client: unknown): string | undefined => {
  if (typeof client !== "object" || client === null) return undefined;
  const value = (client as { readonly nativeForwardConsent?: unknown }).nativeForwardConsent;
  return typeof value === "string" ? value : undefined;
};

const withNativeForwardConsentRepository = <E, R>(
  baseLayer: Layer.Layer<AuthSessions.AuthSessionRepository, E, R>,
) =>
  Layer.effect(
    AuthSessions.AuthSessionRepository,
    Effect.gen(function* () {
      const repo = yield* AuthSessions.AuthSessionRepository;
      const sql = yield* SqlClient.SqlClient;
      const persistConsent = (sessionId: AuthSessionId, consent: string | undefined) =>
        consent === undefined
          ? Effect.void
          : sql`
              UPDATE auth_sessions
              SET native_forward_consent = ${consent}
              WHERE session_id = ${sessionId}
            `.pipe(Effect.asVoid, Effect.orDie);
      const readConsent = (sessionId: AuthSessionId) =>
        sql<{ readonly nativeForwardConsent: string | null }>`
          SELECT native_forward_consent AS nativeForwardConsent
          FROM auth_sessions
          WHERE session_id = ${sessionId}
          LIMIT 1
        `.pipe(
          Effect.map((rows) => rows[0]?.nativeForwardConsent ?? undefined),
          Effect.orElseSucceed(() => undefined),
        );
      return AuthSessions.AuthSessionRepository.of({
        ...repo,
        create: (input) =>
          Effect.gen(function* () {
            const pending = yield* AtumPendingNativeForwardConsent;
            const consent = readNativeForwardConsentFromClient(input.client) ?? pending;
            const result = yield* repo.create(input);
            yield* persistConsent(input.sessionId, consent);
            return result;
          }),
        createReplacingActive: (input) =>
          Effect.gen(function* () {
            const pending = yield* AtumPendingNativeForwardConsent;
            const consent = readNativeForwardConsentFromClient(input.session.client) ?? pending;
            const result = yield* repo.createReplacingActive(input);
            yield* persistConsent(input.session.sessionId, consent);
            return result;
          }),
        getById: (input) =>
          Effect.gen(function* () {
            const row = yield* repo.getById(input);
            if (Option.isNone(row)) return row;
            const consent = yield* readConsent(input.sessionId);
            if (consent === undefined) return row;
            return Option.some({
              ...row.value,
              client: { ...row.value.client, nativeForwardConsent: consent },
            });
          }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));

/**
 * Wraps upstream `SessionStore.layer` with Atum desktop-peer lifecycle admission/binding/revocation
 * and `nativeForwardConsent` persistence/hydration, keeping `apps/server/src/auth/SessionStore.ts`
 * byte-identical to `v0.1.17`.
 */
export const wrapSessionStoreForAtum = <E, R>(
  baseLayer: Layer.Layer<
    SessionStore.SessionStore | AuthSessions.AuthSessionRepository,
    E,
    R
  >,
) => {
  const authSessionsWrapped = withNativeForwardConsentRepository(AuthSessions.layer);
  const baseWithConsentRepo = baseLayer.pipe(Layer.provideMerge(authSessionsWrapped));

  return Layer.effectContext(
    Effect.gen(function* () {
      const base = yield* SessionStore.SessionStore;
      const authSessions = yield* AuthSessions.AuthSessionRepository;
      const desktopPeers = yield* DesktopPeerAuthority.DesktopPeerAuthority;
      const sql = yield* SqlClient.SqlClient;
      const forcedInvalidations = yield* PubSub.unbounded<AuthSessionId>();

      const forgetSession = (sessionId: AuthSessionId) =>
        Effect.all(
          [
            base.revoke(sessionId).pipe(Effect.ignore),
            PubSub.publish(forcedInvalidations, sessionId).pipe(Effect.asVoid),
          ],
          { discard: true },
        );

      const admitDesktopPeer: DesktopPeerSessionManager["Service"]["admitDesktopPeer"] =
        Effect.fnUntraced(function* (ref, action) {
          const admission = yield* desktopPeers.admit(ref, action);
          if (admission.status !== "revoked") return admission;
          // Uninterruptible: the check's own socket closes as soon as the row says revoked.
          yield* desktopPeers.revoke(admission.assertionId, admission.reason).pipe(
            Effect.flatMap(
              Option.match({
                onNone: () => Effect.void,
                onSome: (closed) => forgetSession(closed),
              }),
            ),
            Effect.catch((cause) =>
              Effect.logError("Failed to record a removed desktop peer; retrying.", { cause }),
            ),
            Effect.uninterruptible,
          );
          return admission;
        });

      const revokeUnboundDesktopPeers: DesktopPeerSessionManager["Service"]["revokeUnboundDesktopPeers"] =
        Effect.fn("DesktopPeerSessionManager.revokeUnboundDesktopPeers")(function* (input) {
          const closed = yield* desktopPeers.revokeUnbound(input);
          yield* Effect.forEach(closed, forgetSession, { discard: true });
          return closed.length;
        });

      const endDesktopPeers: DesktopPeerSessionManager["Service"]["endDesktopPeers"] = Effect.fn(
        "DesktopPeerSessionManager.endDesktopPeers",
      )(function* (notice) {
        yield* Effect.forEach(yield* desktopPeers.revokeMatching(notice), forgetSession, {
          discard: true,
        });
      }, Effect.uninterruptible);

      const reconcileDesktopPeers: DesktopPeerSessionManager["Service"]["reconcileDesktopPeers"] =
        desktopPeers.liveRefs.pipe(
          Effect.flatMap((refs) =>
            Effect.forEach(refs, (ref) => admitDesktopPeer(ref, "reconcile"), {
              concurrency: 4,
              discard: true,
            }),
          ),
          Effect.catch((cause) => Effect.logWarning("Failed to list desktop peers.", { cause })),
          Effect.withSpan("DesktopPeerSessionManager.reconcileDesktopPeers"),
        );

      const hydrateNativeForwardConsent = <
        T extends { readonly sessionId: AuthSessionId; readonly client: object },
      >(
        verified: T,
      ): Effect.Effect<T> =>
        readNativeForwardConsentFromClient(verified.client) !== undefined
          ? Effect.succeed(verified)
          : authSessions.getById({ sessionId: verified.sessionId }).pipe(
              Effect.map((row) => {
                const consent = Option.isSome(row)
                  ? readNativeForwardConsentFromClient(row.value.client)
                  : undefined;
                if (!consent) return verified;
                return {
                  ...verified,
                  client: {
                    ...verified.client,
                    nativeForwardConsent: consent,
                  },
                };
              }),
              Effect.orElseSucceed(() => verified),
            );

      const wrappedSessions = SessionStore.SessionStore.of({
        ...base,
        issue: (input) =>
          Effect.gen(function* () {
            const grantId = yield* AtumPendingDesktopPeerGrantId;
            const forcedRenewableTtl = yield* AtumForceRenewableSession;
            const pendingConsent = yield* AtumPendingNativeForwardConsent;
            const consent = readNativeForwardConsentFromClient(input?.client) ?? pendingConsent;
            const effectiveInput =
              forcedRenewableTtl !== undefined && input !== undefined
                ? { ...input, renewable: true, ttl: forcedRenewableTtl }
                : input;
            const persistConsent = (sessionId: AuthSessionId) =>
              consent === undefined
                ? Effect.void
                : sql`
                    UPDATE auth_sessions
                    SET native_forward_consent = ${consent}
                    WHERE session_id = ${sessionId}
                  `.pipe(
                    Effect.asVoid,
                    Effect.mapError(
                      (cause) =>
                        new SessionStore.SessionCredentialIssueError({ sessionId, cause }),
                    ),
                  );
            const runIssue = base
              .issue(effectiveInput as Parameters<typeof base.issue>[0])
              .pipe(Effect.tap((issued) => persistConsent(issued.sessionId)));
            if (grantId === undefined) {
              return yield* runIssue;
            }
            // Atomic bind: session creation and desktop-peer grant binding share one SQLite
            // transaction so an unbindable/unknown grant never leaves an active session row.
            return yield* runIssue.pipe(
              Effect.tap((issued) =>
                desktopPeers.bindSession(grantId, issued.sessionId).pipe(
                  Effect.mapError(
                    (cause) =>
                      new SessionStore.SessionCredentialIssueError({
                        sessionId: issued.sessionId,
                        cause,
                      }),
                  ),
                ),
              ),
              sql.withTransaction,
              Effect.mapError((cause) =>
                cause instanceof SessionStore.SessionCredentialIssueError
                  ? cause
                  : new SessionStore.SessionCredentialIssueError({
                      sessionId: ("pending" as unknown) as AuthSessionId,
                      cause,
                    }),
              ),
            );
          }),
        verify: (token) =>
          base.verify(token).pipe(Effect.flatMap(hydrateNativeForwardConsent)),
        streamChanges: Stream.merge(
          base.streamChanges,
          Stream.fromPubSub(forcedInvalidations).pipe(
            Stream.map((sessionId): SessionStore.SessionCredentialChange => ({
              type: "clientRemoved",
              sessionId,
            })),
          ),
        ),
        awaitInvalidation: (sessionId, options) =>
          Effect.scoped(
            Effect.gen(function* () {
              const sub = yield* PubSub.subscribe(forcedInvalidations);
              const forced = Stream.fromSubscription(sub).pipe(
                Stream.filter((id) => id === sessionId),
                Stream.runHead,
                Effect.asVoid,
              );
              return yield* Effect.raceFirst(
                base.awaitInvalidation(sessionId, options),
                forced,
              );
            }),
          ),
        renew: (token, input) =>
          Effect.gen(function* () {
            const verifiedSession = yield* base.verify(token).pipe(
              Effect.map((s) => ({ sessionId: s.sessionId, subject: s.subject })),
              Effect.catchTag("SessionTokenExpiredError", () =>
                Effect.sync(() => {
                  const parts = token.split(".");
                  if (parts.length < 2) return undefined;
                  try {
                    const parsed = JSON.parse(
                      Buffer.from(parts[0]!, "base64url").toString("utf8"),
                    ) as { readonly sid?: string; readonly sub?: string };
                    if (typeof parsed.sid === "string" && typeof parsed.sub === "string") {
                      return {
                        sessionId: parsed.sid as AuthSessionId,
                        subject: parsed.sub,
                      };
                    }
                  } catch {
                    return undefined;
                  }
                  return undefined;
                }),
              ),
              Effect.orElseSucceed(() => undefined),
            );
            const peerRef =
              verifiedSession !== undefined &&
              verifiedSession.subject === DESKTOP_PEER_PAIRING_SUBJECT
                ? verifiedSession
                : undefined;

            // Wrap consumeProof so desktop peer admission runs at the exact same point in renew:
            // after signature/expiry/proof verification and before extending the session row.
            let peerFailure:
              | SessionStore.SessionTokenRevokedError
              | SessionStore.SessionTokenNotRenewableError
              | SessionStore.SessionCredentialVerificationError
              | undefined;
            const guardedConsumeProof =
              peerRef === undefined
                ? input.consumeProof
                : input.consumeProof.pipe(
                    Effect.andThen(
                      Effect.gen(function* () {
                        const now = yield* DateTime.now;
                        const admission = yield* admitDesktopPeer(
                          { sessionId: peerRef.sessionId },
                          "renew",
                        );
                        if (admission.status === "revoked") {
                          peerFailure = new SessionStore.SessionTokenRevokedError({
                            sessionId: peerRef.sessionId,
                            revokedAt: now,
                          });
                          return yield* Effect.fail(peerFailure as never);
                        }
                        if (admission.status === "denied") {
                          peerFailure = new SessionStore.SessionTokenNotRenewableError({
                            sessionId: peerRef.sessionId,
                          });
                          return yield* Effect.fail(peerFailure as never);
                        }
                        if (admission.status === "unavailable") {
                          peerFailure = new SessionStore.SessionCredentialVerificationError({
                            sessionId: peerRef.sessionId,
                            cause: new DesktopPeerUnavailableError({}),
                          });
                          return yield* Effect.fail(peerFailure as never);
                        }
                      }),
                    ),
                  );

            return yield* base
              .renew(token, { ...input, consumeProof: guardedConsumeProof })
              .pipe(
                Effect.catchCause((cause) =>
                  peerFailure !== undefined
                    ? Effect.fail(peerFailure)
                    : Effect.failCause(cause),
                ),
              );
          }),
      });

      const manager = DesktopPeerSessionManager.of({
        admitDesktopPeer,
        revokeUnboundDesktopPeers,
        endDesktopPeers,
        reconcileDesktopPeers,
        markDesktopPeerThreads: desktopPeers.markThreads,
      });

      return Context.make(SessionStore.SessionStore, wrappedSessions).pipe(
        Context.add(DesktopPeerSessionManager, manager),
        Context.add(AuthSessions.AuthSessionRepository, authSessions),
        Context.add(DesktopPeerAuthority.DesktopPeerAuthority, desktopPeers),
      );
    }),
  ).pipe(
    Layer.provide(baseWithConsentRepo),
    Layer.provide(DesktopPeerAuthority.layer),
  );
};
