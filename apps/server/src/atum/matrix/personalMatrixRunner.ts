// oxlint-disable effecttsgo/node-builtin-import -- Atomic mode-0600 state persistence.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
// oxlint-enable effecttsgo/node-builtin-import
import type * as C from "@t3tools/contracts";
import { CommandId, MessageId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type { ThreadLaunchService } from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadMgmt from "../../orchestration-v2/ThreadManagementService.ts";
import type { PersonalMatrixAgentConfig } from "./personalMatrixConfig.ts";

export const PERSONAL_MATRIX_THREADS_FILENAME = "personal-matrix-threads.json";
export type MatrixEventRef = string | { eventId: string; requestId?: string };
type Progress = {
  eventId: string;
  requestId: string;
  phase: "working" | "done" | "stopped" | "failed";
  kind: "todo" | "status" | "notice";
  summary: string;
  revision?: number;
  redact?: boolean;
};
type WatchH = { onInvocation: (i: MatrixEventRef) => unknown; onStop?: (id: string) => unknown };
type Rec = {
  outcome: string;
  requestId?: string;
  audienceRevision?: string | number;
  body?: string | Uint8Array;
  unseal?: (id?: string) => unknown;
};
type ScanRes =
  | readonly MatrixEventRef[]
  | { events?: readonly MatrixEventRef[]; nextToken?: string };
export interface MatrixBridgePort {
  watch?: (h: WatchH, signal?: AbortSignal) => unknown;
  scan: (since?: string) => Promise<ScanRes>;
  receive: (ev: string) => Promise<Rec>;
  unseal?: (req: string) => unknown;
  pending: () => Promise<readonly MatrixEventRef[]>;
  typing?: (on: boolean) => Promise<void>;
  seen?: (ev: string) => Promise<void>;
  progress?: (p: Progress) => Promise<void>;
  commitReply: (ev: string, req: string, text: string) => Promise<unknown>;
  deliver: (ev: string) => Promise<unknown>;
  ready: () => unknown;
  stop: () => unknown;
}
type MgmtKeys =
  | "sendToThread"
  | "interruptThread"
  | "getThreadProjection"
  | "getThreadEventSequence"
  | "streamStoredEventsFrom"
  | "waitForThread";
export class PersonalMatrixBridgeError extends Schema.TaggedError<PersonalMatrixBridgeError>()(
  "PersonalMatrixBridgeError",
  { cause: Schema.Unknown },
) {}
export type PersonalMatrixRuntimePort = Pick<ThreadMgmt.ThreadManagementServiceShape, MgmtKeys> & {
  getProviders: Effect.Effect<readonly C.ServerProvider[]>;
  resolveProjectId: (dir: string) => Effect.Effect<C.ProjectId, PersonalMatrixBridgeError>;
  launch: ThreadLaunchService["Service"]["launch"];
};
type Turn = {
  requestId: string;
  status: "admitted" | "running" | "completed" | "stopped" | "failed";
  stopped: boolean;
  threadId?: C.ThreadId | undefined;
  runId?: C.RunId | undefined;
  delivered?: boolean | undefined;
};
type State = { threads: Record<string, C.ThreadId>; turns: Record<string, Turn>; since?: string };
export type PersonalMatrixRunner = Effect.Success<ReturnType<typeof makePersonalMatrixRunner>>;

export function checkProviderReadiness(ps: readonly C.ServerProvider[], id: C.ProviderInstanceId) {
  const p = ps.find((c) => c.instanceId === id);
  const no = (code: string) => ({ ok: false as const, code });
  if (!p) return no("provider_not_found");
  if (!p.enabled) return no("provider_disabled");
  if (!p.installed) return no("provider_not_installed");
  if (p.auth.status === "unauthenticated") return no("provider_signed_out");
  if (p.status === "ready") return { ok: true as const };
  if (p.status === "warning" && p.auth.status === "authenticated" && p.modelsRetained)
    return { ok: true as const };
  // Antigravity carrySavedAntigravityAccount: cold warning + unknown auth is not signed in.
  const cold = p.driver === "antigravity" && p.status === "warning" && p.auth.status === "unknown";
  return no(cold ? "provider_signed_out" : "provider_unavailable");
}

const isTerm = ThreadMgmt.isTerminalRunStatus;
const refId = (r: MatrixEventRef) => (typeof r === "string" ? r : r.eventId);
const THREAD_GONE = new Set([
  "ThreadManagementThreadArchivedError",
  "ThreadManagementThreadNotFoundError",
]);
const RUN_GONE = new Set([
  "ThreadManagementRunNotFoundError",
  "ThreadManagementThreadNotFoundError",
]);
const safe = <A>(p: PromiseLike<A> | undefined) => Promise.resolve(p).catch(() => undefined);
const textOf = (v: unknown): string => {
  if (typeof v === "string") return v;
  if (v instanceof Uint8Array) return new TextDecoder().decode(v);
  return textOf((v as { body?: unknown })?.body ?? "");
};
const stepOf = (e: C.OrchestrationV2StoredEvent["event"], rid: C.RunId) => {
  if (e.type === "turn-item.updated" && e.payload.runId === rid)
    return e.payload.title?.trim() || "Working...";
  if (e.type === "message.updated" && e.payload.runId === rid && e.payload.role === "assistant")
    return "Drafting reply...";
  return null;
};

const readState = (statePath: string): State => {
  const raw = NodeFS.existsSync(statePath) ? NodeFS.readFileSync(statePath, "utf8") : "";
  return { threads: {}, turns: {}, ...(raw ? JSON.parse(raw) : {}) };
};

export const makePersonalMatrixRunner = Effect.fn("PersonalMatrixRunner.make")(function* (input: {
  stateDir: string;
  workspaceDir: string;
  agent: PersonalMatrixAgentConfig;
  bridge: MatrixBridgePort;
  runtime: PersonalMatrixRuntimePort;
}) {
  const { workspaceDir: dir, agent, bridge, runtime: rt } = input;
  const { agentId, roomId, ownerUserId, agentUserId, modelSelection: ms } = agent;
  const run = Effect.runPromiseWith(yield* Effect.context<never>());
  const statePath = NodePath.join(input.stateDir, PERSONAL_MATRIX_THREADS_FILENAME);
  NodeFS.mkdirSync(input.stateDir, { recursive: true, mode: 0o700 });
  const state = readState(statePath);
  const inflight = new Set<string>();
  const sigs = new Map<string, Deferred.Deferred<void>>();
  let admission: Promise<unknown> = Promise.resolve();
  let flushing: Promise<number> | undefined;
  let pidCache: C.ProjectId | undefined;
  let ready = false;
  let lastError: string | undefined;

  const save = (ev?: string, p?: Partial<Turn>) => {
    if (ev) {
      const c = state.turns[ev];
      const requestId = p?.requestId ?? c?.requestId ?? ev;
      const turn: Turn = { requestId, status: "admitted", stopped: false, ...c, ...p };
      // A Stop can land during any await below; no later write may lift it.
      state.turns[ev] = c?.stopped ? { ...turn, status: "stopped", stopped: true } : turn;
    }
    const tmp = `${statePath}.${process.pid}.tmp`;
    NodeFS.writeFileSync(tmp, `${JSON.stringify(state)}\n`, { mode: 0o600 });
    NodeFS.renameSync(tmp, statePath);
  };
  const note = (ev: string, req: string, p: Omit<Progress, "eventId" | "requestId">) =>
    safe(bridge.progress?.({ eventId: ev, requestId: req, ...p }));
  const fenced = (ev: string, req?: string) =>
    !!state.turns[ev]?.stopped || (!!req && !!state.turns[req]?.stopped);
  const deliver = async (ev: string) => (await safe(bridge.deliver(ev).then(() => true))) ?? false;
  const fail = async (ev: string, req: string, errorCode: string, threadId?: C.ThreadId) => {
    save(ev, { requestId: req, threadId, status: "failed" });
    await note(ev, req, { phase: "failed", kind: "notice", summary: errorCode });
    return { outcome: "failed" as const, threadId, errorCode };
  };

  const projectId = async () => (pidCache ??= await safe(run(rt.resolveProjectId(dir))));
  const interrupt = async (ev: string) => {
    const t = state.turns[ev];
    const pid = t?.runId ? await projectId() : undefined;
    if (!t?.threadId || !t.runId || !pid) return;
    const cmd = {
      projectId: pid,
      commandId: CommandId.make(`matrix-stop:${ev}`),
      threadId: t.threadId,
      runId: t.runId,
      followRestart: true,
      reason: "Stopped from Matrix",
    };
    await safe(run(rt.interruptThread(cmd)));
  };

  /** Follows restart continuations and steering, so a run cut by a restart is not its outcome. */
  const settledRun = Effect.fnUntraced(function* (threadId: C.ThreadId, runId: C.RunId) {
    for (let misses = 0; misses < 30;) {
      const pid = yield* Effect.promise(projectId);
      const res = pid
        ? yield* Effect.result(
            rt.waitForThread({ projectId: pid, threadId, runId, timeoutMs: 3_600_000 }),
          )
        : undefined;
      if (res && Result.isSuccess(res)) {
        misses = 0;
        if (res.success.run && !res.success.timedOut) return res.success.run;
      } else {
        if (res && RUN_GONE.has(res.failure._tag)) return undefined;
        misses += 1;
      }
      yield* Effect.sleep("1 second");
    }
    return undefined;
  });

  async function awaitReply(ev: string, seq: number, abort?: AbortSignal) {
    const { requestId: req, threadId: tid, runId: rid } = state.turns[ev]!;
    const stopped = { outcome: "stopped" as const, threadId: tid, runId: rid };
    const sig = await run(Deferred.make<void>());
    const wake = () => void safe(run(Deferred.succeed(sig, undefined)));
    abort?.addEventListener("abort", wake, { once: true });
    sigs.set(ev, sig);
    if (abort?.aborted || fenced(ev, req)) wake();
    try {
      let rev = 1;
      let lastAt = await run(Clock.currentTimeMillis);
      const onEv = ({ event: e }: C.OrchestrationV2StoredEvent) => {
        const summary = rev < 48 ? stepOf(e, rid!) : null;
        if (!summary) return Effect.void;
        return Effect.flatMap(Clock.currentTimeMillis, (now) => {
          if (now - lastAt < 1_500) return Effect.void;
          lastAt = now;
          const p = {
            phase: "working" as const,
            kind: "status" as const,
            summary,
            revision: ++rev,
          };
          return Effect.promise(() => note(ev, req, p));
        });
      };
      const runSt = (await safe(run(rt.getThreadProjection(tid!))))?.runs.find((x) => x.id === rid);
      if (!(runSt && isTerm(runSt.status))) {
        const progress = rt.streamStoredEventsFrom({ threadId: tid!, afterSequence: seq }).pipe(
          Stream.takeUntil(
            ({ event: e }) =>
              e.type === "run.updated" && e.payload.id === rid && isTerm(e.payload.status),
          ),
          Stream.interruptWhen(Deferred.await(sig)),
        );
        await safe(run(Stream.runForEach(progress, onEv)));
      }
      const last = await run(
        Effect.raceFirst(settledRun(tid!, rid!), Effect.as(Deferred.await(sig), undefined)),
      );
      // Shutdown leaves the turn running in the ledger for the next start to resume.
      if (abort?.aborted && !fenced(ev, req)) return stopped;
      if (fenced(ev, req) || last?.status === "interrupted" || last?.status === "cancelled") {
        save(ev, { status: "stopped", stopped: true });
        await note(ev, req, { phase: "stopped", kind: "notice", summary: "Stopped", redact: true });
        return stopped;
      }
      if (last?.status !== "completed") return await fail(ev, req, "run_failed", tid);
      const proj = await run(rt.getThreadProjection(tid!));
      const reply = proj.messages
        .findLast((m) => m.role === "assistant" && m.runId === last.id && m.text.trim())
        ?.text.trim();
      if (!reply) return await fail(ev, req, "empty_reply", tid);
      if (abort?.aborted || fenced(ev, req)) return stopped;
      await bridge.commitReply(ev, req, reply);
      if (fenced(ev, req)) return stopped;
      save(ev, { status: "completed" });
      await note(ev, req, { phase: "done", kind: "notice", summary: "Done", redact: true });
      if (fenced(ev, req)) return stopped;
      if (await deliver(ev)) save(ev, { delivered: true });
      return { outcome: "completed" as const, threadId: tid, runId: rid };
    } finally {
      abort?.removeEventListener("abort", wake);
      sigs.delete(ev);
    }
  }

  /** Starts the turn's run, or returns the error code that stopped it from starting. */
  async function startRun(ev: string, text: string, scope: string) {
    const pid = await projectId();
    if (!pid) return "workspace_unavailable";
    const opts = ms.effort ? { options: [{ id: "effort", value: ms.effort }] } : {};
    const modelSelection = {
      instanceId: ms.instanceId,
      model: ms.model,
      ...opts,
    } as C.ModelSelection;
    const messageId = MessageId.make(`matrix:${ev}`);
    const base = {
      commandId: CommandId.make(`matrix:${ev}`),
      projectId: pid,
      modelSelection,
      createdBy: "user" as const,
      creationSource: "server" as const,
    };
    const existing = state.threads[scope];
    if (existing) {
      const seq = (await safe(run(rt.getThreadEventSequence(existing)))) ?? 0;
      const sendCmd = {
        ...base,
        threadId: existing,
        messageId,
        text,
        attachments: [],
        // Each request gets its own run: a steer would answer two requests with one reply.
        mode: "queue" as const,
      };
      const sent = await run(Effect.result(rt.sendToThread(sendCmd)));
      if (Result.isSuccess(sent)) return { threadId: existing, runId: sent.success.run.id, seq };
      // The user can archive or delete the thread in T3; the chat then continues in a new one.
      if (!THREAD_GONE.has(sent.failure._tag)) return "send_failed";
    }
    const launchCmd = {
      ...base,
      title: text.slice(0, 80) || agentId,
      runtimeMode: "full-access" as const,
      interactionMode: "default" as const,
      workspaceStrategy: { type: "root" as const },
      initialMessage: { messageId, text, attachments: [] },
    };
    const res = await safe(run(rt.launch(launchCmd)));
    if (!res) return "launch_failed";
    state.threads[scope] = res.threadId;
    const runs = res.projection.runs;
    const runId = (runs.find((x) => x.userMessageId === messageId) ?? runs.at(-1))?.id;
    return runId ? { threadId: res.threadId, runId, seq: 0 } : "run_missing";
  }

  async function handleEvent(ev: string, abort?: AbortSignal) {
    if (inflight.has(ev)) return { outcome: "duplicate" as const };
    if (abort?.aborted) return { outcome: "stopped" as const };
    inflight.add(ev);
    let typed = false;
    try {
      const prev = state.turns[ev];
      if (fenced(ev))
        return { outcome: "stopped" as const, threadId: prev?.threadId, runId: prev?.runId };
      if (prev?.status === "completed") {
        if (!prev.delivered && (await deliver(ev))) save(ev, { delivered: true });
        return { outcome: "duplicate" as const, threadId: prev.threadId, runId: prev.runId };
      }
      // The lock and typing state must outlive the run, so every path below awaits.
      if (prev?.status === "running" && prev.threadId && prev.runId)
        return await awaitReply(ev, 0, abort);
      const rec = await bridge.receive(ev);
      if (rec.outcome !== "bound") return { outcome: "ignored" as const };
      const req = rec.requestId ?? ev;
      const halted = () => fenced(ev, req) || !!abort?.aborted;
      save(ev, { requestId: req, status: "admitted" });
      const unsealed = async () => rec.unseal?.(req) ?? bridge.unseal?.(req) ?? rec.body;
      const text = textOf(await safe(unsealed())).trim();
      if (halted()) return { outcome: "stopped" as const };
      if (!text) return await fail(ev, req, "message_unreadable");
      const chk = checkProviderReadiness(await run(rt.getProviders), ms.instanceId);
      if (!chk.ok) return ((lastError = chk.code), await fail(ev, req, chk.code));
      await safe(bridge.seen?.(ev));
      typed = true;
      await safe(bridge.typing?.(true));
      await note(ev, req, { phase: "working", kind: "todo", summary: "Working...", revision: 1 });
      const scope = `${ownerUserId}\0${agentUserId}\0${roomId}\0${rec.audienceRevision ?? agent.audienceRevision}`;
      // One at a time: two first messages must not open two threads for one scope.
      const starting = admission.then(async () => {
        if (halted()) return undefined;
        const res = await startRun(ev, text, scope);
        if (typeof res === "object")
          save(ev, { threadId: res.threadId, runId: res.runId, status: "running" });
        return res;
      });
      admission = safe(starting);
      const started = await starting;
      if (fenced(ev, req)) {
        await interrupt(ev);
        return { outcome: "stopped" as const };
      }
      if (!started || (typeof started === "string" && abort?.aborted))
        return { outcome: "stopped" as const };
      if (typeof started === "string") return await fail(ev, req, started);
      return await awaitReply(ev, started.seq, abort);
    } finally {
      inflight.delete(ev);
      if (typed) await safe(bridge.typing?.(false));
    }
  }

  /** Handles one event; a failure is logged and left for the next scan or start. */
  const attempt = async (ev: string, abort?: AbortSignal) => {
    try {
      await handleEvent(ev, abort);
      return !abort?.aborted;
    } catch (cause) {
      lastError = "event_failed";
      await run(Effect.logWarning("Personal Matrix event failed", { agentId, cause }));
      return false;
    }
  };

  async function stop(id: string) {
    const hit = Object.entries(state.turns).find(([ev, x]) => ev === id || x.requestId === id);
    const key = hit ? hit[0] : id;
    save(key, { status: "stopped", stopped: true });
    const sig = sigs.get(key);
    if (sig) await safe(run(Deferred.succeed(sig, undefined)));
    await interrupt(key);
    await safe(bridge.typing?.(false));
    return { stopped: true, threadId: hit?.[1].threadId, runId: hit?.[1].runId };
  }

  async function flush() {
    let n = 0;
    for (const i of (await safe(bridge.pending())) ?? []) {
      const ev = refId(i);
      const req = typeof i === "string" ? undefined : i.requestId;
      if (inflight.has(ev) || fenced(ev, req) || !(await deliver(ev))) continue;
      n += 1;
      if (state.turns[ev]) save(ev, { status: "completed", delivered: true });
    }
    return n;
  }
  const flushPending = () => (flushing ??= flush().finally(() => (flushing = undefined)));
  const retryUndelivered = async () => {
    const owed = Object.values(state.turns).some((t) => t.status === "completed" && !t.delivered);
    return owed ? flushPending() : 0;
  };

  async function readScan() {
    const res = (await safe(bridge.scan(state.since))) ?? [];
    return Array.isArray(res)
      ? { events: res as readonly MatrixEventRef[], nextToken: undefined }
      : (res as { events?: readonly MatrixEventRef[]; nextToken?: string });
  }
  async function handleScan(batch: Awaited<ReturnType<typeof readScan>>, abort?: AbortSignal) {
    let handled = true;
    for (const e of batch.events ?? []) handled = (await attempt(refId(e), abort)) && handled;
    // Advancing past an unhandled event would lose it for good.
    if (!handled || !batch.nextToken) return;
    state.since = batch.nextToken;
    save();
  }

  async function start(signal?: AbortSignal) {
    await bridge.ready();
    ready = true;
    await flushPending();
    const open = Object.entries(state.turns).filter(([, t]) => !t.stopped);
    const batch = await readScan();
    const catchUp = async () => {
      await Promise.all(open.map(([ev, t]) => t.status === "running" && attempt(ev, signal)));
      for (const [ev, t] of open) if (t.status === "admitted") await attempt(ev, signal);
      await handleScan(batch, signal);
    };
    // Watch first: a Stop must reach turns that are still catching up.
    const onInvocation = (i: MatrixEventRef) => attempt(refId(i), signal);
    await Promise.all([bridge.watch?.({ onInvocation, onStop: stop }, signal), catchUp()]);
  }

  return {
    start: (s?: AbortSignal) =>
      Effect.tryPromise({
        try: (a) => start(s ?? a),
        catch: (cause) => new PersonalMatrixBridgeError({ cause }),
      }),
    handleEvent: (ev: string) => Effect.promise((a) => handleEvent(ev, a)),
    flushPending: () => Effect.promise(flushPending),
    retryUndelivered: () => Effect.promise(retryUndelivered),
    stop: (id: string) => Effect.promise(() => stop(id)),
    status: Effect.sync(() => ({ agentId, roomId, ready, activeTurns: inflight.size, lastError })),
  };
});
