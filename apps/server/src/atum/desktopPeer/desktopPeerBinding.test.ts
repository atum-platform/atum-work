// oxlint-disable effecttsgo/node-builtin-import -- A restart needs the same database file and secrets twice.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { type AuthSessionId, connectDeviceVerificationCode, ThreadId } from "@t3tools/contracts";
import * as NetService from "@t3tools/shared/Net";
import * as NodeSqliteClient from "@t3tools/shared/nodeSqliteClient";
import * as ConfigProvider from "effect/ConfigProvider";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as TestClock from "effect/testing/TestClock";
import * as TestConsole from "effect/testing/TestConsole";

import { makeDpopKey } from "../../auth/dpop.testkit.ts";
import * as AssetSigner from "../../assets/AssetSigner.ts";
import { wrapEnvironmentAuthForAtum } from "../environmentAuthWrapper.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import { runCliWith } from "../../binCli.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import {
  ATUM_MIGRATIONS_TABLE,
  runAtumMigrations,
} from "../../persistence/AtumMigrations/AtumMigrations.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerOwnership from "../../serverOwnership.ts";
import * as DesktopPeerAssetSigner from "./assetSigner.ts";
import * as DesktopPeerAuthority from "./authority.ts";
import { CurrentDesktopPeerConnector } from "./connector.ts";
import { CurrentDesktopPeerSession } from "./gate.ts";
import { mintDesktopPeerBootstrap } from "./http.ts";
import {
  AuthDesktopPeerClientScopes,
  DESKTOP_PEER_PAIRING_SUBJECT,
  type DesktopPeerBinding,
} from "./protocol.ts";
import { AtumPendingDesktopPeerGrantId, DesktopPeerSessionManager } from "./sessionStoreWrapper.ts";
import { layerAuth, makeBinding, makeFakeDesktop } from "./testkit.ts";

const METADATA = { deviceType: "desktop" as const, ipAddress: "203.0.113.9" };
const MINUTE_MS = 60_000;
const DAY_MS = 24 * 60 * MINUTE_MS;

const requestWith = (headers: Record<string, string>, cookies: Record<string, string> = {}) =>
  ({
    cookies,
    headers,
    method: "GET",
    url: "/api/test",
    originalUrl: "/api/test",
    upgrade: Effect.die("not upgraded"),
  }) as unknown as Parameters<
    EnvironmentAuth.EnvironmentAuth["Service"]["authenticateHttpRequest"]
  >[0];
const bearer = (token: string) => requestWith({ authorization: `Bearer ${token}` });

const mint = Effect.fnUntraced(function* (
  assertionId: string,
  overrides: Partial<DesktopPeerBinding> = {},
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
  const binding = makeBinding(assertionId, (yield* DateTime.now).epochMilliseconds, overrides);
  return yield* mintDesktopPeerBootstrap(auth, authority, binding);
});

const pair = Effect.fnUntraced(function* (
  assertionId: string,
  overrides: Partial<DesktopPeerBinding> = {},
) {
  const auth = yield* EnvironmentAuth.EnvironmentAuth;
  const sessions = yield* SessionStore.SessionStore;
  const minted = Option.getOrThrow(yield* mint(assertionId, overrides));
  const exchanged = yield* auth.exchangeBootstrapCredentialForAccessToken(
    minted.credential,
    undefined,
    METADATA,
  );
  const session = yield* sessions.verify(exchanged.access_token);
  return { ...exchanged, sessionId: session.sessionId, credential: minted.credential };
});

const boundSessionOf = Effect.fnUntraced(function* (assertionId: string) {
  const sql = yield* SqlClient.SqlClient;
  const rows = yield* sql<{
    readonly session_id: string | null;
    readonly revoke_reason: string | null;
  }>`
    SELECT session_id, revoke_reason FROM atum_desktop_peer_bindings
    WHERE assertion_id = ${assertionId}
  `;
  return rows[0];
});

const isLive = Effect.fnUntraced(function* (sessionId: AuthSessionId) {
  const sessions = yield* SessionStore.SessionStore;
  return (yield* sessions.listActive()).some((session) => session.sessionId === sessionId);
});

const failureReason = (error: { readonly _tag: string }) =>
  "credentialFailureReason" in error ? error.credentialFailureReason : undefined;

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);

it.layer(layerPlatform)("desktop peer binding", (it) => {
  it.effect("binds one grant to one session, with only the scopes a peer needs", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const peer = yield* pair("a-1");
      expect((yield* boundSessionOf("a-1"))?.session_id).toBe(peer.sessionId);

      const session = yield* auth.authenticateHttpRequest(bearer(peer.access_token));
      expect(session.subject).toBe(DESKTOP_PEER_PAIRING_SUBJECT);
      expect(session.scopes).toEqual([...AuthDesktopPeerClientScopes]);
      expect(
        session.scopes.some((scope) => /^(access|relay|settings|providers):/.test(scope)),
      ).toBe(false);
      expect(desktop.asked.map(({ action }) => action)).toEqual(["redeem", "http"]);

      const reused = yield* auth
        .exchangeBootstrapCredentialForAccessToken(peer.credential, undefined, METADATA)
        .pipe(Effect.flip);
      expect(EnvironmentAuth.isServerAuthCredentialError(reused)).toBe(true);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect(
    "keeps the binding through 30-day sliding DPoP renewal and individual revocation",
    () => {
      const { desktop, connector } = makeFakeDesktop();
      return Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const admin = yield* auth.issueSession({ label: "Owner" });
        const { thumbprint } = makeDpopKey();
        const minted = Option.getOrThrow(yield* mint("a-1"));
        const exchanged = yield* auth.exchangeBootstrapCredentialForAccessToken(
          minted.credential,
          undefined,
          METADATA,
          { proofKeyThumbprint: thumbprint },
        );
        expect(exchanged).toMatchObject({ token_type: "DPoP", expires_in: 60 * 60 });
        const { sessionId } = yield* sessions.verify(exchanged.access_token);
        const pairedAt = (yield* DateTime.now).epochMilliseconds;
        const expiry = Effect.map(
          auth.listClientSessions(admin.sessionId),
          (list) =>
            list.find((entry) => entry.sessionId === sessionId)?.expiresAt.epochMilliseconds,
        );
        expect(yield* expiry).toBe(pairedAt + 30 * DAY_MS);

        yield* TestClock.adjust("20 days");
        const renew = (token: string, key = thumbprint) =>
          auth.renewAccessToken(token, key, Effect.void);
        const renewed = yield* renew(exchanged.access_token);
        expect((yield* sessions.verify(renewed.access_token)).sessionId).toBe(sessionId);
        expect(yield* expiry).toBe(pairedAt + 50 * DAY_MS);
        expect((yield* boundSessionOf("a-1"))?.session_id).toBe(sessionId);
        expect(desktop.asked.at(-1)?.action).toBe("renew");

        expect(
          (yield* renew(renewed.access_token, makeDpopKey().thumbprint).pipe(Effect.flip))._tag,
        ).toBe("ServerAuthInvalidCredentialError");

        // An outage refuses the renewal without spending the session.
        desktop.answer = { status: "unavailable" };
        expect((yield* renew(renewed.access_token).pipe(Effect.flip))._tag).toBe(
          "ServerAuthSessionCredentialValidationError",
        );
        expect(yield* expiry).toBe(pairedAt + 50 * DAY_MS);
        desktop.answer = { status: "current" };
        const again = yield* renew(renewed.access_token);

        expect(yield* auth.revokeClientSession(admin.sessionId, sessionId)).toBe(true);
        expect(failureReason(yield* renew(again.access_token).pipe(Effect.flip))).toBe(
          "session_revoked",
        );
      }).pipe(Effect.provide(layerAuth(connector)));
    },
  );

  it.effect("binds a browser cookie session and its replacement", () => {
    const { connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const open = Effect.fnUntraced(function* (assertionId: string, previous?: string) {
        const minted = Option.getOrThrow(yield* mint(assertionId));
        const opened = yield* auth.createBrowserSession(minted.credential, METADATA, previous);
        const { sessionId } = yield* sessions.verify(opened.sessionToken);
        return { sessionId, token: opened.sessionToken };
      });
      const first = yield* open("a-1");
      const second = yield* open("a-2", first.token);
      expect((yield* boundSessionOf("a-2"))?.session_id).toBe(second.sessionId);
      expect(yield* isLive(first.sessionId)).toBe(false);
      const ticket = yield* sessions.issueWebSocketToken(second.sessionId);
      expect((yield* sessions.verifyWebSocketToken(ticket.token)).subject).toBe(
        DESKTOP_PEER_PAIRING_SUBJECT,
      );
      expect(
        (yield* auth.authenticateHttpRequest(
          requestWith({}, { [sessions.cookieName]: second.token }),
        )).sessionId,
      ).toBe(second.sessionId);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("issues no session when the grant is removed after it was checked", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
      const minted = Option.getOrThrow(yield* mint("a-1"));
      desktop.before = authority.revoke("a-1", "device_removed").pipe(Effect.orDie, Effect.asVoid);
      yield* auth
        .exchangeBootstrapCredentialForAccessToken(minted.credential, undefined, METADATA)
        .pipe(Effect.flip);
      // The same order without the earlier link revocation: the transaction itself refuses.
      yield* sessions
        .issue({ subject: DESKTOP_PEER_PAIRING_SUBJECT })
        .pipe(Effect.provideService(AtumPendingDesktopPeerGrantId, "unknown-grant"), Effect.flip);
      expect(
        (yield* sessions.listActive()).filter(
          ({ subject }) => subject === DESKTOP_PEER_PAIRING_SUBJECT,
        ),
      ).toEqual([]);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("cannot approve an MCP client with a peer credential", () => {
    const { connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const minted = Option.getOrThrow(yield* mint("a-1"));
      expect(
        (yield* auth.consumeMcpApprovalCode(minted.credential, "read-only").pipe(Effect.flip))._tag,
      ).toBe("ServerAuthMcpApprovalCodeError");
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("tells Desktop about a phone by its own session, never as an enrolled Mac", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const phone = yield* pair("phone-1", {
        callerKind: "mobile",
        callerId: "phone.installation:1",
        callerEnrollmentEpoch: 0,
        mobileSessionRef: "mobile-session-1",
      });
      yield* auth.authenticateHttpRequest(bearer(phone.access_token));
      expect(desktop.asked.at(-1)?.binding).toMatchObject({
        callerKind: "mobile",
        callerEnrollmentEpoch: 0,
        mobileSessionRef: "mobile-session-1",
      });
      // The database refuses a phone that claims an enrollment, whoever wrote the row.
      yield* mint("phone-2", { callerKind: "mobile", callerEnrollmentEpoch: 2 }).pipe(Effect.flip);
    }).pipe(Effect.provide(layerAuth(connector)));
  });
});

it.layer(layerPlatform)("desktop peer online check", (it) => {
  it.effect("refuses during an outage or a denial without removing anyone", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const peer = yield* pair("a-1");
      const use = auth.authenticateHttpRequest(bearer(peer.access_token));

      desktop.answer = { status: "unavailable" };
      const outage = yield* use.pipe(Effect.flip);
      expect(EnvironmentAuth.isServerAuthInternalError(outage)).toBe(true);
      expect(
        yield* auth.getSessionState(bearer(peer.access_token)).pipe(Effect.flip),
      ).toBeDefined();
      desktop.answer = { status: "denied" };
      const denied = yield* use.pipe(Effect.flip);
      expect(denied._tag).toBe("ServerAuthInvalidCredentialError");
      expect(failureReason(denied)).toBeUndefined();
      expect(yield* isLive(peer.sessionId)).toBe(true);

      desktop.answer = { status: "current" };
      expect((yield* use).sessionId).toBe(peer.sessionId);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("ends the session, its binding and its waiting sockets on a confirmed removal", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const removed = yield* pair("a-1");
      const other = yield* pair("a-2", { callerId: "0d9f3f1c-2222-4c1e-9d10-000000000009" });
      const mcp = yield* auth.issueMcpClientSession({
        label: "Same device's MCP client",
        access: "read-only",
        peerLink: true,
        client: METADATA,
      });
      const manual = yield* auth.issueSession({ label: "Manual pairing" });
      const socket = yield* sessions
        .awaitInvalidation(removed.sessionId)
        .pipe(Effect.forkChild({ startImmediately: true }));

      desktop.answer = { status: "revoked", reason: "epoch_changed" };
      const refused = yield* auth
        .authenticateHttpRequest(bearer(removed.access_token))
        .pipe(Effect.flip);
      expect(failureReason(refused)).toBe("session_revoked");
      yield* Fiber.join(socket);
      expect((yield* boundSessionOf("a-1"))?.revoke_reason).toBe("epoch_changed");
      expect(yield* isLive(removed.sessionId)).toBe(false);

      // Only that binding went: another peer, a manual pairing and the MCP grant are untouched.
      for (const { sessionId } of [other, mcp, manual]) expect(yield* isLive(sessionId)).toBe(true);
      expect((yield* sessions.verify(mcp.token)).peerLink).toBe(true);

      // Nothing a later answer says brings it back.
      desktop.answer = { status: "current" };
      yield* auth.authenticateHttpRequest(bearer(removed.access_token)).pipe(Effect.flip);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("records a removal for a peer that never comes back, and an unspent grant", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const peer = yield* pair("a-1");
      const waiting = Option.getOrThrow(yield* mint("a-2"));
      desktop.answer = { status: "unavailable" };
      yield* desktopPeerSessions.reconcileDesktopPeers;
      expect(yield* isLive(peer.sessionId)).toBe(true);
      desktop.answer = { status: "revoked", reason: "host_withdrawn" };
      yield* desktopPeerSessions.reconcileDesktopPeers;
      expect(yield* isLive(peer.sessionId)).toBe(false);
      desktop.answer = { status: "current" };
      yield* auth
        .exchangeBootstrapCredentialForAccessToken(waiting.credential, undefined, METADATA)
        .pipe(Effect.flip);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("ends what Desktop's notice names, and a grant still being issued for it", () => {
    const { connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const sessions = yield* SessionStore.SessionStore;
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const removed = yield* pair("a-1");
      const phone = yield* pair("a-2", {
        callerKind: "mobile",
        callerId: "0d9f3f1c-2222-4c1e-9d10-000000000009",
        callerEnrollmentEpoch: 0,
        mobileSessionRef: "a-2",
      });
      const mcp = yield* auth.issueMcpClientSession({
        label: "Same device's MCP client",
        access: "read-only",
        peerLink: true,
        client: METADATA,
      });
      const socket = yield* sessions
        .awaitInvalidation(removed.sessionId)
        .pipe(Effect.forkChild({ startImmediately: true }));
      const { owner, targetDeviceId, callerId } = makeBinding("a-1", 0);
      const notice = {
        owner,
        targetDeviceId,
        callerId,
        keep: null,
        issuedBefore: (yield* DateTime.now).epochMilliseconds,
        reason: "device_removed",
      } as const;
      yield* desktopPeerSessions.endDesktopPeers(notice);
      yield* Fiber.join(socket);
      expect((yield* boundSessionOf("a-1"))?.revoke_reason).toBe("device_removed");
      for (const { sessionId } of [phone, mcp]) expect(yield* isLive(sessionId)).toBe(true);

      // Verified before the notice, minted after it.
      expect(Option.isNone(yield* mint("a-3"))).toBe(true);
      yield* TestClock.adjust("2 minutes");
      expect(Option.isSome(yield* mint("a-4"))).toBe(true);

      yield* desktopPeerSessions.endDesktopPeers({
        ...notice,
        callerId: null,
        reason: "signed_out",
      });
      expect(yield* isLive(phone.sessionId)).toBe(false);
      expect(yield* isLive(mcp.sessionId)).toBe(true);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("keeps refusing a removed peer until the database records it", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const peer = yield* pair("a-1");
      yield* sql`
        CREATE TRIGGER block_revoke BEFORE UPDATE OF revoked_at ON atum_desktop_peer_bindings
        BEGIN SELECT RAISE(ABORT, 'disk full'); END
      `;
      const admit = desktopPeerSessions.admitDesktopPeer({ sessionId: peer.sessionId }, "http");
      desktop.answer = { status: "revoked", reason: "signed_out" };
      expect((yield* admit).status).toBe("revoked");
      // Later removal notices during the same write outage must never displace this one.
      const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
      yield* sql`PRAGMA query_only = ON`;
      for (let i = 0; i < 2048; i++) {
        yield* authority.revoke(`pending-${i}`, "signed_out").pipe(Effect.flip);
      }
      yield* sql`PRAGMA query_only = OFF`;
      desktop.answer = { status: "current" };
      expect((yield* admit).status).toBe("revoked");
      expect(yield* isLive(peer.sessionId)).toBe(true);
      yield* sql`DROP TRIGGER block_revoke`;
      yield* desktopPeerSessions.reconcileDesktopPeers;
      expect(yield* isLive(peer.sessionId)).toBe(false);
      expect((yield* boundSessionOf("a-1"))?.revoke_reason).toBe("signed_out");
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("never lets a use join a check that was already running", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const desktopPeerSessions = yield* DesktopPeerSessionManager;
      const peer = yield* pair("a-1");
      const admit = desktopPeerSessions.admitDesktopPeer({ sessionId: peer.sessionId }, "http");
      desktop.asked.length = 0;
      const running = yield* Deferred.make<void>();
      desktop.before = Effect.andThen(
        Deferred.succeed(running, undefined),
        Effect.sleep("1 second"),
      );
      const first = yield* Effect.forkChild(admit, { startImmediately: true });
      yield* Deferred.await(running);
      const later = yield* Effect.forkChild(Effect.all([admit, admit], { concurrency: 2 }), {
        startImmediately: true,
      });
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(first)).status).toBe("current");
      desktop.answer = { status: "denied" };
      yield* TestClock.adjust("1 second");
      expect((yield* Fiber.join(later)).map(({ status }) => status)).toEqual(["denied", "denied"]);
      expect(desktop.asked).toHaveLength(2);
    }).pipe(Effect.provide(layerAuth(connector)));
  });

  it.effect("refuses everyone while no Desktop is connected", () =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const minted = Option.getOrThrow(yield* mint("a-1"));
      expect(
        EnvironmentAuth.isServerAuthInternalError(
          yield* auth
            .exchangeBootstrapCredentialForAccessToken(minted.credential, undefined, METADATA)
            .pipe(Effect.flip),
        ),
      ).toBe(true);
    }).pipe(Effect.provide(layerAuth(null))),
  );

  it.effect("ties a signed asset URL to the peer session it was made for", () => {
    const { desktop, connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const signer = yield* AssetSigner.AssetSigner;
      const peer = yield* pair("a-1");
      const forPeer = <A, E, R>(effect: Effect.Effect<A, E, R>) =>
        Effect.provideService(effect, CurrentDesktopPeerSession, peer.sessionId);
      const local = yield* signer.sign("payload");
      const signed = yield* forPeer(signer.sign("payload"));
      expect(signed).not.toContain(".");
      expect(yield* signer.verify("payload", signed)).toBe(true);
      // Shedding or swapping the session name breaks the signature.
      expect(yield* signer.verify("payload", signed.split("~")[0]!)).toBe(false);
      expect(yield* signer.verify("payload", `${signed.split("~")[0]}~other`)).toBe(false);
      expect(yield* signer.verify("payload", `${local}~${peer.sessionId}`)).toBe(false);

      desktop.answer = { status: "unavailable" };
      expect(yield* signer.verify("payload", signed)).toBe(false);
      expect(yield* signer.verify("payload", local)).toBe(true);
    }).pipe(
      Effect.provide(DesktopPeerAssetSigner.layer.pipe(Layer.provideMerge(layerAuth(connector)))),
    );
  });

  it.effect("remembers the threads a peer drives and every subagent under them", () => {
    const { connector } = makeFakeDesktop();
    return Effect.gen(function* () {
      const sql = yield* SqlClient.SqlClient;
      const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
      yield* sql`PRAGMA foreign_keys = OFF`;
      const thread = Effect.fnUntraced(function* (id: string, parentThreadId: string | null) {
        const columns = yield* sql<{
          readonly name: string;
          readonly notnull: number;
          readonly dflt_value: string | null;
          readonly type: string;
        }>`PRAGMA table_info(orchestration_v2_projection_threads)`;
        const values: Record<string, string | number> = {};
        for (const column of columns) {
          if (column.notnull === 1 && column.dflt_value === null) {
            values[column.name] = column.type === "INTEGER" ? 0 : column.name;
          }
        }
        yield* sql`INSERT INTO orchestration_v2_projection_threads ${sql.insert({
          ...values,
          thread_id: id,
          payload_json: JSON.stringify({ lineage: { parentThreadId } }),
        })}`;
      });
      yield* thread("root", null);
      yield* thread("child", "root");
      yield* thread("grandchild", "child");
      yield* thread("elsewhere", null);
      yield* authority.markThreads([ThreadId.make("root")]);
      yield* authority.markThreads([ThreadId.make("root")]);
      for (const id of ["root", "child", "grandchild"]) {
        expect(yield* authority.drivesThread(id)).toBe(true);
      }
      expect(yield* authority.drivesThread("elsewhere")).toBe(false);
      expect(yield* authority.drivesThread("unknown")).toBe(false);
    }).pipe(Effect.provide(layerAuth(connector)));
  });
});

it.layer(layerPlatform)("desktop peers across restarts", (it) => {
  const withDisk = <A, E, R>(
    use: (disk: {
      readonly baseDir: string;
      readonly databasePath: string;
    }) => Effect.Effect<A, E, R>,
  ) =>
    Effect.acquireUseRelease(
      Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "t3-desktop-peer-"))),
      (baseDir) => use({ baseDir, databasePath: NodePath.join(baseDir, "statev2.sqlite") }),
      (baseDir) => Effect.sync(() => NodeFS.rmSync(baseDir, { recursive: true, force: true })),
    );

  it.effect("refuses an assertion used before a restart and keeps a bound session", () =>
    withDisk((disk) => {
      const { desktop, connector } = makeFakeDesktop();
      const start = Effect.provide(Layer.fresh(layerAuth(connector, disk)));
      return Effect.gen(function* () {
        const peer = yield* pair("a-1").pipe(start);
        yield* Effect.gen(function* () {
          expect(Option.isNone(yield* mint("a-1"))).toBe(true);
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const session = yield* auth.authenticateHttpRequest(bearer(peer.access_token));
          expect(session.sessionId).toBe(peer.sessionId);
        }).pipe(start);
        // Removed while the server was down: the first use after the restart finds out.
        desktop.answer = { status: "revoked", reason: "route_changed" };
        yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          yield* auth.authenticateHttpRequest(bearer(peer.access_token)).pipe(Effect.flip);
          expect((yield* boundSessionOf("a-1"))?.revoke_reason).toBe("route_changed");
        }).pipe(start);
      });
    }),
  );

  it.effect("ends sessions and grants an older version left unbound, and nothing else", () =>
    withDisk((disk) => {
      const { connector } = makeFakeDesktop();
      const start = Effect.provide(Layer.fresh(layerAuth(connector, disk)));
      return Effect.gen(function* () {
        const before = yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          return {
            legacy: yield* auth.issueSession({ subject: DESKTOP_PEER_PAIRING_SUBJECT }),
            link: yield* auth.createPairingLink({ subject: DESKTOP_PEER_PAIRING_SUBJECT }),
            manualLink: yield* auth.createPairingLink({}),
            manual: yield* auth.issueSession({ subject: "one-time-token" }),
            mcp: yield* auth.issueMcpClientSession({
              label: "MCP client",
              access: "read-only",
              peerLink: true,
              client: METADATA,
            }),
            bound: yield* pair("a-1"),
          };
        }).pipe(start);
        yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          expect(yield* isLive(before.legacy.sessionId)).toBe(false);
          for (const { sessionId } of [before.manual, before.mcp, before.bound]) {
            expect(yield* isLive(sessionId)).toBe(true);
          }
          const links = (yield* auth.listPairingLinks()).map(({ id }) => id);
          expect(links).toEqual([before.manualLink.id]);
        }).pipe(start);
      });
    }),
  );

  const seedPre008UpgradeDatabase = (
    connector: ReturnType<typeof makeFakeDesktop>["connector"],
    baseDir: string,
  ) =>
    Effect.gen(function* () {
      const userdataDir = NodePath.join(baseDir, "userdata");
      NodeFS.mkdirSync(userdataDir, { recursive: true });
      const databasePath = NodePath.join(userdataDir, "statev2.sqlite");

      // Seed active rows using the real auth stack, then roll back only migration 008 so the
      // database matches an existing 0.1.49 Mac (upstream 1..164, Atum 1..7, no 008 tables).
      const seeded = yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        return {
          legacyPeerSession: yield* auth.issueSession({
            subject: DESKTOP_PEER_PAIRING_SUBJECT,
            label: "Legacy desktop peer session",
          }),
          legacyPeerLink: yield* auth.createPairingLink({
            subject: DESKTOP_PEER_PAIRING_SUBJECT,
            label: "Legacy desktop peer link",
          }),
          personalSession: yield* auth.issueSession({
            subject: "one-time-token",
            label: "Personal browser session",
          }),
          mcpSession: yield* auth.issueMcpClientSession({
            label: "Personal MCP client",
            access: "read-only",
            peerLink: true,
            client: METADATA,
          }),
          personalLink: yield* auth.createPairingLink({
            label: "Personal pairing link",
          }),
        };
      }).pipe(Effect.provide(Layer.fresh(layerAuth(connector, { baseDir, databasePath }))));

      yield* Effect.gen(function* () {
        const sql = yield* SqlClient.SqlClient;
        yield* sql`DROP TABLE atum_desktop_peer_bindings`;
        yield* sql`DROP TABLE atum_desktop_peer_threads`;
        yield* sql`DELETE FROM ${sql(ATUM_MIGRATIONS_TABLE)} WHERE migration_id >= 8`;
      }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

      return { databasePath, seeded };
    });

  const hasDesktopPeerBindingsTable = Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const rows = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = 'atum_desktop_peer_bindings'
    `;
    return rows.length > 0;
  });

  const layerRawPre008Auth = (
    connector: ReturnType<typeof makeFakeDesktop>["connector"],
    disk: { readonly baseDir: string; readonly databasePath: string },
  ) =>
    wrapEnvironmentAuthForAtum().pipe(
      Layer.provide(Layer.succeed(CurrentDesktopPeerConnector, connector)),
      Layer.provide(ManagedPolicy.layerTest()),
      Layer.provideMerge(NodeSqliteClient.layer({ filename: disk.databasePath })),
      Layer.provideMerge(ServerSecretStore.layer),
      Layer.provide(ServerEnvironment.layerIdentity),
      Layer.provideMerge(ServerConfig.layerTest(process.cwd(), disk.baseDir)),
    );

  it.effect(
    "handles a pre-008 (0.1.49) database without mutating schema, revokes unbound peers fail-closed, and works after 008 migrates",
    () =>
      withDisk(({ baseDir }) => {
        const { desktop, connector } = makeFakeDesktop();
        return Effect.gen(function* () {
          const { databasePath, seeded } = yield* seedPre008UpgradeDatabase(connector, baseDir);

          // Construct EnvironmentAuth directly against the untouched pre-008 DB (no migrations run).
          yield* Effect.gen(function* () {
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;

            // 1-2. Startup revokeUnbound succeeded without error and revoked legacy desktop peer rows.
            const activeSessions = yield* auth.listSessions();
            const activeSessionIds = activeSessions.map((session) => session.sessionId);
            expect(activeSessionIds).not.toContain(seeded.legacyPeerSession.sessionId);
            // 3. Normal personal & MCP sessions and personal pairing links stay intact & listed cleanly.
            expect(activeSessionIds).toContain(seeded.personalSession.sessionId);
            expect(activeSessionIds).toContain(seeded.mcpSession.sessionId);

            const activeLinks = yield* auth.listPairingLinks();
            expect(activeLinks.map((link) => link.id)).toEqual([seeded.personalLink.id]);

            // Explicit revocation of normal sessions/links works cleanly on the pre-008 schema.
            expect(yield* auth.revokeSession(seeded.personalSession.sessionId)).toBe(true);
            expect(yield* auth.revokePairingLink(seeded.personalLink.id)).toBe(true);
            expect((yield* auth.listSessions()).map((session) => session.sessionId)).toEqual([
              seeded.mcpSession.sessionId,
            ]);
            expect(yield* auth.listPairingLinks()).toEqual([]);

            // Also verify revokeUnbound({ all: true }) (company mode / managed policy) stays safe pre-008.
            expect(yield* authority.revokeUnbound({ all: true })).toEqual([]);

            // All other DesktopPeerAuthority operations also fail closed cleanly pre-008 without SQLITE_ERROR.
            expect(
              yield* authority.admit({ sessionId: seeded.legacyPeerSession.sessionId }, "http"),
            ).toEqual({ status: "denied" });
            expect(
              yield* authority.bindGrant(
                makeBinding("pre-008-refused", (yield* DateTime.now).epochMilliseconds),
                Effect.succeed({ id: "should-not-mint" }),
              ),
            ).toEqual(Option.none());
            const bindSessionExit = yield* Effect.exit(
              authority.bindSession("missing-grant", seeded.legacyPeerSession.sessionId),
            );
            expect(bindSessionExit._tag).toBe("Failure");
            expect(yield* authority.revoke("pre-008-missing", "device_removed")).toEqual(
              Option.none(),
            );
            expect(
              yield* authority.revokeMatching({
                owner: "0d9f3f1c-1111-4c1e-9d10-000000000001",
                targetDeviceId: "0d9f3f1c-3333-4c1e-9d10-000000000003",
                callerId: "0d9f3f1c-2222-4c1e-9d10-000000000002",
                keep: {},
                issuedBefore: (yield* DateTime.now).epochMilliseconds,
                reason: "device_removed",
              }),
            ).toEqual([]);
            expect(yield* authority.liveRefs).toEqual([]);
            yield* authority.markThreads(["thread-pre-008"]);
            expect(yield* authority.drivesThread("thread-pre-008")).toBe(false);

            // 4. Schema was NOT mutated prematurely before Desktop's pre-upgrade snapshot.
            expect(yield* hasDesktopPeerBindingsTable).toBe(false);
          }).pipe(
            Effect.provide(Layer.fresh(layerRawPre008Auth(connector, { baseDir, databasePath }))),
          );

          // Verify table is still absent on disk and legacy rows are marked revoked.
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            expect(yield* hasDesktopPeerBindingsTable).toBe(false);
            const [peerSession] = yield* sql<{ readonly revoked_at: string | null }>`
              SELECT revoked_at FROM auth_sessions
              WHERE session_id = ${seeded.legacyPeerSession.sessionId}
            `;
            const [peerLink] = yield* sql<{ readonly revoked_at: string | null }>`
              SELECT revoked_at FROM auth_pairing_links
              WHERE id = ${seeded.legacyPeerLink.id}
            `;
            expect(peerSession?.revoked_at).not.toBeNull();
            expect(peerLink?.revoked_at).not.toBeNull();

            // 5. Run Atum migrations (008 through 010) on that same DB.
            const ran = yield* runAtumMigrations();
            expect(ran).toEqual([
              [8, "DesktopPeerBindings"],
              [9, "WorkThreadHiddenIndex"],
              [10, "DesktopPeerBindingIndexes"],
              [11, "WorkWriteTempsAndIndexes"],
            ]);
            expect(yield* hasDesktopPeerBindingsTable).toBe(true);
          }).pipe(Effect.provide(NodeSqliteClient.layer({ filename: databasePath })));

          // Normal post-migration DesktopPeerAuthority binding, admission, and revocation work cleanly.
          yield* Effect.gen(function* () {
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
            const peer = yield* pair("post-008-a1");
            expect((yield* boundSessionOf("post-008-a1"))?.session_id).toBe(peer.sessionId);
            const session = yield* auth.authenticateHttpRequest(bearer(peer.access_token));
            expect(session.sessionId).toBe(peer.sessionId);
            expect(desktop.asked.map(({ action }) => action)).toEqual(["redeem", "http"]);

            const closed = yield* authority.revoke("post-008-a1", "device_removed");
            expect(Option.getOrUndefined(closed)).toBe(peer.sessionId);
            expect((yield* boundSessionOf("post-008-a1"))?.revoke_reason).toBe("device_removed");
            expect(yield* isLive(peer.sessionId)).toBe(false);
          }).pipe(
            Effect.provide(Layer.fresh(layerRawPre008Auth(connector, { baseDir, databasePath }))),
          );
        });
      }),
  );

  it.effect(
    "defers the 0.1.49 peer schema upgrade through auth CLI calls and applies it once on server startup",
    () =>
      withDisk(({ baseDir }) => {
        const { connector } = makeFakeDesktop();
        const runAuthCli = (args: ReadonlyArray<string>) =>
          Effect.gen(function* () {
            yield* runCliWith([...args, "--base-dir", baseDir], { version: "0.0.0" });
            return (yield* TestConsole.logLines).join("\n");
          }).pipe(
            Effect.provide(
              Layer.mergeAll(
                NetService.layer,
                FetchHttpClient.layer,
                ConfigProvider.layer(ConfigProvider.fromEnv({ env: {} })),
                Layer.fresh(TestConsole.layer),
              ),
            ),
          );

        return Effect.gen(function* () {
          const { databasePath, seeded } = yield* seedPre008UpgradeDatabase(connector, baseDir);

          const schemaState = Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const [state] = yield* sql`
              SELECT
                (SELECT MAX(migration_id) FROM effect_sql_migrations) AS upstream,
                (SELECT MAX(migration_id) FROM atum_sql_migrations) AS atum,
                (SELECT COUNT(*) FROM sqlite_schema WHERE type = 'table'
                  AND name IN ('atum_desktop_peer_bindings', 'atum_desktop_peer_threads')) AS peerTables
            `;
            return state;
          });
          const raw = NodeSqliteClient.layer({ filename: databasePath });
          const preUpgrade = { upstream: 164, atum: 7, peerTables: 0 };
          expect(yield* schemaState.pipe(Effect.provide(raw))).toEqual(preUpgrade);

          // Desktop can invoke auth both while the old server owns the home and after it exits.
          const sessionListJson = yield* Effect.gen(function* () {
            const { serverRuntimeStatePath } = yield* ServerConfig.ServerConfig;
            yield* ServerOwnership.holdServerOwnershipLock(serverRuntimeStatePath);
            return yield* runAuthCli(["auth", "session", "list", "--json"]);
          }).pipe(Effect.scoped, Effect.provide(ServerConfig.layerTest(process.cwd(), baseDir)));
          const listedSessions = JSON.parse(sessionListJson) as ReadonlyArray<{
            readonly sessionId: string;
          }>;
          const listedSessionIds = listedSessions.map((session) => session.sessionId);
          expect(listedSessionIds).not.toContain(seeded.legacyPeerSession.sessionId);
          expect(listedSessionIds).toContain(seeded.personalSession.sessionId);
          expect(listedSessionIds).toContain(seeded.mcpSession.sessionId);

          const pairingListJson = yield* runAuthCli(["auth", "pairing", "list", "--json"]);
          const listedLinks = JSON.parse(pairingListJson) as ReadonlyArray<{ readonly id: string }>;
          expect(listedLinks.map((link) => link.id)).toEqual([seeded.personalLink.id]);

          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            expect(yield* schemaState).toEqual(preUpgrade);
            const revoked = yield* sql`
              SELECT 1 FROM auth_sessions
              WHERE session_id = ${seeded.legacyPeerSession.sessionId} AND revoked_at IS NOT NULL
              UNION ALL
              SELECT 1 FROM auth_pairing_links
              WHERE id = ${seeded.legacyPeerLink.id} AND revoked_at IS NOT NULL
            `;
            expect(revoked).toHaveLength(2);
          }).pipe(Effect.provide(raw));

          const issued = JSON.parse(yield* runAuthCli(["auth", "session", "issue", "--json"])) as {
            sessionId: string;
          };
          expect(yield* runAuthCli(["auth", "session", "revoke", issued.sessionId])).toContain(
            `Revoked session ${issued.sessionId}`,
          );
          const created = JSON.parse(
            yield* runAuthCli(["auth", "pairing", "create", "--json"]),
          ) as { id: string };
          expect(yield* runAuthCli(["auth", "pairing", "revoke", created.id])).toContain(
            `Revoked pairing credential ${created.id}`,
          );

          const proofKeyThumbprint = "Kq3vZ8sYbTn0eW1pLr5uXc7dHf9gJm2aQs4tVw6yBzE";
          const code = connectDeviceVerificationCode(proofKeyThumbprint);
          yield* Effect.gen(function* () {
            const auth = yield* EnvironmentAuth.EnvironmentAuth;
            const request = yield* auth.issueConnectCredential({
              proofKeyThumbprint,
              requireApproval: true,
            });
            const pending = yield* auth
              .exchangeBootstrapCredentialForAccessToken(request.credential, undefined, METADATA, {
                proofKeyThumbprint,
              })
              .pipe(Effect.flip);
            expect(pending._tag).toBe("ServerAuthConnectApprovalPendingError");
          }).pipe(Effect.provide(layerRawPre008Auth(connector, { baseDir, databasePath })));
          expect(yield* runAuthCli(["auth", "connect-device", "list", "--json"])).toContain(code);
          expect(yield* runAuthCli(["auth", "connect-device", "approve", code])).toContain(
            `Approved ${code}`,
          );
          expect(yield* runAuthCli(["auth", "connect-device", "revoke", code])).toContain(
            `Revoked ${code}`,
          );
          expect(yield* schemaState.pipe(Effect.provide(raw))).toEqual(preUpgrade);

          // layerAuth opens this file through the server's layerFromPath on each start.
          const start = Effect.provide(
            Layer.fresh(layerAuth(connector, { baseDir, databasePath })),
          );
          const upgraded = { upstream: 164, atum: 11, peerTables: 2 };
          const peer = yield* Effect.gen(function* () {
            expect(yield* schemaState).toEqual(upgraded);
            const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
            expect(yield* authority.liveRefs).toEqual([]);
            expect(yield* isLive(seeded.personalSession.sessionId)).toBe(true);
            return yield* pair("after-cli-upgrade");
          }).pipe(start);
          yield* Effect.gen(function* () {
            expect(yield* schemaState).toEqual(upgraded);
            const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
            expect(yield* authority.revokeUnbound({ all: false })).toEqual([]);
            expect(yield* authority.liveRefs).toEqual([{ sessionId: peer.sessionId }]);
          }).pipe(start);
        });
      }),
  );
});
