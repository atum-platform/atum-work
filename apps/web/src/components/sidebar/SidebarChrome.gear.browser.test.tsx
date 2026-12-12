import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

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

async function pressPreferences() {
  const screen = await render(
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
        isSearching={false}
        searchResultCount={0}
        activeSearchResultIndex={0}
        onClearSearch={() => {}}
      />
      <SidebarChromeFooter />
    </SidebarProvider>,
    { router: "/environment-one/thread-one" },
  );
  await userEvent.click(page.getByRole("button", { name: "Settings" }));
  return screen;
}

describe("Work preferences in Atum", () => {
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
