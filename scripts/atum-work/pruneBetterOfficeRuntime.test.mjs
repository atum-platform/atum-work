import * as NodeAssert from "node:assert/strict";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import test from "node:test";

import { pruneBetterOfficeServerDuplicates } from "./pruneBetterOfficeRuntime.ts";

test("pruneBetterOfficeServerDuplicates removes browser WASM, declarations, maps, and optional CJK/intl font packs while preserving native engines, Latin fonts, and licences", async () => {
  const root = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-bo7-prune-"));
  try {
    const nm = NodePath.join(root, "node_modules");
    const write = async (rel, content) => {
      const full = NodePath.join(nm, rel);
      await NodeFSP.mkdir(NodePath.dirname(full), { recursive: true });
      await NodeFSP.writeFile(full, content);
    };

    // Files that MUST be pruned
    await write("@betteroffice/fonts-cjk/assets/NotoSerifSC.otf.zst", "x".repeat(4000));
    await write("@betteroffice/fonts-cjk/package.json", '{"name":"@betteroffice/fonts-cjk"}');
    await write("@betteroffice/fonts-intl/assets/NotoArabic.ttf.zst", "y".repeat(1000));
    await write("@betteroffice/docx/dist/generated/edit/docx_edit_bg.wasm", "w".repeat(2000));
    await write("@betteroffice/pptx/dist/generated/pptx_wasm_bg.wasm", "w".repeat(1500));
    await write("@betteroffice/xlsx/dist/generated/xlsx_wasm_bg.wasm", "w".repeat(1200));
    await write("@betteroffice/docx/dist/index.d.ts", "export {};");
    await write("@betteroffice/docx-native/dist/core.d.mts", "export {};");
    await write("@betteroffice/agents/dist/index.js.map", "{}");

    // Files that MUST be preserved
    await write("@betteroffice/docx-native-darwin-arm64/betteroffice-docx-native.darwin-arm64.node", "native-bin");
    await write("@betteroffice/docx-native-darwin-arm64/LICENSE", "Apache-2.0");
    await write("@betteroffice/docx-native-darwin-arm64/package.json", '{"name":"@betteroffice/docx-native-darwin-arm64"}');
    await write("@betteroffice/fonts-latin/assets/Carlito.ttf.zst", "latin-font");
    await write("@betteroffice/fonts-latin/LICENSE", "OFL-1.1");
    await write("@betteroffice/agents/dist/mcp.js", "export const ok = true;");
    await write("@betteroffice/agents/LICENSE", "Apache-2.0");
    await write("unrelated-pkg/dist/keep.wasm", "keep-me");

    const result = await pruneBetterOfficeServerDuplicates(nm);

    NodeAssert.deepEqual(result.removedDirs, ["@betteroffice/fonts-cjk", "@betteroffice/fonts-intl"]);
    NodeAssert.equal(result.removedFiles, 6);
    NodeAssert.ok(result.bytesReclaimed > 9700);

    const exists = async (rel) => {
      try {
        await NodeFSP.access(NodePath.join(nm, rel));
        return true;
      } catch {
        return false;
      }
    };

    NodeAssert.equal(await exists("@betteroffice/fonts-cjk"), false);
    NodeAssert.equal(await exists("@betteroffice/fonts-intl"), false);
    NodeAssert.equal(await exists("@betteroffice/docx/dist/generated/edit/docx_edit_bg.wasm"), false);
    NodeAssert.equal(await exists("@betteroffice/pptx/dist/generated/pptx_wasm_bg.wasm"), false);
    NodeAssert.equal(await exists("@betteroffice/xlsx/dist/generated/xlsx_wasm_bg.wasm"), false);
    NodeAssert.equal(await exists("@betteroffice/docx/dist/index.d.ts"), false);
    NodeAssert.equal(await exists("@betteroffice/docx-native/dist/core.d.mts"), false);
    NodeAssert.equal(await exists("@betteroffice/agents/dist/index.js.map"), false);

    NodeAssert.equal(
      await exists("@betteroffice/docx-native-darwin-arm64/betteroffice-docx-native.darwin-arm64.node"),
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
