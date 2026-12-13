// Licence deny-list gate (plan 6.5, BO-6): refuses AGPL, GPL (not LGPL), SSPL, BUSL, NOASSERTION
// and unknown licences in the web and server production dependencies. A dual licence with a refused
// option needs a written election below; reviewed upstream packages are listed with their reason.
// Usage: node scripts/atum-work/license-gate.mjs [--json]
import * as NodeChildProcess from "node:child_process";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.resolve(import.meta.dirname, "../..");
export const GATED_PACKAGES = ["@t3tools/web", "t3"];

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

if (import.meta.url === NodeURL.pathToFileURL(process.argv[1] ?? "").href) {
  const groups = GATED_PACKAGES.reduce((all, filter) => merge(all, listLicenses(filter)), {});
  const total = Object.values(groups).reduce((sum, packages) => sum + packages.length, 0);
  const result = evaluateLicenses(groups);
  if (process.argv.includes("--json")) {
    console.log(JSON.stringify({ total, ...result }, null, 2));
  } else {
    console.log(`license gate: ${total} production packages (${GATED_PACKAGES.join(", ")})`);
    for (const entry of result.elected)
      console.log(`  elected ${entry.name}@${entry.versions}: ${entry.license} -> ${entry.option}`);
    for (const entry of result.accepted)
      console.log(`  reviewed ${entry.name}@${entry.versions}: ${entry.exception}`);
    for (const entry of result.refused)
      console.error(`  REFUSED ${entry.name}@${entry.versions}: ${entry.reason}`);
  }
  if (result.refused.length > 0) process.exit(1);
}
