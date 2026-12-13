// S-4 Stock Code-mode parity gate: checks S-1 seams, compares byte-identical pinned upstream suites
// on stock vs fork builds, and verifies Code-mode UI parity in a real browser under the fork build.
// Usage: node scripts/atum-work/code-mode-gate.mjs [--allowlist <path>] [--upstream-tag <ref>] [--json]
import * as NodeAssert from "node:assert/strict";
import * as NodeChildProcess from "node:child_process";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const repo = NodePath.resolve(import.meta.dirname, "../..");
const webDir = NodePath.join(repo, "apps/web");
export const defaultAllowlistPath = NodePath.join(
  import.meta.dirname,
  "code-mode-gate.allowlist.json",
);
export const PINNED_UPSTREAM_TAG = "v0.1.15";

export const REQUIRED_SEAMS = [
  "filePreviewRenderer",
  "panelSurfaceFilter",
  "composerExtras",
  "sidebarRowFilter",
  "timelineRowRenderer",
  "threadViewStateSync",
];

// Byte-identical pinned upstream (v0.1.15) suites exercising Code-mode state, file preview,
// model selection, settings search, composer, session, sidebar, chat logic, and terminal drawer.
export const STOCK_CODE_MODE_SUITES = [
  "src/rightPanelStore.test.ts",
  "src/components/files/FilePreviewPanel.test.ts",
  "src/modelSelection.test.ts",
  "src/components/settings/settingsSearch.test.ts",
  "src/composer-logic.test.ts",
  "src/session-logic.test.ts",
  "src/components/ChatView.logic.test.ts",
  "src/components/Sidebar.logic.test.ts",
  "src/components/ThreadTerminalDrawer.test.ts",
];

// Real browser parity suite executed under VITE_ATUM_WORK_BUILD=1 to prove Code-mode seams and
// WorkspaceDocumentPreview / WorkspaceBrowserPreview match stock v0.1.15 in Code mode.
export const FORK_CODE_MODE_BROWSER_SUITES = ["src/atum/CodeModeParity.browser.test.tsx"];

export function verifySeamsSurface(seamsPath = NodePath.join(webDir, "src/atum/seams.ts")) {
  NodeAssert.ok(NodeFS.existsSync(seamsPath), `Missing seams module: ${seamsPath}`);
  const source = NodeFS.readFileSync(seamsPath, "utf8");
  const missing = REQUIRED_SEAMS.filter(
    (name) => !new RegExp(`export\\s+(?:function|const)\\s+${name}\\b`, "u").test(source),
  );
  NodeAssert.deepEqual(
    missing,
    [],
    `apps/web/src/atum/seams.ts is missing required S-1 exports: ${missing.join(", ")}`,
  );
  return REQUIRED_SEAMS;
}

export function verifyUpstreamPinnedSuites({
  suites = STOCK_CODE_MODE_SUITES,
  upstreamTag = PINNED_UPSTREAM_TAG,
  cwd = repo,
} = {}) {
  NodeAssert.ok(suites.length > 0, "STOCK_CODE_MODE_SUITES must not be empty");
  for (const suite of suites) {
    const repoRelPath = NodePath.posix.join("apps/web", suite);
    const localPath = NodePath.join(cwd, repoRelPath);
    NodeAssert.ok(NodeFS.existsSync(localPath), `Missing upstream parity suite: ${repoRelPath}`);
    const upstream = NodeChildProcess.spawnSync("git", ["show", `${upstreamTag}:${repoRelPath}`], {
      cwd,
      encoding: null,
      maxBuffer: 16 * 1024 * 1024,
    });
    if (upstream.signal !== null || upstream.status !== 0) {
      const stderr = upstream.stderr ? upstream.stderr.toString("utf8").trim() : "";
      throw new Error(
        `Failed to read pinned upstream suite ${upstreamTag}:${repoRelPath} (exit=${upstream.status}, signal=${upstream.signal}): ${stderr}`,
      );
    }
    const localBytes = NodeFS.readFileSync(localPath);
    if (!Buffer.isBuffer(upstream.stdout) || Buffer.compare(upstream.stdout, localBytes) !== 0) {
      throw new Error(
        `Upstream parity suite ${repoRelPath} differs from pinned ${upstreamTag}; stock-vs-fork comparison must only execute byte-identical ${upstreamTag} suites.`,
      );
    }
  }
  return { upstreamTag, verifiedSuites: suites.length };
}

export function readAllowlist(allowlistPath = defaultAllowlistPath) {
  NodeAssert.ok(NodeFS.existsSync(allowlistPath), `Missing allowlist: ${allowlistPath}`);
  const parsed = JSON.parse(NodeFS.readFileSync(allowlistPath, "utf8"));
  const allowedTestFailures = new Set(
    (parsed.allowedTestFailures ?? []).map((entry) =>
      typeof entry === "string" ? entry : entry.fullName,
    ),
  );
  return {
    allowedTestFailures,
    allowedVisualOverrides: parsed.allowedVisualOverrides ?? [],
  };
}

function normalizeSuiteName(suiteName, baseDir = webDir) {
  if (!suiteName) return "";
  const normalized = NodePath.isAbsolute(suiteName)
    ? NodePath.relative(baseDir, suiteName)
    : suiteName;
  return normalized.split(NodePath.sep).join("/");
}

export function collectTestStatuses(vitestReport, baseDir = webDir) {
  const statuses = new Map();
  for (const suite of vitestReport?.testResults ?? []) {
    const relName = normalizeSuiteName(suite.name, baseDir);
    for (const assertion of suite.assertionResults ?? []) {
      const key = `${relName} :: ${assertion.fullName}`;
      statuses.set(key, assertion.status);
    }
  }
  return statuses;
}

export function validateVitestRun(label, run, expectedFiles, { baseDir = webDir } = {}) {
  const errors = [];
  if (run.signal !== null && run.signal !== undefined) {
    errors.push(`${label}: test runner terminated by signal ${run.signal}`);
  }
  if (run.exitCode !== 0) {
    errors.push(`${label}: test runner exited with non-zero status ${run.exitCode}`);
  }

  const report = run.report;
  if (!report || !Array.isArray(report.testResults)) {
    errors.push(`${label}: missing or malformed Vitest JSON report`);
    return { ok: false, errors, statuses: new Map(), suiteCount: 0, testCount: 0 };
  }

  if (report.success === false) {
    errors.push(`${label}: Vitest report reported success=false`);
  }

  const suitesByRelPath = new Map();
  for (const suite of report.testResults) {
    const relName = normalizeSuiteName(suite.name, baseDir);
    suitesByRelPath.set(relName, suite);
    if (suite.status !== "passed") {
      errors.push(`${label}: suite ${relName} status=${suite.status ?? "unknown"}`);
    }
    const assertions = suite.assertionResults ?? [];
    if (assertions.length === 0) {
      errors.push(`${label}: suite ${relName} executed 0 tests`);
    }
  }

  for (const expected of expectedFiles) {
    const relExpected = normalizeSuiteName(expected, baseDir);
    if (!suitesByRelPath.has(relExpected)) {
      errors.push(`${label}: missing expected suite ${relExpected}`);
    }
  }

  const statuses = collectTestStatuses(report, baseDir);
  if (statuses.size === 0) {
    errors.push(`${label}: executed 0 tests total`);
  }
  for (const [key, status] of statuses.entries()) {
    if (status !== "passed") {
      errors.push(`${label}: test ${key} status=${status}`);
    }
  }

  return {
    ok: errors.length === 0,
    errors,
    statuses,
    suiteCount: suitesByRelPath.size,
    testCount: statuses.size,
  };
}

export function diffCodeModeResults(stockStatuses, forkStatuses, allowedTestFailures) {
  const regressions = [];
  const allowlisted = [];
  let stockPassed = 0;
  let forkPassed = 0;
  for (const [key, stockStatus] of stockStatuses.entries()) {
    if (stockStatus === "passed") stockPassed += 1;
    const forkStatus = forkStatuses.get(key);
    if (forkStatus === "passed") forkPassed += 1;
    if (stockStatus === "passed" && forkStatus !== "passed") {
      if (allowedTestFailures.has(key)) {
        allowlisted.push({ key, forkStatus: forkStatus ?? "missing" });
      } else {
        regressions.push({ key, forkStatus: forkStatus ?? "missing" });
      }
    }
  }
  return {
    ok: regressions.length === 0 && stockPassed > 0 && stockStatuses.size > 0,
    stockPassed,
    forkPassed,
    totalCompared: stockStatuses.size,
    regressions,
    allowlisted,
  };
}

export function runVitestJson(files, envOverrides, { project = "unit" } = {}) {
  const tmpDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-code-mode-gate-"));
  const reportPath = NodePath.join(tmpDir, "report.json");
  const vpBin = NodePath.join(repo, "node_modules/.bin/vp");
  try {
    const result = NodeChildProcess.spawnSync(
      vpBin,
      [
        "test",
        "run",
        "--project",
        project,
        "--reporter=json",
        `--outputFile=${reportPath}`,
        ...files,
      ],
      {
        cwd: webDir,
        encoding: "utf8",
        env: {
          ...process.env,
          ...envOverrides,
        },
        maxBuffer: 16 * 1024 * 1024,
      },
    );
    const report = NodeFS.existsSync(reportPath)
      ? JSON.parse(NodeFS.readFileSync(reportPath, "utf8"))
      : null;
    return {
      exitCode: result.status,
      signal: result.signal ?? null,
      report,
      stderr: result.stderr ?? "",
      stdout: result.stdout ?? "",
    };
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runCodeModeGate({
  allowlistPath = defaultAllowlistPath,
  upstreamTag = PINNED_UPSTREAM_TAG,
  stockSuites = STOCK_CODE_MODE_SUITES,
  browserSuites = FORK_CODE_MODE_BROWSER_SUITES,
  runVitest = runVitestJson,
  verifyPinnedSuites = verifyUpstreamPinnedSuites,
  verifySeams = verifySeamsSurface,
  baseDir = webDir,
} = {}) {
  const seams = verifySeams();
  const allowlist = readAllowlist(allowlistPath);
  const pinned = verifyPinnedSuites({ suites: stockSuites, upstreamTag });
  const errors = [];

  // Step 1: prove every seam returns its identity default in Code mode under VITE_ATUM_WORK_BUILD=1.
  const seamSuites = ["src/atum/seams.test.ts"];
  const seamRun = runVitest(seamSuites, { VITE_ATUM_WORK_BUILD: "1" }, { project: "unit" });
  const seamValidation = validateVitestRun("seam-identity", seamRun, seamSuites, { baseDir });
  errors.push(...seamValidation.errors);

  // Step 2: run byte-identical pinned upstream Code-mode suites on stock vs fork builds.
  const stockRun = runVitest(stockSuites, { VITE_ATUM_WORK_BUILD: "0" }, { project: "unit" });
  const stockValidation = validateVitestRun("stock-upstream", stockRun, stockSuites, { baseDir });
  errors.push(...stockValidation.errors);

  const forkRun = runVitest(stockSuites, { VITE_ATUM_WORK_BUILD: "1" }, { project: "unit" });
  const forkValidation = validateVitestRun("fork-upstream", forkRun, stockSuites, { baseDir });
  errors.push(...forkValidation.errors);

  const comparison = diffCodeModeResults(
    stockValidation.statuses,
    forkValidation.statuses,
    allowlist.allowedTestFailures,
  );
  if (!comparison.ok) {
    errors.push(
      `stock-vs-fork: ${comparison.regressions.length} regression(s) across ${comparison.totalCompared} compared tests`,
    );
  }

  // Step 3: exercise real Code-mode UI/browser parity under VITE_ATUM_WORK_BUILD=1.
  const browserRun = runVitest(
    browserSuites,
    { VITE_ATUM_WORK_BUILD: "1" },
    { project: "browser" },
  );
  const browserValidation = validateVitestRun("fork-code-mode-browser", browserRun, browserSuites, {
    baseDir,
  });
  errors.push(...browserValidation.errors);

  return {
    ok: errors.length === 0 && comparison.ok,
    errors,
    upstreamTag: pinned.upstreamTag,
    seamsChecked: seams.length,
    seamTestsPassed: seamValidation.testCount,
    suitesCompared: stockSuites.length,
    browserSuitesChecked: browserSuites.length,
    browserTestsPassed: browserValidation.testCount,
    comparison,
    stockExitCode: stockRun.exitCode,
    stockSignal: stockRun.signal ?? null,
    forkExitCode: forkRun.exitCode,
    forkSignal: forkRun.signal ?? null,
    browserExitCode: browserRun.exitCode,
    browserSignal: browserRun.signal ?? null,
    allowlistCount: allowlist.allowedTestFailures.size,
    visualOverridesCount: allowlist.allowedVisualOverrides.length,
  };
}

function main() {
  const argv = process.argv.slice(2);
  let allowlistPath = defaultAllowlistPath;
  let upstreamTag = PINNED_UPSTREAM_TAG;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--allowlist" && argv[i + 1]) allowlistPath = NodePath.resolve(argv[++i]);
    else if (arg === "--upstream-tag" && argv[i + 1]) upstreamTag = argv[++i];
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const result = runCodeModeGate({ allowlistPath, upstreamTag });
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `code-mode-gate (${result.upstreamTag}): seams=${result.seamsChecked} (${result.seamTestsPassed} identity tests passed), suites=${result.suitesCompared}, stock=${result.comparison.stockPassed}/${result.comparison.totalCompared} passed (exit=${result.stockExitCode}), fork=${result.comparison.forkPassed}/${result.comparison.totalCompared} passed (exit=${result.forkExitCode}), browser=${result.browserTestsPassed} passed across ${result.browserSuitesChecked} suite(s) (exit=${result.browserExitCode}), regressions=${result.comparison.regressions.length}, allowlisted=${result.comparison.allowlisted.length}\n`,
    );
    for (const regression of result.comparison.regressions) {
      process.stderr.write(`REGRESSION: ${regression.key} (fork=${regression.forkStatus})\n`);
    }
    for (const error of result.errors) {
      process.stderr.write(`ERROR: ${error}\n`);
    }
  }
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
