/** Company-mode single-project, workspaceRoot containment, import/scratch refusal, and binding checks (§4.3). */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Canonical path separator check.
import * as NodePath from "node:path";

import {
  type CompanyWorkBinding,
  type OrchestrationV2AppThread,
  type ProjectId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import type * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import { canonicalizeCompanyPath, type CompanyModeActive } from "./companyMode.ts";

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

function isCanonicalPathInsideCanonicalRoot(
  canonicalCandidate: string,
  canonicalRoot: string,
): boolean {
  if (canonicalCandidate === canonicalRoot) return true;
  const prefix = canonicalRoot.endsWith(NodePath.sep)
    ? canonicalRoot
    : `${canonicalRoot}${NodePath.sep}`;
  return canonicalCandidate.startsWith(prefix);
}

/**
 * Check that `candidatePath` resolves inside `companyWorkspaceRoot` (with symlink resolution).
 */
export function isPathInsideCompanyRoot(
  candidatePath: string,
  companyWorkspaceRoot: string,
  options?: { readonly rootAlreadyCanonical?: boolean },
): boolean {
  if (!candidatePath || candidatePath.trim().length === 0) return false;
  if (!NodePath.isAbsolute(candidatePath)) return false;
  // Only the startup root is stable. Re-resolve every candidate, including missing leaves,
  // because any existing parent may have changed since the previous operation.
  try {
    const root = options?.rootAlreadyCanonical
      ? companyWorkspaceRoot
      : canonicalizeCompanyPath(companyWorkspaceRoot);
    return isCanonicalPathInsideCanonicalRoot(canonicalizeCompanyPath(candidatePath), root);
  } catch {
    return false;
  }
}

export function assertPathInsideCompanyRoot(
  active: CompanyModeActive,
  candidatePath: string,
  label: string,
): Effect.Effect<void, CompanyProjectGuardError> {
  const canonicalRoot = active.canonicalWorkspaceRoot;
  const inside =
    canonicalRoot !== undefined
      ? isPathInsideCompanyRoot(candidatePath, canonicalRoot, { rootAlreadyCanonical: true })
      : isPathInsideCompanyRoot(candidatePath, active.workspaceRoot);
  if (!inside) {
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
  if (
    !isPathInsideCompanyRoot(
      targetProject.workspaceRoot,
      active.canonicalWorkspaceRoot ?? active.workspaceRoot,
      { rootAlreadyCanonical: active.canonicalWorkspaceRoot !== undefined },
    )
  ) {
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
