import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import {
  reapPosixDescendantProcesses,
  terminatePosixOwnedProcessTree,
} from "./atumSessionRuntime.ts";
import {
  buildProcessTreeIndex,
  parseDarwinPsOutput,
  type AcpAsyncPosixProcessTreeController,
} from "./darwinProcessTree.ts";
import type { AcpPosixProcessIdentity } from "./posixProcessTree.ts";

const makeProc = (
  pid: number,
  ppid: number,
  pgid: number,
  startTime = `Mon Jan 1 00:00:0${pid % 10} 2026`,
  state = "S",
): AcpPosixProcessIdentity => ({
  executable: `/usr/bin/proc-${pid}`,
  pgid,
  pid,
  ppid,
  sid: 0,
  startTime,
  state,
});

function makeAsyncMockController(initial: ReadonlyArray<AcpPosixProcessIdentity>) {
  const live = new Map(initial.map((entry) => [entry.pid, entry]));
  const signals: Array<{ readonly pid: number; readonly signal: NodeJS.Signals }> = [];
  let asyncSnapshots = 0;

  const failSync = (method: string): never => {
    throw new Error(`Unexpected synchronous ${method}() call on async Darwin controller`);
  };

  const controller: AcpAsyncPosixProcessTreeController = {
    childPidsOf: () => failSync("childPidsOf"),
    childrenOf: () => failSync("childrenOf"),
    identity: () => failSync("identity"),
    snapshot: () => failSync("snapshot"),
    snapshotTableOnly: true,
    snapshotAsync: () =>
      Effect.sync(() => {
        asyncSnapshots += 1;
        return Option.some([...live.values()]);
      }),
    signalProcess: (pid, signal) => {
      signals.push({ pid, signal });
      if (!live.has(pid)) {
        const error = new Error("No such process") as NodeJS.ErrnoException;
        error.code = "ESRCH";
        throw error;
      }
      live.delete(pid);
    },
  };

  return {
    controller,
    live,
    signals,
    getAsyncSnapshots: () => asyncSnapshots,
  };
}

describe("darwinProcessTree (Wave 5 P1 async /bin/ps tree reaper)", () => {
  it("parses macOS ps output and builds O(N) pid/ppid indices", () => {
    const output = [
      "  100   1 100 Ss   Mon Jan  1 12:00:00 2026 /Applications/Atum Work/bin/agy",
      "  101 100 100 S    Mon Jan  1 12:00:01 2026 /bin/sh",
      "  102 101 100 S    Mon Jan  1 12:00:02 2026 /usr/bin/python3",
      "malformed line that should be skipped",
      "",
    ].join("\n");

    expect(parseDarwinPsOutput("")).toEqual([]);
    const parsed = parseDarwinPsOutput(output);
    expect(parsed).toHaveLength(3);
    const index = buildProcessTreeIndex(parsed);
    expect(index.byPid.get(100)?.executable).toBe("/Applications/Atum Work/bin/agy");
    expect(index.childrenByPpid.get(100)?.map((entry) => entry.pid)).toEqual([101]);
    expect(index.childrenByPpid.get(101)?.map((entry) => entry.pid)).toEqual([102]);
  });

  it.effect(
    "terminatePosixOwnedProcessTree terminates deep trees bottom-up using only async snapshots (zero sync ps calls)",
    () =>
      Effect.gen(function* () {
        const selfProc = makeProc(process.pid, 1, process.pid, "Mon Jan 1 00:00:00 2026");
        const root = makeProc(500, process.pid, 500);
        const child = makeProc(501, 500, 500);
        const grandchild = makeProc(502, 501, 500);
        const zombie = makeProc(503, 500, 500, "old", "Z+");
        const unrelated = makeProc(504, 1, 500);
        const mock = makeAsyncMockController([
          selfProc,
          root,
          child,
          grandchild,
          zombie,
          unrelated,
        ]);

        yield* terminatePosixOwnedProcessTree({
          controller: mock.controller,
          rootPid: 500,
          discoveryPasses: 2,
          grace: 0,
        });

        expect(mock.getAsyncSnapshots()).toBeGreaterThan(0);
        // Descendants signalled deepest-first before root.
        const termOrder = mock.signals
          .filter((entry) => entry.signal === "SIGTERM")
          .map((entry) => entry.pid);
        expect(termOrder).toEqual([502, 501, 500]);
        expect(mock.live.has(503)).toBe(true);
        expect(mock.live.has(504)).toBe(true);
        expect(mock.live.has(500)).toBe(false);
        expect(mock.live.has(501)).toBe(false);
        expect(mock.live.has(502)).toBe(false);
        expect(mock.live.has(process.pid)).toBe(true);
      }),
  );

  it.effect(
    "reapPosixDescendantProcesses ignores ESRCH races and leaves the root alive with zero sync ps calls",
    () =>
      Effect.gen(function* () {
        const selfProc = makeProc(process.pid, 1, process.pid, "Mon Jan 1 00:00:00 2026");
        const root = makeProc(600, process.pid, 600);
        const child = makeProc(601, 600, 600);
        const exitedBeforeSignal = makeProc(602, 600, 600);
        const mock = makeAsyncMockController([selfProc, root, child, exitedBeforeSignal]);
        const originalSignal = mock.controller.signalProcess;
        const racingController: AcpAsyncPosixProcessTreeController = {
          ...mock.controller,
          signalProcess: (pid, signal) => {
            if (pid === 602) {
              mock.live.delete(602);
              const err = new Error("No such process") as NodeJS.ErrnoException;
              err.code = "ESRCH";
              throw err;
            }
            originalSignal(pid, signal);
          },
        };

        const result = yield* reapPosixDescendantProcesses({
          controller: racingController,
          rootPid: 600,
          discoveryPasses: 2,
          grace: 0,
        });

        expect(result.reapedPids).toEqual([601]);
        expect(mock.live.has(600)).toBe(true);
        expect(mock.live.has(601)).toBe(false);
        expect(mock.live.has(602)).toBe(false);
      }),
  );
});
