import type { ThreadId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RunFinalizationService from "../orchestration-v2/RunFinalizationService.ts";
import { settleWorkDeliverable, workDeliverablesEnabled } from "../project/workDeliverable.ts";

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
 * Wraps `RunFinalizationService` so completed runs with a staged `workDeliverableId` settle
 * their Work deliverable and trigger first-artifact retitling without modifying upstream
 * `RunFinalizationService.ts`.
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
          if (workDeliverablesEnabled()) {
            const refreshError = (cause: unknown) =>
              new RunFinalizationService.RunFinalizationError({
                ...input,
                operation: "refresh-workspace",
                cause,
              });
            const run = yield* projections
              .getRun(input.threadId, input.runId)
              .pipe(Effect.mapError(refreshError));
            if (run?.status === "completed" && run.workDeliverableId !== undefined) {
              // A thread can move after dispatch. Only the captured run scope identifies its files.
              const refresh = yield* projections
                .getCheckpointRefresh(input.threadId, input.runId)
                .pipe(Effect.mapError(refreshError));
              const targetCwd = refresh.scopes.find((scope) => scope.id === input.scopeId)?.cwd;
              if (targetCwd !== undefined) {
                const settled = yield* settleWorkDeliverable(
                  {
                    threadId: input.threadId,
                    runId: input.runId,
                    artifactId: run.workDeliverableId,
                  },
                  targetCwd,
                  run.workDeliverableFormat,
                );
                if (settled?.artifactTitle !== undefined && Option.isSome(retitler)) {
                  yield* retitler.value.retitle({
                    threadId: input.threadId,
                    artifactTitle: settled.artifactTitle,
                  });
                }
              }
            }
          }
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
