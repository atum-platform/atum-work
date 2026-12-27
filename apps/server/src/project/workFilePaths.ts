// @effect-diagnostics nodeBuiltinImport:off -- Low-level atomic file I/O, O_NOFOLLOW reads, fsync, and CoW clones for WorkFileWriter.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import type * as SqlClient from "effect/sql/SqlClient";

export const WORK_HISTORY_DIR_SEGMENTS = [".atum", "history"] as const;
export const WORK_WRITE_TEMP_PREFIX = ".atum-tmp-";
export const WORK_WRITE_TEMP_SUFFIX = ".tmp";
export const SHA256_HEX_PATTERN = /^[0-9a-f]{64}$/;

export function sha256Hex(bytes: Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
}

export function isValidSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_PATTERN.test(value);
}

export function isInsideRoot(realRoot: string, candidate: string): boolean {
  const rel = NodePath.relative(realRoot, candidate);
  return (
    rel.length > 0 &&
    rel !== "." &&
    rel !== ".." &&
    !rel.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(rel)
  );
}

const isGitSegment = (segment: string): boolean => {
  const normalized = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return normalized === ".GIT" || normalized === "GIT~1";
};

export function isWorkHistoryRelativePath(relativePath: string): boolean {
  const parts = relativePath
    .replaceAll("\\", "/")
    .split("/")
    .filter((part) => part.length > 0);
  return parts[0] === ".atum" && parts[1] === "history";
}

export interface ResolvedWorkFileTarget {
  readonly realWorkspaceRoot: string;
  readonly realTargetPath: string;
  readonly canonicalRelativePath: string;
}

/**
 * Resolves a workspace-relative path to its canonical real path within `workspaceRoot`.
 * Resolves existing symlinks and case-insensitive aliases (via native realpath on macOS),
 * and rejects escapes outside the workspace root, `.git`, and `.atum/history`.
 */
export async function resolveWorkFileTarget(
  workspaceRoot: string,
  relativePath: string,
): Promise<ResolvedWorkFileTarget> {
  if (
    typeof relativePath !== "string" ||
    relativePath.length === 0 ||
    relativePath.includes("\0") ||
    NodePath.isAbsolute(relativePath) ||
    /^[a-zA-Z]:[\\/]/.test(relativePath)
  ) {
    throw new WorkTargetPathError({
      message: `Invalid workspace-relative path: '${relativePath}'.`,
    });
  }
  const normalizedRel = relativePath.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
  const segments = normalizedRel.split("/").filter((seg) => seg.length > 0);
  if (
    segments.length === 0 ||
    segments.some((seg) => seg === "." || seg === ".." || isGitSegment(seg))
  ) {
    throw new WorkTargetPathError({
      message: `Path escapes or targets forbidden folder: '${relativePath}'.`,
    });
  }
  if (segments[0] === ".atum" && segments[1] === "history") {
    throw new WorkTargetPathError({
      message: `Path cannot target internal history folder: '${relativePath}'.`,
    });
  }

  const realWorkspaceRoot = await NodeFSP.realpath(NodePath.resolve(workspaceRoot));
  // Resolve the longest existing prefix so symlinks and case-insensitive aliases map to the canonical path.
  let realTargetPath = NodePath.join(realWorkspaceRoot, ...segments);
  for (let index = segments.length; index > 0; index -= 1) {
    const candidate = NodePath.join(realWorkspaceRoot, ...segments.slice(0, index));
    try {
      const resolvedPrefix = await NodeFSP.realpath(candidate);
      realTargetPath = NodePath.join(resolvedPrefix, ...segments.slice(index));
      break;
    } catch (error) {
      const code = (error as NodeJS.ErrnoException).code;
      const exists = await NodeFSP.lstat(candidate).then(
        () => true,
        () => false,
      );
      if (code !== "ENOENT" || exists) {
        throw new WorkTargetPathError({
          message: `Could not resolve workspace path '${relativePath}': ${String(error)}`,
        });
      }
    }
  }

  if (!isInsideRoot(realWorkspaceRoot, realTargetPath)) {
    throw new WorkTargetPathError({
      message: `Resolved path escapes workspace root '${workspaceRoot}': '${relativePath}'.`,
    });
  }

  const canonicalRelativePath = NodePath.relative(realWorkspaceRoot, realTargetPath)
    .split(NodePath.sep)
    .join("/");
  const canonicalSegments = canonicalRelativePath.split("/");
  if (
    canonicalSegments.some((seg) => isGitSegment(seg)) ||
    isWorkHistoryRelativePath(canonicalRelativePath)
  ) {
    throw new WorkTargetPathError({
      message: `Resolved path targets forbidden directory: '${canonicalRelativePath}'.`,
    });
  }

  return {
    realWorkspaceRoot,
    realTargetPath,
    canonicalRelativePath,
  };
}

export class WorkTargetPathError extends Schema.TaggedError<WorkTargetPathError>()(
  "WorkTargetPathError",
  {
    message: Schema.String,
  },
) {}

export type ReadNoFollowResult =
  | { readonly exists: false }
  | {
      readonly exists: true;
      readonly bytes: Buffer;
      readonly sha256: string;
      readonly mode: number;
      readonly dev: number;
      readonly ino: number;
    };

/**
 * Opens `realTargetPath` without following symlinks (`O_NOFOLLOW`), verifies it is a regular file,
 * reads its bytes, and returns its SHA-256 hash and stat metadata.
 */
export async function readRegularFileNoFollow(realTargetPath: string): Promise<ReadNoFollowResult> {
  const flags = NodeFS.constants.O_RDONLY | (NodeFS.constants.O_NOFOLLOW ?? 0);
  let handle: NodeFSP.FileHandle;
  try {
    handle = await NodeFSP.open(realTargetPath, flags);
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code === "ENOENT") {
      return { exists: false };
    }
    throw error;
  }
  try {
    const stat = await handle.stat();
    if (!stat.isFile()) {
      const err = new Error(
        `Target path is not a regular file: ${realTargetPath}`,
      ) as NodeJS.ErrnoException;
      err.code = "EISDIR";
      throw err;
    }
    const bytes = await handle.readFile();
    return {
      exists: true,
      bytes,
      sha256: sha256Hex(bytes),
      mode: stat.mode & 0o777,
      dev: stat.dev,
      ino: stat.ino,
    };
  } finally {
    await handle.close();
  }
}

export async function fsyncDirectory(dirPath: string): Promise<void> {
  let handle: NodeFSP.FileHandle | undefined;
  try {
    handle = await NodeFSP.open(dirPath, NodeFS.constants.O_RDONLY);
    await handle.sync();
  } catch (error) {
    const code = (error as NodeJS.ErrnoException).code;
    if (code !== "EINVAL" && code !== "EISDIR" && code !== "EBADF" && code !== "EPERM") {
      throw error;
    }
  } finally {
    if (handle !== undefined) {
      await handle.close().catch(() => undefined);
    }
  }
}

export function tempFileNameForRequestId(requestId: string): string {
  const encoded = Buffer.from(requestId, "utf8").toString("base64url");
  if (encoded.length <= 120) {
    return `${WORK_WRITE_TEMP_PREFIX}${encoded}${WORK_WRITE_TEMP_SUFFIX}`;
  }
  const digest = NodeCrypto.createHash("sha256").update(requestId).digest("hex").slice(0, 32);
  return `${WORK_WRITE_TEMP_PREFIX}h-${digest}${WORK_WRITE_TEMP_SUFFIX}`;
}

export function isWorkTempFileName(name: string): boolean {
  return name.startsWith(WORK_WRITE_TEMP_PREFIX) && name.endsWith(WORK_WRITE_TEMP_SUFFIX);
}

export function historyDirectoryForFile(
  realWorkspaceRoot: string,
  canonicalRelativePath: string,
): string {
  return NodePath.join(
    realWorkspaceRoot,
    ...WORK_HISTORY_DIR_SEGMENTS,
    ...canonicalRelativePath.split("/"),
  );
}

export async function verifiedHistoryDirectory(
  root: string,
  relativePath: string,
  create: boolean,
) {
  let dir = root;
  for (const segment of [...WORK_HISTORY_DIR_SEGMENTS, ...relativePath.split("/")]) {
    dir = NodePath.join(dir, segment);
    if (create) {
      await NodeFSP.mkdir(dir).catch((error: NodeJS.ErrnoException) => {
        if (error.code !== "EEXIST") throw error;
      });
    }
    const stat = await NodeFSP.lstat(dir).catch((error: NodeJS.ErrnoException) => {
      if (error.code !== "ENOENT") throw error;
      return null;
    });
    if (stat === null && !create) return historyDirectoryForFile(root, relativePath);
    if (!stat?.isDirectory()) throw new Error("History path must contain only directories");
  }
  return dir;
}

export function canonicalPathLockKey(realTargetPath: string): string {
  return `path:${realTargetPath}`;
}

export async function computeCanonicalLockKeys(
  realTargetPath: string,
): Promise<ReadonlyArray<string>> {
  const pathKey = canonicalPathLockKey(realTargetPath);
  const stat = await NodeFSP.lstat(realTargetPath).catch(() => null);
  if (stat !== null && stat.isFile()) {
    const inodeKey = `ino:${stat.dev}:${stat.ino}`;
    return [inodeKey, pathKey];
  }
  return [pathKey];
}

/**
 * Keyed per-canonical-file lock registry.
 * Acquires locks in deterministic lexicographical order (`ino:...` before `path:...`)
 * and re-verifies the file's `dev:ino` after acquisition so concurrent renames/hard-links/symlinks
 * and case-insensitive aliases always serialize on the exact same canonical identity.
 */
export class CanonicalFileLockRegistry {
  readonly #locks = new Map<string, { readonly gate: Semaphore.Semaphore; pending: number }>();

  readonly withSingleKey = <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = this.#locks.get(key) ?? {
          gate: Semaphore.makeUnsafe(1),
          pending: 0,
        };
        entry.pending += 1;
        this.#locks.set(key, entry);
        return entry;
      }),
      (entry) => entry.gate.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.pending -= 1;
          if (entry.pending === 0 && this.#locks.get(key) === entry) {
            this.#locks.delete(key);
          }
        }),
    );

  readonly withKeys = <A, E, R>(
    keys: ReadonlyArray<string>,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => {
    const sorted = Array.from(new Set(keys)).toSorted();
    return sorted.reduceRight<Effect.Effect<A, E, R>>(
      (inner, key) => this.withSingleKey(key, inner),
      effect,
    );
  };

  readonly withCanonicalFileLock = <A, E, R>(
    realTargetPath: string,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => this.withCanonicalFileLocks([realTargetPath], effect);

  /**
   * Acquires canonical (`dev:ino` + `path`) locks for multiple paths simultaneously in
   * deterministic lexicographical order so concurrent multi-path operations (such as atomic
   * starter rename `from -> to`) can never deadlock.
   */
  readonly withCanonicalFileLocks = <A, E, R>(
    realTargetPaths: ReadonlyArray<string>,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => {
    const uniquePaths = Array.from(new Set(realTargetPaths)).toSorted();
    type LockAttemptOutcome = { readonly done: true; readonly value: A } | { readonly done: false };

    const computeAllKeys = (): Promise<ReadonlyArray<string>> =>
      Promise.all(uniquePaths.map((targetPath) => computeCanonicalLockKeys(targetPath))).then(
        (keySets) => Array.from(new Set(keySets.flat())).toSorted(),
      );

    const attempt = (): Effect.Effect<A, E, R> =>
      Effect.promise(computeAllKeys).pipe(
        Effect.flatMap((initialKeys) =>
          this.withKeys(
            initialKeys,
            Effect.promise(computeAllKeys).pipe(
              Effect.flatMap((currentKeys): Effect.Effect<LockAttemptOutcome, E, R> => {
                const same =
                  currentKeys.length === initialKeys.length &&
                  currentKeys.every((key, idx) => key === initialKeys[idx]);
                if (same) {
                  return Effect.map(effect, (value): LockAttemptOutcome => ({ done: true, value }));
                }
                return Effect.succeed<LockAttemptOutcome>({ done: false });
              }),
            ),
          ),
        ),
        Effect.flatMap((outcome) => (outcome.done ? Effect.succeed(outcome.value) : attempt())),
      );
    return attempt();
  };
}

/**
 * Executes a SQLite write-log mutation inside a normal WAL-mode transaction without toggling
 * connection-level `PRAGMA synchronous` on the shared SQLite pool.
 */
export const withFullSyncTransaction = <A, E, R>(
  sql: SqlClient.SqlClient,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E | import("effect/sql/SqlError").SqlError, R> => sql.withTransaction(effect);

// A live dispatch and a file-backed assistant mutation must agree on the hold
// before either touches the editor or the file. Autosaves never take this gate.
export const assistantMutations = new CanonicalFileLockRegistry();

export const defaultResolveWorkspaceRoot = (sql: SqlClient.SqlClient) =>
  Effect.fn("WorkFile.defaultResolveWorkspaceRoot")(function* (threadId: ThreadId) {
    const rows = yield* sql<{ readonly root: string | null }>`
      SELECT COALESCE(
        CASE WHEN json_valid(t.payload_json) THEN NULLIF(json_extract(t.payload_json, '$.worktreePath'), '') END,
        p.workspace_root
      ) AS root
      FROM orchestration_v2_projection_threads t
      LEFT JOIN projection_projects p ON p.project_id = t.project_id
      WHERE t.thread_id = ${threadId} AND t.deleted_at IS NULL
    `;
    return rows[0]?.root ?? null;
  }, Effect.orDie);

export function resolveRelativePathWithinWorkspaceRoot(
  pathApi: {
    readonly isAbsolute: (p: string) => boolean;
    readonly resolve: (...paths: ReadonlyArray<string>) => string;
    readonly relative: (from: string, to: string) => string;
    readonly sep: string;
  },
  workspaceRoot: string,
  relativePath: string,
): { readonly absolutePath: string; readonly relativePath: string } | undefined {
  if (pathApi.isAbsolute(relativePath)) return undefined;
  const absolutePath = pathApi.resolve(workspaceRoot, relativePath);
  // Only the host separator becomes `/`: on POSIX `\` is a file name character.
  const relativeToRoot = pathApi.relative(workspaceRoot, absolutePath).replaceAll(pathApi.sep, "/");
  if (
    relativeToRoot.length === 0 ||
    relativeToRoot === "." ||
    relativeToRoot.startsWith("../") ||
    relativeToRoot === ".." ||
    pathApi.isAbsolute(relativeToRoot)
  ) {
    return undefined;
  }
  return {
    absolutePath,
    relativePath: relativeToRoot,
  };
}
