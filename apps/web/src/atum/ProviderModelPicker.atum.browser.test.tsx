import {
  DEFAULT_CLIENT_SETTINGS,
  DEFAULT_UNIFIED_SETTINGS,
  ProviderDriverKind,
  ProviderInstanceId,
  type UnifiedSettings,
} from "@t3tools/contracts";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";
import "~/index.css";

import { render } from "../../test/render";
import { __setClientSettingsForTests } from "../hooks/useSettings";
import { getAppModelOptionsForInstance } from "../modelSelection";
import { brandProviderInstanceEntries, providerInstanceEntriesFor } from "../providerInstances";
import { ProviderModelPicker } from "../components/chat/ProviderModelPicker";

const acpDriver = ProviderDriverKind.make("acpRegistry");

function enabledAcpSettings(instanceIds: ReadonlyArray<ProviderInstanceId>): UnifiedSettings {
  return {
    ...DEFAULT_UNIFIED_SETTINGS,
    providerInstances: {
      ...DEFAULT_UNIFIED_SETTINGS.providerInstances,
      ...Object.fromEntries(instanceIds.map((id) => [id, { driver: acpDriver, enabled: true }])),
    },
  };
}

it("hides an enabled delegated provider from tabs and model search", async () => {
  const owner = ProviderInstanceId.make("atum-managed");
  const delegated = ProviderInstanceId.make("atum-managed-delegated");
  const driver = acpDriver;
  const settings = enabledAcpSettings([owner, delegated]);
  const entries = brandProviderInstanceEntries(
    providerInstanceEntriesFor(
      [owner, delegated].map((instanceId) => ({
        instanceId,
        driver,
        displayName: instanceId === owner ? "Atum" : "Atum Delegated",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [
          {
            slug: "nguyet-thuc",
            name: "Old ACP label",
            isCustom: false,
            capabilities: {},
          },
        ],
        slashCommands: [],
        skills: [],
      })),
      settings,
      null,
    ),
    { providerInstances: { [delegated]: { driver, config: { showInPicker: false } } } },
  );
  expect(entries.find((entry) => entry.instanceId === delegated)?.enabled).toBe(true);
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={owner}
      model="nguyet-thuc"
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={new Map(entries.map((entry) => [entry.instanceId, entry.models]))}
      onInstanceModelChange={vi.fn()}
    />,
  );
  await screen.getByRole("button", { name: "GPT-6 Luna", exact: true }).click();
  await expect
    .element(page.getByRole("button", { name: "Atum Delegated", exact: true }))
    .not.toBeInTheDocument();
  await page.getByRole("combobox").fill("Delegated");
  await expect
    .element(page.getByRole("option", { name: /Delegated Luna/ }))
    .not.toBeInTheDocument();
});

it("keeps the active legacy model visible when collapsing older models", async () => {
  const instanceId = ProviderInstanceId.make("atum-managed");
  const luna = "atum-managed:nguyet-thuc";
  const opus = "atum-managed:opus";
  const settings = enabledAcpSettings([instanceId]);
  const entries = providerInstanceEntriesFor(
    [
      {
        instanceId,
        driver: acpDriver,
        displayName: "Old ACP provider",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [
          opus,
          "atum-managed:grok",
          "atum-managed:sonnet",
          luna,
          "atum-managed:nhat-thuc",
        ].map((slug) => ({
          slug,
          name: "Old ACP label",
          isCustom: false,
          capabilities: null,
        })),
        slashCommands: [],
        skills: [],
      },
    ],
    settings,
    null,
  );
  const onInstanceModelChange = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model={opus}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={
        new Map(
          entries.map((entry) => [
            entry.instanceId,
            getAppModelOptionsForInstance(settings, entry, opus),
          ]),
        )
      }
      onInstanceModelChange={onInstanceModelChange}
    />,
  );
  await screen.getByRole("button", { name: "Opus 5.5", exact: true }).click();
  const selected = page.getByRole("option", { name: /Opus 5.5/ });
  const other = page.getByRole("option", { name: /Grok 4.7/ });
  await expect.element(other).toBeVisible();
  await page.getByText("Show less", { exact: true }).click();
  await expect.element(other).not.toBeInTheDocument();
  await expect.element(selected).toBeVisible();
  await page.getByText("Show more", { exact: true }).click();
  await expect.element(selected).toBeVisible();
  expect(onInstanceModelChange).not.toHaveBeenCalled();
});

it("uses native expansion and search for Atum and selects the original ACP slug", async () => {
  const instanceId = ProviderInstanceId.make("atum-managed");
  const luna = "atum-managed:nguyet-thuc";
  const opus = "atum-managed:opus";
  const settings = enabledAcpSettings([instanceId]);
  const entries = providerInstanceEntriesFor(
    [
      {
        instanceId,
        driver: acpDriver,
        displayName: "Old ACP provider",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-01-01T00:00:00.000Z",
        models: [opus, "atum-managed:sonnet", luna, "atum-managed:nhat-thuc"].map((slug) => ({
          slug,
          name: "Old ACP label",
          isCustom: false,
          capabilities: null,
        })),
        slashCommands: [],
        skills: [],
      },
    ],
    settings,
    null,
  );
  const onInstanceModelChange = vi.fn();
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model={luna}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={
        new Map(
          entries.map((entry) => [
            entry.instanceId,
            getAppModelOptionsForInstance(settings, entry, luna),
          ]),
        )
      }
      onInstanceModelChange={onInstanceModelChange}
    />,
  );
  await screen.getByRole("button", { name: "GPT-6 Luna", exact: true }).click();
  await expect.element(page.getByRole("button", { name: "Atum", exact: true })).toBeVisible();
  for (const name of ["GPT-6 Luna", "GPT-6.1 Terra", "Sonnet 5.5"]) {
    await expect.element(page.getByRole("option").filter({ hasText: name })).toBeVisible();
  }
  const expandedModel = page.getByRole("option", { name: /Opus 5.5/ });
  await expect.element(expandedModel).not.toBeInTheDocument();
  await page.getByText("Show more", { exact: true }).click();
  await expect.element(expandedModel).toBeVisible();
  await page.getByText("Show less", { exact: true }).click();
  await expect.element(expandedModel).not.toBeInTheDocument();
  await page.getByRole("combobox").fill("nguyet");
  await expect.element(page.getByRole("option").filter({ hasText: "GPT-6 Luna" })).toBeVisible();
  await page.getByRole("combobox").fill("Opus");
  await expandedModel.click();
  expect(onInstanceModelChange).toHaveBeenCalledWith(instanceId, opus);

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: instanceId, model: opus }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await screen.getByRole("button", { name: "GPT-6 Luna", exact: true }).click();
  await page.getByRole("combobox").fill("");
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await expect.element(expandedModel).toBeVisible();
});

it("resolves legacy atum-managed:binh-minh to GPT-6 Luna without an Unavailable badge", async () => {
  const instanceId = ProviderInstanceId.make("atum-managed");
  const luna = "atum-managed:nguyet-thuc";
  const legacy = "atum-managed:binh-minh";
  const settings = enabledAcpSettings([instanceId]);
  const entries = providerInstanceEntriesFor(
    [
      {
        instanceId,
        driver: acpDriver,
        displayName: "Atum",
        enabled: true,
        installed: true,
        version: null,
        status: "ready",
        auth: { status: "authenticated" },
        checkedAt: "2026-12-08T12:00:00.000Z",
        models: [luna, "atum-managed:nhat-thuc"].map((slug) => ({
          slug,
          name: "Old ACP label",
          isCustom: false,
          capabilities: null,
        })),
        slashCommands: [],
        skills: [],
      },
    ],
    settings,
    null,
  );

  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    favorites: [{ provider: instanceId, model: legacy }],
  });
  using _settings = {
    [Symbol.dispose]: () => __setClientSettingsForTests(DEFAULT_CLIENT_SETTINGS),
  };
  await using screen = await render(
    <ProviderModelPicker
      environmentId={null}
      activeInstanceId={instanceId}
      model={legacy}
      lockedProvider={null}
      instanceEntries={entries}
      modelOptionsByInstance={
        new Map(
          entries.map((entry) => [
            entry.instanceId,
            getAppModelOptionsForInstance(settings, entry, legacy),
          ]),
        )
      }
      onInstanceModelChange={vi.fn()}
    />,
  );

  const trigger = screen.getByRole("button", { name: "GPT-6 Luna", exact: true });
  await expect.element(trigger).toBeVisible();
  await expect.element(screen.getByText("Unavailable")).not.toBeInTheDocument();
  await trigger.click();
  await expect.element(page.getByRole("option", { name: /GPT-6 Luna/ })).toBeVisible();
  await expect.element(page.getByRole("option", { name: /Terra/ })).not.toBeInTheDocument();
  await page.getByRole("button", { name: "Favorites", exact: true }).click();
  await expect.element(page.getByRole("option", { name: /GPT-6 Luna/ })).toBeVisible();
});
