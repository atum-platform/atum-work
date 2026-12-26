import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { stageRuntimeExternals } from "../build-cli-archive.ts";
import { filterAtumWorkRuntimeExternals } from "./pruneBetterOfficeRuntime.ts";

it.layer(NodeServices.layer)("Work archive", (it) => {
  it.effect("filters foreign platform and arch native bindings for mac arm64 slim staging", () =>
    Effect.sync(() => {
      const filtered = filterAtumWorkRuntimeExternals(
        {
          koffi: "3.3.6",
          "ffi-rs": "1.3.2",
          "@koromix/koffi-darwin-arm64": "3.3.6",
          "@koromix/koffi-darwin-x64": "3.3.6",
          "@koromix/koffi-linux-x64": "3.3.6",
          "@yuuang/ffi-rs-darwin-arm64": "1.3.2",
          "@yuuang/ffi-rs-darwin-x64": "1.3.2",
          "@yuuang/ffi-rs-win32-x64-msvc": "1.3.2",
        },
        { platform: "mac", arch: "arm64" },
      );
      assert.deepStrictEqual(Object.keys(filtered).toSorted(), [
        "@koromix/koffi-darwin-arm64",
        "@yuuang/ffi-rs-darwin-arm64",
        "ffi-rs",
        "koffi",
      ]);
    }),
  );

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
          assert.property(dependencies, "ffi-rs");
          assert.property(dependencies, "koffi");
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
