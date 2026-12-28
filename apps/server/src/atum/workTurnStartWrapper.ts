import {
  type OrchestrationV2DomainEvent,
  type OrchestrationV2TurnItem,
  TurnItemId,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderTurnStartService from "../orchestration-v2/ProviderTurnStartService.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import { unavailableSelection, withWorkspaceModels } from "../provider/advertisedSelection.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ProviderUsageAnalytics from "../telemetry/ProviderUsageAnalytics.ts";
import {
  AtumPendingSessionFlagsRef,
  type AtumPendingSessionFlags,
} from "./workOrchestrationContext.ts";
import { AtumPendingRunStart, RESUME_PROMPT } from "./workRunExecutionWrapper.ts";

export { AtumPendingSessionFlagsRef, type AtumPendingSessionFlags };

// The stock delivery closure reconstructs a prompt after startRootRun. Preserve the inline
// handoff prefix and replace only the replayed request at the final session boundary.
export const withPortableResumeSessions = <E, R>(
  sessions: Layer.Layer<ProviderSessionManager.ProviderSessionManagerV2, E, R>,
) => Layer.effect(
  ProviderSessionManager.ProviderSessionManagerV2,
  Effect.gen(function* () {
    const base = yield* ProviderSessionManager.ProviderSessionManagerV2;
    return ProviderSessionManager.ProviderSessionManagerV2.of({
      ...base,
      open: Effect.fn("AtumPortableResume.open")(function* (input) {
        const session = yield* base.open(input);
        if (!(yield* AtumPendingRunStart)?.portableResume) return session;
        return {
          ...session,
          startTurn: (turn) => session.startTurn({
            ...turn,
            message: {
              ...turn.message,
              text: turn.message.text.slice(0, turn.inlineContextLength ?? 0) + RESUME_PROMPT,
            },
          }),
        };
      }),
    });
  }),
).pipe(Layer.provide(sessions));

/**
 * Wraps upstream `ProviderTurnStartService.layer` with:
 * - hidden / `work-learning-*` MCP model availability pre-check against published provider catalog,
 * - forwarding `unattended` and `cloudBrowserRelay` session flags into `ProviderSessionManager`,
 * - forwarding `activePanelContext` and cross-provider `portableResume` into `workRunExecutionWrapper`.
 */
export const wrapProviderTurnStartForAtum = <E, R>(
  baseLayer: Layer.Layer<ProviderTurnStartService.ProviderTurnStartServiceV2, E, R>,
) =>
  Layer.effect(
    ProviderTurnStartService.ProviderTurnStartServiceV2,
    Effect.gen(function* () {
      const base = yield* ProviderTurnStartService.ProviderTurnStartServiceV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const runtimePolicy = yield* RuntimePolicy.RuntimePolicyV2;
      const events = yield* EventSink.EventSinkV2;
      const idAllocator = yield* IdAllocator.IdAllocatorV2;
      const providerRegistry = yield* Effect.serviceOption(ProviderRegistry.ProviderRegistry);
      const turnAnalytics = yield* Effect.serviceOption(ProviderUsageAnalytics.ProviderTurnAnalytics);

      return ProviderTurnStartService.ProviderTurnStartServiceV2.of({
        ...base,
        start: Effect.fn("ProviderTurnStartService.atum.start")(function* (input) {
          const projection = yield* projections
            .getThreadRecords(input.threadId, ["runs", "attempts", "messages", "nodes"])
            .pipe(Effect.orElseSucceed(() => undefined));

          if (projection === undefined) {
            return yield* base.start(input);
          }

          const run = projection.runs.find((candidate) => candidate.id === input.runId);
          const attempt =
            run === undefined
              ? undefined
              : projection.attempts.find((candidate) => candidate.id === run.activeAttemptId);
          const message =
            run === undefined
              ? undefined
              : projection.messages.find((candidate) => candidate.id === run.userMessageId);

          if (run === undefined || attempt === undefined || message === undefined) {
            return yield* base.start(input);
          }

          // Pre-check model availability for MCP hidden / work-learning threads without probing CLIs.
          if (
            message.creationSource === "mcp" &&
            run.delegatedTaskId === undefined &&
            (projection.thread.hidden || projection.thread.id.startsWith("work-learning-"))
          ) {
            const policy = yield* runtimePolicy
              .resolve({
                thread: projection.thread,
                modelSelection: run.modelSelection,
                includeWorkspace: false,
              })
              .pipe(Effect.orElseSucceed(() => undefined));
            const provider = withWorkspaceModels(
              Option.isSome(providerRegistry) ? yield* providerRegistry.value.getProviders : [],
              policy?.cwd ?? undefined,
            ).find((row) => row.instanceId === run.providerInstanceId);
            const problem = unavailableSelection(provider, run.modelSelection);
            if (problem && run.rootNodeId !== null) {
              const rootNodeId = run.rootNodeId;
              const rootNode = projection.nodes.find((candidate) => candidate.id === rootNodeId);
              yield* Effect.gen(function* () {
                const now = yield* DateTime.now;
                const eventIds = yield* Effect.all([
                  idAllocator.allocate.event({ threadId: input.threadId }),
                  idAllocator.allocate.event({ threadId: input.threadId }),
                  idAllocator.allocate.event({ threadId: input.threadId }),
                  ...(rootNode !== undefined
                    ? [idAllocator.allocate.event({ threadId: input.threadId })]
                    : []),
                ]);
                const failureItem: OrchestrationV2TurnItem = {
                  id: TurnItemId.make(`turn-item:model-unavailable:${attempt.id}`),
                  threadId: input.threadId,
                  runId: run.id,
                  nodeId: rootNodeId,
                  providerThreadId: run.providerThreadId,
                  providerTurnId: null,
                  nativeItemRef: null,
                  parentItemId: null,
                  ordinal: 1,
                  status: "failed",
                  startedAt: now,
                  completedAt: now,
                  updatedAt: now,
                  type: "error",
                  title: "Model unavailable",
                  failure: {
                    class: "provider_error",
                    code: null,
                    message: problem,
                    retryable: false,
                  },
                };
                const failureEvents: ReadonlyArray<OrchestrationV2DomainEvent> = [
                  {
                    id: eventIds[0]!,
                    type: "run-attempt.updated",
                    threadId: input.threadId,
                    runId: run.id,
                    nodeId: rootNodeId,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: now,
                    payload: {
                      ...attempt,
                      status: "failed",
                      completedAt: now,
                    },
                  },
                  {
                    id: eventIds[1]!,
                    type: "run.updated",
                    threadId: input.threadId,
                    runId: run.id,
                    nodeId: rootNodeId,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: now,
                    payload: {
                      ...run,
                      status: "failed",
                      completedAt: now,
                    },
                  },
                  {
                    id: eventIds[2]!,
                    type: "turn-item.updated",
                    threadId: input.threadId,
                    runId: run.id,
                    nodeId: rootNodeId,
                    providerInstanceId: run.providerInstanceId,
                    occurredAt: now,
                    payload: failureItem,
                  },
                  ...(rootNode !== undefined
                    ? [
                        {
                          id: eventIds[3]!,
                          type: "node.updated" as const,
                          threadId: input.threadId,
                          runId: run.id,
                          nodeId: rootNodeId,
                          providerInstanceId: run.providerInstanceId,
                          occurredAt: now,
                          payload: {
                            ...rootNode,
                            status: "failed" as const,
                            completedAt: now,
                          },
                        },
                      ]
                    : []),
                ];
                const written = yield* events.writeIfRunCurrent({
                  threadId: input.threadId,
                  runId: run.id,
                  activeAttemptId: attempt.id,
                  expectedStatus: "starting",
                  events: failureEvents,
                });
                if (written.committed && Option.isSome(turnAnalytics)) {
                  yield* turnAnalytics.value.runSettled({
                    runId: run.id,
                    status: "failed",
                    completedAt: now,
                    childrenRunning: false,
                  });
                }
              }).pipe(Effect.ignore);
              return;
            }
          }

          const manualResume =
            run.manualContinuationOfRunId !== undefined && attempt.reason !== "steering_restart";
          const portableResume =
            manualResume &&
            run.contextHandoffId !== null &&
            projection.runs.some(
              (source) =>
                source.id === run.manualContinuationOfRunId &&
                source.providerInstanceId !== run.providerInstanceId,
            );

          const sessionFlags: AtumPendingSessionFlags = {
            ...(projection.thread.unattended ? { unattended: true as const } : {}),
            ...(projection.thread.cloudBrowserRelay ? { cloudBrowserRelay: true as const } : {}),
          };

          return yield* base.start(input).pipe(
            Effect.provideService(AtumPendingSessionFlagsRef, sessionFlags),
            Effect.provideService(AtumPendingRunStart, {
              ...(message.activePanelContext === undefined
                ? {}
                : { activePanelContext: message.activePanelContext }),
              ...(portableResume ? { portableResume: true } : {}),
            }),
          );
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
