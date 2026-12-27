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
import {
  issueAtumMcpCredential,
  wrapMcpSessionRegistryForAtum,
} from "../atum/mcpSessionRegistryWrapper.ts";
import {
  AtumTurnExtraAppContext,
  wrapProviderTurnControlForWork,
} from "../atum/workAppContextWrapper.ts";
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
  return Layer.mock(ProjectionStore.ProjectionStoreV2)({
    apply: () => Effect.void,
    getProviderControlContext,
  });
}
function layerSessions(
  liveSessionId: ProviderSessionId,
  runtime: ProviderAdapter.ProviderAdapterSessionRuntime,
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
        const steered: Array<ProviderAdapter.ProviderAdapterSteerInput> = [];
        const runtime = {
          instanceId: providerInstanceId,
          driver,
          providerSessionId: sessionId,
          providerSession: { cwd: "/work/deck-folder" },
          // ProviderSessionManager merges the Work entries into the live runtime's steerTurn.
          steerTurn: (steerInput: ProviderAdapter.ProviderAdapterSteerInput) =>
            Effect.map(AtumTurnExtraAppContext, (extra) => {
              const merged = [...(steerInput.appContext ?? []), ...extra];
              steered.push(
                merged.length === 0 ? steerInput : { ...steerInput, appContext: merged },
              );
            }),
        } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime;

        const registryLayer = wrapMcpSessionRegistryForAtum(McpSessionRegistry.layer).pipe(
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
          wrapProviderTurnControlForWork(ProviderTurnControlService.layer).pipe(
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
          yield* issueAtumMcpCredential(registry, {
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
