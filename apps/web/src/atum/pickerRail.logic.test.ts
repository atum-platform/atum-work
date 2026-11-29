import { describe, expect, it } from "vite-plus/test";

import { atumPickerRail } from "./pickerRail.logic";

type Probe = "ready" | "signed-out" | "checking" | "missing" | "missing-retained";

function entry(instanceId: string, driverKind: string, probe: Probe) {
  const installed = probe === "ready" || probe === "signed-out";
  const status =
    probe === "ready"
      ? "ready"
      : probe === "signed-out" || probe === "checking"
        ? "warning"
        : "error";
  return {
    instanceId,
    driverKind,
    installed,
    status,
    snapshot: { modelsRetained: probe === "missing-retained" },
  };
}

// The providers Atum's desktop seeds into Work, each in a state T3's check can report.
const seeded = [
  entry("codex", "codex", "ready"),
  entry("claudeAgent", "claudeAgent", "signed-out"),
  entry("antigravity", "antigravity", "checking"),
  entry("copilot", "acpRegistry", "missing"),
  entry("kiro", "kiro", "missing-retained"),
  entry("opencode", "opencode", "missing"),
  entry("atum-managed", "acpRegistry", "ready"),
];
const ids = (entries: ReadonlyArray<{ instanceId: string }>) =>
  entries.map((each) => each.instanceId);

describe("the Work picker rail", () => {
  it("puts Atum first and keeps T3's order for the rest", () => {
    expect(ids(atumPickerRail(seeded, "codex"))).toEqual([
      "atum-managed",
      "codex",
      "claudeAgent",
      "antigravity",
      "kiro",
    ]);
  });

  it("lists only providers T3 found here, keeping signed-out and still-checking ones", () => {
    const shown = ids(atumPickerRail(seeded, "codex"));
    expect(shown).not.toContain("copilot");
    expect(shown).not.toContain("opencode");
    expect(shown).toEqual(expect.arrayContaining(["claudeAgent", "antigravity"]));
  });

  it("keeps the selected provider even when T3 no longer finds it", () => {
    expect(ids(atumPickerRail(seeded, "opencode"))).toContain("opencode");
  });
});
