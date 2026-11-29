// Renders every export of the built kit (dist/) in a bare React root, the way another host would:
// no T3 app, router, settings or providers, only the kit's stylesheet under the host's own reset.
import { act, useState } from "react";
import { createRoot } from "react-dom/client";
import { afterEach, expect, it } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "./host.css";

import {
  Combobox,
  ComboboxEmpty,
  ComboboxList,
  ComboboxSearchInput,
  ComposerEffortColumnView,
  EffortLevelRows,
  ModelListRow,
  ModelPickerSidebar,
  modelPickerModelKey,
  NoEffortRow,
  parseModelPickerModelKey,
  PickerKitI18nProvider,
  pickerKitWords,
  resolvePickerKitLocale,
  pickerProviderEntries,
  ProviderInstanceIcon,
  showInstanceBadge,
  type EffortLevel,
  type PickerKitProvider,
} from "@t3tools/picker-kit";

const providers: ReadonlyArray<PickerKitProvider> = [
  { instanceId: "atum", driver: "acpRegistry", displayName: "Atum", status: "ready", models: [] },
  {
    instanceId: "codex",
    driver: "codex",
    displayName: "Codex",
    status: "ready",
    models: [
      { slug: "gpt-6.2-sol", name: "GPT-6.2 Sol" },
      { slug: "gpt-6.2-astra", name: "GPT-6.2 Astra" },
    ],
  },
  {
    instanceId: "claudeAgent",
    driver: "claudeAgent",
    displayName: "Claude",
    status: "ready",
    models: [{ slug: "claude-opus-5-5", name: "Claude Opus 5.5" }],
  },
  {
    instanceId: "opencode",
    driver: "opencode",
    displayName: "OpenCode",
    status: "ready",
    models: [{ slug: "oc", name: "OC model" }],
  },
  {
    instanceId: "openrouter-free",
    driver: "opencode",
    displayName: "OpenRouter Free",
    status: "ready",
    models: [{ slug: "of", name: "OF model" }],
  },
  {
    instanceId: "kiro",
    driver: "acpRegistry",
    displayName: "Kiro",
    status: "error",
    installed: false,
    message: "Kiro is not installed.",
    models: [],
  },
];
const entries = pickerProviderEntries(providers);
const levels: ReadonlyArray<EffortLevel> = [
  { id: "low", label: "Low" },
  { id: "medium", label: "Medium", isDefault: true },
  { id: "high", label: "High" },
  { id: "xhigh", label: "Extra High" },
];

interface Picked {
  instanceId: string;
  slug: string;
}

function Picker(props: { onPick: (picked: Picked) => void; onEffort: (id: string) => void }) {
  const [rail, setRail] = useState("codex");
  const [effort, setEffort] = useState("medium");
  const [query, setQuery] = useState("");
  const provider = providers.find((candidate) => candidate.instanceId === rail)!;
  const entry = entries.find((candidate) => candidate.instanceId === rail)!;
  const models = provider.models.filter((model) =>
    model.name.toLowerCase().includes(query.toLowerCase()),
  );
  const keys = models.map((model) => modelPickerModelKey(rail, model.slug));
  return (
    <div
      data-host-card
      style={{
        display: "flex",
        height: 346,
        width: 552,
        margin: 6,
        borderRadius: 12,
        overflow: "hidden",
        background: "#fafafa",
        boxShadow: "0 8px 24px rgb(0 0 0 / 12%)",
      }}
    >
      <ModelPickerSidebar
        selectedInstanceId={rail}
        onSelectInstance={setRail}
        onFocusSearch={() => {}}
        instanceEntries={entries}
      />
      <Combobox
        inline
        open
        items={keys}
        filter={null}
        autoHighlight
        value={null}
        onValueChange={(key) => {
          const picked = key ? parseModelPickerModelKey(key) : null;
          if (picked) props.onPick(picked);
        }}
      >
        <div style={{ display: "flex", minWidth: 0, flex: 1, flexDirection: "column" }}>
          <ComboboxSearchInput
            placeholder="Search models..."
            value={query}
            onChange={(event) => setQuery(event.target.value)}
          />
          <ComboboxList>
            {models.map((model, index) => (
              <ModelListRow
                key={model.slug}
                index={index}
                slug={model.slug}
                name={model.name}
                instanceId={rail}
                driverKind={entry.driverKind}
                providerDisplayName={entry.displayName}
                isFavorite={false}
                isSelected={index === 0}
                showInstanceBadge={showInstanceBadge(entry, entries)}
                jumpLabel={`⌘${index + 1}`}
                {...(index === 1
                  ? { subtitle: "≈ 40 Protons per reply", trailing: <span data-mac>2 Macs</span> }
                  : {})}
                onToggleFavorite={() => {}}
              />
            ))}
          </ComboboxList>
          <ComboboxEmpty>No models</ComboboxEmpty>
        </div>
      </Combobox>
      <div
        data-host-effort
        style={{ display: "flex", width: 192, flexDirection: "column", minHeight: 0 }}
      >
        <ComposerEffortColumnView
          heading="Reasoning"
          modelLabel="6.2 Sol"
          levels={levels}
          selectedId={effort}
          onSelect={(id) => {
            setEffort(id);
            props.onEffort(id);
          }}
        />
      </div>
    </div>
  );
}

let unmount: (() => void) | null = null;
afterEach(() => {
  unmount?.();
  unmount = null;
});

async function mount(node: React.ReactNode, locale?: string) {
  const container = document.createElement("div");
  document.body.append(container);
  const root = createRoot(container);
  await act(async () =>
    root.render(<PickerKitI18nProvider locale={locale}>{node}</PickerKitI18nProvider>),
  );
  unmount = () => {
    root.unmount();
    container.remove();
  };
}

it("draws T3's picker from plain host data, with the host's own React", async () => {
  const picks: Picked[] = [];
  const efforts: string[] = [];
  await page.viewport(900, 560);
  await mount(
    <Picker onPick={(picked) => picks.push(picked)} onEffort={(id) => efforts.push(id)} />,
  );

  // The rail: one button per provider, the missing one dimmed and saying why.
  const rail = page.getByRole("toolbar", { name: "Providers" });
  await expect.element(rail.getByRole("button", { name: "Codex" })).toBeVisible();
  await expect.element(rail.getByRole("button", { name: "Favorites" })).toBeVisible();
  await expect
    .element(rail.getByRole("button", { name: "Kiro: Unavailable. Kiro is not installed." }))
    .toBeDisabled();
  // The Atum mark travels inside the kit; the host serves no file for it.
  expect(
    document.querySelector('[data-model-picker-provider="atum"] img')?.getAttribute("src"),
  ).toMatch(/^data:image\/svg\+xml/);
  // Two instances of one driver are told apart by initials; Codex is alone.
  const opencode = entries.find((entry) => entry.instanceId === "opencode")!;
  const codex = entries.find((entry) => entry.instanceId === "codex")!;
  expect(showInstanceBadge(opencode, entries)).toBe(true);
  expect(showInstanceBadge(codex, entries)).toBe(false);

  // T3's measures, so the host needs no Tailwind of its own for the kit's pieces.
  const box = (selector: string) => document.querySelector(selector)!.getBoundingClientRect();
  expect(box("[data-model-picker-sidebar]").width).toBe(44);
  expect(box('[data-model-picker-provider="codex"] button').width).toBe(36);
  expect(box('[data-slot="combobox-item"]').height).toBe(32);

  // Rows: the name, the subtitle and trailing slots, and a pick that names the model.
  const astra = page.getByRole("option", { name: /GPT-6.2 Astra/ });
  await expect.element(astra.getByText("≈ 40 Protons per reply")).toBeVisible();
  await expect.element(astra.getByText("2 Macs")).toBeVisible();
  await astra.click();
  expect(picks).toEqual([{ instanceId: "codex", slug: "gpt-6.2-astra" }]);

  // Search filters through the host.
  await page.getByPlaceholder("Search models...").fill("sol");
  await expect.element(page.getByRole("option", { name: /GPT-6.2 Astra/ })).not.toBeInTheDocument();

  // The effort column: a radio group with T3's default mark and keys.
  const group = page.getByRole("radiogroup", { name: "Reasoning" });
  await expect
    .element(group.getByRole("radio", { name: /Medium/ }))
    .toHaveAttribute("aria-checked", "true");
  await group.getByRole("radio", { name: "High" }).click();
  expect(efforts).toEqual(["high"]);
  await userEvent.keyboard("{ArrowDown}");
  await expect.element(group.getByRole("radio", { name: "Extra High" })).toHaveFocus();

  // Another provider from the rail, with the search cleared.
  await page.getByPlaceholder("Search models...").fill("");
  await rail.getByRole("button", { name: "Claude" }).click();
  await expect.element(page.getByRole("option", { name: /Claude Opus 5.5/ })).toBeVisible();
});

it("renders the icon, the bare level rows and the empty column on their own", async () => {
  const chosen: string[] = [];
  await mount(
    <div style={{ display: "flex", flexDirection: "column", width: 192, height: 300 }}>
      <span data-icon>
        <ProviderInstanceIcon driverKind="claudeAgent" displayName="Claude" />
      </span>
      <EffortLevelRows
        label="Speed"
        levels={[
          { id: "standard", label: "Standard" },
          { id: "fast", label: "Fast" },
        ]}
        selectedId="standard"
        onSelect={(id) => chosen.push(id)}
      />
      <NoEffortRow />
    </div>,
  );
  expect(document.querySelector("[data-icon] svg")).not.toBeNull();
  await page.getByRole("radio", { name: "Fast" }).click();
  expect(chosen).toEqual(["fast"]);
  await expect.element(page.getByText("No effort levels")).toBeVisible();
});

it("keeps all of its CSS inside its two layers", () => {
  const sheets = Array.from(document.styleSheets).filter((sheet) =>
    Array.from(sheet.cssRules).some(
      (rule) => rule instanceof CSSLayerBlockRule && rule.name.startsWith("picker-kit"),
    ),
  );
  expect(sheets.length).toBeGreaterThan(0);
  const kitBlocks = sheets.flatMap((sheet) =>
    Array.from(sheet.cssRules).filter(
      (rule): rule is CSSLayerBlockRule =>
        rule instanceof CSSLayerBlockRule && rule.name.startsWith("picker-kit"),
    ),
  );
  expect(new Set(kitBlocks.map((rule) => rule.name))).toEqual(
    new Set(["picker-kit-theme", "picker-kit"]),
  );
});

it.each([
  ["vi", "Yêu thích", "Kiro: Không khả dụng. Kiro is not installed.", "Không có mức suy luận"],
  ["zh-Hant", "收藏", "Kiro：無法使用。Kiro is not installed.", "沒有可選的推理強度"],
])("speaks %s", async (locale, favorites, kiro, noLevels) => {
  await mount(
    <>
      <Picker onPick={() => {}} onEffort={() => {}} />
      <NoEffortRow />
    </>,
    locale,
  );
  const rail = page.getByRole("toolbar");
  await expect.element(rail.getByRole("button", { name: favorites })).toBeVisible();
  await expect.element(rail.getByRole("button", { name: kiro })).toBeDisabled();
  await expect.element(page.getByText(noLevels)).toBeVisible();
});

it("resolves locales and the host's words", () => {
  expect(resolvePickerKitLocale("vi-VN")).toBe("vi");
  expect(resolvePickerKitLocale("zh-TW")).toBe("zh-Hant");
  expect(resolvePickerKitLocale("zh-hant")).toBe("zh-Hant");
  expect(resolvePickerKitLocale("de")).toBe("en");
  expect(resolvePickerKitLocale(undefined)).toBe("en");
  expect(pickerKitWords("vi").searchModels).toBe("Tìm mô hình...");
  expect(pickerKitWords("fr")).toEqual(pickerKitWords("en"));
});
