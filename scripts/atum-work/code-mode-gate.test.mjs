import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { diffCodeModeResults, REQUIRED_SEAMS, verifySeamsSurface } from "./code-mode-gate.mjs";

NodeTest.test("verifySeamsSurface confirms all 6 S-1 extension points are exported", () => {
  const seams = verifySeamsSurface();
  NodeAssert.deepEqual(seams, REQUIRED_SEAMS);
});

NodeTest.test(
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
