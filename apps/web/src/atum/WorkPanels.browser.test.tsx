// oxlint-disable t3code/no-mock-soup-in-tests -- Existing browser test stubs panel stores to verify Work card layout.
import { createMemoryHistory } from "@tanstack/react-router";
import { DEFAULT_CLIENT_SETTINGS } from "@t3tools/contracts/settings";
import type * as Context from "effect/Context";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";

import { AppRoot } from "~/AppRoot";
import "~/components/ChatView";
import { __setClientSettingsForTests } from "~/hooks/useSettings";
import { setAppearanceMode } from "~/hooks/useTheme";
import stylesheet from "~/index.css?inline";
import shellStylesheet from "./shell-kit/atum-shell.css?inline";
import workStylesheet from "./workShell.css?inline";
import { readPetWindowWorld } from "#atum-pet-kit";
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

const surface = vi.hoisted(() => ({ mode: "work" as "work" | "code" }));
vi.mock(import("~/atum/surfaceMode"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    isAtumWorkBuild: true,
    useActiveAtumSurfaceMode: () => surface.mode,
    useAtumSurfaceModeController: (...args) => ({
      ...actual.useAtumSurfaceModeController(...args),
      mode: surface.mode,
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
const PANEL_CARD = `${PANEL} > div > div`;

it("keeps the pet chunk and host reads out of Code mode in the Work build", async () => {
  await commands.blockExternalNetwork();
  surface.mode = "code";
  const getPet = vi.fn(async () => null);
  vi.stubGlobal("atumWork", { getPet });
  await using _cleanup = {
    [Symbol.asyncDispose]: async () => {
      surface.mode = "work";
      vi.unstubAllGlobals();
    },
  };
  using _environment = installFakeEnvironment([threadWithHistory("panels-code", 2)]);
  __setClientSettingsForTests({
    ...DEFAULT_CLIENT_SETTINGS,
    onboardingCompletedAt: "2026-01-01T00:00:00.000Z",
  });
  const router = getRouter(
    createMemoryHistory({ initialEntries: [`/${ENVIRONMENT_ID}/panels-code`] }),
  );
  await router.load();
  await using _app = await render(<AppRoot router={router} />, { router: false });
  await expect
    .poll(() => document.querySelector("[data-chat-composer-form]"), { timeout: 15_000 })
    .not.toBeNull();
  expect(document.querySelector("[data-pet-stage-root], [data-pet-perch]")).toBeNull();
  expect(
    (await commands.localNetworkRequests()).filter((url) => url.includes("/atum/WorkPet.tsx")),
  ).toEqual([]);
  expect(getPet).not.toHaveBeenCalled();
});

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
    const getPet = vi.fn(async () => null);
    vi.stubGlobal("atumWork", { getPet });
    await using _bridge = { [Symbol.asyncDispose]: async () => void vi.unstubAllGlobals() };
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    await using _env = { [Symbol.asyncDispose]: async () => void vi.unstubAllEnvs() };
    const style = document.createElement("style");
    // As the Atum build loads them: the app, the Kit's shell sheet, Work's Atum-only rules.
    style.textContent = `${stylesheet}\n${shellStylesheet}\n${workStylesheet}`;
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
        document.documentElement.removeAttribute("data-atum-vibrancy");
        style.remove();
        setAppearanceMode("system");
      },
    };

    await expect.poll(() => document.querySelector(MAIN) !== null, { timeout: 15_000 }).toBe(true);
    // REQ-WORK-PET-NATIVE-STAGE-01: as in Chats (shell-frame's main split), the pet's stage is the
    // whole thread + right-panel split, never the list, and the composer card is her perch.
    await expect.poll(() => getPet.mock.calls.length, { timeout: 15_000 }).toBeGreaterThan(0);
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
    // REQ-WORK-PET-COMPOSER-FLOOR-01: as in Chats, no composer control is a no-stand zone, so her
    // floor runs unbroken in front of the composer card (Scroll to end is Chats' one avoid marker).
    expect(
      document.querySelector('[data-chat-composer-footer="true"]')?.closest("[data-pet-avoid]"),
    ).toBeNull();
    expect(
      [...petStage!.querySelectorAll("[data-pet-avoid]")].every((marked) =>
        marked.matches('[data-scroll-to-end="true"]'),
      ),
    ).toBe(true);
    const petBody = { width: 64, height: 96 };
    const world = readPetWindowWorld(petStage!, document.createElement("div"), petBody);
    const stageLeft = petStage!.getBoundingClientRect().left;
    const perchBox = perch!.getBoundingClientRect();
    expect(
      world.free.some(
        (span) =>
          span.left <= perchBox.left - stageLeft &&
          span.right >= perchBox.right - stageLeft - petBody.width,
      ),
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
    // REQ-WORK-CHATS-UNIFIED-SHELL-01 S1: the Kit's shell sheet paints the list as Chats' roster. An opaque
    // window shows the roster's opaque shade; under vibrancy it is the Kit's tint over the window material.
    expect(list.style.backgroundColor).toBe(
      theme === "dark" ? "rgb(28, 29, 32)" : "rgb(247, 248, 249)",
    );
    document.documentElement.setAttribute("data-atum-vibrancy", "sidebar");
    expect(box(LIST).style.backgroundColor).toBe(
      theme === "dark" ? "rgba(255, 255, 255, 0.043)" : "rgba(255, 255, 255, 0.58)",
    );
    // Zone D as Chats draws it: the search 10px down, 8px in, 32px tall with the shell's quiet fill;
    // 32px Kit icon buttons 6px apart, the last 8px from the card's edge.
    const search = box(`${LIST} [data-atum-panel-search]`);
    expect(search.rect.top - list.rect.top).toBe(10);
    expect(search.rect.left - list.rect.left).toBe(8);
    expect(search.rect.height).toBe(32);
    expect(search.style.backgroundColor).toBe(
      theme === "dark" ? "rgba(255, 255, 255, 0.067)" : "rgba(23, 25, 31, 0.055)",
    );
    const plus = box(`${LIST} [data-atum-new-menu]`);
    expect(plus.rect.width).toBe(32);
    expect(plus.rect.height).toBe(32);
    expect(plus.style.borderRadius).toBe("8px");
    expect(list.rect.right - plus.rect.right).toBe(8);
    expect(plus.rect.left - search.rect.right).toBeGreaterThanOrEqual(6);
    // REQ-DESKTOP-SIDEBAR-CHROME-LAYOUT-01: the search row is the search and the plus alone; Work's
    // preferences are the desktop's sliders, bottom-right in the Kit's `.atum-panel-foot`: a 26px shell
    // icon button 8px in from the corner.
    expect(
      document.querySelector(`${LIST} [data-atum-panel-search] ~ * button[aria-label="Settings"]`),
    ).toBeNull();
    expect(document.querySelectorAll(`${LIST} [data-atum-screen-preferences]`)).toHaveLength(1);
    const gear = box(
      `${LIST} [data-atum-panel-foot] button[data-atum-screen-preferences][aria-label="Settings"]`,
    );
    expect(gear.rect.width).toBe(26);
    expect(list.rect.right - gear.rect.right).toBe(8);
    expect(list.rect.bottom - gear.rect.bottom).toBe(8);
    expect(gear.style.backgroundColor).toBe("rgba(0, 0, 0, 0)");
    document.documentElement.removeAttribute("data-atum-vibrancy");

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
