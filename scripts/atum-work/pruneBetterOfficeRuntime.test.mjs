import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  BETTEROFFICE_RUNTIME_FONT_OVERRIDES,
  pruneBetterOfficeServerDuplicates,
} from "./pruneBetterOfficeRuntime.ts";

const test = process.env.VITEST ? (await import("vite-plus/test")).test : NodeTest.test;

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
    await write("@betteroffice/fonts-latin/assets/Carlito.ttf.zst", "latin-font");
    await write("@betteroffice/fonts-latin/LICENSE", "OFL-1.1");
    await write("@betteroffice/agents/dist/mcp.js", "export const ok = true;");
    await write("@betteroffice/agents/LICENSE", "Apache-2.0");
    await write("unrelated-pkg/dist/keep.wasm", "keep-me");

    const result = await pruneBetterOfficeServerDuplicates(nm, { linkClientFonts: true });
    NodeAssert.deepEqual(result.removedDirs, ["@betteroffice/fonts-cjk/assets/NotoSerifSC"]);
    NodeAssert.equal(result.removedFiles, 8);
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
