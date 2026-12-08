import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import stylesheet from "~/index.css?inline";
import { getRouter } from "~/router";
import { toggleAtumRightPanel, useAtumRightPanelState } from "./rightPanel";
import {
  ENVIRONMENT_ID,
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

// The Atum Work build: the `panels` sidebar (stubbed per test below) and the open chat in Work mode.
vi.mock(import("~/atum/surfaceMode"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isAtumWorkBuild: true,
    useActiveAtumSurfaceMode: () => "work" as const,
    useAtumSurfaceModeController: (...args) => ({
      ...actual.useAtumSurfaceModeController(...args),
      mode: "work" as const,
    }),
  };
});
void useAtumRightPanelState;

const box = (selector: string) => {
  const element = document.querySelector<HTMLElement>(selector);
  if (!element) throw new Error(`missing ${selector}`);
  return { rect: element.getBoundingClientRect(), style: getComputedStyle(element) };
};
const LIST = '[data-app-sidebar] [data-slot="sidebar-inner"]';
const MAIN = "[data-atum-panel-split] > [data-chat-column]";
const PANEL = '[data-atum-panel-split] > [data-preview-panel-mode="inline"]';
const PANEL_CARD = `${PANEL} [data-preview-panel-card]`;

// REQ-UNIFIED-PANEL-LAYOUT-01: Work follows Chats' standard panels. Every card is rounded 14px on all
// four corners, and the frame shows through an 8px gutter between the list, the thread and the right panel.
it.each(["light", "dark"] as const)(
  "Work's list, thread and right panel are separate cards on the frame (%s)",
  async (theme) => {
    const viewport = { width: window.innerWidth, height: window.innerHeight };
    await page.viewport(1440, 900);
    await using _viewport = {
      [Symbol.asyncDispose]: () => page.viewport(viewport.width, viewport.height),
    };
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    await using _env = { [Symbol.asyncDispose]: async () => void vi.unstubAllEnvs() };
    const style = document.createElement("style");
    style.textContent = stylesheet;
    document.head.append(style);
    document.documentElement.dataset.atumMode = "work";
    // Nothing dragged: the list opens at the Atum default.
    localStorage.removeItem("chat_thread_sidebar_width");
    setAppearanceMode(theme);
    const environment = installFakeEnvironment([threadWithHistory(`panels-${theme}`, 2)]);
    __setClientSettingsForTests({
      ...DEFAULT_CLIENT_SETTINGS,
      onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
    });
    const router = getRouter(
      createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/panels-${theme}`] }),
    );
    await router.load();
    await using _app = await render(<AppRoot router={router} />, { router: false });
    await using _cleanup = {
      [Symbol.asyncDispose]: async () => {
        environment[Symbol.dispose]();
        delete document.documentElement.dataset.atumMode;
        style.remove();
        setAppearanceMode("system");
      },
    };

    await expect.poll(() => document.querySelector(MAIN) !== null, { timeout: 15_000 }).toBe(true);
    // REQ-WORK-PET-NATIVE-STAGE-01: as in Chats (shell-frame's main split), the pet's stage is the
    // whole thread + right-panel split, never the list, and the composer card is her perch.
    const petStage = document.querySelector<HTMLElement>('[data-pet-stage-root="work"]');
    expect(petStage?.hasAttribute("data-atum-panel-split")).toBe(true);
    expect(petStage?.closest("[data-app-sidebar]")).toBeNull();
    const perch = document.querySelector<HTMLElement>('[data-pet-perch="composer"]');
    expect(perch?.dataset.slot).toBe("composer-host");
    expect(petStage?.contains(perch ?? null)).toBe(true);
    // Her floor (the stage's bottom edge) lies below the composer card.
    expect(petStage!.getBoundingClientRect().bottom).toBeGreaterThan(
      perch!.getBoundingClientRect().bottom,
    );
    expect(
      document.querySelector('[data-chat-composer-footer="true"]')?.hasAttribute("data-pet-avoid"),
    ).toBe(true);
    const list = box(LIST);
    expect(list.style.borderRadius).toBe("14px");
    expect(list.style.boxShadow).toContain("inset");
    // Chats' geometry: a 268px container holds the 260px list card and the 8px gutter.
    expect(list.rect.width).toBe(260);
    expect(box(MAIN).rect.left - list.rect.right).toBe(8);
    // Flat like Chats: no grain on the list card, the thread card or the body.
    expect(list.style.backgroundImage).toBe("none");
    expect(box(MAIN).style.backgroundImage).toBe("none");
    expect(getComputedStyle(document.body).backgroundImage).toBe("none");
    // Work mode's comfortable column is Chats' 38.75rem (620px).
    await expect
      .poll(
        () => document.querySelector("[data-chat-composer-form]")?.getBoundingClientRect().width,
      )
      .toBe(620);
    // The main area paints nothing of its own: the gutter beside the list is the host's frame.
    expect(box('[data-slot="sidebar-inset"]').style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    expect(box("[data-atum-panel-split]").style.backgroundColor).toBe("rgba(0, 0, 0, 0)");

    // The right panel opens as its own card, 8px from the thread's, the resize handle in the gutter.
    if (!document.querySelector(PANEL) || box(PANEL).rect.width === 0) toggleAtumRightPanel();
    await expect
      .poll(() => document.querySelector(PANEL_CARD)?.getBoundingClientRect().width ?? 0)
      .toBeGreaterThan(300);
    await expect.poll(() => box(PANEL_CARD).rect.right).toBe(1440);
    // The open right panel is inside her stage too: she can be dropped beside or under it.
    expect(petStage?.contains(document.querySelector(PANEL_CARD))).toBe(true);
    const main = box(MAIN);
    const card = box(PANEL_CARD);
    const handle = box(`${PANEL} > [role="separator"]`);
    expect(main.rect.left - list.rect.right).toBe(8);
    expect(card.rect.left - main.rect.right).toBe(8);
    expect([handle.rect.left, handle.rect.right]).toEqual([main.rect.right, card.rect.left]);
    for (const surface of [main, card]) {
      expect(surface.style.borderRadius).toBe("14px");
      expect(surface.style.backgroundImage).toBe("none");
      expect(surface.style.boxShadow).toContain("0px 0px 0px 0.5px inset");
    }
    expect(box(PANEL).style.borderLeftWidth).toBe("0px");
    expect(box(PANEL).style.backgroundColor).toBe("rgba(0, 0, 0, 0)");

    // Closed, the thread's card reaches the right edge again.
    toggleAtumRightPanel();
    await expect.poll(() => box(MAIN).rect.right).toBe(1440);
  },
);
