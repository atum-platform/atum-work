import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { getActiveCompanyMode } from "./companyMode.ts";
import {
  assertCompanyProjectCreateAllowed,
  assertCompanyProjectUpdateAllowed,
} from "./companyProjectGuard.ts";

/**
 * Wrap `ProjectStoreV2` in `runtimeLayer.ts` so company mode enforces single-project and
 * workspace-root boundaries on `project.created` / `project.updated` events without modifying
 * upstream `ProjectStore.ts`.
 */
export const wrapProjectStoreForCompanyMode = <E, R>(
  baseLayer: Layer.Layer<ProjectStore.ProjectStoreV2, E, R>,
): Layer.Layer<ProjectStore.ProjectStoreV2, E, R> =>
  Layer.effect(
    ProjectStore.ProjectStoreV2,
    Effect.gen(function* () {
      const base = yield* ProjectStore.ProjectStoreV2;
      const companyModeActive = yield* getActiveCompanyMode;
      if (companyModeActive === null) {
        return base;
      }

      const mapApplyError = Effect.mapError(
        (cause: unknown) => new ProjectStore.ProjectStoreV2Error({ operation: "apply", cause }),
      );

      return ProjectStore.ProjectStoreV2.of({
        ...base,
        apply: Effect.fn("ProjectStoreV2.apply")(function* (event) {
          if (event.type === "project.created") {
            const payload = event.payload;
            const activeProjects = yield* base.list();
            yield* assertCompanyProjectCreateAllowed(
              companyModeActive,
              { projectId: payload.projectId, workspaceRoot: payload.workspaceRoot },
              activeProjects,
            ).pipe(mapApplyError);
          } else if (event.type === "project.meta-updated") {
            const payload = event.payload;
            if (payload.workspaceRoot !== undefined) {
              const existing = yield* base.get(payload.projectId);
              if (existing._tag === "Some") {
                yield* assertCompanyProjectUpdateAllowed(companyModeActive, {
                  projectId: payload.projectId,
                  workspaceRoot: payload.workspaceRoot,
                  existingWorkspaceRoot: existing.value.workspaceRoot,
                }).pipe(mapApplyError);
              }
            }
          }
          return yield* base.apply(event);
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
