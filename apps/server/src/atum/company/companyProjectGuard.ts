/** Company-mode single-project, workspaceRoot containment, import/scratch refusal, and binding checks (§4.3). */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical path separator check.
import * as NodePath from "node:path";

import {
  type CompanyWorkBinding,
  type OrchestrationV2AppThread,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import * as ProjectService from "../../project/ProjectService.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { canonicalizeCompanyPath, CompanyMode, type CompanyModeActive } from "./companyMode.ts";

export class CompanyProjectGuardError extends Schema.TaggedError<CompanyProjectGuardError>()(
  "CompanyProjectGuardError",
  {
    code: Schema.Literals([
      "single_project_violation",
      "project_root_update_refused",
      "workspace_outside_company_root",
      "thread_project_move_refused",
      "thread_import_refused",
      "scratch_thread_refused",
      "binding_mismatch",
    ]),
    detail: Schema.String,
  },
) {
  override get message(): string {
    return this.detail;
  }
}

/**
 * Check that `candidatePath` resolves inside `companyWorkspaceRoot` (with symlink resolution).
 */
export function isPathInsideCompanyRoot(
  candidatePath: string,
  companyWorkspaceRoot: string,
): boolean {
  if (!candidatePath || candidatePath.trim().length === 0) return false;
  if (!NodePath.isAbsolute(candidatePath)) return false;
  const canonicalRoot = canonicalizeCompanyPath(companyWorkspaceRoot);
  const canonicalCandidate = canonicalizeCompanyPath(candidatePath);
  if (canonicalCandidate === canonicalRoot) return true;
  const prefix = canonicalRoot.endsWith(NodePath.sep)
    ? canonicalRoot
    : `${canonicalRoot}${NodePath.sep}`;
  return canonicalCandidate.startsWith(prefix);
}

export function assertPathInsideCompanyRoot(
  active: CompanyModeActive,
  candidatePath: string,
  label: string,
): Effect.Effect<void, CompanyProjectGuardError> {
  if (!isPathInsideCompanyRoot(candidatePath, active.workspaceRoot)) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "workspace_outside_company_root",
        detail: `${label} ("${candidatePath}") must resolve inside the company workspace root.`,
      }),
    );
  }
  return Effect.void;
}

export function companyBindingMatches(
  binding: CompanyWorkBinding | undefined,
  active: CompanyModeActive,
): boolean {
  return (
    binding !== undefined &&
    binding.designation === active.binding.designation &&
    binding.homeId === active.binding.homeId
  );
}

export function assertCompanyBindingMatches(
  active: CompanyModeActive,
  binding: CompanyWorkBinding | undefined,
  subject: string,
): Effect.Effect<void, CompanyProjectGuardError> {
  if (!companyBindingMatches(binding, active)) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "binding_mismatch",
        detail: `${subject} does not carry the active company binding.`,
      }),
    );
  }
  return Effect.void;
}

export function assertCompanyProjectCreateAllowed(
  active: CompanyModeActive,
  input: {
    readonly projectId: ProjectId;
    readonly workspaceRoot: string;
  },
  existingActiveProjects: ReadonlyArray<Pick<ProjectStore.ProjectRow, "projectId">>,
): Effect.Effect<void, CompanyProjectGuardError> {
  if (active.boundProjectId !== null && input.projectId !== active.boundProjectId) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "single_project_violation",
        detail: `Company mode allows only the bound project "${active.boundProjectId}"; cannot create "${input.projectId}".`,
      }),
    );
  }
  const otherProject = existingActiveProjects.find(
    (project) => project.projectId !== input.projectId,
  );
  if (otherProject !== undefined) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "single_project_violation",
        detail: `Company mode allows only one project (existing "${otherProject.projectId}"); cannot create "${input.projectId}".`,
      }),
    );
  }
  return assertPathInsideCompanyRoot(active, input.workspaceRoot, "Project workspaceRoot");
}

export function assertCompanyProjectUpdateAllowed(
  active: CompanyModeActive,
  input: {
    readonly projectId: ProjectId;
    readonly workspaceRoot?: string | undefined;
    readonly existingWorkspaceRoot?: string | undefined;
  },
): Effect.Effect<void, CompanyProjectGuardError> {
  if (active.boundProjectId !== null && input.projectId !== active.boundProjectId) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "single_project_violation",
        detail: `Company mode allows only the bound project "${active.boundProjectId}".`,
      }),
    );
  }
  if (input.workspaceRoot !== undefined) {
    // §11.1 item 4: root update is refused in company mode (even if same path or different path,
    // any explicit root mutation attempt is refused unless it's not supplied).
    if (
      input.existingWorkspaceRoot === undefined ||
      canonicalizeCompanyPath(input.workspaceRoot) !==
        canonicalizeCompanyPath(input.existingWorkspaceRoot)
    ) {
      return Effect.fail(
        new CompanyProjectGuardError({
          code: "project_root_update_refused",
          detail: "Project root updates are refused in company mode.",
        }),
      );
    }
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "project_root_update_refused",
        detail: "Project root updates are refused in company mode.",
      }),
    );
  }
  return Effect.void;
}

export function assertCompanyThreadCreateAllowed(
  active: CompanyModeActive,
  input: {
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
    readonly importedNativeThread?: unknown;
    readonly linkOrigin?: unknown;
    readonly delegatedFrom?: unknown;
    readonly isScratchProject?: boolean;
  },
  existingActiveProjects: ReadonlyArray<
    Pick<ProjectStore.ProjectRow, "projectId" | "workspaceRoot">
  >,
): Effect.Effect<void, CompanyProjectGuardError> {
  if (input.isScratchProject) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "scratch_thread_refused",
        detail: "Scratch threads are refused in company mode.",
      }),
    );
  }
  if (input.importedNativeThread !== undefined) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "thread_import_refused",
        detail: "Importing native threads from elsewhere is refused in company mode.",
      }),
    );
  }
  if (input.linkOrigin !== undefined || input.delegatedFrom !== undefined) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "thread_import_refused",
        detail: "Adopting remote or linked threads is refused in company mode.",
      }),
    );
  }
  if (active.boundProjectId !== null && input.projectId !== active.boundProjectId) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "single_project_violation",
        detail: `Threads in company mode must belong to the bound project "${active.boundProjectId}".`,
      }),
    );
  }
  const targetProject = existingActiveProjects.find(
    (project) => project.projectId === input.projectId,
  );
  if (targetProject === undefined) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "single_project_violation",
        detail: `Project "${input.projectId}" is not the bound company project.`,
      }),
    );
  }
  if (!isPathInsideCompanyRoot(targetProject.workspaceRoot, active.workspaceRoot)) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "workspace_outside_company_root",
        detail: `Project "${input.projectId}" root resolves outside the company workspace root.`,
      }),
    );
  }
  if (input.worktreePath !== null) {
    return assertPathInsideCompanyRoot(active, input.worktreePath, "Thread worktreePath");
  }
  return Effect.void;
}

export function assertCompanyThreadWorkspaceMoveAllowed(
  active: CompanyModeActive,
  thread: Pick<OrchestrationV2AppThread, "projectId" | "companyBinding">,
  command: {
    readonly projectId: ProjectId;
    readonly worktreePath: string | null;
  },
): Effect.Effect<void, CompanyProjectGuardError> {
  if (!companyBindingMatches(thread.companyBinding, active)) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "binding_mismatch",
        detail: "Cannot move a thread without the active company binding.",
      }),
    );
  }
  if (
    command.projectId !== thread.projectId ||
    (active.boundProjectId !== null && command.projectId !== active.boundProjectId)
  ) {
    return Effect.fail(
      new CompanyProjectGuardError({
        code: "thread_project_move_refused",
        detail: "Moving a thread to another project is refused in company mode.",
      }),
    );
  }
  if (command.worktreePath !== null) {
    return assertPathInsideCompanyRoot(active, command.worktreePath, "Thread worktreePath");
  }
  return Effect.void;
}

/**
 * Wrap `ProjectService` in `runtimeLayer.ts` so company mode enforces single-project and no-root-update
 * without modifying upstream `ProjectService.ts`.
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
