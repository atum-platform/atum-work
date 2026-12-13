// Measures and ratchets the fork's modified-upstream vs fork-only-added file surface against the pinned upstream tag.
// Usage: node scripts/atum-work/fork-surface.mjs [--check | --write] [--tag <ref>] [--head <ref>] [--json] [--list]
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.resolve(import.meta.dirname, "../..");
export const defaultBaselinePath = NodePath.join(import.meta.dirname, "fork-surface.json");
export const DEFAULT_UPSTREAM_TAG = "v0.1.15";

export function parseNameStatus(stdout) {
  const modified = [];
  const added = [];
  for (const rawLine of stdout.split(/\r?\n/u)) {
    const line = rawLine.trim();
    if (!line) continue;
    const parts = line.split("\t");
    const status = parts[0] ?? "";
    const filePath = parts.length >= 3 ? parts[2] : parts[1];
    if (!filePath) continue;
    if (status === "A") {
      added.push(filePath);
    } else {
      modified.push(filePath);
    }
  }
  return {
    modified: modified.toSorted(),
    added: added.toSorted(),
  };
}

export function resolveCommitSha(ref, cwd = repo) {
  return NodeChildProcess.execFileSync("git", ["rev-parse", "--verify", `${ref}^{commit}`], {
    cwd,
    encoding: "utf8",
  }).trim();
}

export function measureForkSurface({
  upstreamTag = DEFAULT_UPSTREAM_TAG,
  headRef = "HEAD",
  cwd = repo,
} = {}) {
  const upstreamSha = resolveCommitSha(upstreamTag, cwd);
  const diffOutput = NodeChildProcess.execFileSync(
    "git",
    ["diff", "--name-status", "--no-renames", upstreamTag, headRef],
    {
      cwd,
      encoding: "utf8",
      maxBuffer: 16 * 1024 * 1024,
    },
  );
  const { modified, added } = parseNameStatus(diffOutput);
  return {
    upstreamTag,
    upstreamSha,
    modified: modified.length,
    added: added.length,
    modifiedFiles: modified,
    addedFiles: added,
  };
}

export function readBaseline(baselinePath = defaultBaselinePath) {
  NodeAssert.ok(
    NodeFS.existsSync(baselinePath),
    `Missing fork-surface baseline: ${baselinePath}. Run with --write to create it.`,
  );
  const parsed = JSON.parse(NodeFS.readFileSync(baselinePath, "utf8"));
  NodeAssert.equal(typeof parsed.upstreamTag, "string", "fork-surface.json missing upstreamTag");
  NodeAssert.match(
    parsed.upstreamSha ?? "",
    /^[0-9a-f]{40}$/u,
    "fork-surface.json missing valid upstreamSha",
  );
  NodeAssert.equal(
    typeof parsed.modified,
    "number",
    "fork-surface.json missing numeric modified count",
  );
  NodeAssert.equal(typeof parsed.added, "number", "fork-surface.json missing numeric added count");
  return parsed;
}

export function writeForkSurface({
  upstreamTag = DEFAULT_UPSTREAM_TAG,
  headRef = "HEAD",
  baselinePath = defaultBaselinePath,
  cwd = repo,
} = {}) {
  const measured = measureForkSurface({ upstreamTag, headRef, cwd });
  const record = {
    upstreamTag: measured.upstreamTag,
    upstreamSha: measured.upstreamSha,
    modified: measured.modified,
    added: measured.added,
  };
  NodeFS.writeFileSync(baselinePath, `${JSON.stringify(record, null, 2)}\n`);
  return { ...measured, record };
}

export function evaluateRatchet(baseline, measured) {
  const errors = [];
  if (baseline.upstreamTag !== measured.upstreamTag) {
    errors.push(
      `Upstream tag mismatch: baseline=${baseline.upstreamTag}, measured=${measured.upstreamTag}`,
    );
  }
  if (baseline.upstreamSha !== measured.upstreamSha) {
    errors.push(
      `Upstream SHA mismatch for ${measured.upstreamTag}: baseline=${baseline.upstreamSha}, measured=${measured.upstreamSha}`,
    );
  }
  if (measured.modified > baseline.modified) {
    errors.push(
      `Fork surface ratchet failed: modified upstream files rose from ${baseline.modified} to ${measured.modified} (+${measured.modified - baseline.modified}). Move new Atum code into fork-only files or seams instead of modifying additional upstream files.`,
    );
  }
  return {
    ok: errors.length === 0,
    errors,
    deltaModified: measured.modified - baseline.modified,
    deltaAdded: measured.added - baseline.added,
  };
}

export function checkForkSurface({
  baselinePath = defaultBaselinePath,
  headRef = "HEAD",
  cwd = repo,
} = {}) {
  const baseline = readBaseline(baselinePath);
  const measured = measureForkSurface({
    upstreamTag: baseline.upstreamTag,
    headRef,
    cwd,
  });
  const result = evaluateRatchet(baseline, measured);
  return { baseline, measured, ...result };
}

function parseArgs(argv) {
  const options = {
    mode: "check",
    tag: null,
    head: "HEAD",
    baselinePath: defaultBaselinePath,
    json: false,
    list: false,
  };
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--write") options.mode = "write";
    else if (arg === "--check") options.mode = "check";
    else if (arg === "--json") options.json = true;
    else if (arg === "--list") options.list = true;
    else if (arg === "--tag" && argv[i + 1]) options.tag = argv[++i];
    else if (arg === "--head" && argv[i + 1]) options.head = argv[++i];
    else if (arg === "--baseline" && argv[i + 1])
      options.baselinePath = NodePath.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return options;
}

function main() {
  const options = parseArgs(process.argv.slice(2));
  if (options.mode === "write") {
    const result = writeForkSurface({
      upstreamTag: options.tag ?? DEFAULT_UPSTREAM_TAG,
      headRef: options.head,
      baselinePath: options.baselinePath,
    });
    if (options.json) {
      process.stdout.write(`${JSON.stringify(result.record, null, 2)}\n`);
    } else {
      process.stdout.write(
        `fork-surface baseline written (${result.upstreamTag} ${result.upstreamSha.slice(0, 10)}): modified=${result.modified}, added=${result.added}\n`,
      );
    }
    return;
  }

  const check = checkForkSurface({
    baselinePath: options.baselinePath,
    headRef: options.head,
  });
  if (options.json) {
    const payload = {
      ok: check.ok,
      upstreamTag: check.measured.upstreamTag,
      upstreamSha: check.measured.upstreamSha,
      baseline: check.baseline,
      measured: {
        modified: check.measured.modified,
        added: check.measured.added,
      },
      deltaModified: check.deltaModified,
      deltaAdded: check.deltaAdded,
      errors: check.errors,
      ...(options.list
        ? {
            modifiedFiles: check.measured.modifiedFiles,
            addedFiles: check.measured.addedFiles,
          }
        : {}),
    };
    process.stdout.write(`${JSON.stringify(payload, null, 2)}\n`);
  } else {
    process.stdout.write(
      `fork-surface (${check.measured.upstreamTag}): modified=${check.measured.modified}/${check.baseline.modified} (${check.deltaModified >= 0 ? `+${check.deltaModified}` : check.deltaModified}), added=${check.measured.added} (baseline ${check.baseline.added})\n`,
    );
    if (options.list) {
      process.stdout.write(`Modified upstream files (${check.measured.modified}):\n`);
      for (const file of check.measured.modifiedFiles) {
        process.stdout.write(`  M ${file}\n`);
      }
    }
    for (const error of check.errors) {
      process.stderr.write(`ERROR: ${error}\n`);
    }
  }
  if (!check.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
