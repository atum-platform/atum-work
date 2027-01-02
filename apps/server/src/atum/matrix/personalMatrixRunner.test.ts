// oxlint-disable effecttsgo/node-builtin-import -- Temp dir, chmod, and symlink setup for config/persistence tests.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
// oxlint-enable effecttsgo/node-builtin-import
import {
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type ServerProvider,
} from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Stream from "effect/Stream";
import * as SecureRandom from "effect/crypto/SecureRandom";
import * as TestClock from "effect/testing/TestClock";

import * as ServerConfig from "../../config.ts";
import * as CompanyMode from "../company/companyMode.ts";
import * as ThreadLaunchService from "../../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../project/ProjectService.ts";
import * as ProviderRegistry from "../../provider/ProviderRegistry.ts";
import * as ServerActivation from "../../serverActivation.ts";
import * as ServerRuntimeStartup from "../../serverRuntimeStartup.ts";
import * as PersonalMatrixBridge from "./layerPersonalMatrixBridge.ts";
import {
  loadPersonalMatrixConfig,
  type PersonalMatrixAgentConfig,
  PERSONAL_MATRIX_CONFIG_FILENAME,
} from "./personalMatrixConfig.ts";
import {
  checkProviderReadiness,
  makePersonalMatrixRunner,
  PERSONAL_MATRIX_THREADS_FILENAME,
  type MatrixBridgePort,
  type MatrixEventRef,
  type PersonalMatrixRuntimePort,
} from "./personalMatrixRunner.ts";

const PROJECT_ID = ProjectId.make("proj-atum-drive");
const INSTANCE_ID = ProviderInstanceId.make("antigravity");

const makeProvider = (overrides: Partial<ServerProvider> = {}): ServerProvider =>
  ({
    instanceId: INSTANCE_ID,
    driver: ProviderDriverKind.make("antigravity"),
    enabled: true,
    installed: true,
    version: "1.0.0",
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2027-01-01T00:00:00.000Z",
    models: [],
    slashCommands: [],
    skills: [],
    ...overrides,
  }) as ServerProvider;

const makeAgent = (
  overrides: Partial<PersonalMatrixAgentConfig> = {},
): PersonalMatrixAgentConfig => ({
  agentId: "agent-1",
  executorId: "exec-1",
  ownerUserId: "@owner:example.org",
  agentUserId: "@agent:example.org",
  deviceId: "DEV1",
  roomId: "!room:example.org",
  audienceRevision: 1,
  matrixSession: "session-opaque",
  agentFingerprint: "fp-1",
  storeDir: "/tmp/store",
  keyPath: "/tmp/key",
  modelSelection: { instanceId: INSTANCE_ID, model: "gemini-2.5-pro", effort: "high" },
  ...overrides,
});

const makeRun = (
  id: RunId,
  threadId: ThreadId,
  messageId: MessageId,
  status: OrchestrationV2Run["status"],
): OrchestrationV2Run =>
  ({
    id,
    threadId,
    ordinal: 1,
    userMessageId: messageId,
    status,
    providerInstanceId: INSTANCE_ID,
  }) as unknown as OrchestrationV2Run;

const makeProjection = (
  threadId: ThreadId,
  runs: ReadonlyArray<OrchestrationV2Run>,
  assistantText?: { runId: RunId; text: string },
): OrchestrationV2ThreadProjection =>
  ({
    thread: { id: threadId, projectId: PROJECT_ID },
    runs: [...runs],
    messages: assistantText
      ? [
          {
            id: MessageId.make(`assistant:${assistantText.runId}`),
            threadId,
            runId: assistantText.runId,
            nodeId: null,
            role: "assistant",
            text: assistantText.text,
            attachments: [],
            streaming: false,
            createdAt: DateTime.makeUnsafe("2027-01-01T00:00:01.000Z"),
            updatedAt: DateTime.makeUnsafe("2027-01-01T00:00:01.000Z"),
          },
        ]
      : [],
  }) as unknown as OrchestrationV2ThreadProjection;

const makeHarness = (options?: {
  providers?: readonly ServerProvider[];
  failDeliverOnce?: boolean;
  autoComplete?: boolean;
}) =>
  Effect.gen(function* () {
    const tmpDir = yield* Effect.promise(() =>
      NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-matrix-test-")),
    );
    yield* Effect.addFinalizer(() =>
      Effect.promise(() => NodeFSP.rm(tmpDir, { recursive: true, force: true })).pipe(
        Effect.ignore,
      ),
    );

    let threadSeq = 0;
    let runSeq = 0;
    const launches: Array<{ threadId: ThreadId; runId: RunId; text: string }> = [];
    const sends: Array<{ threadId: ThreadId; runId: RunId; text: string }> = [];
    const interrupts: Array<{ threadId: ThreadId; runId?: RunId | undefined }> = [];
    const launchGate = yield* Queue.unbounded<{ threadId: ThreadId; runId: RunId }>();
    const sendGate = yield* Queue.unbounded<{ threadId: ThreadId; runId: RunId }>();
    const streamGate = yield* Queue.unbounded<ThreadId>();
    const projections = new Map<ThreadId, OrchestrationV2ThreadProjection>();
    const queues = new Map<ThreadId, Queue.Queue<OrchestrationV2StoredEvent>>();
    const getQueue = (threadId: ThreadId) => {
      const existing = queues.get(threadId);
      if (existing) return Effect.succeed(existing);
      return Queue.unbounded<OrchestrationV2StoredEvent>().pipe(
        Effect.tap((q) => Effect.sync(() => queues.set(threadId, q))),
      );
    };

    const emitEvent = (threadId: ThreadId, event: OrchestrationV2StoredEvent["event"]) =>
      getQueue(threadId).pipe(
        Effect.flatMap((q) =>
          Queue.offer(q, { sequence: 1, commandId: null, event } as OrchestrationV2StoredEvent),
        ),
      );

    const completeRun = (threadId: ThreadId, runId: RunId, replyText: string) =>
      Effect.gen(function* () {
        const cur = projections.get(threadId)!;
        const runs = cur.runs.map((r) =>
          r.id === runId ? { ...r, status: "completed" as const } : r,
        );
        projections.set(threadId, makeProjection(threadId, runs, { runId, text: replyText }));
        const done = runs.find((r) => r.id === runId)!;
        yield* emitEvent(threadId, {
          type: "run.updated",
          payload: done,
        } as unknown as OrchestrationV2StoredEvent["event"]);
      });

    const receivedPayloads = new Map<
      string,
      { requestId: string; text: string; audienceRevision?: number }
    >();
    const seenEvents: string[] = [];
    const typingCalls: boolean[] = [];
    const progressCalls: Array<{
      eventId: string;
      phase: string;
      summary: string;
      revision?: number;
      redact?: boolean;
    }> = [];
    const committedReplies: Array<{ eventId: string; requestId: string; replyText: string }> = [];
    const deliveredEvents: string[] = [];
    const pendingOutbox = new Map<string, string>();
    let failDeliverOnce = options?.failDeliverOnce ?? false;
    type WatchHandlers = {
      onInvocation: (inv: MatrixEventRef) => unknown;
      onStop?: (id: string) => unknown;
    };
    let resolveWatch!: (h: WatchHandlers) => void;
    const watchReady = new Promise<WatchHandlers>((resolve) => {
      resolveWatch = resolve;
    });

    const bridge: MatrixBridgePort = {
      ready: async () => undefined,
      stop: async () => undefined,
      scan: async () => [],
      pending: async () =>
        [...pendingOutbox.entries()].map(([eventId, requestId]) => ({ eventId, requestId })),
      watch: async (handlers) => {
        resolveWatch(handlers);
      },
      receive: async (eventId) => {
        const entry = receivedPayloads.get(eventId);
        if (!entry) return { outcome: "ignored" };
        return {
          outcome: "bound",
          requestId: entry.requestId,
          ...(entry.audienceRevision !== undefined
            ? { audienceRevision: entry.audienceRevision }
            : {}),
          unseal: async () => ({ body: entry.text }),
        };
      },
      seen: async (eventId) => {
        seenEvents.push(eventId);
      },
      typing: async (on) => {
        typingCalls.push(on);
      },
      progress: async (p) => {
        progressCalls.push(p);
      },
      commitReply: async (eventId, requestId, replyText) => {
        committedReplies.push({ eventId, requestId, replyText });
        pendingOutbox.set(eventId, requestId);
      },
      deliver: async (eventId) => {
        if (failDeliverOnce) {
          failDeliverOnce = false;
          throw new Error("network_drop");
        }
        deliveredEvents.push(eventId);
        pendingOutbox.delete(eventId);
      },
    };

    const providers = options?.providers ?? [makeProvider()];
    const autoComplete = options?.autoComplete ?? true;

    const runtime: PersonalMatrixRuntimePort = {
      getProviders: Effect.succeed(providers),
      resolveProjectId: () => Effect.succeed(PROJECT_ID),
      launch: (input) =>
        Effect.gen(function* () {
          const threadId = ThreadId.make(`thread-${++threadSeq}`);
          const runId = RunId.make(`run-${++runSeq}`);
          const messageId = input.initialMessage?.messageId ?? MessageId.make(`msg-${runSeq}`);
          const text = input.initialMessage?.text ?? "";
          const run = makeRun(runId, threadId, messageId, autoComplete ? "completed" : "running");
          const proj = makeProjection(
            threadId,
            [run],
            autoComplete ? { runId, text: `Reply to: ${text}` } : undefined,
          );
          projections.set(threadId, proj);
          launches.push({ threadId, runId, text });
          yield* getQueue(threadId);
          yield* Queue.offer(launchGate, { threadId, runId });
          return { threadId, projection: proj, resumed: false };
        }),
      sendToThread: (input) =>
        Effect.gen(function* () {
          const runId = RunId.make(`run-${++runSeq}`);
          const run = makeRun(
            runId,
            input.threadId,
            input.messageId,
            autoComplete ? "completed" : "running",
          );
          const prev = projections.get(input.threadId)!;
          const proj = makeProjection(
            input.threadId,
            [...prev.runs, run],
            autoComplete ? { runId, text: `Reply to: ${input.text}` } : undefined,
          );
          projections.set(input.threadId, proj);
          sends.push({ threadId: input.threadId, runId, text: input.text });
          yield* Queue.offer(sendGate, { threadId: input.threadId, runId });
          return {
            dispatch: { replayed: false, sequence: 1, storedEvents: [] },
            message: {} as never,
            run,
            turnItem: null,
            delivery: "started" as const,
          } as never;
        }),
      interruptThread: (input) =>
        Effect.sync(() => {
          interrupts.push({ threadId: input.threadId, runId: input.runId });
          return { type: "no_active_run" as const };
        }),
      waitForThread: (input) =>
        Effect.sync(() => {
          const run = projections.get(input.threadId)!.runs.find((r) => r.id === input.runId)!;
          return { threadId: input.threadId, run, timedOut: false };
        }),
      getThreadProjection: (threadId) => Effect.succeed(projections.get(threadId)!),
      getThreadEventSequence: () => Effect.succeed(0),
      streamStoredEventsFrom: (opts) =>
        Stream.unwrap(
          getQueue(opts!.threadId!).pipe(
            Effect.tap(() => Queue.offer(streamGate, opts!.threadId!)),
            Effect.map((q) => Stream.fromQueue(q)),
          ),
        ),
    };

    return {
      tmpDir,
      bridge,
      runtime,
      receivedPayloads,
      launches,
      sends,
      interrupts,
      launchGate,
      sendGate,
      streamGate,
      seenEvents,
      typingCalls,
      progressCalls,
      committedReplies,
      deliveredEvents,
      pendingOutbox,
      emitEvent,
      completeRun,
      watchReady,
    };
  });

it.effect(
  "happy path: push hint -> launch -> streamed progress -> commitReply + deliver -> follow-up reuses threadId",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness({ autoComplete: false });
        h.receivedPayloads.set("ev-1", { requestId: "req-1", text: "Draft a brief" });
        h.receivedPayloads.set("ev-2", { requestId: "req-2", text: "Add a summary" });

        const runner = yield* makePersonalMatrixRunner({
          stateDir: h.tmpDir,
          workspaceDir: h.tmpDir,
          agent: makeAgent(),
          bridge: h.bridge,
          runtime: h.runtime,
        });
        yield* runner.start();
        const watch = yield* Effect.promise(() => h.watchReady);

        const firstPromise = Promise.resolve(watch.onInvocation({ eventId: "ev-1" }));
        const first = yield* Queue.take(h.launchGate);
        yield* Queue.take(h.streamGate);
        // Advance TestClock past 1.5s progress throttle and emit a streamed turn-item update.
        yield* TestClock.adjust("2 seconds");
        yield* h.emitEvent(first.threadId, {
          type: "turn-item.updated",
          payload: { runId: first.runId, title: "Writing brief" },
        } as unknown as OrchestrationV2StoredEvent["event"]);
        yield* h.completeRun(first.threadId, first.runId, "Brief ready.");
        yield* Effect.promise(() => firstPromise);

        assert.equal(h.launches.length, 1);
        assert.equal(h.sends.length, 0);
        assert.deepEqual(h.seenEvents, ["ev-1"]);
        assert.equal(h.typingCalls[0], true);
        assert.equal(h.typingCalls.at(-1), false);
        assert.equal(h.progressCalls[0]?.phase, "working");
        assert.equal(
          h.progressCalls.some((p) => p.summary === "Writing brief" && p.revision === 2),
          true,
        );
        assert.equal(
          h.progressCalls.some((p) => p.phase === "done" && p.redact === true),
          true,
        );
        assert.deepEqual(h.committedReplies, [
          { eventId: "ev-1", requestId: "req-1", replyText: "Brief ready." },
        ]);
        assert.deepEqual(h.deliveredEvents, ["ev-1"]);

        // Follow-up DM in same audience revision reuses same threadId via sendToThread.
        const secondPromise = Promise.resolve(watch.onInvocation({ eventId: "ev-2" }));
        const second = yield* Queue.take(h.sendGate);
        assert.equal(second.threadId, first.threadId);
        yield* h.completeRun(second.threadId, second.runId, "Summary added.");
        yield* Effect.promise(() => secondPromise);

        assert.equal(h.launches.length, 1);
        assert.equal(h.sends.length, 1);
        assert.equal(h.committedReplies.length, 2);
        assert.equal(h.committedReplies[1]?.replyText, "Summary added.");
        assert.deepEqual(h.deliveredEvents, ["ev-1", "ev-2"]);
      }),
    ),
);

it.effect("audience revision bump starts a brand-new threadId with no cross-audience leak", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({ autoComplete: true });
      h.receivedPayloads.set("ev-a1", {
        requestId: "req-a1",
        text: "Private note",
        audienceRevision: 1,
      });
      h.receivedPayloads.set("ev-a2", {
        requestId: "req-a2",
        text: "After bump",
        audienceRevision: 2,
      });

      const runner = yield* makePersonalMatrixRunner({
        stateDir: h.tmpDir,
        workspaceDir: h.tmpDir,
        agent: makeAgent({ audienceRevision: 1 }),
        bridge: h.bridge,
        runtime: h.runtime,
      });

      const first = yield* runner.handleEvent("ev-a1");
      const second = yield* runner.handleEvent("ev-a2");

      assert.equal(first.outcome, "completed");
      assert.equal(second.outcome, "completed");
      assert.equal(h.launches.length, 2);
      assert.equal(h.sends.length, 0);
      assert.notEqual(first.threadId, second.threadId);
    }),
  ),
);

it.effect(
  "restart/replay after launch or dropped deliver ACK: zero duplicate runs, zero duplicate replies, pending flushes",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness({ autoComplete: false, failDeliverOnce: true });
        h.receivedPayloads.set("ev-r1", { requestId: "req-r1", text: "Survive restart" });

        // Phase 1: launch starts, persists running state, then runner 1 disappears before completion.
        const runner1 = yield* makePersonalMatrixRunner({
          stateDir: h.tmpDir,
          workspaceDir: h.tmpDir,
          agent: makeAgent(),
          bridge: h.bridge,
          runtime: h.runtime,
        });
        const fiber1 = yield* Effect.forkChild(runner1.handleEvent("ev-r1"));
        const launched = yield* Queue.take(h.launchGate);
        yield* Queue.take(h.streamGate);
        // Interrupt runner1 to simulate restart mid-run, then complete the underlying T3 run.
        yield* Fiber.interrupt(fiber1);
        yield* h.completeRun(launched.threadId, launched.runId, "Recovered reply.");

        // Phase 2: runner 2 boots against same stateDir, resumes running turn; deliver fails once.
        const runner2 = yield* makePersonalMatrixRunner({
          stateDir: h.tmpDir,
          workspaceDir: h.tmpDir,
          agent: makeAgent(),
          bridge: h.bridge,
          runtime: h.runtime,
        });
        const resumed = yield* runner2.handleEvent("ev-r1");
        assert.equal(resumed.outcome, "completed");
        assert.equal(h.launches.length, 1);
        assert.equal(h.committedReplies.length, 1);
        assert.equal(h.deliveredEvents.length, 0);

        // Phase 3: runner 3 boots, pending() flushes undelivered outbox and replay is a strict no-op.
        const runner3 = yield* makePersonalMatrixRunner({
          stateDir: h.tmpDir,
          workspaceDir: h.tmpDir,
          agent: makeAgent(),
          bridge: h.bridge,
          runtime: h.runtime,
        });
        const flushed = yield* runner3.flushPending();
        const replayed = yield* runner3.handleEvent("ev-r1");

        assert.equal(flushed, 1);
        assert.equal(replayed.outcome, "duplicate");
        assert.equal(h.launches.length, 1);
        assert.equal(h.sends.length, 0);
        assert.equal(h.committedReplies.length, 1);
        assert.deepEqual(h.deliveredEvents, ["ev-r1"]);

        // Verify state file persisted with mode 0600.
        const stat = yield* Effect.promise(() =>
          NodeFSP.stat(NodePath.join(h.tmpDir, PERSONAL_MATRIX_THREADS_FILENAME)),
        );
        assert.equal(stat.mode & 0o077, 0);
      }),
    ),
);

it.effect(
  "stop in flight calls interruptThread and fences reply so late completion never commits or delivers",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness({ autoComplete: false });
        h.receivedPayloads.set("ev-stop", { requestId: "req-stop", text: "Long running task" });

        const runner = yield* makePersonalMatrixRunner({
          stateDir: h.tmpDir,
          workspaceDir: h.tmpDir,
          agent: makeAgent(),
          bridge: h.bridge,
          runtime: h.runtime,
        });

        const fiber = yield* Effect.forkChild(runner.handleEvent("ev-stop"));
        const launched = yield* Queue.take(h.launchGate);
        yield* Queue.take(h.streamGate);

        const stopped = yield* runner.stop("req-stop");
        assert.equal(stopped.stopped, true);
        assert.equal(stopped.threadId, launched.threadId);
        assert.equal(stopped.runId, launched.runId);
        assert.deepEqual(h.interrupts, [{ threadId: launched.threadId, runId: launched.runId }]);

        // Even if a late completion arrives afterwards, it must NEVER commit or deliver.
        yield* h.completeRun(launched.threadId, launched.runId, "Late leaked text");
        const outcome = yield* Fiber.join(fiber);

        assert.equal(outcome.outcome, "stopped");
        assert.equal(h.committedReplies.length, 0);
        assert.equal(h.deliveredEvents.length, 0);
        assert.equal(h.typingCalls.at(-1), false);
      }),
    ),
);

it.effect("a repeated push while the turn runs is a duplicate and commits one reply", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({ autoComplete: false });
      h.receivedPayloads.set("ev-dup", { requestId: "req-dup", text: "Once only" });
      const runner = yield* makePersonalMatrixRunner({
        stateDir: h.tmpDir,
        workspaceDir: h.tmpDir,
        agent: makeAgent(),
        bridge: h.bridge,
        runtime: h.runtime,
      });
      const fiber = yield* Effect.forkChild(runner.handleEvent("ev-dup"));
      const launched = yield* Queue.take(h.launchGate);
      yield* Queue.take(h.streamGate);

      assert.equal((yield* runner.handleEvent("ev-dup")).outcome, "duplicate");
      assert.deepEqual(h.typingCalls, [true]);

      yield* h.completeRun(launched.threadId, launched.runId, "Done once.");
      assert.equal((yield* Fiber.join(fiber)).outcome, "completed");
      assert.equal(h.committedReplies.length, 1);
      assert.deepEqual(h.deliveredEvents, ["ev-dup"]);
    }),
  ),
);

it.effect("stop while the launch is still starting interrupts the run and keeps the fence", () =>
  Effect.scoped(
    Effect.gen(function* () {
      const h = yield* makeHarness({ autoComplete: true });
      h.receivedPayloads.set("ev-early", { requestId: "req-early", text: "Stop me early" });
      const release = yield* Deferred.make<void>();
      const runner = yield* makePersonalMatrixRunner({
        stateDir: h.tmpDir,
        workspaceDir: h.tmpDir,
        agent: makeAgent(),
        bridge: h.bridge,
        runtime: {
          ...h.runtime,
          launch: (input) =>
            h.runtime.launch(input).pipe(Effect.tap(() => Deferred.await(release))),
        },
      });
      const fiber = yield* Effect.forkChild(runner.handleEvent("ev-early"));
      const launched = yield* Queue.take(h.launchGate);
      yield* runner.stop("req-early");
      yield* Deferred.succeed(release, undefined);

      assert.equal((yield* Fiber.join(fiber)).outcome, "stopped");
      assert.deepEqual(h.interrupts, [{ threadId: launched.threadId, runId: launched.runId }]);
      assert.equal(h.committedReplies.length, 0);
      assert.equal(h.deliveredEvents.length, 0);
    }),
  ),
);

it.effect("provider unavailable / signed out fails honestly without silent fallback", () =>
  Effect.scoped(
    Effect.gen(function* () {
      assert.deepEqual(
        checkProviderReadiness(
          [makeProvider({ status: "warning", auth: { status: "unknown" } })],
          INSTANCE_ID,
        ),
        { ok: false, code: "provider_signed_out" },
      );
      assert.deepEqual(
        checkProviderReadiness(
          [makeProvider({ status: "ready", auth: { status: "authenticated" } })],
          INSTANCE_ID,
        ),
        { ok: true },
      );

      const h = yield* makeHarness({
        providers: [
          makeProvider({ status: "error", auth: { status: "unauthenticated" } }),
          makeProvider({
            instanceId: ProviderInstanceId.make("codex"),
            driver: ProviderDriverKind.make("codex"),
            status: "ready",
            auth: { status: "authenticated" },
          }),
        ],
      });
      h.receivedPayloads.set("ev-auth", { requestId: "req-auth", text: "Should fail honestly" });

      const runner = yield* makePersonalMatrixRunner({
        stateDir: h.tmpDir,
        workspaceDir: h.tmpDir,
        agent: makeAgent(),
        bridge: h.bridge,
        runtime: h.runtime,
      });

      const res = yield* runner.handleEvent("ev-auth");
      assert.equal(res.outcome, "failed");
      assert.equal("errorCode" in res ? res.errorCode : undefined, "provider_signed_out");
      assert.equal(h.launches.length, 0);
      assert.equal(h.sends.length, 0);
      assert.equal(h.committedReplies.length, 0);
      assert.equal(h.deliveredEvents.length, 0);
      assert.equal((yield* runner.status).lastError, "provider_signed_out");
    }),
  ),
);

it.effect(
  "config absent is a clean no-op with zero background work; bad key permissions rejected",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const tmpDir = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-matrix-cfg-")),
        );
        yield* Effect.addFinalizer(() =>
          Effect.promise(() => NodeFSP.rm(tmpDir, { recursive: true, force: true })).pipe(
            Effect.ignore,
          ),
        );

        let awaitedReady = false;
        yield* Layer.build(
          PersonalMatrixBridge.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                Layer.succeed(ServerConfig.ServerConfig, { stateDir: tmpDir } as never),
                Layer.succeed(HostProcess.Environment, {}),
                Layer.succeed(CompanyMode.CompanyMode, CompanyMode.INACTIVE_COMPANY_MODE),
                Layer.succeed(ServerRuntimeStartup.ServerRuntimeStartup, {
                  awaitCommandReady: Effect.sync(() => {
                    awaitedReady = true;
                  }),
                } as never),
                Layer.succeed(ProviderRegistry.ProviderRegistry, {} as never),
                Layer.succeed(ProjectService.ProjectService, {} as never),
                Layer.succeed(ThreadLaunchService.ThreadLaunchService, {} as never),
                Layer.succeed(ThreadManagementService.ThreadManagementService, {} as never),
                Layer.succeed(ServerActivation.ServerActivation, {} as never),
                Layer.succeed(SecureRandom.SecureRandom, {} as never),
              ),
            ),
          ),
        );
        assert.equal(awaitedReady, false);

        const keyFile = NodePath.join(tmpDir, "agent.key");
        const linkFile = NodePath.join(tmpDir, "agent-link.key");
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(keyFile, "secret", { mode: 0o644 });
          await NodeFSP.chmod(keyFile, 0o644);
          await NodeFSP.symlink(keyFile, linkFile);
        });

        const writeConfig = (keyPath: string) =>
          NodeFSP.writeFile(
            NodePath.join(tmpDir, PERSONAL_MATRIX_CONFIG_FILENAME),
            JSON.stringify({
              enabled: true,
              bridgeModulePath: "/tmp/bridge.mjs",
              baseUrl: "https://matrix.example.org",
              workspaceDir: tmpDir,
              agents: [makeAgent({ keyPath })],
            }),
          );

        yield* Effect.promise(() => writeConfig(keyFile));
        const permErr = yield* loadPersonalMatrixConfig({ stateDir: tmpDir, env: {} }).pipe(
          Effect.flip,
        );
        assert.equal(permErr.code, "secret_file_too_permissive");

        yield* Effect.promise(() => writeConfig(linkFile));
        const linkErr = yield* loadPersonalMatrixConfig({ stateDir: tmpDir, env: {} }).pipe(
          Effect.flip,
        );
        assert.equal(linkErr.code, "secret_file_symlink");

        yield* Effect.promise(async () => {
          await NodeFSP.chmod(keyFile, 0o600);
          await writeConfig(keyFile);
        });
        const okCfg = yield* loadPersonalMatrixConfig({ stateDir: tmpDir, env: {} });
        assert.equal(Option.isSome(okCfg), true);
      }),
    ),
);
