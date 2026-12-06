// Syncs and verifies vendored Atum Kit pet files (`apps/web/src/atum/pet-kit/pet/**`) byte-for-byte
// from `atum-desktop`'s `packages/atum-kit/pet/**` so `atum-work` builds standalone.
// Usage: node scripts/atum-work/pet-kit.mjs --check | --sync <atum-desktop-repo> [ref=origin/main]
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.resolve(import.meta.dirname, "../..");
const kitRoot = NodePath.join(repo, "apps/web/src/atum/pet-kit");
const vendoredPetDir = NodePath.join(kitRoot, "pet");
const provenancePath = NodePath.join(kitRoot, "provenance.json");
const UPSTREAM_PREFIX = "packages/atum-kit/pet/";
const EXCLUDED_FILES = new Set(["boundary.test.ts", "menu.test.tsx"]);
const REQUIRED_BREEDS = ["bailey", "cookie", "gigi", "mochi"];

function sha256(buffer) {
  return NodeCrypto.createHash("sha256").update(buffer).digest("hex");
}

function listFilesRecursive(dir, base = dir) {
  if (!NodeFS.existsSync(dir)) return [];
  const files = [];
  for (const entry of NodeFS.readdirSync(dir, { withFileTypes: true })) {
    const full = NodePath.join(dir, entry.name);
    if (entry.isDirectory()) {
      files.push(...listFilesRecursive(full, base));
    } else if (entry.isFile()) {
      files.push(NodePath.relative(base, full).split(NodePath.sep).join("/"));
    }
  }
  return files.sort();
}

function assertRequiredBreeds(relPaths) {
  const present = new Set(relPaths);
  for (const breed of REQUIRED_BREEDS) {
    NodeAssert.ok(
      present.has(`assets/${breed}/pet.json`),
      `Missing bundled pet manifest: assets/${breed}/pet.json`,
    );
    NodeAssert.ok(
      present.has(`assets/${breed}/spritesheet.webp`),
      `Missing bundled pet spritesheet: assets/${breed}/spritesheet.webp`,
    );
  }
}

export function syncPetKit(desktopRepo, ref = "origin/main") {
  const resolvedRepo = NodePath.resolve(desktopRepo);
  const commit = NodeChildProcess.execFileSync(
    "git",
    ["-C", resolvedRepo, "rev-parse", "--verify", `${ref}^{commit}`],
    { encoding: "utf8" },
  ).trim();
  NodeAssert.match(commit, /^[0-9a-f]{40}$/u, `Expected 40-char commit SHA, got: ${commit}`);

  const rawList = NodeChildProcess.execFileSync(
    "git",
    ["-C", resolvedRepo, "ls-tree", "-r", "--name-only", commit, "--", "packages/atum-kit/pet"],
    { encoding: "utf8" },
  )
    .split("\n")
    .map((line) => line.trim())
    .filter(Boolean);

  const relPaths = rawList
    .map((entry) => {
      NodeAssert.ok(entry.startsWith(UPSTREAM_PREFIX), `Unexpected path: ${entry}`);
      return entry.slice(UPSTREAM_PREFIX.length);
    })
    .filter((rel) => !EXCLUDED_FILES.has(rel))
    .sort();

  assertRequiredBreeds(relPaths);

  NodeFS.rmSync(vendoredPetDir, { recursive: true, force: true });
  NodeFS.mkdirSync(vendoredPetDir, { recursive: true });

  const files = {};
  for (const rel of relPaths) {
    const content = NodeChildProcess.execFileSync(
      "git",
      ["-C", resolvedRepo, "show", `${commit}:${UPSTREAM_PREFIX}${rel}`],
      { maxBuffer: 64 * 1024 * 1024 },
    );
    const outPath = NodePath.join(vendoredPetDir, rel);
    NodeFS.mkdirSync(NodePath.dirname(outPath), { recursive: true });
    NodeFS.writeFileSync(outPath, content);
    files[rel] = {
      sha256: sha256(content),
      bytes: content.byteLength,
    };
  }

  const provenance = {
    source: "atum-desktop packages/atum-kit/pet",
    commit,
    excluded: [...EXCLUDED_FILES].sort(),
    files,
  };
  NodeFS.writeFileSync(provenancePath, `${JSON.stringify(provenance, null, 2)}\n`);
  return { commit, count: relPaths.length };
}

export function checkPetKit() {
  NodeAssert.ok(
    NodeFS.existsSync(provenancePath),
    `Missing pet-kit provenance file: ${provenancePath}`,
  );
  const provenance = JSON.parse(NodeFS.readFileSync(provenancePath, "utf8"));
  NodeAssert.equal(provenance.source, "atum-desktop packages/atum-kit/pet");
  NodeAssert.match(provenance.commit ?? "", /^[0-9a-f]{40}$/u, "Invalid provenance commit SHA");
  NodeAssert.ok(
    provenance.files && typeof provenance.files === "object" && !Array.isArray(provenance.files),
    "Provenance must list files",
  );

  const expectedPaths = Object.keys(provenance.files).sort();
  NodeAssert.ok(expectedPaths.length > 0, "Provenance files list is empty");
  assertRequiredBreeds(expectedPaths);

  const actualPaths = listFilesRecursive(vendoredPetDir);
  NodeAssert.deepEqual(
    actualPaths,
    expectedPaths,
    "Vendored pet-kit files differ from provenance.json",
  );

  for (const rel of expectedPaths) {
    const entry = provenance.files[rel];
    const full = NodePath.join(vendoredPetDir, rel);
    const content = NodeFS.readFileSync(full);
    NodeAssert.equal(
      content.byteLength,
      entry.bytes,
      `Byte size mismatch in vendored pet-kit file: ${rel}`,
    );
    NodeAssert.equal(
      sha256(content),
      entry.sha256,
      `SHA-256 mismatch in vendored pet-kit file: ${rel}`,
    );
  }

  return { commit: provenance.commit, count: expectedPaths.length };
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const [mode, desktopRepo, ref] = process.argv.slice(2);
  if (mode === "--check") {
    const { commit, count } = checkPetKit();
    console.log(`pet-kit verified: ${count} files from atum-desktop@${commit.slice(0, 8)}`);
  } else if (mode === "--sync" && desktopRepo) {
    const { commit, count } = syncPetKit(desktopRepo, ref);
    console.log(`Synced ${count} pet-kit files from atum-desktop@${commit}`);
  } else {
    throw new Error(
      "Usage: node scripts/atum-work/pet-kit.mjs --check | --sync <atum-desktop-repo> [ref]",
    );
  }
}
