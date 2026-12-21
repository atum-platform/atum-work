import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import "~/atum/shell-kit/atum-shell.css";
import { render, stubGlobal } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarChromeFooter } from "./SidebarChrome";
import { SidebarThreadHeader } from "./SidebarThreadHeader";

vi.mock(import("~/atum/surfaceMode"), async (importOriginal) => ({
  ...(await importOriginal()),
  isAtumWorkBuild: true,
  useActiveAtumSurfaceMode: () => "work",
}));
vi.mock(import("../../state/environments"), async (importOriginal) => ({
  ...(await importOriginal()),
  usePullRequestsSupported: () => false,
  useIssuesSupported: () => false,
}));
vi.mock("./SidebarProviderUpdatePill", () => ({ SidebarProviderUpdatePill: () => null }));
vi.mock("./SidebarUpdatePill", () => ({
  SidebarUpdatePill: () => null,
  SidebarUpdateArchitectureWarning: () => null,
}));
vi.mock("./SidebarThreadUndoNotice", () => ({ SidebarThreadUndoNotice: () => null }));

/** The Atum build flag and host bridge for one test, undone when it ends. */
function atumHost(build: "0" | "1", bridge?: unknown): Disposable {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", build);
  const stubbed = bridge === undefined ? null : stubGlobal("atumWork", bridge);
  return {
    [Symbol.dispose]() {
      stubbed?.[Symbol.dispose]();
      vi.unstubAllEnvs();
    },
  };
}

function renderSidebar(path = "/environment-one/thread-one") {
  return render(
    <SidebarProvider defaultOpen>
      <SidebarThreadHeader
        hasProjects={false}
        projectScope={null}
        onNewThread={() => {}}
        newThreadDisabled={false}
        newThreadShortcutLabel={null}
        newThreadInProjectShortcutLabel={null}
        showNewThreadInProjectHint={false}
        searchInputRef={{ current: null }}
        searchQuery=""
        onSearchQueryChange={() => {}}
        onSearchKeyDown={() => {}}
        onSearchFocus={() => {}}
        isSearching={false}
        searchResultCount={0}
        activeSearchResultIndex={0}
        onClearSearch={() => {}}
      />
      <SidebarChromeFooter isElectron={false} />
    </SidebarProvider>,
    { router: path },
  );
}

async function pressPreferences() {
  const screen = await renderSidebar();
  await userEvent.click(page.getByRole("button", { name: "Settings" }));
  return screen;
}

describe("Work preferences in Atum", () => {
  // REQ-DESKTOP-SIDEBAR-CHROME-LAYOUT-01: as the desktop's MatrixScreenPreferencesButton, the sliders
  // sit bottom-right in the panel foot, never on the search row.
  it("anchors the sliders bottom-right in the panel foot, off the search row", async () => {
    using _host = atumHost("1");
    await using _screen = await renderSidebar();
    const settings = page.getByRole("button", { name: "Settings" }).element() as HTMLElement;
    const foot = document.querySelector<HTMLElement>("[data-atum-panel-foot]");
    expect(foot).not.toBeNull();
    expect(foot!.contains(settings)).toBe(true);
    expect(settings.closest("[data-atum-panel-search]")).toBeNull();
    expect(document.querySelectorAll("[data-atum-screen-preferences]")).toHaveLength(1);
    expect(settings.hasAttribute("data-atum-screen-preferences")).toBe(true);
    expect(settings.querySelector("svg[aria-hidden]")).not.toBeNull();
    // Last in the foot, pushed to its end: flush with the foot's right padding.
    const item = settings.closest("li")!;
    expect(item.parentElement).toBe(foot);
    expect(item.nextElementSibling).toBeNull();
    expect(item.classList.contains("ms-auto")).toBe(true);
    const footBox = foot!.getBoundingClientRect();
    const paddingRight = Number.parseFloat(getComputedStyle(foot!).paddingRight) || 0;
    const gap = footBox.right - paddingRight - settings.getBoundingClientRect().right;
    expect(Math.round(gap)).toBe(0);
  });

  it("hides the sliders on a utility page, where the foot leads Back", async () => {
    using _host = atumHost("1");
    await using _screen = await renderSidebar("/pull-requests");
    await expect.element(page.getByRole("button", { name: "Back" })).toBeInTheDocument();
    expect(page.getByRole("button", { name: "Settings" }).query()).toBeNull();
    expect(document.querySelector("[data-atum-screen-preferences]")).toBeNull();
  });

  it("opens Atum's Settings › Work and leaves Work where it was", async () => {
    const openSettings = vi.fn(async () => true);
    using _host = atumHost("1", { openSettings });
    await using screen = await pressPreferences();
    await vi.waitFor(() => expect(openSettings).toHaveBeenCalledWith("work"));
    expect(screen.router!.state.location.pathname).toBe("/environment-one/thread-one");
  });

  it.each([
    ["a host without the bridge", {}],
    ["a host that refuses", { openSettings: async () => false }],
  ])("falls back to Work's own Settings with %s", async (_name, bridge) => {
    using _host = atumHost("1", bridge);
    await using screen = await pressPreferences();
    await vi.waitFor(() => expect(screen.router!.state.location.pathname).toBe("/settings"));
  });
});
