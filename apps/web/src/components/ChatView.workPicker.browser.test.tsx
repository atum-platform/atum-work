import { createMemoryHistory } from "@tanstack/react-router";
import { scopeProjectRef } from "@t3tools/client-runtime/environment";
import { ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import { createModelCapabilities } from "@t3tools/shared/model";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
// The route loads ChatView lazily; importing it here keeps its first transform out of the timeout.
import "~/components/ChatView";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import {
  ENVIRONMENT_ID,
  PROJECT_ID,
  dispatchedCommands,
  installFakeEnvironment,
  threadWithHistory,
  type FakeDriver,
} from "../../test/fakeEnvironment";
import { render } from "../../test/render";

vi.mock("../../../../packages/client-runtime/src/connection/driver.ts", async (importOriginal) => {
  const [actual, { fakeDriver }, Layer] = await Promise.all([
    importOriginal<{ readonly ConnectionDriver: Context.Key<unknown, FakeDriver> }>(),
    import("../../test/fakeEnvironment"),
    import("effect/Layer"),
  ]);
  return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
});

vi.mock(import("~/rpc/requestLatencyState"), async (original) => ({
  ...(await original()),
  trackRpcRequestSent: () => {},
}));

const effort = (id: string, levels: ReadonlyArray<string>, current: string) =>
  createModelCapabilities({
    optionDescriptors: [
      {
        id,
        label: "Reasoning",
        type: "select",
        role: "reasoning",
        currentValue: current,
        options: levels.map((level) => ({ id: level, label: level })),
      },
    ],
  });

const provider = (
  instanceId: string,
  driver: string,
  models: ReadonlyArray<Record<string, unknown>>,
  extra: Record<string, unknown> = {},
) => ({
  instanceId,
  driver,
  enabled: true,
  installed: true,
  version: "1.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-03-17T19:12:28.000Z",
  models: models.map((model) => ({ isCustom: false, capabilities: null, ...model })),
  ...extra,
});

const PROVIDERS = [
  provider("codex", "codex", [
    {
      slug: "gpt-5.4",
      name: "GPT-5.4",
      capabilities: effort("reasoningEffort", ["low", "medium", "high"], "medium"),
    },
    {
      slug: "gpt-5.5",
      name: "GPT-5.5",
      capabilities: effort("reasoningEffort", ["low", "medium", "high"], "medium"),
    },
  ]),
  provider("claudeAgent", "claudeAgent", [
    {
      slug: "claude-opus-4-6",
      name: "Claude Opus 4.6",
      capabilities: effort("effort", ["low", "high", "max"], "high"),
    },
  ]),
];

async function openWorkApp(initialEntry: string) {
  const style = document.createElement("style");
  style.textContent = stylesheet;
  document.head.append(style);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  await page.viewport(1400, 900);
  const router = getRouter(createMemoryHistory({ initialEntries: [initialEntry] }));
  await router.load();
  const app = await render(<AppRoot router={router} />, { router: false });
  return {
    router,
    async [Symbol.asyncDispose]() {
      await app[Symbol.asyncDispose]();
      style.remove();
    },
  };
}

const modelSets = () =>
  dispatchedCommands().filter((command) => command.type === "thread.model-selection.set");

const trigger = () =>
  document.querySelector<HTMLButtonElement>('button[data-chat-provider-model-picker="true"]')!;
const effortLevels = () =>
  [...document.querySelectorAll<HTMLElement>("[data-model-picker-effort] [data-effort-level]")].map(
    (level) =>
      `${level.textContent?.trim()}${level.getAttribute("aria-checked") === "true" ? "*" : ""}`,
  );
const highlighted = () =>
  document.querySelector<HTMLElement>("[data-model-picker-list] [data-highlighted]")?.textContent;

it.runIf(import.meta.env.VITE_ATUM_WORK_BUILD === "1")(
  "keeps hover and keyboard highlight local until a model is chosen, and ArrowRight chooses it",
  async () => {
    const thread = threadWithHistory("work-picker", 1, {
      instanceId: ProviderInstanceId.make("codex"),
      model: "gpt-5.4",
      options: [{ id: "reasoningEffort", value: "high" }],
    });
    using _environment = installFakeEnvironment([thread], {
      acceptCommands: true,
      providers: PROVIDERS,
    });
    await using app = await openWorkApp(`/${ENVIRONMENT_ID}/${thread.id}`);
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    await vi.waitFor(() => expect(trigger()).toBeTruthy());
    const route = app.router.state.location.href;
    expect(trigger().textContent).toContain("GPT-5.4");

    await userEvent.click(trigger());
    const search = page.getByPlaceholder("Search models...");
    await expect.element(search).toHaveFocus();
    await expect.poll(effortLevels).toContain("high*");

    // Hovering and arrowing over another model only highlights it.
    await userEvent.hover(page.getByRole("option", { name: /GPT-5\.5/ }));
    await expect.poll(highlighted).toMatch(/GPT-5\.5/);
    await userEvent.keyboard("{ArrowUp}");
    await expect.poll(highlighted).toMatch(/GPT-5\.4/);
    await userEvent.keyboard("{ArrowDown}");
    await expect.poll(highlighted).toMatch(/GPT-5\.5/);
    expect(modelSets()).toEqual([]);
    expect(app.router.state.location.href).toBe(route);
    expect(trigger().textContent).toContain("GPT-5.4");
    expect(effortLevels()).toContain("high*");

    // ArrowRight chooses the highlighted model, then hands focus to its levels. Exactly one save
    // proves the hover and arrow keys above saved nothing.
    await userEvent.keyboard("{ArrowRight}");
    await vi.waitFor(() =>
      expect(modelSets()).toEqual([
        expect.objectContaining({
          threadId: thread.id,
          modelSelection: expect.objectContaining({ instanceId: "codex", model: "gpt-5.5" }),
        }),
      ]),
    );
    await vi.waitFor(() =>
      expect(document.activeElement?.hasAttribute("data-effort-level")).toBe(true),
    );
    expect(app.router.state.location.href).toBe(route);
    expect(trigger().textContent).toContain("GPT-5.5");
  },
);

it.runIf(import.meta.env.VITE_ATUM_WORK_BUILD === "1")(
  "shows another provider's effort as soon as its model is chosen in a new thread",
  async () => {
    using _environment = installFakeEnvironment([], { acceptCommands: true, providers: PROVIDERS });
    const draftId = DraftId.make("draft-work-picker");
    useComposerDraftStore
      .getState()
      .setProjectDraftThreadId(scopeProjectRef(ENVIRONMENT_ID, PROJECT_ID), draftId, {
        threadId: ThreadId.make("thread-work-picker"),
      });
    await using _app = await openWorkApp(`/draft/${draftId}`);
    await expect.element(page.getByTestId("composer-editor")).toBeVisible();
    await vi.waitFor(() => expect(trigger()?.textContent).toMatch(/GPT/));
    await userEvent.click(trigger());
    await expect.poll(effortLevels).not.toEqual([]);
    const codexLevels = effortLevels();

    await userEvent.click(page.getByRole("button", { name: "Claude", exact: true }));
    const opus = page.getByRole("option", { name: /Opus 4\.6/ });
    await expect.element(opus).toBeVisible();
    expect(opus.element().textContent).not.toContain("Claude Opus");
    await userEvent.click(opus);
    // The chip shows the short name beside the provider's icon.
    await expect.poll(() => trigger().textContent).toMatch(/Opus 4\.6/);
    expect(trigger().textContent).not.toMatch(/Claude Opus/);
    await expect.poll(effortLevels).not.toEqual(codexLevels);
    expect(effortLevels()).toHaveLength(3);
  },
);
