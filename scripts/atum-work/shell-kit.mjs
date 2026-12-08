// Syncs and verifies the vendored Kit shell sheet (`apps/web/src/atum/shell-kit/atum-shell.{css,json}`) byte for
// byte from atum-desktop `packages/atum-kit/dist/`, as pet-kit.mjs does for the pets.
// Usage: --check | --sync <atum-desktop-repo> [ref=origin/main] | --check-bundle <standalone web dist dir>
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.resolve(import.meta.dirname, "../..");
export const shellKitDir = NodePath.join(repo, "apps/web/src/atum/shell-kit");
const provenancePath = NodePath.join(shellKitDir, "provenance.json");
const SOURCE = "atum-desktop packages/atum-kit/dist";
const UPSTREAM_PREFIX = "packages/atum-kit/dist/";
const FILES = ["atum-shell.css", "atum-shell.json"];
// Strings only the shell sheet or its Atum-only wiring put in a bundle; standalone T3 must carry none.
const STANDALONE_FORBIDDEN = [
  "--ak-shell-",
  "atum-panel-foot",
  "ak-panel",
  "atum-shell",
  "data-atum-vibrancy",
];

function sha256(buffer) {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

/** The Kit's own manifest names the sheet's digest; a vendored pair that disagrees is not one release. */
function assertManifestMatchesSheet(css, manifestBuffer) {
  const manifest = JSON.parse(manifestBuffer.toString("utf8"));
  NodeAssert.equal(
    manifest.stylesheet?.file,
    "atum-shell.css",
    "atum-shell.json names another sheet",
  );
  NodeAssert.equal(
    css.byteLength,
    manifest.stylesheet.bytes,
    "atum-shell.css size differs from atum-shell.json",
  );
  NodeAssert.equal(
    sha256(css),
    manifest.stylesheet.sha256,
    "atum-shell.css digest differs from atum-shell.json",
  );
  NodeAssert.equal(typeof manifest.version, "number", "atum-shell.json has no contract version");
  NodeAssert.equal(manifest.material?.attribute, "data-atum-vibrancy");
  return manifest;
}

export function syncShellKit(desktopRepo, ref = "origin/main") {
  const resolvedRepo = NodePath.resolve(desktopRepo);
  const commit = NodeChildProcess.execFileSync(
    "git",
    ["-C", resolvedRepo, "rev-parse", "--verify", `${ref}^{commit}`],
    { encoding: "utf8" },
  ).trim();
  NodeAssert.match(commit, /^[0-9a-f]{40}$/u, `Expected 40-char commit SHA, got: ${commit}`);

  const contents = Object.fromEntries(
    FILES.map((file) => [
      file,
      NodeChildProcess.execFileSync("git", [
        "-C",
        resolvedRepo,
        "show",
        `${commit}:${UPSTREAM_PREFIX}${file}`,
      ]),
    ]),
  );
  const manifest = assertManifestMatchesSheet(
    contents["atum-shell.css"],
    contents["atum-shell.json"],
  );

  NodeFS.mkdirSync(shellKitDir, { recursive: true });
  const files = {};
  for (const file of FILES) {
    NodeFS.writeFileSync(NodePath.join(shellKitDir, file), contents[file]);
    files[file] = { sha256: sha256(contents[file]), bytes: contents[file].byteLength };
  }
  const provenance = { source: SOURCE, commit, version: manifest.version, files };
  NodeFS.writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`);
  return { commit, version: manifest.version };
}

export function checkShellKit(dir = shellKitDir) {
  const provenanceFile = NodePath.join(dir, "provenance.json");
  NodeAssert.ok(
    NodeFS.existsSync(provenanceFile),
    `Missing shell-kit provenance file: ${provenanceFile}`,
  );
  const provenance = JSON.parse(NodeFS.readFileSync(provenanceFile, "utf8"));
  NodeAssert.equal(provenance.source, SOURCE);
  NodeAssert.match(provenance.commit ?? "", /^[0-9a-f]{40}$/u, "Invalid provenance commit SHA");
  NodeAssert.deepEqual(
    Object.keys(provenance.files ?? {}).sort(),
    FILES,
    "Provenance must list the shell pair",
  );

  const contents = {};
  for (const file of FILES) {
    const content = NodeFS.readFileSync(NodePath.join(dir, file));
    NodeAssert.equal(
      content.byteLength,
      provenance.files[file].bytes,
      `Byte size mismatch in vendored ${file}`,
    );
    NodeAssert.equal(
      sha256(content),
      provenance.files[file].sha256,
      `SHA-256 mismatch in vendored ${file}`,
    );
    contents[file] = content;
  }
  const manifest = assertManifestMatchesSheet(
    contents["atum-shell.css"],
    contents["atum-shell.json"],
  );
  NodeAssert.equal(
    provenance.version,
    manifest.version,
    "Provenance version differs from atum-shell.json",
  );
  return { commit: provenance.commit, version: manifest.version, files: provenance.files };
}

/** Standalone T3 must not carry the shell sheet or its wiring (it is bundled only under VITE_ATUM_WORK_BUILD=1). */
export function checkStandaloneBundle(distDir) {
  const hits = [];
  const visit = (dir) => {
    for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const full = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) visit(full);
      else if (/\.(?:css|js|mjs|html)$/u.test(entry.name)) {
        const text = NodeFS.readFileSync(full, "utf8");
        for (const needle of STANDALONE_FORBIDDEN) {
          if (text.includes(needle)) hits.push(`${NodePath.relative(distDir, full)}: ${needle}`);
        }
      }
    }
  };
  visit(distDir);
  NodeAssert.deepEqual(
    hits,
    [],
    `Atum shell code leaked into the standalone bundle:\n${hits.join("\n")}`,
  );
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const [mode, target, ref] = process.argv.slice(2);
  if (mode === "--check") {
    const { commit, version } = checkShellKit();
    console.log(
      `shell-kit verified: atum-shell v${version} from atum-desktop@${commit.slice(0, 8)}`,
    );
  } else if (mode === "--sync" && target) {
    const { commit, version } = syncShellKit(target, ref);
    console.log(`Synced atum-shell v${version} from atum-desktop@${commit}`);
  } else if (mode === "--check-bundle" && target) {
    checkStandaloneBundle(NodePath.resolve(target));
    console.log(`No Atum shell code in ${target}`);
  } else {
    throw new Error(
      "Usage: node scripts/atum-work/shell-kit.mjs --check | --sync <atum-desktop-repo> [ref] | --check-bundle <dist>",
    );
  }
}
