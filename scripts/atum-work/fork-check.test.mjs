import * as NodeAssert from "node:assert/strict";
import * as WorkTest from "./testRunner.mjs";

import { countMergeTreeConflicts } from "./fork-check.mjs";

WorkTest.test("countMergeTreeConflicts degrades gracefully when nextTag ref is absent", () => {
  const result = countMergeTreeConflicts({
    headRef: "HEAD",
    nextTag: "refs/tags/__nonexistent_upstream_tag_for_test__",
  });
  NodeAssert.deepEqual(result, { available: false, conflicts: null });
});
