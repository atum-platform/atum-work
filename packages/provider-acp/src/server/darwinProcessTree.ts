// oxlint-disable effecttsgo/node-builtin-import -- spawns /bin/ps asynchronously to inspect macOS process trees without blocking the event loop
import * as NodeChildProcess from "node:child_process";

import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import type { AcpPosixProcessIdentity, AcpPosixProcessTreeController } from "./posixProcessTree.ts";

const DARWIN_PS_PATH = "/bin/ps";
const DARWIN_PS_FORMAT = "pid=,ppid=,pgid=,state=,lstart=,comm=";
const DARWIN_PS_OPTIONS = {
  encoding: "utf8",
  env: { LC_ALL: "C" },
  maxBuffer: 16 * 1024 * 1024,
  timeout: 2_000,
  killSignal: "SIGKILL",
} as const;
const DARWIN_PS_LINE_PATTERN =
  /^\s*(\d+)\s+(\d+)\s+(\d+)\s+(\S+)\s+([A-Z][a-z]{2}\s+[A-Z][a-z]{2}\s+\d{1,2}\s+\d{2}:\d{2}:\d{2}\s+\d{4})(?:\s+(.*))?$/;

export interface AcpProcessTreeIndex {
  readonly byPid: ReadonlyMap<number, AcpPosixProcessIdentity>;
  readonly childrenByPpid: ReadonlyMap<number, ReadonlyArray<AcpPosixProcessIdentity>>;
}

export interface AcpAsyncPosixProcessTreeController extends AcpPosixProcessTreeController {
  readonly snapshotAsync: () => Effect.Effect<
    Option.Option<ReadonlyArray<AcpPosixProcessIdentity>>
  >;
  readonly snapshotTableOnly: true;
}

export function isAsyncPosixProcessTreeController(
  controller: AcpPosixProcessTreeController,
): controller is AcpAsyncPosixProcessTreeController {
  return (
    "snapshotAsync" in controller &&
    typeof (controller as Partial<AcpAsyncPosixProcessTreeController>).snapshotAsync === "function"
  );
}

export function parseDarwinPsOutput(output: string): ReadonlyArray<AcpPosixProcessIdentity> {
  const entries: Array<AcpPosixProcessIdentity> = [];
  for (const line of output.split("\n")) {
    if (line.trim().length === 0) continue;
    const match = DARWIN_PS_LINE_PATTERN.exec(line);
    if (match === null) continue;
    const pid = Number(match[1]);
    const ppid = Number(match[2]);
    const pgid = Number(match[3]);
    const state = match[4];
    const startTime = match[5]?.replace(/\s+/g, " ");
    if (
      !Number.isSafeInteger(pid) ||
      !Number.isSafeInteger(ppid) ||
      !Number.isSafeInteger(pgid) ||
      state === undefined ||
      startTime === undefined
    ) {
      continue;
    }
    const executable = match[6]?.trim() || undefined;
    // macOS ps redacts session pointers to 0; pgid and pid+lstart remain authoritative.
    entries.push({ executable, pgid, pid, ppid, sid: 0, startTime, state });
  }
  return entries;
}

/** Builds O(N) `byPid` and `childrenByPpid` indices from a single process-table snapshot. */
export function buildProcessTreeIndex(
  table: ReadonlyArray<AcpPosixProcessIdentity>,
): AcpProcessTreeIndex {
  const byPid = new Map<number, AcpPosixProcessIdentity>();
  const childrenByPpid = new Map<number, Array<AcpPosixProcessIdentity>>();
  for (const entry of table) {
    byPid.set(entry.pid, entry);
    const siblings = childrenByPpid.get(entry.ppid);
    if (siblings === undefined) {
      childrenByPpid.set(entry.ppid, [entry]);
    } else {
      siblings.push(entry);
    }
  }
  return { byPid, childrenByPpid };
}

export function snapshotDarwinProcessTreeAsync(): Effect.Effect<
  Option.Option<ReadonlyArray<AcpPosixProcessIdentity>>
> {
  return Effect.callback<Option.Option<ReadonlyArray<AcpPosixProcessIdentity>>>((resume) => {
    const child = NodeChildProcess.execFile(
      DARWIN_PS_PATH,
      ["-axo", DARWIN_PS_FORMAT],
      DARWIN_PS_OPTIONS,
      (error, stdout) => {
        if (error !== null) {
          resume(Effect.succeedNone);
          return;
        }
        const table = parseDarwinPsOutput(stdout);
        // An incomplete snapshot cannot establish ownership or prove that children exited.
        resume(
          table.some((entry) => entry.pid === process.pid)
            ? Effect.succeedSome(table)
            : Effect.succeedNone,
        );
      },
    );
    return Effect.sync(() => {
      child.kill("SIGKILL");
    });
  });
}

function runDarwinPsSync(args: ReadonlyArray<string>): string {
  return NodeChildProcess.execFileSync(DARWIN_PS_PATH, args, DARWIN_PS_OPTIONS);
}

function readDarwinProcessIdentitySync(pid: number): AcpPosixProcessIdentity | undefined {
  if (!Number.isSafeInteger(pid) || pid <= 0) return undefined;
  try {
    const entries = parseDarwinPsOutput(
      runDarwinPsSync(["-o", DARWIN_PS_FORMAT, "-p", String(pid)]),
    );
    return entries.find((entry) => entry.pid === pid);
  } catch {
    return undefined;
  }
}

function snapshotDarwinProcessTreeSync(): ReadonlyArray<AcpPosixProcessIdentity> {
  return parseDarwinPsOutput(runDarwinPsSync(["-axo", DARWIN_PS_FORMAT]));
}

/**
 * Darwin process-tree controller whose termination and reaping passes execute a single
 * asynchronous `/bin/ps -axo` snapshot per phase via `snapshotAsync` + `buildProcessTreeIndex`
 * instead of spawning O(N) synchronous `execFileSync("/bin/ps")` subprocesses on the event loop.
 */
export function makeDarwinProcessTreeController(): AcpAsyncPosixProcessTreeController {
  const childrenOf = (pid: number) =>
    snapshotDarwinProcessTreeSync().filter((entry) => entry.ppid === pid);
  return {
    childPidsOf: (pid) => childrenOf(pid).map((entry) => entry.pid),
    childrenOf,
    identity: readDarwinProcessIdentitySync,
    snapshot: snapshotDarwinProcessTreeSync,
    snapshotAsync: snapshotDarwinProcessTreeAsync,
    snapshotTableOnly: true,
    signalProcess: (pid, signal) => process.kill(pid, signal),
  };
}
