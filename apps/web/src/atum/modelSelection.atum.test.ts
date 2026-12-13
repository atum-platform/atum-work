import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import { DEFAULT_UNIFIED_SETTINGS, type UnifiedSettings } from "@t3tools/contracts/settings";
import { expect, it } from "vite-plus/test";

import {
  getAppModelOptionsForInstance,
  resolveAppModelSelectionForInstance,
} from "../modelSelection";
import { providerInstanceEntriesFor } from "../providerInstances";

function provider(input: {
  provider?: ProviderDriverKind;
  instanceId: string;
  models?: ReadonlyArray<string>;
}): ServerProvider {
  const driver =
    input.provider ??
    (input.instanceId.startsWith("claude_")
      ? ProviderDriverKind.make("claudeAgent")
      : ProviderDriverKind.make("codex"));
  return {
    instanceId: ProviderInstanceId.make(input.instanceId),
    driver,
    enabled: true,
    installed: true,
    version: null,
    status: "ready",
    auth: { status: "authenticated" },
    checkedAt: "2026-01-01T00:00:00.000Z",
    models: (input.models ?? []).map((slug) => ({
      slug,
      name: slug,
      isCustom: false,
      capabilities: {},
    })),
    slashCommands: [],
    skills: [],
  };
}

it("keeps a saved Atum model on its original route when ACP removes the offer", () => {
  const instanceId = ProviderInstanceId.make("atum-managed");
  const luna = "atum-managed:nguyet-thuc";
  const terra = "atum-managed:nhat-thuc";
  const saved = "atum-managed:sonnet";
  const providers = [
    provider({
      provider: ProviderDriverKind.make("acpRegistry"),
      instanceId,
      models: [luna, terra],
    }),
  ];
  const settings: UnifiedSettings = {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerModelPreferences: { [instanceId]: { hiddenModels: [terra], modelOrder: [] } },
  };
  const [entry] = providerInstanceEntriesFor(providers, settings, null);
  expect(getAppModelOptionsForInstance(settings, entry!)).toMatchObject([{ slug: luna }]);
  expect(getAppModelOptionsForInstance(settings, entry!, saved)).toMatchObject([
    { slug: luna, name: "GPT-6 Luna" },
    { slug: saved, name: "Sonnet 5.5", isUnavailable: true },
  ]);
  expect(
    resolveAppModelSelectionForInstance(instanceId, settings, providers, saved, {
      preserveUnavailableSelection: true,
    }),
  ).toBe(saved);
});

it("resolves legacy atum-managed:binh-minh alias to nguyet-thuc without marking it unavailable", () => {
  const instanceId = ProviderInstanceId.make("atum-managed");
  const luna = "atum-managed:nguyet-thuc";
  const legacy = "atum-managed:binh-minh";
  const providers = [
    provider({
      provider: ProviderDriverKind.make("acpRegistry"),
      instanceId,
      models: [luna, "atum-managed:nhat-thuc"],
    }),
  ];
  const [entry] = providerInstanceEntriesFor(providers, DEFAULT_UNIFIED_SETTINGS, null);
  const options = getAppModelOptionsForInstance(DEFAULT_UNIFIED_SETTINGS, entry!, legacy);
  expect(options.map((option) => option.slug)).toEqual([luna, "atum-managed:nhat-thuc"]);
  expect(options.some((option) => option.isUnavailable)).toBe(false);
  expect(
    resolveAppModelSelectionForInstance(instanceId, DEFAULT_UNIFIED_SETTINGS, providers, legacy, {
      preserveUnavailableSelection: true,
    }),
  ).toBe(luna);
});
