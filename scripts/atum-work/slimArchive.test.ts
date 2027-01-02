import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import { ChildProcess, ChildProcessSpawner } from "effect/process";
import { runtimeDigest } from "../../apps/server/src/atum/workService.ts";
import {
  resolveWorkGzipLevel,
  stageWorkMatrixBridge,
  stageWorkRuntimeExternals,
  stageWorkWebClient,
} from "./build-work-archive.ts";
import {
  filterAtumWorkRuntimeExternals,
  pruneBetterOfficeServerDuplicates,
} from "./pruneBetterOfficeRuntime.ts";

it.layer(NodeServices.layer)("Work archive", (it) => {
  it.effect("filters foreign platform and arch native bindings for mac arm64 slim staging", () =>
    Effect.sync(() => {
      const filtered = filterAtumWorkRuntimeExternals(
        {
          koffi: "3.3.6",
          "ffi-rs": "1.3.2",
          "node-addon-api": "8.5.0",
          "@koromix/koffi-darwin-arm64": "3.3.6",
          "@koromix/koffi-darwin-x64": "3.3.6",
          "@koromix/koffi-linux-x64": "3.3.6",
          "@yuuang/ffi-rs-darwin-arm64": "1.3.2",
          "@yuuang/ffi-rs-darwin-x64": "1.3.2",
          "@yuuang/ffi-rs-win32-x64-msvc": "1.3.2",
          "@napi-rs/keyring-darwin-arm64": "1.2.0",
          "@napi-rs/keyring-linux-x64-gnu": "1.2.0",
          "@ff-labs/fff-bin-darwin-arm64": "0.11.0",
          "@ff-labs/fff-bin-linux-x64-gnu": "0.11.0",
          "@transcribe-cpp/darwin-arm64-metal": "0.1.0",
          "@transcribe-cpp/linux-x64": "0.1.0",
        },
        { platform: "mac", arch: "arm64" },
      );
      assert.deepStrictEqual(Object.keys(filtered).toSorted(), [
        "@ff-labs/fff-bin-darwin-arm64",
        "@koromix/koffi-darwin-arm64",
        "@napi-rs/keyring-darwin-arm64",
        "@transcribe-cpp/darwin-arm64-metal",
        "@yuuang/ffi-rs-darwin-arm64",
        "ffi-rs",
        "koffi",
      ]);
      assert.strictEqual(resolveWorkGzipLevel(undefined), 9);
      assert.strictEqual(resolveWorkGzipLevel("9"), 9);
      assert.strictEqual(resolveWorkGzipLevel("11"), 11);
    }),
  );

  it.effect(
    "removes client/.vite manifest and sourcemaps and minifies third-party-licenses.json while keeping runtime web assets",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();
        const src = path.join(root, "src");
        const dst = path.join(root, "client");
        yield* fs.makeDirectory(path.join(src, ".vite"), { recursive: true });
        yield* fs.makeDirectory(path.join(src, "assets"), { recursive: true });
        yield* fs.writeFileString(path.join(src, "index.html"), "<html/>");
        yield* fs.writeFileString(path.join(src, ".vite/manifest.json"), "{}");
        yield* fs.writeFileString(path.join(src, "assets/app.js"), "console.log(1);");
        yield* fs.writeFileString(path.join(src, "assets/app.js.map"), "{}");
        const prettyLicenses = JSON.stringify(
          { entries: [{ name: "example", license: "MIT" }] },
          null,
          2,
        );
        yield* fs.writeFileString(path.join(src, "third-party-licenses.json"), prettyLicenses);

        yield* stageWorkWebClient(src, dst);
        assert.isTrue(yield* fs.exists(path.join(dst, "index.html")));
        assert.isTrue(yield* fs.exists(path.join(dst, "assets/app.js")));
        assert.isFalse(yield* fs.exists(path.join(dst, ".vite")));
        assert.isFalse(yield* fs.exists(path.join(dst, "assets/app.js.map")));
        const stagedLicenses = yield* fs.readFileString(
          path.join(dst, "third-party-licenses.json"),
        );
        assert.isBelow(stagedLicenses.length, prettyLicenses.length);
        assert.deepStrictEqual(JSON.parse(stagedLicenses), JSON.parse(prettyLicenses));
      }).pipe(Effect.scoped),
  );

  it.effect("hardlinks matching BetterOffice .zst fonts so tar stores them once (T4)", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
      const root = yield* fs.makeTempDirectoryScoped();
      const stage = path.join(root, "atum-work-test");
      const clientFont = path.join(stage, "client/assets/NotoSansSC-a1b2c3.otf.zst");
      const serverFont = path.join(
        stage,
        "node_modules/@betteroffice/fonts-cjk/assets/NotoSansSC.otf.zst",
      );
      yield* fs.makeDirectory(path.dirname(clientFont), { recursive: true });
      yield* fs.makeDirectory(path.dirname(serverFont), { recursive: true });
      const payload = "font-zst-payload-".repeat(256);
      yield* fs.writeFileString(clientFont, payload);
      yield* fs.writeFileString(serverFont, payload);

      yield* Effect.promise(() =>
        pruneBetterOfficeServerDuplicates(path.join(stage, "node_modules"), {
          linkClientFonts: true,
          platform: "mac",
          arch: "arm64",
          atumWorkSlim: true,
        }),
      );

      const clientStat = yield* fs.lstat(clientFont);
      const serverStat = yield* fs.lstat(serverFont);
      assert.deepStrictEqual(serverStat.ino, clientStat.ino);

      const archivePath = path.join(root, "fonts.tar.gz");
      const pack = yield* spawner.spawn(
        ChildProcess.make("tar", ["-czf", archivePath, "-C", root, "atum-work-test"]),
      );
      assert.strictEqual(Number(yield* pack.exitCode), 0);

      const list = yield* spawner.spawn(
        ChildProcess.make("tar", ["-tvzf", archivePath], { stdout: "pipe" }),
      );
      const [listing, listExit] = yield* Effect.all(
        [Stream.mkString(Stream.decodeText(list.stdout)), list.exitCode],
        { concurrency: "unbounded" },
      );
      assert.strictEqual(Number(listExit), 0);
      assert.isTrue(
        /^h|link to /m.test(listing),
        `Expected tar listing to record hardlinked font entry:\n${listing}`,
      );
    }).pipe(Effect.scoped),
  );

  it.effect("finishes slim staging without ONNX or node-addon-api", () =>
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
          assert.notProperty(dependencies, "node-addon-api");
          assert.property(dependencies, "ffi-rs");
          assert.property(dependencies, "koffi");
          assert.property(dependencies, "playwright-core");
          assert.property(dependencies, "transcribe-cpp");
          assert.property(dependencies, "@breezystack/lamejs");
          return yield* spawner.spawn(ChildProcess.make(node, ["--version"]));
        }).pipe(Effect.orDie),
      );
      yield* stageWorkRuntimeExternals({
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

  it.effect(
    "stages validated matrix-bridge tree while rejecting missing files, engine-host.mjs, and symlinks",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const root = yield* fs.makeTempDirectoryScoped();

        const validSrc = path.join(root, "valid-src");
        const validDst = path.join(root, "staged-matrix-bridge");
        yield* fs.makeDirectory(path.join(validSrc, "node_modules/sample-pkg"), {
          recursive: true,
        });
        yield* fs.writeFileString(path.join(validSrc, "bridge.mjs"), "export const bridge = 1;\n");
        yield* fs.writeFileString(
          path.join(validSrc, "engine-child.mjs"),
          "export const child = 1;\n",
        );
        yield* fs.writeFileString(
          path.join(validSrc, "node_modules/sample-pkg/index.mjs"),
          "export const ok = true;\n",
        );
        yield* fs.writeFileString(path.join(validSrc, "proof-only.mjs"), "// excluded proof\n");

        yield* stageWorkMatrixBridge(validSrc, validDst);
        assert.isTrue(yield* fs.exists(path.join(validDst, "bridge.mjs")));
        assert.isTrue(yield* fs.exists(path.join(validDst, "engine-child.mjs")));
        assert.isTrue(yield* fs.exists(path.join(validDst, "node_modules/sample-pkg/index.mjs")));
        assert.isFalse(yield* fs.exists(path.join(validDst, "proof-only.mjs")));
        const digest = yield* Effect.promise(() => runtimeDigest(validDst));
        assert.match(digest, /^[0-9a-f]{64}$/u);

        // Missing source directory fails
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(
              stageWorkMatrixBridge(path.join(root, "does-not-exist"), path.join(root, "out-1")),
            ),
          ),
        );

        // Symlink source directory fails
        const linkedSrc = path.join(root, "linked-src");
        yield* fs.symlink(validSrc, linkedSrc);
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(linkedSrc, path.join(root, "out-2"))),
          ),
        );

        // Missing engine-child.mjs fails
        const missingChildSrc = path.join(root, "missing-child");
        yield* fs.makeDirectory(missingChildSrc, { recursive: true });
        yield* fs.writeFileString(path.join(missingChildSrc, "bridge.mjs"), "export {};\n");
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(missingChildSrc, path.join(root, "out-3"))),
          ),
        );

        // Proof-only engine-host.mjs at top level or nested inside node_modules fails
        const hostSrc = path.join(root, "with-host");
        yield* fs.copy(validSrc, hostSrc);
        yield* fs.writeFileString(path.join(hostSrc, "engine-host.mjs"), "// forbidden\n");
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(hostSrc, path.join(root, "out-4"))),
          ),
        );

        const nestedHostSrc = path.join(root, "with-nested-host");
        yield* fs.copy(validSrc, nestedHostSrc);
        yield* fs.writeFileString(
          path.join(nestedHostSrc, "node_modules/sample-pkg/engine-host.mjs"),
          "// forbidden\n",
        );
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(nestedHostSrc, path.join(root, "out-5"))),
          ),
        );

        // Symlink inside staged tree (node_modules or required file) fails
        const symlinkInnerSrc = path.join(root, "with-inner-symlink");
        yield* fs.copy(validSrc, symlinkInnerSrc);
        yield* fs.symlink(
          path.join(symlinkInnerSrc, "bridge.mjs"),
          path.join(symlinkInnerSrc, "node_modules/sample-pkg/link.mjs"),
        );
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(symlinkInnerSrc, path.join(root, "out-6"))),
          ),
        );

        const symlinkRequiredSrc = path.join(root, "with-required-symlink");
        yield* fs.makeDirectory(symlinkRequiredSrc, { recursive: true });
        yield* fs.writeFileString(path.join(symlinkRequiredSrc, "bridge.mjs"), "export {};\n");
        yield* fs.symlink(
          path.join(symlinkRequiredSrc, "bridge.mjs"),
          path.join(symlinkRequiredSrc, "engine-child.mjs"),
        );
        assert.isTrue(
          Exit.isFailure(
            yield* Effect.exit(stageWorkMatrixBridge(symlinkRequiredSrc, path.join(root, "out-7"))),
          ),
        );
      }).pipe(Effect.scoped),
  );
});
