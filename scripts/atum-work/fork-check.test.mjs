import * as NodeAssert from "node:assert/strict";
import * as NodeTest from "node:test";

import { countMergeTreeConflicts } from "./fork-check.mjs";

NodeTest.test("countMergeTreeConflicts degrades gracefully when nextTag ref is absent", () => {
  const result = countMergeTreeConflicts({
    headRef: "HEAD",
    nextTag: "refs/tags/__nonexistent_upstream_tag_for_test__",
  });
  NodeAssert.deepEqual(result, { available: false, conflicts: null });
});
