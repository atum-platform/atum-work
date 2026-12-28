import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { test } from "./testRunner.mjs";

import {
  BETTEROFFICE_RUNTIME_FONT_OVERRIDES,
  filterAtumWorkRuntimeExternals,
  pruneBetterOfficeServerDuplicates,
} from "./pruneBetterOfficeRuntime.ts";

test("prunes browser engines and shares identical whole fonts without breaking native package paths", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-bo7-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    await write("../client/assets/NotoSerifSC.otf-a1b2c3.zst", "x".repeat(4000));
    await write("../client/assets/NotoArabic.ttf-a1b2c3.zst", "z".repeat(1000));
    await write("../client/assets/Carlito.ttf-a1b2c3.zst", "latin-font-same");
    await write("@betteroffice/fonts-cjk/assets/NotoSerifSC/core.zst", "slice");
    await write("@betteroffice/fonts/dist/decoder/fontpack.wasm", "decoder");
    await write("@betteroffice/fonts-cjk/assets/NotoSerifSC.otf.zst", "x".repeat(4000));
    await write("@betteroffice/fonts-cjk/package.json", '{"name":"@betteroffice/fonts-cjk"}');
    await write("@betteroffice/fonts-intl/assets/NotoArabic.ttf.zst", "y".repeat(1000));
    await write("@betteroffice/docx/dist/generated/edit/docx_edit_bg.wasm", "w".repeat(2000));
    await write("@betteroffice/pptx/dist/generated/pptx_wasm_bg.wasm", "w".repeat(1500));
    await write("@betteroffice/xlsx/dist/generated/xlsx_wasm_bg.wasm", "w".repeat(1200));
    await write("@betteroffice/docx/dist/index.d.ts", "export {};");
    await write("@betteroffice/docx-native/dist/core.d.mts", "export {};");
    await write("@betteroffice/agents/dist/index.js.map", "{}");

    await write(
      "@betteroffice/docx-native-darwin-arm64/betteroffice-docx-native.darwin-arm64.node",
      "native-bin",
    );
    await write("@betteroffice/docx-native-darwin-arm64/LICENSE", "Apache-2.0");
    await write(
      "@betteroffice/docx-native-darwin-arm64/package.json",
      '{"name":"@betteroffice/docx-native-darwin-arm64"}',
    );
    await write("@betteroffice/fonts-latin/assets/Carlito.ttf.zst", "latin-font-same");
    await write("@betteroffice/fonts-latin/LICENSE", "OFL-1.1");
    await write("@betteroffice/agents/dist/mcp.js", "export const ok = true;");
    await write("@betteroffice/agents/LICENSE", "Apache-2.0");
    await write("unrelated-pkg/dist/keep.wasm", "keep-me");
    await write("unrelated-pkg/dist/types.d.ts", "export type X = 1;");
    await write("unrelated-pkg/dist/index.js.map", '{"version":3}');
    await write("unrelated-pkg/README.md", "# Unrelated Package Docs");
    await write("unrelated-pkg/CHANGELOG.markdown", "## 1.0.0");
    await write("unrelated-pkg/LICENSE.md", "MIT License");
    await write("unrelated-pkg/NOTICE.md", "Third-party notice");
    await write("unrelated-pkg/COPYING.markdown", "Copyright");
    await write("unrelated-pkg/ThirdPartyNotices.md", "Notice");
    await write("playwright-core/lib/tools/skills/playwright-cli/SKILL.md", "Skill");
    await write("playwright-core/lib/tools/skills/playwright-cli/references/tracing.md", "Trace");

    const result = await pruneBetterOfficeServerDuplicates(nm, { linkClientFonts: true });
    NodeAssert.deepEqual(result.removedDirs, ["@betteroffice/fonts-cjk/assets/NotoSerifSC"]);
    NodeAssert.equal(result.removedFiles, 13);
    NodeAssert.ok(result.bytesReclaimed > 8700);

    const exists = async (rel) => {
      try {
        await NodeFSP.access(NodePath.join(nm, rel));
        return true;
      } catch {
        return false;
      }
    };

    const client = await NodeFSP.stat(
      NodePath.join(root, "client/assets/NotoSerifSC.otf-a1b2c3.zst"),
    );
    const server = await NodeFSP.lstat(
      NodePath.join(nm, "@betteroffice/fonts-cjk/assets/NotoSerifSC.otf.zst"),
    );
    NodeAssert.ok(server.isFile());
    NodeAssert.equal(server.ino, client.ino);
    const clientLatin = await NodeFSP.stat(
      NodePath.join(root, "client/assets/Carlito.ttf-a1b2c3.zst"),
    );
    const serverLatin = await NodeFSP.lstat(
      NodePath.join(nm, "@betteroffice/fonts-latin/assets/Carlito.ttf.zst"),
    );
    NodeAssert.ok(serverLatin.isFile());
    NodeAssert.equal(serverLatin.ino, clientLatin.ino);
    NodeAssert.equal(await exists("@betteroffice/fonts-cjk/assets/NotoSerifSC"), false);
    NodeAssert.equal(await exists("@betteroffice/fonts-cjk/package.json"), true);
    NodeAssert.equal(await exists("@betteroffice/fonts/dist/decoder/fontpack.wasm"), true);
    NodeAssert.equal(
      await NodeFSP.readFile(
        NodePath.join(nm, "@betteroffice/fonts-intl/assets/NotoArabic.ttf.zst"),
        "utf8",
      ),
      "y".repeat(1000),
    );
    NodeAssert.equal(
      await exists("@betteroffice/docx/dist/generated/edit/docx_edit_bg.wasm"),
      false,
    );
    NodeAssert.equal(await exists("@betteroffice/pptx/dist/generated/pptx_wasm_bg.wasm"), false);
    NodeAssert.equal(await exists("@betteroffice/xlsx/dist/generated/xlsx_wasm_bg.wasm"), false);
    NodeAssert.equal(await exists("@betteroffice/docx/dist/index.d.ts"), false);
    NodeAssert.equal(await exists("@betteroffice/docx-native/dist/core.d.mts"), false);
    NodeAssert.equal(await exists("@betteroffice/agents/dist/index.js.map"), false);

    NodeAssert.equal(
      await exists(
        "@betteroffice/docx-native-darwin-arm64/betteroffice-docx-native.darwin-arm64.node",
      ),
      true,
    );
    NodeAssert.equal(await exists("@betteroffice/docx-native-darwin-arm64/LICENSE"), true);
    NodeAssert.equal(await exists("@betteroffice/fonts-latin/assets/Carlito.ttf.zst"), true);
    NodeAssert.equal(await exists("@betteroffice/fonts-latin/LICENSE"), true);
    NodeAssert.equal(await exists("@betteroffice/agents/dist/mcp.js"), true);
    NodeAssert.equal(await exists("@betteroffice/agents/LICENSE"), true);
    NodeAssert.equal(await exists("unrelated-pkg/dist/keep.wasm"), true);
    NodeAssert.equal(await exists("unrelated-pkg/dist/types.d.ts"), false);
    NodeAssert.equal(await exists("unrelated-pkg/dist/index.js.map"), false);
    NodeAssert.equal(await exists("unrelated-pkg/README.md"), false);
    NodeAssert.equal(await exists("unrelated-pkg/CHANGELOG.markdown"), false);
    NodeAssert.equal(await exists("unrelated-pkg/LICENSE.md"), true);
    NodeAssert.equal(await exists("unrelated-pkg/NOTICE.md"), true);
    NodeAssert.equal(await exists("unrelated-pkg/COPYING.markdown"), true);
    NodeAssert.equal(await exists("unrelated-pkg/ThirdPartyNotices.md"), true);
    NodeAssert.equal(
      await exists("playwright-core/lib/tools/skills/playwright-cli/SKILL.md"),
      true,
    );
    NodeAssert.equal(
      await exists("playwright-core/lib/tools/skills/playwright-cli/references/tracing.md"),
      true,
    );
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

test("pruneBetterOfficeServerDuplicates is a clean no-op when @betteroffice is absent", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-bo7-noop-"));
  try {
    const result = await pruneBetterOfficeServerDuplicates(NodePath.join(root, "node_modules"));
    NodeAssert.deepEqual(result, { removedDirs: [], removedFiles: 0, bytesReclaimed: 0 });
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

test("BETTEROFFICE_RUNTIME_FONT_OVERRIDES stays aligned with apps/web font pins", async () => {
  const webPkgPath = NodePath.resolve(import.meta.dirname, "../../apps/web/package.json");
  const webPkg = JSON.parse(await NodeFSP.readFile(webPkgPath, "utf8"));
  const expected = webPkg.dependencies["@betteroffice/fonts"];
  NodeAssert.equal(typeof expected, "string");
  NodeAssert.equal(webPkg.dependencies["@betteroffice/fonts-cjk"], expected);
  for (const pkg of [
    "@betteroffice/fonts",
    "@betteroffice/fonts-latin",
    "@betteroffice/fonts-cjk",
    "@betteroffice/fonts-intl",
  ]) {
    NodeAssert.equal(BETTEROFFICE_RUNTIME_FONT_OVERRIDES[pkg], expected);
  }
});

test("slim externals keep dictation and read-aloud alongside Playwright, native addons, BetterOffice, and provider SDKs", () => {
  const input = {
    "playwright-core": "1.52.0",
    "node-pty": "1.2.0",
    "@ff-labs/fff-node": "0.11.0",
    "@betteroffice/agents": "0.4.0",
    "@cursor/sdk": "1.5.5",
    koffi: "2.9.0",
    "ffi-rs": "1.0.0",
    "@napi-rs/keyring": "1.2.0",
    "onnxruntime-node": "1.31.1",
    "onnxruntime-common": "1.31.1",
    "transcribe-cpp": "0.1.0",
    "@transcribe-cpp/darwin-arm64-metal": "0.1.0",
    "speech-rule-engine": "4.0.0",
    "@xmldom/xmldom": "0.9.0",
    commander: "12.0.0",
    "wicked-good-xpath": "1.3.0",
    "@breezystack/lamejs": "1.2.1",
    "@clerk/electron-passkeys": "0.0.3",
  };
  const filtered = filterAtumWorkRuntimeExternals(input);
  NodeAssert.deepEqual(Object.keys(filtered).toSorted(), [
    "@betteroffice/agents",
    "@breezystack/lamejs",
    "@cursor/sdk",
    "@ff-labs/fff-node",
    "@napi-rs/keyring",
    "@transcribe-cpp/darwin-arm64-metal",
    "ffi-rs",
    "koffi",
    "node-pty",
    "playwright-core",
    "transcribe-cpp",
  ]);

  const macFiltered = filterAtumWorkRuntimeExternals(
    {
      ...input,
      "@yuuang/ffi-rs-darwin-arm64": "1.3.2",
      "@yuuang/ffi-rs-win32-x64-msvc": "1.3.2",
      "@koromix/koffi-darwin-arm64": "3.3.6",
      "@koromix/koffi-darwin-x64": "3.3.6",
      "@koromix/koffi-linux-x64": "3.3.6",
    },
    { platform: "mac" },
  );
  NodeAssert.deepEqual(Object.keys(macFiltered).toSorted(), [
    "@betteroffice/agents",
    "@breezystack/lamejs",
    "@cursor/sdk",
    "@ff-labs/fff-node",
    "@koromix/koffi-darwin-arm64",
    "@koromix/koffi-darwin-x64",
    "@napi-rs/keyring",
    "@transcribe-cpp/darwin-arm64-metal",
    "@yuuang/ffi-rs-darwin-arm64",
    "ffi-rs",
    "koffi",
    "node-pty",
    "playwright-core",
    "transcribe-cpp",
  ]);
});

test("slim macOS staging preserves checkout and speech bindings and manifest-matched whole fonts", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-wave3-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    // Protected assets (MUST NEVER be pruned)
    await write("transcribe-cpp/index.js", "export const transcribe = true;");
    await write("@transcribe-cpp/darwin-arm64-metal/transcribe.node", "metal-addon");
    await write("@breezystack/lamejs/lame.min.js", "lame");
    await write("playwright-core/lib/coreBundle.js", "core");
    await write("playwright-core/lib/utilsBundle.js", "utils");
    await write("playwright-core/browsers.json", '{"browsers":[]}');
    await write("playwright-core/lib/tools/skills/playwright-cli/SKILL.md", "# Skill");
    await write("@betteroffice/docx-native-darwin-arm64/docx.node", "docx-native");
    await write("@betteroffice/pptx-native-darwin-arm64/pptx.node", "pptx-native");
    await write("@betteroffice/xlsx-native-darwin-arm64/xlsx.node", "xlsx-native");
    await write("@betteroffice/fonts-cjk/assets/NotoSansSC-Regular.otf.zst", "sans-sc");
    await write("@betteroffice/fonts-cjk/assets/NotoSansTC-Regular.otf.zst", "sans-tc");
    await write("@betteroffice/fonts-cjk/assets/NotoSansJP-Regular.otf.zst", "sans-jp");
    await write("@cursor/sdk/dist/cjs/index.js", "cjs-entry");

    await write("@cursor/sdk/dist/bundled/index.js", "bundled-entry");
    await write("@cursor/sdk/dist/esm/index.js", "esm-entry");

    // Prunable Wave 3 targets
    await write("playwright-core/lib/vite/traceViewer/index.html", "<html/>");
    await write("playwright-core/lib/vite/dashboard/app.js", "dash");
    await write("playwright-core/lib/vite/recorder/app.js", "rec");
    await write("playwright-core/lib/vite/htmlReport/index.html", "<html/>");
    await write("zod/src/index.ts", "export const z = 1;");
    await write("zod/v4/index.js", "export const z = 1;");
    await write("node-pty/third_party/conpty/conpty.cc", "win");
    await write("node-pty/src/unix/pty.cc", "src");
    await write("node-addon-api/napi.h", "// header");
    await write("ffi-rs/index.js", "ffi");
    await write("@yuuang/ffi-rs-darwin-arm64/index.node", "bin");
    await write("@yuuang/ffi-rs-win32-x64-msvc/index.node", "foreign");
    await write("koffi/index.cjs", "koffi");
    await write("@koromix/koffi-linux-x64/koffi.node", "foreign");
    await write("@koromix/koffi-darwin-arm64/koffi.node", "bin");
    await write("@betteroffice/fonts-cjk/assets/NotoSerifSC-Regular.otf.zst", "serif-sc-big");
    await write("@betteroffice/fonts-cjk/assets/NotoSansKR-Regular.otf.zst", "sans-kr-big");
    await write("@betteroffice/fonts-cjk/assets/NotoSansKR-Regular/core.zst", "kr-slice");

    await pruneBetterOfficeServerDuplicates(nm, {
      linkClientFonts: true,
      platform: "mac",
      atumWorkSlim: true,
    });

    const exists = async (rel) =>
      NodeFSP.access(NodePath.join(nm, rel)).then(
        () => true,
        () => false,
      );

    // Every protected asset remains 100% intact
    for (const keep of [
      "ffi-rs/index.js",
      "@yuuang/ffi-rs-darwin-arm64/index.node",
      "koffi/index.cjs",
      "@koromix/koffi-darwin-arm64/koffi.node",
      "transcribe-cpp/index.js",
      "@transcribe-cpp/darwin-arm64-metal/transcribe.node",
      "@breezystack/lamejs/lame.min.js",
      "playwright-core/lib/coreBundle.js",
      "playwright-core/lib/utilsBundle.js",
      "playwright-core/browsers.json",
      "playwright-core/lib/tools/skills/playwright-cli/SKILL.md",
      "@betteroffice/docx-native-darwin-arm64/docx.node",
      "@betteroffice/pptx-native-darwin-arm64/pptx.node",
      "@betteroffice/xlsx-native-darwin-arm64/xlsx.node",
      "@betteroffice/fonts-cjk/assets/NotoSansSC-Regular.otf.zst",
      "@betteroffice/fonts-cjk/assets/NotoSansTC-Regular.otf.zst",
      "@betteroffice/fonts-cjk/assets/NotoSansJP-Regular.otf.zst",
      "@cursor/sdk/dist/cjs/index.js",
      "@cursor/sdk/dist/bundled/index.js",
      "@cursor/sdk/dist/esm/index.js",
      "zod/v4/index.js",
    ]) {
      NodeAssert.equal(await exists(keep), true, `protected asset must stay: ${keep}`);
    }

    for (const [face, bytes] of [
      ["NotoSerifSC", "serif-sc-big"],
      ["NotoSansKR", "sans-kr-big"],
      ["NotoSansSC", "sans-sc"],
    ]) {
      const file = NodePath.join(nm, `@betteroffice/fonts-cjk/assets/${face}-Regular.otf.zst`);
      NodeAssert.equal(await NodeFSP.readFile(file, "utf8"), bytes);
    }

    // Every prunable target is gone
    for (const gone of [
      "playwright-core/lib/vite/traceViewer",
      "playwright-core/lib/vite/dashboard",
      "playwright-core/lib/vite/recorder",
      "playwright-core/lib/vite/htmlReport",
      "zod/src",
      "node-pty/third_party/conpty",
      "node-pty/src",
      "node-addon-api/napi.h",
      "@yuuang/ffi-rs-win32-x64-msvc",
      "@koromix/koffi-linux-x64",
      "@betteroffice/fonts-cjk/assets/NotoSansKR-Regular",
    ]) {
      NodeAssert.equal(await exists(gone), false, `prunable target must be removed: ${gone}`);
    }
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

test("macOS arch-aware pruning removes foreign node-pty prebuilds and koffi build files while preserving runtime bridges", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-wave4-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    // node-pty prebuilds across all platforms and arches
    await write("node-pty/prebuilds/darwin-arm64/pty.node", "arm64-pty");
    await write("node-pty/prebuilds/darwin-arm64/spawn-helper", "helper");
    await write("node-pty/prebuilds/darwin-x64/pty.node", "x64-pty");
    await write("node-pty/deps/winpty/winpty.cc", "// winpty");
    await write("node-pty/build/Release/pty.node", "duplicate-build-pty");
    await write("playwright-core/lib/vite/customPanel/app.js", "non-runtime-ui");
    await write("node-pty/prebuilds/win32-x64/conpty.pdb", "x".repeat(5000));
    await write("node-pty/prebuilds/win32-arm64/conpty.node", "win-arm64");
    await write("node-pty/prebuilds/linux-x64/pty.node", "linux-x64");
    await write("node-pty/prebuilds/linux-arm64/pty.node", "linux-arm64");

    // koffi runtime JS vs build-from-source assets
    await write("koffi/index.js", 'export * from "./src/koffi/index.js";');
    await write("koffi/index.cjs", 'module.exports = require("./src/koffi/index.cjs");');
    await write("koffi/lib/runtime-note.txt", "keep-lib-dir");
    await write("koffi/src/koffi/index.js", 'import { loadStatic } from "./src/static.js";');
    await write("koffi/src/koffi/index.cjs", 'const s = require("./src/static.cjs");');
    await write("koffi/src/koffi/src/static.js", "export const loadStatic = () => null;");
    await write("koffi/src/koffi/src/static.cjs", "exports.loadStatic = () => null;");
    await write("koffi/src/koffi/src/ffi.cc", "// c++ source");
    await write("koffi/src/koffi/src/ffi.hh", "// c++ header");
    await write("koffi/src/koffi/src/trampolines.cjs", "// codegen");
    await write("koffi/src/koffi/CMakeLists.txt", "cmake");
    await write("koffi/vendor/node-addon-api/napi.h", "// header");
    await write("koffi/doc/index.md", "# docs");
    await write("koffi/cnoke.cjs", "// build tool");

    // Native bindings (target darwin-arm64 vs foreign darwin-x64/win32)
    await write("@koromix/koffi-darwin-arm64/koffi.node", "koffi-arm64");
    await write("@koromix/koffi-darwin-x64/koffi.node", "koffi-x64");
    await write("@yuuang/ffi-rs-darwin-arm64/index.node", "ffi-arm64");
    await write("@yuuang/ffi-rs-darwin-x64/index.node", "ffi-x64");

    // zod runtime files required by @cursor/sdk (zod/v3) and zod/v4/classic/external (locales)
    await write("zod/v3/index.cjs", "module.exports = {};");
    await write("zod/v4/locales/en.js", "export default () => ({});");
    await write("zod/src/index.ts", "export {};");

    const result = await pruneBetterOfficeServerDuplicates(nm, {
      linkClientFonts: false,
      platform: "mac",
      arch: "arm64",
      atumWorkSlim: true,
    });

    const exists = async (rel) =>
      NodeFSP.access(NodePath.join(nm, rel)).then(
        () => true,
        () => false,
      );

    for (const keep of [
      "node-pty/prebuilds/darwin-arm64/pty.node",
      "node-pty/prebuilds/darwin-arm64/spawn-helper",
      "koffi/index.js",
      "koffi/index.cjs",
      "koffi/lib/runtime-note.txt",
      "koffi/src/koffi/index.js",
      "koffi/src/koffi/index.cjs",
      "koffi/src/koffi/src/static.js",
      "koffi/src/koffi/src/static.cjs",
      "@koromix/koffi-darwin-arm64/koffi.node",
      "@yuuang/ffi-rs-darwin-arm64/index.node",
      "zod/v3/index.cjs",
      "zod/v4/locales/en.js",
    ]) {
      NodeAssert.equal(await exists(keep), true, `protected asset must stay: ${keep}`);
    }

    for (const gone of [
      "node-pty/prebuilds/darwin-x64",
      "node-pty/prebuilds/win32-x64",
      "node-pty/prebuilds/win32-arm64",
      "node-pty/prebuilds/linux-x64",
      "node-pty/prebuilds/linux-arm64",
      "node-pty/deps",
      "node-pty/build",
      "playwright-core/lib/vite/customPanel",
      "koffi/vendor",
      "koffi/doc",
      "koffi/cnoke.cjs",
      "koffi/src/koffi/CMakeLists.txt",
      "koffi/src/koffi/src/ffi.cc",
      "koffi/src/koffi/src/ffi.hh",
      "koffi/src/koffi/src/trampolines.cjs",
      "@koromix/koffi-darwin-x64",
      "@yuuang/ffi-rs-darwin-x64",
      "zod/src",
    ]) {
      NodeAssert.equal(await exists(gone), false, `prunable target must be removed: ${gone}`);
    }
    NodeAssert.ok(result.bytesReclaimed > 5000);
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

test("Wave 7 pruning removes foreign koffi/build/koffi/*, playwright-core non-runtime subtrees, .ts sources, and package test/docs dirs", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-wave7-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    // Koffi multi-platform prebuilt binaries inside single package
    await write("koffi/build/koffi/darwin_arm64/koffi.node", "keep-arm64");
    await write("koffi/build/koffi/darwin_x64/koffi.node", "drop-x64");
    await write("koffi/build/koffi/linux_x64/koffi.node", "drop-linux");
    await write("koffi/build/koffi/win32_x64/koffi.node", "drop-win");
    await write("koffi/src/koffi/index.js", "keep-koffi-src");

    // Foreign scoped native bindings
    await write("@cursor/sdk-darwin-arm64/cursor.node", "keep-cursor-arm64");
    await write("@cursor/sdk-linux-x64/cursor.node", "drop-cursor-linux");
    await write("@transcribe-cpp/darwin-arm64-metal/transcribe.node", "keep-transcribe");
    await write("@transcribe-cpp/linux-x64/transcribe.node", "drop-transcribe");
    await write("@ff-labs/fff-bin-darwin-arm64/fff.node", "keep-fff");
    await write("@ff-labs/fff-bin-win32-x64-msvc/fff.node", "drop-fff");
    await write("@napi-rs/keyring-darwin-arm64/keyring.node", "keep-keyring");
    await write("@napi-rs/keyring-darwin-x64/keyring.node", "drop-keyring");

    // An incomplete target prebuild must not displace the usable native build.
    await write("node-pty/prebuilds/darwin-arm64/pty.node", "target");
    await write("node-pty/build/Release/spawn-helper", "only-helper");
    await write("playwright-core/lib/third_party/runtime.js", "keep-js");
    // Playwright-core prunable vs protected paths
    await write("playwright-core/bin/reinstall_chrome_beta_mac.sh", "#!/bin/sh");
    await write("playwright-core/types/types.d.ts", "export {};");
    await write("playwright-core/lib/third_party/README.md", "# third party");
    await write("playwright-core/lib/coreBundle.js", "keep-core");
    await write("playwright-core/lib/utilsBundle.js", "keep-utils");
    await write("playwright-core/browsers.json", "{}");
    await write("playwright-core/lib/tools/skills/playwright-cli/SKILL.md", "keep-skill");

    // Build-only node-addon-api, raw .ts sources, and package-level test/docs/examples dirs
    await write("node-addon-api/index.js", "module.exports = {};");
    await write("@bufbuild/protobuf/src/message.ts", "export const x = 1;");
    await write("@bufbuild/protobuf/dist/esm/message.js", "export const x = 1;");
    await write("some-pkg/test/unit.js", "test");
    await write("some-pkg/tests/spec.js", "test");
    await write("some-pkg/__tests__/foo.js", "test");
    await write("some-pkg/docs/guide.md", "docs");
    await write("some-pkg/examples/demo.js", "demo");
    await write("some-pkg/dist/index.js", "keep-runtime");

    await pruneBetterOfficeServerDuplicates(nm, {
      linkClientFonts: false,
      platform: "mac",
      arch: "arm64",
      atumWorkSlim: true,
    });

    const exists = async (rel) =>
      NodeFSP.access(NodePath.join(nm, rel)).then(
        () => true,
        () => false,
      );

    for (const keep of [
      "node-pty/build/Release/spawn-helper",
      "playwright-core/lib/third_party/runtime.js",
      "koffi/build/koffi/darwin_arm64/koffi.node",
      "koffi/src/koffi/index.js",
      "@cursor/sdk-darwin-arm64/cursor.node",
      "@transcribe-cpp/darwin-arm64-metal/transcribe.node",
      "@ff-labs/fff-bin-darwin-arm64/fff.node",
      "@napi-rs/keyring-darwin-arm64/keyring.node",
      "playwright-core/lib/coreBundle.js",
      "playwright-core/lib/utilsBundle.js",
      "playwright-core/browsers.json",
      "playwright-core/lib/tools/skills/playwright-cli/SKILL.md",
      "@bufbuild/protobuf/dist/esm/message.js",
      "some-pkg/dist/index.js",
    ]) {
      NodeAssert.equal(await exists(keep), true, `must keep: ${keep}`);
    }

    for (const gone of [
      "koffi/build/koffi/darwin_x64",
      "koffi/build/koffi/linux_x64",
      "koffi/build/koffi/win32_x64",
      "@cursor/sdk-linux-x64",
      "@transcribe-cpp/linux-x64",
      "@ff-labs/fff-bin-win32-x64-msvc",
      "@napi-rs/keyring-darwin-x64",
      "playwright-core/bin",
      "playwright-core/types",
      "node-addon-api",
      "@bufbuild/protobuf/src/message.ts",
      "some-pkg/test",
      "some-pkg/tests",
      "some-pkg/__tests__",
      "some-pkg/docs",
      "some-pkg/examples",
    ]) {
      NodeAssert.equal(await exists(gone), false, `must prune: ${gone}`);
    }
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});

test("Wave 8 pruning removes build artifacts, benchmark/coverage/.github dirs, koffi/src/cnoke, and .dSYM bundles while preserving runtime files", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-wave8-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    // Prunable Wave 8 artifacts
    await write("native-pkg/build/obj.o", "obj");
    await write("native-pkg/build/libfoo.a", "archive");
    await write("native-pkg/build/foo.pdb", "pdb");
    await write("native-pkg/build/foo.lib", "lib");
    await write("native-pkg/build/foo.exp", "exp");
    await write("native-pkg/tsconfig.tsbuildinfo", "{}");
    await write("native-pkg/asm/trampoline.asm", "nop");
    await write("native-pkg/asm/trampoline.S", "nop");
    await write("native-pkg/index.js.flow", "// @flow");
    await write("native-pkg/native.node.dSYM/Contents/Info.plist", "<plist/>");
    await write("native-pkg/benchmark/bench.js", "bench");
    await write("native-pkg/benchmarks/bench2.js", "bench2");
    await write("native-pkg/coverage/lcov.info", "lcov");
    await write("native-pkg/.github/workflows/ci.yml", "ci");
    await write("koffi/src/cnoke/cnoke.js", "build tool");

    // Protected runtime files
    await write("native-pkg/build/native.node", "addon");
    await write("native-pkg/build/libfoo.dylib", "dylib");
    await write("native-pkg/dist/index.mjs", "export const ok = 1;");
    await write("native-pkg/LICENSE", "MIT");
    await write("native-pkg/docs/LICENSE.third-party", "MIT");
    await write("native-pkg/examples/addon.node", "native");
    await write("playwright-core/skills/browser/README.md", "instructions");
    await write("koffi/build/koffi/darwin_arm64/koffi.node", "koffi-bin");
    await write("koffi/src/koffi/src/static.js", "export const loadStatic = () => null;");

    await pruneBetterOfficeServerDuplicates(nm, {
      linkClientFonts: false,
      platform: "mac",
      arch: "arm64",
      atumWorkSlim: true,
    });

    const exists = async (rel) =>
      NodeFSP.access(NodePath.join(nm, rel)).then(
        () => true,
        () => false,
      );

    for (const keep of [
      "native-pkg/build/native.node",
      "native-pkg/build/libfoo.dylib",
      "native-pkg/dist/index.mjs",
      "native-pkg/LICENSE",
      "native-pkg/docs/LICENSE.third-party",
      "native-pkg/examples/addon.node",
      "playwright-core/skills/browser/README.md",
      "koffi/build/koffi/darwin_arm64/koffi.node",
      "koffi/src/koffi/src/static.js",
    ]) {
      NodeAssert.equal(await exists(keep), true, `must keep: ${keep}`);
    }

    for (const gone of [
      "native-pkg/build/obj.o",
      "native-pkg/build/libfoo.a",
      "native-pkg/build/foo.pdb",
      "native-pkg/build/foo.lib",
      "native-pkg/build/foo.exp",
      "native-pkg/tsconfig.tsbuildinfo",
      "native-pkg/asm/trampoline.asm",
      "native-pkg/asm/trampoline.S",
      "native-pkg/index.js.flow",
      "native-pkg/native.node.dSYM",
      "native-pkg/benchmark",
      "native-pkg/benchmarks",
      "native-pkg/coverage",
      "native-pkg/.github",
      "koffi/src/cnoke",
    ]) {
      NodeAssert.equal(await exists(gone), false, `must prune: ${gone}`);
    }
  } finally {
    await NodeFSP.rm(root, { recursive: true, force: true });
  }
});
