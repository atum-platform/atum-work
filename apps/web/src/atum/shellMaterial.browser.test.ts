import { expect, it, vi } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import {
  getRenderedAppearance,
  setAppearanceMode,
  setTheme,
  subscribeRenderedAppearance,
} from "~/hooks/useTheme";
import { EMBER_THEME, installCustomTheme, removeCustomTheme } from "~/themePalette";
import appStylesheet from "~/index.css?inline";
import shellStylesheet from "./shell-kit/atum-shell.css?inline";
import shellManifest from "./shell-kit/atum-shell.json";
import { bootAtumShell } from "./shellKit";
import { applyAtumShellMaterial, hostGovernsAppearance, readAtumWorkShell } from "./shellMaterial";
import workStylesheet from "./workShell.css?inline";

// REQ-WORK-CHATS-UNIFIED-SHELL-01 S1: Work paints its list card from the Kit's shell sheet and the host's
// material, as Chats paints its roster.
const root = document.documentElement;
const ATTRIBUTE = shellManifest.material.attribute;

function hostShell(shell: unknown): Disposable {
  const previous = window.atumWork;
  Object.defineProperty(window, "atumWork", {
    configurable: true,
    value: { readModelAccess: async () => "allowed", shell },
  });
  return {
    [Symbol.dispose]: () =>
      Object.defineProperty(window, "atumWork", { configurable: true, value: previous }),
  };
}

it("marks the root with the host's material, and nothing for opaque, older or other-contract hosts", () => {
  using _cleanup = { [Symbol.dispose]: () => root.removeAttribute(ATTRIBUTE) };
  expect(ATTRIBUTE).toBe("data-atum-vibrancy");
  for (const [shell, expected] of [
    [undefined, null],
    [{ version: shellManifest.version, material: "opaque" }, null],
    [{ version: shellManifest.version, material: "sidebar" }, "sidebar"],
    [{ version: shellManifest.version + 1, material: "sidebar" }, null],
    [{ version: shellManifest.version, material: "unknown" }, null],
  ] as const) {
    root.setAttribute(ATTRIBUTE, "stale");
    using _host = hostShell(shell);
    applyAtumShellMaterial();
    expect(root.getAttribute(ATTRIBUTE)).toBe(expected);
    expect(hostGovernsAppearance()).toBe(readAtumWorkShell() !== null);
  }
});

it("boots the bridge scope as Work unless the open chat already set its mode", () => {
  using _cleanup = {
    [Symbol.dispose]: () => {
      delete root.dataset.atumMode;
      root.removeAttribute(ATTRIBUTE);
    },
  };
  using _host = hostShell({ version: shellManifest.version, material: "sidebar" });
  bootAtumShell();
  expect(root.dataset.atumMode).toBe("work");
  expect(root.getAttribute(ATTRIBUTE)).toBe("sidebar");
  root.dataset.atumMode = "code";
  bootAtumShell();
  expect(root.dataset.atumMode).toBe("code");
});

/** The panels sidebar as AppSidebarLayout draws it, with T3's own [data-app-sidebar] layer in between. */
function panelsFixture(): Disposable & { probe(name: string): string } {
  const style = document.createElement("style");
  style.textContent = `${appStylesheet}\n${shellStylesheet}\n${workStylesheet}`;
  document.head.append(style);
  const host = document.createElement("div");
  host.innerHTML = `
    <div data-slot="sidebar" data-variant="panels">
      <div data-slot="sidebar-container" data-app-sidebar="">
        <div data-slot="sidebar-inner" class="bg-sidebar" data-probe="card">
          <div class="bg-sidebar-control-surface" data-probe="search"></div>
          <div class="hover:bg-sidebar-row-hover bg-sidebar-row-selected" data-probe="selected"></div>
          <div class="bg-sidebar" data-probe="nested"></div>
          <div class="bg-sidebar shadow-lg" data-probe="dragged"></div>
          <div class="bg-sidebar/90" data-probe="drop"></div>
        </div>
      </div>
    </div>`;
  document.body.append(host);
  root.dataset.atumMode = "work";
  return {
    probe: (name) =>
      getComputedStyle(host.querySelector<HTMLElement>(`[data-probe="${name}"]`)!).backgroundColor,
    [Symbol.dispose]: () => {
      host.remove();
      style.remove();
      delete root.dataset.atumMode;
      root.removeAttribute(ATTRIBUTE);
      root.classList.remove("dark");
    },
  };
}

/** What Chromium computes for a Kit literal (it keeps alpha to 8 bits), as it does on Chats' roster. */
function computed(color: string): string {
  const element = document.createElement("div");
  element.style.backgroundColor = color;
  document.body.append(element);
  const value = getComputedStyle(element).backgroundColor;
  element.remove();
  return value;
}

const EXPECTED = {
  dark: {
    vibrancy: {
      card: "rgba(255, 255, 255, 0.045)",
      search: "rgba(255, 255, 255, 0.065)",
      selected: "rgba(255, 255, 255, 0.088)",
      nested: "rgba(0, 0, 0, 0)",
      opaque: "rgb(28, 29, 32)",
    },
    opaque: { card: "rgb(28, 29, 32)", nested: "rgb(28, 29, 32)" },
  },
  light: {
    vibrancy: {
      card: "rgba(255, 255, 255, 0.58)",
      search: "rgba(23, 25, 31, 0.055)",
      selected: "rgba(0, 0, 0, 0.047)",
      nested: "rgba(0, 0, 0, 0)",
      opaque: "rgb(247, 248, 249)",
    },
    opaque: { card: "rgb(247, 248, 249)", nested: "rgb(247, 248, 249)" },
  },
} as const;

it.each(["light", "dark"] as const)(
  "paints Chats' roster materials on the list card under the host's material (%s)",
  async (appearance) => {
    using fixture = panelsFixture();
    root.classList.toggle("dark", appearance === "dark");
    const literals = EXPECTED[appearance];
    const expected = {
      vibrancy: Object.fromEntries(
        Object.entries(literals.vibrancy).map(([key, value]) => [key, computed(value)]),
      ) as Record<keyof typeof literals.vibrancy, string>,
      opaque: literals.opaque,
    };

    // Vibrancy: the card is the Kit's tint over the window material; nested surfaces never double-tint,
    // the search field and the selected row take Chats' translucent fills, floating surfaces stay opaque.
    root.setAttribute(ATTRIBUTE, "sidebar");
    expect(fixture.probe("card")).toBe(expected.vibrancy.card);
    expect(fixture.probe("nested")).toBe(expected.vibrancy.nested);
    expect(fixture.probe("search")).toBe(expected.vibrancy.search);
    expect(fixture.probe("selected")).toBe(expected.vibrancy.selected);
    expect(fixture.probe("dragged")).toBe(expected.vibrancy.opaque);
    expect(fixture.probe("drop")).toBe(expected.vibrancy.opaque);

    // Reduce Transparency: every tint is its opaque shade again.
    const session = cdp();
    await session.send("Emulation.setEmulatedMedia", {
      features: [{ name: "prefers-reduced-transparency", value: "reduce" }],
    });
    try {
      expect(fixture.probe("card")).toBe(expected.opaque.card);
      expect(fixture.probe("nested")).toBe(expected.opaque.nested);
    } finally {
      await session.send("Emulation.setEmulatedMedia", { features: [] });
    }

    // An opaque window: the roster's opaque shade, the same fills on it.
    root.removeAttribute(ATTRIBUTE);
    expect(fixture.probe("card")).toBe(expected.opaque.card);
    expect(fixture.probe("nested")).toBe(expected.opaque.nested);
    expect(fixture.probe("search")).toBe(expected.vibrancy.search);
    expect(fixture.probe("selected")).toBe(expected.vibrancy.selected);
  },
);

it("follows the host's appearance over a conflicting saved Work mode, live", async () => {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
  const session = cdp();
  // Listening is what installs the color-scheme watcher, as a mounted app does.
  const unsubscribe = subscribeRenderedAppearance(() => {});
  await using _cleanup = {
    [Symbol.asyncDispose]: async () => {
      unsubscribe();
      await session.send("Emulation.setEmulatedMedia", { features: [] });
      vi.unstubAllEnvs();
      setAppearanceMode("system");
    },
  };
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });

  // An older host without the shell contract keeps Work's own choice.
  {
    using _host = hostShell(undefined);
    setAppearanceMode("dark");
    expect(root.classList.contains("dark")).toBe(true);
  }

  using _host = hostShell({ version: shellManifest.version, material: "sidebar" });
  setAppearanceMode("dark");
  expect(root.classList.contains("dark")).toBe(false);
  // The host switches to dark: Work follows without a reload, though it saved light.
  setAppearanceMode("light");
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await expect.poll(() => root.classList.contains("dark")).toBe(true);
});

it("keeps host appearance and falls back to the matching palette when a saved custom theme is single-mode", async () => {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
  const session = cdp();
  const unsubscribe = subscribeRenderedAppearance(() => {});
  const darkOnlyCustom = installCustomTheme({
    id: "custom-dark-only-s1",
    label: "Dark Only Test",
    appearance: "dark",
    colors: EMBER_THEME.colors,
  });
  await using _cleanup = {
    [Symbol.asyncDispose]: async () => {
      unsubscribe();
      await session.send("Emulation.setEmulatedMedia", { features: [] });
      setTheme("system");
      setAppearanceMode("system");
      removeCustomTheme(darkOnlyCustom.id);
      vi.unstubAllEnvs();
    },
  };

  using _host = hostShell({ version: shellManifest.version, material: "sidebar" });
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  setTheme(darkOnlyCustom.id);
  expect(root.classList.contains("dark")).toBe(true);
  expect(getRenderedAppearance()).toBe("dark");
  expect(root.dataset.themeId).toBe(darkOnlyCustom.id);

  // Host switches to light: Work must follow light and fall back away from the dark-only custom palette.
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "light" }],
  });
  await expect.poll(() => root.classList.contains("dark")).toBe(false);
  expect(getRenderedAppearance()).toBe("light");
  expect(root.dataset.themeId).not.toBe(darkOnlyCustom.id);

  // Switching back to dark restores the user's saved dark-only custom palette.
  await session.send("Emulation.setEmulatedMedia", {
    features: [{ name: "prefers-color-scheme", value: "dark" }],
  });
  await expect.poll(() => root.classList.contains("dark")).toBe(true);
  expect(getRenderedAppearance()).toBe("dark");
  expect(root.dataset.themeId).toBe(darkOnlyCustom.id);
});
