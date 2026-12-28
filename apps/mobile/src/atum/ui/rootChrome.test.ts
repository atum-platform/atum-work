import { describe, expect, it, vi } from "vite-plus/test";

import {
  initialWorkspaceTabsState,
  type WorkspaceSearchTab,
  type WorkspaceTabsAction,
  workspaceTabsReducer,
} from "../../features/layout/workspace/workspace-tabs-state";
import type { AtumHostSearch } from "../chrome";
import { applyAtumHostSearch, runAtumChromeAction } from "./rootChrome.logic";

/** T3's real reducer behind the same surface `WorkspaceTabsContext` offers. */
function workspace(offset = 0) {
  let state = initialWorkspaceTabsState();
  const actions: WorkspaceTabsAction["type"][] = [];
  const dispatch = (action: WorkspaceTabsAction) => {
    actions.push(action.type);
    state = workspaceTabsReducer(state, action);
  };
  const apply = (query: string, active: boolean, tab: WorkspaceSearchTab = "threads") => {
    const search: AtumHostSearch = { query, active };
    applyAtumHostSearch(search, {
      tab,
      state: state.tabs[tab],
      dispatch,
      getScrollOffset: () => offset,
      cancelSearch: (cancelled) => dispatch({ type: "cancel", tab: cancelled }),
    });
    return state.tabs[tab];
  };
  return { apply, actions, tab: (tab: WorkspaceSearchTab) => state.tabs[tab] };
}

describe("host search", () => {
  it("filters as the host types, and Cancel restores the resting list where it was", () => {
    const { apply } = workspace(240);
    expect(apply("", true)).toMatchObject({ searchMode: "active", query: "" });
    expect(apply("f", true)).toMatchObject({ searchMode: "active", query: "f" });
    expect(apply("fix", true)).toMatchObject({ query: "fix", searchEntryOffset: 240 });
    expect(apply("", false)).toEqual({
      query: "",
      searchMode: "resting",
      scrollOffset: 240,
      searchEntryOffset: 240,
    });
  });

  it("keeps the filter when the keyboard closes, and edits it again", () => {
    const { apply } = workspace();
    apply("fix", true);
    expect(apply("fix", false)).toMatchObject({ searchMode: "expanded", query: "fix" });
    expect(apply("fix", true)).toMatchObject({ searchMode: "active", query: "fix" });
  });

  it("applies a search that was already submitted when the workspace mounted", () => {
    const { apply } = workspace();
    expect(apply("fix", false)).toMatchObject({ searchMode: "expanded", query: "fix" });
  });

  it("does nothing when the list already matches", () => {
    const { apply, actions } = workspace();
    apply("", false);
    expect(actions).toEqual([]);
    apply("fix", true);
    const count = actions.length;
    apply("fix", true);
    apply("fix", false);
    apply("fix", false);
    expect(actions.slice(count)).toEqual(["expand"]);
  });

  it("searches only the tab it is given", () => {
    const { apply, tab } = workspace();
    apply("fix", true, "pullRequests");
    expect(tab("pullRequests").query).toBe("fix");
    expect(tab("threads")).toMatchObject({ query: "", searchMode: "resting" });
  });
});

describe("host actions", () => {
  it("runs exactly the matching T3 action", () => {
    const targets = {
      startNewTask: vi.fn(),
      openAddProject: vi.fn(),
      openMacs: vi.fn(),
      openSettings: vi.fn(),
    };
    const calls = () => Object.values(targets).map((target) => target.mock.calls.length);
    runAtumChromeAction("newTask", targets);
    expect(calls()).toEqual([1, 0, 0, 0]);
    runAtumChromeAction("newProject", targets);
    expect(calls()).toEqual([1, 1, 0, 0]);
    runAtumChromeAction("openEnvironments", targets);
    expect(calls()).toEqual([1, 1, 1, 0]);
    runAtumChromeAction("openSettings", targets);
    expect(calls()).toEqual([1, 1, 1, 1]);
  });
});
