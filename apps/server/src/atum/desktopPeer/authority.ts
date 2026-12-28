import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import type { SqlError } from "effect/sql/SqlError";

import { AuthSessionId } from "@t3tools/contracts";

import { CurrentDesktopPeerConnector } from "./connector.ts";
import {
  DESKTOP_PEER_LIMITS,
  DESKTOP_PEER_PAIRING_SUBJECT,
  type DesktopPeerAction,
  type DesktopPeerAdmission,
  type DesktopPeerBinding,
  type DesktopPeerRevocation,
  type DesktopPeerRevokeReason,
  revocationEnds,
} from "./protocol.ts";

export class DesktopPeerBindingLostError extends Schema.TaggedError<DesktopPeerBindingLostError>()(
  "DesktopPeerBindingLostError",
  {},
) {
  override get message(): string {
    return "The desktop peer grant was removed before its session was issued.";
  }
}

/** A peer is named by the session it holds, or by the unspent grant it is about to spend. */
export type DesktopPeerRef = { readonly sessionId: AuthSessionId } | { readonly grantId: string };

export type DesktopPeerRefAdmission =
  | Exclude<DesktopPeerAdmission, { readonly status: "revoked" }>
  | {
      readonly status: "revoked";
      readonly reason: DesktopPeerRevokeReason;
      readonly assertionId: string;
    };

interface BindingRow {
  readonly assertion_id: string;
  readonly owner: string;
  readonly caller_kind: "desktop" | "mobile";
  readonly caller_id: string;
  readonly caller_enrollment_epoch: number;
  readonly mobile_session_ref: string | null;
  readonly target_device_id: string;
  readonly target_enrollment_epoch: number;
  readonly target_route_epoch: number;
  readonly target_environment_id: string;
  readonly expires_at: number;
  readonly created_at: number;
}

const toBinding = (row: BindingRow): DesktopPeerBinding => ({
  assertionId: row.assertion_id,
  owner: row.owner,
  callerKind: row.caller_kind,
  callerId: row.caller_id,
  callerEnrollmentEpoch: row.caller_enrollment_epoch,
  ...(row.mobile_session_ref === null ? {} : { mobileSessionRef: row.mobile_session_ref }),
  targetDeviceId: row.target_device_id,
  targetEnrollmentEpoch: row.target_enrollment_epoch,
  targetRouteEpoch: row.target_route_epoch,
  targetEnvironmentId: row.target_environment_id,
  expiresAt: row.expires_at,
});

/** A subagent's parent chain is short; the bound only stops a corrupt loop. */
const MAX_THREAD_ANCESTORS = 64;

/**
 * Binds each peer grant and the session it becomes to the verified caller and epochs, and asks this
 * Mac's own Desktop before every use. The rows live beside the auth rows, so a removal and an issue
 * or renewal are ordered by the same database writer.
 */
export class DesktopPeerAuthority extends Context.Service<
  DesktopPeerAuthority,
  {
    /** Asks Desktop now. A check already running when the call arrives is never reused. */
    readonly admit: (
      ref: DesktopPeerRef,
      action: DesktopPeerAction,
    ) => Effect.Effect<DesktopPeerRefAdmission>;
    /**
     * Issues a grant for a verified assertion, or None when that assertion was used before. The
     * assertion is spent in the same transaction, so a restart cannot make it valid again.
     */
    readonly bindGrant: <A extends { readonly id: string }, E, R>(
      binding: DesktopPeerBinding,
      issueGrant: Effect.Effect<A, E, R>,
    ) => Effect.Effect<Option.Option<A>, E | SqlError, R>;
    /** The peer grant a pairing credential names, or undefined for any other credential. */
    readonly grantOfCredential: (credential: string) => Effect.Effect<string | undefined, SqlError>;
    /** Runs in the transaction that inserts the session, which fails if the grant is gone. */
    readonly bindSession: (
      grantId: string,
      sessionId: AuthSessionId,
    ) => Effect.Effect<void, SqlError | DesktopPeerBindingLostError>;
    /** Ends the binding with its session and unspent grant; returns a session it closed. */
    readonly revoke: (
      assertionId: string,
      reason: DesktopPeerRevokeReason,
    ) => Effect.Effect<Option.Option<AuthSessionId>, SqlError>;
    /**
     * Ends every binding Desktop's notice names, and refuses a grant for one that is still being
     * issued. Safe to repeat.
     */
    readonly revokeMatching: (
      notice: DesktopPeerRevocation,
    ) => Effect.Effect<ReadonlyArray<AuthSessionId>, SqlError>;
    /**
     * Ends peer sessions and grants without a live binding, which predate bindings, or every one
     * when `all`. Other subjects, MCP clients among them, are never touched.
     */
    readonly revokeUnbound: (input: {
      readonly all: boolean;
    }) => Effect.Effect<ReadonlyArray<AuthSessionId>, SqlError>;
    readonly liveRefs: Effect.Effect<ReadonlyArray<DesktopPeerRef>, SqlError>;
    /** Remembers threads a peer has driven, whose agents may not reach linked environments. */
    readonly markThreads: (threadIds: ReadonlyArray<string>) => Effect.Effect<void, SqlError>;
    /** Whether a peer drove this thread or any thread it descends from. */
    readonly drivesThread: (threadId: string) => Effect.Effect<boolean, SqlError>;
  }
>()("t3/atum/desktopPeer/authority/DesktopPeerAuthority") {}

const make = Effect.gen(function* () {
  const sql = yield* SqlClient.SqlClient;
  const connector = yield* CurrentDesktopPeerConnector;
  const scope = yield* Effect.scope;
  // These are pending writes. Only successful persistence can retire a confirmed removal.
  const removed = new Map<string, DesktopPeerRevokeReason>();
  // Notices that may still name an assertion verified before them and not yet bound,
  // deduplicated by target tuple and capped so repeated revocations stay bounded.
  const MAX_RETAINED_NOTICES = 1024;
  const notices = new Map<string, DesktopPeerRevocation>();
  const noticeKey = (notice: DesktopPeerRevocation) =>
    `${notice.owner}\0${notice.targetDeviceId}\0${notice.callerId ?? "*"}\0${notice.reason}`;
  const noticeEndsBinding = (binding: DesktopPeerBinding) => {
    for (const notice of notices.values()) {
      if (revocationEnds(notice, binding)) return true;
    }
    return false;
  };
  // CLI commands may run against pre-008 databases before server startup applies Atum migrations.
  // Cache positive table existence only so newly migrated tables become visible immediately.
  const presentTables = new Set<string>();
  const hasTable = Effect.fnUntraced(function* (
    name: "atum_desktop_peer_bindings" | "atum_desktop_peer_threads",
  ) {
    if (presentTables.has(name)) return true;
    const rows = yield* sql<{ readonly present: number }>`
      SELECT 1 AS present FROM sqlite_master
      WHERE type = 'table' AND name = ${name}
    `;
    if (rows.length > 0) {
      presentTables.add(name);
      return true;
    }
    return false;
  });

  const nowIso = Effect.map(DateTime.now, DateTime.formatIso);

  const loadBinding = Effect.fnUntraced(function* (ref: DesktopPeerRef) {
    if (!(yield* hasTable("atum_desktop_peer_bindings"))) return undefined;
    const rows = yield* "sessionId" in ref
      ? sql<BindingRow>`
          SELECT binding.* FROM atum_desktop_peer_bindings binding
          JOIN auth_sessions session ON session.session_id = binding.session_id
          WHERE binding.session_id = ${ref.sessionId}
            AND binding.revoked_at IS NULL
            AND session.revoked_at IS NULL
            AND session.expires_at > ${yield* nowIso}
        `
      : sql<BindingRow>`
          SELECT * FROM atum_desktop_peer_bindings
          WHERE grant_id = ${ref.grantId}
            AND session_id IS NULL
            AND revoked_at IS NULL
            AND expires_at > ${yield* Clock.currentTimeMillis}
        `;
    return rows[0] === undefined ? undefined : toBinding(rows[0]);
  });

  const askDesktop = Effect.fnUntraced(
    function* (ref: DesktopPeerRef, action: DesktopPeerAction) {
      const binding = yield* loadBinding(ref);
      if (binding === undefined) return { status: "denied" } satisfies DesktopPeerRefAdmission;
      const { assertionId } = binding;
      const known = removed.get(assertionId);
      if (known !== undefined) {
        return { status: "revoked", reason: known, assertionId } satisfies DesktopPeerRefAdmission;
      }
      if (connector === null) return { status: "unavailable" } satisfies DesktopPeerRefAdmission;
      const answer = yield* connector.check({ action, binding });
      // A removal may arrive over authenticated loopback during the online check.
      const ended = removed.get(assertionId);
      if (ended !== undefined) {
        return { status: "revoked", reason: ended, assertionId } satisfies DesktopPeerRefAdmission;
      }
      if (answer.status !== "revoked") return answer;
      removed.set(assertionId, answer.reason);
      return { ...answer, assertionId } satisfies DesktopPeerRefAdmission;
    },
    Effect.catchCause((cause) =>
      Effect.logWarning("Desktop peer check failed", { cause }).pipe(
        Effect.as({ status: "unavailable" } satisfies DesktopPeerRefAdmission),
      ),
    ),
  );

  // Uses of one session that arrive while a check runs share the next one, never the running one.
  const lanes = new Map<string, { next: Deferred.Deferred<DesktopPeerRefAdmission> | undefined }>();
  const admit: DesktopPeerAuthority["Service"]["admit"] = (ref, action) =>
    Effect.suspend(() => {
      const key = `${action}:${"sessionId" in ref ? ref.sessionId : ref.grantId}`;
      const running = lanes.get(key);
      if (running !== undefined) {
        running.next ??= Deferred.makeUnsafe();
        return Deferred.await(running.next);
      }
      const first = Deferred.makeUnsafe<DesktopPeerRefAdmission>();
      const lane: { next: typeof first | undefined } = { next: first };
      lanes.set(key, lane);
      const drain = Effect.gen(function* () {
        while (lane.next !== undefined) {
          const waiting = lane.next;
          lane.next = undefined;
          yield* Deferred.succeed(waiting, yield* askDesktop(ref, action));
          if (action === "emit") yield* Effect.sleep(DESKTOP_PEER_LIMITS.emitGroupMs);
        }
        // Delete synchronously at loop exit while lane.next is undefined so a concurrent caller
        // never attaches to a draining lane and receives a spurious `unavailable`.
        if (lanes.get(key) === lane) {
          lanes.delete(key);
        }
      }).pipe(
        Effect.ensuring(
          Effect.suspend(() => {
            if (lanes.get(key) !== lane) return Effect.void;
            lanes.delete(key);
            return lane.next === undefined
              ? Effect.void
              : Deferred.succeed(lane.next, { status: "unavailable" });
          }),
        ),
      );
      return Effect.forkIn(drain, scope).pipe(Effect.andThen(Deferred.await(first)));
    });

  const grantRevoked = Symbol("grantRevoked");
  const bindGrant = Effect.fn("DesktopPeerAuthority.bindGrant")(function* <
    A extends { readonly id: string },
    E,
    R,
  >(binding: DesktopPeerBinding, issueGrant: Effect.Effect<A, E, R>) {
    return yield* Effect.gen(function* () {
      if (!(yield* hasTable("atum_desktop_peer_bindings"))) {
        return Option.none();
      }
      const used = yield* sql`
        SELECT 1 FROM atum_desktop_peer_bindings WHERE assertion_id = ${binding.assertionId}
      `;
      if (used.length > 0 || removed.has(binding.assertionId) || noticeEndsBinding(binding)) {
        return Option.none();
      }
      const grant = yield* issueGrant;
      // Re-check after issueGrant (which yields before INSERT) to close the revokeMatching TOCTOU window.
      if (removed.has(binding.assertionId) || noticeEndsBinding(binding)) {
        // A successful None here would commit the unbound pairing link.
        return yield* Effect.fail(grantRevoked);
      }
      yield* sql`
        INSERT INTO atum_desktop_peer_bindings ${sql.insert({
          assertion_id: binding.assertionId,
          grant_id: grant.id,
          session_id: null,
          owner: binding.owner,
          caller_kind: binding.callerKind,
          caller_id: binding.callerId,
          caller_enrollment_epoch: binding.callerEnrollmentEpoch,
          mobile_session_ref: binding.mobileSessionRef ?? null,
          target_device_id: binding.targetDeviceId,
          target_enrollment_epoch: binding.targetEnrollmentEpoch,
          target_route_epoch: binding.targetRouteEpoch,
          target_environment_id: binding.targetEnvironmentId,
          expires_at: binding.expiresAt,
          created_at: yield* Clock.currentTimeMillis,
          revoked_at: null,
          revoke_reason: null,
        })}
      `;
      return Option.some(grant);
    }).pipe(
      sql.withTransaction,
      Effect.catchIf(
        (error): error is typeof grantRevoked => error === grantRevoked,
        () => Effect.succeedNone,
      ),
      Effect.tap((issued) =>
        Effect.sync(() => {
          if (Option.isSome(issued)) {
            bindingRevision++;
            hasActiveDesktopPeers = true;
          }
        }),
      ),
    );
  });

  const grantOfCredential: DesktopPeerAuthority["Service"]["grantOfCredential"] = Effect.fn(
    "DesktopPeerAuthority.grantOfCredential",
  )(function* (credential) {
    // Pairing codes are matched as typed or pasted, so read them the way the grant store does.
    const compact = credential.replace(/[\s-]/g, "").toUpperCase();
    const rows = yield* sql<{ readonly id: string }>`
      SELECT id FROM auth_pairing_links
      WHERE credential IN (${credential}, ${compact}) AND subject = ${DESKTOP_PEER_PAIRING_SUBJECT}
    `;
    return rows[0]?.id;
  });

  const bindSession: DesktopPeerAuthority["Service"]["bindSession"] = Effect.fn(
    "DesktopPeerAuthority.bindSession",
  )(function* (grantId, sessionId) {
    if (!(yield* hasTable("atum_desktop_peer_bindings"))) {
      return yield* new DesktopPeerBindingLostError({});
    }
    const now = yield* Clock.currentTimeMillis;
    const bound = yield* sql`
      UPDATE atum_desktop_peer_bindings SET session_id = ${sessionId}
      WHERE grant_id = ${grantId} AND session_id IS NULL AND revoked_at IS NULL AND expires_at > ${now}
      RETURNING assertion_id
    `;
    if (bound.length === 0) return yield* new DesktopPeerBindingLostError({});
    bindingRevision++;
    hasActiveDesktopPeers = true;
  });

  const revoke: DesktopPeerAuthority["Service"]["revoke"] = Effect.fn(
    "DesktopPeerAuthority.revoke",
  )(function* (assertionId, reason) {
    removed.set(assertionId, reason);
    if (!(yield* hasTable("atum_desktop_peer_bindings"))) {
      removed.delete(assertionId);
      return Option.none();
    }
    const revokedAt = yield* nowIso;
    const now = yield* Clock.currentTimeMillis;
    const sessions = yield* sql.withTransaction(
      Effect.gen(function* () {
        yield* sql`
          UPDATE atum_desktop_peer_bindings SET revoked_at = ${now}, revoke_reason = ${reason}
          WHERE assertion_id = ${assertionId} AND revoked_at IS NULL
        `;
        yield* sql`
          UPDATE auth_pairing_links SET revoked_at = ${revokedAt}
          WHERE consumed_at IS NULL AND revoked_at IS NULL AND id =
            (SELECT grant_id FROM atum_desktop_peer_bindings WHERE assertion_id = ${assertionId})
        `;
        return yield* sql<{ readonly session_id: string }>`
          UPDATE auth_sessions SET revoked_at = ${revokedAt}
          WHERE revoked_at IS NULL AND session_id =
            (SELECT session_id FROM atum_desktop_peer_bindings WHERE assertion_id = ${assertionId})
          RETURNING session_id
        `;
      }),
    );
    removed.delete(assertionId);
    return Option.map(Option.fromNullishOr(sessions[0]), (row) =>
      AuthSessionId.make(row.session_id),
    );
  });

  const revokeMatching: DesktopPeerAuthority["Service"]["revokeMatching"] = Effect.fn(
    "DesktopPeerAuthority.revokeMatching",
  )(function* (notice) {
    const keepAfter = (yield* Clock.currentTimeMillis) - DESKTOP_PEER_LIMITS.maxAssertionLifetimeMs;
    // Before the read, so a grant being issued now is either listed below or refused.
    for (const [key, existing] of notices) {
      if (existing.issuedBefore <= keepAfter) {
        notices.delete(key);
      }
    }
    const key = noticeKey(notice);
    const prev = notices.get(key);
    notices.delete(key);
    notices.set(key, prev !== undefined && prev.issuedBefore > notice.issuedBefore ? prev : notice);
    while (notices.size > MAX_RETAINED_NOTICES) {
      const oldest = notices.keys().next().value;
      if (oldest === undefined) break;
      notices.delete(oldest);
    }
    if (!(yield* hasTable("atum_desktop_peer_bindings"))) {
      return [];
    }
    const rows = yield* sql<BindingRow>`
      SELECT * FROM atum_desktop_peer_bindings
      WHERE owner = ${notice.owner} AND target_device_id = ${notice.targetDeviceId}
        AND revoked_at IS NULL
    `;
    const closed = yield* Effect.forEach(
      rows.filter((row) => revocationEnds(notice, toBinding(row), row.created_at)),
      (row) => revoke(row.assertion_id, notice.reason),
    );
    return closed.flatMap(Option.toArray);
  });

  const revokeUnbound: DesktopPeerAuthority["Service"]["revokeUnbound"] = Effect.fn(
    "DesktopPeerAuthority.revokeUnbound",
  )(function* ({ all }) {
    const revokedAt = yield* nowIso;
    const now = yield* Clock.currentTimeMillis;
    const rows = yield* sql.withTransaction(
      Effect.gen(function* () {
        const [bindingsTable] = yield* sql<{ readonly present: number }>`
          SELECT 1 AS present FROM sqlite_master
          WHERE type = 'table' AND name = 'atum_desktop_peer_bindings'
        `;
        if (!bindingsTable) {
          // Pre-008 (0.1.49) databases have not yet migrated; fail closed on legacy unbound
          // desktop peer rows without mutating schema ahead of Desktop's pre-upgrade snapshot.
          yield* sql`
            UPDATE auth_pairing_links SET revoked_at = ${revokedAt}
            WHERE subject = ${DESKTOP_PEER_PAIRING_SUBJECT}
              AND consumed_at IS NULL AND revoked_at IS NULL
          `;
          return yield* sql<{ readonly session_id: string }>`
            UPDATE auth_sessions SET revoked_at = ${revokedAt}
            WHERE subject = ${DESKTOP_PEER_PAIRING_SUBJECT} AND revoked_at IS NULL
            RETURNING session_id
          `;
        }
        if (all) {
          yield* sql`
            UPDATE atum_desktop_peer_bindings
            SET revoked_at = ${now}, revoke_reason = 'company_restricted'
            WHERE revoked_at IS NULL
          `;
        }
        yield* sql`
          UPDATE auth_pairing_links SET revoked_at = ${revokedAt}
          WHERE subject = ${DESKTOP_PEER_PAIRING_SUBJECT}
            AND consumed_at IS NULL AND revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM atum_desktop_peer_bindings binding
              WHERE binding.grant_id = auth_pairing_links.id AND binding.revoked_at IS NULL
            )
        `;
        const sessions = yield* sql<{ readonly session_id: string }>`
          UPDATE auth_sessions SET revoked_at = ${revokedAt}
          WHERE subject = ${DESKTOP_PEER_PAIRING_SUBJECT} AND revoked_at IS NULL
            AND NOT EXISTS (
              SELECT 1 FROM atum_desktop_peer_bindings binding
              WHERE binding.session_id = auth_sessions.session_id AND binding.revoked_at IS NULL
            )
          RETURNING session_id
        `;
        // An expired assertion is refused by its own expiry, so its row no longer guards a replay.
        yield* sql`
          DELETE FROM atum_desktop_peer_bindings
          WHERE expires_at < ${now - Duration.toMillis(Duration.days(1))}
            AND NOT EXISTS (
              SELECT 1 FROM auth_sessions session
              WHERE session.session_id = atum_desktop_peer_bindings.session_id
                AND session.revoked_at IS NULL AND session.expires_at > ${revokedAt}
            )
        `;
        return sessions;
      }),
    );
    return rows.map((row) => AuthSessionId.make(row.session_id));
  });

  let hasActiveDesktopPeers: boolean | undefined;
  let bindingRevision = 0;

  const liveRefs = Effect.gen(function* () {
    if (hasActiveDesktopPeers === false) {
      return [] as ReadonlyArray<DesktopPeerRef>;
    }
    // An empty read started before a concurrent bind must not disable later ticks.
    const revision = bindingRevision;
    if (!(yield* hasTable("atum_desktop_peer_bindings"))) {
      if (revision === bindingRevision) hasActiveDesktopPeers = false;
      return [] as ReadonlyArray<DesktopPeerRef>;
    }
    const rows = yield* sql<{ readonly grant_id: string; readonly session_id: string | null }>`
      SELECT grant_id, session_id FROM atum_desktop_peer_bindings
      WHERE revoked_at IS NULL
        AND CASE WHEN session_id IS NULL
          THEN expires_at > ${yield* Clock.currentTimeMillis}
          ELSE session_id IN (
            SELECT session_id FROM auth_sessions
            WHERE revoked_at IS NULL AND expires_at > ${yield* nowIso}
          ) END
    `;
    if (revision === bindingRevision) hasActiveDesktopPeers = rows.length > 0;
    return rows.map((row): DesktopPeerRef =>
      row.session_id === null
        ? { grantId: row.grant_id }
        : { sessionId: AuthSessionId.make(row.session_id) },
    );
  }).pipe(Effect.withSpan("DesktopPeerAuthority.liveRefs"));

  let hasPeerThreads: boolean | undefined;
  let peerThreadsRevision = 0;

  const markThreads: DesktopPeerAuthority["Service"]["markThreads"] = Effect.fn(
    "DesktopPeerAuthority.markThreads",
  )(function* (threadIds) {
    if (threadIds.length === 0) return;
    if (!(yield* hasTable("atum_desktop_peer_threads"))) return;
    const now = yield* Clock.currentTimeMillis;
    for (const threadId of threadIds) {
      yield* sql`
        INSERT OR IGNORE INTO atum_desktop_peer_threads (thread_id, created_at)
        VALUES (${threadId}, ${now})
      `;
    }
    peerThreadsRevision++;
    hasPeerThreads = true;
  });

  const drivesThread: DesktopPeerAuthority["Service"]["drivesThread"] = Effect.fn(
    "DesktopPeerAuthority.drivesThread",
  )(function* (threadId) {
    if (hasPeerThreads === false) return false;
    const revision = peerThreadsRevision;
    if (!(yield* hasTable("atum_desktop_peer_threads"))) {
      if (revision === peerThreadsRevision) hasPeerThreads = false;
      return false;
    }
    if (hasPeerThreads === undefined) {
      const anyRow = yield* sql`SELECT 1 FROM atum_desktop_peer_threads LIMIT 1`;
      if (anyRow.length === 0) {
        if (revision === peerThreadsRevision) hasPeerThreads = false;
        return false;
      }
      if (revision === peerThreadsRevision) hasPeerThreads = true;
    }
    const rows = yield* sql`
      WITH RECURSIVE ancestors(thread_id, depth) AS (
        SELECT ${threadId}, 0
        UNION
        SELECT json_extract(thread.payload_json, '$.lineage.parentThreadId'), ancestors.depth + 1
        FROM orchestration_v2_projection_threads thread
        JOIN ancestors ON thread.thread_id = ancestors.thread_id
        WHERE json_extract(thread.payload_json, '$.lineage.parentThreadId') IS NOT NULL
          AND ancestors.depth < ${MAX_THREAD_ANCESTORS}
      )
      SELECT 1 FROM atum_desktop_peer_threads
      WHERE thread_id IN (SELECT thread_id FROM ancestors)
      LIMIT 1
    `;
    return rows.length > 0;
  });

  return DesktopPeerAuthority.of({
    admit,
    bindGrant,
    grantOfCredential,
    bindSession,
    revoke,
    revokeMatching,
    revokeUnbound,
    liveRefs,
    markThreads,
    drivesThread,
  });
});

export const layer = Layer.effect(DesktopPeerAuthority, make);
