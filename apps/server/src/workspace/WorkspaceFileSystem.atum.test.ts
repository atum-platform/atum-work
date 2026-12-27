import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as KnownWorkspaces from "./KnownWorkspaces.ts";
import * as WorkspaceEntries from "./WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "./WorkspaceFileSystem.ts";
import {
  WorkspaceStaleFileError,
  wrapWorkspaceFileSystemForAtum,
} from "../atum/workspaceFileSystemWrapper.ts";
import * as WorkspacePaths from "./WorkspacePaths.ts";

const layerKnownWorkspacesTest = Layer.succeed(
  KnownWorkspaces.KnownWorkspaces,
  KnownWorkspaces.KnownWorkspaces.of({
    contains: () => Effect.succeed(true),
    assertContains: () => Effect.void,
  }),
);

const layerTest = wrapWorkspaceFileSystemForAtum(WorkspaceFileSystem.layer).pipe(
  Layer.provide(layerKnownWorkspacesTest),
  Layer.provideMerge(WorkspaceEntries.layer),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(
    ServerConfig.ServerConfig.layerTest(process.cwd(), {
      prefix: "t3-workspace-files-atum-test-",
    }),
  ),
  Layer.provideMerge(NodeServices.layer),
);

const makeTempDir = Effect.gen(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  return yield* fileSystem.makeTempDirectoryScoped({
    prefix: "t3code-workspace-files-atum-",
  });
});

it.layer(layerTest, { excludeTestServices: true })("WorkspaceFileSystemLive (Atum)", (it) => {
  describe("writeFile", () => {
    it.effect("writes base64 contents as the file's bytes", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        // A zip header and bytes no UTF-8 text write could produce.
        const bytes = Uint8Array.from([0x50, 0x4b, 0x03, 0x04, 0x00, 0xff, 0xfe, 0x80]);

        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "Untitled.docx",
          contents: Buffer.from(bytes).toString("base64"),
          encoding: "base64",
        });

        expect([...(yield* fileSystem.readFile(path.join(cwd, "Untitled.docx")))]).toEqual([
          ...bytes,
        ]);
      }),
    );

    it.effect("refuses a save made against bytes that changed on disk", () =>
      Effect.gen(function* () {
        const workspaceFileSystem = yield* WorkspaceFileSystem.WorkspaceFileSystem;
        const fileSystem = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const cwd = yield* makeTempDir;
        const filePath = path.join(cwd, "report.docx");
        const loaded = Uint8Array.from([1, 2, 3]);
        const agentEdit = Uint8Array.from([4, 5, 6, 7]);
        const sha256 = (bytes: Uint8Array) =>
          Effect.promise(() => crypto.subtle.digest("SHA-256", bytes)).pipe(
            Effect.map((digest) => Buffer.from(digest).toString("hex")),
          );
        yield* fileSystem.writeFile(filePath, loaded);
        // The agent rewrites the file after the editor loaded it.
        yield* fileSystem.writeFile(filePath, agentEdit);

        const error = yield* workspaceFileSystem
          .writeFile({
            cwd,
            relativePath: "report.docx",
            contents: Buffer.from([9, 9]).toString("base64"),
            encoding: "base64",
            expectedSha256: yield* sha256(loaded),
          })
          .pipe(Effect.flip);

        expect(error).toBeInstanceOf(WorkspaceStaleFileError);
        expect([...(yield* fileSystem.readFile(filePath))]).toEqual([...agentEdit]);

        // Against the bytes now on disk, the same save lands.
        yield* workspaceFileSystem.writeFile({
          cwd,
          relativePath: "report.docx",
          contents: Buffer.from([9, 9]).toString("base64"),
          encoding: "base64",
          expectedSha256: yield* sha256(agentEdit),
        });
        expect([...(yield* fileSystem.readFile(filePath))]).toEqual([9, 9]);
      }),
    );
  });
});
