import { DEFAULT_SERVER_SETTINGS, ProviderInstanceId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  applyServerSettingsPatch,
  fallbackTextGenerationModelSelection,
} from "./atumServerSettings.ts";

describe("serverSettings (Atum extensions)", () => {
  it("skips a driver default its catalog does not list for a preferred or listed model", () => {
    const opencode = ProviderInstanceId.make("opencode");
    const onlyOpenCode = (instanceId: ProviderInstanceId, _driver: unknown, model: string) =>
      instanceId === opencode && model !== "atum/image";
    const listedModels = (instanceId: ProviderInstanceId) =>
      instanceId === opencode ? ["atum/image", "atum/fast", "atum/lead"] : undefined;
    // An unlisted Big Pickle is never chosen; the first listed model that can write text is.
    expect(fallbackTextGenerationModelSelection({}, onlyOpenCode, { listedModels })).toEqual({
      instanceId: opencode,
      model: "atum/fast",
    });
    // A preferred selection on that instance wins over the catalog order.
    expect(
      fallbackTextGenerationModelSelection({}, onlyOpenCode, {
        listedModels,
        preferredModelSelections: [undefined, { instanceId: opencode, model: "atum/lead" }],
      }),
    ).toEqual({ instanceId: opencode, model: "atum/lead" });
    // A catalog that lists its driver default still uses it first.
    expect(
      fallbackTextGenerationModelSelection({}, onlyOpenCode, {
        listedModels: () => ["atum/fast", "opencode/big-pickle"],
      }),
    ).toEqual({ instanceId: opencode, model: "opencode/big-pickle" });
  });

  it("replaces and clears the fallback without carrying model options", () => {
    const fallbackModelSelection = { instanceId: ProviderInstanceId.make("codex"), model: "new" };
    const settings = applyServerSettingsPatch(
      {
        ...DEFAULT_SERVER_SETTINGS,
        fallbackModelSelection: {
          ...fallbackModelSelection,
          model: "old",
          options: [{ id: "effort", value: "high" }],
        },
      },
      { fallbackModelSelection },
    );
    expect(settings.fallbackModelSelection).toEqual(fallbackModelSelection);
    expect(
      applyServerSettingsPatch(settings, { fallbackModelSelection: null }).fallbackModelSelection,
    ).toBeNull();
  });
});
