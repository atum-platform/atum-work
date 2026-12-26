// oxlint-disable effecttsgo/node-builtin-import -- observes real process trees via child_process/fs/module
import * as NodeChildProcess from "node:child_process";
import type * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";

const identity = (
  pid: number,
  ppid: number,
  pgid: number,
  sid: number,
  startTime = String(pid),
  state = "S",
): AcpSessionRuntime.AcpPosixProcessIdentity => ({
  executable: `/proc/${pid}/exe`,
  pgid,
  pid,
  ppid,
  sid,
  startTime,
  state,
});

function makeController(input: {
  readonly processes: ReadonlyArray<AcpSessionRuntime.AcpPosixProcessIdentity>;
  readonly onProcess?: (
    processes: Map<number, AcpSessionRuntime.AcpPosixProcessIdentity>,
    pid: number,
    signal: NodeJS.Signals,
  ) => void;
}) {
  const processes = new Map(input.processes.map((process) => [process.pid, process]));
  const signals: Array<string> = [];
  const controller: AcpSessionRuntime.AcpPosixProcessTreeController = {
    childPidsOf: (pid) =>
      [...processes.values()]
        .filter((process) => process.ppid === pid)
        .map((process) => process.pid),
    childrenOf: (pid) => [...processes.values()].filter((process) => process.ppid === pid),
    identity: (pid) => processes.get(pid),
    snapshot: () => [...processes.values()],
    signalProcess: (pid, signal) => {
      signals.push(`process:${pid}:${signal}`);
      if (input.onProcess) return input.onProcess(processes, pid, signal);
      processes.delete(pid);
    },
  };
  return { controller, processes, signals };
}

const server = () => identity(process.pid, 1, process.pid, process.pid, "server");

describe("terminatePosixOwnedProcessTree (Atum)", () => {
  it("admits a live child after a free PID was previously reserved by a dead entry", () => {
    const staleChild: AcpSessionRuntime.AcpOwnedPosixProcess = {
      ...identity(200, 100, 200, 200, "stale-child"),
      parentExecutable: `/proc/100/exe`,
      parentStartTime: "100",
    };
    const liveChild = identity(200, 100, 200, 200, "live-child");
    const root = identity(100, process.pid, 100, 100);
    const ownedRoot: AcpSessionRuntime.AcpOwnedPosixProcess = {
      ...root,
      parentExecutable: `/proc/${process.pid}/exe`,
      parentStartTime: "server",
    };
    const ledger = new Map<string, AcpSessionRuntime.AcpOwnedPosixProcess>([
      [`100:${root.startTime}`, ownedRoot],
      [`200:${staleChild.startTime}`, staleChild],
    ]);
    const controller = makeController({
      processes: [server(), root],
    }).controller;

    AcpSessionRuntime.capturePosixOwnershipLedger({
      controller,
      ledger,
      rootPid: 100,
      table: [root],
    });
    expect([...ledger.values()].some((entry) => entry.pid === 200)).toBe(false);

    AcpSessionRuntime.capturePosixOwnershipLedger({
      controller: makeController({ processes: [server(), root, liveChild] }).controller,
      ledger,
      rootPid: 100,
      table: [root, liveChild],
    });

    const admitted = [...ledger.values()].find((entry) => entry.pid === 200);
    expect(admitted?.startTime).toBe("live-child");
  });

  it.live("signals children forked under a still-live parent during the same pass", () =>
    Effect.gen(function* () {
      let forked = false;
      const fixture = makeController({
        processes: [
          server(),
          identity(100, process.pid, 100, 100),
          identity(110, 100, 110, 110),
          identity(111, 110, 111, 111),
        ],
        onProcess: (processes, pid) => {
          if (pid === 111 && !forked) {
            forked = true;
            processes.set(112, identity(112, 110, 112, 112));
          }
          processes.delete(pid);
        },
      });

      yield* AcpSessionRuntime.terminatePosixOwnedProcessTree({
        controller: fixture.controller,
        grace: 0,
        rootPid: 100,
      });

      expect(forked).toBe(true);
      expect(fixture.processes.has(112)).toBe(false);
      expect(fixture.signals.some((entry) => entry.startsWith("process:112:"))).toBe(true);
    }),
  );

  it.live("detects an owned child first observed in the final survivor snapshot", () =>
    Effect.gen(function* () {
      const lateChild = identity(111, 110, 111, 111);
      const fixture = makeController({
        processes: [server(), identity(100, process.pid, 100, 100), identity(110, 100, 110, 110)],
        onProcess: (processes, pid) => {
          if (pid !== 110) processes.delete(pid);
        },
      });
      let snapshotCalls = 0;
      const controller: AcpSessionRuntime.AcpPosixProcessTreeController = {
        ...fixture.controller,
        snapshot: () => {
          snapshotCalls += 1;
          if (snapshotCalls === 6) fixture.processes.set(lateChild.pid, lateChild);
          return fixture.controller.snapshot();
        },
      };

      const error = yield* Effect.flip(
        AcpSessionRuntime.terminatePosixOwnedProcessTree({
          controller,
          discoveryPasses: 2,
          grace: 0,
          rootPid: 100,
        }),
      );

      expect(snapshotCalls).toBe(6);
      expect(error.detail).toContain("110, 111");
    }),
  );

  it.live("retains the ledger across root exit and an explicit failure for finalizer retry", () =>
    Effect.gen(function* () {
      let ignoreSignals = true;
      const ledger = new Map<string, AcpSessionRuntime.AcpOwnedPosixProcess>();
      const frontier = new Map<number, AcpSessionRuntime.AcpOwnedPosixProcess>();
      const childQueues = new Map<number, Array<number>>();
      const root: AcpSessionRuntime.AcpPosixOwnershipRoot = { value: undefined };
      const fixture = makeController({
        processes: [
          server(),
          identity(100, process.pid, 100, 100),
          identity(110, 100, 110, 110),
          identity(111, 110, 110, 110),
        ],
        onProcess: (processes, pid) => {
          if (ignoreSignals && pid === 100) processes.delete(100);
          if (!ignoreSignals) processes.delete(pid);
        },
      });
      AcpSessionRuntime.observePosixOwnershipLedger({
        childQueues,
        controller: fixture.controller,
        frontier,
        ledger,
        root,
        rootPid: 100,
      });

      const explicit = yield* Effect.exit(
        AcpSessionRuntime.terminatePosixOwnedProcessTree({
          controller: fixture.controller,
          grace: 0,
          ledger,
          rootPid: 100,
        }),
      );
      expect(Exit.isFailure(explicit)).toBe(true);
      expect(fixture.processes.has(100)).toBe(false);
      expect(fixture.processes.has(111)).toBe(true);

      fixture.processes.set(112, identity(112, 110, 112, 112));
      AcpSessionRuntime.observePosixOwnershipLedger({
        childQueues,
        controller: fixture.controller,
        frontier,
        ledger,
        root,
        rootPid: 100,
      });
      ignoreSignals = false;
      yield* AcpSessionRuntime.terminatePosixOwnedProcessTree({
        controller: fixture.controller,
        grace: 0,
        ledger,
        rootPid: 100,
      });
      expect(fixture.processes.has(110)).toBe(false);
      expect(fixture.processes.has(111)).toBe(false);
      expect(fixture.processes.has(112)).toBe(false);
    }),
  );

  it.skipIf(HostProcess.Platform.defaultValue() !== "linux")(
    "snapshots /proc when a process exits while its entry is being typed",
    () => {
      const fs = NodeModule.createRequire(import.meta.url)("node:fs") as typeof NodeFS;
      const realReaddirSync = fs.readdirSync;
      fs.readdirSync = ((path: NodeFS.PathLike, options?: unknown) => {
        if (path === "/proc" && typeof options === "object" && options !== null) {
          throw Object.assign(new Error("ENOENT: no such file or directory, lstat '/proc/4563'"), {
            code: "ENOENT",
            syscall: "lstat",
            path: "/proc/4563",
          });
        }
        return Reflect.apply(realReaddirSync, fs, [path, options]);
      }) as typeof NodeFS.readdirSync;
      NodeModule.syncBuiltinESMExports();
      try {
        const snapshot = AcpSessionRuntime.makePosixProcessTreeController("linux").snapshot();
        expect(snapshot.some((entry) => entry.pid === process.pid)).toBe(true);
      } finally {
        fs.readdirSync = realReaddirSync;
        NodeModule.syncBuiltinESMExports();
      }
    },
  );

  it("parses darwin ps output including spaces in comm and zombie states", () => {
    const parsed = AcpSessionRuntime.parseDarwinPsOutput(
      [
        "  52096     1 52096 Ss   Thu Dec  3 15:08:25 2026     /Applications/Atum Work.app/Contents/MacOS/agy",
        "  52354 52096 52354 S+   Sun Dec  6 00:11:02 2026     /usr/bin/find",
        "  52355 52096 52355 ZN   Sun Dec  6 00:11:03 2026     (find)",
        "  not-a-valid-line",
        "",
      ].join("\n"),
    );
    expect(parsed).toEqual([
      {
        pid: 52096,
        ppid: 1,
        pgid: 52096,
        sid: 0,
        state: "Ss",
        startTime: "Thu Dec 3 15:08:25 2026",
        executable: "/Applications/Atum Work.app/Contents/MacOS/agy",
      },
      {
        pid: 52354,
        ppid: 52096,
        pgid: 52354,
        sid: 0,
        state: "S+",
        startTime: "Sun Dec 6 00:11:02 2026",
        executable: "/usr/bin/find",
      },
      {
        pid: 52355,
        ppid: 52096,
        pgid: 52355,
        sid: 0,
        state: "ZN",
        startTime: "Sun Dec 6 00:11:03 2026",
        executable: "(find)",
      },
    ]);
    expect(AcpSessionRuntime.posixProcessIsZombie(parsed[0]!)).toBe(false);
    expect(AcpSessionRuntime.posixProcessIsZombie(parsed[2]!)).toBe(true);
  });

  it.live("reaps only strict descendants and escalates TERM to KILL without signaling root", () =>
    Effect.gen(function* () {
      const root = identity(100, process.pid, 100, 0, "Sun Dec 6 00:00:00 2026", "Ss");
      const obedientChild = identity(110, 100, 110, 0, "Sun Dec 6 00:00:01 2026", "S");
      const stubbornGrandchild = identity(111, 110, 111, 0, "Sun Dec 6 00:00:02 2026", "S");
      const zombieChild = identity(112, 100, 112, 0, "Sun Dec 6 00:00:03 2026", "Z+");
      const unrelated = identity(999, 1, 999, 0, "Sun Dec 6 00:00:04 2026", "S");
      const darwinServer = identity(process.pid, 1, process.pid, 0, "server", "Ss");
      const fixture = makeController({
        processes: [darwinServer, root, obedientChild, stubbornGrandchild, zombieChild, unrelated],
        onProcess: (processes, pid, signal) => {
          if (pid === stubbornGrandchild.pid && signal === "SIGTERM") {
            return;
          }
          processes.delete(pid);
        },
      });

      const result = yield* AcpSessionRuntime.reapPosixDescendantProcesses({
        controller: fixture.controller,
        grace: "20 millis",
        rootPid: root.pid,
      });

      expect(new Set(result.reapedPids)).toEqual(
        new Set([obedientChild.pid, stubbornGrandchild.pid]),
      );
      expect(fixture.signals).toContain(`process:${obedientChild.pid}:SIGTERM`);
      expect(fixture.signals).toContain(`process:${stubbornGrandchild.pid}:SIGTERM`);
      expect(fixture.signals).toContain(`process:${stubbornGrandchild.pid}:SIGKILL`);
      expect(fixture.signals.some((entry) => entry.startsWith(`process:${root.pid}:`))).toBe(false);
      expect(fixture.signals.some((entry) => entry.startsWith(`process:${zombieChild.pid}:`))).toBe(
        false,
      );
      expect(fixture.signals.some((entry) => entry.startsWith(`process:${unrelated.pid}:`))).toBe(
        false,
      );
      expect(fixture.processes.has(root.pid)).toBe(true);
      expect(fixture.processes.has(obedientChild.pid)).toBe(false);
      expect(fixture.processes.has(stubbornGrandchild.pid)).toBe(false);
      expect(fixture.processes.has(unrelated.pid)).toBe(true);
    }),
  );

  it.live("returns empty reapedPids when a root has no live strict descendants", () =>
    Effect.gen(function* () {
      const root = identity(100, process.pid, 100, 100);
      const fixture = makeController({ processes: [server(), root] });
      const result = yield* AcpSessionRuntime.reapPosixDescendantProcesses({
        controller: fixture.controller,
        grace: "5 seconds",
        rootPid: root.pid,
      });
      expect(result).toEqual({ reapedPids: [] });
      expect(fixture.signals).toEqual([]);
      expect(fixture.processes.has(root.pid)).toBe(true);
    }),
  );

  it.live(
    "reaps a live macOS detached descendant with TERM->KILL while preserving the root process",
    () =>
      Effect.gen(function* () {
        if ((yield* HostProcess.Platform) !== "darwin") return;
        const controller = AcpSessionRuntime.makePosixProcessTreeController("darwin");
        expect(controller.identity(process.pid)?.pid).toBe(process.pid);

        const grandchildPidDeferred = yield* Deferred.make<number>();
        const root = yield* Effect.acquireRelease(
          Effect.sync(() => {
            const child = NodeChildProcess.spawn(
              process.execPath,
              [
                "-e",
                [
                  'const cp = require("node:child_process");',
                  'const g = cp.spawn(process.execPath, ["-e", "process.on(\'SIGTERM\', () => {}); setInterval(() => {}, 60000);"], { detached: true, stdio: "ignore" });',
                  "process.send(g.pid);",
                  "setInterval(() => {}, 60000);",
                ].join(" "),
              ],
              { detached: true, stdio: ["ignore", "ignore", "ignore", "ipc"] },
            );
            child.once("message", (pid) => {
              if (typeof pid === "number") {
                Deferred.doneUnsafe(grandchildPidDeferred, Effect.succeed(pid));
              }
            });
            child.once("error", (error) => {
              Deferred.doneUnsafe(grandchildPidDeferred, Effect.die(error));
            });
            return child;
          }),
          (child) =>
            Effect.sync(() => {
              if (child.pid !== undefined) {
                try {
                  process.kill(-child.pid, "SIGKILL");
                } catch {}
              }
            }),
        );
        const rootPid = root.pid!;
        const grandchildPid = yield* Deferred.await(grandchildPidDeferred);
        const ledger = new Map<string, AcpSessionRuntime.AcpOwnedPosixProcess>();
        const rootRef: AcpSessionRuntime.AcpPosixOwnershipRoot = { value: undefined };
        AcpSessionRuntime.capturePosixOwnershipLedger({
          controller,
          ledger,
          root: rootRef,
          rootPid,
        });
        expect([...ledger.values()].some((entry) => entry.pid === grandchildPid)).toBe(true);

        const reaped = yield* AcpSessionRuntime.reapPosixDescendantProcesses({
          controller,
          grace: "100 millis",
          ledger,
          root: rootRef,
          rootPid,
        });
        expect(reaped.reapedPids).toContain(grandchildPid);
        expect(reaped.reapedPids).not.toContain(rootPid);
        expect(controller.identity(rootPid)).toBeDefined();
        const grandchildAfterReap = controller.identity(grandchildPid);
        expect(
          grandchildAfterReap === undefined ||
            AcpSessionRuntime.posixProcessIsZombie(grandchildAfterReap),
        ).toBe(true);

        yield* AcpSessionRuntime.terminatePosixOwnedProcessTree({
          controller,
          grace: "100 millis",
          ledger,
          root: rootRef,
          rootPid,
        });
        const rootAfterTerminate = controller.identity(rootPid);
        expect(
          rootAfterTerminate === undefined ||
            AcpSessionRuntime.posixProcessIsZombie(rootAfterTerminate),
        ).toBe(true);
      }).pipe(Effect.scoped),
  );

  it.effect(
    "escalates cancel timeout in retireRuntime to terminateProcessGroup when owning a detached group",
    () =>
      Effect.gen(function* () {
        const mockAgentPath = NodePath.resolve(
          import.meta.dirname,
          "../../../scripts/acp-mock-agent.ts",
        );
        const signalled: Array<{ readonly pid: number; readonly signal: NodeJS.Signals }> = [];
        const livePids = new Set<number>([process.pid]);
        let capturedRootPid: number | undefined;
        const syntheticChildPid = 900_001;
        const fakeController: AcpSessionRuntime.AcpPosixProcessTreeController = {
          childPidsOf: (pid) =>
            pid === capturedRootPid && livePids.has(syntheticChildPid) ? [syntheticChildPid] : [],
          childrenOf: (pid) =>
            pid === capturedRootPid && livePids.has(syntheticChildPid)
              ? [identity(syntheticChildPid, pid, syntheticChildPid, syntheticChildPid, "child-1")]
              : [],
          identity: (pid) => {
            if (pid === process.pid) return server();
            if (pid === syntheticChildPid && livePids.has(syntheticChildPid)) {
              return identity(
                syntheticChildPid,
                capturedRootPid ?? 1,
                syntheticChildPid,
                syntheticChildPid,
                "child-1",
              );
            }
            if (capturedRootPid === undefined && pid > 1) {
              capturedRootPid = pid;
              livePids.add(pid);
              livePids.add(syntheticChildPid);
            }
            if (pid === capturedRootPid && livePids.has(pid)) {
              return identity(pid, process.pid, pid, pid, `root-${pid}`);
            }
            return undefined;
          },
          snapshot: () => {
            const entries: Array<AcpSessionRuntime.AcpPosixProcessIdentity> = [server()];
            if (capturedRootPid !== undefined && livePids.has(capturedRootPid)) {
              entries.push(
                identity(
                  capturedRootPid,
                  process.pid,
                  capturedRootPid,
                  capturedRootPid,
                  `root-${capturedRootPid}`,
                ),
              );
            }
            if (capturedRootPid !== undefined && livePids.has(syntheticChildPid)) {
              entries.push(
                identity(
                  syntheticChildPid,
                  capturedRootPid,
                  syntheticChildPid,
                  syntheticChildPid,
                  "child-1",
                ),
              );
            }
            return entries;
          },
          signalProcess: (pid, signal) => {
            signalled.push({ pid, signal });
            livePids.delete(pid);
            if (pid === capturedRootPid) {
              try {
                process.kill(pid, signal);
              } catch {}
            }
          },
        };

        const runtime = yield* AcpSessionRuntime.make({
          spawn: {
            command: process.execPath,
            args: [mockAgentPath],
            cwd: process.cwd(),
            env: { T3_ACP_HANG_PROMPT_FOREVER: "1" },
          },
          cwd: process.cwd(),
          clientInfo: { name: "test", version: "0.0.0" },
          cancelBehavior: "wait-for-prompt",
          cancelTimeout: "50 millis",
          ownDetachedProcessGroup: true,
          ownDescendantProcessGroups: true,
          processGroupPlatform: "darwin",
          processGroupTerminationGrace: 0,
          posixProcessTreeController: fakeController,
          linuxCgroupController: null,
        });
        yield* runtime.start();
        const dispatched = yield* Deferred.make<void>();
        yield* runtime
          .prompt({ prompt: [{ type: "text", text: "hang" }] }, { dispatched })
          .pipe(Effect.forkChild);
        yield* Deferred.await(dispatched);

        const cancelFiber = yield* runtime.cancel.pipe(
          Effect.forkChild({ startImmediately: true }),
        );
        yield* TestClock.adjust("50 millis");
        const cancelExit = yield* Fiber.await(cancelFiber);

        expect(Exit.isFailure(cancelExit)).toBe(true);
        expect(signalled.some((entry) => entry.pid === syntheticChildPid)).toBe(true);
        expect(signalled.some((entry) => entry.pid === capturedRootPid)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
  );

  it("fails closed where a stable POSIX identity provider is unavailable", () => {
    try {
      AcpSessionRuntime.makePosixProcessTreeController("freebsd");
      throw new Error("Expected FreeBSD process ownership to fail closed");
    } catch (error) {
      expect(error).toMatchObject({
        detail: "Detached ACP descendant ownership is unsupported on freebsd",
      });
    }
  });
});
