import { createRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { SidebarProvider } from "../ui/sidebar";
import { SidebarThreadHeader, type SidebarThreadHeaderProps } from "./SidebarThreadHeader";

// The Atum build in Work mode: the mode every Atum Work view opens in.
vi.mock("~/atum/surfaceMode", async (importOriginal) => ({
  ...(await importOriginal<typeof import("~/atum/surfaceMode")>()),
  isAtumWorkBuild: true,
  useActiveAtumSurfaceMode: () => "work",
}));

function props(overrides: Partial<SidebarThreadHeaderProps> = {}): SidebarThreadHeaderProps {
  return {
    hasProjects: true,
    projectScope: <button type="button">Projects</button>,
    onNewThread: () => {},
    newThreadDisabled: false,
    newThreadShortcutLabel: null,
    newThreadInProjectShortcutLabel: null,
    showNewThreadInProjectHint: false,
    searchInputRef: createRef<HTMLInputElement>(),
    searchQuery: "",
    onSearchQueryChange: () => {},
    onSearchKeyDown: () => {},
    onSearchFocus: () => {},
    isSearching: false,
    searchResultCount: 0,
    activeSearchResultIndex: 0,
    onClearSearch: () => {},
    ...overrides,
  };
}

describe("SidebarThreadHeader in Work mode", () => {
  // REQ-DESKTOP-SIDEBAR-CHROME-LAYOUT-01: Zone D's row is the search (its filter inside) and the plus,
  // nothing else, as the desktop's MatrixPanelSearchRow; Work's preferences sit in the panel foot.
  it("keeps project scope in Search and leaves only New beside it", async () => {
    await using screen = await render(
      <SidebarProvider>
        <SidebarThreadHeader {...props()} />
      </SidebarProvider>,
      { router: "/environment-one/thread-one" },
    );

    const search = screen.getByRole("combobox", { name: "Search threads" }).element();
    const filter = screen.getByRole("button", { name: "Projects" }).element();
    const plus = screen.getByRole("button", { name: "New" }).element();
    const field = search.closest("[data-atum-panel-search]");

    expect(search.compareDocumentPosition(filter) & Node.DOCUMENT_POSITION_FOLLOWING).toBeTruthy();
    expect(filter.closest("[data-atum-panel-search]")).toBe(field);
    expect(screen.getByRole("button", { name: "Settings" }).query()).toBeNull();
    expect(document.querySelector("[data-atum-screen-preferences]")).toBeNull();
    // The row holds exactly the field and the plus's group, and the plus is that group's only child.
    const row = field!.parentElement!;
    expect(row.children).toHaveLength(2);
    expect(row.children[1]!.children).toHaveLength(1);
    expect(plus.previousElementSibling).toBeNull();
    expect(plus.nextElementSibling).toBeNull();
    expect(field!.getBoundingClientRect().right).toBeLessThanOrEqual(
      plus.getBoundingClientRect().left,
    );
  });

  it("leaves the filter out while there is no project to filter by", async () => {
    await using screen = await render(
      <SidebarProvider>
        <SidebarThreadHeader {...props({ hasProjects: false })} />
      </SidebarProvider>,
      { router: "/environment-one/thread-one" },
    );

    expect(screen.getByRole("button", { name: "New" }).element()).toBeTruthy();
    expect(screen.getByRole("button", { name: "Projects" }).query()).toBeNull();
  });
});
