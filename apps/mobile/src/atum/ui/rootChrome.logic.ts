/** Pure half of `RootChromeBinding.tsx`: the host's search and actions, in T3's own terms. */
import type { AtumChromeAction, AtumHostSearch } from "../chrome";
import type {
  WorkspaceSearchTab,
  WorkspaceTabState,
  WorkspaceTabsAction,
} from "../../features/layout/workspace/workspace-tabs-state";

export interface AtumSearchTarget {
  readonly tab: WorkspaceSearchTab;
  readonly state: WorkspaceTabState;
  readonly dispatch: (action: WorkspaceTabsAction) => void;
  readonly getScrollOffset: (tab: WorkspaceSearchTab) => number;
  readonly cancelSearch: (tab: WorkspaceSearchTab) => void;
}

/**
 * Makes one tab's search match the host's field, with the same steps T3's own search field takes:
 * entering records the scroll position, typing filters, leaving the field keeps a non-empty query,
 * and Cancel restores the resting list. A tab that already matches is left alone.
 */
export function applyAtumHostSearch(search: AtumHostSearch, target: AtumSearchTarget): void {
  const { tab, state, dispatch } = target;
  if (!search.active && search.query === "") {
    if (state.searchMode !== "resting" || state.query !== "") target.cancelSearch(tab);
    return;
  }
  if (state.searchMode === "resting") {
    dispatch({ type: "scroll", tab, offset: target.getScrollOffset(tab) });
    dispatch({ type: "search", tab });
  } else if (search.active && state.searchMode === "expanded") {
    dispatch({ type: "search", tab });
  }
  if (state.query !== search.query) dispatch({ type: "query", query: search.query, tab });
  if (!search.active && state.searchMode !== "expanded") dispatch({ type: "expand", tab });
}

export interface AtumActionTargets {
  readonly startNewTask: () => void;
  readonly openAddProject: () => void;
  readonly openMacs: () => void;
  readonly openSettings: () => void;
}

export function runAtumChromeAction(action: AtumChromeAction, targets: AtumActionTargets): void {
  switch (action) {
    case "newTask":
      return targets.startNewTask();
    case "newProject":
      return targets.openAddProject();
    case "openEnvironments":
      return targets.openMacs();
    case "openSettings":
      return targets.openSettings();
  }
}
