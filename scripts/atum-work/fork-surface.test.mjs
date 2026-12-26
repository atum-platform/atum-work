import * as NodeAssert from "node:assert/strict";
import * as WorkTest from "./testRunner.mjs";

import { evaluateRatchet, parseNameStatus } from "./fork-surface.mjs";

WorkTest.test(
  "parseNameStatus separates fork-only added files from modified upstream files",
  () => {
    const sample = [
      "M\tapps/web/src/components/ChatView.tsx",
      "A\tapps/web/src/atum/seams.ts",
      "D\tscripts/atum-work/replay.sh",
      "A\tapps/web/src/atum/workPanel.ts",
      "T\tapps/web/src/index.css",
    ].join("\n");
    const parsed = parseNameStatus(sample);
    NodeAssert.deepEqual(parsed.modified, [
      "apps/web/src/components/ChatView.tsx",
      "apps/web/src/index.css",
      "scripts/atum-work/replay.sh",
    ]);
    NodeAssert.deepEqual(parsed.added, [
      "apps/web/src/atum/seams.ts",
      "apps/web/src/atum/workPanel.ts",
    ]);
  },
);

WorkTest.test(
  "evaluateRatchet passes when modified is at or below baseline even if added grows",
  () => {
    const baseline = {
      upstreamTag: "v0.1.17",
      upstreamSha: "7d83e0cad934e53da313b1e4e410695d9706669d",
      modified: 120,
      added: 95,
    };
    const same = evaluateRatchet(baseline, {
      ...baseline,
      modified: 120,
      added: 110,
    });
    NodeAssert.equal(same.ok, true);
    NodeAssert.equal(same.deltaModified, 0);
    NodeAssert.equal(same.deltaAdded, 15);

    const shrunk = evaluateRatchet(baseline, {
      ...baseline,
      modified: 112,
      added: 115,
    });
    NodeAssert.equal(shrunk.ok, true);
    NodeAssert.equal(shrunk.deltaModified, -8);
  },
);

WorkTest.test("evaluateRatchet fails when modified upstream files rise above baseline", () => {
  const baseline = {
    upstreamTag: "v0.1.17",
    upstreamSha: "7d83e0cad934e53da313b1e4e410695d9706669d",
    modified: 120,
    added: 95,
  };
  const regressed = evaluateRatchet(baseline, {
    ...baseline,
    modified: 121,
    added: 95,
  });
  NodeAssert.equal(regressed.ok, false);
  NodeAssert.equal(regressed.deltaModified, 1);
  NodeAssert.match(regressed.errors[0] ?? "", /ratchet failed/i);
});
