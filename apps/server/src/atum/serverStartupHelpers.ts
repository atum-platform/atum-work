import {
  isListedThreadLineage,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

/**
 * Picks the cold-open bootstrap thread for a project from `listActiveShellIndex()` (ordered by
 * `updated_at ASC`). Prefers the most recently updated unsettled thread and never strands startup
 * on an already-settled thread (nor launches a new server thread when settled threads already exist).
 */
export function selectBootstrapThread<
  T extends {
    readonly id: ThreadId;
    readonly projectId: ProjectId;
    readonly lineage: OrchestrationV2AppThreadLineage;
    readonly settledAt: unknown;
    readonly settledOverride: "settled" | "active" | null;
  },
>(
  threads: ReadonlyArray<T>,
  projectId: ProjectId,
): { readonly hasProjectThreads: boolean; readonly thread: T | undefined } {
  const projectThreads = threads.filter(
    (thread) => thread.projectId === projectId && isListedThreadLineage(thread.lineage),
  );
  const activeThread = projectThreads.findLast(
    (thread) => thread.settledAt === null && thread.settledOverride !== "settled",
  );
  return {
    hasProjectThreads: projectThreads.length > 0,
    thread: activeThread,
  };
}
