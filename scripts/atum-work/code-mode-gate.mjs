// S-4 Stock Code-mode parity gate: checks S-1 seams and compares unmodified upstream suites on stock vs fork builds.
// Usage: node scripts/atum-work/code-mode-gate.mjs [--allowlist <path>] [--json]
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

export const REQUIRED_SEAMS = [
  "filePreviewRenderer",
  "panelSurfaceFilter",
  "composerExtras",
  "sidebarRowFilter",
  "timelineRowRenderer",
  "threadViewStateSync",
];

// Unmodified upstream suites exercising Code-mode state, routing, pickers, panels, and settings.
export const STOCK_CODE_MODE_SUITES = [
  "src/rightPanelStore.test.ts",
  "src/components/files/FilePreviewPanel.test.ts",
  "src/modelSelection.test.ts",
  "src/keybindings.test.ts",
  "src/threadRoutes.test.ts",
  "src/components/settings/settingsSearch.test.ts",
  "src/composer-logic.test.ts",
  "src/session-logic.test.ts",
];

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

function collectTestStatuses(vitestReport) {
  const statuses = new Map();
  for (const suite of vitestReport.testResults ?? []) {
    const relName = NodePath.relative(webDir, suite.name);
    for (const assertion of suite.assertionResults ?? []) {
      const key = `${relName} :: ${assertion.fullName}`;
      statuses.set(key, assertion.status);
    }
  }
  return statuses;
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
    ok: regressions.length === 0,
    stockPassed,
    forkPassed,
    totalCompared: stockStatuses.size,
    regressions,
    allowlisted,
  };
}

function runVitestJson(files, envOverrides) {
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
        "unit",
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
    if (!NodeFS.existsSync(reportPath)) {
      throw new Error(
        `Vitest failed to write JSON report (exit=${result.status}):\n${result.stderr || result.stdout}`,
      );
    }
    return {
      exitCode: result.status ?? 1,
      report: JSON.parse(NodeFS.readFileSync(reportPath, "utf8")),
    };
  } finally {
    NodeFS.rmSync(tmpDir, { recursive: true, force: true });
  }
}

export function runCodeModeGate({ allowlistPath = defaultAllowlistPath } = {}) {
  const seams = verifySeamsSurface();
  const allowlist = readAllowlist(allowlistPath);

  // Step 1: prove every seam returns its identity default in Code mode.
  const seamRun = runVitestJson(["src/atum/seams.test.ts"], { VITE_ATUM_WORK_BUILD: "1" });
  const seamStatuses = collectTestStatuses(seamRun.report);
  const seamFailures = [...seamStatuses.entries()].filter(([, status]) => status !== "passed");
  if (seamRun.exitCode !== 0 || seamFailures.length > 0) {
    throw new Error(
      `Seam identity test failed: ${seamFailures.map(([k]) => k).join(", ") || `exit=${seamRun.exitCode}`}`,
    );
  }

  // Step 2: run unmodified upstream Code-mode suites on stock (VITE_ATUM_WORK_BUILD=0) vs fork (VITE_ATUM_WORK_BUILD=1).
  const stockRun = runVitestJson(STOCK_CODE_MODE_SUITES, { VITE_ATUM_WORK_BUILD: "0" });
  const forkRun = runVitestJson(STOCK_CODE_MODE_SUITES, { VITE_ATUM_WORK_BUILD: "1" });
  const stockStatuses = collectTestStatuses(stockRun.report);
  const forkStatuses = collectTestStatuses(forkRun.report);
  const comparison = diffCodeModeResults(
    stockStatuses,
    forkStatuses,
    allowlist.allowedTestFailures,
  );

  return {
    ok: comparison.ok && stockRun.exitCode === 0,
    seamsChecked: seams.length,
    seamTestsPassed: seamStatuses.size,
    suitesCompared: STOCK_CODE_MODE_SUITES.length,
    comparison,
    stockExitCode: stockRun.exitCode,
    forkExitCode: forkRun.exitCode,
    allowlistCount: allowlist.allowedTestFailures.size,
    visualOverridesCount: allowlist.allowedVisualOverrides.length,
  };
}

function main() {
  const argv = process.argv.slice(2);
  let allowlistPath = defaultAllowlistPath;
  let json = false;
  for (let i = 0; i < argv.length; i += 1) {
    const arg = argv[i];
    if (arg === "--json") json = true;
    else if (arg === "--allowlist" && argv[i + 1]) allowlistPath = NodePath.resolve(argv[++i]);
    else throw new Error(`Unknown argument: ${arg}`);
  }
  const result = runCodeModeGate({ allowlistPath });
  if (json) {
    process.stdout.write(`${JSON.stringify(result, null, 2)}\n`);
  } else {
    process.stdout.write(
      `code-mode-gate: seams=${result.seamsChecked} (${result.seamTestsPassed} identity tests passed), suites=${result.suitesCompared}, stock=${result.comparison.stockPassed}/${result.comparison.totalCompared} passed, fork=${result.comparison.forkPassed}/${result.comparison.totalCompared} passed, regressions=${result.comparison.regressions.length}, allowlisted=${result.comparison.allowlisted.length}\n`,
    );
    for (const regression of result.comparison.regressions) {
      process.stderr.write(`REGRESSION: ${regression.key} (fork=${regression.forkStatus})\n`);
    }
  }
  if (!result.ok) {
    process.exitCode = 1;
  }
}

if (process.argv[1] && NodeURL.pathToFileURL(process.argv[1]).href === import.meta.url) {
  main();
}
