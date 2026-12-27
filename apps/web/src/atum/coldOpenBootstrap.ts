import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
  type ThreadId,
} from "@t3tools/contracts";

import { isThreadRoutePathname } from "../threadRoutes";

export function isSettledThreadShell(
  thread:
    | {
        readonly settledAt?: unknown;
        readonly settledOverride?: "settled" | "active" | null | undefined;
      }
    | null
    | undefined,
): boolean {
  return thread != null && (thread.settledAt != null || thread.settledOverride === "settled");
}

export interface ColdOpenAutoLandedTarget {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly threadId: ThreadId;
}

/**
 * Advances the one-shot startup auto-landed thread state. Consumes and clears the target
 * permanently on the first live (authoritative) shell result (whether active or settled) OR as
 * soon as the user navigates away, so a stale cached shell cannot disarm the startup guard
 * prematurely and a later explicit click on a settled thread is never redirected.
 */
export function stepColdOpenAutoLandedTarget(input: {
  readonly target: ColdOpenAutoLandedTarget | null;
  readonly pathname: string;
  readonly shellIsAuthoritative: boolean;
  readonly shell: {
    readonly settledAt?: unknown;
    readonly settledOverride?: "settled" | "active" | null | undefined;
  } | null;
}): {
  readonly nextTarget: ColdOpenAutoLandedTarget | null;
  readonly settledTargetToRedirect: ColdOpenAutoLandedTarget | null;
} {
  if (input.target === null) {
    return { nextTarget: null, settledTargetToRedirect: null };
  }
  const landedRef = scopeThreadRef(input.target.environmentId, input.target.threadId);
  if (!isThreadRoutePathname(input.pathname, landedRef)) {
    return { nextTarget: null, settledTargetToRedirect: null };
  }
  if (!input.shellIsAuthoritative || input.shell === null) {
    return { nextTarget: input.target, settledTargetToRedirect: null };
  }
  return {
    nextTarget: null,
    settledTargetToRedirect: isSettledThreadShell(input.shell) ? input.target : null,
  };
}

/**
 * Resolves the cold-open automatic bootstrap landing thread. If the server's bootstrap target is
 * already settled, falls back to the most recently updated active (unsettled) thread in that
 * project, or `null` so the index route opens a clean draft instead of stranding on an old thread.
 */
export function resolveColdOpenBootstrapThreadId<
  T extends {
    readonly id: ThreadId;
    readonly environmentId: EnvironmentId;
    readonly projectId: ProjectId;
    readonly updatedAt: string;
    readonly settledAt?: unknown;
    readonly settledOverride?: "settled" | "active" | null | undefined;
    readonly archivedAt?: unknown;
    readonly deletedAt?: unknown;
    readonly lineage: OrchestrationV2AppThreadLineage;
  },
>(input: {
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly bootstrapThreadId: ThreadId;
  readonly bootstrapThread: Pick<T, "settledAt" | "settledOverride"> | null;
  readonly threads: ReadonlyArray<T>;
}): ThreadId | null {
  if (!isSettledThreadShell(input.bootstrapThread)) {
    return input.bootstrapThreadId;
  }
  const active = input.threads
    .filter(
      (thread) =>
        thread.environmentId === input.environmentId &&
        thread.projectId === input.projectId &&
        thread.archivedAt == null &&
        thread.deletedAt == null &&
        isListedThreadLineage(thread.lineage) &&
        !isSettledThreadShell(thread),
    )
    .toSorted((left, right) => right.updatedAt.localeCompare(left.updatedAt));
  return active[0]?.id ?? null;
}
