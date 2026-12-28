/**
 * Binds the host's native root header to T3's workspace (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01):
 * `chrome.search` drives the selected tab's own search, `chrome.action` runs T3's own actions, and
 * `chrome.rootState` keeps the host's `+` menu truthful. Draws nothing.
 */
import { RegistryContext, useAtomValue } from "@effect/atom-react";
import { canCreateProjectInEnvironment } from "@t3tools/client-runtime/operations/projects";
import { useMessages } from "gt-react-native";
import { use, useEffect, useEffectEvent, useState, useSyncExternalStore } from "react";

import { workspaceConnectionStatusPresentation } from "../../features/home/workspace-connection-status";
import { useAdaptiveWorkspaceLayout } from "../../features/layout/adaptive-workspace-context";
import { useSelectWorkspaceTab } from "../../features/layout/workspace/useSelectWorkspaceTab";
import {
  useWorkspaceTabControls,
  useWorkspaceTabsSelector,
} from "../../features/layout/workspace/WorkspaceTabsContext";
import { useDeadlinePassed } from "../../lib/clock";
import { rootNavigationRef } from "../../lib/rootNavigation";
import { syncingThreadsEnvironmentIdsAtom } from "../../state/threads";
import { useWorkspaceState } from "../../state/workspace";
import type { WorkspaceTab } from "../../features/layout/workspace/workspace-tabs-state";
import type { AtumHostChrome, AtumHostSearch } from "../chrome";
import { useAtumAtRoot, useAtumHostChrome } from "../chromeContext";
import { applyAtumHostSearch, runAtumChromeAction } from "./rootChrome.logic";

/** As `WorkspaceConnectionTitle`: brief reconnects stay quiet. Its status context is private. */
const STATUS_SHOW_DELAY_MS = 800;

function useConnectionBanner(): string | null {
  const { state } = useWorkspaceState();
  const m = useMessages();
  const syncingRows = useAtomValue(syncingThreadsEnvironmentIdsAtom).size > 0;
  const status = workspaceConnectionStatusPresentation(state, m, syncingRows);
  const [since, setSince] = useState(() => (status === null ? null : Date.now()));
  if ((status === null) !== (since === null)) {
    // oxlint-disable-next-line react/purity -- reads the clock only in the render-phase adjustment that runs when the status appears
    setSince(status === null ? null : Date.now());
  }
  const shown = useDeadlinePassed(
    status === null || since === null ? null : since + STATUS_SHOW_DELAY_MS,
  );
  if (status === null) return null;
  // T3's syncing set is already delayed.
  return status.syncing || shown ? status.label : null;
}

function useHostSearch(chrome: AtumHostChrome) {
  const registry = use(RegistryContext);
  const controls = useWorkspaceTabControls();
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab);
  const atRoot = useAtumAtRoot();
  const search = useSyncExternalStore(chrome.subscribeSearch, chrome.getSearch);
  const apply = useEffectEvent((next: AtumHostSearch, tab: WorkspaceTab) => {
    if (controls === null) return;
    applyAtumHostSearch(next, {
      tab,
      state: registry.get(controls.stateAtom).tabs[tab],
      dispatch: controls.dispatch,
      getScrollOffset: controls.getScrollOffset,
      cancelSearch: controls.cancelSearch,
    });
  });
  // T3 clears a search as it opens a result; back at the root the list follows the host's field.
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- applies the native host's search field, which lives outside React, to T3's tab search
  useEffect(() => {
    // Null until the host sends a search, so a host without a native header changes nothing.
    if (atRoot && search !== null && selectedTab !== undefined) apply(search, selectedTab);
  }, [atRoot, search, selectedTab]);
}

function useHostActions(chrome: AtumHostChrome) {
  const { startNewTask } = useAdaptiveWorkspaceLayout();
  const selectTab = useSelectWorkspaceTab();
  const run = useEffectEvent((action: Parameters<typeof runAtumChromeAction>[0]) => {
    if (!rootNavigationRef.isReady()) return;
    runAtumChromeAction(action, {
      startNewTask,
      openAddProject: () => rootNavigationRef.navigate("AddProject"),
      // `AtumMacsRoute`, pushed straight above the root so one Back returns to the list.
      openMacs: () => rootNavigationRef.navigate("SettingsEnvironmentNew"),
      openSettings: () => selectTab("settings"),
    });
  });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- subscribes to the native host's menu actions
  useEffect(() => chrome.setActionHandler((action) => run(action)), [chrome]);
}

function useReportedRootState(chrome: AtumHostChrome) {
  const settingsOpen = useWorkspaceTabControls()?.settingsOpen ?? false;
  const selectedTab = useWorkspaceTabsSelector((state) => state.selectedTab) ?? "threads";
  const { environments, state } = useWorkspaceState();
  const connectionBanner = useConnectionBanner();
  const activeTab = settingsOpen ? "settings" : selectedTab;
  // T3 composes offline and queues the task, so a known Mac is enough; a project needs a live one.
  const canNewTask = state.hasConnections;
  const canNewProject = environments.some((environment) =>
    canCreateProjectInEnvironment(environment.connectionState),
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- reports to the native host, which is outside React
  useEffect(() => {
    chrome.reportRootState({ canNewTask, canNewProject, activeTab, connectionBanner });
  }, [chrome, canNewTask, canNewProject, activeTab, connectionBanner]);
}

function BoundRootChrome(props: { readonly chrome: AtumHostChrome }) {
  useHostSearch(props.chrome);
  useHostActions(props.chrome);
  useReportedRootState(props.chrome);
  return null;
}

export function AtumRootChromeBinding() {
  const chrome = useAtumHostChrome();
  return chrome === null ? null : <BoundRootChrome chrome={chrome} />;
}
