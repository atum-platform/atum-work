import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as TestClock from "effect/testing/TestClock";

import {
  isInsideGitRepository,
  isThreadWorkspaceGitRepository,
  probeThreadGitWorkspaceBounded,
} from "./gitWorkspaceProbe.ts";

describe("gitWorkspaceProbe", () => {
  it.effect(
    "detects git repositories across nested subdirectories and returns false outside git",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped({ prefix: "atum-git-probe-" });
        const repoDir = path.join(root, "repo");
        const nestedDir = path.join(repoDir, "a", "b");
        const plainDir = path.join(root, "plain");
        yield* fs.makeDirectory(path.join(repoDir, ".git"), { recursive: true });
        yield* fs.makeDirectory(nestedDir, { recursive: true });
        yield* fs.makeDirectory(plainDir, { recursive: true });

        expect(yield* isInsideGitRepository(repoDir)).toBe(true);
        expect(yield* isInsideGitRepository(nestedDir)).toBe(true);
        expect(yield* isInsideGitRepository(plainDir)).toBe(false);
        expect(
          yield* isThreadWorkspaceGitRepository({
            cwd: plainDir,
            workspace: {
              folders: [{ name: "repo", path: repoDir, isGitRepository: true }],
              extraRoots: [],
            },
          }),
        ).toBe(true);
        expect(
          yield* isThreadWorkspaceGitRepository({
            cwd: plainDir,
            workspace: { folders: [], extraRoots: [] },
          }),
        ).toBe(false);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect("returns undefined when MCP git workspace lookup exceeds the 500ms budget", () =>
    Effect.gen(function* () {
      const fiber = yield* probeThreadGitWorkspaceBounded({
        threadId: ThreadId.make("thread-slow-mount"),
        projections: {
          getThreadShell: () =>
            Effect.succeed({
              projectId: ProjectId.make("proj-slow"),
              worktreePath: "/Volumes/stalled-icloud",
            } as never),
        } as never,
        workspaceFolders: {
          forThread: () => Effect.never,
        } as never,
      }).pipe(Effect.forkChild);

      yield* TestClock.adjust("500 millis");
      const result = yield* Fiber.join(fiber);
      expect(result).toBeUndefined();
    }).pipe(Effect.provide(NodeServices.layer)),
  );
});
