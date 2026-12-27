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

        // TMPDIR itself may live inside the checkout. Keep this fixture's filesystem local.
        const fixture = Effect.provideService(FileSystem.FileSystem, {
          ...fs,
          exists: (candidate) =>
            candidate.startsWith(root + path.sep) ? fs.exists(candidate) : Effect.succeed(false),
        });
        expect(yield* isInsideGitRepository(repoDir).pipe(fixture)).toBe(true);
        expect(yield* isInsideGitRepository(nestedDir).pipe(fixture)).toBe(true);
        expect(yield* isInsideGitRepository(plainDir).pipe(fixture)).toBe(false);
        expect(
          yield* isThreadWorkspaceGitRepository({
            cwd: plainDir,
            workspace: {
              folders: [{ name: "repo", path: repoDir, isGitRepository: true }],
              extraRoots: [],
            },
          }).pipe(fixture),
        ).toBe(true);
        expect(
          yield* isThreadWorkspaceGitRepository({
            cwd: plainDir,
            workspace: { folders: [], extraRoots: [] },
          }).pipe(fixture),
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
