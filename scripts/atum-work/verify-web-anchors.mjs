// Verifies every TRANSFORM_PATCHES anchor matches exact count=1 across stock v0.1.17, checkout, and planBrand().
// Usage: node scripts/atum-work/verify-web-anchors.mjs [--tag v0.1.17] [--brand atum-work/brand.json]
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { TRANSFORM_PATCHES, TRANSFORM_REPO_PATCHES } from "../../apps/web/vite/atumWorkPatches.mjs";
import { planBrand, readBrandMap } from "./brand.mjs";

const repo = NodePath.resolve(import.meta.dirname, "../..");
const args = process.argv.slice(2);
const tagIndex = args.indexOf("--tag");
const upstreamTag = tagIndex !== -1 && args[tagIndex + 1] ? args[tagIndex + 1] : "v0.1.17";
const brandIndex = args.indexOf("--brand");
const brandPath = NodePath.resolve(
  repo,
  brandIndex !== -1 && args[brandIndex + 1] ? args[brandIndex + 1] : "atum-work/brand.json",
);

const brandMap = readBrandMap(brandPath);
const plannedBrandWrites = planBrand(repo, brandMap);

function countOccurrences(haystack, needle) {
  if (needle.length === 0) return 0;
  let count = 0;
  let position = 0;
  while (true) {
    const idx = haystack.indexOf(needle, position);
    if (idx === -1) break;
    count += 1;
    position = idx + needle.length;
  }
  return count;
}

function readGitBlob(ref, repoRelativePath) {
  return NodeChildProcess.execFileSync("git", ["show", `${ref}:${repoRelativePath}`], {
    cwd: repo,
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
}

function verifySurface(label, relFile, initialContent, patches, failures) {
  let content = initialContent;
  for (let index = 0; index < patches.length; index += 1) {
    const [target, replacement] = patches[index];
    const matches = countOccurrences(content, target);
    if (matches !== 1) {
      const preview = target.split("\n")[0]?.slice(0, 80) ?? "";
      failures.push(
        `[${label}] ${relFile} patch #${index + 1}: expected exact count=1, got ${matches} (anchor: ${JSON.stringify(preview)})`,
      );
      continue;
    }
    content = content.replace(target, () => replacement);
  }
}

const failures = [];
let totalFiles = 0;
let totalAnchors = 0;

const allPatchEntries = [
  ...Object.entries(TRANSFORM_PATCHES).map(([relFile, patches]) => ({
    label: relFile,
    repoRelPath: `apps/web/src/${relFile}`,
    patches,
  })),
  ...Object.entries(TRANSFORM_REPO_PATCHES).map(([repoRelPath, patches]) => ({
    label: repoRelPath,
    repoRelPath,
    patches,
  })),
];

for (const { label: relFile, repoRelPath, patches } of allPatchEntries) {
  totalFiles += 1;
  totalAnchors += patches.length;
  const absPath = NodePath.join(repo, repoRelPath);

  let stockContent;
  try {
    stockContent = readGitBlob(upstreamTag, repoRelPath);
  } catch (error) {
    failures.push(`[stock:${upstreamTag}] Missing git blob ${repoRelPath}: ${error.message}`);
    continue;
  }
  if (!NodeFS.existsSync(absPath)) {
    failures.push(`[checkout] Missing file ${repoRelPath}`);
    continue;
  }
  const checkoutContent = NodeFS.readFileSync(absPath, "utf8");
  const brandedEntry = plannedBrandWrites.get(absPath);
  const brandedContent =
    brandedEntry === undefined
      ? checkoutContent
      : typeof brandedEntry.after === "string"
        ? brandedEntry.after
        : brandedEntry.after.toString("utf8");

  verifySurface(`stock:${upstreamTag}`, relFile, stockContent, patches, failures);
  verifySurface("checkout", relFile, checkoutContent, patches, failures);
  verifySurface("branded", relFile, brandedContent, patches, failures);
}

if (failures.length > 0) {
  console.error(
    `verify-web-anchors FAILED (${failures.length} issue(s) across ${totalFiles} files / ${totalAnchors} anchors):`,
  );
  for (const failure of failures) {
    console.error(`  - ${failure}`);
  }
  process.exit(1);
}

console.log(
  `verify-web-anchors OK: ${totalAnchors} anchors across ${totalFiles} files matched exact count=1 on stock (${upstreamTag}), checkout, and planBrand() branded inputs.`,
);
