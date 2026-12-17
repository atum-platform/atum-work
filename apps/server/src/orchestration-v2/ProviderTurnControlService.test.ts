import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  type ModelSelection,
  NodeId,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunAttemptId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import { HttpServer } from "effect/http";
import * as Layer from "effect/Layer";
import * as NetAddress from "effect/net/NetAddress";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
const driver = ProviderDriverKind.make("codex");
const providerInstanceId = ProviderInstanceId.make("codex");
const modelSelection = {
  instanceId: providerInstanceId,
  model: "gpt-5.4",
} satisfies ModelSelection;
function makeProjection(input: {
  readonly now: DateTime.Utc;
  readonly threadId: ThreadId;
  readonly providerThread: OrchestrationV2ProviderThread;
  readonly providerTurnId: ProviderTurnId;
  readonly attemptId: RunAttemptId;
}): OrchestrationV2ThreadProjection {
  const runId = RunId.make("run:restart-session");
  const nodeId = NodeId.make("node:restart-session");
  return {
    thread: {
      createdBy: "user",
      creationSource: "web",
      id: input.threadId,
      projectId: ProjectId.make("project:restart-session"),
      title: "Restart session",
      providerInstanceId,
      modelSelection,
      runtimeMode: "full-access",
      interactionMode: "default",
      branch: null,
      worktreePath: "/workspace",
      activeProviderThreadId: input.providerThread.id,
      lineage: {
        parentThreadId: null,
        relationshipToParent: null,
        rootThreadId: input.threadId,
      },
      forkedFrom: null,
      createdAt: input.now,
      updatedAt: input.now,
      archivedAt: null,
      settledOverride: null,
      settledAt: null,
      lastVisitedAt: null,
      deletedAt: null,
    },
    runs: [],
    attempts: [
      {
        id: input.attemptId,
        runId,
        attemptOrdinal: 1,
        rootNodeId: nodeId,
        providerInstanceId,
        providerThreadId: input.providerThread.id,
        providerTurnId: input.providerTurnId,
        reason: "initial",
        status: "superseded",
        startedAt: input.now,
        completedAt: input.now,
      },
    ],
    nodes: [],
    subagents: [],
    providerSessions: [],
    providerThreads: [input.providerThread],
    providerTurns: [
      {
        id: input.providerTurnId,
        providerThreadId: input.providerThread.id,
        nodeId,
        runAttemptId: input.attemptId,
        nativeTurnRef: {
          driver,
          nativeId: "native-turn:restart-session",
          strength: "strong",
        },
        ordinal: 1,
        status: "running",
        startedAt: input.now,
        completedAt: null,
      },
    ],
    runtimeRequests: [],
    messages: [],
    plans: [],
    turnItems: [],
    checkpointScopes: [],
    checkpoints: [],
    contextHandoffs: [],
    contextTransfers: [],
    visibleTurnItems: [],
    updatedAt: input.now,
  };
}
function layerProjectionStore(
  getProviderControlContext: ProjectionStore.ProjectionStoreV2["Service"]["getProviderControlContext"],
) {
  return Layer.succeed(
    ProjectionStore.ProjectionStoreV2,
    ProjectionStore.ProjectionStoreV2.of({
      apply: () => Effect.void,
      getProviderQuotaFailure: () => Effect.die("unused getProviderQuotaFailure"),
      getLimitRecoveryCandidates: () => Effect.die("unused getLimitRecoveryCandidates"),
      getLimitRecoveryWakeAt: () => Effect.die("unused getLimitRecoveryWakeAt"),
      getOpenRemoteDelegatedTasks: Effect.die("unused getOpenRemoteDelegatedTasks"),
      getAgentAwarenessSnapshot: () => Effect.die("unused awareness snapshot"),
      getShellSnapshot: () => Effect.die("unused getShellSnapshot"),
      listActiveSubagentThreadIds: () => Effect.die("unused listActiveSubagentThreadIds"),
      countThreads: () => Effect.die("unused countThreads"),
      listActiveShellIndex: () => Effect.die("unused listActiveShellIndex"),
      listActiveThreads: () => Effect.die("unused listActiveThreads"),
      listOlderSettledThreads: () => Effect.die("unused listOlderSettledThreads"),
      readShellSnapshot: () => Effect.die("unused readShellSnapshot"),
      getThreadShell: () => Effect.die("unused getThreadShell"),
      hasProviderThread: () => Effect.die("unused hasProviderThread"),
      getForkSourceRunIds: () => Effect.die("unused getForkSourceRunIds"),
      getThreadTitles: () => Effect.die("unused getThreadTitles"),
      getThreadLinkMetadata: () => Effect.die("unused getThreadLinkMetadata"),
      findGuestShareThreadId: () => Effect.die("unused findGuestShareThreadId"),
      snapshotWorkPresentation: () => Effect.die("unused snapshotWorkPresentation"),
      getThread: () => Effect.die("unused getThread"),
      findThread: () => Effect.die("unused findThread"),
      getSettlementCandidates: () => Effect.die("unused getSettlementCandidates"),
      getThreadsWithPullRequests: () => Effect.die("unused getThreadsWithPullRequests"),
      getThreadWorktreePaths: () => Effect.die("unused getThreadWorktreePaths"),
      getThreadProjection: () => Effect.die("control effects must not load transcript"),
      getTurnStartContext: () => Effect.die("unused"),
      getTurnStartHistory: () => Effect.die("unused"),
      getProviderSwitchHistory: () => Effect.die("unused"),
      getInheritedBackgroundTurnItems: () => Effect.die("unused"),
      getRuntimeRecoveryProjection: () => Effect.die("unused getRuntimeRecoveryProjection"),
      getPlan: () => Effect.die("unused"),
      hasUnpairedRunInterruptRequest: () => Effect.die("unused interrupt read"),
      hasRunInterruptRequest: () => Effect.die("unused stop read"),
      getRunProviderRecords: () => Effect.die("unused run provider read"),
      getRunCardRecords: () => Effect.die("unused run card read"),
      getThreadAttachmentIds: () => Effect.die("Unused attachment lookup"),
      searchThread: () => Effect.die("unused"),
      searchThreadStream: () => Stream.empty,
      getThreadHistoryPage: () => Effect.die("unused"),
      getTimelinePage: () => Effect.die("Unused timeline read"),
      getMessageCount: () => Effect.die("unused message count"),
      getTranscriptByteFloor: () => Effect.die("unused transcript byte floor"),
      hasPendingDelegatedCompletion: () => Effect.die("unused hasPendingDelegatedCompletion"),
      getSubagentCount: () => Effect.die("unused subagent count"),
      getRunCount: () => Effect.die("unused run count"),
      listAppOwnedChildThreadIds: () => Effect.die("unused listAppOwnedChildThreadIds"),
      findAppOwnedTaskThreadId: () => Effect.die("unused findAppOwnedTaskThreadId"),
      listLiveNestedThreads: () => Effect.die("unused listLiveNestedThreads"),
      getNextTurnItemOrdinal: () => Effect.die("unused ordinal read"),
      getTurnItem: () => Effect.die("unused turn item read"),
      getMessagesById: () => Effect.die("unused getMessagesById"),
      getThreadRecords: () => Effect.die("unused record read"),
      getRuntimeRequest: () => Effect.die("unused getRuntimeRequest"),
      getRunningTurnContext: () => Effect.die("unused getRunningTurnContext"),
      getThreadProviderContext: () => Effect.die("unused getThreadProviderContext"),
      getRuntimeResponseContext: () => Effect.die("unused getRuntimeResponseContext"),
      getPendingNativeUserInputs: () => Effect.die("unused getPendingNativeUserInputs"),
      getProviderControlContext,
      getCheckpointContext: () => Effect.die("not used"),
      getCheckpointRefresh: () => Effect.die("not used"),
      getCheckpointRollbackContext: () => Effect.die("unused rollback context"),
      getCheckpointCaptureContext: () => Effect.die("not used"),
      getRunMessage: () => Effect.die("not used"),
      getDelegatedChildControls: () => Effect.die("not used"),
      getRun: () => Effect.die("not used"),
      isNodeStored: () => Effect.die("not used"),
      canStartQueuedRun: () => Effect.die("not used"),
      getHeldQueuedRuns: () => Effect.die("not used"),
      getRecoveryThreadIds: () => Effect.die("unused getRecoveryThreadIds"),
      getUnreadableThreadIds: () => Effect.die("unused getUnreadableThreadIds"),
      getThreadSnapshot: () => Effect.die("unused getThreadSnapshot"),
      getThreadSnapshotWindow: () => Effect.die("unused getThreadSnapshotWindow"),
      getPullRequestSnapshot: () => Effect.die("unused getPullRequestSnapshot"),
    }),
  );
}
function layerSessions(
  liveSessionId: ProviderSessionId,
  runtime: ProviderAdapter.ProviderAdapterV2SessionRuntime,
) {
  return Layer.succeed(
    ProviderSessionManager.ProviderSessionManagerV2,
    ProviderSessionManager.ProviderSessionManagerV2.of({
      shutdown: Effect.void,
      holdForTurnStart: (_, task) => task,
      checkCompatible: () => Effect.void,
      open: () => Effect.die("unused open"),
      get: (providerSessionId) =>
        Effect.succeed(providerSessionId === liveSessionId ? Option.some(runtime) : Option.none()),
      isLive: (providerSessionId) => Effect.succeed(providerSessionId === liveSessionId),
      close: () => Effect.void,
      closeInstance: () => Effect.void,
      release: () => Effect.void,
      detach: () => Effect.void,
      otherWorkingThreads: () => Effect.succeed([]),
      releaseUnlessBusy: () => Effect.succeed(true),
      forgetLoadedProviderThread: () => Effect.void,
      subscribePromptSuggestion: () => Stream.empty,
    }),
  );
}
it.effect(
  "steers Work threads with work_active_panel and work_authoring_runtime while omitting both for Code threads",
  () =>
    Effect.gen(function* () {
      const now = yield* DateTime.now;
      const runSteerCase = Effect.fnUntraced(function* (input: {
        readonly suffix: string;
        readonly workPresentation: boolean;
        readonly text: string;
      }) {
        const threadId = ThreadId.make(`thread:steer-work-${input.suffix}`);
        const sessionId = ProviderSessionId.make(`provider-session:steer-work-${input.suffix}`);
        const providerTurnId = ProviderTurnId.make(`provider-turn:steer-work-${input.suffix}`);
        const attemptId = RunAttemptId.make(`run-attempt:steer-work-${input.suffix}`);
        const providerThread = {
          id: ProviderThreadId.make(`provider-thread:steer-work-${input.suffix}`),
          driver,
          providerInstanceId,
          providerSessionId: sessionId,
        } as OrchestrationV2ProviderThread;
        const projection = makeProjection({
          now,
          threadId,
          providerThread,
          providerTurnId,
          attemptId,
        });
        const steered: Array<ProviderAdapter.ProviderAdapterV2SteerInput> = [];
        const runtime = {
          instanceId: providerInstanceId,
          driver,
          providerSessionId: sessionId,
          providerSession: { cwd: "/work/deck-folder" },
          steerTurn: (steerInput: ProviderAdapter.ProviderAdapterV2SteerInput) =>
            Effect.sync(() => void steered.push(steerInput)),
        } as unknown as ProviderAdapter.ProviderAdapterV2SessionRuntime;

        const registryLayer = McpSessionRegistry.layer.pipe(
          Layer.provide(
            Layer.mergeAll(
              NodeServices.layer,
              NodeCrypto.layer,
              Layer.succeed(
                HttpServer.HttpServer,
                HttpServer.HttpServer.of({
                  address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 43123),
                  serve: (() => Effect.void) as HttpServer.HttpServer["Service"]["serve"],
                }),
              ),
              Layer.succeed(
                ServerEnvironment.ServerEnvironment,
                ServerEnvironment.ServerEnvironment.of({
                  getEnvironmentId: Effect.succeed(EnvironmentId.make("environment:steer-work")),
                  getDescriptor: Effect.die("unused"),
                }),
              ),
            ),
          ),
        );

        const layerControl = Layer.mergeAll(
          registryLayer,
          ProviderTurnControlService.layer.pipe(
            Layer.provide(
              Layer.mergeAll(
                layerProjectionStore(() =>
                  Effect.succeed({
                    providerThread,
                    providerTurn: projection.providerTurns[0],
                    attempt: projection.attempts[0],
                    message: {
                      id: MessageId.make(`message:steer-work-${input.suffix}`),
                      text: input.text,
                      attachments: [],
                      createdBy: "user",
                      creationSource: "web",
                      activePanelContext: {
                        isOpen: true,
                        activeSurfaceId: "file:decks/q4-review.pptx",
                        activeFile: {
                          relativePath: "decks/q4-review.pptx",
                          slideIndex: 3,
                          slideCount: 10,
                        },
                        openFilePaths: ["decks/q4-review.pptx", "notes.md"],
                      },
                    } as unknown as NonNullable<
                      ProjectionStore.ProjectionProviderControlContext["message"]
                    >,
                    run: {
                      id: RunId.make(`run:steer-work-${input.suffix}`),
                      status: "running",
                      activeAttemptId: attemptId,
                    } as OrchestrationV2Run,
                  }),
                ),
                layerSessions(sessionId, runtime),
                Layer.mock(EventSink.EventSinkV2)({}),
                McpAppModelContext.layerEmpty,
              ),
            ),
          ),
        );

        yield* Effect.gen(function* () {
          const registry = yield* McpSessionRegistry.McpSessionRegistry;
          yield* registry.issue({
            threadId,
            providerInstanceId,
            workPresentation: input.workPresentation,
          });
          const control = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
          yield* control.steer({
            threadId,
            providerSessionId: sessionId,
            providerThreadId: providerThread.id,
            providerTurnId,
            messageId: MessageId.make(`message:steer-work-${input.suffix}`),
          });
        }).pipe(Effect.scoped, Effect.provide(layerControl));

        assert.equal(steered.length, 1);
        return steered[0]!;
      });

      const workSteer = yield* runSteerCase({
        suffix: "work",
        workPresentation: true,
        text: "Update slide 3 and build a Q4 budget workbook",
      });
      assert.deepEqual(
        workSteer.appContext?.map((entry) => entry.key),
        ["work_active_panel", "work_authoring_runtime"],
      );
      assert.include(
        workSteer.appContext?.[0]?.text ?? "",
        "/work/deck-folder/decks/q4-review.pptx",
      );
      assert.include(workSteer.appContext?.[0]?.text ?? "", "Current slide: 3 / 10");
      assert.include(workSteer.appContext?.[1]?.text ?? "", "detected: pptx, xlsx");

      const codeSteer = yield* runSteerCase({
        suffix: "code",
        workPresentation: false,
        text: "Implement Excel workbook support in the API",
      });
      assert.isUndefined(codeSteer.appContext);
    }),
);
