/* oxlint-disable t3code/no-dom-test-environment, t3code/no-mock-soup-in-tests -- the wrappers need effects and native host modules; the config's React test list is an upstream file this overlay never edits */
// @vitest-environment jsdom
import { NavigationRouteContext } from "@react-navigation/native";
import { act, type ReactNode, use } from "react";
import { createRoot } from "react-dom/client";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

const seen = vi.hoisted(() => ({
  header: null as null | { options: Record<string, unknown>; canGoBack: boolean },
  insets: null as null | { top: number; bottom: number },
  metrics: null as null | { safeArea: { top: number } },
  headerHeight: undefined as number | undefined,
  canGoBack: true,
  goBack: vi.fn(),
  dispatch: vi.fn(),
  navigate: vi.fn(),
  startNewTask: vi.fn(),
  openWorkspaceTab: vi.fn(),
  split: false,
  environments: [] as Array<{ connectionState: string }>,
  hasConnections: true,
}));

vi.mock("@react-navigation/native", async () => {
  const { createContext } = await import("react");
  return {
    NavigationRouteContext: createContext(undefined),
    StackActions: { popToTop: () => ({ type: "POP_TO_TOP" }) },
  };
});
vi.mock("@react-navigation/elements", async () => {
  const { createContext } = await import("react");
  return { HeaderHeightContext: createContext(undefined) };
});
vi.mock("react-native-safe-area-context", async () => {
  const { createContext, use: read } = await import("react");
  const SafeAreaInsetsContext = createContext<unknown>(null);
  return { SafeAreaInsetsContext, useSafeAreaInsets: () => read(SafeAreaInsetsContext) };
});
vi.mock("react-native", () => ({ Keyboard: { dismiss: vi.fn() } }));
vi.mock("../../native/native-glass", () => ({ NATIVE_LIQUID_GLASS_SUPPORTED: true }));
vi.mock("../../native/native-layout-metrics", async () => {
  const { createContext } = await import("react");
  return { NativeColumnLayoutMetricsContext: createContext(null) };
});
vi.mock("../../native/V5StackHeader.ios", () => ({
  V5StackHeader: (props: { options: Record<string, unknown>; canGoBack: boolean }) => {
    seen.header = props;
    return null;
  },
}));
vi.mock("../../native/NativeColumnContent.ios", async () => {
  const { SafeAreaInsetsContext } = await import("react-native-safe-area-context");
  const { HeaderHeightContext } = await import("@react-navigation/elements");
  const { NativeColumnLayoutMetricsContext } = await import("../../native/native-layout-metrics");
  const insets = { top: 59, bottom: 34, left: 0, right: 0 };
  const metrics = { width: 393, safeArea: insets } as never;
  return {
    NativeColumnContent: (props: { children: ReactNode }) => (
      <SafeAreaInsetsContext value={insets}>
        <NativeColumnLayoutMetricsContext value={metrics}>
          <HeaderHeightContext value={59}>{props.children}</HeaderHeightContext>
        </NativeColumnLayoutMetricsContext>
      </SafeAreaInsetsContext>
    ),
  };
});
vi.mock("../../lib/rootNavigation", () => ({
  rootNavigationRef: {
    isReady: () => true,
    canGoBack: () => seen.canGoBack,
    goBack: seen.goBack,
    dispatch: seen.dispatch,
    getRootState: () => ({ key: "workspace" }),
    navigate: seen.navigate,
  },
}));
vi.mock("../../features/layout/adaptive-workspace-context", () => ({
  useAdaptiveWorkspaceLayout: () => ({
    layout: { usesSplitView: seen.split },
    startNewTask: seen.startNewTask,
    openWorkspaceTab: seen.openWorkspaceTab,
  }),
}));
vi.mock("../../features/layout/workspace/WorkspaceTabsContext", async () => {
  const { useAtomValue } = await import("@effect/atom-react");
  const { createContext, use: read } = await import("react");
  type Controls = { stateAtom: never } | null;
  const WorkspaceTabsContext = createContext<Controls>(null);
  return {
    WorkspaceTabsContext,
    useWorkspaceTabControls: () => read(WorkspaceTabsContext),
    useWorkspaceTabsSelector: (select: (state: unknown) => unknown) =>
      select(useAtomValue(read(WorkspaceTabsContext)!.stateAtom)),
  };
});
vi.mock("../../features/layout/workspace/WorkspaceNativeTabs.ios", () => ({
  WorkspaceNativeTabs: () => <main>tabs</main>,
}));
vi.mock("../../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  return { syncingThreadsEnvironmentIdsAtom: Atom.make(new Set<string>()) };
});
vi.mock("../../state/workspace", () => ({
  useWorkspaceState: () => ({
    environments: seen.environments,
    state: {
      networkStatus: "online",
      hasConnections: seen.hasConnections,
      hasReadyEnvironment: seen.environments.some((e) => e.connectionState === "connected"),
      hasSyncingConnectedEnvironment: false,
      hasConnectingEnvironment: false,
      hasPendingShellSnapshot: false,
      hasLoadedShellSnapshot: true,
      connectingEnvironments: [],
      connectionError: null,
    },
  }),
}));

import { RegistryContext } from "@effect/atom-react";
import { HeaderHeightContext } from "@react-navigation/elements";
import { Atom, AtomRegistry } from "effect/reactivity";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { PaneContext } from "../../components/ui/Pane";
import { useWorkspaceListEmptyTopInset } from "../../features/layout/workspace/workspace-list-insets";
import { WorkspaceTabsContext } from "../../features/layout/workspace/WorkspaceTabsContext";
import {
  initialWorkspaceTabsState,
  type WorkspaceTabsAction,
  workspaceTabsReducer,
} from "../../features/layout/workspace/workspace-tabs-state";
import { NativeColumnLayoutMetricsContext } from "../../native/native-layout-metrics";
import { type AtumHostChrome, createAtumHostChrome } from "../chrome";
import { AtumHostChromeContext } from "../chromeContext";
import { NativeColumnContent } from "./NativeColumnContent";
import { V5StackHeader } from "./V5StackHeader";
import { useWorkspaceListEmptyTopInset as useAtumEmptyTopInset } from "./workspaceListInsets";
import { WorkspaceNativeTabs } from "./WorkspaceNativeTabs";

vi.stubGlobal("IS_REACT_ACT_ENVIRONMENT", true);

function createChrome(nativeRootHeader: boolean) {
  const sent: Array<Record<string, unknown>> = [];
  const chrome = createAtumHostChrome({
    send: (message) => sent.push(message),
    getGeneration: () => 7,
    initialTopHeaderInset: 104,
    initialNativeRootHeader: nativeRootHeader,
  });
  const host = (message: object) =>
    act(() => chrome.handleHostMessage({ generation: 7, ...message }));
  return { chrome, sent, host };
}

function createWorkspace() {
  const registry = AtomRegistry.make();
  const stateAtom = Atom.keepAlive(Atom.make(initialWorkspaceTabsState()));
  const dispatch = (action: WorkspaceTabsAction) =>
    registry.set(stateAtom, workspaceTabsReducer(registry.get(stateAtom), action));
  const controls = (settingsOpen: boolean) => ({
    stateAtom,
    dispatch,
    settingsOpen,
    isTabActive: () => true,
    bottomClearance: 0,
    getScrollOffset: () => 0,
    recordScrollOffset: () => undefined,
    cancelSearch: (tab: "threads") => dispatch({ type: "cancel", tab }),
  });
  return { registry, dispatch, controls, state: () => registry.get(stateAtom) };
}

const workspace = createWorkspace();

function mount() {
  const root = createRoot(document.createElement("div"));
  const render = (
    children: ReactNode,
    chrome: AtumHostChrome | null,
    options: { readonly route?: string; readonly settingsOpen?: boolean } = {},
  ) =>
    act(() =>
      root.render(
        <RegistryContext value={workspace.registry}>
          <AtumHostChromeContext value={chrome}>
            <WorkspaceTabsContext
              value={workspace.controls(options.settingsOpen ?? false) as never}
            >
              <NavigationRouteContext value={{ key: "r", name: options.route ?? "Home" } as never}>
                {children}
              </NavigationRouteContext>
            </WorkspaceTabsContext>
          </AtumHostChromeContext>
        </RegistryContext>,
      ),
    );
  return { render, unmount: () => act(() => root.unmount()) };
}

const T3_ROOT_OPTIONS = {
  title: "Threads",
  headerShown: true,
  headerSearchBarOptions: { placeholder: "Search threads" },
  unstable_headerRightItems: () => [{ type: "button", label: "New chat", onPress: () => {} }],
} as never;

beforeEach(() => {
  Object.assign(seen, {
    header: null,
    insets: null,
    metrics: null,
    headerHeight: undefined,
    split: false,
    canGoBack: true,
    environments: [{ connectionState: "connected" }],
    hasConnections: true,
  });
  for (const mock of [
    seen.goBack,
    seen.dispatch,
    seen.navigate,
    seen.startNewTask,
    seen.openWorkspaceTab,
  ])
    mock.mockClear();
  workspace.dispatch({ type: "cancel", tab: "threads" });
});

describe("root header under the host's header", () => {
  const header = <V5StackHeader options={T3_ROOT_OPTIONS} canGoBack={false} column="primary" />;

  it("hides T3's bar, search and compose at the root, and keeps them hidden under a push", () => {
    const { chrome } = createChrome(true);
    const { render, unmount } = mount();
    render(header, chrome);
    expect(seen.header!.options).toMatchObject({ headerShown: false, title: "Threads" });
    expect(seen.header!.options.headerSearchBarOptions).toBeUndefined();
    act(() => chrome.setDepth(1));
    expect(seen.header!.options.headerShown).toBe(false);
    unmount();
  });

  it("leaves the root alone without a native root header or outside the graft frame", () => {
    const { render, unmount } = mount();
    for (const chrome of [createChrome(false).chrome, null]) {
      render(header, chrome);
      expect(seen.header!.options).toBe(T3_ROOT_OPTIONS);
    }
    unmount();
  });

  it("passes a pushed screen, detail column and inspector through untouched", () => {
    const { chrome } = createChrome(true);
    const { render, unmount } = mount();
    const pushed = <V5StackHeader options={T3_ROOT_OPTIONS} canGoBack column="detail" />;
    for (const route of ["Thread", "SettingsEnvironmentNew", "Home"]) {
      render(pushed, chrome, { route });
      expect(seen.header).toMatchObject({ canGoBack: true });
      expect(seen.header!.options).toBe(T3_ROOT_OPTIONS);
    }
    render(
      <PaneContext value="inspector">
        <V5StackHeader options={T3_ROOT_OPTIONS} canGoBack={false} />
      </PaneContext>,
      chrome,
    );
    expect(seen.header!.options).toBe(T3_ROOT_OPTIONS);
    unmount();
  });

  it("shows the Settings list's own header with a Back button that leaves Settings", () => {
    const { chrome } = createChrome(true);
    const { render, unmount } = mount();
    render(header, chrome, { settingsOpen: true });
    expect(seen.header!.options.headerShown).toBe(true);
    const items = seen.header!.options.unstable_headerLeftItems as () => Array<{
      accessibilityLabel: string;
      onPress: () => void;
    }>;
    expect(items()[0]!.accessibilityLabel).toBe("Back");
    items()[0]!.onPress();
    expect(seen.goBack).toHaveBeenCalledOnce();
    seen.canGoBack = false;
    items()[0]!.onPress();
    expect(seen.goBack).toHaveBeenCalledOnce();
    unmount();
  });

  it("leaves both the Settings list and its detail from the split sidebar", () => {
    seen.split = true;
    const { chrome } = createChrome(true);
    chrome.setDepth(2);
    const { render, unmount } = mount();
    render(header, chrome, { settingsOpen: true });
    const items = seen.header!.options.unstable_headerLeftItems as () => Array<{
      onPress: () => void;
    }>;
    items()[0]!.onPress();
    expect(seen.dispatch).toHaveBeenCalledExactlyOnceWith({
      type: "POP_TO_TOP",
      target: "workspace",
    });
    unmount();
  });

  it("returns T3's header to a list beside a detail column once the host's header leaves", () => {
    seen.split = true;
    const { chrome } = createChrome(true);
    const { render, unmount } = mount();
    render(header, chrome);
    expect(seen.header!.options.headerShown).toBe(false);
    act(() => chrome.setDepth(1));
    expect(seen.header!.options).toBe(T3_ROOT_OPTIONS);
    unmount();
  });
});

describe("root content under the host's header", () => {
  function Probe() {
    seen.insets = use(SafeAreaInsetsContext);
    seen.metrics = use(NativeColumnLayoutMetricsContext) as never;
    seen.headerHeight = use(HeaderHeightContext);
    return <Empty />;
  }
  function Empty() {
    // Both hooks read the same contexts: the wrapper's answer and upstream's.
    const atum = useAtumEmptyTopInset();
    const upstream = useWorkspaceListEmptyTopInset();
    return <output data-atum={atum} data-upstream={upstream} />;
  }
  const content = (
    <NativeColumnContent column="primary">
      <Probe />
    </NativeColumnContent>
  );
  const tops = () => [seen.insets!.top, seen.metrics!.safeArea.top, seen.headerHeight];

  it("adds the header to every top inset T3's lists read, live, and only to the top", () => {
    const { chrome, host } = createChrome(true);
    const { render, unmount } = mount();
    render(content, chrome);
    expect(tops()).toEqual([163, 163, 163]);
    expect(seen.insets!.bottom).toBe(34);
    host({ op: "chrome.update", topHeaderInset: 60 });
    expect(tops()).toEqual([119, 119, 119]);
    act(() => chrome.setDepth(1));
    expect(tops()).toEqual([119, 119, 119]);
    unmount();
  });

  it("adds nothing for pushed screens, the Settings list or a host without the header", () => {
    const { render, unmount } = mount();
    const { chrome } = createChrome(true);
    render(content, chrome, { route: "Thread" });
    expect(tops()).toEqual([59, 59, 59]);
    render(content, chrome, { settingsOpen: true });
    expect(tops()).toEqual([59, 59, 59]);
    render(content, createChrome(false).chrome);
    expect(tops()).toEqual([59, 59, 59]);
    unmount();
  });

  it("drops the room an empty list kept for T3's own search field", () => {
    const container = document.createElement("div");
    const root = createRoot(container);
    const insets = { top: 163, bottom: 34, left: 0, right: 0 };
    const render = (chrome: AtumHostChrome) =>
      act(() =>
        root.render(
          <AtumHostChromeContext value={chrome}>
            <SafeAreaInsetsContext value={insets}>
              <Empty />
            </SafeAreaInsetsContext>
          </AtumHostChromeContext>,
        ),
      );
    render(createChrome(true).chrome);
    expect(container.innerHTML).toContain('data-atum="163" data-upstream="235"');
    render(createChrome(false).chrome);
    expect(container.innerHTML).toContain('data-atum="235" data-upstream="235"');
    act(() => root.unmount());
  });
});

describe("root chrome binding", () => {
  it("announces every listening root even when both creation actions are disabled", () => {
    seen.environments = [];
    seen.hasConnections = false;
    const { chrome, sent, host } = createChrome(true);
    const { render, unmount } = mount();
    const tabs = <WorkspaceNativeTabs hidden={false}>{() => null}</WorkspaceNativeTabs>;
    for (const count of [1, 2]) {
      render(tabs, chrome);
      const reports = sent.filter((message) => message.op === "chrome.rootState");
      expect(reports).toHaveLength(count);
      expect(reports.at(-1)).toEqual({
        op: "chrome.rootState",
        generation: 7,
        activeTab: "threads",
        canNewTask: false,
        canNewProject: false,
        connectionBanner: null,
      });
      host({ op: "chrome.action", action: "openSettings" });
      expect(seen.openWorkspaceTab).toHaveBeenCalledTimes(count);
      render(null, chrome);
    }
    unmount();
  });

  it("filters the live list from the host's field, and Cancel restores it", () => {
    const { chrome, host } = createChrome(true);
    const { render, unmount } = mount();
    host({ op: "chrome.search", query: "early", active: true });
    render(<WorkspaceNativeTabs hidden={false}>{() => null}</WorkspaceNativeTabs>, chrome);
    // A search that arrived before the workspace mounted still applies.
    expect(workspace.state().tabs.threads).toMatchObject({ query: "early", searchMode: "active" });
    host({ op: "chrome.search", query: "fix", active: true });
    expect(workspace.state().tabs.threads.query).toBe("fix");
    // T3 clears a search as it opens a thread; back at the root the list follows the host again.
    act(() => chrome.setDepth(1));
    act(() => workspace.dispatch({ type: "cancel", tab: "threads" }));
    expect(workspace.state().tabs.threads.query).toBe("");
    act(() => chrome.setDepth(0));
    expect(workspace.state().tabs.threads.query).toBe("fix");
    host({ op: "chrome.search", query: "", active: false });
    expect(workspace.state().tabs.threads).toMatchObject({ query: "", searchMode: "resting" });
    unmount();
  });

  it("never touches T3's own search when the host has sent none", () => {
    const { chrome } = createChrome(false);
    const { render, unmount } = mount();
    workspace.dispatch({ type: "search", tab: "threads" });
    workspace.dispatch({ type: "query", query: "mine", tab: "threads" });
    render(<WorkspaceNativeTabs hidden={false}>{() => null}</WorkspaceNativeTabs>, chrome);
    act(() => chrome.setDepth(1));
    act(() => chrome.setDepth(0));
    expect(workspace.state().tabs.threads.query).toBe("mine");
    unmount();
  });

  it("runs T3's real actions, and stops when the workspace unmounts", () => {
    const { chrome, host } = createChrome(true);
    const { render, unmount } = mount();
    render(<WorkspaceNativeTabs hidden={false}>{() => null}</WorkspaceNativeTabs>, chrome);
    host({ op: "chrome.action", action: "newTask" });
    expect(seen.startNewTask).toHaveBeenCalledOnce();
    host({ op: "chrome.action", action: "newProject" });
    expect(seen.navigate).toHaveBeenLastCalledWith("AddProject");
    host({ op: "chrome.action", action: "openEnvironments" });
    expect(seen.navigate).toHaveBeenLastCalledWith("SettingsEnvironmentNew");
    host({ op: "chrome.action", action: "openSettings" });
    expect(seen.openWorkspaceTab).toHaveBeenCalledExactlyOnceWith("settings");
    unmount();
    host({ op: "chrome.action", action: "newTask" });
    expect(seen.startNewTask).toHaveBeenCalledOnce();
  });

  it("reports what the native + menu can do, the open tab, and a delayed connection banner", () => {
    vi.useFakeTimers({ now: 1_000_000 });
    try {
      const { chrome, sent } = createChrome(true);
      const { render, unmount } = mount();
      const tabs = <WorkspaceNativeTabs hidden={false}>{() => null}</WorkspaceNativeTabs>;
      const last = () => sent.at(-1);
      render(tabs, chrome);
      expect(last()).toEqual({
        op: "chrome.rootState",
        generation: 7,
        canNewTask: true,
        canNewProject: true,
        activeTab: "threads",
        connectionBanner: null,
      });
      seen.environments = [{ connectionState: "offline" }];
      render(tabs, chrome, { settingsOpen: true });
      expect(last()).toMatchObject({
        canNewTask: true,
        canNewProject: false,
        activeTab: "settings",
        connectionBanner: null,
      });
      act(() => vi.advanceTimersByTime(1_000));
      expect(last()).toMatchObject({ connectionBanner: "Not connected" });
      seen.environments = [];
      seen.hasConnections = false;
      render(tabs, chrome);
      expect(last()).toMatchObject({ canNewTask: false, canNewProject: false });
      unmount();
    } finally {
      vi.useRealTimers();
    }
  });
});
