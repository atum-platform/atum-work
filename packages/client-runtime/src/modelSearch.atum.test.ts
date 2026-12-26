import { describe, expect, it } from "vite-plus/test";

import { rankModelPickerSearch, scoreModelPickerSearch } from "./modelSearch.ts";

type CatalogModel = {
  driverKind: string;
  providerDisplayName: string;
  name: string;
  slug?: string;
  subProvider?: string;
  isFavorite?: boolean;
};

describe("modelSearch (Atum extensions)", () => {
  it("finds a model by its slug when its display name differs", () => {
    const model = { driverKind: "acpRegistry", providerDisplayName: "Atum", name: "GPT-6 Luna" };
    expect(scoreModelPickerSearch(model, "nguyet")).toBeNull();
    expect(
      scoreModelPickerSearch({ ...model, slug: "atum-managed:nguyet-thuc" }, "nguyet"),
    ).not.toBeNull();
  });

  it("matches the provider when the name does not", () => {
    const models: CatalogModel[] = [
      { driverKind: "moonshot", providerDisplayName: "Moonshot", name: "Kimi K3" },
      { driverKind: "moonshot", providerDisplayName: "Moonshot", name: "Kimi K2.5" },
      { driverKind: "moonshot", providerDisplayName: "Moonshot", name: "Kimi K2" },
    ];
    expect(rankModelPickerSearch(models, "moonshot", (m) => m).map((m) => m.name)).toEqual([
      "Kimi K3",
      "Kimi K2.5",
      "Kimi K2",
    ]);
  });

  it("ranks a favorite above newer models in the same family", () => {
    const models: CatalogModel[] = [
      { driverKind: "claudeAgent", providerDisplayName: "Claude", name: "Claude Opus 5.5" },
      { driverKind: "claudeAgent", providerDisplayName: "Claude", name: "Claude Opus 5" },
      {
        driverKind: "claudeAgent",
        providerDisplayName: "Claude",
        name: "Claude Opus 4.5",
        isFavorite: true,
      },
    ];
    expect(rankModelPickerSearch(models, "opus", (m) => m).map((m) => m.name)).toEqual([
      "Claude Opus 4.5",
      "Claude Opus 5.5",
      "Claude Opus 5",
    ]);
  });
});
