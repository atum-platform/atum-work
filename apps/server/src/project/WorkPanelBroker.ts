// @effect-diagnostics nodeBuiltinImport:off -- Reads file hashes on disk for Tier 3/4 live-edit reconciliation.
import * as NodeCrypto from "node:crypto";

import type {
  IsoDateTime,
  ThreadId,
  WorkHeldPathSummary,
  WorkHeldPathWithOutcome,
  WorkPanelBrokerConnectInput,
  WorkPanelBrokerDedupQueryResponse,
  WorkPanelBrokerFlushResponse,
  WorkPanelBrokerLiveEditResponse,
  WorkPanelBrokerOpenFile,
  WorkPanelBrokerRespondInput,
  WorkPanelBrokerServerEvent,
} from "@t3tools/contracts";
import type * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as SynchronizedRef from "effect/SynchronizedRef";

import {
  assistantMutations,
  defaultResolveWorkspaceRoot,
  readRegularFileNoFollow,
  resolveWorkFileTarget,
  withFullSyncTransaction,
} from "./workFilePaths.ts";

export const WORK_PANEL_FLUSH_TIMEOUT_MS = 2_000;
export const WORK_PANEL_DEDUP_QUERY_TIMEOUT_MS = 2_000;

export class WorkPanelBrokerClientDisconnectedError extends Schema.TaggedError<WorkPanelBrokerClientDisconnectedError>()(
  "WorkPanelBrokerClientDisconnectedError",
  {
    connectionId: Schema.String,
    requestId: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkPanelBrokerTimeoutError extends Schema.TaggedError<WorkPanelBrokerTimeoutError>()(
  "WorkPanelBrokerTimeoutError",
  {
    connectionId: Schema.String,
    requestId: Schema.String,
    timeoutMs: Schema.Number,
    message: Schema.String,
  },
) {}

export class WorkPanelBrokerReconcileRequiredError extends Schema.TaggedError<WorkPanelBrokerReconcileRequiredError>()(
  "WorkPanelBrokerReconcileRequiredError",
  {
    threadId: Schema.String,
    path: Schema.String,
    requestId: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkPanelBrokerRequestNotFoundError extends Schema.TaggedError<WorkPanelBrokerRequestNotFoundError>()(
  "WorkPanelBrokerRequestNotFoundError",
  {
    requestId: Schema.String,
    message: Schema.String,
  },
) {}

export type WorkPanelBrokerInternalError =
  | WorkPanelBrokerClientDisconnectedError
  | WorkPanelBrokerTimeoutError
  | WorkPanelBrokerReconcileRequiredError
  | WorkPanelBrokerRequestNotFoundError;

export interface WorkPanelFlushConnectionAck {
  readonly connectionId: string;
  readonly windowId: string;
  readonly requestId: string;
  readonly diskSha256: string;
  readonly editorVersion: number;
}

export type WorkPanelFlushOutcome =
  | {
      readonly ok: true;
      readonly connections: ReadonlyArray<WorkPanelFlushConnectionAck>;
    }
  | {
      readonly ok: false;
      readonly reason:
        | "timeout"
        | "disconnected"
        | "dirty"
        | "conflict"
        | "failed"
        | "missing_hash";
      readonly connectionId: string;
      readonly message: string;
    };

export interface WorkPanelLiveEditDispatchInput {
  readonly threadId: ThreadId;
  readonly connectionId: string;
  readonly relativePath: string;
  readonly baseSha256: string;
  readonly expectedVersion: number;
  readonly selection?: string | undefined;
  readonly operation: string;
  readonly payload: unknown;
  readonly requestId?: string | undefined;
  readonly timeoutMs?: number | undefined;
}

export type WorkPanelConnectedEditorLookup =
  | {
      readonly status: "connected";
      readonly connectionId: string;
      readonly windowId: string;
      readonly openFile: WorkPanelBrokerOpenFile;
    }
  | {
      readonly status: "not_connected" | "file_not_open";
    };

export type WorkPanelLiveEditDispatchResult =
  | {
      readonly status: "acknowledged";
      readonly requestId: string;
      readonly editorVersion?: number | undefined;
      readonly result?: unknown;
      readonly replayed?: boolean | undefined;
    }
  | {
      readonly status: "stale_target";
      readonly requestId: string;
      readonly reason?: string | undefined;
      readonly currentSha256?: string | null | undefined;
      readonly editorVersion?: number | undefined;
    }
  | {
      readonly status: "fallback_to_file";
      readonly requestId: string;
      readonly reason: "connection_not_connected" | "disconnected_while_queued";
    }
  | {
      readonly status: "unknown_outcome";
      readonly requestId: string;
      readonly path: string;
      readonly baseSha256: string;
      readonly reason?:
        | "disconnected"
        | "timeout"
        | "failed"
        | "queue_closed"
        | "unexpected_response"
        | undefined;
    };

export type WorkPanelReconcileResult =
  | { readonly status: "clear" }
  | {
      readonly status: "applied";
      readonly proof: "write_log";
      readonly requestId: string;
      readonly savedSha256: string | null;
    }
  | {
      readonly status: "applied";
      readonly proof: "editor_dedup";
      readonly requestId: string;
      readonly version: number;
    }
  | {
      readonly status: "not_applied";
      readonly proof: "editor_dedup";
      readonly requestId: string;
    }
  | {
      readonly status: "not_on_disk";
      readonly proof: "file_hash";
      readonly requestId: string;
      readonly baseSha256: string | null;
      readonly currentSha256: string | null;
    }
  | {
      readonly status: "unknown_outcome";
      readonly proof: "file_changed_unlisted";
      readonly requestId: string;
      readonly baseSha256: string | null;
      readonly currentSha256: string | null;
    };

export interface WorkPanelBrokerHooks {
  /** Called while a live edit is in `queued` state (before durable `dispatched` commit and socket send). */
  readonly beforeLiveEditDispatch?: ((requestId: string) => Effect.Effect<void>) | undefined;
  /** Called immediately after the `dispatched` row commits and frame is offered to the socket queue. */
  readonly afterLiveEditDispatched?: ((requestId: string) => Effect.Effect<void>) | undefined;
}

interface LiveLogRow {
  readonly thread_id: string;
  readonly request_id: string;
  readonly kind: string;
  readonly path: string;
  readonly base_sha256: string | null;
  readonly result_sha256: string | null;
  readonly expected_version: number | null;
  readonly writer: string;
  readonly state: string;
  readonly live_request_ids: string | null;
  readonly window_id: string | null;
  readonly editor_instance_id: string | null;
  readonly at: string;
}

interface ClientConnection {
  readonly connectionId: string;
  readonly threadId: ThreadId;
  readonly windowId: string;
  readonly openFiles: ReadonlyMap<string, WorkPanelBrokerOpenFile>;
  readonly queue: Queue.Queue<WorkPanelBrokerServerEvent, Cause.Done>;
}

type PendingRequestKind = "flush" | "live_edit" | "dedup_query";

interface PendingRequest {
  readonly requestId: string;
  readonly kind: PendingRequestKind;
  readonly connectionId: string;
  readonly queue: ClientConnection["queue"];
  readonly threadId: ThreadId;
  readonly path: string;
  readonly baseSha256?: string | undefined;
  state: "queued" | "dispatched";
  readonly deferred: Deferred.Deferred<WorkPanelBrokerRespondInput, WorkPanelBrokerInternalError>;
}

interface BrokerState {
  readonly clients: ReadonlyMap<string, ClientConnection>;
  readonly pending: ReadonlyMap<string, PendingRequest>;
}

const parseJsonStringArray = (raw: string | null): ReadonlyArray<string> => {
  if (raw === null) return [];
  try {
    const parsed: unknown = JSON.parse(raw);
    return Array.isArray(parsed) ? parsed.filter((v): v is string => typeof v === "string") : [];
  } catch {
    return [];
  }
};

const normalizeRelativePath = (rawPath: string): string =>
  rawPath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/, "");

export class WorkPanelBroker extends Context.Service<
  WorkPanelBroker,
  {
    readonly connect: (
      connectionId: string,
      input: WorkPanelBrokerConnectInput,
    ) => Effect.Effect<Stream.Stream<WorkPanelBrokerServerEvent>>;
    readonly updateOpenFiles: (
      connectionId: string,
      threadId: ThreadId,
      openFiles: ReadonlyArray<WorkPanelBrokerOpenFile>,
    ) => Effect.Effect<void>;
    readonly disconnectConnection: (connectionId: string) => Effect.Effect<void>;
    readonly respond: (
      connectionId: string,
      response: WorkPanelBrokerRespondInput,
    ) => Effect.Effect<void, WorkPanelBrokerRequestNotFoundError>;
    readonly requestFlush: (input: {
      readonly threadId: ThreadId;
      readonly relativePath: string;
      readonly timeoutMs?: number | undefined;
    }) => Effect.Effect<WorkPanelFlushOutcome>;
    readonly dispatchLiveEdit: (
      input: WorkPanelLiveEditDispatchInput,
    ) => Effect.Effect<WorkPanelLiveEditDispatchResult, WorkPanelBrokerReconcileRequiredError>;
    readonly reconcilePath: (input: {
      readonly threadId: ThreadId;
      readonly workspaceRoot: string;
      readonly relativePath: string;
    }) => Effect.Effect<WorkPanelReconcileResult>;
    readonly listHeldPaths: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyArray<WorkHeldPathSummary>>;
    readonly listHeldPathsWithOutcomes: (
      threadId: ThreadId,
      workspaceRoot: string | null,
    ) => Effect.Effect<ReadonlyArray<WorkHeldPathWithOutcome>>;
    readonly getHeldPath: (
      threadId: ThreadId,
      relativePath: string,
    ) => Effect.Effect<WorkHeldPathSummary | undefined>;
    readonly getConnectedEditorCount: (
      threadId: ThreadId,
      relativePath: string,
    ) => Effect.Effect<number>;
    readonly getConnectedEditor: (
      threadId: ThreadId,
      relativePath: string,
      connectionId?: string | undefined,
    ) => Effect.Effect<WorkPanelConnectedEditorLookup>;
    readonly isFileDirty: (threadId: ThreadId, relativePath: string) => Effect.Effect<boolean>;
    readonly rebindOpenFile: (input: {
      readonly threadId: ThreadId;
      readonly from: string;
      readonly to: string;
    }) => Effect.Effect<void>;
  }
>()("t3/project/WorkPanelBroker") {}

export const makeWorkPanelBroker = Effect.fn("WorkPanelBroker.make")(function* (options: {
  readonly sql?: SqlClient.SqlClient | undefined;
  readonly hooks?: WorkPanelBrokerHooks | undefined;
  readonly nowIso?: (() => Effect.Effect<IsoDateTime>) | undefined;
}) {
  const sql = options.sql;
  const hooks = options.hooks;
  const nowIso: () => Effect.Effect<IsoDateTime> =
    options.nowIso ??
    (() => DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(now) as IsoDateTime)));

  // Fallback in-memory write-log mirror when constructed without SQLite (unit tests).
  const memoryLiveRows = new Map<string, LiveLogRow>();
  const memoryKey = (threadId: ThreadId, requestId: string) => `${threadId}\0${requestId}`;

  // Bounded LRU cache of settled live-edit results for idempotent duplicate `requestId` replay.
  const MAX_COMPLETED_LIVE_EDITS = 512;
  const completedLiveEdits = new Map<
    string,
    {
      readonly path: string;
      readonly operation: string;
      readonly result: Extract<
        WorkPanelLiveEditDispatchResult,
        { readonly status: "acknowledged" | "stale_target" }
      >;
    }
  >();
  const rememberCompletedLiveEdit = (
    threadId: ThreadId,
    requestId: string,
    path: string,
    operation: string,
    result: Extract<
      WorkPanelLiveEditDispatchResult,
      { readonly status: "acknowledged" | "stale_target" }
    >,
  ) => {
    const key = memoryKey(threadId, requestId);
    completedLiveEdits.delete(key);
    completedLiveEdits.set(key, { path, operation, result });
    if (completedLiveEdits.size > MAX_COMPLETED_LIVE_EDITS) {
      for (const oldest of completedLiveEdits.keys()) {
        completedLiveEdits.delete(oldest);
        if (completedLiveEdits.size <= MAX_COMPLETED_LIVE_EDITS) break;
      }
    }
  };

  const stateRef = yield* SynchronizedRef.make<BrokerState>({
    clients: new Map(),
    pending: new Map(),
  });

  const workspace = sql ? defaultResolveWorkspaceRoot(sql) : () => Effect.succeed(null);
  const resolvePath = (root: string | null, path: string) =>
    root === null
      ? Effect.succeed(normalizeRelativePath(path))
      : Effect.promise(() =>
          resolveWorkFileTarget(root, path).then(
            (target) => target.canonicalRelativePath,
            () => normalizeRelativePath(path),
          ),
        );
  const openFilesMap = Effect.fn("WorkPanelBroker.openFilesMap")(function* (
    threadId: ThreadId,
    files: ReadonlyArray<WorkPanelBrokerOpenFile>,
  ) {
    const root = yield* workspace(threadId);
    const map = new Map<string, WorkPanelBrokerOpenFile>();
    for (const file of files) {
      const path = yield* resolvePath(root, file.relativePath);
      map.set(path, file);
    }
    return map;
  });

  const findActiveHold = Effect.fn("WorkPanelBroker.findActiveHold")(function* (
    threadId: ThreadId,
    relativePath: string,
  ): Effect.fn.Return<LiveLogRow | undefined> {
    const normalized = normalizeRelativePath(relativePath);
    if (sql === undefined) {
      for (const row of memoryLiveRows.values()) {
        if (
          row.thread_id === threadId &&
          row.kind === "live" &&
          row.path === normalized &&
          (row.state === "dispatched" || row.state === "unknown_outcome")
        ) {
          return row;
        }
      }
      return undefined;
    }
    const rows = yield* sql<LiveLogRow>`
      SELECT
        thread_id, request_id, kind, path, base_sha256, result_sha256,
        expected_version, writer, state, live_request_ids, window_id,
        editor_instance_id, at
      FROM work_file_write_log
      WHERE thread_id = ${threadId}
        AND kind = 'live'
        AND path = ${normalized}
        AND state IN ('dispatched', 'unknown_outcome')
      ORDER BY at ASC
      LIMIT 1
    `.pipe(Effect.orDie);
    return rows[0];
  });

  const listActiveHolds = Effect.fn("WorkPanelBroker.listActiveHolds")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<ReadonlyArray<WorkHeldPathSummary>> {
    if (sql === undefined) {
      const out: WorkHeldPathSummary[] = [];
      for (const row of memoryLiveRows.values()) {
        if (
          row.thread_id === threadId &&
          row.kind === "live" &&
          (row.state === "dispatched" || row.state === "unknown_outcome")
        ) {
          out.push({
            requestId: row.request_id,
            path: row.path,
            baseSha256: row.base_sha256,
            expectedVersion: row.expected_version,
            state: row.state,
            at: row.at as IsoDateTime,
          });
        }
      }
      return out;
    }
    const rows = yield* sql<LiveLogRow>`
      SELECT
        thread_id, request_id, kind, path, base_sha256, result_sha256,
        expected_version, writer, state, live_request_ids, window_id,
        editor_instance_id, at
      FROM work_file_write_log
      WHERE thread_id = ${threadId}
        AND kind = 'live'
        AND state IN ('dispatched', 'unknown_outcome')
      ORDER BY at ASC
    `.pipe(Effect.orDie);
    return rows.map((row) => ({
      requestId: row.request_id,
      path: row.path,
      baseSha256: row.base_sha256,
      expectedVersion: row.expected_version,
      state: row.state === "dispatched" ? "dispatched" : "unknown_outcome",
      at: row.at as IsoDateTime,
    }));
  });

  const insertLiveRow = Effect.fn("WorkPanelBroker.insertLiveRow")(function* (row: {
    readonly threadId: ThreadId;
    readonly requestId: string;
    readonly path: string;
    readonly baseSha256: string;
    readonly expectedVersion: number;
    readonly state: "queued" | "dispatched";
    readonly windowId: string | null;
    readonly editorInstanceId: string | null;
    readonly at: IsoDateTime;
  }) {
    if (sql === undefined) {
      memoryLiveRows.set(memoryKey(row.threadId, row.requestId), {
        thread_id: row.threadId,
        request_id: row.requestId,
        kind: "live",
        path: row.path,
        base_sha256: row.baseSha256,
        result_sha256: null,
        expected_version: row.expectedVersion,
        writer: "assistant",
        state: row.state,
        live_request_ids: null,
        window_id: row.windowId,
        editor_instance_id: row.editorInstanceId,
        at: row.at,
      });
      return;
    }
    yield* withFullSyncTransaction(
      sql,
      sql`
        INSERT INTO work_file_write_log (
          thread_id, request_id, kind, path, base_sha256, result_sha256,
          temp_file_name, expected_version, writer, state, live_request_ids,
          window_id, editor_instance_id, at
        ) VALUES (
          ${row.threadId}, ${row.requestId}, 'live', ${row.path}, ${row.baseSha256}, NULL,
          NULL, ${row.expectedVersion}, 'assistant', ${row.state}, NULL,
          ${row.windowId}, ${row.editorInstanceId}, ${row.at}
        )
      `,
    ).pipe(Effect.orDie);
  });

  const updateLiveRowState = Effect.fn("WorkPanelBroker.updateLiveRowState")(function* (
    threadId: ThreadId,
    requestId: string,
    state: "dispatched" | "acknowledged" | "unknown_outcome" | "reconciled",
  ) {
    if (sql === undefined) {
      const existing = memoryLiveRows.get(memoryKey(threadId, requestId));
      if (existing !== undefined) {
        memoryLiveRows.set(memoryKey(threadId, requestId), { ...existing, state });
      }
      return;
    }
    yield* withFullSyncTransaction(
      sql,
      sql`
        UPDATE work_file_write_log
        SET state = ${state}
        WHERE thread_id = ${threadId}
          AND request_id = ${requestId}
          AND kind = 'live'
      `,
    ).pipe(Effect.orDie);
  });

  const deleteQueuedLiveRow = Effect.fn("WorkPanelBroker.deleteQueuedLiveRow")(function* (
    threadId: ThreadId,
    requestId: string,
  ) {
    if (sql === undefined) {
      const existing = memoryLiveRows.get(memoryKey(threadId, requestId));
      if (existing?.state === "queued") {
        memoryLiveRows.delete(memoryKey(threadId, requestId));
      }
      return;
    }
    yield* withFullSyncTransaction(
      sql,
      sql`
        DELETE FROM work_file_write_log
        WHERE thread_id = ${threadId}
          AND request_id = ${requestId}
          AND kind = 'live'
          AND state = 'queued'
      `,
    ).pipe(Effect.orDie);
  });

  const findCommittedWriteListingLiveRequest = Effect.fn(
    "WorkPanelBroker.findCommittedWriteListingLiveRequest",
  )(function* (threadId: ThreadId, path: string, liveRequestId: string) {
    if (sql === undefined) return undefined;
    const rows = yield* sql<{
      readonly request_id: string;
      readonly result_sha256: string | null;
      readonly live_request_ids: string | null;
    }>`
      SELECT request_id, result_sha256, live_request_ids
      FROM work_file_write_log
      WHERE thread_id = ${threadId}
        AND kind = 'write'
        AND path = ${path}
        AND state = 'committed'
        AND live_request_ids IS NOT NULL
      ORDER BY at DESC
    `.pipe(Effect.orDie);
    for (const row of rows) {
      if (parseJsonStringArray(row.live_request_ids).includes(liveRequestId)) {
        return {
          writeRequestId: row.request_id,
          resultSha256: row.result_sha256,
        };
      }
    }
    return undefined;
  });

  const failDisconnectedPending = Effect.fn("WorkPanelBroker.failDisconnectedPending")(function* (
    disconnected: ReadonlyArray<PendingRequest>,
  ) {
    for (const entry of disconnected) {
      if (entry.kind === "live_edit") {
        if (entry.state === "queued") {
          yield* deleteQueuedLiveRow(entry.threadId, entry.requestId);
        } else {
          yield* updateLiveRowState(entry.threadId, entry.requestId, "unknown_outcome");
        }
      }
      yield* Deferred.fail(
        entry.deferred,
        new WorkPanelBrokerClientDisconnectedError({
          connectionId: entry.connectionId,
          requestId: entry.requestId,
          message: `Work panel connection '${entry.connectionId}' disconnected while ${entry.kind} '${entry.requestId}' was ${entry.state}.`,
        }),
      );
    }
  });

  const disconnectQueue = Effect.fn("WorkPanelBroker.disconnectQueue")(function* (
    connectionId: string,
    queue?: ClientConnection["queue"],
  ) {
    type RemovedConnection = {
      readonly disconnected: ReadonlyArray<PendingRequest>;
      readonly closedQueue: ClientConnection["queue"] | undefined;
    };
    const removed = yield* SynchronizedRef.modify(
      stateRef,
      (current): readonly [RemovedConnection, BrokerState] => {
        const existing = current.clients.get(connectionId);
        if (existing === undefined) {
          return [{ disconnected: [], closedQueue: undefined }, current];
        }
        if (queue !== undefined && existing.queue !== queue) {
          return [{ disconnected: [], closedQueue: undefined }, current];
        }
        const clients = new Map(current.clients);
        clients.delete(connectionId);
        const pending = new Map(current.pending);
        const disconnected: PendingRequest[] = [];
        for (const [reqId, entry] of pending) {
          if (entry.queue !== existing.queue) continue;
          pending.delete(reqId);
          disconnected.push(entry);
        }
        return [
          { disconnected, closedQueue: existing.queue },
          { clients, pending },
        ];
      },
    );
    if (removed.closedQueue !== undefined) {
      yield* Queue.end(removed.closedQueue).pipe(Effect.ignore);
    }
    if (removed.disconnected.length > 0) {
      yield* failDisconnectedPending(removed.disconnected);
    }
  });

  const connect = Effect.fn("WorkPanelBroker.connect")(function* (
    connectionId: string,
    input: WorkPanelBrokerConnectInput,
  ) {
    const queue = yield* Queue.unbounded<WorkPanelBrokerServerEvent, Cause.Done>();
    const connection: ClientConnection = {
      connectionId,
      threadId: input.threadId,
      windowId: input.windowId,
      openFiles: yield* openFilesMap(input.threadId, input.openFiles),
      queue,
    };
    const key = memoryKey(input.threadId, connectionId);
    const replaced = yield* SynchronizedRef.modify(stateRef, (current) => {
      const prev = current.clients.get(key);
      const clients = new Map(current.clients);
      clients.set(key, connection);
      const pending = new Map(current.pending);
      const disconnected: PendingRequest[] = [];
      if (prev !== undefined) {
        for (const [reqId, entry] of pending) {
          if (entry.queue !== prev.queue) continue;
          pending.delete(reqId);
          disconnected.push(entry);
        }
      }
      return [
        { prev, disconnected },
        { clients, pending },
      ] as const;
    });
    if (replaced.prev !== undefined) {
      yield* Queue.end(replaced.prev.queue).pipe(Effect.ignore);
    }
    if (replaced.disconnected.length > 0) {
      yield* failDisconnectedPending(replaced.disconnected);
    }
    yield* Queue.offer(queue, { kind: "connected", connectionId });
    return Stream.fromQueue(queue).pipe(Stream.ensuring(disconnectQueue(key, queue)));
  });

  const updateOpenFiles = Effect.fn("WorkPanelBroker.updateOpenFiles")(function* (
    connectionId: string,
    threadId: ThreadId,
    openFiles: ReadonlyArray<WorkPanelBrokerOpenFile>,
  ) {
    const key = memoryKey(threadId, connectionId);
    const lease = (yield* SynchronizedRef.get(stateRef)).clients.get(key);
    if (!lease) return;
    const files = yield* openFilesMap(threadId, openFiles);
    yield* SynchronizedRef.update(stateRef, (current) => {
      if (current.clients.get(key)?.queue !== lease.queue) return current;
      const clients = new Map(current.clients);
      clients.set(key, { ...lease, openFiles: files });
      return { ...current, clients };
    });
  });

  const disconnectConnection = Effect.fn("WorkPanelBroker.disconnectConnection")(function* (
    connectionId: string,
  ) {
    for (const [key, client] of (yield* SynchronizedRef.get(stateRef)).clients) {
      if (client.connectionId === connectionId) yield* disconnectQueue(key, client.queue);
    }
    // Fail-fast any orphaned pending deferreds for this connectionId even if its clients entry was already evicted.
    const orphaned = yield* SynchronizedRef.modify(stateRef, (current) => {
      const removed: PendingRequest[] = [];
      let pending: Map<string, PendingRequest> | undefined;
      for (const [reqId, entry] of current.pending) {
        if (entry.connectionId !== connectionId) continue;
        pending ??= new Map(current.pending);
        pending.delete(reqId);
        removed.push(entry);
      }
      return [removed, pending === undefined ? current : { ...current, pending }] as const;
    });
    if (orphaned.length > 0) {
      yield* failDisconnectedPending(orphaned);
    }
  });

  const respond = Effect.fn("WorkPanelBroker.respond")(function* (
    connectionId: string,
    response: WorkPanelBrokerRespondInput,
  ) {
    const entry = yield* SynchronizedRef.modify(stateRef, (current) => {
      const found = current.pending.get(response.requestId);
      if (
        found === undefined ||
        found.connectionId !== connectionId ||
        found.state !== "dispatched" ||
        found.kind !== response.kind
      ) {
        return [undefined, current] as const;
      }
      const pending = new Map(current.pending);
      pending.delete(response.requestId);
      return [found, { ...current, pending }] as const;
    });
    if (entry === undefined) {
      return yield* new WorkPanelBrokerRequestNotFoundError({
        requestId: response.requestId,
        message: `No pending broker request '${response.requestId}' for connection '${connectionId}'.`,
      });
    }
    yield* Deferred.succeed(entry.deferred, response);
  });

  const sendDirectRequest = Effect.fn("WorkPanelBroker.sendDirectRequest")(function* (input: {
    readonly connection: ClientConnection;
    readonly requestId: string;
    readonly kind: "flush" | "dedup_query";
    readonly path: string;
    readonly event: WorkPanelBrokerServerEvent;
    readonly timeoutMs: number;
  }) {
    const deferred = yield* Deferred.make<
      WorkPanelBrokerRespondInput,
      WorkPanelBrokerInternalError
    >();
    const pendingEntry: PendingRequest = {
      requestId: input.requestId,
      kind: input.kind,
      connectionId: input.connection.connectionId,
      queue: input.connection.queue,
      threadId: input.connection.threadId,
      path: input.path,
      state: "dispatched",
      deferred,
    };
    const registered = yield* SynchronizedRef.modify(stateRef, (current) => {
      const active = current.clients.get(
        memoryKey(input.connection.threadId, input.connection.connectionId),
      );
      if (active === undefined || active.queue !== input.connection.queue) {
        return [false, current] as const;
      }
      const pending = new Map(current.pending);
      pending.set(input.requestId, pendingEntry);
      return [true, { ...current, pending }] as const;
    });
    if (!registered) {
      return yield* new WorkPanelBrokerClientDisconnectedError({
        connectionId: input.connection.connectionId,
        requestId: input.requestId,
        message: `Connection '${input.connection.connectionId}' closed before request '${input.requestId}' could be sent.`,
      });
    }
    const offered = yield* Queue.offer(input.connection.queue, input.event).pipe(
      Effect.orElseSucceed(() => false),
    );
    if (!offered) {
      yield* SynchronizedRef.update(stateRef, (current) => {
        if (!current.pending.has(input.requestId)) return current;
        const pending = new Map(current.pending);
        pending.delete(input.requestId);
        return { ...current, pending };
      });
      return yield* new WorkPanelBrokerClientDisconnectedError({
        connectionId: input.connection.connectionId,
        requestId: input.requestId,
        message: `Connection '${input.connection.connectionId}' queue closed.`,
      });
    }

    const result = yield* Deferred.await(deferred).pipe(
      Effect.timeoutOption(Duration.millis(input.timeoutMs)),
      Effect.ensuring(
        SynchronizedRef.update(stateRef, (current) => {
          if (current.pending.get(input.requestId) !== pendingEntry) return current;
          const pending = new Map(current.pending);
          pending.delete(input.requestId);
          return { ...current, pending };
        }),
      ),
    );
    if (Option.isNone(result)) {
      return yield* new WorkPanelBrokerTimeoutError({
        connectionId: input.connection.connectionId,
        requestId: input.requestId,
        timeoutMs: input.timeoutMs,
        message: `Work panel ${input.kind} request '${input.requestId}' timed out after ${input.timeoutMs}ms.`,
      });
    }
    return result.value;
  });

  const requestFlush = Effect.fn("WorkPanelBroker.requestFlush")(function* (input: {
    readonly threadId: ThreadId;
    readonly relativePath: string;
    readonly timeoutMs?: number | undefined;
  }): Effect.fn.Return<WorkPanelFlushOutcome> {
    const normalized = yield* resolvePath(yield* workspace(input.threadId), input.relativePath);
    const timeoutMs = input.timeoutMs ?? WORK_PANEL_FLUSH_TIMEOUT_MS;
    const state = yield* SynchronizedRef.get(stateRef);
    const holders: ClientConnection[] = [];
    for (const conn of state.clients.values()) {
      if (conn.threadId === input.threadId && conn.openFiles.has(normalized)) {
        holders.push(conn);
      }
    }
    if (holders.length === 0) {
      return { ok: true, connections: [] };
    }

    const results = yield* Effect.forEach(
      holders,
      (connection) =>
        Effect.gen(function* () {
          const requestId = `flush:${NodeCrypto.randomUUID()}`;
          const response = yield* sendDirectRequest({
            connection,
            requestId,
            kind: "flush",
            path: normalized,
            event: {
              kind: "flush",
              requestId,
              threadId: input.threadId,
              relativePath: connection.openFiles.get(normalized)!.relativePath,
            },
            timeoutMs,
          }).pipe(Effect.result);

          if (response._tag === "Failure") {
            const error = response.failure;
            if (error._tag === "WorkPanelBrokerTimeoutError") {
              return {
                ok: false as const,
                reason: "timeout" as const,
                connectionId: connection.connectionId,
                message: error.message,
              };
            }
            return {
              ok: false as const,
              reason: "disconnected" as const,
              connectionId: connection.connectionId,
              message: error.message,
            };
          }

          if (response.success.kind !== "flush") {
            return {
              ok: false as const,
              reason: "failed" as const,
              connectionId: connection.connectionId,
              message: `Unexpected broker response kind '${response.success.kind}' for flush.`,
            };
          }
          const flushResp: WorkPanelBrokerFlushResponse = response.success;
          if (flushResp.state !== "clean") {
            return {
              ok: false as const,
              reason: flushResp.state,
              connectionId: connection.connectionId,
              message: `Editor on connection '${connection.connectionId}' reported flush state '${flushResp.state}'.`,
            };
          }
          if (flushResp.diskSha256 === null) {
            return {
              ok: false as const,
              reason: "missing_hash" as const,
              connectionId: connection.connectionId,
              message: `Editor on connection '${connection.connectionId}' reported clean without a disk SHA-256.`,
            };
          }
          return {
            ok: true as const,
            ack: {
              connectionId: connection.connectionId,
              windowId: connection.windowId,
              requestId,
              diskSha256: flushResp.diskSha256,
              editorVersion: flushResp.editorVersion,
            } satisfies WorkPanelFlushConnectionAck,
          };
        }),
      { concurrency: "unbounded" },
    );

    const failure = results.find((item) => !item.ok);
    if (failure !== undefined && !failure.ok) {
      return failure;
    }
    const latest = yield* SynchronizedRef.get(stateRef);
    for (const holder of holders) {
      const active = latest.clients.get(memoryKey(holder.threadId, holder.connectionId));
      if (
        active?.queue !== holder.queue ||
        active.openFiles.get(normalized)?.editorInstanceId !==
          holder.openFiles.get(normalized)?.editorInstanceId
      ) {
        return {
          ok: false,
          reason: "disconnected",
          connectionId: holder.connectionId,
          message: "The editor changed while flushing.",
        };
      }
    }
    for (const active of latest.clients.values()) {
      if (
        active.threadId === input.threadId &&
        active.openFiles.has(normalized) &&
        !holders.some((h) => h.queue === active.queue)
      ) {
        return {
          ok: false,
          reason: "dirty",
          connectionId: active.connectionId,
          message: "Another editor opened while flushing.",
        };
      }
    }
    const acks = results.flatMap((item) => (item.ok ? [item.ack] : []));
    return { ok: true, connections: acks };
  });

  const dispatchLiveEdit = Effect.fn("WorkPanelBroker.dispatchLiveEdit")(function* (
    input: WorkPanelLiveEditDispatchInput,
  ): Effect.fn.Return<WorkPanelLiveEditDispatchResult, WorkPanelBrokerReconcileRequiredError> {
    const normalized = yield* resolvePath(yield* workspace(input.threadId), input.relativePath);
    const requestId = input.requestId ?? `live:${NodeCrypto.randomUUID()}`;

    // Refuse if path is already held by an unresolved live edit.
    const existingHold = yield* findActiveHold(input.threadId, normalized);
    if (existingHold !== undefined) {
      return yield* new WorkPanelBrokerReconcileRequiredError({
        threadId: input.threadId,
        path: normalized,
        requestId: existingHold.request_id,
        message: `Path '${normalized}' is held by unresolved live edit '${existingHold.request_id}'. Reconcile before issuing another edit.`,
      });
    }

    // Idempotent replay for an already-settled requestId on the same path and operation.
    if (input.requestId !== undefined) {
      const replayKey = memoryKey(input.threadId, requestId);
      const cached = completedLiveEdits.get(replayKey);
      if (cached !== undefined) {
        if (cached.path !== normalized || cached.operation !== input.operation) {
          return {
            status: "stale_target",
            requestId,
            reason: "duplicate_request_id_mismatch",
          };
        }
        completedLiveEdits.delete(replayKey);
        completedLiveEdits.set(replayKey, cached);
        return cached.result.status === "acknowledged"
          ? { ...cached.result, replayed: true }
          : cached.result;
      }
    }

    // Bind strictly to the initiating connectionId (never reroute to another window).
    const initialState = yield* SynchronizedRef.get(stateRef);
    const targetConn = initialState.clients.get(memoryKey(input.threadId, input.connectionId));
    if (targetConn === undefined || targetConn.threadId !== input.threadId) {
      return {
        status: "fallback_to_file",
        requestId,
        reason: "connection_not_connected",
      };
    }

    const openFile = targetConn.openFiles.get(normalized);
    if (
      !openFile ||
      (openFile.editorVersion !== undefined && openFile.editorVersion !== input.expectedVersion)
    ) {
      return {
        status: "stale_target",
        requestId,
        reason: "Editor or version changed.",
        ...(openFile?.editorVersion === undefined ? {} : { editorVersion: openFile.editorVersion }),
      };
    }
    const deferred = yield* Deferred.make<
      WorkPanelBrokerRespondInput,
      WorkPanelBrokerInternalError
    >();
    const pendingEntry: PendingRequest = {
      requestId,
      kind: "live_edit",
      connectionId: targetConn.connectionId,
      queue: targetConn.queue,
      threadId: input.threadId,
      path: normalized,
      baseSha256: input.baseSha256,
      state: "queued",
      deferred,
    };

    const timestamp = yield* nowIso();
    const send = yield* assistantMutations.withSingleKey(
      memoryKey(input.threadId, normalized),
      Effect.gen(function* () {
        const held = yield* findActiveHold(input.threadId, normalized);
        if (held) {
          return yield* new WorkPanelBrokerReconcileRequiredError({
            threadId: input.threadId,
            path: normalized,
            requestId: held.request_id,
            message: "Reconcile the previous live edit first.",
          });
        }
        const queued = yield* SynchronizedRef.modifyEffect(stateRef, (current) =>
          Effect.gen(function* () {
            if (
              current.clients.get(memoryKey(input.threadId, input.connectionId))?.queue !==
              targetConn.queue
            )
              return ["closed", current] as const;
            if (current.pending.has(requestId)) return ["duplicate", current] as const;
            const duplicate =
              sql === undefined
                ? memoryLiveRows.has(memoryKey(input.threadId, requestId))
                : (yield* sql`SELECT 1 FROM work_file_write_log WHERE thread_id = ${input.threadId} AND request_id = ${requestId}`.pipe(
                    Effect.orDie,
                  )).length > 0;
            if (duplicate) return ["duplicate", current] as const;
            yield* insertLiveRow({
              threadId: input.threadId,
              requestId,
              path: normalized,
              baseSha256: input.baseSha256,
              expectedVersion: input.expectedVersion,
              state: "queued",
              windowId: targetConn.windowId,
              editorInstanceId: openFile.editorInstanceId,
              at: timestamp,
            });
            const pending = new Map(current.pending);
            pending.set(requestId, pendingEntry);
            return ["queued", { ...current, pending }] as const;
          }),
        );
        if (queued !== "queued") return queued;
        if (hooks?.beforeLiveEditDispatch) yield* hooks.beforeLiveEditDispatch(requestId);

        // Serialize the durable transition and queue handoff with disconnect and
        // replacement. Until the handoff an editor switch cannot acquire this lease.
        return yield* SynchronizedRef.modifyEffect(stateRef, (current) =>
          Effect.gen(function* () {
            const active = current.clients.get(memoryKey(input.threadId, input.connectionId));
            if (
              active?.queue !== targetConn.queue ||
              current.pending.get(requestId) !== pendingEntry
            ) {
              yield* deleteQueuedLiveRow(input.threadId, requestId);
              return ["closed", current] as const;
            }
            const file = active.openFiles.get(normalized);
            if (
              file?.editorInstanceId !== openFile.editorInstanceId ||
              (file.editorVersion !== undefined && file.editorVersion !== input.expectedVersion)
            ) {
              yield* deleteQueuedLiveRow(input.threadId, requestId);
              const pending = new Map(current.pending);
              pending.delete(requestId);
              return ["stale", { ...current, pending }] as const;
            }
            yield* updateLiveRowState(input.threadId, requestId, "dispatched");
            pendingEntry.state = "dispatched";
            const offered = yield* Queue.offer(targetConn.queue, {
              kind: "live_edit",
              requestId,
              threadId: input.threadId,
              relativePath: file.relativePath,
              baseSha256: input.baseSha256,
              expectedVersion: input.expectedVersion,
              ...(input.selection === undefined ? {} : { selection: input.selection }),
              operation: input.operation,
              payload: input.payload as never,
            });
            if (!offered) {
              yield* updateLiveRowState(input.threadId, requestId, "unknown_outcome");
              const pending = new Map(current.pending);
              pending.delete(requestId);
              return ["unknown", { ...current, pending }] as const;
            }
            return ["sent", current] as const;
          }),
        );
      }).pipe(Effect.uninterruptible),
    );
    if (send === "closed")
      return { status: "fallback_to_file", requestId, reason: "disconnected_while_queued" };
    if (send === "stale" || send === "duplicate")
      return { status: "stale_target", requestId, reason: send };
    if (send === "unknown")
      return {
        status: "unknown_outcome",
        requestId,
        path: normalized,
        baseSha256: input.baseSha256,
        reason: "queue_closed",
      };

    if (hooks?.afterLiveEditDispatched !== undefined) {
      yield* hooks.afterLiveEditDispatched(requestId);
    }

    const waitEffect = Deferred.await(deferred);
    const awaited =
      input.timeoutMs === undefined
        ? yield* waitEffect.pipe(Effect.asSome, Effect.result)
        : yield* waitEffect.pipe(
            Effect.timeoutOption(Duration.millis(input.timeoutMs)),
            Effect.result,
          );

    if (awaited._tag === "Failure") {
      // Disconnect already recorded the outcome. A reconciling save may have since lifted it.
      return {
        status: "unknown_outcome",
        requestId,
        path: normalized,
        baseSha256: input.baseSha256,
        reason: "disconnected",
      };
    }

    if (Option.isNone(awaited.success)) {
      // Timed out after dispatch -> outcome is unknown; remove pending and hold path.
      yield* SynchronizedRef.update(stateRef, (current) => {
        if (current.pending.get(requestId) !== pendingEntry) return current;
        const pending = new Map(current.pending);
        pending.delete(requestId);
        return { ...current, pending };
      });
      yield* updateLiveRowState(input.threadId, requestId, "unknown_outcome");
      return {
        status: "unknown_outcome",
        requestId,
        path: normalized,
        baseSha256: input.baseSha256,
        reason: "timeout",
      };
    }

    const resp = awaited.success.value;
    if (resp.kind !== "live_edit") {
      yield* updateLiveRowState(input.threadId, requestId, "unknown_outcome");
      return {
        status: "unknown_outcome",
        requestId,
        path: normalized,
        baseSha256: input.baseSha256,
        reason: "unexpected_response",
      };
    }

    const liveResp: WorkPanelBrokerLiveEditResponse = resp;
    if (liveResp.status === "applied") {
      yield* updateLiveRowState(input.threadId, requestId, "acknowledged");
      const ackResult: Extract<
        WorkPanelLiveEditDispatchResult,
        { readonly status: "acknowledged" }
      > = {
        status: "acknowledged",
        requestId,
        ...(liveResp.editorVersion === undefined ? {} : { editorVersion: liveResp.editorVersion }),
        ...(liveResp.result === undefined ? {} : { result: liveResp.result }),
      };
      rememberCompletedLiveEdit(input.threadId, requestId, normalized, input.operation, ackResult);
      return ackResult;
    }
    if (liveResp.status === "stale_target") {
      // Editor explicitly rejected before applying -> safe to release (acknowledged/not applied).
      yield* updateLiveRowState(input.threadId, requestId, "acknowledged");
      const staleResult: Extract<
        WorkPanelLiveEditDispatchResult,
        { readonly status: "stale_target" }
      > = {
        status: "stale_target",
        requestId,
        ...(liveResp.reason === undefined ? {} : { reason: liveResp.reason }),
        ...(liveResp.currentSha256 === undefined ? {} : { currentSha256: liveResp.currentSha256 }),
        ...(liveResp.editorVersion === undefined ? {} : { editorVersion: liveResp.editorVersion }),
      };
      rememberCompletedLiveEdit(
        input.threadId,
        requestId,
        normalized,
        input.operation,
        staleResult,
      );
      return staleResult;
    }
    // Failed with ambiguous state -> treat as unknown_outcome to stay safe.
    yield* updateLiveRowState(input.threadId, requestId, "unknown_outcome");
    return {
      status: "unknown_outcome",
      requestId,
      path: normalized,
      baseSha256: input.baseSha256,
      reason: "failed",
    };
  });

  const reconcilePath = Effect.fn("WorkPanelBroker.reconcilePath")(function* (input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string;
    readonly relativePath: string;
  }): Effect.fn.Return<WorkPanelReconcileResult> {
    const normalized = yield* resolvePath(yield* workspace(input.threadId), input.relativePath);
    const held = yield* findActiveHold(input.threadId, normalized);
    if (held === undefined) {
      return { status: "clear" };
    }

    // Tier 1: Durable write-log record listing `requestId` in `live_request_ids`.
    const committedWrite = yield* findCommittedWriteListingLiveRequest(
      input.threadId,
      held.path,
      held.request_id,
    );
    if (committedWrite !== undefined) {
      yield* updateLiveRowState(input.threadId, held.request_id, "reconciled");
      return {
        status: "applied",
        proof: "write_log",
        requestId: held.request_id,
        savedSha256: committedWrite.resultSha256,
      };
    }

    // Tier 2: Same windowId + editorInstanceId reconnected -> query 64-entry dedup memory.
    if (held.window_id !== null && held.editor_instance_id !== null) {
      const state = yield* SynchronizedRef.get(stateRef);
      let matchingConn: ClientConnection | undefined;
      for (const conn of state.clients.values()) {
        if (conn.threadId !== input.threadId || conn.windowId !== held.window_id) continue;
        const openFile = conn.openFiles.get(normalized);
        if (openFile?.editorInstanceId === held.editor_instance_id) {
          matchingConn = conn;
          break;
        }
      }
      if (matchingConn !== undefined) {
        const queryReqId = `dedup:${NodeCrypto.randomUUID()}`;
        const queryResult = yield* sendDirectRequest({
          connection: matchingConn,
          requestId: queryReqId,
          kind: "dedup_query",
          path: normalized,
          event: {
            kind: "dedup_query",
            requestId: queryReqId,
            threadId: input.threadId,
            relativePath: matchingConn.openFiles.get(normalized)!.relativePath,
            queryRequestId: held.request_id,
          },
          timeoutMs: WORK_PANEL_DEDUP_QUERY_TIMEOUT_MS,
        }).pipe(Effect.result);

        if (queryResult._tag === "Success" && queryResult.success.kind === "dedup_query") {
          const dedupResp: WorkPanelBrokerDedupQueryResponse = queryResult.success;
          const returned = (yield* SynchronizedRef.get(stateRef)).clients.get(
            memoryKey(input.threadId, matchingConn.connectionId),
          );
          const sameBuffer =
            returned?.queue === matchingConn.queue &&
            returned.openFiles.get(normalized)?.editorInstanceId === held.editor_instance_id;
          if (sameBuffer && dedupResp.found && dedupResp.outcome === "applied") {
            yield* updateLiveRowState(input.threadId, held.request_id, "reconciled");
            return {
              status: "applied",
              proof: "editor_dedup",
              requestId: held.request_id,
              version: dedupResp.editorVersion ?? held.expected_version ?? 0,
            };
          }
          if (sameBuffer && dedupResp.found && dedupResp.outcome === "not_applied") {
            yield* updateLiveRowState(input.threadId, held.request_id, "reconciled");
            return {
              status: "not_applied",
              proof: "editor_dedup",
              requestId: held.request_id,
            };
          }
        }
      }
    }

    // Tier 3 & 4: File-hash check on disk (hold stays in both cases until reconciled with `reconciles`).
    const currentSha256 = yield* Effect.tryPromise({
      try: async () => {
        const resolved = await resolveWorkFileTarget(input.workspaceRoot, normalized);
        const read = await readRegularFileNoFollow(resolved.realTargetPath);
        return read.exists ? read.sha256 : null;
      },
      catch: () => null,
    }).pipe(Effect.orElseSucceed(() => null));

    if (currentSha256 !== null && held.base_sha256 !== null && currentSha256 === held.base_sha256) {
      return {
        status: "not_on_disk",
        proof: "file_hash",
        requestId: held.request_id,
        baseSha256: held.base_sha256,
        currentSha256,
      };
    }

    return {
      status: "unknown_outcome",
      proof: "file_changed_unlisted",
      requestId: held.request_id,
      baseSha256: held.base_sha256,
      currentSha256,
    };
  });

  const getHeldPath = Effect.fn("WorkPanelBroker.getHeldPath")(function* (
    threadId: ThreadId,
    relativePath: string,
  ): Effect.fn.Return<WorkHeldPathSummary | undefined> {
    const row = yield* findActiveHold(threadId, relativePath);
    if (row === undefined) return undefined;
    return {
      requestId: row.request_id,
      path: row.path,
      baseSha256: row.base_sha256,
      expectedVersion: row.expected_version,
      state: row.state === "dispatched" ? "dispatched" : "unknown_outcome",
      at: row.at as IsoDateTime,
    };
  });

  const getConnectedEditorCount = Effect.fn("WorkPanelBroker.getConnectedEditorCount")(function* (
    threadId: ThreadId,
    relativePath: string,
  ) {
    const normalized = normalizeRelativePath(relativePath);
    const state = yield* SynchronizedRef.get(stateRef);
    let count = 0;
    for (const conn of state.clients.values()) {
      if (conn.threadId === threadId && conn.openFiles.has(normalized)) {
        count += 1;
      }
    }
    return count;
  });

  const getConnectedEditor = Effect.fn("WorkPanelBroker.getConnectedEditor")(function* (
    threadId: ThreadId,
    relativePath: string,
    connectionId?: string | undefined,
  ): Effect.fn.Return<WorkPanelConnectedEditorLookup> {
    const normalized = yield* resolvePath(yield* workspace(threadId), relativePath);
    const state = yield* SynchronizedRef.get(stateRef);
    // A unique open editor is still not proof that its window sent this turn.
    if (connectionId === undefined) return { status: "not_connected" };
    const conn = state.clients.get(memoryKey(threadId, connectionId));
    if (conn === undefined || conn.threadId !== threadId) {
      return { status: "not_connected" };
    }
    const openFile = conn.openFiles.get(normalized);
    if (openFile === undefined) {
      return { status: "file_not_open" };
    }
    return {
      status: "connected",
      connectionId: conn.connectionId,
      windowId: conn.windowId,
      openFile,
    };
  });

  const isFileDirty = Effect.fn("WorkPanelBroker.isFileDirty")(function* (
    threadId: ThreadId,
    relativePath: string,
  ) {
    const normalized = normalizeRelativePath(relativePath);
    const state = yield* SynchronizedRef.get(stateRef);
    for (const conn of state.clients.values()) {
      if (conn.threadId === threadId && conn.openFiles.get(normalized)?.dirty === true) {
        return true;
      }
    }
    return false;
  });

  const rebindOpenFile = Effect.fn("WorkPanelBroker.rebindOpenFile")(function* (input: {
    readonly threadId: ThreadId;
    readonly from: string;
    readonly to: string;
  }) {
    const normalizedFrom = normalizeRelativePath(input.from);
    const normalizedTo = normalizeRelativePath(input.to);
    if (normalizedFrom === normalizedTo) return;
    yield* SynchronizedRef.update(stateRef, (current) => {
      const clients = new Map(current.clients);
      let changed = false;
      for (const [key, conn] of clients) {
        if (conn.threadId !== input.threadId) continue;
        const existing = conn.openFiles.get(normalizedFrom);
        if (existing === undefined) continue;
        const nextOpenFiles = new Map(conn.openFiles);
        nextOpenFiles.delete(normalizedFrom);
        nextOpenFiles.set(normalizedTo, {
          ...existing,
          relativePath: input.to,
        });
        clients.set(key, { ...conn, openFiles: nextOpenFiles });
        changed = true;
      }
      return changed ? { ...current, clients } : current;
    });
  });

  const listHeldPathsWithOutcomes = Effect.fn("WorkPanelBroker.listHeldPathsWithOutcomes")(
    function* (
      threadId: ThreadId,
      workspaceRoot: string | null,
    ): Effect.fn.Return<ReadonlyArray<WorkHeldPathWithOutcome>> {
      const holds = yield* listActiveHolds(threadId);
      if (holds.length === 0) return [];
      const out: WorkHeldPathWithOutcome[] = [];
      for (const hold of holds) {
        const committedWrite = yield* findCommittedWriteListingLiveRequest(
          threadId,
          hold.path,
          hold.requestId,
        );
        if (committedWrite !== undefined) {
          out.push({
            ...hold,
            reconciliationOutcome: "applied",
            currentSha256: committedWrite.resultSha256,
          });
          continue;
        }
        if (workspaceRoot !== null) {
          const currentSha256 = yield* Effect.tryPromise({
            try: async () => {
              const resolved = await resolveWorkFileTarget(workspaceRoot, hold.path);
              const read = await readRegularFileNoFollow(resolved.realTargetPath);
              return read.exists ? read.sha256 : null;
            },
            catch: () => null,
          }).pipe(Effect.orElseSucceed(() => null));
          if (
            currentSha256 !== null &&
            hold.baseSha256 !== null &&
            currentSha256 === hold.baseSha256
          ) {
            out.push({
              ...hold,
              reconciliationOutcome: "not_on_disk",
              currentSha256,
            });
            continue;
          }
          out.push({
            ...hold,
            reconciliationOutcome: hold.state === "dispatched" ? "dispatched" : "unknown_outcome",
            currentSha256,
          });
          continue;
        }
        out.push({
          ...hold,
          reconciliationOutcome: hold.state,
        });
      }
      return out;
    },
  );

  return WorkPanelBroker.of({
    connect,
    updateOpenFiles,
    disconnectConnection,
    respond,
    requestFlush,
    dispatchLiveEdit,
    reconcilePath,
    listHeldPaths: listActiveHolds,
    listHeldPathsWithOutcomes,
    getHeldPath,
    getConnectedEditorCount,
    getConnectedEditor,
    isFileDirty,
    rebindOpenFile,
  });
});

export const layer = Layer.effect(WorkPanelBroker, makeWorkPanelBroker({}));

export const layerSql = Layer.effect(
  WorkPanelBroker,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    return yield* makeWorkPanelBroker({ sql });
  }),
);
