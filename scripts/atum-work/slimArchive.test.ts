import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { stageRuntimeExternals } from "../build-cli-archive.ts";

it.layer(NodeServices.layer)("Work archive", (it) => {
  it.effect("finishes slim staging without an ONNX binding directory", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const repoRoot = yield* fs.makeTempDirectoryScoped();
      const stageDir = path.join(repoRoot, "stage");
      const workspace = yield* path.fromFileUrl(
        new URL("../../pnpm-workspace.yaml", import.meta.url),
      );
      yield* fs.copyFile(workspace, path.join(repoRoot, "pnpm-workspace.yaml"));
      yield* fs.makeDirectory(path.join(repoRoot, "patches"));
      yield* fs.makeDirectory(path.join(stageDir, "node_modules"), { recursive: true });
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const node = yield* HostProcess.ExecutablePath;
      const install = ChildProcessSpawner.make(() =>
        Effect.gen(function* () {
          const manifest = yield* fs.readFileString(path.join(stageDir, "package.json"));
          const { dependencies } = JSON.parse(manifest);
          assert.notProperty(dependencies, "onnxruntime-node");
          assert.notProperty(dependencies, "ffi-rs");
          assert.notProperty(dependencies, "koffi");
          assert.property(dependencies, "playwright-core");
          assert.property(dependencies, "transcribe-cpp");
          assert.property(dependencies, "@breezystack/lamejs");
          return yield* spawner.spawn(ChildProcess.make(node, ["--version"]));
        }).pipe(Effect.orDie),
      );
      yield* stageRuntimeExternals({
        repoRoot,
        stageDir,
        platform: "mac",
        arch: "arm64",
        version: "0.0.0",
        atumWorkSlim: true,
      }).pipe(Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, install));
      assert.isFalse(yield* fs.exists(path.join(stageDir, "package.json")));
    }).pipe(Effect.scoped),
  );
});
