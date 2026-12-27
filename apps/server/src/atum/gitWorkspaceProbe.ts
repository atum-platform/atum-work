import type { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import type * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import type * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import type * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";

export const MCP_GIT_PROBE_TIMEOUT = Duration.millis(500);

/**
 * Walks up to 64 parent directories checking whether `folder` lives inside a Git repository.
 */
export const isInsideGitRepository = Effect.fn("atum.gitWorkspaceProbe.isInsideGitRepository")(
  function* (folder: string) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    let current = path.resolve(folder);
    for (let depth = 0; depth < 64; depth += 1) {
      const hasGit = yield* fs
        .exists(path.join(current, ".git"))
        .pipe(Effect.orElseSucceed(() => false));
      if (hasGit) return true;
      const parent = path.dirname(current);
      if (parent === current) return false;
      current = parent;
    }
    return false;
  },
);

/**
 * Determines whether a thread's root workspace (worktree or project root) or any of its tracked
 * workspace folders is a Git repository.
 */
export const isThreadWorkspaceGitRepository = Effect.fn(
  "atum.gitWorkspaceProbe.isThreadWorkspaceGitRepository",
)(function* (input: {
  readonly cwd: string | null;
  readonly workspace?: WorkspaceFolders.ThreadWorkspace | undefined;
}) {
  if (input.workspace?.folders.some((folder) => folder.isGitRepository) === true) {
    return true;
  }
  if (input.cwd === null || input.cwd.trim().length === 0) {
    return false;
  }
  return yield* isInsideGitRepository(input.cwd);
});

/**
 * Bounded 500ms Git workspace probe for `/mcp/agent` authentication so stalled network/iCloud
 * mounts never hang MCP admission. Returns `undefined` when the probe times out or fails.
 */
export const probeThreadGitWorkspaceBounded = Effect.fn(
  "atum.gitWorkspaceProbe.probeThreadGitWorkspaceBounded",
)(function* (input: {
  readonly threadId: ThreadId;
  readonly projections: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projects?: ProjectStore.ProjectStoreV2["Service"] | undefined;
  readonly workspaceFolders: WorkspaceFolders.WorkspaceFolders["Service"];
  readonly timeout?: Duration.Input | undefined;
}): Effect.fn.Return<boolean | undefined, never, FileSystem.FileSystem | Path.Path> {
  const probe = Effect.gen(function* () {
    const thread = yield* input.projections.getThreadShell(input.threadId);
    if (thread === null) return undefined;
    const workspace = yield* input.workspaceFolders.forThread({
      projectId: thread.projectId,
      worktreePath: thread.worktreePath,
    });
    const explicitGitFlag = (workspace as { readonly isGitRepository?: boolean }).isGitRepository;
    if (typeof explicitGitFlag === "boolean") {
      return explicitGitFlag;
    }
    if (workspace.folders.some((folder) => folder.isGitRepository)) {
      return true;
    }
    const rootPath =
      thread.worktreePath ??
      (input.projects !== undefined
        ? yield* input.projects.get(thread.projectId as ProjectId).pipe(
            Effect.map((project) => (Option.isSome(project) ? project.value.workspaceRoot : null)),
            Effect.orElseSucceed(() => null),
          )
        : null);
    if (rootPath === null) {
      return workspace.folders.length > 0 ? false : undefined;
    }
    return yield* isInsideGitRepository(rootPath);
  }).pipe(Effect.orElseSucceed(() => undefined));

  const timed = yield* probe.pipe(Effect.timeoutOption(input.timeout ?? MCP_GIT_PROBE_TIMEOUT));
  return Option.isSome(timed) ? timed.value : undefined;
});
