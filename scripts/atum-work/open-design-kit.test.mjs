import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as WorkTest from "./testRunner.mjs";
import { checkVendoredLicenses, VENDORED_PROVENANCE } from "./license-gate.mjs";

import {
  checkGeneratedBridge,
  checkOpenDesignKit,
  generatedBridgePath,
  openDesignDir,
  OPEN_DESIGN_PIN,
} from "./open-design-kit.mjs";

function scratchCopy(t) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-open-design-"));
  WorkTest.afterTest(t, () => NodeFS.rmSync(dir, { recursive: true, force: true }));
  for (const file of NodeFS.readdirSync(openDesignDir)) {
    NodeFS.copyFileSync(NodePath.join(openDesignDir, file), NodePath.join(dir, file));
  }
  return dir;
}

WorkTest.test("the vendored edit-mode files are the pinned upstream's, byte for byte", async () => {
  const kit = checkOpenDesignKit();
  NodeAssert.equal(kit.repository, "https://github.com/nexu-io/open-design");
  NodeAssert.equal(kit.tag, "open-design-v0.27.3");
  NodeAssert.equal(kit.commit, "2fadcd53cdd628e4e5f771f31a7298c15a288658");
  NodeAssert.equal(kit.license, "Apache-2.0");
  NodeAssert.deepEqual(OPEN_DESIGN_PIN.tag, kit.tag);
  await checkGeneratedBridge();
});

WorkTest.test("one changed byte in a vendored file fails the check", (t) => {
  const dir = scratchCopy(t);
  const file = NodePath.join(dir, "source-patches.ts");
  const bytes = NodeFS.readFileSync(file);
  bytes[bytes.length - 2] ^= 1;
  NodeFS.writeFileSync(file, bytes);
  NodeAssert.throws(
    () => checkOpenDesignKit(dir),
    /SHA-256 mismatch in vendored source-patches\.ts/,
  );
});

WorkTest.test("an extra file in the vendor dir fails the check", (t) => {
  const dir = scratchCopy(t);
  NodeFS.writeFileSync(NodePath.join(dir, "adapter.ts"), "export {};\n");
  NodeAssert.throws(() => checkOpenDesignKit(dir), /Unexpected files in the vendor dir/);
});

WorkTest.test("the license gate rejects drift even with regenerated provenance", (t) => {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-licenses-"));
  WorkTest.afterTest(t, () => NodeFS.rmSync(root, { recursive: true, force: true }));
  const manifest = NodePath.join(root, VENDORED_PROVENANCE[0]);
  const dir = NodePath.dirname(manifest);
  NodeFS.cpSync(openDesignDir, dir, { recursive: true });
  NodeFS.writeFileSync(NodePath.join(root, "NOTICE"), OPEN_DESIGN_PIN.repository);
  const file = NodePath.join(dir, "LICENSE");
  const bytes = NodeFS.readFileSync(file);
  bytes[0] ^= 1;
  NodeFS.writeFileSync(file, bytes);
  NodeAssert.throws(() => checkVendoredLicenses(root), /SHA-256 mismatch in vendored LICENSE/);
  const provenance = JSON.parse(NodeFS.readFileSync(manifest, "utf8"));
  provenance.files.LICENSE.sha256 = NodeCrypto.hash("sha256", bytes);
  NodeFS.writeFileSync(manifest, JSON.stringify(provenance));
  NodeAssert.throws(() => checkVendoredLicenses(root), /LICENSE differs from the pinned digest/);
});

WorkTest.test("a hand edit to the generated server bridge fails the check", async (t) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-open-design-bridge-"));
  WorkTest.afterTest(t, () => NodeFS.rmSync(dir, { recursive: true, force: true }));
  const target = NodePath.join(dir, "bridge.generated.ts");
  NodeFS.writeFileSync(
    target,
    NodeFS.readFileSync(generatedBridgePath, "utf8").replace("enabled", "Enabled"),
  );
  await NodeAssert.rejects(
    () => checkGeneratedBridge(openDesignDir, target),
    /differs from the vendored bridge/,
  );
});
