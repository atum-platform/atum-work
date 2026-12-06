import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  MessageId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  RunId,
  ThreadId,
  TurnItemId,
  type ModelSelection,
  type OrchestrationV2Run,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2ThreadShell,
  type Project as ProjectRecord,
  type ServerProvider,
} from "@t3tools/contracts";
import { createModelCapabilities } from "@t3tools/shared/model";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";
import { Tool, Toolkit } from "effect/ai";

import * as ServerConfig from "../config.ts";
import * as McpLaunchReceipts from "../persistence/McpLaunchReceipts.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectCloneTracker from "../project/ProjectCloneTracker.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as Repositories from "../sourceControl/SourceControlRepositoryService.ts";
import * as McpHttpServer from "./McpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import { ProjectToolkit } from "./toolkits/project/tools.ts";

const environmentId = EnvironmentId.make("env:fastpath-test");
const projectId = ProjectId.make("project:fastpath-test");
const threadId = ThreadId.make("thread:fastpath-test");
const codexInstanceId = ProviderInstanceId.make("codex");
const claudeInstanceId = ProviderInstanceId.make("claudeAgent");

const makeProvider = (
  instanceId: ProviderInstanceId,
  driver: string,
  models: ReadonlyArray<{ readonly slug: string; readonly name: string }>,
  overrides?: Partial<ServerProvider>,
): ServerProvider => ({
  instanceId,
  driver: ProviderDriverKind.make(driver),
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-12-06T00:00:00.000Z",
  models: models.map((model) => ({
    ...model,
    isCustom: false,
    capabilities: createModelCapabilities({
      optionDescriptors: [
        {
          id: "reasoningEffort",
          label: "Reasoning",
          type: "select",
          role: "reasoning",
          options: [
            { id: "low", label: "Low" },
            { id: "high", label: "High" },
          ],
        },
      ],
    }),
  })),
  slashCommands: [],
  skills: [],
  ...overrides,
});

const clientScope = (
  sessionId: string,
  extra?: Partial<McpInvocationContext.McpClientCaller>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: `client:${sessionId}`,
  thread: undefined,
  client: {
    sessionId,
    label: "Atum Relay",
    access: "full-access",
    ...extra,
  },
  capabilities: new Set(["orchestration", "worktree"]),
  issuedAt: 1,
});

const makeProject = (): ProjectRecord =>
  ({
    id: projectId,
    title: "Fastpath Project",
    workspaceRoot: "/tmp/fastpath-project",
    defaultModelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
    scripts: [],
    createdAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
    updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
    deletedAt: null,
  }) as unknown as ProjectRecord;

interface SyntheticTimelineRow {
  readonly position: number;
  readonly visibility: "local";
  readonly sourceThreadId: ThreadId;
  readonly sourceItemId: TurnItemId;
  readonly item: {
    readonly id: TurnItemId;
    readonly type: "user_message" | "assistant_message";
    readonly messageId: MessageId;
    readonly runId: RunId;
    readonly status: "streaming" | "completed";
    readonly phase?: "commentary" | "final_answer";
    readonly title: string | null;
    readonly text: string;
    readonly updatedAt: DateTime.Utc;
  };
}

describe("Slice 4 fast-path MCP relay", () => {
  it.effect(
    "atomic t3_thread_send(ensureModelSelection) configures & guards atomically and fails closed on mismatch",
    () =>
      Effect.gen(function* () {
        const currentModelRef = yield* Ref.make<ModelSelection>({
          instanceId: codexInstanceId,
          model: "gpt-5.4",
        });
        const coerceModelRef = yield* Ref.make(false);
        const dispatchedCommands = yield* Ref.make<Array<string>>([]);
        const sentMessages = yield* Ref.make<Array<string>>([]);

        const providers: ReadonlyArray<ServerProvider> = [
          makeProvider(codexInstanceId, "codex", [
            { slug: "gpt-5.4", name: "GPT-5.4" },
            { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
          ]),
          makeProvider(claudeInstanceId, "claudeAgent", [
            { slug: "claude-opus-4-6", name: "Claude Opus 4.6" },
          ]),
        ];

        const makeShell = (modelSelection: ModelSelection) =>
          ({
            id: threadId,
            projectId,
            title: "Fastpath Thread",
            providerInstanceId: modelSelection.instanceId,
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            activeRunId: null,
            worktreePath: null,
            deletedAt: null,
            archivedAt: null,
            createdAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
            updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
          }) as unknown as OrchestrationV2ThreadShell;

        const layer = OrchestratorMcpService.layer.pipe(
          Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed(providers),
            }),
          ),
          Layer.provide(
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              list: () => Effect.succeed([codexInstanceId, claudeInstanceId]),
            }),
          ),
          Layer.provide(
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedSome(makeProject()),
            }),
          ),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
          Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
          Layer.provide(
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getProjectThreadRecords: () =>
                Effect.map(
                  Ref.get(currentModelRef),
                  (modelSelection) =>
                    ({
                      thread: makeShell(modelSelection),
                      runs: [],
                    }) as unknown as OrchestrationV2ThreadProjection,
                ),
              getThreadRecords: () =>
                Effect.map(
                  Ref.get(currentModelRef),
                  (modelSelection) =>
                    ({
                      thread: makeShell(modelSelection),
                      runs: [],
                    }) as unknown as OrchestrationV2ThreadProjection,
                ),
              getThreadShell: () => Effect.map(Ref.get(currentModelRef), makeShell),
              dispatch: (command) =>
                Effect.gen(function* () {
                  yield* Ref.update(dispatchedCommands, (list) => [...list, command.type]);
                  if (
                    command.type === "thread.model-selection.set" ||
                    command.type === "provider.switch"
                  ) {
                    const coerce = yield* Ref.get(coerceModelRef);
                    if (!coerce) {
                      yield* Ref.set(currentModelRef, command.modelSelection);
                    }
                  }
                  return { sequence: 1, storedEvents: [] };
                }),
              sendToThread: (input) =>
                Effect.gen(function* () {
                  yield* Ref.update(sentMessages, (list) => [...list, input.text]);
                  return {
                    delivery: "started",
                    run: {
                      id: RunId.make("run:fastpath-1"),
                      status: "running",
                    },
                  } as unknown as ThreadManagementService.ThreadManagementSendResult;
                }),
              getTimelinePage: () =>
                Effect.succeed({
                  items: [
                    {
                      position: 4,
                      visibility: "local" as const,
                      sourceThreadId: threadId,
                      sourceItemId: TurnItemId.make("item:user-4"),
                      item: {
                        id: TurnItemId.make("item:user-4"),
                        type: "user_message" as const,
                        messageId: MessageId.make("msg:user-4"),
                        runId: RunId.make("run:fastpath-1"),
                        status: "completed" as const,
                        title: null,
                        text: "hello",
                        updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:01.000Z"),
                      },
                    },
                  ],
                  totalItems: 5,
                  hasMore: false,
                  hasEarlier: true,
                } as unknown as Effect.Success<
                  ReturnType<
                    ThreadManagementService.ThreadManagementService["Service"]["getTimelinePage"]
                  >
                >),
            }),
          ),
        );

        const service = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(layer),
        );
        const scope = clientScope("oauth-1");

        // 1. Atomic provider switch + send returns confirmed modelSelection and nextPosition
        const switched = yield* service.sendToThread(scope, {
          threadId,
          message: "Run on Claude Opus",
          ensureModelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-opus-4-6",
            options: [{ id: "reasoningEffort", value: "high" }],
          },
          returnNextPosition: true,
        });
        expect(switched.modelSelection).toEqual({
          instanceId: claudeInstanceId,
          model: "claude-opus-4-6",
          options: [{ id: "reasoningEffort", value: "high" }],
        });
        expect(switched.nextPosition).toBe(4);
        expect(yield* Ref.get(dispatchedCommands)).toEqual(["provider.switch"]);
        expect(yield* Ref.get(sentMessages)).toEqual(["Run on Claude Opus"]);

        // 2. Fails closed on unadvertised model (no dispatch, no send)
        const unadvertised = yield* service
          .sendToThread(scope, {
            threadId,
            message: "Should never send",
            ensureModelSelection: {
              instanceId: claudeInstanceId,
              model: "claude-nonexistent-99",
            },
          })
          .pipe(Effect.flip);
        expect(unadvertised.code).toBe("model_unavailable");
        expect(yield* Ref.get(sentMessages)).toHaveLength(1);

        // 3. Fails closed on unknown provider instance
        const missingProvider = yield* service
          .sendToThread(scope, {
            threadId,
            message: "Should never send",
            ensureModelSelection: {
              instanceId: ProviderInstanceId.make("unknown-provider"),
              model: "any",
            },
          })
          .pipe(Effect.flip);
        expect(missingProvider.code).toBe("model_unavailable");
        expect(yield* Ref.get(sentMessages)).toHaveLength(1);

        // 4. Fails closed when post-configure shell does not match requested model (no silent downgrade)
        yield* Ref.set(coerceModelRef, true);
        const mismatch = yield* service
          .sendToThread(scope, {
            threadId,
            message: "Should never downgrade",
            ensureModelSelection: {
              instanceId: codexInstanceId,
              model: "gpt-5.3-codex",
            },
          })
          .pipe(Effect.flip);
        expect(mismatch.code).toBe("model_unavailable");
        expect(yield* Ref.get(sentMessages)).toHaveLength(1);

        // 5. Advertises fast-path capabilities on orchestrator_capabilities
        const caps = yield* service.capabilities(scope, {});
        expect(caps.features).toMatchObject({
          atomicSendEnsureModel: true,
          inlineWaitResponse: true,
          crossSessionLaunchIdempotency: true,
          loopbackBootstrapAuth: true,
        });
      }).pipe(Effect.provide(NodeCrypto.layer)),
  );

  it.effect(
    "duplicate t3_thread_launch clientRequestId across two distinct OAuth sessions returns exact same (threadId, runId) with 0 duplicate runs",
    () =>
      Effect.gen(function* () {
        const launchCalls: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const createdShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
        const createdRuns = new Map<ThreadId, Array<OrchestrationV2Run>>();

        const sqliteLayer = McpLaunchReceipts.layer.pipe(
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(NodeServices.layer),
        );
        const receiptsRuntime = yield* Layer.build(sqliteLayer);
        const receipts = receiptsRuntime.mapUnsafe.get(
          McpLaunchReceipts.McpLaunchReceipts.key,
        ) as McpLaunchReceipts.McpLaunchReceipts["Service"];

        const makeLaunchDependencies = (sessionId: string, accountId: string) =>
          Layer.mergeAll(
            Layer.succeed(
              McpInvocationContext.McpInvocationContext,
              clientScope(sessionId, { accountId }),
            ),
            Layer.succeed(McpLaunchReceipts.McpLaunchReceipts, receipts),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-fastpath-launch-test-" }),
            ServerSettings.layerTest(),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([
                makeProvider(codexInstanceId, "codex", [{ slug: "gpt-5.4", name: "GPT-5.4" }]),
              ]),
              refreshWorkspaceSnapshot: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedSome(makeProject()),
            }),
            Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/tmp/named-projects",
            }),
            Layer.mock(PeerForwarding.PeerForwarding)({}),
            Layer.mock(Repositories.SourceControlRepositoryService)({}),
            Layer.mock(GitVcsDriver.GitVcsDriver)({}),
            Layer.mock(DocumentText.DocumentText)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({
              getThreadShell: (id) => Effect.succeed(createdShells.get(id) ?? null),
              getThreadRecords: (id) =>
                Effect.succeed({
                  runs: createdRuns.get(id) ?? [],
                } as unknown as OrchestrationV2ThreadProjection),
            }),
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              checkWorktreeBase: () => Effect.void,
              launch: (input) =>
                Effect.sync(() => {
                  launchCalls.push(input);
                  const runId = RunId.make(`run:launch-${launchCalls.length}`);
                  const shell = {
                    id: input.threadId!,
                    projectId: input.projectId,
                    title: input.title,
                    providerInstanceId: input.modelSelection.instanceId,
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    deletedAt: null,
                  } as unknown as OrchestrationV2ThreadShell;
                  const run = {
                    id: runId,
                    ordinal: 1,
                    status: "running" as const,
                    userMessageId: input.initialMessage?.messageId ?? null,
                  } as unknown as OrchestrationV2Run;
                  createdShells.set(input.threadId!, shell);
                  createdRuns.set(input.threadId!, [run]);
                  return {
                    projection: {
                      thread: shell,
                      runs: [run],
                    },
                    sequence: 1,
                    storedEvents: [],
                  } as unknown as ThreadLaunchService.ThreadLaunchResult;
                }),
            }),
            NodeCrypto.layer,
          ).pipe(Layer.provideMerge(NodeServices.layer));

        const callLaunch = (sessionId: string, accountId: string, clientRequestId: string) =>
          Effect.gen(function* () {
            const deps = makeLaunchDependencies(sessionId, accountId);
            const toolkit = yield* ProjectToolkit.pipe(
              Effect.provide(
                McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer).pipe(Layer.provide(deps)),
              ),
            );
            const output = yield* toolkit
              .handle("t3_thread_launch", {
                projectId,
                title: "Cross-session test",
                message: "Start work once",
                modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
                clientRequestId,
              })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            return output.at(-1)?.result as {
              readonly threadId: ThreadId;
              readonly runId: RunId | null;
              readonly status: string | null;
            };
          });

        const first = yield* callLaunch("oauth-session-1", "acct-owner-1", "req-launch-42");
        // Replay across a completely new OAuth session after tunnel drop / token renewal
        const replay = yield* callLaunch("oauth-session-2", "acct-owner-1", "req-launch-42");

        expect(replay.threadId).toBe(first.threadId);
        expect(replay.runId).toBe(first.runId);
        expect(launchCalls).toHaveLength(1);

        // Distinct owner account using the same clientRequestId stays isolated
        const otherAccount = yield* callLaunch("oauth-session-3", "acct-owner-2", "req-launch-42");
        expect(otherAccount.threadId).not.toBe(first.threadId);
        expect(launchCalls).toHaveLength(2);

        // Verify 24h TTL expiration directly against SQLite receipt store
        const nowMs = yield* Clock.currentTimeMillis;
        const stillValid = yield* receipts.get({
          principalScope: "account:acct-owner-1",
          clientRequestId: "req-launch-42",
          nowMs: nowMs + McpLaunchReceipts.MCP_LAUNCH_RECEIPT_TTL_MS - 60_000,
        });
        expect(Option.isSome(stillValid)).toBe(true);
        const expired = yield* receipts.get({
          principalScope: "account:acct-owner-1",
          clientRequestId: "req-launch-42",
          nowMs: nowMs + McpLaunchReceipts.MCP_LAUNCH_RECEIPT_TTL_MS + 60_000,
        });
        expect(Option.isNone(expired)).toBe(true);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "t3_thread_wait wakes immediately on interim update without waiting on timeout and returns inline interims & final message (up to 64 KB)",
    () =>
      Effect.gen(function* () {
        const runId = RunId.make("run:wait-fastpath");
        const turnItemEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const runEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const runStateRef = yield* Ref.make<OrchestrationV2Run>({
          id: runId,
          ordinal: 1,
          status: "running",
          providerInstanceId: codexInstanceId,
          model: "gpt-5.4",
          requestedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
          startedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
          completedAt: null,
        } as unknown as OrchestrationV2Run);

        const timelineRef = yield* Ref.make<ReadonlyArray<SyntheticTimelineRow>>([
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:user-0"),
            item: {
              id: TurnItemId.make("item:user-0"),
              type: "user_message",
              messageId: MessageId.make("msg:user-0"),
              runId,
              status: "completed",
              title: null,
              text: "Solve this",
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
            },
          },
        ]);

        const shell = {
          id: threadId,
          projectId,
          title: "Wait Thread",
          providerInstanceId: codexInstanceId,
          modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
          runtimeMode: "full-access",
          interactionMode: "default",
          deletedAt: null,
          forkedFrom: null,
        } as unknown as OrchestrationV2ThreadShell;

        const subscribedRef = yield* Ref.make(yield* Deferred.make<void>());
        const orchestratorLayer = Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadShell: () => Effect.succeed(shell),
          getThreadEventSequence: () => Effect.succeed(0),
          getThreadRecords: () =>
            Effect.map(
              Ref.get(runStateRef),
              (run) =>
                ({
                  thread: shell,
                  runs: [run],
                  messages: [],
                  runtimeRequests: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
          restartContinuationPending: () => Effect.succeed(false),
          getTimelinePage: (_id, options) =>
            Effect.map(Ref.get(timelineRef), (items) => {
              const filtered =
                options.afterPosition !== undefined
                  ? items.filter((row) => row.position > options.afterPosition!)
                  : items;
              return {
                items: filtered,
                totalItems: items.length,
                hasMore: false,
                hasEarlier: false,
              } as unknown as Effect.Success<
                ReturnType<Orchestrator.OrchestratorV2["Service"]["getTimelinePage"]>
              >;
            }),
          streamStoredEventsFrom: (filter) => {
            if (filter?.eventType === "turn-item.updated") {
              return Stream.fromEffect(
                Ref.get(subscribedRef).pipe(
                  Effect.flatMap((gate) => Deferred.succeed(gate, undefined)),
                ),
              ).pipe(Stream.drain, Stream.concat(Stream.fromQueue(turnItemEvents)));
            }
            if (filter?.eventType === "run.updated") {
              return Stream.fromQueue(runEvents);
            }
            return Stream.never;
          },
        });

        const threadManagementLayer = ThreadManagementService.layer.pipe(
          Layer.provide(orchestratorLayer),
          Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
          Layer.provide(
            CommandReceiptStore.layer.pipe(
              Layer.provide(SqlitePersistence.layerMemory),
              Layer.provide(NodeServices.layer),
            ),
          ),
          Layer.provide(ServerSettings.layerTest()),
        );

        const mcpLayer = OrchestratorMcpService.layer.pipe(
          Layer.provide(threadManagementLayer),
          Layer.provide(Layer.mock(ThreadLaunchService.ThreadLaunchService)({})),
          Layer.provide(Layer.mock(GitVcsDriver.GitVcsDriver)({})),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          ),
          Layer.provide(
            Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
              list: () => Effect.succeed([]),
            }),
          ),
          Layer.provide(Layer.mock(ProjectService.ProjectService)({})),
          Layer.provide(Layer.mock(ScheduledTaskService.ScheduledTaskService)({})),
          Layer.provide(Layer.mock(SecretRequests.SecretRequests)({})),
          Layer.provide(Layer.mock(RemoteDelegation.RemoteDelegation)({})),
        );

        const service = yield* OrchestratorMcpService.OrchestratorMcpService.pipe(
          Effect.provide(mcpLayer),
        );
        const scope = clientScope("oauth-wait");

        // Start a 25s long-poll waiting for interims past position 0
        const waitInterimFiber = yield* service
          .waitForThread(scope, {
            threadId,
            runId,
            timeoutMs: 25_000,
            wakeOnInterimAfterPosition: 0,
            includeInterims: true,
            includeFinalMessage: true,
          })
          .pipe(Effect.forkChild);

        yield* Deferred.await(yield* Ref.get(subscribedRef));

        // Emit interim commentary item and verify event-driven wakeup (0 ms TestClock advance)
        const emitAt = yield* Clock.currentTimeMillis;
        yield* Ref.update(timelineRef, (items) => [
          ...items,
          {
            position: 1,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:commentary-1"),
            item: {
              id: TurnItemId.make("item:commentary-1"),
              type: "assistant_message" as const,
              messageId: MessageId.make("msg:commentary-1"),
              runId,
              status: "completed" as const,
              phase: "commentary" as const,
              title: null,
              text: "Checking repository files...",
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:01.000Z"),
            },
          },
        ]);
        yield* Queue.offer(turnItemEvents, {
          sequence: 1,
          event: { type: "turn-item.updated", payload: { id: "item:commentary-1" } },
        } as unknown as OrchestrationV2StoredEvent);

        const interimResult = yield* Fiber.join(waitInterimFiber);
        expect((yield* Clock.currentTimeMillis) - emitAt).toBe(0);
        expect(interimResult.timedOut).toBe(false);
        expect(interimResult.wokeOnInterim).toBe(true);
        expect(interimResult.status).toBe("running");
        expect(interimResult.nextPosition).toBe(1);
        expect(interimResult.interims).toHaveLength(1);
        expect(interimResult.interims?.[0]?.text).toBe("Checking repository files...");
        expect(interimResult.finalMessage).toBeUndefined();

        // Now wait again past position 1 and emit oversized (> 64 KB) final reply + completion
        const subscribedFinal = yield* Deferred.make<void>();
        yield* Ref.set(subscribedRef, subscribedFinal);
        const waitFinalFiber = yield* service
          .waitForThread(scope, {
            threadId,
            runId,
            timeoutMs: 25_000,
            wakeOnInterimAfterPosition: 1,
            includeInterims: true,
            includeFinalMessage: true,
          })
          .pipe(Effect.forkChild);

        yield* Deferred.await(subscribedFinal);
        const oversizedReply = "A".repeat(70_000);
        yield* Ref.update(timelineRef, (items) => [
          ...items,
          {
            position: 2,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:final-2"),
            item: {
              id: TurnItemId.make("item:final-2"),
              type: "assistant_message" as const,
              messageId: MessageId.make("msg:final-2"),
              runId,
              status: "completed" as const,
              phase: "final_answer" as const,
              title: null,
              text: oversizedReply,
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:02.000Z"),
            },
          },
        ]);
        yield* Ref.update(runStateRef, (run) => ({
          ...run,
          status: "completed" as const,
          completedAt: DateTime.makeUnsafe("2026-12-06T00:00:02.000Z"),
        }));
        yield* Queue.offer(runEvents, {
          sequence: 2,
          event: { type: "run.updated", payload: { id: runId } },
        } as unknown as OrchestrationV2StoredEvent);

        const finalResult = yield* Fiber.join(waitFinalFiber);
        expect(finalResult.timedOut).toBe(false);
        expect(finalResult.wokeOnInterim).toBeUndefined();
        expect(finalResult.status).toBe("completed");
        expect(finalResult.nextPosition).toBe(2);
        expect(finalResult.finalMessage).toBeDefined();
        expect(finalResult.finalMessage?.textTruncated).toBe(true);
        expect(Buffer.byteLength(finalResult.finalMessage!.text, "utf8")).toBeLessThanOrEqual(
          65_536,
        );
        expect(finalResult.finalMessage?.nextTextOffset).toBe(
          finalResult.finalMessage?.text.length,
        );
      }).pipe(Effect.scoped, Effect.provide(NodeCrypto.layer)),
  );

  it.effect("server/discover advertises com.atum.work/fastpath extension capabilities", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const token = "fastpathDiscoverTokenWithoutDots";
        const scope: McpInvocationContext.McpInvocationScope = {
          environmentId,
          requestNamespace: "provider-session-discover",
          thread: {
            threadId,
            providerSessionId: "provider-session-discover",
            providerInstanceId: codexInstanceId,
          },
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const ProbeToolkit = Toolkit.make(
          Tool.make("probe", {
            description: "Probe.",
            success: Schema.Struct({ ok: Schema.Boolean }),
          }),
        );
        const layerServer = McpHttpServer.layerMcpTransport(
          McpHttpServer.toolkitRegistration(
            ProbeToolkit,
            McpToolAccess.toLayer(ProbeToolkit, {
              probe: McpToolAccess.reads(() => Effect.succeed({ ok: true })),
            }),
          ),
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (presented) =>
                Effect.succeed(
                  presented === token
                    ? (scope as McpInvocationContext.McpThreadInvocationScope)
                    : undefined,
                ),
            }),
          ),
        );
        yield* HttpRouter.serve(layerServer, {
          disableListenLog: true,
          disableLogger: true,
        }).pipe(Layer.build);
        const httpClient = (yield* HttpClient.HttpClient).pipe(
          HttpClient.mapRequest(HttpClientRequest.bearerToken(token)),
        );

        const response = yield* httpClient.post("/mcp", {
          headers: {
            accept: "application/json, text/event-stream",
            "mcp-method": "server/discover",
            "mcp-protocol-version": "2026-07-28",
          },
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"server/discover","params":{"_meta":{"io.modelcontextprotocol/protocolVersion":"2026-07-28","io.modelcontextprotocol/clientCapabilities":{},"io.modelcontextprotocol/clientInfo":{"name":"work-provider","version":"1.0.0"}}}}`,
            "application/json",
          ),
        });
        expect(response.status).toBe(200);
        const body = (yield* response.json) as {
          result: {
            capabilities?: {
              extensions?: Record<string, unknown>;
            };
          };
        };
        expect(
          body.result.capabilities?.extensions?.[McpHttpServer.WORK_FASTPATH_EXTENSION_ID],
        ).toEqual(McpHttpServer.WORK_FASTPATH_CAPABILITIES);
      }),
    ).pipe(Effect.provide(Layer.mergeAll(NodeHttpServer.layerTest, NodeServices.layer))),
  );
});
