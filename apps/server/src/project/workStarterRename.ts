// oxlint-disable effecttsgo/node-builtin-import -- Coordinates artifact settlement identity and scans workspace root for default starter files.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";

import type { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";

import { buildStarterRenamedRelativePath, isDefaultStarterFileName } from "./workNamingGate.ts";
import type * as WorkFileWriter from "./WorkFileWriter.ts";
import type * as WorkPanelService from "./WorkPanelService.ts";

const MAX_TRACKED_ARTIFACT_RECORDS = 2_048;

const normalizeRel = (relativePath: string): string =>
  relativePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "");

const artifactKey = (threadId: ThreadId, relativePath: string): string =>
  `${threadId}\0${normalizeRel(relativePath)}`;

const artifactIdByThreadPath = new Map<string, string>();
const settlementLocksByThread = new Map<
  ThreadId,
  { readonly gate: Semaphore.Semaphore; pending: number }
>();

/**
 * Serializes settlements and atomic starter renames per thread so:
 * - A starter rename waits for any in-flight settlement of that artifact to finish cleanly;
 * - Any settlement starting after the rename sees the new path and reuses the SAME artifactId.
 */
export const withWorkArtifactSettlementGate = <A, E, R>(
  threadId: ThreadId,
  effect: Effect.Effect<A, E, R>,
): Effect.Effect<A, E, R> =>
  Effect.acquireUseRelease(
    Effect.sync(() => {
      const entry = settlementLocksByThread.get(threadId) ?? {
        gate: Semaphore.makeUnsafe(1),
        pending: 0,
      };
      entry.pending += 1;
      settlementLocksByThread.set(threadId, entry);
      return entry;
    }),
    (entry) => entry.gate.withPermits(1)(effect),
    (entry) =>
      Effect.sync(() => {
        entry.pending -= 1;
        if (entry.pending === 0 && settlementLocksByThread.get(threadId) === entry) {
          settlementLocksByThread.delete(threadId);
        }
      }),
  );

export function getWorkArtifactIdForPath(
  threadId: ThreadId,
  relativePath: string,
): string | undefined {
  return artifactIdByThreadPath.get(artifactKey(threadId, relativePath));
}

export function getOrCreateWorkArtifactId(threadId: ThreadId, relativePath: string): string {
  const key = artifactKey(threadId, relativePath);
  const existing = artifactIdByThreadPath.get(key);
  if (existing !== undefined) {
    artifactIdByThreadPath.delete(key);
    artifactIdByThreadPath.set(key, existing);
    return existing;
  }
  const artifactId = NodeCrypto.randomUUID();
  artifactIdByThreadPath.set(key, artifactId);
  if (artifactIdByThreadPath.size > MAX_TRACKED_ARTIFACT_RECORDS) {
    for (const oldest of artifactIdByThreadPath.keys()) {
      artifactIdByThreadPath.delete(oldest);
      if (artifactIdByThreadPath.size <= MAX_TRACKED_ARTIFACT_RECORDS) break;
    }
  }
  return artifactId;
}

/**
 * Re-binds an artifact record (`artifactId -> path`) when a starter file is atomically renamed.
 * If no artifact id existed yet for `fromRelativePath`, allocates one now and binds it to
 * `toRelativePath` so all subsequent settlements share the same artifact identity.
 */
export function rebindWorkArtifactPath(
  threadId: ThreadId,
  fromRelativePath: string,
  toRelativePath: string,
): string {
  const fromKey = artifactKey(threadId, fromRelativePath);
  const toKey = artifactKey(threadId, toRelativePath);
  const existing = artifactIdByThreadPath.get(fromKey);
  const artifactId = existing ?? artifactIdByThreadPath.get(toKey) ?? NodeCrypto.randomUUID();
  artifactIdByThreadPath.delete(fromKey);
  artifactIdByThreadPath.delete(toKey);
  artifactIdByThreadPath.set(toKey, artifactId);
  if (artifactIdByThreadPath.size > MAX_TRACKED_ARTIFACT_RECORDS) {
    for (const oldest of artifactIdByThreadPath.keys()) {
      artifactIdByThreadPath.delete(oldest);
      if (artifactIdByThreadPath.size <= MAX_TRACKED_ARTIFACT_RECORDS) break;
    }
  }
  return artifactId;
}

export function resetWorkArtifactRegistryForTests(): void {
  artifactIdByThreadPath.clear();
}

class WorkStarterScanError extends Schema.TaggedError<WorkStarterScanError>()(
  "WorkStarterScanError",
  { cause: Schema.Defect() },
) {}

/**
 * Atomically renames any remaining default starter file in the thread workspace to
 * `<Session Title>.<ext>` via `WorkFileWriter.renameStarter`. No-replace and idempotent.
 */
export const renameWorkStarterForTitle = Effect.fn("Work.renameStarterForTitle")(function* (input: {
  readonly threadId: ThreadId;
  readonly workspaceRoot: string;
  readonly sessionTitle: string;
  readonly workFileWriter: WorkFileWriter.WorkFileWriter["Service"];
  readonly workPanel?: WorkPanelService.WorkPanelService["Service"] | undefined;
}): Effect.fn.Return<
  WorkFileWriter.WorkFileRenameStarterResult | null,
  WorkStarterScanError | WorkFileWriter.WorkFileWriteError
> {
  const entries = yield* Effect.tryPromise({
    try: () => NodeFSP.readdir(input.workspaceRoot, { withFileTypes: true }),
    catch: (cause) => new WorkStarterScanError({ cause }),
  });

  for (const entry of entries) {
    if (!entry.isFile() || entry.isSymbolicLink()) continue;
    if (!isDefaultStarterFileName(entry.name)) continue;
    const toRelativePath = buildStarterRenamedRelativePath({
      starterRelativePath: entry.name,
      sessionTitle: input.sessionTitle,
    });
    if (toRelativePath === undefined) return null;
    return yield* input.workFileWriter.renameStarter({
      threadId: input.threadId,
      workspaceRoot: input.workspaceRoot,
      fromRelativePath: entry.name,
      toRelativePath,
      workPanel: input.workPanel,
    });
  }
  return null;
});
