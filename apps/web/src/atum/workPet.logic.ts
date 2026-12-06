import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";

import { resolveBackgroundThreadRequest } from "../components/backgroundThreadAnnouncement";
import { hasUnseenCompletion, resolveThreadLastVisitedAt } from "../components/Sidebar.logic";
import {
  hasValidPetPresentationMetadata,
  type PetCommand,
  type PetInfo,
  type PetSignals,
} from "#atum-pet-kit";

/** Matches Desktop `PET_FAILED_MS`: a failed run shows on the companion for 30 s when unseen. */
export const WORK_PET_FAILED_MS = 30_000;

export interface WorkPetHostState {
  readonly enabled: boolean;
  readonly revision?: number;
  readonly sprite?: PetInfo | null;
  readonly roaming?: boolean;
  readonly canEdit?: boolean;
  readonly status?: "ready" | "hidden" | "none" | "unavailable" | "error";
  readonly conflict?: boolean;
  readonly slug?: string;
  readonly displayName?: string;
  readonly mime?: string;
  readonly spritesheetBase64?: string;
  readonly spritesheetRevision?: string;
  readonly frameW?: number;
  readonly frameH?: number;
  readonly framesPerState?: number;
  readonly framesByState?: Record<string, number>;
  readonly framesByRow?: Record<string, number>;
  readonly loopMs?: number;
  readonly scale?: number;
  readonly size?: number;
  readonly stateRows?: string[];
  readonly sizeClass?: PetInfo["sizeClass"];
  readonly anchor?: PetInfo["anchor"];
  readonly bounds?: PetInfo["bounds"];
  readonly locomotion?: PetInfo["locomotion"];
  readonly held?: PetInfo["held"];
}

export type NormalizedWorkPetState =
  | { readonly kind: "none" }
  | { readonly kind: "hidden"; readonly revision?: number }
  | { readonly kind: "unavailable" }
  | {
      readonly kind: "ready";
      readonly revision?: number;
      readonly roaming: boolean;
      readonly canEdit: boolean;
      readonly sprite: PetInfo;
    };

export interface WorkPetSignalsInput {
  readonly threads: ReadonlyArray<EnvironmentThreadShell>;
  readonly liveEnvironmentIds: ReadonlySet<string>;
  readonly localVisits: Readonly<Record<string, string>>;
  readonly openThreadRef: ScopedThreadRef | null;
  readonly now?: number;
}

export interface WorkPetSignalSnapshot {
  readonly work: PetSignals["work"];
  readonly bubble: "yourTurn" | null;
  readonly targetThreadRef: ScopedThreadRef | null;
  readonly waitingThreadRef: ScopedThreadRef | null;
  readonly nextChangeAt: number | null;
  readonly unseenCompletionCount: number;
  readonly unseenFailureKeys: ReadonlySet<string>;
}

export interface WorkPetReactionTracker {
  readonly initialized: boolean;
  readonly previousUnseenCompletions: number;
  readonly seenFailureKeys: ReadonlySet<string>;
  readonly consecutiveCompletions: number;
}

export interface WorkPetReactionStep {
  readonly tracker: WorkPetReactionTracker;
  readonly command: PetCommand | null;
}

function threadTimestampMs(timestamp: string | null | undefined): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function failureIdentity(threadKey: string, thread: EnvironmentThreadShell): string {
  const run = thread.latestRun;
  return `${threadKey}:${run?.runId ?? ""}:${run?.completedAt ?? run?.startedAt ?? ""}`;
}

/**
 * Pure native Work signal mapper (plan §2.2) consuming the same thread list the sidebar draws.
 * Priority: waiting > working > recent unseen failure (30 s) > idle. Open thread wins ties within
 * each tier.
 */
export function workPetSignals({
  threads,
  liveEnvironmentIds,
  localVisits,
  openThreadRef,
  now = Date.now(),
}: WorkPetSignalsInput): WorkPetSignalSnapshot {
  const openKey = openThreadRef ? scopedThreadKey(openThreadRef) : null;

  let waitingCandidate: {
    readonly ref: ScopedThreadRef;
    readonly isOpen: boolean;
    readonly updatedAtMs: number;
  } | null = null;
  let workingCandidate: {
    readonly ref: ScopedThreadRef;
    readonly isOpen: boolean;
    readonly updatedAtMs: number;
  } | null = null;
  let failedCandidate: {
    readonly ref: ScopedThreadRef;
    readonly isOpen: boolean;
    readonly failedAtMs: number;
    readonly expiresAt: number;
  } | null = null;

  let unseenCompletionCount = 0;
  const unseenFailureKeys = new Set<string>();

  for (const thread of threads) {
    if (
      thread.archivedAt !== null ||
      (thread as { readonly deletedAt?: string | null }).deletedAt != null ||
      !isListedThreadLineage(thread.lineage)
    ) {
      continue;
    }
    if (!liveEnvironmentIds.has(thread.environmentId)) continue;

    const ref = scopeThreadRef(thread.environmentId, thread.id);
    const key = scopedThreadKey(ref);
    const isOpen = openKey !== null && key === openKey;
    const updatedAtMs = threadTimestampMs(thread.updatedAt);
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, localVisits[key]);

    if (resolveBackgroundThreadRequest(thread).request !== null) {
      if (
        !waitingCandidate ||
        (isOpen && !waitingCandidate.isOpen) ||
        (isOpen === waitingCandidate.isOpen && updatedAtMs > waitingCandidate.updatedAtMs)
      ) {
        waitingCandidate = { ref, isOpen, updatedAtMs };
      }
    }

    if (threadRuntimeIsActive(thread.runtime)) {
      if (
        !workingCandidate ||
        (isOpen && !workingCandidate.isOpen) ||
        (isOpen === workingCandidate.isOpen && updatedAtMs > workingCandidate.updatedAtMs)
      ) {
        workingCandidate = { ref, isOpen, updatedAtMs };
      }
    }

    if (hasUnseenRunFailure({ latestRun: thread.latestRun, lastVisitedAt })) {
      unseenFailureKeys.add(failureIdentity(key, thread));
      const failedAtMs = Date.parse(thread.latestRun?.completedAt ?? "");
      const expiresAt = failedAtMs + WORK_PET_FAILED_MS;
      if (Number.isFinite(failedAtMs) && now < expiresAt) {
        if (
          !failedCandidate ||
          (isOpen && !failedCandidate.isOpen) ||
          (isOpen === failedCandidate.isOpen && failedAtMs > failedCandidate.failedAtMs)
        ) {
          failedCandidate = { ref, isOpen, failedAtMs, expiresAt };
        }
      }
    }

    if (
      thread.settledOverride !== "settled" &&
      thread.latestRun?.status !== "failed" &&
      hasUnseenCompletion({ ...thread, lastVisitedAt })
    ) {
      unseenCompletionCount += 1;
    }
  }

  if (waitingCandidate) {
    return {
      work: "waiting",
      bubble: "yourTurn",
      targetThreadRef: waitingCandidate.ref,
      waitingThreadRef: waitingCandidate.ref,
      nextChangeAt: null,
      unseenCompletionCount,
      unseenFailureKeys,
    };
  }

  if (workingCandidate) {
    return {
      work: "working",
      bubble: null,
      targetThreadRef: workingCandidate.ref,
      waitingThreadRef: null,
      nextChangeAt: null,
      unseenCompletionCount,
      unseenFailureKeys,
    };
  }

  if (failedCandidate) {
    return {
      work: "failed",
      bubble: null,
      targetThreadRef: failedCandidate.ref,
      waitingThreadRef: null,
      nextChangeAt: failedCandidate.expiresAt,
      unseenCompletionCount,
      unseenFailureKeys,
    };
  }

  return {
    work: "idle",
    bubble: null,
    targetThreadRef: null,
    waitingThreadRef: null,
    nextChangeAt: null,
    unseenCompletionCount,
    unseenFailureKeys,
  };
}

/**
 * Pure deadline selector for React clock hooks (`useNowAfter`): finds the expiry timestamp of the
 * candidate unseen failure without reading the wall clock.
 */
export function nextWorkPetFailureDeadline(input: Omit<WorkPetSignalsInput, "now">): number | null {
  const openKey = input.openThreadRef ? scopedThreadKey(input.openThreadRef) : null;
  let candidate: { readonly isOpen: boolean; readonly failedAtMs: number } | null = null;
  for (const thread of input.threads) {
    if (
      thread.archivedAt !== null ||
      (thread as { readonly deletedAt?: string | null }).deletedAt != null ||
      !isListedThreadLineage(thread.lineage)
    ) {
      continue;
    }
    if (!input.liveEnvironmentIds.has(thread.environmentId)) continue;
    const key = scopedThreadKey(scopeThreadRef(thread.environmentId, thread.id));
    const lastVisitedAt = resolveThreadLastVisitedAt(thread.lastVisitedAt, input.localVisits[key]);
    if (!hasUnseenRunFailure({ latestRun: thread.latestRun, lastVisitedAt })) continue;
    const failedAtMs = Date.parse(thread.latestRun?.completedAt ?? "");
    if (!Number.isFinite(failedAtMs)) continue;
    const isOpen = openKey !== null && key === openKey;
    if (
      !candidate ||
      (isOpen && !candidate.isOpen) ||
      (isOpen === candidate.isOpen && failedAtMs > candidate.failedAtMs)
    ) {
      candidate = { isOpen, failedAtMs };
    }
  }
  return candidate ? candidate.failedAtMs + WORK_PET_FAILED_MS : null;
}

export function createWorkPetReactionTracker(): WorkPetReactionTracker {
  return {
    initialized: false,
    previousUnseenCompletions: 0,
    seenFailureKeys: new Set(),
    consecutiveCompletions: 0,
  };
}

/**
 * Tracks session completion streaks across snapshots. The initial snapshot establishes a silent
 * baseline; afterwards, each rise in unseen completions emits `wave`, except every 3rd consecutive
 * completion without a failure emits `jump`. Any new failure resets the streak to 0.
 */
export function nextWorkPetReaction(
  previous: WorkPetReactionTracker,
  snapshot: Pick<WorkPetSignalSnapshot, "work" | "unseenCompletionCount" | "unseenFailureKeys">,
): WorkPetReactionStep {
  if (!previous.initialized) {
    return {
      tracker: {
        initialized: true,
        previousUnseenCompletions: snapshot.unseenCompletionCount,
        seenFailureKeys: new Set(snapshot.unseenFailureKeys),
        consecutiveCompletions: 0,
      },
      command: null,
    };
  }

  let hasNewFailure = snapshot.work === "failed";
  if (!hasNewFailure) {
    for (const key of snapshot.unseenFailureKeys) {
      if (!previous.seenFailureKeys.has(key)) {
        hasNewFailure = true;
        break;
      }
    }
  }

  const baseStreak = hasNewFailure ? 0 : previous.consecutiveCompletions;
  const delta = snapshot.unseenCompletionCount - previous.previousUnseenCompletions;

  if (delta > 0) {
    const nextStreak = baseStreak + delta;
    const hitTriple = Math.floor(nextStreak / 3) > Math.floor(baseStreak / 3);
    return {
      tracker: {
        initialized: true,
        previousUnseenCompletions: snapshot.unseenCompletionCount,
        seenFailureKeys: new Set(snapshot.unseenFailureKeys),
        consecutiveCompletions: nextStreak,
      },
      command: { action: hitTriple ? "jump" : "wave" },
    };
  }

  return {
    tracker: {
      initialized: true,
      previousUnseenCompletions: snapshot.unseenCompletionCount,
      seenFailureKeys: new Set(snapshot.unseenFailureKeys),
      consecutiveCompletions: baseStreak,
    },
    command: null,
  };
}

function extractSpriteInfo(raw: WorkPetHostState): PetInfo | null {
  if (raw.sprite && typeof raw.sprite === "object") {
    return { ...raw.sprite, enabled: raw.enabled };
  }
  if (typeof raw.spritesheetBase64 === "string" || typeof raw.slug === "string") {
    return {
      enabled: raw.enabled,
      ...(raw.held !== undefined ? { held: raw.held } : {}),
      ...(raw.slug !== undefined ? { slug: raw.slug } : {}),
      ...(raw.displayName !== undefined ? { displayName: raw.displayName } : {}),
      ...(raw.mime !== undefined ? { mime: raw.mime } : {}),
      ...(raw.spritesheetBase64 !== undefined ? { spritesheetBase64: raw.spritesheetBase64 } : {}),
      ...(raw.spritesheetRevision !== undefined
        ? { spritesheetRevision: raw.spritesheetRevision }
        : {}),
      ...(raw.frameW !== undefined ? { frameW: raw.frameW } : {}),
      ...(raw.frameH !== undefined ? { frameH: raw.frameH } : {}),
      ...(raw.framesPerState !== undefined ? { framesPerState: raw.framesPerState } : {}),
      ...(raw.framesByState !== undefined ? { framesByState: raw.framesByState } : {}),
      ...(raw.framesByRow !== undefined ? { framesByRow: raw.framesByRow } : {}),
      ...(raw.loopMs !== undefined ? { loopMs: raw.loopMs } : {}),
      ...(raw.scale !== undefined ? { scale: raw.scale } : {}),
      ...(raw.size !== undefined ? { size: raw.size } : {}),
      ...(raw.stateRows !== undefined ? { stateRows: raw.stateRows } : {}),
      ...(raw.sizeClass !== undefined ? { sizeClass: raw.sizeClass } : {}),
      ...(raw.anchor !== undefined ? { anchor: raw.anchor } : {}),
      ...(raw.bounds !== undefined ? { bounds: raw.bounds } : {}),
      ...(raw.locomotion !== undefined ? { locomotion: raw.locomotion } : {}),
    };
  }
  return null;
}

/**
 * Classifies host `getPet()` / `writePet()` responses without fabricating a fallback pet on error
 * or empty responses.
 */
export function normalizeWorkPetHostState(
  raw: WorkPetHostState | null | undefined,
): NormalizedWorkPetState {
  if (!raw || typeof raw !== "object") {
    return { kind: "none" };
  }
  if (raw.status === "unavailable" || raw.status === "error") {
    return { kind: "unavailable" };
  }
  if (raw.status === "none") {
    return { kind: "none" };
  }
  if (raw.enabled === false || raw.status === "hidden") {
    return {
      kind: "hidden",
      ...(typeof raw.revision === "number" ? { revision: raw.revision } : {}),
    };
  }
  if (raw.enabled !== true) {
    return { kind: "unavailable" };
  }

  const sprite = extractSpriteInfo(raw);
  if (!sprite || !hasValidPetPresentationMetadata(sprite)) {
    return { kind: "unavailable" };
  }

  return {
    kind: "ready",
    ...(typeof raw.revision === "number" ? { revision: raw.revision } : {}),
    roaming: raw.roaming ?? true,
    canEdit: raw.canEdit ?? true,
    sprite,
  };
}

/** Identifies revision conflicts (HTTP 409 / stale revision) returned or thrown by `writePet`. */
export function isWorkPetConflictError(error: unknown): boolean {
  if (!error) return false;
  if (typeof error === "object") {
    const candidate = error as {
      readonly status?: unknown;
      readonly code?: unknown;
      readonly conflict?: unknown;
      readonly message?: unknown;
    };
    if (candidate.status === 409 || candidate.code === 409 || candidate.conflict === true) {
      return true;
    }
    if (typeof candidate.code === "string" && /409|conflict|stale/iu.test(candidate.code)) {
      return true;
    }
    if (
      typeof candidate.message === "string" &&
      /\b409\b|conflict|stale/iu.test(candidate.message)
    ) {
      return true;
    }
  }
  return typeof error === "string" && /\b409\b|conflict|stale/iu.test(error);
}
