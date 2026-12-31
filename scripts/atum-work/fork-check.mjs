// Verifies upstream ancestry, fork-surface ratchet, brand identity, diff hygiene, and optional merge preview.
// Usage: node scripts/atum-work/fork-check.mjs [--head <ref>] [--brand-map <path>] [--next-tag <ref>] [--baseline <path>]
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { checkAtumIconDirectory } from "../../apps/web/vite/atumIcons.mjs";
import {
  assertBrandedProviderIdentity,
  assertProviderIdentity,
  planBrand,
  readBrandMap,
} from "./brand.mjs";
import { checkForkSurface, defaultBaselinePath, readBaseline } from "./fork-surface.mjs";
import { planWorkService } from "./service-overlay.mjs";

const repo = NodePath.resolve(import.meta.dirname, "../..");

export function verifyUpstreamAncestor({ upstreamTag, headRef = "HEAD", cwd = repo }) {
  const result = NodeChildProcess.spawnSync(
    "git",
    ["merge-base", "--is-ancestor", upstreamTag, headRef],
    { cwd, encoding: "utf8" },
  );
  if (result.status !== 0) {
    throw new Error(
      `Upstream tag ${upstreamTag} is not an ancestor of ${headRef}: ${(result.stderr || "").trim()}`,
    );
  }
}

export function verifyDiffHygiene({ upstreamTag, headRef = "HEAD", cwd = repo }) {
  const result = NodeChildProcess.spawnSync(
    "git",
    ["diff", "--check", `${upstreamTag}..${headRef}`],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (result.status !== 0) {
    const sample = (result.stdout || result.stderr || "")
      .split(/\r?\n/u)
      .filter(Boolean)
      .slice(0, 12)
      .join("\n");
    throw new Error(`git diff --check ${upstreamTag}..${headRef} failed:\n${sample}`);
  }
}

export function countMergeTreeConflicts({ headRef = "HEAD", nextTag, cwd = repo }) {
  const checkRef = NodeChildProcess.spawnSync(
    "git",
    ["rev-parse", "--verify", `${nextTag}^{commit}`],
    {
      cwd,
      encoding: "utf8",
    },
  );
  if (checkRef.status !== 0) {
    return { available: false, conflicts: null };
  }
  const mergeTree = NodeChildProcess.spawnSync(
    "git",
    ["merge-tree", "--write-tree", "--name-only", headRef, nextTag],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  if (mergeTree.status === 0) {
    return { available: true, conflicts: 0, files: [] };
  }
  const lines = (mergeTree.stdout || "").split(/\r?\n/u);
  const blankIdx = lines.indexOf("");
  const conflictFiles = lines
    .slice(1, blankIdx === -1 ? lines.length : blankIdx)
    .map((line) => line.trim())
    .filter(Boolean);
  return {
    available: true,
    conflicts: conflictFiles.length,
    files: conflictFiles,
  };
}

export function verifyAtumIconImports({ cwd = repo } = {}) {
  checkAtumIconDirectory(NodePath.join(cwd, "apps/web/src"));
}

export function runForkCheck({
  headRef = "HEAD",
  brandMapPath = null,
  nextTag = null,
  baselinePath = defaultBaselinePath,
  cwd = repo,
} = {}) {
  const baseline = readBaseline(baselinePath);
  verifyUpstreamAncestor({ upstreamTag: baseline.upstreamTag, headRef, cwd });
  const surface = checkForkSurface({ baselinePath, headRef, cwd });
  if (!surface.ok) {
    throw new Error(surface.errors.join("\n"));
  }
  assertProviderIdentity(cwd);
  verifyAtumIconImports({ cwd });
  if (brandMapPath) {
    const writes = planBrand(cwd, readBrandMap(brandMapPath));
    planWorkService(cwd, writes);
    assertBrandedProviderIdentity(cwd, writes);
  }
  verifyDiffHygiene({ upstreamTag: baseline.upstreamTag, headRef, cwd });
  const mergePreview = nextTag ? countMergeTreeConflicts({ headRef, nextTag, cwd }) : null;
  return {
    upstreamTag: baseline.upstreamTag,
    upstreamSha: baseline.upstreamSha,
    surface,
    mergePreview,
  };
}

function parseArgs(argv) {
  const options = {
    head: "HEAD",
    brandMap: null,
    nextTag: null,
    baselinePath: defaultBaselinePath,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--head" && argv[i + 1]) options.head = argv[++i];
    else if (arg === "--brand-map" && argv[i + 1]) options.brandMap = NodePath.resolve(argv[++i]);
    else if (arg === "--next-tag" && argv[i + 1]) options.nextTag = argv[++i];
    else if (arg === "--baseline" && argv[i + 1])
      options.baselinePath = NodePath.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  const result = runForkCheck({
    headRef: options.head,
    brandMapPath: options.brandMap,
    nextTag: options.nextTag,
    baselinePath: options.baselinePath,
  });
  process.stdout.write(
    `fork-check passed: ancestor=${result.upstreamTag} (${result.upstreamSha.slice(0, 10)}), modified=${result.surface.measured.modified}/${result.surface.baseline.modified}, added=${result.surface.measured.added}, identity=ok, icons=ok, diff-check=ok\n`,
  );
  if (result.mergePreview) {
    if (!result.mergePreview.available) {
      process.stdout.write(
        `fork-check merge preview (${options.nextTag}): ref unavailable locally (skipped, informational)\n`,
      );
    } else {
      process.stdout.write(
        `fork-check merge preview (${options.nextTag}): ${result.mergePreview.conflicts} conflict file(s) (informational)\n`,
      );
    }
  }
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
