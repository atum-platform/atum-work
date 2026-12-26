import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { getThreadModelLabel } from "~/atum/threadModelLabel";

const acp = ProviderDriverKind.make("acpRegistry");
const claude = ProviderDriverKind.make("claudeAgent");

describe("getThreadModelLabel", () => {
  it("names an Atum thread stored under a renamed route by its current model", () => {
    for (const model of ["atum-managed:binh-minh", "atum-managed:default", "atum-managed:opus"]) {
      expect(
        getThreadModelLabel({
          model,
          instanceId: "atum-managed",
          models: [{ slug: model, name: "Old ACP label" }],
          driverKind: acp,
        }),
      ).not.toMatch(/atum-managed|Old ACP/);
    }
    expect(
      getThreadModelLabel({
        model: "atum-managed:binh-minh",
        instanceId: "atum-managed",
        models: [],
        driverKind: acp,
      }),
    ).toBe("GPT-6 Luna");
  });

  it("shows a stored alias as its model's short name beside the provider icon", () => {
    expect(
      getThreadModelLabel({
        model: "opus",
        instanceId: "claudeAgent",
        models: [{ slug: "claude-opus-4-6", name: "Claude Opus 4.6", aliases: ["opus"] }],
        driverKind: claude,
      }),
    ).toBe("Opus 4.6");
  });

  it("keeps another provider's unknown slug out of Atum's catalog", () => {
    expect(
      getThreadModelLabel({ model: "sonnet", instanceId: "cursor", models: [], driverKind: acp }),
    ).toBe("sonnet");
    expect(
      getThreadModelLabel({
        model: "claude-opus-4-6",
        instanceId: "claudeAgent",
        models: [],
        driverKind: claude,
      }),
    ).toBe("Claude Opus 4.6");
  });
});
