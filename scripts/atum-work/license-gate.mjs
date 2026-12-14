// Licence deny-list gate (plan 6.5, BO-6) for web and server production dependencies, plus
// vendored source through its provenance (NOTICE, and the web manifest config
// `third-party-licenses.atum.config.json` = upstream's entries + ATUM_CUSTOM_NOTICES).
// Usage: node scripts/atum-work/license-gate.mjs [--json] | --write-config
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import { checkOpenDesignKit } from "./open-design-kit.mjs";

const repo = NodePath.resolve(import.meta.dirname, "../..");
export const GATED_PACKAGES = ["@t3tools/web", "t3"];
export const UPSTREAM_LICENSE_CONFIG = NodePath.join(repo, "third-party-licenses.config.json");
export const ATUM_LICENSE_CONFIG = NodePath.join(repo, "third-party-licenses.atum.config.json");

/** Vendored code Atum ships, each with a provenance.json naming its repository and licence. */
export const VENDORED_PROVENANCE = [
  "apps/web/src/atum/design-studio/vendor/open-design/provenance.json",
];

/** Notices for vendored code, appended to upstream's in the fork-owned licence config. */
export const ATUM_CUSTOM_NOTICES = [
  {
    bundles: ["web"],
    license: "Apache-2.0",
    name: "OpenDesign edit mode (open-design-v0.27.3)",
    sourceUrl:
      "https://github.com/nexu-io/open-design/tree/2fadcd53cdd628e4e5f771f31a7298c15a288658/apps/web/src/edit-mode",
    noticeFile: "apps/web/src/atum/design-studio/vendor/open-design/LICENSE",
  },
];

const DENIED = [/\bAGPL/iu, /(^|[^L])GPL/u, /\bSSPL\b/iu, /\bBUSL\b/iu, /NOASSERTION/iu];
const UNKNOWN = /^(unknown|unlicensed|see licen[cs]e in .*)$/iu;

/** Dual licences: the option Atum Work elects, recorded in writing (NOTICE item 3 for JSZip). */
export const LICENSE_ELECTIONS = {
  jszip: "MIT",
};

/** Reviewed packages that shipped upstream before this gate, with why they are accepted. */
export const REVIEWED_EXCEPTIONS = {
  "@anthropic-ai/claude-agent-sdk":
    "Proprietary provider SDK (Anthropic legal agreements, LICENSE.md), shipped by upstream T3",
  "@cursor/sdk":
    "Proprietary provider SDK (Cursor terms of service, LICENSE.md), shipped by upstream T3",
  "@cursor/sdk-darwin-arm64": "Platform binary of @cursor/sdk, same terms, shipped by upstream T3",
};

function deniedTerm(term) {
  return UNKNOWN.test(term.trim()) || DENIED.some((pattern) => pattern.test(term));
}

/**
 * `ok`, `elected` (a recorded choice among options), or `refused` with the reason.
 * Only top-level `OR` is a choice; any refused term inside an `AND` refuses the expression.
 */
export function classifyLicense(name, license) {
  const expression = (license ?? "").trim().replace(/^\((.*)\)$/u, "$1");
  if (expression.length === 0) return { status: "refused", reason: "no licence" };
  const options = expression.split(/\s+OR\s+/u).map((option) => option.replace(/[()]/gu, ""));
  if (options.length > 1) {
    const allowed = options.filter((option) => !deniedTerm(option));
    if (allowed.length === 0) return { status: "refused", reason: expression };
    if (allowed.length === options.length) return { status: "ok" };
    const elected = LICENSE_ELECTIONS[name];
    if (elected !== undefined && allowed.some((option) => option.trim() === elected)) {
      return { status: "elected", option: elected };
    }
    return { status: "refused", reason: `${expression} without a recorded election` };
  }
  return deniedTerm(expression) ? { status: "refused", reason: expression } : { status: "ok" };
}

export function evaluateLicenses(groups) {
  const refused = [];
  const accepted = [];
  const elected = [];
  for (const [license, packages] of Object.entries(groups)) {
    for (const entry of packages) {
      const verdict = classifyLicense(entry.name, license);
      const versions = (entry.versions ?? [entry.version]).filter(Boolean).join(", ");
      if (verdict.status === "elected")
        elected.push({ name: entry.name, versions, license, option: verdict.option });
      if (verdict.status !== "refused") continue;
      const exception = REVIEWED_EXCEPTIONS[entry.name];
      if (exception === undefined)
        refused.push({ name: entry.name, versions, license, reason: verdict.reason });
      else accepted.push({ name: entry.name, versions, license, exception });
    }
  }
  return { refused, accepted, elected };
}

function listLicenses(filter) {
  const stdout = NodeChildProcess.execFileSync(
    "pnpm",
    ["--filter", filter, "licenses", "list", "--prod", "--json"],
    { cwd: repo, encoding: "utf8", maxBuffer: 64 * 1024 * 1024 },
  );
  return JSON.parse(stdout);
}

function merge(target, groups) {
  for (const [license, packages] of Object.entries(groups)) {
    const list = (target[license] ??= []);
    for (const entry of packages) {
      if (!list.some((existing) => existing.name === entry.name)) list.push(entry);
    }
  }
  return target;
}

export function renderAtumLicenseConfig(upstreamText) {
  const upstream = JSON.parse(upstreamText);
  return `${JSON.stringify(
    { ...upstream, customNotices: [...upstream.customNotices, ...ATUM_CUSTOM_NOTICES] },
    null,
    2,
  )}\n`;
}

/** Vendored code: allowed licence, named in NOTICE, carried by the web licence manifest. */
export function checkVendoredLicenses(root = repo) {
  const notice = NodeFS.readFileSync(NodePath.join(root, "NOTICE"), "utf8");
  const vendored = VENDORED_PROVENANCE.map((relative) => {
    const provenance = checkOpenDesignKit(NodePath.dirname(NodePath.join(root, relative)));
    const verdict = classifyLicense(provenance.name, provenance.license);
    NodeAssert.equal(
      verdict.status,
      "ok",
      `${provenance.name}: licence ${provenance.license} refused`,
    );
    NodeAssert.ok(
      notice.includes(provenance.repository),
      `NOTICE does not name ${provenance.repository}`,
    );
    const listed = ATUM_CUSTOM_NOTICES.some(
      (entry) =>
        entry.license === provenance.license && entry.sourceUrl.includes(provenance.commit),
    );
    NodeAssert.ok(listed, `No licence-manifest notice for ${provenance.name}@${provenance.commit}`);
    return { name: provenance.name, license: provenance.license, commit: provenance.commit };
  });
  for (const entry of ATUM_CUSTOM_NOTICES) {
    NodeAssert.ok(
      NodeFS.existsSync(NodePath.join(root, entry.noticeFile)),
      `Missing notice file ${entry.noticeFile}`,
    );
  }
  const expected = renderAtumLicenseConfig(
    NodeFS.readFileSync(NodePath.join(root, "third-party-licenses.config.json"), "utf8"),
  );
  NodeAssert.equal(
    NodeFS.readFileSync(NodePath.join(root, "third-party-licenses.atum.config.json"), "utf8"),
    expected,
    "third-party-licenses.atum.config.json is stale; run license-gate.mjs --write-config",
  );
  return vendored;
}

if (
  import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href &&
  process.argv.includes("--write-config")
) {
  NodeFS.writeFileSync(
    ATUM_LICENSE_CONFIG,
    renderAtumLicenseConfig(NodeFS.readFileSync(UPSTREAM_LICENSE_CONFIG, "utf8")),
  );
  console.log(`Wrote ${NodePath.relative(repo, ATUM_LICENSE_CONFIG)}`);
} else if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  const vendored = checkVendoredLicenses();
  const groups = GATED_PACKAGES.reduce((all, filter) => merge(all, listLicenses(filter)), {});
  const total = Object.values(groups).reduce((sum, packages) => sum + packages.length, 0);
  const result = evaluateLicenses(groups);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ total, vendored, ...result }, null, 2));
  } else {
    console.log(`license gate: ${total} production packages (${GATED_PACKAGES.join(", ")})`);
    for (const entry of vendored)
      console.log(`  vendored ${entry.name}@${entry.commit.slice(0, 12)}: ${entry.license}`);
    for (const entry of result.elected)
      console.log(`  elected ${entry.name}@${entry.versions}: ${entry.license} -> ${entry.option}`);
    for (const entry of result.accepted)
      console.log(`  reviewed ${entry.name}@${entry.versions}: ${entry.exception}`);
    for (const entry of result.refused)
      console.error(`  REFUSED ${entry.name}@${entry.versions}: ${entry.reason}`);
  }
  if (result.refused.length > 0) process.exit(1);
}
