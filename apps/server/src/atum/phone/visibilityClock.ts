import { isListedThreadLineage, type ProjectId, type ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";

export interface ThreadVisibilityFieldsSnapshot {
  readonly projectId: string;
  readonly deletedAt: string | null;
  readonly archivedAt: string | null;
  readonly hidden: boolean;
  readonly tags: ReadonlyArray<string>;
  readonly guestSharePresent: boolean;
  readonly cloudBrowserRelay: boolean;
  readonly parentThreadId: string | null;
  readonly relationshipToParent: "fork" | "subagent" | null;
  readonly sideChat: boolean;
  readonly workflowStep: boolean;
  readonly delegatedFromThreadId: string | null;
  readonly forkedFromType: string | null;
  readonly forkedFromThreadId: string | null;
  readonly forkedFromRunId: string | null;
}

export interface ProjectVisibilityFieldsSnapshot {
  readonly deletedAt: string | null;
  readonly workspaceRoot: string;
}

export type VisibilityClockEvent =
  | {
      readonly kind: "thread";
      readonly threadId: ThreadId;
      readonly rev: number;
      readonly listAffected: boolean;
    }
  | {
      readonly kind: "project";
      readonly projectId: ProjectId;
      readonly rev: number;
      readonly listAffected: true;
    };

export function isListedVisibilitySnapshot(snapshot: ThreadVisibilityFieldsSnapshot): boolean {
  return (
    isListedThreadLineage({
      parentThreadId: snapshot.parentThreadId as ThreadId | null,
      relationshipToParent: snapshot.relationshipToParent,
      rootThreadId: "" as ThreadId,
      ...(snapshot.sideChat ? { sideChat: true } : {}),
      ...(snapshot.workflowStep ? { workflowStep: true } : {}),
    }) && snapshot.delegatedFromThreadId === null
  );
}

export function threadVisibilityFieldsEqual(
  left: ThreadVisibilityFieldsSnapshot,
  right: ThreadVisibilityFieldsSnapshot,
): boolean {
  if (
    left.projectId !== right.projectId ||
    left.deletedAt !== right.deletedAt ||
    left.archivedAt !== right.archivedAt ||
    left.hidden !== right.hidden ||
    left.guestSharePresent !== right.guestSharePresent ||
    left.cloudBrowserRelay !== right.cloudBrowserRelay ||
    left.parentThreadId !== right.parentThreadId ||
    left.relationshipToParent !== right.relationshipToParent ||
    left.sideChat !== right.sideChat ||
    left.workflowStep !== right.workflowStep ||
    left.delegatedFromThreadId !== right.delegatedFromThreadId ||
    left.forkedFromType !== right.forkedFromType ||
    left.forkedFromThreadId !== right.forkedFromThreadId ||
    left.forkedFromRunId !== right.forkedFromRunId
  ) {
    return false;
  }
  if (left.tags.length !== right.tags.length) return false;
  for (let i = 0; i < left.tags.length; i += 1) {
    if (left.tags[i] !== right.tags[i]) return false;
  }
  return true;
}

export function projectVisibilityFieldsEqual(
  left: ProjectVisibilityFieldsSnapshot,
  right: ProjectVisibilityFieldsSnapshot,
): boolean {
  return left.deletedAt === right.deletedAt && left.workspaceRoot === right.workspaceRoot;
}

// Single process-wide monotonic integer (§6.2 edit 3).
let processVisibilityClock = 0;

export class VisibilityClock {
  private readonly threadStamps = new Map<string, number>();
  private readonly projectStamps = new Map<string, number>();
  private currentListStamp = 0;
  private readonly listeners = new Set<(event: VisibilityClockEvent) => void>();

  private emit(event: VisibilityClockEvent): void {
    for (const listener of this.listeners) {
      listener(event);
    }
  }

  /** Advance clock on a thread visibility-field transition (insert, delete, or narrow field diff). */
  recordThreadTransition(
    threadId: ThreadId,
    before: ThreadVisibilityFieldsSnapshot | null,
    after: ThreadVisibilityFieldsSnapshot | null,
  ): number | null {
    if (before === null && after === null) return null;
    if (before !== null && after !== null && threadVisibilityFieldsEqual(before, after)) {
      return null;
    }
    const n = ++processVisibilityClock;
    this.threadStamps.set(threadId, n);
    const listAffected =
      (before !== null && isListedVisibilitySnapshot(before)) ||
      (after !== null && isListedVisibilitySnapshot(after));
    if (listAffected) {
      this.currentListStamp = n;
    }
    this.emit({
      kind: "thread",
      threadId,
      rev: n,
      listAffected,
    });
    return n;
  }

  /** Advance clock on project creation, deletion, scratch status, or workspace root transition. */
  recordProjectTransition(
    projectId: ProjectId,
    before: ProjectVisibilityFieldsSnapshot | null,
    after: ProjectVisibilityFieldsSnapshot | null,
  ): number | null {
    if (before === null && after === null) return null;
    if (before !== null && after !== null && projectVisibilityFieldsEqual(before, after)) {
      return null;
    }
    const n = ++processVisibilityClock;
    this.projectStamps.set(projectId, n);
    this.currentListStamp = n;
    this.emit({
      kind: "project",
      projectId,
      rev: n,
      listAffected: true,
    });
    return n;
  }

  threadStamp(threadId: string): number {
    return this.threadStamps.get(threadId) ?? 0;
  }

  projectStamp(projectId: string): number {
    return this.projectStamps.get(projectId) ?? 0;
  }

  listStamp(): number {
    return this.currentListStamp;
  }

  /**
   * Detail/history revision: max(threadStamp[m], projectStamp[project of m]) across every member
   * of the visibility chain (target, lineage ancestors, inherited sources) (§6.4).
   */
  chainRevision(
    members: ReadonlyArray<{ readonly threadId: string; readonly projectId: string }>,
  ): number {
    let maxRev = 0;
    for (const member of members) {
      const tStamp = this.threadStamps.get(member.threadId) ?? 0;
      const pStamp = this.projectStamps.get(member.projectId) ?? 0;
      if (tStamp > maxRev) maxRev = tStamp;
      if (pStamp > maxRev) maxRev = pStamp;
    }
    return maxRev;
  }

  subscribeListener(listener: (event: VisibilityClockEvent) => void): () => void {
    this.listeners.add(listener);
    return () => {
      this.listeners.delete(listener);
    };
  }

  get changes(): Stream.Stream<VisibilityClockEvent> {
    return Stream.callback<VisibilityClockEvent>((queue) =>
      Effect.acquireRelease(
        Effect.sync(() => {
          const listener = (event: VisibilityClockEvent) => {
            Queue.offerUnsafe(queue, event);
          };
          this.listeners.add(listener);
          return listener;
        }),
        (listener) =>
          Effect.sync(() => {
            this.listeners.delete(listener);
          }),
      ),
    );
  }
}

const clocksBySqlClient = new WeakMap<object, VisibilityClock>();

/**
 * Resolve the VisibilityClock bound to a SqlClient instance so ProjectionStore and ProjectStore
 * share the same stamps without adding new Effect service dependencies to existing layers.
 */
export function visibilityClockForSql(sql: object): VisibilityClock {
  let clock = clocksBySqlClient.get(sql);
  if (clock === undefined) {
    clock = new VisibilityClock();
    clocksBySqlClient.set(sql, clock);
  }
  return clock;
}
