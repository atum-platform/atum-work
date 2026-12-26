// oxlint-disable effecttsgo/node-builtin-import -- verifies source files and Vite patch anchors on disk.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { describe, expect, it } from "vite-plus/test";

import { TRANSFORM_PATCHES } from "../../../vite/atumWorkPatches.mjs";

const webSrc = NodePath.resolve(NodeURL.fileURLToPath(new URL("../..", import.meta.url)));

describe("Work entry cold-start & Vite override anchors", () => {
  it("statically imports shellKit and ConnectAuthShell in Work main entry (no serial dynamic waterfall)", () => {
    const mainSource = NodeFS.readFileSync(
      NodePath.join(webSrc, "atum/overrides/main.tsx"),
      "utf8",
    );
    expect(mainSource).toContain('import ConnectAuthShell from "../ConnectAuthShell"');
    expect(mainSource).toContain('import { bootAtumShell } from "../shellKit"');
    expect(mainSource).toContain('import { startAppServices } from "./appInit"');
    expect(mainSource).toContain("bootAtumShell();");
    expect(mainSource).not.toMatch(/import\s*\(\s*["'][^"']*shellKit/u);
    expect(mainSource).not.toMatch(/import\s*\(\s*["'][^"']*ConnectAuthShell/u);
  });

  it("matches every anchor in vite/atumWorkPatches.mjs against the restored upstream file", () => {
    for (const [relPath, edits] of Object.entries(TRANSFORM_PATCHES)) {
      const fullPath = NodePath.join(webSrc, relPath);
      expect(NodeFS.existsSync(fullPath), `Missing target file: ${relPath}`).toBe(true);
      let code = NodeFS.readFileSync(fullPath, "utf8");
      for (const [index, [target, replacement]] of edits.entries()) {
        expect(code.split(target), `${relPath} anchor #${index + 1} must be unique`).toHaveLength(
          2,
        );
        code = code.replace(target, () => replacement);
      }
    }
  });
});
