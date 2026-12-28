import { NodeHttpServer } from "@effect/platform-node";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  CommandId,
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
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import { Tool, Toolkit } from "effect/ai";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import { layerAtumMcpClientAuthenticator } from "../atum/mcpOAuthConsentWrapper.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as McpLaunchReceipts from "../persistence/McpLaunchReceipts.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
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
import { wrapThreadManagementServiceForAtum } from "../atum/workThreadManagementWrapper.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as DocumentText from "../provider/DocumentText.ts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as Repositories from "../sourceControl/SourceControlRepositoryService.ts";
import * as McpHttpServer from "../atum/atumMcpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import { wrapOrchestratorMcpServiceForAtum } from "../atum/orchestratorMcpWrapper.ts";
import { layerAtumProjectHandlers } from "../atum/workThreadLaunchMcpHandler.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import { wrapEnvironmentAuthForAtum } from "../atum/environmentAuthWrapper.ts";
import {
  layerWithManagedServers,
  requireCloudBrowserRelayAttachment,
} from "../atum/managedMcpServers.ts";
import * as ThreadMcpServers from "./ThreadMcpServers.ts";
import { serializeForwardGrant, type ForwardGrant } from "./toolkits/atum/forwardAdmission.ts";
import * as ProjectHandlers from "./toolkits/project/handlers.ts";
import type { AtumMcpClientCaller, AtumMcpInvocationScope } from "../atum/mcpInvocationHelpers.ts";
import type {
  AtumOrchestratorMcpThreadSendInput,
  AtumOrchestratorMcpThreadSendResult,
  AtumOrchestratorMcpThreadWaitInput,
  AtumOrchestratorMcpThreadWaitResult,
} from "@t3tools/shared/atumOrchestratorMcp";
import type { OrchestratorMcpFailure } from "@t3tools/contracts";
import { AtumProjectToolkit as ProjectToolkit } from "../atum/mcpToolkitOverlay.ts";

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
  extra?: Partial<AtumMcpClientCaller>,
): AtumMcpInvocationScope => ({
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

const makeForwardGrant = (overrides: {
  readonly owner: string;
  readonly agent?: string;
  readonly mac?: string;
  readonly clientId?: string;
  readonly audience?: "owner_dm" | "owner_schedule";
}): ForwardGrant => ({
  clientId: overrides.clientId ?? "atum-dcr-client-1",
  binding: {
    owner: overrides.owner,
    agent: overrides.agent ?? "agent-1",
    generation: "gen-1",
    mac: overrides.mac ?? "mac-1",
    consent_revision: 1,
  },
  actor: overrides.owner,
  audience: overrides.audience ?? "owner_dm",
  expiresAt: Date.UTC(2027, 0, 1),
  enabled: true,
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
    readonly phase?: "commentary" | "partial_answer" | "final_answer";
    readonly title: string | null;
    readonly text: string;
    readonly updatedAt: DateTime.Utc;
  };
}

describe("Slice 4 fast-path MCP relay", () => {
  it.effect(
    "atomic t3_thread_send(ensureModelSelection) passes modelSelection in the send dispatch without TOCTOU and fails closed on mismatch",
    () =>
      Effect.gen(function* () {
        const currentModelRef = yield* Ref.make<ModelSelection>({
          instanceId: codexInstanceId,
          model: "gpt-5.4",
        });
        const forceMismatchedRunModelRef = yield* Ref.make<ModelSelection | undefined>(undefined);
        const dispatchedCommands = yield* Ref.make<Array<string>>([]);
        const sentDispatches = yield* Ref.make<
          Array<{
            readonly text: string;
            readonly mode: string;
            readonly modelSelection: ModelSelection | undefined;
          }>
        >([]);
        const activeRunRef = yield* Ref.make<OrchestrationV2Run | null>(null);

        const providers: ServerProvider[] = [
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
            lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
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

        const layer = wrapOrchestratorMcpServiceForAtum(OrchestratorMcpService.layer).pipe(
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
                Effect.gen(function* () {
                  const modelSelection = yield* Ref.get(currentModelRef);
                  const activeRun = yield* Ref.get(activeRunRef);
                  return {
                    thread: {
                      ...makeShell(modelSelection),
                      activeRunId: activeRun?.id ?? null,
                    },
                    runs: activeRun === null ? [] : [activeRun],
                  } as unknown as OrchestrationV2ThreadProjection;
                }),
              getThreadRecords: () =>
                Effect.gen(function* () {
                  const modelSelection = yield* Ref.get(currentModelRef);
                  const activeRun = yield* Ref.get(activeRunRef);
                  return {
                    thread: {
                      ...makeShell(modelSelection),
                      activeRunId: activeRun?.id ?? null,
                    },
                    runs: activeRun === null ? [] : [activeRun],
                  } as unknown as OrchestrationV2ThreadProjection;
                }),
              getThreadShell: () =>
                Effect.gen(function* () {
                  const modelSelection = yield* Ref.get(currentModelRef);
                  const activeRun = yield* Ref.get(activeRunRef);
                  return {
                    ...makeShell(modelSelection),
                    activeRunId: activeRun?.id ?? null,
                  } as unknown as OrchestrationV2ThreadShell;
                }),
              dispatch: (command) =>
                Effect.gen(function* () {
                  yield* Ref.update(dispatchedCommands, (list) => [...list, command.type]);
                  return { sequence: 1, storedEvents: [] };
                }),
              sendToThread: (input) =>
                Effect.gen(function* () {
                  yield* Ref.update(sentDispatches, (list) => [
                    ...list,
                    { text: input.text, mode: input.mode, modelSelection: input.modelSelection },
                  ]);
                  const activeRun = yield* Ref.get(activeRunRef);
                  // Mirror real Orchestrator steering: mode === "auto" | "steer" against an active run keeps the active run's model!
                  if (activeRun !== null && (input.mode === "auto" || input.mode === "steer")) {
                    return {
                      delivery: "steered",
                      run: activeRun,
                    } as unknown as ThreadManagementService.ThreadManagementSendResult;
                  }
                  const forcedMismatch = yield* Ref.get(forceMismatchedRunModelRef);
                  const committedModel =
                    forcedMismatch ?? input.modelSelection ?? (yield* Ref.get(currentModelRef));
                  if (
                    activeRun === null &&
                    forcedMismatch === undefined &&
                    input.modelSelection !== undefined
                  ) {
                    yield* Ref.set(currentModelRef, input.modelSelection);
                  }
                  return {
                    delivery: activeRun === null ? "started" : "queued",
                    run: {
                      id: RunId.make(activeRun === null ? "run:fastpath-1" : "run:fastpath-queued"),
                      status: activeRun === null ? "running" : "queued",
                      modelSelection: committedModel,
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

        // 1. P1-4: Atomic provider switch + send passes modelSelection directly in sendToThread (0 separate configure dispatch, no TOCTOU)
        const requestedClaude: ModelSelection = {
          instanceId: claudeInstanceId,
          model: "claude-opus-4-6",
          options: [{ id: "reasoningEffort", value: "high" }],
        };
        const sendAtum = (input: AtumOrchestratorMcpThreadSendInput) =>
          service.sendToThread(
            scope,
            input as Parameters<typeof service.sendToThread>[1],
          ) as Effect.Effect<AtumOrchestratorMcpThreadSendResult, OrchestratorMcpFailure>;
        const switched = yield* sendAtum({
          threadId,
          message: "Run on Claude Opus",
          ensureModelSelection: requestedClaude,
          returnNextPosition: true,
        });
        expect(switched.modelSelection).toEqual(requestedClaude);
        expect(switched.nextPosition).toBe(4);
        expect(yield* Ref.get(dispatchedCommands)).toEqual([]);
        expect(yield* Ref.get(sentDispatches)).toEqual([
          { text: "Run on Claude Opus", mode: "queue", modelSelection: requestedClaude },
        ]);

        const current = providers[1]!;
        const original = current.models[0]!;
        const lowOnly = createModelCapabilities({
          optionDescriptors: [
            {
              id: "reasoningEffort",
              label: "Reasoning",
              type: "select",
              role: "reasoning",
              options: [{ id: "low", label: "Low" }],
            },
          ],
        });
        for (const models of [
          [{ ...original, capabilities: lowOnly }],
          [{ ...original, capabilities: null }],
          [],
        ]) {
          providers[1] = { ...current, models };
          const refused = yield* sendAtum({
            threadId,
            message: "Stale atomic selection",
            ensureModelSelection: requestedClaude,
          }).pipe(Effect.flip);
          expect(refused.code).toBe("model_unavailable");
          const continued = yield* sendAtum({
            threadId,
            message: "Continue with the saved selection",
            mode: "queue",
          }).pipe(Effect.flip);
          expect(continued.code).toBe("model_unavailable");
          expect(yield* Ref.get(sentDispatches)).toHaveLength(1);
        }
        providers[1] = current;

        // 1b. R2 P1-4: With an active running turn on a different model, default mode ("auto") NEVER steers into the wrong model; it queues with exact requested model
        yield* Ref.set(activeRunRef, {
          id: RunId.make("run:active-codex"),
          status: "running",
          modelSelection: { instanceId: codexInstanceId, model: "gpt-5.4" },
        } as unknown as OrchestrationV2Run);
        const queuedOnActive = yield* sendAtum({
          threadId,
          message: "Queue on Claude while Codex runs",
          ensureModelSelection: requestedClaude,
        });
        expect(queuedOnActive.delivery).toBe("queued");
        expect(queuedOnActive.status).toBe("queued");
        expect(queuedOnActive.modelSelection).toEqual(requestedClaude);
        expect((yield* Ref.get(sentDispatches)).at(-1)).toEqual({
          text: "Queue on Claude while Codex runs",
          mode: "queue",
          modelSelection: requestedClaude,
        });

        // 1c. R2 P1-4: Explicit mode: "steer" with ensureModelSelection fails closed BEFORE dispatch (zero steering delivery)
        const dispatchesBeforeSteer = (yield* Ref.get(sentDispatches)).length;
        const steerRefused = yield* sendAtum({
          threadId,
          message: "Must never steer",
          mode: "steer",
          ensureModelSelection: requestedClaude,
        }).pipe(Effect.flip);
        expect(steerRefused.code).toBe("invalid_request");
        expect(yield* Ref.get(sentDispatches)).toHaveLength(dispatchesBeforeSteer);
        yield* Ref.set(activeRunRef, null);

        // 2. Fails closed on unadvertised model (no send dispatch)
        const unadvertised = yield* sendAtum({
          threadId,
          message: "Should never send",
          ensureModelSelection: {
            instanceId: claudeInstanceId,
            model: "claude-nonexistent-99",
          },
        }).pipe(Effect.flip);
        expect(unadvertised.code).toBe("model_unavailable");
        expect(yield* Ref.get(sentDispatches)).toHaveLength(dispatchesBeforeSteer);

        // 3. Fails closed on unknown provider instance
        const missingProvider = yield* sendAtum({
          threadId,
          message: "Should never send",
          ensureModelSelection: {
            instanceId: ProviderInstanceId.make("unknown-provider"),
            model: "any",
          },
        }).pipe(Effect.flip);
        expect(missingProvider.code).toBe("model_unavailable");
        expect(yield* Ref.get(sentDispatches)).toHaveLength(dispatchesBeforeSteer);

        // 4. P1-4: Fails closed when the dispatched run commits a different model than requested (never reports a lie)
        yield* Ref.set(forceMismatchedRunModelRef, {
          instanceId: codexInstanceId,
          model: "gpt-5.4",
        });
        const mismatch = yield* sendAtum({
          threadId,
          message: "Should fail if run diverged",
          ensureModelSelection: {
            instanceId: codexInstanceId,
            model: "gpt-5.3-codex",
          },
        }).pipe(Effect.flip);
        expect(mismatch.code).toBe("model_unavailable");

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
    "t3_thread_launch enforces real OAuth principal isolation, request fingerprint conflicts, post-expiry non-collision, and amortized cleanup",
    () =>
      Effect.gen(function* () {
        const launchCalls: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const createdShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
        const createdRuns = new Map<ThreadId, Array<OrchestrationV2Run>>();

        const authAndReceiptsLayer = Layer.mergeAll(
          layerAtumMcpClientAuthenticator,
          McpLaunchReceipts.layer,
        ).pipe(
          Layer.provideMerge(wrapEnvironmentAuthForAtum()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provideMerge(ServerSecretStore.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provide(
            Layer.mock(ServerEnvironment.ServerEnvironment)({
              getEnvironmentId: Effect.succeed(environmentId),
            }),
          ),
          Layer.provide(
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-fastpath-oauth-test-" }),
          ),
          Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
        );
        const runtime = yield* Layer.build(authAndReceiptsLayer);
        const envAuth = Context.get(runtime, EnvironmentAuth.EnvironmentAuth);
        const mcpAuth = Context.get(runtime, McpHttpServer.McpClientAuthenticator);
        const receipts = Context.get(runtime, McpLaunchReceipts.McpLaunchReceipts);

        const authenticateOAuthScope = (input: {
          readonly label: string;
          readonly peerLink?: boolean;
          readonly nativeGrant?: ForwardGrant;
        }) =>
          Effect.gen(function* () {
            const issued = yield* envAuth.issueMcpClientSession({
              label: input.label,
              access: "full-access",
              peerLink: input.peerLink === true,
              client: {
                deviceType: "bot",
                ...(input.nativeGrant === undefined
                  ? {}
                  : { nativeForwardConsent: serializeForwardGrant(input.nativeGrant) }),
              },
            });
            const authenticated = yield* mcpAuth.authenticate(
              HttpServerRequest.fromWeb(
                new Request("http://127.0.0.1:3773/mcp", {
                  headers: { authorization: `Bearer ${issued.token}` },
                }),
              ),
            );
            expect(authenticated).toBeDefined();
            const scope = authenticated! as AtumMcpInvocationScope;
            // Mirrors McpHttpServer's forward-consent admission of nativeForwardConsent -> nativeConsent.
            if (scope.client?.nativeForwardConsent !== undefined) {
              return {
                ...scope,
                client: {
                  ...scope.client,
                  nativeConsent: JSON.parse(scope.client.nativeForwardConsent) as ForwardGrant,
                },
              } satisfies AtumMcpInvocationScope;
            }
            return scope;
          });

        const makeLaunchDependencies = (scope: McpInvocationContext.McpInvocationScope) =>
          Layer.mergeAll(
            Layer.succeed(McpInvocationContext.McpInvocationContext, scope),
            Layer.succeed(McpLaunchReceipts.McpLaunchReceipts, receipts),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-fastpath-launch-test-" }),
            ServerSettings.layerTest(),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([
                makeProvider(codexInstanceId, "codex", [
                  { slug: "gpt-5.4", name: "GPT-5.4" },
                  { slug: "gpt-5.3-codex", name: "GPT-5.3 Codex" },
                ]),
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
                    linkOrigin: input.linkOrigin,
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

        const callLaunch = (
          scope: McpInvocationContext.McpInvocationScope,
          overrides: {
            readonly clientRequestId: string;
            readonly message?: string;
            readonly model?: string;
            readonly title?: string;
          },
        ) =>
          Effect.gen(function* () {
            const deps = makeLaunchDependencies(scope);
            const toolkit = yield* ProjectToolkit.pipe(
              Effect.provide(
                layerAtumProjectHandlers.pipe(Layer.provide(deps)),
              ),
            );
            const output = yield* toolkit
              .handle("t3_thread_launch", {
                projectId,
                title: overrides.title ?? "Cross-session test",
                message: overrides.message ?? "Start work once",
                modelSelection: {
                  instanceId: codexInstanceId,
                  model: overrides.model ?? "gpt-5.4",
                },
                clientRequestId: overrides.clientRequestId,
              })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            return output.at(-1)?.result as {
              readonly threadId: ThreadId;
              readonly runId: RunId | null;
              readonly status: string | null;
            };
          });

        // P1-2: Two distinct real OAuth sessions for the same verified native forward grant share launch idempotency
        const owner1Grant = makeForwardGrant({ owner: "owner-1", agent: "agent-1", mac: "mac-1" });
        const owner1SessionA = yield* authenticateOAuthScope({
          label: "Atum Relay",
          nativeGrant: owner1Grant,
        });
        const owner1SessionB = yield* authenticateOAuthScope({
          label: "Atum Relay",
          nativeGrant: owner1Grant,
        });
        expect(owner1SessionA.client?.sessionId).not.toBe(owner1SessionB.client?.sessionId);

        const first = yield* callLaunch(owner1SessionA, { clientRequestId: "req-launch-42" });
        const replay = yield* callLaunch(owner1SessionB, { clientRequestId: "req-launch-42" });
        expect(replay.threadId).toBe(first.threadId);
        expect(replay.runId).toBe(first.runId);
        expect(launchCalls).toHaveLength(1);

        // P1-3: While receipt is live, changing prompt OR model fails closed with explicit conflict error
        const promptConflict = yield* callLaunch(owner1SessionB, {
          clientRequestId: "req-launch-42",
          message: "Changed prompt text",
        });
        expect(promptConflict).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("different launch parameters"),
        });
        expect(launchCalls).toHaveLength(1);

        const modelConflict = yield* callLaunch(owner1SessionB, {
          clientRequestId: "req-launch-42",
          model: "gpt-5.3-codex",
        });
        expect(modelConflict).toMatchObject({
          code: "invalid_request",
          message: expect.stringContaining("different launch parameters"),
        });
        expect(launchCalls).toHaveLength(1);

        // P1-2: Different native owner (or agent) is strictly isolated
        const owner2Session = yield* authenticateOAuthScope({
          label: "Atum Relay",
          nativeGrant: makeForwardGrant({ owner: "owner-2", agent: "agent-1", mac: "mac-1" }),
        });
        const owner2Launch = yield* callLaunch(owner2Session, { clientRequestId: "req-launch-42" });
        expect(owner2Launch.threadId).not.toBe(first.threadId);
        expect(launchCalls).toHaveLength(2);

        // P1-2: Two distinct ordinary OAuth clients (no nativeConsent) NEVER share environmentId
        const ordinaryA = yield* authenticateOAuthScope({ label: "Ordinary Client" });
        const ordinaryB = yield* authenticateOAuthScope({ label: "Ordinary Client" });
        const ordinaryLaunchA = yield* callLaunch(ordinaryA, {
          clientRequestId: "shared-ordinary-key",
        });
        const ordinaryLaunchB = yield* callLaunch(ordinaryB, {
          clientRequestId: "shared-ordinary-key",
        });
        expect(ordinaryLaunchA.threadId).not.toBe(ordinaryLaunchB.threadId);
        expect(launchCalls).toHaveLength(4);

        // P1-2: Two distinct peer links sharing the exact same display label NEVER share receipts
        const peerA = yield* authenticateOAuthScope({ label: "MacBook Pro", peerLink: true });
        const peerB = yield* authenticateOAuthScope({ label: "MacBook Pro", peerLink: true });
        const peerLaunchA = yield* callLaunch(peerA, { clientRequestId: "shared-peer-key" });
        const peerLaunchB = yield* callLaunch(peerB, { clientRequestId: "shared-peer-key" });
        expect(peerLaunchA.threadId).not.toBe(peerLaunchB.threadId);
        expect(launchCalls).toHaveLength(6);

        // R2 P1-2: Retrying on the same peer link with a freshly constructed linkOrigin object replays without re-launching
        const peerAFresh: McpInvocationContext.McpInvocationScope = {
          ...peerA,
          client: peerA.client === undefined ? undefined : { ...peerA.client },
        };
        const peerRetryA = yield* callLaunch(peerAFresh, { clientRequestId: "shared-peer-key" });
        expect(peerRetryA.threadId).toBe(peerLaunchA.threadId);
        expect(peerRetryA.runId).toBe(peerLaunchA.runId);
        expect(launchCalls).toHaveLength(6);

        // R2 P1-2: Mismatched linkOrigin on the target thread fails closed and NEVER falls through to launch processing
        const originalPeerShell = createdShells.get(peerLaunchA.threadId)!;
        createdShells.set(peerLaunchA.threadId, {
          ...originalPeerShell,
          linkOrigin: {
            sessionId: "peer-session-mismatch",
            label: "Other Mac",
            access: "full-access",
          },
        } as unknown as OrchestrationV2ThreadShell);
        const mismatchedOriginReplay = yield* callLaunch(peerAFresh, {
          clientRequestId: "shared-peer-key",
        });
        expect(mismatchedOriginReplay).toMatchObject({
          code: "invalid_request",
          message: "A launch retry must use the original link origin.",
        });
        expect(launchCalls).toHaveLength(6);
        createdShells.set(peerLaunchA.threadId, originalPeerShell);

        // P2: Amortized cleanup does NOT run a global expired-row DELETE on every write within the prune interval
        const baseNowMs = yield* Clock.currentTimeMillis;
        yield* receipts.claim({
          principalScope: "p2-stale-principal",
          clientRequestId: "p2-stale-key",
          requestFingerprint: "fp-stale",
          commandId: CommandId.make("cmd:p2-stale"),
          threadId: ThreadId.make("thread:p2-stale"),
          messageId: MessageId.make("msg:p2-stale"),
          projectId,
          nowMs: baseNowMs,
          ttlMs: 1_000,
        });
        // 5 seconds later (< 15 min throttle interval), another principal claims a receipt
        yield* receipts.claim({
          principalScope: "p2-other-principal",
          clientRequestId: "p2-other-key",
          requestFingerprint: "fp-other",
          commandId: CommandId.make("cmd:p2-other"),
          threadId: ThreadId.make("thread:p2-other"),
          messageId: MessageId.make("msg:p2-other"),
          projectId,
          nowMs: baseNowMs + 5_000,
        });
        // Re-claiming the specific expired PK row evicts only that PK row and succeeds cleanly
        const reclaimed = yield* receipts.claim({
          principalScope: "p2-stale-principal",
          clientRequestId: "p2-stale-key",
          requestFingerprint: "fp-fresh",
          commandId: CommandId.make("cmd:p2-fresh"),
          threadId: ThreadId.make("thread:p2-fresh"),
          messageId: MessageId.make("msg:p2-fresh"),
          projectId,
          nowMs: baseNowMs + 5_000,
        });
        expect(reclaimed.claimed).toBe(true);
        expect(reclaimed.receipt.threadId).toBe(ThreadId.make("thread:p2-fresh"));

        // P1-3: After 24h TTL expires, re-using the same clientRequestId MUST NOT replay the expired thread
        yield* TestClock.adjust(Duration.hours(25));
        const afterExpiry = yield* callLaunch(owner1SessionB, {
          clientRequestId: "req-launch-42",
        });
        expect(afterExpiry.threadId).not.toBe(first.threadId);
        expect(afterExpiry.runId).not.toBe(first.runId);
        expect(launchCalls).toHaveLength(7);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "interruption right after native launch commit preserves receipt, persists runId uninterruptibly, and replays with zero duplicate runs",
    () =>
      Effect.gen(function* () {
        const launchCalls: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const createdShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
        const createdRuns = new Map<ThreadId, Array<OrchestrationV2Run>>();

        const sqliteRuntime = yield* Layer.build(
          McpLaunchReceipts.layer.pipe(
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(NodeServices.layer),
          ),
        );
        const realReceipts = Context.get(sqliteRuntime, McpLaunchReceipts.McpLaunchReceipts);

        const recordEnteredA = yield* Deferred.make<void>();
        const allowRecordFinishA = yield* Deferred.make<void>();
        const committedBeforeInterruptB = yield* Deferred.make<void>();
        const pauseInLaunchB = yield* Ref.make(false);
        const interceptRecordA = yield* Ref.make(true);

        const wrappedReceipts: McpLaunchReceipts.McpLaunchReceipts["Service"] = {
          ...realReceipts,
          recordRun: (input) =>
            Effect.gen(function* () {
              if (yield* Ref.get(interceptRecordA)) {
                yield* Deferred.succeed(recordEnteredA, undefined);
                yield* Deferred.await(allowRecordFinishA);
              }
              yield* realReceipts.recordRun(input);
            }),
        };

        const grant = makeForwardGrant({
          owner: "owner-interrupt",
          agent: "agent-1",
          mac: "mac-1",
        });
        const principalScope = `native:${JSON.stringify([grant.audience, grant.binding.owner, grant.binding.agent, grant.binding.generation, grant.binding.mac, grant.clientId])}`;
        const makeDeps = (sessionId: string) =>
          Layer.mergeAll(
            Layer.succeed(
              McpInvocationContext.McpInvocationContext,
              clientScope(sessionId, { nativeConsent: grant }),
            ),
            Layer.succeed(McpLaunchReceipts.McpLaunchReceipts, wrappedReceipts),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-fastpath-interrupt-test-" }),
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
                Effect.gen(function* () {
                  launchCalls.push(input);
                  const runId = RunId.make(`run:interrupt-${launchCalls.length}`);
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
                  if (yield* Ref.get(pauseInLaunchB)) {
                    yield* Deferred.succeed(committedBeforeInterruptB, undefined);
                    return yield* Effect.never;
                  }
                  return {
                    projection: { thread: shell, runs: [run] },
                    sequence: 1,
                    storedEvents: [],
                  } as unknown as ThreadLaunchService.ThreadLaunchResult;
                }),
            }),
            NodeCrypto.layer,
          ).pipe(Layer.provideMerge(NodeServices.layer));

        const runLaunch = (sessionId: string, clientRequestId: string) =>
          Effect.gen(function* () {
            const deps = makeDeps(sessionId);
            const toolkit = yield* ProjectToolkit.pipe(
              Effect.provide(
                layerAtumProjectHandlers.pipe(Layer.provide(deps)),
              ),
            );
            const output = yield* toolkit
              .handle("t3_thread_launch", {
                projectId,
                title: "Interrupt resilience test",
                message: "Run exactly once",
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

        // Subcase A: Caller disconnects right after native commit while recordRun is executing -> recordRun finishes uninterruptibly!
        const fiberA = yield* runLaunch("oauth-int-a1", "req-interrupt-a").pipe(Effect.forkChild);
        yield* Deferred.await(recordEnteredA);
        const interruptFiberA = yield* Fiber.interrupt(fiberA).pipe(Effect.forkChild);
        yield* Deferred.succeed(allowRecordFinishA, undefined);
        yield* Fiber.join(interruptFiberA);

        const persistedA = yield* realReceipts.get({
          principalScope,
          clientRequestId: "req-interrupt-a",
          nowMs: yield* Clock.currentTimeMillis,
        });
        expect(Option.isSome(persistedA)).toBe(true);
        expect(Option.getOrThrow(persistedA).runId).toBe(RunId.make("run:interrupt-1"));

        yield* Ref.set(interceptRecordA, false);
        const retryA = yield* runLaunch("oauth-int-a2", "req-interrupt-a");
        expect(retryA.threadId).toBe(Option.getOrThrow(persistedA).threadId);
        expect(retryA.runId).toBe(RunId.make("run:interrupt-1"));
        expect(launchCalls).toHaveLength(1);

        // Subcase B: Caller disconnects after native commit before launch even returns (receipt still has run_id = NULL) -> receipt is kept and retry reconciles with 0 duplicate runs!
        yield* Ref.set(pauseInLaunchB, true);
        const fiberB = yield* runLaunch("oauth-int-b1", "req-interrupt-b").pipe(Effect.forkChild);
        yield* Deferred.await(committedBeforeInterruptB);
        yield* Fiber.interrupt(fiberB);

        const persistedBeforeRetryB = yield* realReceipts.get({
          principalScope,
          clientRequestId: "req-interrupt-b",
          nowMs: yield* Clock.currentTimeMillis,
        });
        expect(Option.isSome(persistedBeforeRetryB)).toBe(true);
        expect(Option.getOrThrow(persistedBeforeRetryB).runId).toBeNull();

        yield* Ref.set(pauseInLaunchB, false);
        const retryB = yield* runLaunch("oauth-int-b2", "req-interrupt-b");
        expect(retryB.threadId).toBe(Option.getOrThrow(persistedBeforeRetryB).threadId);
        expect(retryB.runId).toBe(RunId.make("run:interrupt-2"));
        expect(launchCalls).toHaveLength(2);

        // Verify replay backfilled run_id on the SQLite receipt
        const persistedAfterRetryB = yield* realReceipts.get({
          principalScope,
          clientRequestId: "req-interrupt-b",
          nowMs: yield* Clock.currentTimeMillis,
        });
        expect(Option.getOrThrow(persistedAfterRetryB).runId).toBe(RunId.make("run:interrupt-2"));
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect.each([
    { instanceId: codexInstanceId, driver: "codex", model: "gpt-5.4" },
    {
      instanceId: ProviderInstanceId.make("antigravity"),
      driver: "antigravity",
      model: "gemini-test-low",
    },
  ] as const)(
    "cancelled $driver cloud-browser launch re-registers atum-agent-tools on replay without duplicate runs",
    ({ instanceId, driver, model }) =>
      Effect.gen(function* () {
        const launchCalls: Array<ThreadLaunchService.ThreadLaunchInput> = [];
        const createdShells = new Map<ThreadId, OrchestrationV2ThreadShell>();
        const createdRuns = new Map<ThreadId, Array<OrchestrationV2Run>>();
        const committedGate = yield* Deferred.make<void>();
        const pauseInLaunch = yield* Ref.make(true);

        const sqliteRuntime = yield* Layer.build(
          McpLaunchReceipts.layer.pipe(
            Layer.provideMerge(SqlitePersistence.layerMemory),
            Layer.provideMerge(NodeServices.layer),
          ),
        );
        const realReceipts = Context.get(sqliteRuntime, McpLaunchReceipts.McpLaunchReceipts);

        const relayOrigin = "https://relay.example";
        const relayRuntime1 = yield* Layer.build(ThreadMcpServers.layer(new Set([relayOrigin])));
        const realThreadMcp1 = Context.get(relayRuntime1, ThreadMcpServers.ThreadMcpServers);

        const grant = makeForwardGrant({
          owner: "owner-cloud-browser",
          agent: "agent-cb",
          mac: "mac-cb",
        });
        const makeCloudBrowserScope = (
          sessionId: string,
          overrideGrant: ForwardGrant = grant,
        ): AtumMcpInvocationScope => ({
          ...clientScope(sessionId, { nativeConsent: overrideGrant }),
          threadMcpAuthorization: new Map([["ref-s2", Redacted.make("Bearer s2-token")]]),
        });

        const makeDeps = (
          sessionId: string,
          threadMcp: ThreadMcpServers.ThreadMcpServers["Service"],
          overrideGrant: ForwardGrant = grant,
        ) =>
          Layer.mergeAll(
            Layer.succeed(
              McpInvocationContext.McpInvocationContext,
              makeCloudBrowserScope(sessionId, overrideGrant),
            ),
            Layer.succeed(McpLaunchReceipts.McpLaunchReceipts, realReceipts),
            Layer.succeed(ThreadMcpServers.ThreadMcpServers, threadMcp),
            ServerConfig.layerTest(process.cwd(), { prefix: "t3-fastpath-cb-test-" }),
            ServerSettings.layerTest(),
            Layer.mock(ProviderRegistry.ProviderRegistry)({
              getProviders: Effect.succeed([
                makeProvider(instanceId, driver, [{ slug: model, name: model }]),
              ]),
              refreshWorkspaceSnapshot: () => Effect.succeed([]),
            }),
            Layer.mock(ProjectService.ProjectService)({
              getById: () => Effect.succeedSome(makeProject()),
            }),
            Layer.mock(ProjectCloneTracker.ProjectCloneTracker)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/tmp/named-projects",
              ensureScratchProject: Effect.succeed({
                projectId,
                workspaceRoot: "/tmp/scratch-cb",
              }),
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
                Effect.gen(function* () {
                  launchCalls.push(input);
                  const runId = RunId.make(`run:cb-${launchCalls.length}`);
                  const shell = {
                    id: input.threadId!,
                    projectId: input.projectId,
                    title: input.title,
                    providerInstanceId: input.modelSelection.instanceId,
                    modelSelection: input.modelSelection,
                    runtimeMode: input.runtimeMode,
                    interactionMode: input.interactionMode,
                    cloudBrowserRelay: (input as { readonly cloudBrowserRelay?: true })
                      .cloudBrowserRelay,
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
                  if (yield* Ref.get(pauseInLaunch)) {
                    yield* Deferred.succeed(committedGate, undefined);
                    return yield* Effect.never;
                  }
                  return {
                    projection: { thread: shell, runs: [run] },
                    sequence: 1,
                    storedEvents: [],
                  } as unknown as ThreadLaunchService.ThreadLaunchResult;
                }),
            }),
            NodeCrypto.layer,
          ).pipe(Layer.provideMerge(NodeServices.layer));

        const launchCloudBrowser = (
          sessionId: string,
          threadMcp: ThreadMcpServers.ThreadMcpServers["Service"],
          overrideGrant: ForwardGrant = grant,
        ) =>
          Effect.gen(function* () {
            const deps = makeDeps(sessionId, threadMcp, overrideGrant);
            const toolkit = yield* ProjectToolkit.pipe(
              Effect.provide(
                layerAtumProjectHandlers.pipe(Layer.provide(deps)),
              ),
            );
            const output = yield* toolkit
              .handle("t3_thread_launch", {
                scratch: true,
                hidden: true,
                cloudBrowserRelay: true,
                title: "Cloud browser task",
                message: "Open page",
                modelSelection: { instanceId, model },
                mcpServers: [
                  {
                    name: ThreadMcpServers.ATUM_AGENT_TOOLS_NAME,
                    url: `${relayOrigin}/a/agent-cb/mcp`,
                    headersRef: "ref-s2",
                  },
                ],
                clientRequestId: "req-cb-cancel-1",
              })
              .pipe(Stream.unwrap, Stream.runCollect, Effect.provide(deps));
            return output.at(-1)?.result as {
              readonly threadId: ThreadId;
              readonly runId: RunId | null;
              readonly status: string | null;
            };
          });

        // 1. Start cloud-browser launch, then cancel/interrupt right after native launch commits
        const firstFiber = yield* launchCloudBrowser("oauth-cb-1", realThreadMcp1).pipe(
          Effect.forkChild,
        );
        yield* Deferred.await(committedGate);
        yield* Fiber.interrupt(firstFiber);

        expect(launchCalls).toHaveLength(1);
        expect(launchCalls[0]).toMatchObject({
          cloudBrowserRelay: true,
          modelSelection: { instanceId, model },
        });
        const committedThreadId = launchCalls[0]!.threadId!;
        // aroundDispatch must NOT roll back atum-agent-tools on interruption after commit
        const attachedAfterCancel = yield* realThreadMcp1.read(committedThreadId);
        expect(attachedAfterCancel).toHaveLength(1);
        expect(attachedAfterCancel[0]?.name).toBe(ThreadMcpServers.ATUM_AGENT_TOOLS_NAME);
        expect(attachedAfterCancel[0]?.cloudBrowserRelay).toBe(true);

        // 2. Retry on a renewed OAuth session returns exact original (threadId, runId) with atum-agent-tools intact and 0 duplicate runs
        yield* Ref.set(pauseInLaunch, false);
        const replayed = yield* launchCloudBrowser("oauth-cb-2", realThreadMcp1);
        expect(replayed.threadId).toBe(committedThreadId);
        expect(replayed.runId).toBe(RunId.make("run:cb-1"));
        expect(launchCalls).toHaveLength(1);
        const attachedAfterReplay = yield* realThreadMcp1.read(committedThreadId);
        expect(attachedAfterReplay).toHaveLength(1);
        expect(attachedAfterReplay[0]?.name).toBe(ThreadMcpServers.ATUM_AGENT_TOOLS_NAME);
        expect(attachedAfterReplay[0]?.cloudBrowserRelay).toBe(true);

        // 3. Even against a fresh ThreadMcpServers instance (simulating cold restart / cleared attachment map), replay re-registers atum-agent-tools before returning
        const relayRuntime2 = yield* Layer.build(ThreadMcpServers.layer(new Set([relayOrigin])));
        const freshThreadMcp = Context.get(relayRuntime2, ThreadMcpServers.ThreadMcpServers);
        const providerMcp = yield* McpProviderSessions.McpProviderSessions.pipe(
          Effect.provide(layerWithManagedServers(Effect.succeed([]), freshThreadMcp.read)),
        );
        const requireAttachment = requireCloudBrowserRelayAttachment(
          providerMcp,
          committedThreadId,
        );
        const missing = yield* requireAttachment.pipe(Effect.flip);
        expect(missing.code).toBe("thread_mcp_cloud_browser_required");

        const replayedAfterRestart = yield* launchCloudBrowser("oauth-cb-3", freshThreadMcp);
        expect(replayedAfterRestart.threadId).toBe(committedThreadId);
        expect(replayedAfterRestart.runId).toBe(RunId.make("run:cb-1"));
        expect(launchCalls).toHaveLength(1);
        expect(yield* requireAttachment).toMatchObject({
          name: ThreadMcpServers.ATUM_AGENT_TOOLS_NAME,
          cloudBrowserRelay: true,
        });

        // 4. R4 P1: A renewed OAuth session with a bumped binding.generation MUST NOT update an existing gen-1 registration or replay gen-1's receipt after restart
        const bumpedGenGrant: ForwardGrant = {
          ...grant,
          binding: { ...grant.binding, generation: "gen-2" },
        };
        const liveUpdateDenied = yield* realThreadMcp1
          .around(
            {
              scope: makeCloudBrowserScope("oauth-cb-gen2-live", bumpedGenGrant),
              threadId: committedThreadId,
              commandId: CommandId.make("cmd:gen2-update"),
              cloudBrowserRelay: true,
              servers: [
                {
                  name: ThreadMcpServers.ATUM_AGENT_TOOLS_NAME,
                  url: `${relayOrigin}/a/agent-cb/mcp`,
                  headersRef: "ref-s2",
                },
              ],
            },
            Effect.succeed("should-not-run"),
          )
          .pipe(Effect.flip);
        expect(liveUpdateDenied.code).toBe("thread_mcp_attachment_denied");

        const relayRuntime3 = yield* Layer.build(ThreadMcpServers.layer(new Set([relayOrigin])));
        const restartThreadMcp = Context.get(relayRuntime3, ThreadMcpServers.ThreadMcpServers);
        const bumpedGenLaunch = yield* launchCloudBrowser(
          "oauth-cb-gen2-restart",
          restartThreadMcp,
          bumpedGenGrant,
        );
        // Must NEVER replay or attach to gen-1's thread; gets its own isolated thread instead
        expect(bumpedGenLaunch.threadId).not.toBe(committedThreadId);
        expect(yield* restartThreadMcp.read(committedThreadId)).toHaveLength(0);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "t3_thread_wait enforces inline timeout budget, scans past >16 non-matching rows, isolates multi-run final replies, and distinguishes commentary vs final_answer",
    () =>
      Effect.gen(function* () {
        const oldRunId = RunId.make("run:wait-old-1");
        const activeRunId = RunId.make("run:wait-active-2");
        const turnItemEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const runEvents = yield* Queue.unbounded<OrchestrationV2StoredEvent>();
        const seenWaitTimeouts = yield* Ref.make<Array<number>>([]);

        const runsRef = yield* Ref.make<ReadonlyArray<OrchestrationV2Run>>([
          {
            id: oldRunId,
            ordinal: 1,
            status: "completed",
            providerInstanceId: codexInstanceId,
            model: "gpt-5.4",
            requestedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
            startedAt: DateTime.makeUnsafe("2026-12-06T00:00:00.000Z"),
            completedAt: DateTime.makeUnsafe("2026-12-06T00:00:01.000Z"),
          } as unknown as OrchestrationV2Run,
          {
            id: activeRunId,
            ordinal: 2,
            status: "running",
            providerInstanceId: codexInstanceId,
            model: "gpt-5.4",
            requestedAt: DateTime.makeUnsafe("2026-12-06T00:00:02.000Z"),
            startedAt: DateTime.makeUnsafe("2026-12-06T00:00:02.000Z"),
            completedAt: null,
          } as unknown as OrchestrationV2Run,
        ]);

        // Seed 1 old-run final answer + 20 non-matching rows (positions 1..20) to prove >16 cursor pagination
        const initialRows: Array<SyntheticTimelineRow> = [
          {
            position: 0,
            visibility: "local",
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:old-final-0"),
            item: {
              id: TurnItemId.make("item:old-final-0"),
              type: "assistant_message",
              messageId: MessageId.make("msg:old-final-0"),
              runId: oldRunId,
              status: "completed",
              phase: "final_answer",
              title: null,
              text: "Old answer from run 1 (must never leak into run 2)",
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:01.000Z"),
            },
          },
          ...Array.from({ length: 20 }, (_, idx): SyntheticTimelineRow => {
            const pos = idx + 1;
            const isOldRunItem = idx % 2 === 0;
            return {
              position: pos,
              visibility: "local",
              sourceThreadId: threadId,
              sourceItemId: TurnItemId.make(`item:noise-${pos}`),
              item: {
                id: TurnItemId.make(`item:noise-${pos}`),
                type: isOldRunItem ? "assistant_message" : "user_message",
                messageId: MessageId.make(`msg:noise-${pos}`),
                runId: isOldRunItem ? oldRunId : activeRunId,
                status: "completed",
                ...(isOldRunItem ? { phase: "commentary" as const } : {}),
                title: null,
                text: `Noise row ${pos}`,
                updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:02.000Z"),
              },
            };
          }),
        ];
        const timelineRef = yield* Ref.make<ReadonlyArray<SyntheticTimelineRow>>(initialRows);

        const shell = {
          id: threadId,
          projectId,
          title: "Wait Thread",
          lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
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
              Ref.get(runsRef),
              (runs) =>
                ({
                  thread: shell,
                  runs,
                  messages: [],
                  runtimeRequests: [],
                }) as unknown as OrchestrationV2ThreadProjection,
            ),
          restartContinuationPending: () => Effect.succeed(false),
          getTimelinePage: (_id, options) =>
            Effect.map(Ref.get(timelineRef), (items) => {
              const limit = options.limit ?? 64;
              if (options.afterPosition !== undefined) {
                const after = items.filter((row) => row.position > options.afterPosition!);
                const slice = after.slice(0, limit);
                return {
                  items: slice,
                  totalItems: items.length,
                  hasMore: after.length > slice.length,
                  hasEarlier: items.some((row) => row.position <= options.afterPosition!),
                } as unknown as Effect.Success<
                  ReturnType<Orchestrator.OrchestratorV2["Service"]["getTimelinePage"]>
                >;
              }
              const beforePos = options.beforePosition ?? Number.POSITIVE_INFINITY;
              const before = items.filter((row) => row.position < beforePos);
              const slice = before.slice(-limit);
              return {
                items: slice,
                totalItems: items.length,
                hasMore: items.some((row) => row.position >= beforePos),
                hasEarlier: before.length > slice.length,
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

        const baseThreadManagementLayer = wrapThreadManagementServiceForAtum(
          ThreadManagementService.layer.pipe(
            Layer.provide(orchestratorLayer),
            Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
            Layer.provide(
              CommandReceiptStore.layer.pipe(
                Layer.provide(SqlitePersistence.layerMemory),
                Layer.provide(NodeServices.layer),
              ),
            ),
            Layer.provide(ServerSettings.layerTest()),
          ),
        ).pipe(Layer.provide(orchestratorLayer));
        const spyThreadManagementLayer = Layer.effect(
          ThreadManagementService.ThreadManagementService,
          Effect.gen(function* () {
            const inner = yield* ThreadManagementService.ThreadManagementService;
            return {
              ...inner,
              waitForThread: (input) =>
                Ref.update(seenWaitTimeouts, (list) => [...list, input.timeoutMs]).pipe(
                  Effect.andThen(inner.waitForThread(input)),
                ),
            };
          }),
        ).pipe(Layer.provide(baseThreadManagementLayer));

        const mcpLayer = wrapOrchestratorMcpServiceForAtum(OrchestratorMcpService.layer).pipe(
          Layer.provide(spyThreadManagementLayer),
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

        // P1-5a: Over-budget timeoutMs (45_000) is clamped to 25_000 for inline wait; wait scans past 20 non-matching rows!
        const waitAtum = (input: AtumOrchestratorMcpThreadWaitInput) =>
          service.waitForThread(
            scope,
            input as Parameters<typeof service.waitForThread>[1],
          ) as Effect.Effect<AtumOrchestratorMcpThreadWaitResult, OrchestratorMcpFailure>;
        const waitInterimFiber = yield* waitAtum({
          threadId,
          runId: activeRunId,
          timeoutMs: 45_000,
          wakeOnInterimAfterPosition: 0,
          includeInterims: true,
          includeFinalMessage: true,
        }).pipe(Effect.forkChild);

        yield* Deferred.await(yield* Ref.get(subscribedRef));

        const emitAt = yield* Clock.currentTimeMillis;
        yield* Ref.update(timelineRef, (items) => [
          ...items,
          {
            position: 21,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:commentary-21"),
            item: {
              id: TurnItemId.make("item:commentary-21"),
              type: "assistant_message" as const,
              messageId: MessageId.make("msg:commentary-21"),
              runId: activeRunId,
              status: "completed" as const,
              phase: "commentary" as const,
              title: null,
              text: "Found qualifying update past 20 non-matching rows",
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:03.000Z"),
            },
          },
        ]);
        yield* Queue.offer(turnItemEvents, {
          sequence: 1,
          event: { type: "turn-item.updated", payload: { id: "item:commentary-21" } },
        } as unknown as OrchestrationV2StoredEvent);

        const interimResult = yield* Fiber.join(waitInterimFiber);
        expect((yield* Clock.currentTimeMillis) - emitAt).toBe(0);
        expect((yield* Ref.get(seenWaitTimeouts))[0]).toBe(25_000);
        expect(interimResult.timedOut).toBe(false);
        expect(interimResult.wokeOnInterim).toBe(true);
        expect(interimResult.status).toBe("running");
        expect(interimResult.nextPosition).toBe(21);
        expect(interimResult.interims).toHaveLength(1);
        expect(interimResult.interims?.[0]?.text).toBe(
          "Found qualifying update past 20 non-matching rows",
        );
        expect(interimResult.finalMessage).toBeUndefined();

        // P1-5b: If run-2 finishes with ONLY commentary (no final_answer), finalMessage MUST be null (never commentary and never run-1's answer!)
        yield* Ref.update(runsRef, (runs) =>
          runs.map((run) =>
            run.id === activeRunId
              ? {
                  ...run,
                  status: "completed" as const,
                  completedAt: DateTime.makeUnsafe("2026-12-06T00:00:04.000Z"),
                }
              : run,
          ),
        );
        const commentaryOnlyResult = yield* waitAtum({
          threadId,
          runId: activeRunId,
          includeFinalMessage: true,
        });
        expect((yield* Ref.get(seenWaitTimeouts))[1]).toBe(20_000);
        expect(commentaryOnlyResult.status).toBe("completed");
        expect(commentaryOnlyResult.finalMessage).toBeNull();

        // P1-5c: Once run-2 has a final_answer (even followed by a later commentary item), finalMessage returns run-2's final_answer (truncated to <= 64 KB UTF-8)
        const oversizedReply = "A".repeat(70_000);
        yield* Ref.update(timelineRef, (items) => [
          ...items,
          {
            position: 22,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:final-22"),
            item: {
              id: TurnItemId.make("item:final-22"),
              type: "assistant_message" as const,
              messageId: MessageId.make("msg:final-22"),
              runId: activeRunId,
              status: "completed" as const,
              phase: "final_answer" as const,
              title: null,
              text: oversizedReply,
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:05.000Z"),
            },
          },
          {
            position: 23,
            visibility: "local" as const,
            sourceThreadId: threadId,
            sourceItemId: TurnItemId.make("item:trailing-commentary-23"),
            item: {
              id: TurnItemId.make("item:trailing-commentary-23"),
              type: "assistant_message" as const,
              messageId: MessageId.make("msg:trailing-commentary-23"),
              runId: activeRunId,
              status: "completed" as const,
              phase: "commentary" as const,
              title: null,
              text: "Trailing commentary should not shadow final_answer",
              updatedAt: DateTime.makeUnsafe("2026-12-06T00:00:06.000Z"),
            },
          },
        ]);
        const finalResult = yield* waitAtum({
          threadId,
          runId: activeRunId,
          includeFinalMessage: true,
        });
        expect(finalResult.timedOut).toBe(false);
        expect(finalResult.status).toBe("completed");
        expect(finalResult.finalMessage?.runId).toBe(activeRunId);
        expect(finalResult.finalMessage?.position).toBe(22);
        expect(finalResult.finalMessage?.textTruncated).toBe(true);
        expect(Buffer.byteLength(finalResult.finalMessage!.text, "utf8")).toBeLessThanOrEqual(
          65_536,
        );
        expect(finalResult.finalMessage?.nextTextOffset).toBe(
          finalResult.finalMessage?.text.length,
        );

        // A failed provider may already have closed its streamed message without a phase.
        yield* Ref.update(runsRef, (runs) =>
          runs.map((run) => (run.id === activeRunId ? { ...run, status: "failed" as const } : run)),
        );
        yield* Ref.update(timelineRef, (items) =>
          items
            .filter((row) => row.position === 22)
            .map(({ item: { phase: _phase, ...item }, ...row }) => ({
              ...row,
              item: {
                ...item,
                text: "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.",
              },
            })),
        );
        const failed = yield* waitAtum({
          threadId,
          runId: activeRunId,
          includeFinalMessage: true,
        });
        expect(failed.status).toBe("failed");
        expect(failed.finalMessage).toBeNull();
        expect(failed.nextPosition).toBe(22);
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
