import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as WorkTest from "./testRunner.mjs";

import { checkShellKit, checkStandaloneBundle, shellKitDir } from "./shell-kit.mjs";

// The vendored pair is the merged Kit's (atum-desktop#303); a re-sync that changes them updates these on purpose.
const KIT_COMMIT = "4aee1903f420c7ec8fd09bba4b2fcaee12457d2d";
const CSS_SHA256 = "0ee03d7ed0692ba325c91717c1ff1d308bfce1b48beb371abbfe0886244a0170";
const JSON_SHA256 = "92eeb103e33b504967a5acb7d83477b3e1e2b040098658ab2f01dabd37d11bc7";

function scratchCopy(t) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-shell-kit-"));
  WorkTest.afterTest(t, () => NodeFS.rmSync(dir, { recursive: true, force: true }));
  for (const file of NodeFS.readdirSync(shellKitDir)) {
    NodeFS.copyFileSync(NodePath.join(shellKitDir, file), NodePath.join(dir, file));
  }
  return dir;
}

WorkTest.test("the vendored shell sheet is the merged Kit's, byte for byte", () => {
  const { commit, version, files } = checkShellKit();
  NodeAssert.equal(commit, KIT_COMMIT);
  NodeAssert.equal(version, 1);
  NodeAssert.deepEqual(files["atum-shell.css"], { sha256: CSS_SHA256, bytes: 9920 });
  NodeAssert.equal(files["atum-shell.json"].sha256, JSON_SHA256);
});

WorkTest.test("one changed byte in the sheet fails the check", (t) => {
  const dir = scratchCopy(t);
  const css = NodePath.join(dir, "atum-shell.css");
  const bytes = NodeFS.readFileSync(css);
  bytes[bytes.length - 2] ^= 1;
  NodeFS.writeFileSync(css, bytes);
  NodeAssert.throws(() => checkShellKit(dir), /SHA-256 mismatch in vendored atum-shell\.css/);
});

WorkTest.test(
  "provenance rewritten to a hand edit still fails against the Kit's own manifest",
  (t) => {
    const dir = scratchCopy(t);
    const css = NodePath.join(dir, "atum-shell.css");
    NodeFS.appendFileSync(css, "/* hand edit */\n");
    const provenance = JSON.parse(
      NodeFS.readFileSync(NodePath.join(dir, "provenance.json"), "utf8"),
    );
    const edited = NodeFS.readFileSync(css);
    provenance.files["atum-shell.css"] = {
      sha256: NodeCrypto.createHash("sha256").update(edited).digest("hex"),
      bytes: edited.byteLength,
    };
    NodeFS.writeFileSync(NodePath.join(dir, "provenance.json"), JSON.stringify(provenance));
    NodeAssert.throws(() => checkShellKit(dir), /differs from atum-shell\.json/);
  },
);

WorkTest.test("the standalone bundle guard catches shell code", (t) => {
  const dist = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-shell-dist-"));
  WorkTest.afterTest(t, () => NodeFS.rmSync(dist, { recursive: true, force: true }));
  NodeFS.writeFileSync(NodePath.join(dist, "index.css"), ".sidebar{color:red}");
  checkStandaloneBundle(dist);
  NodeFS.writeFileSync(NodePath.join(dist, "leak.css"), ":root{--ak-shell-roster-bg:#fff}");
  NodeAssert.throws(() => checkStandaloneBundle(dist), /leak\.css: --ak-shell-/);
});
