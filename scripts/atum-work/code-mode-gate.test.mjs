import * as NodeAssert from "node:assert/strict";
import * as WorkTest from "./testRunner.mjs";

import {
  diffCodeModeResults,
  FORK_CODE_MODE_BROWSER_SUITES,
  PINNED_UPSTREAM_TAG,
  REQUIRED_SEAMS,
  runCodeModeGate,
  STOCK_CODE_MODE_SUITES,
  validateVitestRun,
  verifySeamsSurface,
  verifyUpstreamPinnedSuites,
} from "./code-mode-gate.mjs";

function makePassingReport(files) {
  return {
    success: true,
    testResults: files.map((file) => ({
      name: file,
      status: "passed",
      assertionResults: [
        {
          fullName: `${file} passes`,
          status: "passed",
        },
      ],
    })),
  };
}

WorkTest.test("verifySeamsSurface confirms all 6 S-1 extension points are exported", () => {
  const seams = verifySeamsSurface();
  NodeAssert.deepEqual(seams, REQUIRED_SEAMS);
});

WorkTest.test(
  "verifyUpstreamPinnedSuites confirms every STOCK_CODE_MODE_SUITES file is byte-identical to v0.1.17",
  () => {
    const result = verifyUpstreamPinnedSuites();
    NodeAssert.equal(result.upstreamTag, PINNED_UPSTREAM_TAG);
    NodeAssert.equal(result.verifiedSuites, STOCK_CODE_MODE_SUITES.length);
  },
);

WorkTest.test("verifyUpstreamPinnedSuites rejects fork-modified upstream test files", () => {
  NodeAssert.throws(
    () => verifyUpstreamPinnedSuites({ suites: ["src/reactCompilerCoverage.test.ts"] }),
    /differs from pinned v0\.1\.17/u,
  );
});

WorkTest.test(
  "diffCodeModeResults catches unallowlisted regressions and honors reviewed allowlist",
  () => {
    const stock = new Map([
      ["suite.test.ts :: keeps stock behavior", "passed"],
      ["suite.test.ts :: brand-only assertion", "passed"],
    ]);
    const forkClean = new Map([
      ["suite.test.ts :: keeps stock behavior", "passed"],
      ["suite.test.ts :: brand-only assertion", "passed"],
    ]);
    const clean = diffCodeModeResults(stock, forkClean, new Set());
    NodeAssert.equal(clean.ok, true);
    NodeAssert.equal(clean.regressions.length, 0);

    const forkBroken = new Map([
      ["suite.test.ts :: keeps stock behavior", "failed"],
      ["suite.test.ts :: brand-only assertion", "failed"],
    ]);
    const failed = diffCodeModeResults(
      stock,
      forkBroken,
      new Set(["suite.test.ts :: brand-only assertion"]),
    );
    NodeAssert.equal(failed.ok, false);
    NodeAssert.equal(failed.allowlisted.length, 1);
    NodeAssert.equal(failed.regressions.length, 1);
    NodeAssert.equal(failed.regressions[0].key, "suite.test.ts :: keeps stock behavior");
  },
);

WorkTest.test(
  "runCodeModeGate FAILS when a runner exits 1 even after writing passing JSON assertions",
  () => {
    const stockSuites = ["src/rightPanelStore.test.ts"];
    const browserSuites = FORK_CODE_MODE_BROWSER_SUITES;

    // Fork runner writes all-passing JSON assertions, yet exits with code 1.
    const forkExitOne = runCodeModeGate({
      stockSuites,
      browserSuites,
      verifyPinnedSuites: ({ suites, upstreamTag }) => ({
        upstreamTag,
        verifiedSuites: suites.length,
      }),
      runVitest: (files, env) => ({
        exitCode: files[0] === stockSuites[0] && env.VITE_ATUM_WORK_BUILD === "1" ? 1 : 0,
        signal: null,
        report: makePassingReport(files),
      }),
    });
    NodeAssert.equal(forkExitOne.ok, false);
    NodeAssert.equal(forkExitOne.forkExitCode, 1);
    NodeAssert.ok(
      forkExitOne.errors.some(
        (err) => err.includes("fork-upstream") && err.includes("non-zero status 1"),
      ),
    );

    // Stock runner writes all-passing JSON assertions, yet exits with code 1.
    const stockExitOne = runCodeModeGate({
      stockSuites,
      browserSuites,
      verifyPinnedSuites: ({ suites, upstreamTag }) => ({
        upstreamTag,
        verifiedSuites: suites.length,
      }),
      runVitest: (files, env) => ({
        exitCode: files[0] === stockSuites[0] && env.VITE_ATUM_WORK_BUILD === "0" ? 1 : 0,
        signal: null,
        report: makePassingReport(files),
      }),
    });
    NodeAssert.equal(stockExitOne.ok, false);
    NodeAssert.equal(stockExitOne.stockExitCode, 1);
    NodeAssert.ok(
      stockExitOne.errors.some(
        (err) => err.includes("stock-upstream") && err.includes("non-zero status 1"),
      ),
    );

    // Browser runner writes all-passing JSON assertions, yet exits with code 1.
    const browserExitOne = runCodeModeGate({
      stockSuites,
      browserSuites,
      verifyPinnedSuites: ({ suites, upstreamTag }) => ({
        upstreamTag,
        verifiedSuites: suites.length,
      }),
      runVitest: (files, _env, options) => ({
        exitCode: options?.project === "browser" ? 1 : 0,
        signal: null,
        report: makePassingReport(files),
      }),
    });
    NodeAssert.equal(browserExitOne.ok, false);
    NodeAssert.equal(browserExitOne.browserExitCode, 1);
    NodeAssert.ok(
      browserExitOne.errors.some(
        (err) => err.includes("fork-code-mode-browser") && err.includes("non-zero status 1"),
      ),
    );
  },
);

WorkTest.test("validateVitestRun rejects signals, missing suites, and 0 executed tests", () => {
  const signaled = validateVitestRun(
    "fork-upstream",
    {
      exitCode: 0,
      signal: "SIGKILL",
      report: makePassingReport(["src/a.test.ts"]),
    },
    ["src/a.test.ts"],
  );
  NodeAssert.equal(signaled.ok, false);
  NodeAssert.ok(signaled.errors.some((err) => err.includes("SIGKILL")));

  const missingSuite = validateVitestRun(
    "fork-upstream",
    {
      exitCode: 0,
      signal: null,
      report: makePassingReport(["src/a.test.ts"]),
    },
    ["src/a.test.ts", "src/b.test.ts"],
  );
  NodeAssert.equal(missingSuite.ok, false);
  NodeAssert.ok(
    missingSuite.errors.some((err) => err.includes("missing expected suite src/b.test.ts")),
  );

  const zeroTests = validateVitestRun(
    "fork-upstream",
    {
      exitCode: 0,
      signal: null,
      report: {
        success: true,
        testResults: [
          {
            name: "src/a.test.ts",
            status: "passed",
            assertionResults: [],
          },
        ],
      },
    },
    ["src/a.test.ts"],
  );
  NodeAssert.equal(zeroTests.ok, false);
  NodeAssert.ok(zeroTests.errors.some((err) => err.includes("0 tests")));
});
