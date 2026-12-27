import type { OrchestrationV2Run, ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RunFinalizationService from "../orchestration-v2/RunFinalizationService.ts";
import {
  consumeRunWorkDeliverable,
  selectWorkDeliverable,
  settleWorkDeliverable,
  workDeliverablesEnabled,
} from "../project/workDeliverable.ts";
import {
  clearPinnedRunDeliverable,
  getPinnedRunDeliverable,
} from "./workRunExecutionWrapper.ts";

export class WorkArtifactRetitler extends Context.Service<
  WorkArtifactRetitler,
  {
    readonly retitle: (input: {
      readonly threadId: ThreadId;
      readonly artifactTitle: string;
    }) => Effect.Effect<boolean>;
  }
>()("t3/atum/workRunFinalizationWrapper/WorkArtifactRetitler") {}

/**
 * Wraps `RunFinalizationService` so completed runs settle their Work deliverable against the
 * run's captured `cwd` and `runId` (Wave 5 safety invariant) and trigger first-artifact retitling
 * without modifying upstream `RunFinalizationService.ts` or `RunExecutionService.ts`.
 */
export const wrapRunFinalizationForWorkDeliverables = <E, R>(
  baseLayer: Layer.Layer<RunFinalizationService.RunFinalizationService, E, R>,
) =>
  Layer.effect(
    RunFinalizationService.RunFinalizationService,
    Effect.gen(function* () {
      const base = yield* RunFinalizationService.RunFinalizationService;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const retitler = yield* Effect.serviceOption(WorkArtifactRetitler);

      return RunFinalizationService.RunFinalizationService.of({
        ...base,
        finalize: Effect.fn("RunFinalizationService.atum.finalize")(function* (input) {
          yield* base.finalize(input);
          if (!workDeliverablesEnabled()) {
            clearPinnedRunDeliverable(input.runId);
            return;
          }
          const refreshError = (cause: unknown) =>
            new RunFinalizationService.RunFinalizationError({
              ...input,
              operation: "refresh-workspace",
              cause,
            });
          const run = yield* projections
            .getRun(input.threadId, input.runId)
            .pipe(Effect.mapError(refreshError));

          if (run?.status !== "completed") {
            clearPinnedRunDeliverable(input.runId);
            return;
          }

          let targetCwd: string | undefined;
          let artifactId: string | undefined = run.workDeliverableId;
          let format: OrchestrationV2Run["workDeliverableFormat"] = run.workDeliverableFormat;

          if (artifactId !== undefined) {
            // A thread can move after dispatch. Only the captured run scope identifies its files.
            const refresh = yield* projections
              .getCheckpointRefresh(input.threadId, input.runId)
              .pipe(Effect.mapError(refreshError));
            targetCwd = refresh.scopes.find((scope) => scope.id === input.scopeId)?.cwd;
          } else {
            const pinned = getPinnedRunDeliverable(input.runId);
            if (pinned !== undefined && pinned.threadId === input.threadId) {
              targetCwd = pinned.cwd;
              const recorded = consumeRunWorkDeliverable(input.threadId, input.runId);
              const saved = recorded?.hostSynced === true ? recorded : undefined;
              if (saved !== undefined) {
                artifactId = saved.artifactId;
                format = saved.format as OrchestrationV2Run["workDeliverableFormat"];
              } else if (pinned.workOutput !== undefined) {
                const selectedFormat = yield* selectWorkDeliverable(
                  pinned.cwd,
                  pinned.workOutput,
                );
                if (selectedFormat !== undefined) {
                  artifactId = pinned.workOutput.artifactId;
                  format = selectedFormat as OrchestrationV2Run["workDeliverableFormat"];
                }
              }
            }
          }

          if (artifactId !== undefined && targetCwd !== undefined) {
            const settled = yield* settleWorkDeliverable(
              {
                threadId: input.threadId,
                runId: input.runId,
                artifactId,
              },
              targetCwd,
              format,
            );
            clearPinnedRunDeliverable(input.runId);
            if (settled?.artifactTitle !== undefined && Option.isSome(retitler)) {
              yield* retitler.value.retitle({
                threadId: input.threadId,
                artifactTitle: settled.artifactTitle,
              });
            }
          } else {
            clearPinnedRunDeliverable(input.runId);
          }
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
