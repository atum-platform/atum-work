/** Company-mode single-project, workspaceRoot containment, import/scratch refusal, and binding checks (§4.3). */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Canonical path separator check.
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

const COMPANY_PATH_CACHE_MAX_ENTRIES = 512;
const COMPANY_PATH_CACHE_TTL_MS = 5_000;

interface CachedCanonicalPath {
  readonly canonical: string;
  readonly expiresAtMs: number;
}

const canonicalPathCache = new Map<string, CachedCanonicalPath>();

export function clearCompanyPathCache(): void {
  canonicalPathCache.clear();
}

export function canonicalizeCompanyPathCached(
  targetPath: string,
  options?: {
    readonly now?: () => number;
    readonly resolve?: (path: string) => string;
  },
): string {
  const nowMs = (options?.now ?? Date.now)();
  const cached = canonicalPathCache.get(targetPath);
  if (cached !== undefined && cached.expiresAtMs > nowMs) {
    // Refresh LRU order.
    canonicalPathCache.delete(targetPath);
    canonicalPathCache.set(targetPath, cached);
    return cached.canonical;
  }
  const canonical = (options?.resolve ?? canonicalizeCompanyPath)(targetPath);
  if (canonicalPathCache.size >= COMPANY_PATH_CACHE_MAX_ENTRIES) {
    const oldestKey = canonicalPathCache.keys().next().value;
    if (oldestKey !== undefined) {
      canonicalPathCache.delete(oldestKey);
    }
  }
  canonicalPathCache.set(targetPath, {
    canonical,
    expiresAtMs: nowMs + COMPANY_PATH_CACHE_TTL_MS,
  });
  return canonical;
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
  const canonicalRoot = options?.rootAlreadyCanonical
    ? companyWorkspaceRoot
    : canonicalizeCompanyPathCached(companyWorkspaceRoot);
  const canonicalCandidate = canonicalizeCompanyPathCached(candidatePath);
  return isCanonicalPathInsideCanonicalRoot(canonicalCandidate, canonicalRoot);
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
