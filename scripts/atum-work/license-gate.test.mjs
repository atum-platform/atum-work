import * as NodeAssert from "node:assert/strict";
import * as WorkTest from "./testRunner.mjs";

import { classifyLicense, evaluateLicenses } from "./license-gate.mjs";

WorkTest.test("refuses AGPL, GPL-only, NOASSERTION and unknown licences but not LGPL", () => {
  NodeAssert.equal(classifyLicense("x", "AGPL-3.0-only").status, "refused");
  NodeAssert.equal(classifyLicense("x", "GPL-3.0-or-later").status, "refused");
  NodeAssert.equal(classifyLicense("x", "NOASSERTION").status, "refused");
  NodeAssert.equal(classifyLicense("x", "Unknown").status, "refused");
  NodeAssert.equal(classifyLicense("x", "").status, "refused");
  NodeAssert.equal(classifyLicense("x", "(Apache-2.0 AND GPL-2.0)").status, "refused");
  NodeAssert.equal(classifyLicense("x", "LGPL-3.0").status, "ok");
  NodeAssert.equal(classifyLicense("x", "(Apache-2.0 AND OFL-1.1)").status, "ok");
  NodeAssert.equal(classifyLicense("x", "(MIT OR Apache-2.0)").status, "ok");
});

WorkTest.test("a dual licence with a GPL option passes only with a recorded election", () => {
  NodeAssert.deepEqual(classifyLicense("jszip", "(MIT OR GPL-3.0-or-later)"), {
    status: "elected",
    option: "MIT",
  });
  NodeAssert.equal(classifyLicense("other-zip", "(MIT OR GPL-3.0-or-later)").status, "refused");
});

WorkTest.test("reviewed upstream packages are reported, new violations refused", () => {
  const result = evaluateLicenses({
    "Apache-2.0": [{ name: "@betteroffice/docx-react", versions: ["0.6.1"] }],
    "LGPL-3.0": [{ name: "heic-to", versions: ["1.5.2"] }],
    Unknown: [{ name: "@anthropic-ai/claude-agent-sdk", versions: ["0.3.321"] }],
    NOASSERTION: [{ name: "surprise", versions: ["1.0.0"] }],
    "(MIT OR GPL-3.0-or-later)": [{ name: "jszip", versions: ["3.10.1"] }],
  });
  NodeAssert.deepEqual(
    result.refused.map((entry) => entry.name),
    ["surprise"],
  );
  NodeAssert.deepEqual(
    result.accepted.map((entry) => entry.name),
    ["@anthropic-ai/claude-agent-sdk"],
  );
  NodeAssert.deepEqual(
    result.elected.map((entry) => `${entry.name}:${entry.option}`),
    ["jszip:MIT"],
  );
});

WorkTest.test(
  "vendored OpenDesign passes through its provenance, NOTICE and the web licence manifest",
  async () => {
    const { ATUM_CUSTOM_NOTICES, checkVendoredLicenses, renderAtumLicenseConfig } =
      await import("./license-gate.mjs");
    NodeAssert.deepEqual(checkVendoredLicenses(), [
      {
        name: "OpenDesign",
        license: "Apache-2.0",
        commit: "2fadcd53cdd628e4e5f771f31a7298c15a288658",
      },
    ]);
    const merged = JSON.parse(
      renderAtumLicenseConfig('{"customNotices":[{"name":"x"}],"packageOverrides":[]}'),
    );
    NodeAssert.deepEqual(merged.customNotices, [{ name: "x" }, ...ATUM_CUSTOM_NOTICES]);
    NodeAssert.deepEqual(merged.packageOverrides, []);
  },
);
