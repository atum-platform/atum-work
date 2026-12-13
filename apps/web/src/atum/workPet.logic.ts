import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  threadRuntimeIsActive,
  type EnvironmentThreadShell,
} from "@t3tools/client-runtime/state/models";
import { hasUnseenRunFailure } from "@t3tools/client-runtime/state/thread-settled";
import { hasUnseenCompletion } from "@t3tools/client-runtime/state/thread-status";
import { isListedThreadLineage, type ScopedThreadRef } from "@t3tools/contracts";

import {
  hasValidPetPresentationMetadata,
  type PetCommand,
  type PetInfo,
  type PetSignals,
} from "#atum-pet-kit";
import { resolveBackgroundThreadRequest } from "../components/backgroundThreadAnnouncement";
import { resolveThreadLastVisitedAt } from "../components/Sidebar.logic";

/** Matches Desktop `PET_FAILED_MS`: a failed run shows on the companion for 30 s when unseen. */
export const WORK_PET_FAILED_MS = 30_000;

const SAFE_IMAGE_MIME = /^image\/(?:webp|png|jpeg|gif)$/iu;
const SAFE_BASE64 = /^[A-Za-z0-9+/]+={0,2}$/u;
const MAX_BASE64_LENGTH = 10_000_000;
const BUNDLED_SLUGS = new Set(["bailey", "cookie", "gigi", "mochi"]);

function isValidBase64(value: string): boolean {
  const compact = value.replace(/[\r\n]/gu, "");
  return compact.length > 0 && compact.length % 4 === 0 && SAFE_BASE64.test(compact);
}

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
  readonly liveEnvironmentIds: ReadonlySet<string>;
  readonly unseenCompletionCount: number;
  readonly unseenCompletionKeysByEnv: ReadonlyMap<string, ReadonlySet<string>>;
  readonly unseenFailureKeysByEnv: ReadonlyMap<string, ReadonlySet<string>>;
}

export interface WorkPetReactionTracker {
  readonly baselinedEnvironmentIds: ReadonlySet<string>;
  readonly seenCompletionKeys: ReadonlySet<string>;
  readonly seenFailureKeys: ReadonlySet<string>;
  readonly consecutiveCompletions: number;
  readonly pendingCelebration: "wave" | "jump" | null;
}

export interface WorkPetReactionStep {
  readonly tracker: WorkPetReactionTracker;
  readonly command: PetCommand | null;
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function isFinitePositive(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isFinite(value) && value > 0 && value <= max;
}

function isPositiveInt(value: unknown, max: number): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= max;
}

function validateFrameCountMap(value: unknown): Record<string, number> | null {
  if (!isPlainRecord(value)) return null;
  const entries = Object.entries(value);
  if (entries.length > 64) return null;
  const out: Record<string, number> = {};
  for (const [key, count] of entries) {
    if (
      key.length === 0 ||
      key.length > 64 ||
      typeof count !== "number" ||
      !Number.isSafeInteger(count) ||
      count < 0 ||
      count > 256
    ) {
      return null;
    }
    out[key] = count;
  }
  return out;
}

function threadTimestampMs(timestamp: string | null | undefined): number {
  if (!timestamp) return 0;
  const parsed = Date.parse(timestamp);
  return Number.isFinite(parsed) ? parsed : 0;
}

function runIdentity(threadKey: string, thread: EnvironmentThreadShell): string {
  const run = thread.latestRun;
  return `${threadKey}:${run?.runId ?? ""}:${run?.completedAt ?? run?.startedAt ?? ""}`;
}

function addEnvKey(map: Map<string, Set<string>>, envId: string, key: string): void {
  let set = map.get(envId);
  if (!set) {
    set = new Set();
    map.set(envId, set);
  }
  set.add(key);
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
  const unseenCompletionKeysByEnv = new Map<string, Set<string>>();
  const unseenFailureKeysByEnv = new Map<string, Set<string>>();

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
      addEnvKey(unseenFailureKeysByEnv, thread.environmentId, runIdentity(key, thread));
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
      addEnvKey(unseenCompletionKeysByEnv, thread.environmentId, runIdentity(key, thread));
    }
  }

  if (waitingCandidate) {
    return {
      work: "waiting",
      bubble: "yourTurn",
      targetThreadRef: waitingCandidate.ref,
      waitingThreadRef: waitingCandidate.ref,
      nextChangeAt: null,
      liveEnvironmentIds,
      unseenCompletionCount,
      unseenCompletionKeysByEnv,
      unseenFailureKeysByEnv,
    };
  }

  if (workingCandidate) {
    return {
      work: "working",
      bubble: null,
      targetThreadRef: workingCandidate.ref,
      waitingThreadRef: null,
      nextChangeAt: null,
      liveEnvironmentIds,
      unseenCompletionCount,
      unseenCompletionKeysByEnv,
      unseenFailureKeysByEnv,
    };
  }

  if (failedCandidate) {
    return {
      work: "failed",
      bubble: null,
      targetThreadRef: failedCandidate.ref,
      waitingThreadRef: null,
      nextChangeAt: failedCandidate.expiresAt,
      liveEnvironmentIds,
      unseenCompletionCount,
      unseenCompletionKeysByEnv,
      unseenFailureKeysByEnv,
    };
  }

  return {
    work: "idle",
    bubble: null,
    targetThreadRef: null,
    waitingThreadRef: null,
    nextChangeAt: null,
    liveEnvironmentIds,
    unseenCompletionCount,
    unseenCompletionKeysByEnv,
    unseenFailureKeysByEnv,
  };
}

/**
 * Returns the expiry timestamp (`> nowMs`) of the currently winning unexpired failed thread so
 * subsequent failures schedule their own 30 s cutoff once an earlier open-thread failure expires.
 */
export function nextWorkPetFailureDeadline(
  input: Omit<WorkPetSignalsInput, "now">,
  nowMs: number,
): number | null {
  return workPetSignals({ ...input, now: nowMs }).nextChangeAt;
}

export function createWorkPetReactionTracker(): WorkPetReactionTracker {
  return {
    baselinedEnvironmentIds: new Set(),
    seenCompletionKeys: new Set(),
    seenFailureKeys: new Set(),
    consecutiveCompletions: 0,
    pendingCelebration: null,
  };
}

function mergeCelebration(
  existing: "wave" | "jump" | null,
  incoming: "wave" | "jump" | null,
): "wave" | "jump" | null {
  if (existing === "jump" || incoming === "jump") return "jump";
  return incoming ?? existing;
}

/**
 * Tracks per-environment hydration baselines, session completion streaks, and deferred celebrations.
 * Unhydrated environments baseline silently on first live snapshot; completions during busy states
 * queue (`jump` > `wave`) and fire once `work === "idle"`; any new failure clears streak & queue.
 */
export function nextWorkPetReaction(
  previous: WorkPetReactionTracker,
  snapshot: Pick<
    WorkPetSignalSnapshot,
    "work" | "liveEnvironmentIds" | "unseenCompletionKeysByEnv" | "unseenFailureKeysByEnv"
  >,
  canPlay: boolean = snapshot.work === "idle",
): WorkPetReactionStep {
  const baselinedEnvironmentIds = new Set<string>();
  const seenCompletionKeys = new Set(previous.seenCompletionKeys);
  const seenFailureKeys = new Set(previous.seenFailureKeys);

  let newFailures = 0;
  let newCompletions = 0;

  for (const envId of snapshot.liveEnvironmentIds) {
    const alreadyBaselined = previous.baselinedEnvironmentIds.has(envId);
    baselinedEnvironmentIds.add(envId);

    const envFailures = snapshot.unseenFailureKeysByEnv.get(envId);
    if (envFailures) {
      for (const key of envFailures) {
        if (!seenFailureKeys.has(key)) {
          seenFailureKeys.add(key);
          if (alreadyBaselined) newFailures += 1;
        }
      }
    }

    const envCompletions = snapshot.unseenCompletionKeysByEnv.get(envId);
    if (envCompletions) {
      for (const key of envCompletions) {
        if (!seenCompletionKeys.has(key)) {
          seenCompletionKeys.add(key);
          if (alreadyBaselined) newCompletions += 1;
        }
      }
    }
  }

  const hasNewFailure = newFailures > 0;
  const baseStreak = hasNewFailure ? 0 : previous.consecutiveCompletions;
  let pendingCelebration = hasNewFailure ? null : previous.pendingCelebration;
  let consecutiveCompletions = baseStreak;

  if (newCompletions > 0) {
    consecutiveCompletions = baseStreak + newCompletions;
    const hitTriple = Math.floor(consecutiveCompletions / 3) > Math.floor(baseStreak / 3);
    pendingCelebration = mergeCelebration(pendingCelebration, hitTriple ? "jump" : "wave");
  }

  // Only drain a celebration once Work is idle and the stage can play it; Kit's decide.ts drops commands while busy.
  if (canPlay && snapshot.work === "idle" && pendingCelebration !== null) {
    return {
      tracker: {
        baselinedEnvironmentIds,
        seenCompletionKeys,
        seenFailureKeys,
        consecutiveCompletions,
        pendingCelebration: null,
      },
      command: { action: pendingCelebration },
    };
  }

  return {
    tracker: {
      baselinedEnvironmentIds,
      seenCompletionKeys,
      seenFailureKeys,
      consecutiveCompletions,
      pendingCelebration,
    },
    command: null,
  };
}

function validateAndBuildSprite(raw: Record<string, unknown>, enabled: boolean): PetInfo | null {
  let slug: string | undefined;
  if (raw.slug !== undefined) {
    if (typeof raw.slug !== "string" || raw.slug.trim().length === 0 || raw.slug.length > 128) {
      return null;
    }
    slug = raw.slug;
  }

  let displayName: string | undefined;
  if (raw.displayName !== undefined) {
    if (typeof raw.displayName !== "string" || raw.displayName.length > 200) return null;
    displayName = raw.displayName;
  }

  let mime: string | undefined;
  if (raw.mime !== undefined) {
    if (typeof raw.mime !== "string" || !SAFE_IMAGE_MIME.test(raw.mime)) return null;
    mime = raw.mime;
  }

  let spritesheetBase64: string | undefined;
  if (raw.spritesheetBase64 !== undefined) {
    if (
      typeof raw.spritesheetBase64 !== "string" ||
      raw.spritesheetBase64.length === 0 ||
      raw.spritesheetBase64.length > MAX_BASE64_LENGTH ||
      !isValidBase64(raw.spritesheetBase64)
    ) {
      return null;
    }
    spritesheetBase64 = raw.spritesheetBase64;
  }

  if (!spritesheetBase64 && (!slug || !BUNDLED_SLUGS.has(slug))) {
    return null;
  }

  let spritesheetRevision: string | undefined;
  if (raw.spritesheetRevision !== undefined) {
    if (typeof raw.spritesheetRevision !== "string" || raw.spritesheetRevision.length > 256) {
      return null;
    }
    spritesheetRevision = raw.spritesheetRevision;
  }

  let frameW: number | undefined;
  if (raw.frameW !== undefined) {
    if (!isFinitePositive(raw.frameW, 4096)) return null;
    frameW = raw.frameW;
  }

  let frameH: number | undefined;
  if (raw.frameH !== undefined) {
    if (!isFinitePositive(raw.frameH, 4096)) return null;
    frameH = raw.frameH;
  }

  let framesPerState: number | undefined;
  if (raw.framesPerState !== undefined) {
    if (!isPositiveInt(raw.framesPerState, 256)) return null;
    framesPerState = raw.framesPerState;
  }

  let framesByState: Record<string, number> | undefined;
  if (raw.framesByState !== undefined) {
    const validated = validateFrameCountMap(raw.framesByState);
    if (!validated) return null;
    framesByState = validated;
  }

  let framesByRow: Record<string, number> | undefined;
  if (raw.framesByRow !== undefined) {
    const validated = validateFrameCountMap(raw.framesByRow);
    if (!validated) return null;
    framesByRow = validated;
  }

  let loopMs: number | undefined;
  if (raw.loopMs !== undefined) {
    if (
      typeof raw.loopMs !== "number" ||
      !Number.isFinite(raw.loopMs) ||
      raw.loopMs < 100 ||
      raw.loopMs > 60_000
    ) {
      return null;
    }
    loopMs = raw.loopMs;
  }

  let scale: number | undefined;
  if (raw.scale !== undefined) {
    if (!isFinitePositive(raw.scale, 10)) return null;
    scale = raw.scale;
  }

  let size: number | undefined;
  if (raw.size !== undefined) {
    if (!isFinitePositive(raw.size, 10)) return null;
    size = raw.size;
  }

  let stateRows: string[] | undefined;
  if (raw.stateRows !== undefined) {
    if (!Array.isArray(raw.stateRows) || raw.stateRows.length === 0 || raw.stateRows.length > 64) {
      return null;
    }
    const rows: string[] = [];
    for (const row of raw.stateRows) {
      if (typeof row !== "string" || row.trim().length === 0 || row.length > 64) {
        return null;
      }
      rows.push(row);
    }
    stateRows = rows;
  }

  let held: PetInfo["held"];
  if (raw.held !== undefined) {
    if (raw.held === null) {
      held = null;
    } else if (
      isPlainRecord(raw.held) &&
      typeof raw.held.slug === "string" &&
      raw.held.slug.length > 0 &&
      typeof raw.held.reason === "string" &&
      (raw.held.displayName === undefined || typeof raw.held.displayName === "string")
    ) {
      held = {
        slug: raw.held.slug,
        reason: raw.held.reason,
        ...(raw.held.displayName !== undefined ? { displayName: raw.held.displayName } : {}),
      };
    } else {
      return null;
    }
  }

  const sprite: PetInfo = {
    enabled,
    ...(held !== undefined ? { held } : {}),
    ...(slug !== undefined ? { slug } : {}),
    ...(displayName !== undefined ? { displayName } : {}),
    ...(mime !== undefined ? { mime } : {}),
    ...(spritesheetBase64 !== undefined ? { spritesheetBase64 } : {}),
    ...(spritesheetRevision !== undefined ? { spritesheetRevision } : {}),
    ...(frameW !== undefined ? { frameW } : {}),
    ...(frameH !== undefined ? { frameH } : {}),
    ...(framesPerState !== undefined ? { framesPerState } : {}),
    ...(framesByState !== undefined ? { framesByState } : {}),
    ...(framesByRow !== undefined ? { framesByRow } : {}),
    ...(loopMs !== undefined ? { loopMs } : {}),
    ...(scale !== undefined ? { scale } : {}),
    ...(size !== undefined ? { size } : {}),
    ...(stateRows !== undefined ? { stateRows } : {}),
    ...(raw.sizeClass !== undefined
      ? { sizeClass: raw.sizeClass as NonNullable<PetInfo["sizeClass"]> }
      : {}),
    ...(raw.anchor !== undefined ? { anchor: raw.anchor as NonNullable<PetInfo["anchor"]> } : {}),
    ...(raw.bounds !== undefined ? { bounds: raw.bounds as NonNullable<PetInfo["bounds"]> } : {}),
    ...(raw.locomotion !== undefined
      ? { locomotion: raw.locomotion as NonNullable<PetInfo["locomotion"]> }
      : {}),
  };

  return hasValidPetPresentationMetadata(sprite) ? sprite : null;
}

/**
 * Strictly validates host `getPet()` / `writePet()` responses without fabricating a fallback pet
 * on error, malformed payloads, or empty responses.
 */
export function normalizeWorkPetHostState(
  raw: WorkPetHostState | null | undefined,
): NormalizedWorkPetState {
  if (raw === null || raw === undefined) {
    return { kind: "none" };
  }
  if (!isPlainRecord(raw)) {
    return { kind: "unavailable" };
  }
  if (raw.status === "unavailable" || raw.status === "error") {
    return { kind: "unavailable" };
  }
  if (raw.status === "none") {
    return { kind: "none" };
  }

  let revision: number | undefined;
  if (raw.revision !== undefined) {
    if (
      typeof raw.revision !== "number" ||
      !Number.isSafeInteger(raw.revision) ||
      raw.revision < 0
    ) {
      return { kind: "unavailable" };
    }
    revision = raw.revision;
  }

  if (raw.enabled === false || raw.status === "hidden") {
    return {
      kind: "hidden",
      ...(revision !== undefined ? { revision } : {}),
    };
  }
  if (raw.enabled !== true) {
    return { kind: "unavailable" };
  }
  if (raw.roaming !== undefined && typeof raw.roaming !== "boolean") {
    return { kind: "unavailable" };
  }
  if (raw.canEdit !== undefined && typeof raw.canEdit !== "boolean") {
    return { kind: "unavailable" };
  }

  let spriteSource: Record<string, unknown> | null = null;
  if (raw.sprite !== undefined) {
    if (!isPlainRecord(raw.sprite)) return { kind: "unavailable" };
    spriteSource = raw.sprite;
  } else if (raw.spritesheetBase64 !== undefined || raw.slug !== undefined) {
    spriteSource = raw;
  }

  if (!spriteSource) {
    return { kind: "unavailable" };
  }

  const sprite = validateAndBuildSprite(spriteSource, true);
  if (!sprite) {
    return { kind: "unavailable" };
  }

  return {
    kind: "ready",
    ...(revision !== undefined ? { revision } : {}),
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
