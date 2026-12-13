// @effect-diagnostics nodeBuiltinImport:off -- Atomic file writes, fsync, O_NOFOLLOW reads, CoW history clones, and crash recovery.
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type {
  IsoDateTime,
  ThreadId,
  WorkFileHistoryEntry,
  WorkFileHistoryWriter,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";

import * as WorkPanelBroker from "./WorkPanelBroker.ts";
import type * as WorkPanelService from "./WorkPanelService.ts";
import { rebindWorkArtifactPath, withWorkArtifactSettlementGate } from "./workStarterRename.ts";
import {
  assistantMutations,
  CanonicalFileLockRegistry,
  verifiedHistoryDirectory,
  fsyncDirectory,
  historyDirectoryForFile,
  isValidSha256Hex,
  isWorkTempFileName,
  readRegularFileNoFollow,
  resolveWorkFileTarget,
  defaultResolveWorkspaceRoot,
  sha256Hex,
  tempFileNameForRequestId,
  withFullSyncTransaction,
  WorkTargetPathError,
} from "./workFilePaths.ts";

export const WORK_HISTORY_RING_BUFFER_MAX = 20;
export const WORK_TURN_START_SNAPSHOT_MAX_FILES = 32;
export const WORK_WRITE_LOG_PRUNE_MAX_AGE_MS = 24 * 60 * 60 * 1000;
export const WORK_WRITE_LOG_PRUNE_KEEP_NEWEST_PER_THREAD = 512;

export type WorkFileWriterRole = "user" | "assistant" | "restore";

export class WorkFileMissingBaseError extends Schema.TaggedError<WorkFileMissingBaseError>()(
  "WorkFileMissingBaseError",
  {
    relativePath: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkFileAlreadyExistsError extends Schema.TaggedError<WorkFileAlreadyExistsError>()(
  "WorkFileAlreadyExistsError",
  {
    relativePath: Schema.String,
    currentSha256: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

export class WorkFileStaleBaseError extends Schema.TaggedError<WorkFileStaleBaseError>()(
  "WorkFileStaleBaseError",
  {
    relativePath: Schema.String,
    baseSha256: Schema.NullOr(Schema.String),
    currentSha256: Schema.NullOr(Schema.String),
    message: Schema.String,
  },
) {}

export class WorkFileFlushConflictError extends Schema.TaggedError<WorkFileFlushConflictError>()(
  "WorkFileFlushConflictError",
  {
    relativePath: Schema.String,
    reason: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkFileReconcileRequiredError extends Schema.TaggedError<WorkFileReconcileRequiredError>()(
  "WorkFileReconcileRequiredError",
  {
    threadId: Schema.String,
    relativePath: Schema.String,
    requestId: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkFileInvalidPathError extends Schema.TaggedError<WorkFileInvalidPathError>()(
  "WorkFileInvalidPathError",
  {
    relativePath: Schema.String,
    message: Schema.String,
  },
) {}

export class WorkFileNotFoundError extends Schema.TaggedError<WorkFileNotFoundError>()(
  "WorkFileNotFoundError",
  {
    relativePath: Schema.String,
    entryId: Schema.optionalKey(Schema.String),
    message: Schema.String,
  },
) {}

export class WorkFileIoError extends Schema.TaggedError<WorkFileIoError>()("WorkFileIoError", {
  relativePath: Schema.String,
  operation: Schema.String,
  message: Schema.String,
  cause: Schema.optional(Schema.Defect()),
}) {}

export type WorkFileWriteError =
  | WorkFileMissingBaseError
  | WorkFileAlreadyExistsError
  | WorkFileStaleBaseError
  | WorkFileFlushConflictError
  | WorkFileReconcileRequiredError
  | WorkFileInvalidPathError
  | WorkFileNotFoundError
  | WorkFileIoError;

export interface WorkFileWriteInput {
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly relativePath: string;
  /** Required SHA-256 hex of predecessor bytes, or `null` ONLY for exclusive create. */
  readonly baseSha256: string | null;
  readonly contents: Uint8Array;
  readonly writer: WorkFileWriterRole;
  readonly requestId: string;
  /** Live-edit requestIds whose mutations are first persisted in this save (§5.5). */
  readonly liveRequestIds?: ReadonlyArray<string> | undefined;
  /** Required on `assistant` writes to a path with an unresolved live-edit hold (§5.5). */
  readonly reconciles?: string | undefined;
  readonly flushTimeoutMs?: number | undefined;
}

export type WorkFileWriteResult =
  | {
      readonly status: "committed";
      readonly relativePath: string;
      readonly resultSha256: string;
      readonly previousSha256: string | null;
      readonly historyEntryId: string | null;
    }
  | {
      readonly status: "already_committed";
      readonly relativePath: string;
      readonly resultSha256: string;
      readonly currentSha256: string | null;
    };

export interface WorkFileRenameStarterInput {
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly fromRelativePath: string;
  readonly toRelativePath: string;
  readonly workPanel?: WorkPanelService.WorkPanelService["Service"] | undefined;
}

export type WorkFileRenameStarterResult =
  | {
      readonly status: "renamed";
      readonly from: string;
      readonly to: string;
      readonly revision: number;
      readonly artifactId: string;
      readonly historyMoved: boolean;
    }
  | {
      readonly status: "noop";
      readonly reason: "same_path" | "source_missing" | "target_exists";
      readonly from: string;
      readonly to: string;
    };

export interface WorkFileRecoveryReport {
  readonly rolledBackPrepared: number;
  readonly promotedCommitted: number;
  readonly removedOrphanTemps: number;
  readonly transitionedDispatchedLive: number;
}

export interface WorkFilePruneReport {
  readonly deletedRows: number;
}

export class WorkFileFaultError extends Schema.TaggedError<WorkFileFaultError>()(
  "WorkFileFaultError",
  {
    message: Schema.String,
  },
) {}

export interface WorkFileWriterFaultHooks {
  readonly afterTempWrittenBeforePrepared?:
    | ((ctx: {
        readonly requestId: string;
        readonly tempFilePath: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly afterPreparedBeforeHistory?:
    | ((ctx: {
        readonly requestId: string;
        readonly tempFilePath: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly afterHistoryBeforeRename?:
    | ((ctx: {
        readonly requestId: string;
        readonly tempFilePath: string;
        readonly historyEntryPath: string | null;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly afterRenameBeforeCommitted?:
    | ((ctx: {
        readonly requestId: string;
        readonly realTargetPath: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly afterCommittedBeforeReturn?:
    | ((ctx: {
        readonly requestId: string;
        readonly resultSha256: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly onRecoveryStep?:
    | ((step: {
        readonly action:
          | "delete_prepared_row"
          | "unlink_temp_file"
          | "mark_committed"
          | "unlink_orphan_temp";
        readonly requestId?: string;
        readonly tempFilePath?: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
  readonly afterRecoveryDeletePreparedBeforeUnlink?:
    | ((ctx: {
        readonly requestId: string;
        readonly tempFilePath: string;
      }) => Effect.Effect<void, WorkFileFaultError>)
    | undefined;
}

interface WriteLogRow {
  readonly thread_id: string;
  readonly request_id: string;
  readonly kind: string;
  readonly path: string;
  readonly base_sha256: string | null;
  readonly result_sha256: string | null;
  readonly temp_file_name: string | null;
  readonly expected_version: number | null;
  readonly writer: string;
  readonly state: string;
  readonly live_request_ids: string | null;
  readonly at: string;
}

const HISTORY_FILENAME_PATTERN =
  /^(\d{8}T\d{9}Z)-(\d{4})-(user|assistant|restore|turnstart)(\.[^/\\]+)?$/;
const isWorkTargetPathError = Schema.is(WorkTargetPathError);

const formatCompactUtcTimestamp = (epochMs: number): string => {
  const parts = DateTime.toPartsUtc(DateTime.makeUnsafe(epochMs));
  const pad = (value: number, width = 2) => String(value).padStart(width, "0");
  return (
    `${parts.year}` +
    `${pad(parts.month)}` +
    `${pad(parts.day)}T` +
    `${pad(parts.hour)}` +
    `${pad(parts.minute)}` +
    `${pad(parts.second)}` +
    `${pad(parts.millisecond, 3)}Z`
  );
};

const formatIsoFromEpochMs = (epochMs: number): IsoDateTime =>
  DateTime.formatIso(DateTime.makeUnsafe(epochMs)) as IsoDateTime;

const encodeLiveRequestIdsJson = (
  liveRequestIds: ReadonlyArray<string> | undefined,
): string | null =>
  liveRequestIds !== undefined && liveRequestIds.length > 0 ? JSON.stringify(liveRequestIds) : null;

const parseHistoryEntryFileName = (
  entryId: string,
): { readonly timestamp: string; readonly writer: WorkFileHistoryWriter } | null => {
  const match = HISTORY_FILENAME_PATTERN.exec(entryId);
  if (!match) return null;
  return {
    timestamp: match[1]!,
    writer: match[3] as WorkFileHistoryWriter,
  };
};

const copyFileCowClone = async (sourcePath: string, destinationPath: string): Promise<void> => {
  try {
    await NodeFSP.copyFile(
      sourcePath,
      destinationPath,
      NodeFS.constants.COPYFILE_FICLONE | NodeFS.constants.COPYFILE_EXCL,
    );
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "EXDEV" || code === "ENOTSUP" || code === "ENOSYS" || code === "EINVAL") {
      await NodeFSP.copyFile(sourcePath, destinationPath, NodeFS.constants.COPYFILE_EXCL);
      return;
    }
    throw error;
  }
};

export class WorkFileWriter extends Context.Service<
  WorkFileWriter,
  {
    readonly write: (
      input: WorkFileWriteInput,
    ) => Effect.Effect<WorkFileWriteResult, WorkFileWriteError>;
    readonly recover: (options?: {
      readonly knownWorkspaceRoots?: ReadonlyArray<string> | undefined;
    }) => Effect.Effect<WorkFileRecoveryReport>;
    readonly pruneWriteLog: (options?: {
      readonly nowMs?: number | undefined;
      readonly maxAgeMs?: number | undefined;
      readonly keepNewestPerThread?: number | undefined;
    }) => Effect.Effect<WorkFilePruneReport>;
    readonly deleteThreadLog: (threadId: ThreadId) => Effect.Effect<void>;
    readonly snapshotTurnStart: (input: {
      readonly threadId: ThreadId;
      readonly workspaceRoot: string;
      readonly openRelativePaths: ReadonlyArray<string>;
    }) => Effect.Effect<ReadonlyArray<string>>;
    readonly listHistory: (input: {
      readonly workspaceRoot: string;
      readonly relativePath: string;
    }) => Effect.Effect<ReadonlyArray<WorkFileHistoryEntry>, WorkFileWriteError>;
    /** The file's canonical path and the hash of its current bytes (null when it is missing). */
    readonly readCurrentSha256: (input: {
      readonly workspaceRoot: string;
      readonly relativePath: string;
    }) => Effect.Effect<
      { readonly relativePath: string; readonly currentSha256: string | null },
      WorkFileWriteError
    >;
    readonly restoreHistory: (input: {
      readonly threadId: ThreadId;
      readonly workspaceRoot: string;
      readonly relativePath: string;
      readonly entryId: string;
      readonly baseSha256: string;
      readonly requestId: string;
    }) => Effect.Effect<WorkFileWriteResult, WorkFileWriteError>;
    readonly renameStarter: (
      input: WorkFileRenameStarterInput,
    ) => Effect.Effect<WorkFileRenameStarterResult, WorkFileWriteError>;
  }
>()("t3/project/WorkFileWriter") {}

export interface MakeWorkFileWriterOptions {
  readonly sql: SqlClient.SqlClient;
  readonly broker?: WorkPanelBroker.WorkPanelBroker["Service"] | undefined;
  readonly resolveWorkspaceRoot?:
    | ((threadId: ThreadId) => Effect.Effect<string | null>)
    | undefined;
  readonly knownWorkspaceRoots?: ReadonlyArray<string> | undefined;
  readonly hooks?: WorkFileWriterFaultHooks | undefined;
  readonly nowMs?: (() => number) | undefined;
  /** Defaults to true: runs startup recovery automatically before accepting any write. */
  readonly autoRecover?: boolean | undefined;
}

export const makeWorkFileWriter = Effect.fn("WorkFileWriter.make")(function* (
  options: MakeWorkFileWriterOptions,
) {
  const { sql, broker, hooks } = options;
  const resolveWorkspaceRoot = options.resolveWorkspaceRoot ?? defaultResolveWorkspaceRoot(sql);
  const readNowMs: () => Effect.Effect<number> =
    options.nowMs !== undefined ? () => Effect.sync(options.nowMs!) : () => Clock.currentTimeMillis;
  const locks = new CanonicalFileLockRegistry();
  let historySequence = 0;

  const nextHistorySeq = (): string => {
    historySequence = (historySequence + 1) % 10_000;
    return String(historySequence).padStart(4, "0");
  };

  const mapPathError = (relativePath: string, cause: unknown): WorkFileWriteError => {
    if (isWorkTargetPathError(cause)) {
      return new WorkFileInvalidPathError({
        relativePath,
        message: cause.message,
      });
    }
    return new WorkFileIoError({
      relativePath,
      operation: "resolve-target",
      message: `Failed to resolve target '${relativePath}': ${String(cause)}`,
      cause,
    });
  };

  const lookupWriteLogRow = Effect.fn("WorkFileWriter.lookupWriteLogRow")(function* (
    threadId: ThreadId,
    requestId: string,
  ): Effect.fn.Return<WriteLogRow | undefined> {
    const rows = yield* sql<WriteLogRow>`
      SELECT
        thread_id, request_id, kind, path, base_sha256, result_sha256,
        temp_file_name, expected_version, writer, state, live_request_ids, at
      FROM work_file_write_log
      WHERE thread_id = ${threadId}
        AND request_id = ${requestId}
      LIMIT 1
    `.pipe(Effect.orDie);
    return rows[0];
  });

  const replayCommitted = Effect.fn("WorkFileWriter.replayCommitted")(function* (
    row: WriteLogRow,
    realTargetPath: string,
  ): Effect.fn.Return<WorkFileWriteResult, WorkFileIoError> {
    if (!row.result_sha256) {
      return yield* new WorkFileIoError({
        relativePath: row.path,
        operation: "replay",
        message: "Committed write has no result hash.",
      });
    }
    const current = yield* Effect.tryPromise({
      try: () => readRegularFileNoFollow(realTargetPath),
      catch: (cause) =>
        new WorkFileIoError({
          relativePath: row.path,
          operation: "read-current",
          message: "Could not read the current revision.",
          cause,
        }),
    });
    return {
      status: "already_committed",
      relativePath: row.path,
      resultSha256: row.result_sha256,
      currentSha256: current.exists ? current.sha256 : null,
    };
  });

  const findHeldLiveRequestId = Effect.fn("WorkFileWriter.findHeldLiveRequestId")(function* (
    threadId: ThreadId,
    canonicalRelativePath: string,
  ): Effect.fn.Return<string | undefined> {
    const rows = yield* sql<{ readonly request_id: string }>`
      SELECT request_id
      FROM work_file_write_log
      WHERE thread_id = ${threadId}
        AND kind = 'live'
        AND path = ${canonicalRelativePath}
        AND state IN ('dispatched', 'unknown_outcome')
      ORDER BY at ASC
      LIMIT 1
    `.pipe(Effect.orDie);
    return rows[0]?.request_id;
  });

  const cloneIntoHistory = async (input: {
    readonly realWorkspaceRoot: string;
    readonly canonicalRelativePath: string;
    readonly realTargetPath: string;
    readonly writer: WorkFileHistoryWriter;
    readonly epochMs: number;
  }): Promise<string> => {
    const historyDir = await verifiedHistoryDirectory(
      input.realWorkspaceRoot,
      input.canonicalRelativePath,
      true,
    );
    const ext = NodePath.extname(input.canonicalRelativePath);
    let entryId: string;
    for (;;) {
      entryId = `${formatCompactUtcTimestamp(input.epochMs)}-${nextHistorySeq()}-${input.writer}${ext}`;
      try {
        await copyFileCowClone(input.realTargetPath, NodePath.join(historyDir, entryId));
        break;
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") throw error;
      }
    }
    await fsyncDirectory(historyDir);
    // Enforce 20-entry ring buffer per file.
    const names = (await NodeFSP.readdir(historyDir))
      .filter((name) => parseHistoryEntryFileName(name) !== null)
      .toSorted()
      .toReversed();
    if (names.length > WORK_HISTORY_RING_BUFFER_MAX) {
      for (const staleName of names.slice(WORK_HISTORY_RING_BUFFER_MAX)) {
        await NodeFSP.unlink(NodePath.join(historyDir, staleName)).catch(() => undefined);
      }
      await fsyncDirectory(historyDir);
    }
    return entryId;
  };

  const sweepOrphanTempFilesInDir = Effect.fn("WorkFileWriter.sweepOrphanTempFilesInDir")(
    function* (
      dirPath: string,
      activeTempFileNames: ReadonlySet<string>,
      visitedDirs: Set<string>,
    ): Effect.fn.Return<number> {
      const realDir = yield* Effect.promise(() => NodeFSP.realpath(dirPath).catch(() => null));
      if (realDir === null || visitedDirs.has(realDir)) return 0;
      visitedDirs.add(realDir);

      const entries = yield* Effect.promise(() =>
        NodeFSP.readdir(realDir, { withFileTypes: true }).catch(() => []),
      );
      let removed = 0;
      for (const entry of entries) {
        if (entry.name === ".git" || entry.name === ".atum") continue;
        const fullPath = NodePath.join(realDir, entry.name);
        if (entry.isDirectory()) {
          removed += yield* sweepOrphanTempFilesInDir(fullPath, activeTempFileNames, visitedDirs);
          continue;
        }
        if (!entry.isFile() || !isWorkTempFileName(entry.name)) continue;
        if (activeTempFileNames.has(fullPath)) continue;
        if (hooks?.onRecoveryStep !== undefined) {
          yield* hooks
            .onRecoveryStep({ action: "unlink_orphan_temp", tempFilePath: fullPath })
            .pipe(Effect.orDie);
        }
        const unlinked = yield* Effect.promise(() =>
          NodeFSP.unlink(fullPath).then(
            () => true,
            () => false,
          ),
        );
        if (unlinked) {
          removed += 1;
          yield* Effect.promise(() => fsyncDirectory(realDir).catch(() => undefined));
        }
      }
      return removed;
    },
  );

  const recoverImpl = Effect.fn("WorkFileWriter.recover")(function* (recoverOptions?: {
    readonly knownWorkspaceRoots?: ReadonlyArray<string> | undefined;
  }): Effect.fn.Return<WorkFileRecoveryReport> {
    let rolledBackPrepared = 0;
    let promotedCommitted = 0;
    let removedOrphanTemps = 0;

    // 1. Any `kind = 'live'` rows still in `dispatched` state lost their socket across restart -> `unknown_outcome`.
    yield* withFullSyncTransaction(
      sql,
      sql`DELETE FROM work_file_write_log WHERE kind = 'live' AND state = 'queued'`,
    ).pipe(Effect.orDie);
    const dispatchedLiveRows = yield* sql<{
      readonly thread_id: string;
      readonly request_id: string;
    }>`
      SELECT thread_id, request_id
      FROM work_file_write_log
      WHERE kind = 'live' AND state = 'dispatched'
    `.pipe(Effect.orDie);
    const transitionedDispatchedLive = dispatchedLiveRows.length;
    if (transitionedDispatchedLive > 0) {
      yield* withFullSyncTransaction(
        sql,
        sql`
          UPDATE work_file_write_log
          SET state = 'unknown_outcome'
          WHERE kind = 'live' AND state = 'dispatched'
        `,
      ).pipe(Effect.orDie);
    }

    // 2. Resolve every `prepared` write row under its file lock.
    const preparedRows = yield* sql<WriteLogRow>`
      SELECT
        thread_id, request_id, kind, path, base_sha256, result_sha256,
        temp_file_name, expected_version, writer, state, live_request_ids, at
      FROM work_file_write_log
      WHERE kind = 'write' AND state = 'prepared'
      ORDER BY at ASC
    `.pipe(Effect.orDie);

    const dirsToSweep = new Set<string>(options.knownWorkspaceRoots ?? []);
    for (const root of recoverOptions?.knownWorkspaceRoots ?? []) {
      dirsToSweep.add(root);
    }
    const tracked = yield* sql<{
      thread_id: string;
      request_id: string;
      workspace_root: string;
      temp_path: string;
      reconciles: string | null;
    }>`SELECT * FROM work_file_write_temps`.pipe(Effect.orDie);
    const stillActivePreparedTempPaths = new Set(tracked.map((row) => row.temp_path));
    const unresolved = new Set<string>();

    for (const row of preparedRows) {
      const intent = tracked.find(
        (t) => t.thread_id === row.thread_id && t.request_id === row.request_id,
      );
      if (intent) unresolved.add(intent.temp_path);
      const workspaceRoot =
        intent?.workspace_root ?? (yield* resolveWorkspaceRoot(row.thread_id as ThreadId));
      if (workspaceRoot === null) {
        // Cannot locate workspace root for this thread; keep row untouched rather than guessing.
        continue;
      }

      const resolved = yield* Effect.promise(() =>
        resolveWorkFileTarget(workspaceRoot, row.path).catch(() => null),
      );
      if (resolved === null) continue;

      const tempName = row.temp_file_name ?? tempFileNameForRequestId(row.request_id);
      const parentDir = NodePath.dirname(resolved.realTargetPath);
      const tempFilePath = NodePath.join(parentDir, tempName);
      if (intent && intent.temp_path !== tempFilePath) continue;
      yield* locks.withCanonicalFileLock(
        resolved.realTargetPath,
        Effect.gen(function* () {
          const tempStat = yield* Effect.promise(() =>
            NodeFSP.lstat(tempFilePath).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw error;
            }),
          );

          // Exclusive publication can crash after link(2) but before unlinking
          // the staged name. The shared inode proves the create succeeded.
          const published =
            tempStat !== null &&
            row.base_sha256 === null &&
            (yield* Effect.promise(async () => {
              const live = await NodeFSP.lstat(resolved.realTargetPath).catch(
                (error: NodeJS.ErrnoException) => {
                  if (error.code === "ENOENT") return null;
                  throw error;
                },
              );
              return live?.dev === tempStat.dev && live.ino === tempStat.ino;
            }));
          if (tempStat !== null && !published) {
            // Rev 4 crash-safe recovery ordering:
            // Rename did NOT happen. Durably DELETE `prepared` row FIRST;
            // ONLY AFTER that delete commits, unlink the temp file!
            if (hooks?.onRecoveryStep !== undefined) {
              yield* hooks
                .onRecoveryStep({
                  action: "delete_prepared_row",
                  requestId: row.request_id,
                  tempFilePath,
                })
                .pipe(Effect.orDie);
            }
            yield* withFullSyncTransaction(
              sql,
              sql`
                DELETE FROM work_file_write_log
                WHERE thread_id = ${row.thread_id}
                  AND request_id = ${row.request_id}
                  AND kind = 'write'
                  AND state = 'prepared'
              `,
            ).pipe(Effect.orDie);

            if (hooks?.afterRecoveryDeletePreparedBeforeUnlink !== undefined) {
              yield* hooks
                .afterRecoveryDeletePreparedBeforeUnlink({
                  requestId: row.request_id,
                  tempFilePath,
                })
                .pipe(Effect.orDie);
            }

            if (hooks?.onRecoveryStep !== undefined) {
              yield* hooks
                .onRecoveryStep({
                  action: "unlink_temp_file",
                  requestId: row.request_id,
                  tempFilePath,
                })
                .pipe(Effect.orDie);
            }
            yield* Effect.promise(() => NodeFSP.unlink(tempFilePath).catch(() => undefined));
            yield* Effect.promise(() => fsyncDirectory(parentDir).catch(() => undefined));
            rolledBackPrepared += 1;
          } else {
            // Temp file is gone -> rename happened -> mark `committed`!
            if (hooks?.onRecoveryStep !== undefined) {
              yield* hooks
                .onRecoveryStep({
                  action: "mark_committed",
                  requestId: row.request_id,
                  tempFilePath,
                })
                .pipe(Effect.orDie);
            }
            yield* Effect.promise(() => fsyncDirectory(parentDir));
            yield* withFullSyncTransaction(
              sql,
              Effect.gen(function* () {
                yield* sql`UPDATE work_file_write_log SET state = 'committed'
                WHERE thread_id = ${row.thread_id} AND request_id = ${row.request_id}
                  AND kind = 'write' AND state = 'prepared'`;
                if (intent?.reconciles) {
                  yield* sql`UPDATE work_file_write_log SET state = 'reconciled'
                  WHERE thread_id = ${row.thread_id} AND request_id = ${intent.reconciles} AND kind = 'live'`;
                }
              }),
            ).pipe(Effect.orDie);
            promotedCommitted += 1;
          }
        }),
      );
      unresolved.delete(tempFilePath);
    }

    for (const intent of tracked) {
      if (unresolved.has(intent.temp_path)) continue;
      const removed = yield* Effect.promise(() =>
        (async () => {
          const parent = NodePath.dirname(intent.temp_path);
          if ((await NodeFSP.realpath(parent)) !== parent) return null;
          try {
            await NodeFSP.unlink(intent.temp_path);
            await fsyncDirectory(parent);
            return true;
          } catch (error) {
            if ((error as NodeJS.ErrnoException).code === "ENOENT") return false;
            throw error;
          }
        })().catch(() => null),
      );
      if (removed === null) continue;
      if (removed) removedOrphanTemps++;
      yield* sql`DELETE FROM work_file_write_temps WHERE thread_id = ${intent.thread_id} AND request_id = ${intent.request_id}`.pipe(
        Effect.orDie,
      );
    }

    // 3. Sweep unrecorded orphan temp files in known workspace roots and touched parent directories.
    const visitedDirs = new Set<string>();
    for (const dir of dirsToSweep) {
      removedOrphanTemps += yield* sweepOrphanTempFilesInDir(
        dir,
        stillActivePreparedTempPaths,
        visitedDirs,
      );
    }

    return {
      rolledBackPrepared,
      promotedCommitted,
      removedOrphanTemps,
      transitionedDispatchedLive,
    };
  });

  // Ensure startup recovery completes before any write is accepted.
  let recoveryCompleted = false;
  let recoveryRunning: Effect.Effect<WorkFileRecoveryReport> | null = null;
  const recoveryGate = new CanonicalFileLockRegistry();

  const ensureRecovered = (): Effect.Effect<void> => {
    if (recoveryCompleted) return Effect.void;
    return recoveryGate.withSingleKey(
      "startup-recovery",
      Effect.suspend(() => {
        if (recoveryCompleted) return Effect.void;
        recoveryRunning ??= recoverImpl();
        return recoveryRunning.pipe(
          Effect.tap(() =>
            Effect.sync(() => {
              recoveryCompleted = true;
            }),
          ),
          Effect.asVoid,
        );
      }),
    );
  };

  const pruneWriteLog = Effect.fn("WorkFileWriter.pruneWriteLog")(function* (pruneOptions?: {
    readonly nowMs?: number | undefined;
    readonly maxAgeMs?: number | undefined;
    readonly keepNewestPerThread?: number | undefined;
  }): Effect.fn.Return<WorkFilePruneReport> {
    const currentMs = pruneOptions?.nowMs ?? (yield* readNowMs());
    const maxAgeMs = pruneOptions?.maxAgeMs ?? WORK_WRITE_LOG_PRUNE_MAX_AGE_MS;
    const keepNewest =
      pruneOptions?.keepNewestPerThread ?? WORK_WRITE_LOG_PRUNE_KEEP_NEWEST_PER_THREAD;
    const cutoffIso = formatIsoFromEpochMs(currentMs - maxAgeMs);

    const threads = yield* sql<{ readonly thread_id: string }>`
      SELECT DISTINCT thread_id FROM work_file_write_log
    `.pipe(Effect.orDie);

    let deletedRows = 0;
    for (const { thread_id } of threads) {
      // Strictly exempt unresolved live-edit holds (`kind = 'live' AND state IN ('dispatched', 'unknown_outcome')`)
      // and in-flight `prepared` writes from BOTH age and count pruning!
      const deleted = yield* sql<{ readonly request_id: string }>`
        DELETE FROM work_file_write_log
        WHERE thread_id = ${thread_id}
          AND state != 'prepared'
          AND NOT (kind = 'live' AND state IN ('dispatched', 'unknown_outcome'))
          AND at < ${cutoffIso}
          AND request_id NOT IN (
            SELECT request_id
            FROM work_file_write_log
            WHERE thread_id = ${thread_id}
              AND state != 'prepared'
              AND NOT (kind = 'live' AND state IN ('dispatched', 'unknown_outcome'))
            ORDER BY at DESC, request_id DESC
            LIMIT ${keepNewest}
          )
        RETURNING request_id
      `.pipe(Effect.orDie);
      deletedRows += deleted.length;
    }
    return { deletedRows };
  });

  let nextPruneMs = 0;
  const pruneIfDue = Effect.fn("WorkFileWriter.pruneIfDue")(function* () {
    const nowMs = yield* readNowMs();
    if (nowMs < nextPruneMs) return;
    nextPruneMs = nowMs + 60 * 60 * 1000;
    yield* pruneWriteLog({ nowMs });
  });

  if (options.autoRecover !== false) {
    yield* ensureRecovered();
    yield* pruneIfDue();
  }

  const deleteThreadLog = Effect.fn("WorkFileWriter.deleteThreadLog")(function* (
    threadId: ThreadId,
  ) {
    yield* sql`
      DELETE FROM work_file_write_log WHERE thread_id = ${threadId}
    `.pipe(Effect.ignore);
  });

  const write = Effect.fn("WorkFileWriter.write")(function* (
    input: WorkFileWriteInput,
  ): Effect.fn.Return<WorkFileWriteResult, WorkFileWriteError> {
    // C1: Validate `baseSha256` BEFORE reading anything from disk.
    const rawBase = input.baseSha256 as unknown;
    if (rawBase === undefined || (rawBase !== null && !isValidSha256Hex(rawBase))) {
      return yield* new WorkFileMissingBaseError({
        relativePath: input.relativePath,
        message: `Work file write requires a valid 64-char hex baseSha256 (or null for exclusive create).`,
      });
    }
    if (typeof input.requestId !== "string" || input.requestId.trim().length === 0) {
      return yield* new WorkFileMissingBaseError({
        relativePath: input.relativePath,
        message: "Work file write requires a non-empty requestId.",
      });
    }

    // Guarantee startup recovery has completed before accepting any write.
    yield* ensureRecovered();
    yield* pruneIfDue();

    const target = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.relativePath),
      catch: (cause) => mapPathError(input.relativePath, cause),
    });

    // Quick pre-check for already-committed replay (avoids unnecessary flush or hold checks on replay).
    const preExistingRow = yield* lookupWriteLogRow(input.threadId, input.requestId);
    const isAlreadyCommittedPrecheck =
      preExistingRow !== undefined &&
      preExistingRow.kind === "write" &&
      preExistingRow.state === "committed";

    // Pre-lock checks for assistant writes: held-path enforcement & C4 flush from EVERY live connection.
    // Must run BEFORE acquiring the per-file lock so the editor's flush autosave does not deadlock!
    let flushAcks: ReadonlyArray<WorkPanelBroker.WorkPanelFlushConnectionAck> = [];
    if (!isAlreadyCommittedPrecheck && input.writer === "assistant") {
      const heldRequestId = yield* findHeldLiveRequestId(
        input.threadId,
        target.canonicalRelativePath,
      );
      if (heldRequestId !== undefined && input.reconciles !== heldRequestId) {
        return yield* new WorkFileReconcileRequiredError({
          threadId: input.threadId,
          relativePath: target.canonicalRelativePath,
          requestId: heldRequestId,
          message: `Path '${target.canonicalRelativePath}' is held by unresolved live edit '${heldRequestId}'. Provide reconciles='${heldRequestId}' with the current baseSha256.`,
        });
      }

      if (broker !== undefined) {
        const flushOutcome = yield* broker.requestFlush({
          threadId: input.threadId,
          relativePath: target.canonicalRelativePath,
          timeoutMs: input.flushTimeoutMs,
        });
        if (!flushOutcome.ok) {
          return yield* new WorkFileFlushConflictError({
            relativePath: target.canonicalRelativePath,
            reason: flushOutcome.reason,
            message: flushOutcome.message,
          });
        }
        flushAcks = flushOutcome.connections;
      }
    }

    // C2: Acquire keyed per-canonical-file lock (real path + dev:ino when file exists).
    const lockedWrite = locks.withCanonicalFileLock(
      target.realTargetPath,
      Effect.gen(function* () {
        // C6 Step 0: Durable requestId lookup inside the lock, BEFORE C1's hash check.
        const existingLog = yield* lookupWriteLogRow(input.threadId, input.requestId);
        if (
          existingLog !== undefined &&
          existingLog.kind === "write" &&
          existingLog.path === target.canonicalRelativePath &&
          existingLog.state === "committed"
        ) {
          return yield* replayCommitted(existingLog, target.realTargetPath);
        }

        if (existingLog !== undefined) {
          return yield* new WorkFileIoError({
            relativePath: input.relativePath,
            operation: "request-id",
            message: "Request is pending recovery or belongs to a live edit.",
          });
        }

        // Re-verify held-path enforcement inside the lock (for assistant writes only; user/restore never blocked).
        let reconcilingRequestId: string | undefined;
        if (input.writer === "assistant") {
          const heldRequestId = yield* findHeldLiveRequestId(
            input.threadId,
            target.canonicalRelativePath,
          );
          if (heldRequestId !== undefined) {
            if (input.reconciles !== heldRequestId) {
              return yield* new WorkFileReconcileRequiredError({
                threadId: input.threadId,
                relativePath: target.canonicalRelativePath,
                requestId: heldRequestId,
                message: `Path '${target.canonicalRelativePath}' is held by unresolved live edit '${heldRequestId}'.`,
              });
            }
            reconcilingRequestId = heldRequestId;
          }
        }

        // C3 Step 1: Open target without following symlinks (`O_NOFOLLOW`), hash, compare with `baseSha256`.
        const current = yield* Effect.tryPromise({
          try: () => readRegularFileNoFollow(target.realTargetPath),
          catch: (cause) =>
            new WorkFileIoError({
              relativePath: target.canonicalRelativePath,
              operation: "read-base",
              message: `Failed to read target file '${target.canonicalRelativePath}': ${String(cause)}`,
              cause,
            }),
        });

        if (!current.exists) {
          if (input.baseSha256 !== null) {
            return yield* new WorkFileStaleBaseError({
              relativePath: target.canonicalRelativePath,
              baseSha256: input.baseSha256,
              currentSha256: null,
              message: `File '${target.canonicalRelativePath}' no longer exists on disk.`,
            });
          }
          if (input.writer === "assistant" && flushAcks.length > 0) {
            return yield* new WorkFileFlushConflictError({
              relativePath: target.canonicalRelativePath,
              reason: "hash_mismatch",
              message: `Connected editor reported a file hash for missing file '${target.canonicalRelativePath}'.`,
            });
          }
        } else {
          if (input.baseSha256 === null) {
            return yield* new WorkFileAlreadyExistsError({
              relativePath: target.canonicalRelativePath,
              currentSha256: current.sha256,
              message: `Exclusive create failed because '${target.canonicalRelativePath}' already exists.`,
            });
          }
          // C4: Every connected editor's acknowledged diskSha256 MUST equal the file's current hash.
          if (input.writer === "assistant") {
            for (const ack of flushAcks) {
              if (ack.diskSha256 !== current.sha256) {
                return yield* new WorkFileFlushConflictError({
                  relativePath: target.canonicalRelativePath,
                  reason: "hash_mismatch",
                  message: `Editor on connection '${ack.connectionId}' acknowledged hash ${ack.diskSha256}, but disk holds ${current.sha256}.`,
                });
              }
            }
          }
          // C1 & C5: Compare current disk hash with original `baseSha256`; never promote stale base.
          if (current.sha256 !== input.baseSha256) {
            return yield* new WorkFileStaleBaseError({
              relativePath: target.canonicalRelativePath,
              baseSha256: input.baseSha256,
              currentSha256: current.sha256,
              message: `Base hash mismatch for '${target.canonicalRelativePath}': expected ${input.baseSha256}, found ${current.sha256}.`,
            });
          }
        }

        // C3 Step 2: Write new bytes to exclusive temp file in SAME directory, fsync temp file AND fsync parent dir,
        // then durably commit `prepared` row to `work_file_write_log` BEFORE rename.
        const parentDir = NodePath.dirname(target.realTargetPath);
        const tempFileName = tempFileNameForRequestId(`${input.threadId}\0${input.requestId}`);
        const tempFilePath = NodePath.join(parentDir, tempFileName);
        const resultSha256 = sha256Hex(input.contents);
        const targetMode = current.exists ? current.mode : 0o644;

        yield* withFullSyncTransaction(
          sql,
          sql`
          INSERT INTO work_file_write_temps (thread_id, request_id, workspace_root, temp_path, reconciles)
          VALUES (${input.threadId}, ${input.requestId}, ${target.realWorkspaceRoot}, ${tempFilePath}, ${reconcilingRequestId ?? null})
        `,
        ).pipe(
          Effect.mapError(
            (cause) =>
              new WorkFileIoError({
                relativePath: input.relativePath,
                operation: "register-temp",
                message: "Could not register temporary file.",
                cause,
              }),
          ),
        );

        let owned = false;
        let published = false;
        return yield* Effect.gen(function* () {
          yield* Effect.tryPromise({
            try: async () => {
              await NodeFSP.mkdir(parentDir, { recursive: true });
              const flags =
                NodeFS.constants.O_WRONLY |
                NodeFS.constants.O_CREAT |
                NodeFS.constants.O_EXCL |
                (NodeFS.constants.O_NOFOLLOW ?? 0);
              const handle = await NodeFSP.open(tempFilePath, flags, targetMode);
              owned = true;
              try {
                await handle.writeFile(input.contents);
                if (current.exists) await handle.chmod(current.mode);
                await handle.sync();
              } finally {
                await handle.close();
              }
              // Rev 4: fsync temp file's parent directory BEFORE inserting `prepared` row!
              await fsyncDirectory(parentDir);
            },
            catch: (cause) =>
              new WorkFileIoError({
                relativePath: target.canonicalRelativePath,
                operation: "write-temp",
                message: `Failed to write temporary file for '${target.canonicalRelativePath}': ${String(cause)}`,
                cause,
              }),
          });

          if (hooks?.afterTempWrittenBeforePrepared !== undefined) {
            yield* hooks
              .afterTempWrittenBeforePrepared({ requestId: input.requestId, tempFilePath })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkFileIoError({
                      relativePath: target.canonicalRelativePath,
                      operation: "fault-after-temp",
                      message: String(cause),
                      cause,
                    }),
                ),
              );
          }

          const liveIdsJson = encodeLiveRequestIdsJson(input.liveRequestIds);
          const writeNowMs = yield* readNowMs();
          const timestamp = formatIsoFromEpochMs(writeNowMs);

          yield* withFullSyncTransaction(
            sql,
            sql`
            INSERT INTO work_file_write_log (
              thread_id, request_id, kind, path, base_sha256, result_sha256,
              temp_file_name, expected_version, writer, state, live_request_ids,
              window_id, editor_instance_id, at
            ) VALUES (
              ${input.threadId}, ${input.requestId}, 'write', ${target.canonicalRelativePath},
              ${input.baseSha256}, ${resultSha256}, ${tempFileName}, NULL,
              ${input.writer}, 'prepared', ${liveIdsJson}, NULL, NULL, ${timestamp}
            )
          `,
          ).pipe(
            Effect.mapError(
              (cause) =>
                new WorkFileIoError({
                  relativePath: target.canonicalRelativePath,
                  operation: "commit-prepared",
                  message: `Failed to commit prepared write-log row: ${String(cause)}`,
                  cause,
                }),
            ),
          );

          if (hooks?.afterPreparedBeforeHistory !== undefined) {
            yield* hooks
              .afterPreparedBeforeHistory({ requestId: input.requestId, tempFilePath })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkFileIoError({
                      relativePath: target.canonicalRelativePath,
                      operation: "fault-after-prepared",
                      message: String(cause),
                      cause,
                    }),
                ),
              );
          }

          // C3 Step 3: Clone predecessor into `.atum/history/<relativePath>/<timestamp>-<writer>.<ext>` via CoW clone.
          let historyEntryId: string | null = null;
          let historyEntryPath: string | null = null;
          if (current.exists) {
            historyEntryId = yield* Effect.tryPromise({
              try: () =>
                cloneIntoHistory({
                  realWorkspaceRoot: target.realWorkspaceRoot,
                  canonicalRelativePath: target.canonicalRelativePath,
                  realTargetPath: target.realTargetPath,
                  writer: input.writer,
                  epochMs: writeNowMs,
                }),
              catch: (cause) =>
                new WorkFileIoError({
                  relativePath: target.canonicalRelativePath,
                  operation: "history-clone",
                  message: `Failed to preserve predecessor in history: ${String(cause)}`,
                  cause,
                }),
            });
            historyEntryPath = NodePath.join(
              historyDirectoryForFile(target.realWorkspaceRoot, target.canonicalRelativePath),
              historyEntryId,
            );
          }

          if (hooks?.afterHistoryBeforeRename !== undefined) {
            yield* hooks
              .afterHistoryBeforeRename({
                requestId: input.requestId,
                tempFilePath,
                historyEntryPath,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkFileIoError({
                      relativePath: target.canonicalRelativePath,
                      operation: "fault-after-history",
                      message: String(cause),
                      cause,
                    }),
                ),
              );
          }

          // C3 Step 4: Atomic rename temp over target.
          yield* Effect.tryPromise({
            try: async () => {
              if (current.exists) {
                await NodeFSP.rename(tempFilePath, target.realTargetPath);
                published = true;
              } else {
                // Node has no RENAME_NOREPLACE. Publish the complete new inode
                // exclusively, without ever linking a predecessor into history.
                await NodeFSP.link(tempFilePath, target.realTargetPath);
                published = true;
                await fsyncDirectory(parentDir);
                await NodeFSP.unlink(tempFilePath);
              }
            },
            catch: (cause) =>
              (cause as NodeJS.ErrnoException).code === "EEXIST"
                ? new WorkFileAlreadyExistsError({
                    relativePath: input.relativePath,
                    currentSha256: null,
                    message: "Exclusive create lost a race.",
                  })
                : new WorkFileIoError({
                    relativePath: target.canonicalRelativePath,
                    operation: "rename",
                    message: `Failed to atomically rename temp file over '${target.canonicalRelativePath}': ${String(cause)}`,
                    cause,
                  }),
          });

          if (hooks?.afterRenameBeforeCommitted !== undefined) {
            yield* hooks
              .afterRenameBeforeCommitted({
                requestId: input.requestId,
                realTargetPath: target.realTargetPath,
              })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkFileIoError({
                      relativePath: target.canonicalRelativePath,
                      operation: "fault-after-rename",
                      message: String(cause),
                      cause,
                    }),
                ),
              );
          }

          // C3 Step 5: fsync target directory.
          yield* Effect.tryPromise({
            try: () => fsyncDirectory(parentDir),
            catch: (cause) =>
              new WorkFileIoError({
                relativePath: target.canonicalRelativePath,
                operation: "fsync-dir",
                message: `Failed to fsync target directory for '${target.canonicalRelativePath}': ${String(cause)}`,
                cause,
              }),
          });

          // C3 Step 6: Durably mark `work_file_write_log` row `committed` (and lift reconciled live hold if supplied).
          yield* withFullSyncTransaction(
            sql,
            Effect.gen(function* () {
              yield* sql`
              UPDATE work_file_write_log
              SET state = 'committed'
              WHERE thread_id = ${input.threadId}
                AND request_id = ${input.requestId}
                AND kind = 'write'
            `;
              yield* sql`DELETE FROM work_file_write_temps WHERE thread_id = ${input.threadId} AND request_id = ${input.requestId}`;
              if (reconcilingRequestId !== undefined) {
                yield* sql`
                UPDATE work_file_write_log
                SET state = 'reconciled'
                WHERE thread_id = ${input.threadId}
                  AND request_id = ${reconcilingRequestId}
                  AND kind = 'live'
              `;
              }
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new WorkFileIoError({
                  relativePath: target.canonicalRelativePath,
                  operation: "mark-committed",
                  message: `Failed to mark write-log row committed: ${String(cause)}`,
                  cause,
                }),
            ),
          );

          if (hooks?.afterCommittedBeforeReturn !== undefined) {
            yield* hooks
              .afterCommittedBeforeReturn({ requestId: input.requestId, resultSha256 })
              .pipe(
                Effect.mapError(
                  (cause) =>
                    new WorkFileIoError({
                      relativePath: target.canonicalRelativePath,
                      operation: "fault-after-committed",
                      message: String(cause),
                      cause,
                    }),
                ),
              );
          }

          return {
            status: "committed" as const,
            relativePath: target.canonicalRelativePath,
            resultSha256,
            previousSha256: input.baseSha256,
            historyEntryId,
          };
        }).pipe(
          Effect.tapError((error) =>
            Effect.gen(function* () {
              if (
                published ||
                (error._tag === "WorkFileIoError" && error.operation.startsWith("fault-"))
              )
                return;
              yield* withFullSyncTransaction(
                sql,
                sql`DELETE FROM work_file_write_log
            WHERE thread_id = ${input.threadId} AND request_id = ${input.requestId} AND state = 'prepared' AND kind = 'write'`,
              ).pipe(Effect.orDie);
              if (owned) {
                yield* Effect.promise(async () => {
                  await NodeFSP.unlink(tempFilePath);
                  await fsyncDirectory(parentDir);
                });
              }
              yield* sql`DELETE FROM work_file_write_temps WHERE thread_id = ${input.threadId} AND request_id = ${input.requestId}`.pipe(
                Effect.orDie,
              );
            }),
          ),
        );
      }).pipe(Effect.uninterruptible),
    );
    return yield* input.writer === "assistant"
      ? assistantMutations.withSingleKey(
          `${input.threadId}\0${target.canonicalRelativePath}`,
          lockedWrite,
        )
      : lockedWrite;
  });

  // C7: Turn-start best-effort `<timestamp>-turnstart` clones for open files in view state (capped at 32).
  const snapshotTurnStart = Effect.fn("WorkFileWriter.snapshotTurnStart")(function* (input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string;
    readonly openRelativePaths: ReadonlyArray<string>;
  }): Effect.fn.Return<ReadonlyArray<string>> {
    const uniquePaths: string[] = [];
    const seen = new Set<string>();
    for (const rawPath of input.openRelativePaths) {
      const trimmed = rawPath.trim();
      if (trimmed.length === 0 || seen.has(trimmed)) continue;
      seen.add(trimmed);
      uniquePaths.push(trimmed);
      if (uniquePaths.length >= WORK_TURN_START_SNAPSHOT_MAX_FILES) break;
    }

    const created: string[] = [];
    const snapshotEpochMs = yield* readNowMs();
    for (const relativePath of uniquePaths) {
      const entryId = yield* Effect.promise(async () => {
        try {
          const target = await resolveWorkFileTarget(input.workspaceRoot, relativePath);
          const stat = await NodeFSP.lstat(target.realTargetPath).catch(() => null);
          if (stat === null || !stat.isFile()) return null;
          return await cloneIntoHistory({
            realWorkspaceRoot: target.realWorkspaceRoot,
            canonicalRelativePath: target.canonicalRelativePath,
            realTargetPath: target.realTargetPath,
            writer: "turnstart",
            epochMs: snapshotEpochMs,
          });
        } catch {
          return null;
        }
      });
      if (entryId !== null) {
        created.push(`${relativePath}:${entryId}`);
      }
    }
    return created;
  });

  const listHistory = Effect.fn("WorkFileWriter.listHistory")(function* (input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
  }): Effect.fn.Return<ReadonlyArray<WorkFileHistoryEntry>, WorkFileWriteError> {
    const target = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.relativePath),
      catch: (cause) => mapPathError(input.relativePath, cause),
    });
    return yield* Effect.tryPromise({
      try: async () => {
        const historyDir = await verifiedHistoryDirectory(
          target.realWorkspaceRoot,
          target.canonicalRelativePath,
          false,
        );
        const names = await NodeFSP.readdir(historyDir).catch((error: NodeJS.ErrnoException) => {
          if (error.code === "ENOENT") return [] as string[];
          throw error;
        });
        const sorted = names
          .filter((name) => parseHistoryEntryFileName(name) !== null)
          .toSorted()
          .toReversed();
        const entries: WorkFileHistoryEntry[] = [];
        for (const entryId of sorted) {
          const parsed = parseHistoryEntryFileName(entryId);
          if (parsed === null) continue;
          const filePath = NodePath.join(historyDir, entryId);
          const read = await readRegularFileNoFollow(filePath).catch(() => null);
          if (read === null || !read.exists) continue;
          entries.push({
            entryId,
            relativePath: target.canonicalRelativePath,
            timestamp: parsed.timestamp,
            writer: parsed.writer,
            sizeBytes: read.bytes.byteLength,
            sha256: read.sha256,
          });
        }
        return entries;
      },
      catch: (cause) =>
        new WorkFileIoError({
          relativePath: target.canonicalRelativePath,
          operation: "list-history",
          message: `Failed to list history for '${target.canonicalRelativePath}': ${String(cause)}`,
          cause,
        }),
    });
  });

  const readCurrentSha256 = Effect.fn("WorkFileWriter.readCurrentSha256")(function* (input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
  }) {
    const target = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.relativePath),
      catch: (cause) => mapPathError(input.relativePath, cause),
    });
    const read = yield* Effect.tryPromise({
      try: () => readRegularFileNoFollow(target.realTargetPath),
      catch: (cause) =>
        new WorkFileIoError({
          relativePath: target.canonicalRelativePath,
          operation: "read-current",
          message: `Failed to read '${target.canonicalRelativePath}': ${String(cause)}`,
          cause,
        }),
    });
    return {
      relativePath: target.canonicalRelativePath,
      currentSha256: read.exists ? read.sha256 : null,
    };
  });

  const restoreHistory = Effect.fn("WorkFileWriter.restoreHistory")(function* (input: {
    readonly threadId: ThreadId;
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly entryId: string;
    readonly baseSha256: string;
    readonly requestId: string;
  }): Effect.fn.Return<WorkFileWriteResult, WorkFileWriteError> {
    if (!isValidSha256Hex(input.baseSha256)) {
      return yield* new WorkFileMissingBaseError({
        relativePath: input.relativePath,
        message: "Restore requires a base hash.",
      });
    }
    if (
      input.entryId.includes("/") ||
      input.entryId.includes("\\") ||
      input.entryId.includes("..") ||
      parseHistoryEntryFileName(input.entryId) === null
    ) {
      return yield* new WorkFileInvalidPathError({
        relativePath: input.relativePath,
        message: `Invalid history entry id '${input.entryId}'.`,
      });
    }
    yield* ensureRecovered();
    const target = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.relativePath),
      catch: (cause) => mapPathError(input.relativePath, cause),
    });
    // A replay still succeeds after the ring has evicted the restored entry.
    const replay = yield* locks.withCanonicalFileLock(
      target.realTargetPath,
      Effect.gen(function* () {
        const existing = yield* lookupWriteLogRow(input.threadId, input.requestId);
        if (
          existing?.kind === "write" &&
          existing.path === target.canonicalRelativePath &&
          existing.state === "committed"
        ) {
          return yield* replayCommitted(existing, target.realTargetPath);
        }
        return undefined;
      }),
    );
    if (replay) return replay;
    const read = yield* Effect.tryPromise({
      try: async () =>
        readRegularFileNoFollow(
          NodePath.join(
            await verifiedHistoryDirectory(
              target.realWorkspaceRoot,
              target.canonicalRelativePath,
              false,
            ),
            input.entryId,
          ),
        ),
      catch: (cause) =>
        new WorkFileIoError({
          relativePath: target.canonicalRelativePath,
          operation: "read-history",
          message: `Failed to read history entry '${input.entryId}': ${String(cause)}`,
          cause,
        }),
    });
    if (!read.exists) {
      return yield* new WorkFileNotFoundError({
        relativePath: target.canonicalRelativePath,
        entryId: input.entryId,
        message: `History entry '${input.entryId}' was not found for '${target.canonicalRelativePath}'.`,
      });
    }
    // C7: Restore is itself a C1-C6 write with writer: 'restore', never blocked by a live hold!
    return yield* write({
      threadId: input.threadId,
      workspaceRoot: input.workspaceRoot,
      relativePath: target.canonicalRelativePath,
      baseSha256: input.baseSha256,
      contents: read.bytes,
      writer: "restore",
      requestId: input.requestId,
    });
  });

  const renameStarter = Effect.fn("WorkFileWriter.renameStarter")(function* (
    input: WorkFileRenameStarterInput,
  ): Effect.fn.Return<WorkFileRenameStarterResult, WorkFileWriteError> {
    yield* ensureRecovered();
    const fromTarget = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.fromRelativePath),
      catch: (cause) => mapPathError(input.fromRelativePath, cause),
    });
    const toTarget = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(input.workspaceRoot, input.toRelativePath),
      catch: (cause) => mapPathError(input.toRelativePath, cause),
    });
    if (
      fromTarget.realTargetPath === toTarget.realTargetPath ||
      fromTarget.canonicalRelativePath === toTarget.canonicalRelativePath
    ) {
      return {
        status: "noop" as const,
        reason: "same_path" as const,
        from: fromTarget.canonicalRelativePath,
        to: toTarget.canonicalRelativePath,
      };
    }

    // Wait for any in-flight settlement of this thread's artifact first, then acquire canonical
    // locks on BOTH source and destination in deterministic sorted order (zero deadlock).
    return yield* withWorkArtifactSettlementGate(
      input.threadId,
      locks.withCanonicalFileLocks(
        [fromTarget.realTargetPath, toTarget.realTargetPath],
        Effect.gen(function* () {
          const fromStat = yield* Effect.promise(() =>
            NodeFSP.lstat(fromTarget.realTargetPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw error;
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new WorkFileIoError({
                  relativePath: fromTarget.canonicalRelativePath,
                  operation: "stat-source",
                  message: `Could not stat source file '${fromTarget.canonicalRelativePath}': ${String(cause)}`,
                  cause,
                }),
            ),
          );
          if (fromStat === null || !fromStat.isFile() || fromStat.isSymbolicLink()) {
            return {
              status: "noop" as const,
              reason: "source_missing" as const,
              from: fromTarget.canonicalRelativePath,
              to: toTarget.canonicalRelativePath,
            };
          }

          const toStat = yield* Effect.promise(() =>
            NodeFSP.lstat(toTarget.realTargetPath).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT") return null;
              throw error;
            }),
          ).pipe(
            Effect.mapError(
              (cause) =>
                new WorkFileIoError({
                  relativePath: toTarget.canonicalRelativePath,
                  operation: "stat-destination",
                  message: `Could not stat destination file '${toTarget.canonicalRelativePath}': ${String(cause)}`,
                  cause,
                }),
            ),
          );
          if (toStat !== null) {
            return {
              status: "noop" as const,
              reason: "target_exists" as const,
              from: fromTarget.canonicalRelativePath,
              to: toTarget.canonicalRelativePath,
            };
          }

          // Atomic no-replace rename via hard link + unlink so an existing target can never be overwritten.
          const moved = yield* Effect.tryPromise({
            try: async () => {
              const fromDir = NodePath.dirname(fromTarget.realTargetPath);
              const toDir = NodePath.dirname(toTarget.realTargetPath);
              await NodeFSP.mkdir(toDir, { recursive: true });
              try {
                await NodeFSP.link(fromTarget.realTargetPath, toTarget.realTargetPath);
                try {
                  await NodeFSP.unlink(fromTarget.realTargetPath);
                } catch (unlinkError) {
                  await NodeFSP.unlink(toTarget.realTargetPath).catch(() => undefined);
                  throw unlinkError;
                }
              } catch (linkError) {
                const code = (linkError as NodeJS.ErrnoException).code;
                if (code === "EEXIST") {
                  return "target_exists" as const;
                }
                if (code === "EXDEV" || code === "EPERM" || code === "ENOSYS") {
                  const recheck = await NodeFSP.lstat(toTarget.realTargetPath).catch(() => null);
                  if (recheck !== null) return "target_exists" as const;
                  await NodeFSP.rename(fromTarget.realTargetPath, toTarget.realTargetPath);
                } else {
                  throw linkError;
                }
              }
              await fsyncDirectory(toDir);
              if (fromDir !== toDir) {
                await fsyncDirectory(fromDir);
              }
              return "renamed" as const;
            },
            catch: (cause) =>
              new WorkFileIoError({
                relativePath: fromTarget.canonicalRelativePath,
                operation: "rename-starter",
                message: `Could not rename '${fromTarget.canonicalRelativePath}' to '${toTarget.canonicalRelativePath}': ${String(cause)}`,
                cause,
              }),
          });
          if (moved === "target_exists") {
            return {
              status: "noop" as const,
              reason: "target_exists" as const,
              from: fromTarget.canonicalRelativePath,
              to: toTarget.canonicalRelativePath,
            };
          }

          // Move `.atum/history/<from>` folder together with the file.
          const historyMoved = yield* Effect.tryPromise({
            try: async () => {
              const fromHistoryDir = historyDirectoryForFile(
                fromTarget.realWorkspaceRoot,
                fromTarget.canonicalRelativePath,
              );
              const fromHistStat = await NodeFSP.lstat(fromHistoryDir).catch(() => null);
              if (fromHistStat === null || !fromHistStat.isDirectory()) return false;
              const toHistoryDir = historyDirectoryForFile(
                toTarget.realWorkspaceRoot,
                toTarget.canonicalRelativePath,
              );
              const toHistStat = await NodeFSP.lstat(toHistoryDir).catch(() => null);
              if (toHistStat !== null) return false;
              const toHistParent = NodePath.dirname(toHistoryDir);
              await NodeFSP.mkdir(toHistParent, { recursive: true });
              await NodeFSP.rename(fromHistoryDir, toHistoryDir);
              await fsyncDirectory(toHistParent);
              await fsyncDirectory(NodePath.dirname(fromHistoryDir)).catch(() => undefined);
              return true;
            },
            catch: () => false,
          }).pipe(Effect.orElseSucceed(() => false));

          // Rebind durable write-log records to the new path so replay/holds follow the renamed file.
          yield* withFullSyncTransaction(
            sql,
            sql`
              UPDATE work_file_write_log
              SET path = ${toTarget.canonicalRelativePath}
              WHERE thread_id = ${input.threadId}
                AND path = ${fromTarget.canonicalRelativePath}
            `,
          ).pipe(Effect.orDie);

          // Update artifact record (`artifactId -> path`) in the same atomic step.
          const artifactId = rebindWorkArtifactPath(
            input.threadId,
            fromTarget.canonicalRelativePath,
            toTarget.canonicalRelativePath,
          );

          // Rebind any connected live editors in the broker so subsequent flushes target the new path.
          if (broker !== undefined) {
            yield* broker.rebindOpenFile({
              threadId: input.threadId,
              from: fromTarget.canonicalRelativePath,
              to: toTarget.canonicalRelativePath,
            });
          }

          // Move open tab, files entry, and userEdits journal together in ONE view-state revision,
          // and emit `work-panel-renamed { threadId, from, to, revision }`.
          const renamedEvent =
            input.workPanel !== undefined
              ? yield* input.workPanel.applyFileRename({
                  threadId: input.threadId,
                  from: fromTarget.canonicalRelativePath,
                  to: toTarget.canonicalRelativePath,
                })
              : undefined;

          return {
            status: "renamed" as const,
            from: fromTarget.canonicalRelativePath,
            to: toTarget.canonicalRelativePath,
            revision: renamedEvent?.revision ?? 0,
            artifactId,
            historyMoved,
          };
        }),
      ),
    );
  });

  const recoverPublic = Effect.fn("WorkFileWriter.recoverPublic")(function* (recoverOptions?: {
    readonly knownWorkspaceRoots?: ReadonlyArray<string> | undefined;
  }) {
    const report = yield* recoverImpl(recoverOptions);
    recoveryCompleted = true;
    return report;
  });

  return WorkFileWriter.of({
    write,
    recover: recoverPublic,
    pruneWriteLog,
    deleteThreadLog,
    snapshotTurnStart,
    listHistory,
    readCurrentSha256,
    restoreHistory,
    renameStarter,
  });
});

export const layerSql = Layer.effect(
  WorkFileWriter,
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    const broker = Option.getOrUndefined(
      yield* Effect.serviceOption(WorkPanelBroker.WorkPanelBroker),
    );
    return yield* makeWorkFileWriter({ sql, broker });
  }),
);
