import type { ProjectId, RuntimeRequestId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import type { VisibilityAuthority } from "./visibilityAuthority.ts";
import {
  isListedVisibilitySnapshot,
  type ThreadVisibilityFieldsSnapshot,
  type VisibilityClock,
} from "./visibilityClock.ts";
import {
  computeVisibilityRowsHash,
  phoneViewsEqual,
  type PhoneViewRevision,
} from "./viewRevision.ts";

export const MAX_VISIBILITY_CHAIN_DEPTH = 32;

export interface ThreadVisibilityRow extends ThreadVisibilityFieldsSnapshot {
  readonly threadId: ThreadId;
  readonly projectId: ProjectId;
}

export interface PhoneVisibilityScope {
  readonly scopeGeneration: number;
  readonly projectIds: ReadonlyArray<ProjectId>;
}

export type EligibilityFailureReason = "unavailable" | "not-eligible";

export type ThreadEligibilityResult =
  | {
      readonly ok: true;
      readonly view: PhoneViewRevision;
      readonly chainThreadIds: ReadonlyArray<ThreadId>;
    }
  | {
      readonly ok: false;
      readonly reason: EligibilityFailureReason;
    };

export type ListEligibilityResult =
  | {
      readonly ok: true;
      readonly threadIds: ReadonlyArray<ThreadId>;
      readonly view: PhoneViewRevision;
    }
  | {
      readonly ok: false;
      readonly reason: EligibilityFailureReason;
    };

export interface EligibilityLookupDeps<E = never> {
  readonly loadVisibilityRows: (
    threadIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ReadonlyMap<ThreadId, ThreadVisibilityRow>, E>;
  readonly loadCandidateThreadRows: (
    projectIds: ReadonlyArray<ProjectId>,
  ) => Effect.Effect<ReadonlyArray<ThreadVisibilityRow>, E>;
  readonly resolveProject: (
    projectId: ProjectId,
  ) => Effect.Effect<{ readonly exists: boolean; readonly isScratch: boolean }, E>;
  readonly resolveOriginProjectId: (threadId: ThreadId) => Effect.Effect<ProjectId | null, E>;
  readonly visibilityClock: VisibilityClock;
}

function hasHiddenTag(tags: ReadonlyArray<string>, hiddenTagSet: ReadonlySet<string>): boolean {
  if (hiddenTagSet.size === 0 || tags.length === 0) return false;
  for (const tag of tags) {
    if (hiddenTagSet.has(tag.trim())) return true;
  }
  return false;
}

interface ChainResolution {
  readonly ok: true;
  readonly target: ThreadVisibilityRow;
  readonly chainRows: ReadonlyMap<ThreadId, ThreadVisibilityRow>;
  readonly inheritedSources: ReadonlySet<ThreadId>;
}

const resolveVisibilityChain = Effect.fn("phoneVisibility.resolveVisibilityChain")(function* <E>(
  targetThreadId: ThreadId,
  rowsCache: Map<ThreadId, ThreadVisibilityRow | null>,
  loadVisibilityRows: EligibilityLookupDeps<E>["loadVisibilityRows"],
): Effect.fn.Return<ChainResolution | { readonly ok: false }, E> {
  // Iteratively ensure all reachable narrow rows up to depth MAX_VISIBILITY_CHAIN_DEPTH + 1 are loaded.
  let frontier: Array<ThreadId> = [targetThreadId];
  const expanded = new Set<ThreadId>();
  for (let level = 0; level <= MAX_VISIBILITY_CHAIN_DEPTH + 1 && frontier.length > 0; level += 1) {
    const missing = frontier.filter((id) => !rowsCache.has(id));
    if (missing.length > 0) {
      const fetched = yield* loadVisibilityRows(missing);
      for (const id of missing) {
        rowsCache.set(id, fetched.get(id) ?? null);
      }
    }
    const nextFrontier: Array<ThreadId> = [];
    for (const id of frontier) {
      if (expanded.has(id)) continue;
      expanded.add(id);
      const row = rowsCache.get(id) ?? null;
      if (row === null) continue;
      if (row.parentThreadId !== null) {
        nextFrontier.push(row.parentThreadId as ThreadId);
      }
      if (row.forkedFromType === "run" && row.forkedFromThreadId !== null) {
        nextFrontier.push(row.forkedFromThreadId as ThreadId);
      }
    }
    frontier = nextFrontier;
  }

  const target = rowsCache.get(targetThreadId) ?? null;
  if (target === null) return { ok: false as const };

  const chainRows = new Map<ThreadId, ThreadVisibilityRow>();
  const inheritedSources = new Set<ThreadId>();
  const visiting = new Set<ThreadId>();
  // Highest depth at which each node has already been validated as cycle-free & within depth limit.
  const validatedAtDepth = new Map<ThreadId, number>();

  const walk = (id: ThreadId, depth: number, isInherited: boolean): boolean => {
    if (depth > MAX_VISIBILITY_CHAIN_DEPTH) return false;
    if (visiting.has(id)) return false;
    const row = rowsCache.get(id) ?? null;
    if (row === null) return false;

    chainRows.set(id, row);
    const newlyInherited = isInherited && !inheritedSources.has(id);
    if (isInherited) {
      inheritedSources.add(id);
    }

    const prevDepth = validatedAtDepth.get(id);
    if (prevDepth !== undefined && depth <= prevDepth && !newlyInherited) {
      return true;
    }

    visiting.add(id);
    if (row.parentThreadId !== null) {
      if (!walk(row.parentThreadId as ThreadId, depth + 1, false)) {
        visiting.delete(id);
        return false;
      }
    }
    if (row.forkedFromType === "run" && row.forkedFromThreadId !== null) {
      if (!walk(row.forkedFromThreadId as ThreadId, depth + 1, true)) {
        visiting.delete(id);
        return false;
      }
    }
    visiting.delete(id);

    if (prevDepth === undefined || depth > prevDepth) {
      validatedAtDepth.set(id, depth);
    }
    return true;
  };

  if (!walk(targetThreadId, 0, false)) {
    return { ok: false as const };
  }

  return {
    ok: true as const,
    target,
    chainRows,
    inheritedSources,
  };
});

/**
 * Evaluate E0–E8 for a single thread using narrow rows only (§6.2).
 */
export const evaluateThreadEligibility = Effect.fn("phoneVisibility.evaluateThreadEligibility")(
  function* <E>(input: {
    readonly threadId: ThreadId;
    readonly authority: VisibilityAuthority;
    readonly scope: PhoneVisibilityScope;
    readonly deps: EligibilityLookupDeps<E>;
    readonly rowsCache?: Map<ThreadId, ThreadVisibilityRow | null>;
    readonly projectCache?: Map<
      ProjectId,
      { readonly exists: boolean; readonly isScratch: boolean }
    >;
  }): Effect.fn.Return<ThreadEligibilityResult, E> {
    const { threadId, authority, scope, deps } = input;
    // E0: Visibility authority must be verified.
    if (authority.state !== "verified") {
      return { ok: false, reason: "unavailable" } as const;
    }

    const rowsCache = input.rowsCache ?? new Map<ThreadId, ThreadVisibilityRow | null>();
    const projectCache =
      input.projectCache ??
      new Map<ProjectId, { readonly exists: boolean; readonly isScratch: boolean }>();
    const scopeProjectIds = new Set<ProjectId>(scope.projectIds);
    const hiddenTagSet =
      authority.filter.hideTaggedThreads && authority.filter.hiddenThreadTags.length > 0
        ? new Set<string>(authority.filter.hiddenThreadTags)
        : new Set<string>();

    const checkProject = Effect.fn("phoneVisibility.checkProject")(function* (
      projectId: ProjectId,
    ) {
      const cached = projectCache.get(projectId);
      if (cached !== undefined) return cached;
      const resolved = yield* deps.resolveProject(projectId);
      projectCache.set(projectId, resolved);
      return resolved;
    });

    // E6 + E8: Walk full lineage + inherited fork-source chain (depth <= 32, no cycles, no missing rows).
    const chain = yield* resolveVisibilityChain(threadId, rowsCache, deps.loadVisibilityRows);
    if (!chain.ok) {
      return { ok: false, reason: "not-eligible" } as const;
    }

    const { target, chainRows, inheritedSources } = chain;

    // E1 (target): Row exists, not deleted, not archived.
    if (target.deletedAt !== null || target.archivedAt !== null) {
      return { ok: false, reason: "not-eligible" } as const;
    }

    // E3 & E5 (whole chain): hidden !== true, guestShare absent/null, no hidden tag while filter enabled.
    for (const row of chainRows.values()) {
      if (row.hidden || row.guestSharePresent) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      if (hasHiddenTag(row.tags, hiddenTagSet)) {
        return { ok: false, reason: "not-eligible" } as const;
      }
    }

    // Target + every inherited source must pass E2, E4, E7 (and E8 already ensured existence).
    const checkedForScopeAndOrigin: Array<ThreadVisibilityRow> = [target];
    for (const sourceId of inheritedSources) {
      if (sourceId === target.threadId) continue;
      const sourceRow = chainRows.get(sourceId);
      if (sourceRow === undefined) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      checkedForScopeAndOrigin.push(sourceRow);
    }

    const originProjects = new Set<ProjectId>();
    for (const row of checkedForScopeAndOrigin) {
      // E4: Listed lineage and not delegated app thread.
      if (!isListedVisibilitySnapshot(row)) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      // E7 (part 1): cloudBrowserRelay must not be set.
      if (row.cloudBrowserRelay) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      // E2: project_id in personalScope(), project resolves, and is not scratch.
      if (!scopeProjectIds.has(row.projectId)) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      const projectInfo = yield* checkProject(row.projectId);
      if (!projectInfo.exists || projectInfo.isScratch) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      // E7 (part 2): Original project from preserved thread.created resolves and is not scratch.
      const originProjectId = yield* deps.resolveOriginProjectId(row.threadId);
      if (originProjectId === null) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      const originInfo = yield* checkProject(originProjectId);
      if (!originInfo.exists || originInfo.isScratch) {
        return { ok: false, reason: "not-eligible" } as const;
      }
      if (originProjectId !== row.projectId) originProjects.add(originProjectId);
    }

    const chainValues = [...chainRows.values()];
    // E7 still depends on a moved thread's original project, including a fork source's.
    let rev = deps.visibilityClock.chainRevision(chainValues);
    for (const projectId of originProjects) {
      rev = Math.max(rev, deps.visibilityClock.projectStamp(projectId));
    }
    const view: PhoneViewRevision = {
      epoch: authority.epoch,
      settings: authority.generation,
      scope: scope.scopeGeneration,
      rev,
      vis: computeVisibilityRowsHash(chainValues),
    };

    return {
      ok: true,
      view,
      chainThreadIds: chainValues.map((row) => row.threadId),
    } as const;
  },
);

/**
 * Evaluate eligible thread IDs and list view revision using narrow rows only (§6.2, §6.3, §6.4).
 */
export const evaluateEligibleThreadList = Effect.fn("phoneVisibility.evaluateEligibleThreadList")(
  function* <E>(input: {
    readonly authority: VisibilityAuthority;
    readonly scope: PhoneVisibilityScope;
    readonly deps: EligibilityLookupDeps<E>;
  }): Effect.fn.Return<ListEligibilityResult, E> {
    const { authority, scope, deps } = input;
    if (authority.state !== "verified") {
      return { ok: false, reason: "unavailable" } as const;
    }

    if (scope.projectIds.length === 0) {
      return {
        ok: true,
        threadIds: [],
        view: {
          epoch: authority.epoch,
          settings: authority.generation,
          scope: scope.scopeGeneration,
          rev: deps.visibilityClock.listStamp(),
          vis: computeVisibilityRowsHash([]),
        },
      } as const;
    }

    const candidates = yield* deps.loadCandidateThreadRows(scope.projectIds);
    const rowsCache = new Map<ThreadId, ThreadVisibilityRow | null>();
    for (const row of candidates) {
      rowsCache.set(row.threadId, row);
    }
    const projectCache = new Map<
      ProjectId,
      { readonly exists: boolean; readonly isScratch: boolean }
    >();

    const eligibleRows: Array<ThreadVisibilityRow> = [];
    for (const candidate of candidates) {
      const result = yield* evaluateThreadEligibility({
        threadId: candidate.threadId,
        authority,
        scope,
        deps,
        rowsCache,
        projectCache,
      });
      if (result.ok) {
        eligibleRows.push(candidate);
      }
    }

    const view: PhoneViewRevision = {
      epoch: authority.epoch,
      settings: authority.generation,
      scope: scope.scopeGeneration,
      rev: deps.visibilityClock.listStamp(),
      vis: computeVisibilityRowsHash(eligibleRows),
    };

    return {
      ok: true,
      threadIds: eligibleRows.map((row) => row.threadId),
      view,
    } as const;
  },
);

export type PhoneRowState = "needs_you" | "running" | "failed" | "idle";

export interface PhonePendingRequestSummary {
  readonly id: RuntimeRequestId;
  readonly kind: "approval" | "question";
  readonly createdAt: string;
}

export interface PhoneRowSummary {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly branch: string | null;
  readonly state: PhoneRowState;
  readonly itemCount: number;
  readonly updatedAt: string;
  readonly pending: PhonePendingRequestSummary | null;
  readonly pendingCount: number;
}

export interface PhoneListCounts {
  readonly needs_you: number;
  readonly running: number;
  readonly recent: number;
}

export interface RawPhoneRowSummaryInput {
  readonly threadId: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly branch: string | null;
  readonly updatedAt: string;
  readonly activeRunStatus: string | null;
  readonly latestRunStatus: string | null;
  readonly itemCount: number;
  readonly pendingRequests: ReadonlyArray<{
    readonly runtimeRequestId: RuntimeRequestId;
    readonly kind: string;
    readonly createdAt: string;
    readonly blocking: boolean;
  }>;
}

const RUNNING_RUN_STATUSES = new Set<string>(["running", "starting", "waiting"]);

export function toPhonePendingRequestKind(kind: string): "approval" | "question" {
  return kind === "user_input" ? "question" : "approval";
}

/**
 * Pure post-eligibility row state & pending request reducer (§6.3).
 * State precedence: needs_you > running (running|starting|waiting) > failed > idle.
 * Only blocking pending requests (`responseCapability.type IS NOT 'message'`) contribute to
 * `needs_you`, `pending` (oldest blocking), and `pendingCount`.
 */
export function buildPhoneRowSummary(input: RawPhoneRowSummaryInput): PhoneRowSummary {
  const blockingRequests = input.pendingRequests
    .filter((req) => req.blocking)
    .toSorted(
      (a, b) =>
        a.createdAt.localeCompare(b.createdAt) ||
        a.runtimeRequestId.localeCompare(b.runtimeRequestId),
    );
  const oldestBlocking = blockingRequests[0];

  let state: PhoneRowState;
  if (blockingRequests.length > 0) {
    state = "needs_you";
  } else if (input.activeRunStatus !== null && RUNNING_RUN_STATUSES.has(input.activeRunStatus)) {
    state = "running";
  } else if (input.latestRunStatus === "failed") {
    state = "failed";
  } else {
    state = "idle";
  }

  return {
    id: input.threadId,
    title: input.title,
    projectId: input.projectId,
    branch: input.branch,
    state,
    itemCount: input.itemCount,
    updatedAt: input.updatedAt,
    pending:
      oldestBlocking === undefined
        ? null
        : {
            id: oldestBlocking.runtimeRequestId,
            kind: toPhonePendingRequestKind(oldestBlocking.kind),
            createdAt: oldestBlocking.createdAt,
          },
    pendingCount: blockingRequests.length,
  };
}

export function computePhoneListCounts(rows: ReadonlyArray<PhoneRowSummary>): PhoneListCounts {
  let needsYou = 0;
  let running = 0;
  for (const row of rows) {
    if (row.state === "needs_you") needsYou += 1;
    else if (row.state === "running") running += 1;
  }
  return {
    needs_you: needsYou,
    running,
    recent: rows.length,
  };
}

export type FinalDeliveryResult<A> =
  | { readonly ok: true; readonly view: PhoneViewRevision; readonly value: A }
  | {
      readonly ok: false;
      readonly code: "view_changed" | "not_available" | "visibility_unavailable";
      readonly status: 409 | 404 | 503;
    };

/**
 * Re-read the view immediately before delivering any prepared response body (§6.3).
 * If eligibility failed or the view moved, discards the prepared body and returns the refusal.
 */
export function verifyBeforeDelivery<A, E, R>(
  preparedView: PhoneViewRevision,
  preparedValue: A,
  recheck: Effect.Effect<
    | { readonly ok: true; readonly view: PhoneViewRevision }
    | { readonly ok: false; readonly reason: EligibilityFailureReason },
    E,
    R
  >,
): Effect.Effect<FinalDeliveryResult<A>, E, R> {
  return recheck.pipe(
    Effect.map((current): FinalDeliveryResult<A> => {
      if (!current.ok) {
        return current.reason === "unavailable"
          ? { ok: false, code: "visibility_unavailable", status: 503 }
          : { ok: false, code: "not_available", status: 404 };
      }
      if (!phoneViewsEqual(preparedView, current.view)) {
        return { ok: false, code: "view_changed", status: 409 };
      }
      return { ok: true, view: current.view, value: preparedValue };
    }),
  );
}
