import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  createWorkPetReactionTracker,
  isWorkPetConflictError,
  nextWorkPetFailureDeadline,
  nextWorkPetReaction,
  normalizeWorkPetHostState,
  WORK_PET_FAILED_MS,
  workPetSignals,
  type WorkPetHostState,
} from "./workPet.logic";

const ENV = EnvironmentId.make("env-1");
const ENV_2 = EnvironmentId.make("env-2");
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

  it("P1-1: advances failure deadline to a newer background failure once the open thread failure expires", () => {
    const openFailAt = NOW - 25_000; // expires at NOW + 5_000
    const bgFailAt = NOW - 5_000; // expires at NOW + 25_000
    const openFailed = thread("t-open-fail", {
      latestRun: {
        runId: RunId.make("r-open"),
        status: "failed",
        completedAt: new Date(openFailAt).toISOString(),
      },
    });
    const bgFailed = thread("t-bg-fail", {
      latestRun: {
        runId: RunId.make("r-bg"),
        status: "failed",
        completedAt: new Date(bgFailAt).toISOString(),
      },
    });
    const input = {
      threads: [bgFailed, openFailed],
      liveEnvironmentIds: LIVE,
      localVisits: {},
      openThreadRef: scopeThreadRef(ENV, ThreadId.make("t-open-fail")),
    };

    // At NOW: open thread wins, deadline is NOW + 5_000.
    expect(nextWorkPetFailureDeadline(input, NOW)).toBe(NOW + 5_000);

    // At NOW + 5_000: open thread expired, falls through to bgFailed whose deadline is NOW + 25_000.
    const afterOpenExpires = workPetSignals({ ...input, now: NOW + 5_000 });
    expect(afterOpenExpires.work).toBe("failed");
    expect(afterOpenExpires.targetThreadRef).toEqual(
      scopeThreadRef(ENV, ThreadId.make("t-bg-fail")),
    );
    expect(nextWorkPetFailureDeadline(input, NOW + 5_000)).toBe(NOW + 25_000);

    // At NOW + 25_000: both expired -> idle and null deadline.
    expect(nextWorkPetFailureDeadline(input, NOW + 25_000)).toBeNull();
    expect(workPetSignals({ ...input, now: NOW + 25_000 }).work).toBe("idle");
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

function snap(opts: {
  work?: "idle" | "working" | "waiting" | "failed";
  liveEnvs?: ReadonlyArray<string>;
  completions?: Record<string, ReadonlyArray<string>>;
  failures?: Record<string, ReadonlyArray<string>>;
}) {
  return {
    work: opts.work ?? "idle",
    liveEnvironmentIds: new Set(opts.liveEnvs ?? [ENV]),
    unseenCompletionKeysByEnv: new Map(
      Object.entries(opts.completions ?? {}).map(([env, keys]) => [env, new Set(keys)]),
    ),
    unseenFailureKeysByEnv: new Map(
      Object.entries(opts.failures ?? {}).map(([env, keys]) => [env, new Set(keys)]),
    ),
  };
}

describe("nextWorkPetReaction (P1-2 cold hydration, P1-3 busy queue, completion wave & 3-streak jump)", () => {
  it("P1-2: cold start with empty live environments does not emit a false wave when historical unread completions hydrate", () => {
    let tracker = createWorkPetReactionTracker();

    // Cold start before any environment is live.
    let step = nextWorkPetReaction(tracker, snap({ liveEnvs: [] }));
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // env-1 hydrates with two historical unread completions -> silent baseline, no wave.
    step = nextWorkPetReaction(
      tracker,
      snap({ liveEnvs: [ENV], completions: { [ENV]: ["t1:r1", "t2:r2"] } }),
    );
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // env-2 hydrates later with its own historical unread completion -> also silent baseline.
    step = nextWorkPetReaction(
      tracker,
      snap({
        liveEnvs: [ENV, ENV_2],
        completions: { [ENV]: ["t1:r1", "t2:r2"], [ENV_2]: ["t9:r9"] },
      }),
    );
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // A genuinely new completion after hydration waves.
    step = nextWorkPetReaction(
      tracker,
      snap({
        liveEnvs: [ENV, ENV_2],
        completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3"], [ENV_2]: ["t9:r9"] },
      }),
    );
    expect(step.command).toEqual({ action: "wave" });
  });

  it("waves on completions 1 & 2, jumps on the 3rd consecutive completion, and resets streak on failure", () => {
    let tracker = createWorkPetReactionTracker();
    tracker = nextWorkPetReaction(tracker, snap({ completions: { [ENV]: ["t0:r0"] } })).tracker;

    // 1st new completion -> wave
    let step = nextWorkPetReaction(tracker, snap({ completions: { [ENV]: ["t0:r0", "t1:r1"] } }));
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "wave" });

    // Reading threads clears unread list without resetting streak.
    step = nextWorkPetReaction(tracker, snap({ completions: {} }));
    tracker = step.tracker;
    expect(step.command).toBeNull();

    // 2nd consecutive completion -> wave
    step = nextWorkPetReaction(tracker, snap({ completions: { [ENV]: ["t2:r2"] } }));
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "wave" });

    // 3rd consecutive completion -> jump
    step = nextWorkPetReaction(tracker, snap({ completions: { [ENV]: ["t2:r2", "t3:r3"] } }));
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "jump" });

    // Failure resets streak so next completion is wave (not jump).
    step = nextWorkPetReaction(
      tracker,
      snap({
        work: "failed",
        completions: { [ENV]: ["t2:r2", "t3:r3"] },
        failures: { [ENV]: ["tf:rf"] },
      }),
    );
    tracker = step.tracker;
    expect(tracker.consecutiveCompletions).toBe(0);

    step = nextWorkPetReaction(
      tracker,
      snap({
        work: "idle",
        completions: { [ENV]: ["t2:r2", "t3:r3", "t4:r4"] },
        failures: { [ENV]: ["tf:rf"] },
      }),
    );
    expect(step.command).toEqual({ action: "wave" });
  });

  it("P1-3: queues completion celebrations while Work is busy, prioritizes jump over wave, clears on failure, and drains on idle", () => {
    let tracker = createWorkPetReactionTracker();
    tracker = nextWorkPetReaction(tracker, snap({})).tracker;

    // Completion #1 while another thread is working -> queued, not dropped.
    let step = nextWorkPetReaction(
      tracker,
      snap({ work: "working", completions: { [ENV]: ["t1:r1"] } }),
    );
    tracker = step.tracker;
    expect(step.command).toBeNull();
    expect(tracker.pendingCelebration).toBe("wave");

    // Completions #2 and #3 while still waiting -> upgrades queued celebration to jump.
    step = nextWorkPetReaction(
      tracker,
      snap({ work: "waiting", completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3"] } }),
    );
    tracker = step.tracker;
    expect(step.command).toBeNull();
    expect(tracker.pendingCelebration).toBe("jump");

    // Returning to idle drains the queued jump.
    step = nextWorkPetReaction(
      tracker,
      snap({ work: "idle", completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3"] } }),
    );
    tracker = step.tracker;
    expect(step.command).toEqual({ action: "jump" });
    expect(tracker.pendingCelebration).toBeNull();

    // A queued wave is cleared if a new failure arrives before idle.
    step = nextWorkPetReaction(
      tracker,
      snap({ work: "working", completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3", "t4:r4"] } }),
    );
    tracker = step.tracker;
    expect(tracker.pendingCelebration).toBe("wave");

    step = nextWorkPetReaction(
      tracker,
      snap({
        work: "failed",
        completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3", "t4:r4"] },
        failures: { [ENV]: ["tfail:rfail"] },
      }),
    );
    tracker = step.tracker;
    expect(tracker.pendingCelebration).toBeNull();
    expect(tracker.consecutiveCompletions).toBe(0);

    step = nextWorkPetReaction(
      tracker,
      snap({
        work: "idle",
        completions: { [ENV]: ["t1:r1", "t2:r2", "t3:r3", "t4:r4"] },
        failures: { [ENV]: ["tfail:rfail"] },
      }),
    );
    expect(step.command).toBeNull();
  });
});

describe("normalizeWorkPetHostState (P1-4 strict validation) & conflict detection", () => {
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

  it("P1-4: fails closed to unavailable on malformed host sprite payloads", () => {
    const validSprite = {
      enabled: true,
      slug: "gigi",
      spritesheetBase64: "AA==",
      frameW: 192,
      frameH: 208,
      framesPerState: 6,
      stateRows: ["idle", "waving"],
    };

    const malformedCases: ReadonlyArray<unknown> = [
      // Object-valued stateRows (crashes behaviour.ts stateRows.includes)
      { enabled: true, sprite: { ...validSprite, stateRows: { idle: 0 } } },
      // Empty or non-string stateRows
      { enabled: true, sprite: { ...validSprite, stateRows: [] } },
      { enabled: true, sprite: { ...validSprite, stateRows: ["idle", 42] } },
      // Invalid dimensions / NaN / zero / negative
      { enabled: true, sprite: { ...validSprite, frameW: Number.NaN } },
      { enabled: true, sprite: { ...validSprite, frameH: 0 } },
      { enabled: true, sprite: { ...validSprite, framesPerState: -1 } },
      { enabled: true, sprite: { ...validSprite, loopMs: 10 } },
      { enabled: true, sprite: { ...validSprite, scale: 0 } },
      { enabled: true, sprite: { ...validSprite, size: Number.POSITIVE_INFINITY } },
      // Unsafe MIME or invalid base64 or unknown unbundled slug without sheet
      { enabled: true, sprite: { ...validSprite, mime: "image/svg+xml" } },
      { enabled: true, sprite: { ...validSprite, spritesheetBase64: "javascript:alert(1)" } },
      { enabled: true, sprite: { ...validSprite, spritesheetBase64: "A===" } },
      { enabled: true, sprite: { ...validSprite, spritesheetBase64: "abc" } },
      { enabled: true, sprite: { enabled: true, slug: "unknown-custom-pet" } },
      // Malformed frame maps or non-object sprite / bad revision
      { enabled: true, sprite: { ...validSprite, framesByState: { idle: -3 } } },
      { enabled: true, sprite: [] },
      { enabled: true, revision: -1, sprite: validSprite },
      { enabled: true, roaming: "yes", sprite: validSprite },
      "not-an-object",
    ];

    for (const payload of malformedCases) {
      expect(normalizeWorkPetHostState(payload as WorkPetHostState)).toEqual({
        kind: "unavailable",
      });
    }

    // Large valid Base64 (below MAX_BASE64_LENGTH) must validate without V8 regex stack overflow.
    const largeSheet = `${"A".repeat(7_400_002)}==`;
    expect(
      normalizeWorkPetHostState({
        enabled: true,
        sprite: { ...validSprite, spritesheetBase64: largeSheet },
      }).kind,
    ).toBe("ready");
  });

  it("detects HTTP 409 and conflict errors", () => {
    expect(isWorkPetConflictError({ status: 409 })).toBe(true);
    expect(isWorkPetConflictError(new Error("HTTP 409 stale revision"))).toBe(true);
    expect(isWorkPetConflictError(new Error("matrix_agent_definition_conflict"))).toBe(true);
    expect(isWorkPetConflictError(new Error("network timeout"))).toBe(false);
  });
});
