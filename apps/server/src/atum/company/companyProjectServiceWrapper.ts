import { type ProjectId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { CompanyMode } from "./companyMode.ts";
import {
  assertCompanyProjectCreateAllowed,
  assertCompanyProjectUpdateAllowed,
  type CompanyProjectGuardError,
} from "./companyProjectGuard.ts";

/**
 * Wrap `ProjectService` in `runtimeLayer.ts` so company mode enforces single-project and no-root-update
 * without modifying upstream `ProjectService.ts` or creating a runtime import cycle with `ProjectStore.ts`.
 * Absent company mode, returns the original service untouched.
 */
export const wrapProjectServiceForCompanyMode = <E, R>(
  baseLayer: Layer.Layer<ProjectService.ProjectService, E, R>,
): Layer.Layer<ProjectService.ProjectService, E, R | ProjectStore.ProjectStoreV2> =>
  Layer.effect(
    ProjectService.ProjectService,
    Effect.gen(function* () {
      const base = yield* ProjectService.ProjectService;
      const companyMode = yield* Effect.serviceOption(CompanyMode);
      if (
        Option.isNone(companyMode) ||
        !companyMode.value.isCompanyMode ||
        companyMode.value.active === null
      ) {
        return base;
      }
      const active = companyMode.value.active;
      const projectStore = yield* ProjectStore.ProjectStoreV2;

      const mapGuardError = (projectId: ProjectId) => (error: CompanyProjectGuardError) =>
        new ProjectService.ProjectInvalidError({
          projectId,
          detail: error.detail,
        });

      const enforceCreate = (input: {
        readonly projectId: ProjectId;
        readonly workspaceRoot: string;
      }) =>
        projectStore.list().pipe(
          Effect.mapError(
            (cause) =>
              new ProjectService.ProjectOperationError({
                operation: "dispatch-project-command",
                projectId: input.projectId,
                cause,
              }),
          ),
          Effect.flatMap((existing) =>
            assertCompanyProjectCreateAllowed(active, input, existing).pipe(
              Effect.mapError(mapGuardError(input.projectId)),
            ),
          ),
        );

      return ProjectService.ProjectService.of({
        ...base,
        create: Effect.fn("ProjectService.ProjectService.create")(function* (input) {
          yield* enforceCreate({
            projectId: input.projectId,
            workspaceRoot: input.workspaceRoot,
          });
          return yield* base.create(input);
        }),
        bootstrap: Effect.fn("ProjectService.ProjectService.bootstrap")(function* (input) {
          yield* enforceCreate({
            projectId: input.projectId,
            workspaceRoot: input.workspaceRoot,
          });
          return yield* base.bootstrap(input);
        }),
        update: Effect.fn("ProjectService.ProjectService.update")(function* (input) {
          yield* assertCompanyProjectUpdateAllowed(active, {
            projectId: input.projectId,
            workspaceRoot: input.workspaceRoot,
          }).pipe(Effect.mapError(mapGuardError(input.projectId)));
          return yield* base.update(input);
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
