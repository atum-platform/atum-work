import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import {
  checkGeneratedBridge,
  checkOpenDesignKit,
  generatedBridgePath,
  openDesignDir,
  OPEN_DESIGN_PIN,
} from "./open-design-kit.mjs";

// The vendored files are open-design-v0.27.3's; a re-vendor that changes them updates these on purpose.
const DIGESTS = {
  "bridge.ts": "aed1454f4dda8b85d5200c0f52d4efe5a0159c619014ac554840363579d4527c",
  "source-patches.ts": "7a9cb90147f24754e6acad9f057f1dfaa378f4941c6fb9a7ad566fe603971a14",
  "types.ts": "35706abcab7d8fca94d682d193a1490a4c2f2d44462b2683ba28597dd3b4c412",
  LICENSE: "9d95806a26532623360eb84bb17d298f394b55ef73fb4c0796d99b4319b2b0da",
};

function scratchCopy(t) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-open-design-"));
  t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
  for (const file of NodeFS.readdirSync(openDesignDir)) {
    NodeFS.copyFileSync(NodePath.join(openDesignDir, file), NodePath.join(dir, file));
  }
  return dir;
}

NodeTest.test("the vendored edit-mode files are the pinned upstream's, byte for byte", async () => {
  const kit = checkOpenDesignKit();
  NodeAssert.equal(kit.repository, "https://github.com/nexu-io/open-design");
  NodeAssert.equal(kit.tag, "open-design-v0.27.3");
  NodeAssert.equal(kit.commit, "2fadcd53cdd628e4e5f771f31a7298c15a288658");
  NodeAssert.equal(kit.license, "Apache-2.0");
  for (const [file, sha256] of Object.entries(DIGESTS)) {
    NodeAssert.equal(kit.files[file].sha256, sha256, file);
  }
  NodeAssert.deepEqual(OPEN_DESIGN_PIN.tag, kit.tag);
  await checkGeneratedBridge();
});

NodeTest.test("one changed byte in a vendored file fails the check", (t) => {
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

NodeTest.test("an extra file in the vendor dir fails the check", (t) => {
  const dir = scratchCopy(t);
  NodeFS.writeFileSync(NodePath.join(dir, "adapter.ts"), "export {};\n");
  NodeAssert.throws(() => checkOpenDesignKit(dir), /Unexpected files in the vendor dir/);
});

NodeTest.test("a hand edit to the generated server bridge fails the check", async (t) => {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-open-design-bridge-"));
  t.after(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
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
