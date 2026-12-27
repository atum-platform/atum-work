import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as WorkTest from "./testRunner.mjs";
import { checkPetKit } from "./pet-kit.mjs";
import { checkAtumPalette } from "./theme.mjs";

const repo = NodePath.resolve(import.meta.dirname, "../..");

WorkTest.test("vendored pet-kit matches provenance digests", () => {
  const result = checkPetKit();
  NodeAssert.ok(result.count > 0);
  NodeAssert.match(result.commit, /^[0-9a-f]{40}$/u);
});

WorkTest.test("bundled Atum palette passes theme schema check", () => {
  const theme = JSON.parse(
    NodeFS.readFileSync(NodePath.join(repo, "atum-work/theme/atum.json"), "utf8"),
  );
  NodeAssert.equal(checkAtumPalette(theme).version, 1);
});
