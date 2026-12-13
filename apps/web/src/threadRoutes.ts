import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentShellStatus } from "@t3tools/client-runtime/state/shell";
import type { EnvironmentThreadState } from "@t3tools/client-runtime/state/threads";
import {
  isListedThreadLineage,
  type EnvironmentId,
  type OrchestrationV2AppThreadLineage,
  type ProjectId,
  type ScopedThreadRef,
  type ThreadId,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import type { DraftId } from "./composerDraftStore";

export type ThreadRouteTarget =
  | {
      kind: "server";
      threadRef: ScopedThreadRef;
    }
  | {
      kind: "draft";
      draftId: DraftId;
    };

type DraftThreadRouteState = {
  environmentId: EnvironmentId;
  threadId: ThreadId;
  promotedTo?: ScopedThreadRef | null;
};

export type ThreadRouteRenderState = "loading" | "ready" | "missing" | "unreachable" | "failed";

export function isThreadRouteSnapshotAuthoritative(
  status: EnvironmentShellStatus | null | undefined,
): boolean {
  return status === "live";
}

export function resolveThreadRouteRenderState(input: {
  bootstrapComplete: boolean;
  serverThreadExists: boolean;
  serverThreadDeleted: boolean;
  unlistedThreadDetail: EnvironmentThreadState;
  draftThreadExists: boolean;
  /** The app has no enabled connection to the thread's environment, so its shell never goes live. */
  environmentUnreachable?: boolean;
}): ThreadRouteRenderState {
  if (input.draftThreadExists || (input.serverThreadExists && !input.serverThreadDeleted)) {
    return "ready";
  }
  if (input.environmentUnreachable) {
    return "unreachable";
  }
  if (!input.bootstrapComplete) {
    return "loading";
  }
  if (input.serverThreadExists || input.unlistedThreadDetail.status === "deleted") {
    return "missing";
  }
  // Shell membership can lag a new thread; its detail decides.
  const projection = Option.getOrNull(input.unlistedThreadDetail.data);
  if (projection === null) {
    return Option.isSome(input.unlistedThreadDetail.error) ? "failed" : "loading";
  }
  return projection.thread.deletedAt !== null || projection.thread.archivedAt !== null
    ? "missing"
    : "ready";
}

export function buildThreadRouteParams(ref: ScopedThreadRef): {
  environmentId: EnvironmentId;
  threadId: ThreadId;
} {
  return {
    environmentId: ref.environmentId,
    threadId: ref.threadId,
  };
}

/** The router keeps reserved characters encoded in location.pathname. */
export function isThreadRoutePathname(pathname: string, ref: ScopedThreadRef): boolean {
  const parts = pathname.replace(/\/$/, "").split("/");
  if (parts.length !== 3 || parts[0] !== "") return false;
  try {
    return (
      decodeURIComponent(parts[1]!) === ref.environmentId &&
      decodeURIComponent(parts[2]!) === ref.threadId
    );
  } catch {
    return false;
  }
}

export function buildDraftThreadRouteParams(draftId: DraftId): {
  draftId: DraftId;
} {
  return { draftId };
}

export function resolveThreadRouteRef(
  params: Partial<Record<"environmentId" | "threadId", string | undefined>>,
): ScopedThreadRef | null {
  if (!params.environmentId || !params.threadId) {
    return null;
  }

  return scopeThreadRef(params.environmentId as EnvironmentId, params.threadId as ThreadId);
}

export function resolveThreadRouteTarget(
  params: Partial<Record<"environmentId" | "threadId" | "draftId", string | undefined>>,
): ThreadRouteTarget | null {
  if (params.environmentId && params.threadId) {
    return {
      kind: "server",
      threadRef: scopeThreadRef(params.environmentId as EnvironmentId, params.threadId as ThreadId),
    };
  }

  if (!params.draftId) {
    return null;
  }

  return {
    kind: "draft",
    draftId: params.draftId as DraftId,
  };
}

export function resolveActiveThreadRouteRef(
  target: ThreadRouteTarget | null,
  draftThread: DraftThreadRouteState | null,
  promotedDraftRedirect: ScopedThreadRef | null = null,
): ScopedThreadRef | null {
  if (target?.kind === "server") {
    return target.threadRef;
  }
  if (target?.kind !== "draft") {
    return null;
  }
  return draftThread?.promotedTo ?? promotedDraftRedirect;
}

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
