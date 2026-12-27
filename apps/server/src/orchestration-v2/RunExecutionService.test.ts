import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ServerSettings from "../serverSettings.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as EventSink from "./EventSink.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import {
  AtumPendingRunStart,
  wrapRunExecutionServiceForAtum,
} from "../atum/workRunExecutionWrapper.ts";
import { AtumTurnExtraAppContext } from "../atum/workAppContextWrapper.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
const mockEventSink = (implementation: Partial<EventSink.EventSinkV2["Service"]>) =>
  Layer.mock(EventSink.EventSinkV2)({
    consumeProviderEvents: (source, process, after) =>
      source.pipe(
        Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
        Stream.takeUntil(Boolean),
        Stream.runDrain,
      ),
    ...implementation,
  });
const driver = ProviderDriverKind.make("codex");
const rootAppThread = (id: ThreadId) =>
  ({
    id,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: id },
  }) as OrchestrationV2AppThread;
const layerTurnItemPositionsTest = Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
  allocate: () => Effect.succeed(1),
});
it.effect(
  "RunExecutionService injects active side-panel and deliverable authoring context for non-Claude drivers",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<ProviderAdapter.ProviderAdapterTurnInput>();
      const threadId = ThreadId.make("thread:run-execution-work-panel");
      const runId = RunId.make("run:run-execution-work-panel");
      const attemptId = RunAttemptId.make("attempt:run-execution-work-panel");
      const driver = ProviderDriverKind.make("codex");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const service = yield* RunExecutionService.RunExecutionServiceV2;

      yield* service.startRootRun({
        commandId: CommandId.make("command:run-execution-work-panel"),
        appThread: {
          id: threadId,
          worktreePath: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        } as OrchestrationV2AppThread,
        providerSessionId: ProviderSessionId.make("provider-session:run-execution-work-panel"),
        session: {
          driver,
          events: Stream.empty,
          startTurn: (input: ProviderAdapter.ProviderAdapterTurnInput) =>
            Effect.flatMap(AtumTurnExtraAppContext, (extra) => {
              const merged = [...(input.appContext ?? []), ...extra];
              return Deferred.succeed(
                started,
                merged.length === 0 ? input : { ...input, appContext: merged },
              );
            }).pipe(Effect.asVoid),
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
        } as OrchestrationV2Run,
        rootNode: {
          id: NodeId.make("node:run-execution-work-panel"),
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make("checkpoint-scope:run-execution-work-panel"),
          cwd: "/work/deck-folder",
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ProviderThreadId.make("provider-thread:run-execution-work-panel"),
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as OrchestrationV2RunAttempt,
        attemptId,
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make("message:run-execution-work-panel"),
          text: "Tighten the title on this slide",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work/deck-folder",
        },
      }).pipe(
        Effect.provideService(AtumPendingRunStart, {
          activePanelContext: {
            isOpen: true,
            activeSurfaceId: "file:pitch.pptx",
            activeFile: { relativePath: "pitch.pptx", slideIndex: 2, slideCount: 9 },
            openFilePaths: ["pitch.pptx", "notes.md"],
          },
          workPresentation: true,
        }),
      );

      const input = yield* Deferred.await(started);
      assert.deepEqual(
        input.appContext?.map((entry) => entry.key),
        ["work_active_panel", "work_authoring_runtime"],
      );
      assert.include(input.appContext?.[0]?.text ?? "", "Current slide: 2 / 9");
      assert.include(input.appContext?.[0]?.text ?? "", "/work/deck-folder/pitch.pptx");
      assert.include(input.appContext?.[1]?.text ?? "", "detected: pptx");
    }).pipe(
      Effect.provide(
        wrapRunExecutionServiceForAtum(RunExecutionService.layer).pipe(
          Layer.provide(
            Layer.mergeAll(
              PreviewAgentActivity.layer,
              Layer.mock(McpAppModelContext.McpAppModelContext)({
                forThread: () => Effect.succeed([]),
              }),
              Layer.mock(CheckpointService.CheckpointServiceV2)({
                captureBaseline: () => Effect.void,
              }),
              layerTurnItemPositionsTest,
              mockEventSink({}),
              IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
              ThreadCommandExecutor.layer,
              Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
                ingestNormalized: () => Effect.succeed([]),
              }),
              ServerSettings.layerTest(),
              NodeServices.layer,
              DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
              ThreadViewers.layer,
            ),
          ),
        ),
      ),
    ),
);
it.effect(
  "RunExecutionService omits work_active_panel and work_authoring_runtime on ordinary Code-mode turns",
  () =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<ProviderAdapter.ProviderAdapterTurnInput>();
      const threadId = ThreadId.make("thread:run-execution-code-mode");
      const runId = RunId.make("run:run-execution-code-mode");
      const attemptId = RunAttemptId.make("attempt:run-execution-code-mode");
      const driver = ProviderDriverKind.make("codex");
      const providerInstanceId = ProviderInstanceId.make("codex");
      const service = yield* RunExecutionService.RunExecutionServiceV2;

      yield* service.startRootRun({
        commandId: CommandId.make("command:run-execution-code-mode"),
        appThread: {
          id: threadId,
          worktreePath: null,
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
        } as OrchestrationV2AppThread,
        providerSessionId: ProviderSessionId.make("provider-session:run-execution-code-mode"),
        session: {
          driver,
          events: Stream.empty,
          startTurn: (input: ProviderAdapter.ProviderAdapterTurnInput) =>
            Effect.flatMap(AtumTurnExtraAppContext, (extra) => {
              const merged = [...(input.appContext ?? []), ...extra];
              return Deferred.succeed(
                started,
                merged.length === 0 ? input : { ...input, appContext: merged },
              );
            }).pipe(Effect.asVoid),
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId,
        } as OrchestrationV2Run,
        rootNode: {
          id: NodeId.make("node:run-execution-code-mode"),
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make("checkpoint-scope:run-execution-code-mode"),
          cwd: "/work/api-repo",
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ProviderThreadId.make("provider-thread:run-execution-code-mode"),
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as OrchestrationV2RunAttempt,
        attemptId,
        providerTurnOrdinal: 1,
        message: {
          messageId: MessageId.make("message:run-execution-code-mode"),
          text: "Implement Excel workbook support in the API",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: "/work/api-repo",
        },
      }).pipe(
        Effect.provideService(AtumPendingRunStart, {
          activePanelContext: {
            isOpen: true,
            activeSurfaceId: "file:pitch.pptx",
            activeFile: { relativePath: "pitch.pptx", slideIndex: 2, slideCount: 9 },
            openFilePaths: ["pitch.pptx", "notes.md"],
          },
          workPresentation: false,
        }),
      );

      const input = yield* Deferred.await(started);
      assert.isUndefined(input.appContext);
    }).pipe(
      Effect.provide(
        wrapRunExecutionServiceForAtum(RunExecutionService.layer).pipe(
          Layer.provide(
            Layer.mergeAll(
              PreviewAgentActivity.layer,
              Layer.mock(McpAppModelContext.McpAppModelContext)({
                forThread: () => Effect.succeed([]),
              }),
              Layer.mock(CheckpointService.CheckpointServiceV2)({
                captureBaseline: () => Effect.void,
              }),
              layerTurnItemPositionsTest,
              mockEventSink({}),
              IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
              ThreadCommandExecutor.layer,
              Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
                ingestNormalized: () => Effect.succeed([]),
              }),
              ServerSettings.layerTest(),
              NodeServices.layer,
              DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
              ThreadViewers.layer,
            ),
          ),
        ),
      ),
    ),
);
it.effect("fails the run when its ownership check cannot be read before calling the provider", () =>
  Effect.gen(function* () {
    const guardCalls = yield* Ref.make(0);
    const providerStarts = yield* Ref.make(0);
    const writes = yield* Ref.make<ReadonlyArray<OrchestrationV2DomainEvent>>([]);
    const threadId = ThreadId.make("thread:run-execution-start-guard-read");
    const runId = RunId.make("run:run-execution-start-guard-read");
    const attemptId = RunAttemptId.make("attempt:run-execution-start-guard-read");
    const providerInstanceId = ProviderInstanceId.make("codex");
    const layerTest = RunExecutionService.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          McpAppModelContext.layerEmpty,
          PreviewAgentActivity.layer,
          Layer.mock(CheckpointService.CheckpointServiceV2)({ captureBaseline: () => Effect.void }),
          layerTurnItemPositionsTest,
          mockEventSink({
            writeIfRunCurrent: (input) =>
              Ref.update(writes, (current) => [...current, ...input.events]).pipe(
                Effect.as({ committed: true, storedEvents: [] }),
              ),
          }),
          IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
          ThreadCommandExecutor.layer,
          Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
            ingestNormalized: () => Effect.succeed([]),
          }),
          ServerSettings.layerTest(),
          NodeServices.layer,
          DelegateLaunches.layer.pipe(Layer.provide(ProviderInstanceRegistry.layerEmpty)),
          ThreadViewers.layer,
        ),
      ),
    );

    yield* Effect.gen(function* () {
      const runExecution = yield* RunExecutionService.RunExecutionServiceV2;
      yield* runExecution.startRootRun({
        commandId: CommandId.make("command:run-execution-start-guard-read"),
        appThread: rootAppThread(threadId),
        providerSessionId: ProviderSessionId.make("session:run-execution-start-guard-read"),
        session: {
          events: Stream.never,
          startTurn: () => Ref.update(providerStarts, (count) => count + 1),
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
        run: { id: runId, threadId, ordinal: 1, providerInstanceId } as OrchestrationV2Run,
        rootNode: {
          id: NodeId.make("node:run-execution-start-guard-read"),
        } as OrchestrationV2ExecutionNode,
        checkpointScope: {
          id: CheckpointScopeId.make("checkpoint-scope:run-execution-start-guard-read"),
        } as OrchestrationV2CheckpointScope,
        providerThread: {
          id: ProviderThreadId.make("provider-thread:run-execution-start-guard-read"),
          driver,
        } as OrchestrationV2ProviderThread,
        attempt: { id: attemptId, providerTurnId: null } as OrchestrationV2RunAttempt,
        attemptId,
        providerTurnOrdinal: 1,
        shouldStartProviderTurn: () =>
          Ref.getAndUpdate(guardCalls, (calls) => calls + 1).pipe(
            Effect.flatMap((calls) =>
              calls === 0
                ? Effect.succeed(true)
                : Effect.fail(
                    new ProjectionStore.ProjectionStoreReadError({
                      threadId,
                      cause: "database unavailable",
                    }),
                  ),
            ),
          ),
        shouldFinalizeRun: () =>
          Effect.fail(
            new ProjectionStore.ProjectionStoreReadError({
              threadId,
              cause: "database unavailable",
            }),
          ),
        message: {
          messageId: MessageId.make("message:run-execution-start-guard-read"),
          text: "Start while the store is down.",
          attachments: [],
          createdBy: "user",
          creationSource: "web",
        },
        modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
        runtimePolicy: {
          runtimeMode: "full-access",
          interactionMode: "default",
          cwd: process.cwd(),
          approvalPolicy: "never",
          sandboxPolicy: {
            type: "readOnly",
            access: { type: "fullAccess" },
            networkAccess: false,
          },
        },
      });
    }).pipe(Effect.provide(layerTest));

    assert.equal(yield* Ref.get(guardCalls), 2);
    assert.equal(yield* Ref.get(providerStarts), 0);
    const runUpdate = (yield* Ref.get(writes)).find((event) => event.type === "run.updated");
    assert.equal(
      runUpdate?.type === "run.updated" ? runUpdate.payload.status : undefined,
      "failed",
    );
  }),
);
