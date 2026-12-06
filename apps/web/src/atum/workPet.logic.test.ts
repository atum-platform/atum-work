import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createWorkPetReactionTracker,
  isWorkPetConflictError,
  nextWorkPetReaction,
  normalizeWorkPetHostState,
  WORK_PET_FAILED_MS,
  workPetSignals,
} from "./workPet.logic";

const ENV = EnvironmentId.make("env-1");
const LIVE = new Set<string>([ENV]);
const NOW = Date.parse("2026-12-06T12:00:00.000Z");

function thread(id: string, overrides: Record<string, unknown> = {}): EnvironmentThreadShell {
  return {
    environmentId: ENV,
    id: ThreadId.make(id),
    archivedAt: null,
    deletedAt: null,
    lineage: { kind: "root" },
    settledOverride: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    source: { pendingRuntimeRequest: null },
    runtime: { status: "idle", activeRunId: null },
    lastVisitedAt: "2026-12-06T11:00:00.000Z",
    updatedAt: "2026-12-06T11:50:00.000Z",
    latestRun: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

describe("workPetSignals (§2.2 signal table)", () => {
  it("returns waiting + yourTurn bubble + target ref when a listed live thread asks for the person", () => {
    const waitingThread = thread("t-ask", { hasPendingApprovals: true });
    const workingThread = thread("t-work", {
      runtime: { status: "running", activeRunId: RunId.make("r-1") },
    });

    const signal = workPetSignals({
      threads: [workingThread, waitingThread],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: scopeThreadRef(ENV, ThreadId.make("t-work")),
      now: NOW,
    });

    expect(signal.work).toBe("waiting");
    expect(signal.bubble).toBe("yourTurn");
    expect(signal.targetThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-ask")));
    expect(signal.waitingThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-ask")));
    expect(signal.nextChangeAt).toBeNull();
  });

  it("also enters waiting for user-input and subagent requests", () => {
    const subagentInput = thread("t-sub", { pendingSubagentRequest: "user_input" });

    const signal = workPetSignals({
      threads: [subagentInput],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: NOW,
    });

    expect(signal.work).toBe("waiting");
    expect(signal.bubble).toBe("yourTurn");
    expect(signal.waitingThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-sub")));
  });

  it("returns working when no thread is waiting and any thread runtime is active", () => {
    const working = thread("t-run", {
      runtime: { status: "running", activeRunId: RunId.make("r-run") },
    });
    const failed = thread("t-fail", {
      latestRun: {
        runId: RunId.make("r-fail"),
        status: "failed",
        completedAt: new Date(NOW - 5_000).toISOString(),
      },
    });

    const signal = workPetSignals({
      threads: [failed, working],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: NOW,
    });

    expect(signal.work).toBe("working");
    expect(signal.bubble).toBeNull();
    expect(signal.targetThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-run")));
    expect(signal.waitingThreadRef).toBeNull();
  });

  it("returns failed for an unseen failed run within 30 s and returns idle once 30 s pass", () => {
    const failedAt = NOW - 10_000;
    const failed = thread("t-fail", {
      latestRun: {
        runId: RunId.make("r-fail"),
        status: "failed",
        completedAt: new Date(failedAt).toISOString(),
      },
    });

    const duringWindow = workPetSignals({
      threads: [failed],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: NOW,
    });
    expect(duringWindow.work).toBe("failed");
    expect(duringWindow.bubble).toBeNull();
    expect(duringWindow.targetThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-fail")));
    expect(duringWindow.nextChangeAt).toBe(failedAt + WORK_PET_FAILED_MS);

    const atBoundary = workPetSignals({
      threads: [failed],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: failedAt + WORK_PET_FAILED_MS,
    });
    expect(atBoundary.work).toBe("idle");
    expect(atBoundary.nextChangeAt).toBeNull();
  });

  it("does not return failed when the failure has already been seen or has no completion time", () => {
    const seenFailure = thread("t-seen", {
      lastVisitedAt: new Date(NOW - 1_000).toISOString(),
      latestRun: {
        runId: RunId.make("r-seen"),
        status: "failed",
        completedAt: new Date(NOW - 5_000).toISOString(),
      },
    });
    const undatedFailure = thread("t-undated", {
      latestRun: {
        runId: RunId.make("r-undated"),
        status: "failed",
        completedAt: null,
      },
    });

    const signal = workPetSignals({
      threads: [seenFailure, undatedFailure],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: NOW,
    });

    expect(signal.work).toBe("idle");
  });

  it("lets the open thread win ties within waiting, working, and failed tiers", () => {
    const otherWaiting = thread("t-other-wait", {
      hasPendingApprovals: true,
      updatedAt: "2026-12-06T11:59:00.000Z",
    });
    const openWaiting = thread("t-open-wait", {
      hasPendingApprovals: true,
      updatedAt: "2026-12-06T11:55:00.000Z",
    });
    const waitSignal = workPetSignals({
      threads: [otherWaiting, openWaiting],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: scopeThreadRef(ENV, ThreadId.make("t-open-wait")),
      now: NOW,
    });
    expect(waitSignal.waitingThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-open-wait")));

    const otherWorking = thread("t-other-work", {
      runtime: { status: "running", activeRunId: RunId.make("r-1") },
      updatedAt: "2026-12-06T11:59:00.000Z",
    });
    const openWorking = thread("t-open-work", {
      runtime: { status: "running", activeRunId: RunId.make("r-2") },
      updatedAt: "2026-12-06T11:55:00.000Z",
    });
    const workSignal = workPetSignals({
      threads: [otherWorking, openWorking],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: scopeThreadRef(ENV, ThreadId.make("t-open-work")),
      now: NOW,
    });
    expect(workSignal.targetThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-open-work")));

    const otherFailAt = NOW - 2_000;
    const openFailAt = NOW - 15_000;
    const otherFailed = thread("t-other-fail", {
      latestRun: {
        runId: RunId.make("r-of"),
        status: "failed",
        completedAt: new Date(otherFailAt).toISOString(),
      },
    });
    const openFailed = thread("t-open-fail", {
      latestRun: {
        runId: RunId.make("r-opf"),
        status: "failed",
        completedAt: new Date(openFailAt).toISOString(),
      },
    });
    const failSignal = workPetSignals({
      threads: [otherFailed, openFailed],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: scopeThreadRef(ENV, ThreadId.make("t-open-fail")),
      now: NOW,
    });
    expect(failSignal.targetThreadRef).toEqual(scopeThreadRef(ENV, ThreadId.make("t-open-fail")));
    expect(failSignal.nextChangeAt).toBe(openFailAt + WORK_PET_FAILED_MS);
  });

  it("ignores archived, unlisted, and offline threads", () => {
    const archived = thread("t-arch", {
      archivedAt: "2026-12-06T11:50:00.000Z",
      hasPendingApprovals: true,
    });
    const subagent = thread("t-child", {
      lineage: { relationshipToParent: "subagent" },
      hasPendingApprovals: true,
    });
    const offline = thread("t-off", {
      environmentId: EnvironmentId.make("env-offline"),
      hasPendingApprovals: true,
    });

    const signal = workPetSignals({
      threads: [archived, subagent, offline],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: null,
      now: NOW,
    });

    expect(signal.work).toBe("idle");
    expect(signal.unseenCompletionCount).toBe(0);
  });
});

describe("nextWorkPetReaction (completion wave & 3-streak jump)", () => {
  it("establishes a silent baseline, waves on completions 1 & 2, and jumps on the 3rd consecutive completion", () => {
    let tracker = createWorkPetReactionTracker();

    // Baseline with 1 pre-existing completion emits nothing.
    let step = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 1,
      unseenFailureKeys: new Set(),
    });
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // 1st new completion -> wave
    step = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 2,
      unseenFailureKeys: new Set(),
    });
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "wave" });

    // Reading threads lowers unseen count without resetting the completion streak.
    step = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 0,
      unseenFailureKeys: new Set(),
    });
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // 2nd consecutive completion -> wave
    step = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 1,
      unseenFailureKeys: new Set(),
    });
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "wave" });

    // 3rd consecutive completion without failure -> jump
    step = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 2,
      unseenFailureKeys: new Set(),
    });
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "jump" });
  });

  it("resets the consecutive completion streak after a failure", () => {
    let tracker = createWorkPetReactionTracker();
    tracker = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 0,
      unseenFailureKeys: new Set(),
    }).tracker;

    tracker = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 1,
      unseenFailureKeys: new Set(),
    }).tracker;
    tracker = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 2,
      unseenFailureKeys: new Set(),
    }).tracker;

    // A failure breaks the 2-completion streak.
    tracker = nextWorkPetReaction(tracker, {
      work: "failed",
      unseenCompletionCount: 2,
      unseenFailureKeys: new Set(["env-1:t-fail:r-1"]),
    }).tracker;
    expect(tracker.consecutiveCompletions).toBe(0);

    // Next completion is back to #1 -> wave, not jump.
    const afterFailure = nextWorkPetReaction(tracker, {
      work: "idle",
      unseenCompletionCount: 3,
      unseenFailureKeys: new Set(["env-1:t-fail:r-1"]),
    });
    expect(afterFailure.command).toEqual({ action: "wave" });
  });
});

describe("normalizeWorkPetHostState & conflict detection", () => {
  it("keeps none, hidden, unavailable, and ready states distinct without fabricating a pet", () => {
    expect(normalizeWorkPetHostState(null)).toEqual({ kind: "none" });
    expect(normalizeWorkPetHostState({ enabled: false, revision: 4 })).toEqual({
      kind: "hidden",
      revision: 4,
    });
    expect(normalizeWorkPetHostState({ enabled: true, status: "unavailable" })).toEqual({
      kind: "unavailable",
    });
    expect(normalizeWorkPetHostState({ enabled: true, sprite: null })).toEqual({
      kind: "unavailable",
    });

    const ready = normalizeWorkPetHostState({
      enabled: true,
      revision: 7,
      roaming: true,
      sprite: { enabled: true, slug: "gigi", displayName: "Gigi", spritesheetBase64: "AA==" },
    });
    expect(ready).toEqual({
      kind: "ready",
      revision: 7,
      roaming: true,
      canEdit: true,
      sprite: { enabled: true, slug: "gigi", displayName: "Gigi", spritesheetBase64: "AA==" },
    });
  });

  it("detects HTTP 409 and conflict errors", () => {
    expect(isWorkPetConflictError({ status: 409 })).toBe(true);
    expect(isWorkPetConflictError(new Error("HTTP 409 stale revision"))).toBe(true);
    expect(isWorkPetConflictError(new Error("matrix_agent_definition_conflict"))).toBe(true);
    expect(isWorkPetConflictError(new Error("network timeout"))).toBe(false);
  });
});
