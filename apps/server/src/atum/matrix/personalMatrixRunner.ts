// oxlint-disable effecttsgo/node-builtin-import -- Atomic mode-0600 state persistence.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
// oxlint-enable effecttsgo/node-builtin-import
import type * as C from "@t3tools/contracts";
import { CommandId, MessageId } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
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
  | "streamStoredEventsFrom";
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
  let pidCache: C.ProjectId | undefined;
  let ready = false;
  let lastError: string | undefined;

  const save = (ev?: string, p?: Partial<Turn>) => {
    if (ev) {
      const c = state.turns[ev];
      const requestId = p?.requestId ?? c?.requestId ?? ev;
      state.turns[ev] = { requestId, status: "admitted", stopped: false, ...c, ...p };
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

  async function awaitReply(ev: string, seq: number, abort?: AbortSignal) {
    const { requestId: req, threadId: tid, runId: rid } = state.turns[ev]!;
    const stopped = { outcome: "stopped" as const, threadId: tid, runId: rid };
    const sig = await run(Deferred.make<void>());
    const wake = () => void safe(run(Deferred.succeed(sig, undefined)));
    abort?.addEventListener("abort", wake, { once: true });
    sigs.set(ev, sig);
    try {
      const proj = () => safe(run(rt.getThreadProjection(tid!)));
      const runSt = async () => (await proj())?.runs.find((r) => r.id === rid)?.status;
      let term = await runSt();
      if (!(term && isTerm(term)) && !fenced(ev, req) && !abort?.aborted) {
        term = undefined;
        let rev = 1;
        let lastAt = await run(Clock.currentTimeMillis);
        const onEv = ({ event: e }: C.OrchestrationV2StoredEvent) => {
          if (e.type === "run.updated" && e.payload.id === rid && isTerm(e.payload.status)) {
            term = e.payload.status;
            return Effect.asVoid(Deferred.succeed(sig, undefined));
          }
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
        const stream = rt.streamStoredEventsFrom({ threadId: tid!, afterSequence: seq });
        await safe(run(Stream.runForEach(Stream.interruptWhen(stream, Deferred.await(sig)), onEv)));
        term ??= fenced(ev, req) ? "interrupted" : await runSt();
      }
      if (abort?.aborted && !fenced(ev, req)) return stopped;
      if (fenced(ev, req) || term === "interrupted" || term === "cancelled") {
        save(ev, { status: "stopped", stopped: true });
        await note(ev, req, { phase: "stopped", kind: "notice", summary: "Stopped", redact: true });
        return stopped;
      }
      if (term !== "completed") return fail(ev, req, "run_failed", tid);
      const msgs = (await proj())?.messages.filter((m) => m.role === "assistant" && m.text.trim());
      const reply = (msgs?.findLast((m) => m.runId === rid) ?? msgs?.at(-1))?.text.trim() ?? "";
      if (fenced(ev, req)) return stopped;
      await bridge.commitReply(ev, req, reply);
      save(ev, { status: "completed", stopped: false });
      await note(ev, req, { phase: "done", kind: "notice", summary: "Done", redact: true });
      if (await deliver(ev)) save(ev, { delivered: true });
      return { outcome: "completed" as const, threadId: tid, runId: rid };
    } finally {
      abort?.removeEventListener("abort", wake);
      sigs.delete(ev);
    }
  }

  async function handleEvent(ev: string, abort?: AbortSignal) {
    if (inflight.has(ev)) return { outcome: "duplicate" as const };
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
      if (prev?.status === "running" && prev.threadId && prev.runId)
        return awaitReply(ev, 0, abort);
      const rec = await safe(bridge.receive(ev));
      if (!rec || rec.outcome !== "bound") return { outcome: "ignored" as const };
      const req = rec.requestId ?? ev;
      if (fenced(ev, req)) return { outcome: "stopped" as const };
      const rawText = rec.unseal?.(req) ?? bridge.unseal?.(req) ?? rec.body;
      const text = textOf(await safe(Promise.resolve(rawText))).trim();
      save(ev, { requestId: req, status: "admitted", stopped: false });
      const chk = checkProviderReadiness(await run(rt.getProviders), ms.instanceId);
      if (!chk.ok) return ((lastError = chk.code), fail(ev, req, chk.code));
      await safe(bridge.seen?.(ev));
      typed = true;
      await safe(bridge.typing?.(true));
      await note(ev, req, { phase: "working", kind: "todo", summary: "Working...", revision: 1 });
      if (fenced(ev, req)) return { outcome: "stopped" as const };
      const scope = `${ownerUserId}\0${agentUserId}\0${roomId}\0${rec.audienceRevision ?? agent.audienceRevision}`;
      const projectId = (pidCache ??= await safe(run(rt.resolveProjectId(dir))));
      if (!projectId) return fail(ev, req, "workspace_unavailable");
      const opts = ms.effort ? { options: [{ id: "effort", value: ms.effort }] } : {};
      const modelSelection = {
        instanceId: ms.instanceId,
        model: ms.model,
        ...opts,
      } as C.ModelSelection;
      const commandId = CommandId.make(`matrix:${ev}`);
      const messageId = MessageId.make(`matrix:${ev}`);
      const base = {
        commandId,
        projectId,
        modelSelection,
        createdBy: "user" as const,
        creationSource: "server" as const,
      };
      const existing = state.threads[scope];
      if (!existing) {
        const launchCmd = {
          ...base,
          title: text.slice(0, 80) || agentId,
          runtimeMode: "full-access" as const,
          interactionMode: "default" as const,
          workspaceStrategy: { type: "root" as const },
          initialMessage: { messageId, text, attachments: [] },
        };
        const res = await safe(run(rt.launch(launchCmd)));
        const runs = res?.projection.runs;
        const rid = (runs?.find((r) => r.userMessageId === messageId) ?? runs?.at(-1))?.id;
        if (!res || !rid) return fail(ev, req, res ? "run_missing" : "launch_failed");
        state.threads[scope] = res.threadId;
        save(ev, { threadId: res.threadId, runId: rid, status: "running", stopped: false });
        return awaitReply(ev, 0, abort);
      }
      const seq = (await safe(run(rt.getThreadEventSequence(existing)))) ?? 0;
      const sent = await safe(
        run(
          rt.sendToThread({
            ...base,
            threadId: existing,
            messageId,
            text,
            attachments: [],
            mode: "auto",
          }),
        ),
      );
      if (!sent) return fail(ev, req, "send_failed", existing);
      save(ev, { threadId: existing, runId: sent.run.id, status: "running", stopped: false });
      return awaitReply(ev, seq, abort);
    } finally {
      inflight.delete(ev);
      if (typed) await safe(bridge.typing?.(false));
    }
  }

  async function stop(id: string) {
    const hit = Object.entries(state.turns).find(([ev, x]) => ev === id || x.requestId === id);
    const key = hit ? hit[0] : id;
    save(key, { status: "stopped", stopped: true });
    const sig = sigs.get(key);
    if (sig) await safe(run(Deferred.succeed(sig, undefined)));
    const t = hit?.[1];
    const pid = t?.threadId ? (pidCache ??= await safe(run(rt.resolveProjectId(dir)))) : undefined;
    if (t?.threadId && pid) {
      const cmd = {
        projectId: pid,
        commandId: CommandId.make(`matrix-stop:${id}`),
        threadId: t.threadId,
        ...(t.runId ? { runId: t.runId } : {}),
        reason: "Stopped from Matrix",
      };
      await safe(run(rt.interruptThread(cmd)));
    }
    await safe(bridge.typing?.(false));
    return { stopped: true, threadId: t?.threadId, runId: t?.runId };
  }

  async function flushPending() {
    let n = 0;
    for (const i of (await safe(bridge.pending())) ?? []) {
      const ev = refId(i);
      if (fenced(ev, typeof i === "string" ? undefined : i.requestId) || !(await deliver(ev)))
        continue;
      n += 1;
      if (state.turns[ev]) save(ev, { status: "completed", delivered: true });
    }
    return n;
  }

  async function scan() {
    const res = (await safe(bridge.scan(state.since))) ?? [];
    const b: { events?: readonly MatrixEventRef[]; nextToken?: string } = Array.isArray(res)
      ? { events: res }
      : (res as { events?: readonly MatrixEventRef[]; nextToken?: string });
    if (b.nextToken) {
      state.since = b.nextToken;
      save();
    }
    for (const e of b.events ?? []) await handleEvent(refId(e));
  }

  async function start(signal?: AbortSignal) {
    await bridge.ready();
    ready = true;
    await flushPending();
    for (const [ev, t] of Object.entries(state.turns)) {
      if (t.status === "running" && !t.stopped && t.threadId && t.runId)
        await handleEvent(ev, signal);
    }
    await scan();
    await bridge.watch?.(
      { onInvocation: (i) => handleEvent(refId(i), signal), onStop: stop },
      signal,
    );
  }

  return {
    start: (s?: AbortSignal) =>
      Effect.tryPromise({
        try: (a) => start(s ?? a),
        catch: (cause) => new PersonalMatrixBridgeError({ cause }),
      }),
    handleEvent: (ev: string) => Effect.promise((a) => handleEvent(ev, a)),
    flushPending: () => Effect.promise(flushPending),
    scan: () => Effect.promise(scan),
    stop: (id: string) => Effect.promise(() => stop(id)),
    status: Effect.sync(() => ({ agentId, roomId, ready, activeTurns: inflight.size, lastError })),
  };
});
