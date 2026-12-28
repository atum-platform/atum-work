/**
 * Host chrome (plan §3.5, §3.6, P3): JS → host `chrome.state` and `chrome.rootState`, host → JS
 * `chrome.update`, `chrome.search` and `chrome.action`, seeded by `initialProps`. Every message
 * carries the generation. Pure; the React frame is `chromeFrame.ts` and the root workspace binding
 * is `ui/RootChromeBinding.tsx`. Wire table: docs/atum/mobile-graft.md "Host chrome".
 */
export const ATUM_CHROME_STATE_OP = "chrome.state";
export const ATUM_CHROME_UPDATE_OP = "chrome.update";
export const ATUM_CHROME_SEARCH_OP = "chrome.search";
export const ATUM_CHROME_ACTION_OP = "chrome.action";
export const ATUM_CHROME_ROOT_STATE_OP = "chrome.rootState";
/** A floating tab bar plus its margin is well under this; anything larger is a bad message. */
export const ATUM_MAX_BOTTOM_TAB_BAR_INSET = 200;
/** The same bound for the native root header, measured below the system safe area. */
export const ATUM_MAX_TOP_HEADER_INSET = 200;

/** What the host's native `+` menu and avatar menu may ask Work to do. Closed list. */
export const ATUM_CHROME_ACTIONS = [
  "newTask",
  "newProject",
  "openEnvironments",
  "openSettings",
] as const;
export type AtumChromeAction = (typeof ATUM_CHROME_ACTIONS)[number];

/** The host's native search field: its text, and whether it is being edited. */
export interface AtumHostSearch {
  readonly query: string;
  readonly active: boolean;
}

/** What the host's native root header shows about Work. */
export interface AtumChromeRootState {
  readonly canNewTask: boolean;
  readonly canNewProject: boolean;
  /** T3's selected workspace tab, or `settings` while its Settings list is open. */
  readonly activeTab: string;
  /** T3's connection status text, which its own header title showed; null while connected. */
  readonly connectionBanner: string | null;
}

export interface AtumHostChromeState {
  /** 0 at T3's root screen; > 0 for every pushed screen, sheet or modal. */
  readonly depth: number;
  readonly keyboardVisible: boolean;
  /** Points the host's tab bar covers at the bottom of the graft view, while it is shown. */
  readonly bottomTabBarInset: number;
  /** Points of the host's native root header below the system top safe area. */
  readonly topHeaderInset: number;
  /** The host draws the root header itself, so T3's own root header stays hidden. */
  readonly nativeRootHeader: boolean;
}

interface NavigationStateLike {
  readonly index?: number;
  readonly type?: string;
  readonly routes?: ReadonlyArray<{ readonly state?: NavigationStateLike | undefined }>;
}

/**
 * Depth of the focused chain: the root stack's index plus every nested stack's index. Tab
 * navigators switch between siblings and add nothing.
 */
export function computeNavigationDepth(state: NavigationStateLike | undefined): number {
  let depth = 0;
  let current = state;
  let root = true;
  for (let level = 0; current !== undefined && level < 16; level += 1) {
    const index =
      typeof current.index === "number" && Number.isSafeInteger(current.index) ? current.index : 0;
    if (root || current.type === "stack") depth += Math.max(0, index);
    root = false;
    current = current.routes?.[index]?.state;
  }
  return depth;
}

function isInset(value: unknown): value is number {
  return typeof value === "number" && Number.isFinite(value) && value >= 0;
}

function sanitizeInset(value: unknown, maximum: number): number {
  return isInset(value) ? Math.min(maximum, Math.round(value * 2) / 2) : 0;
}

export function sanitizeBottomTabBarInset(value: unknown): number {
  return sanitizeInset(value, ATUM_MAX_BOTTOM_TAB_BAR_INSET);
}

export function sanitizeTopHeaderInset(value: unknown): number {
  return sanitizeInset(value, ATUM_MAX_TOP_HEADER_INSET);
}

/** Root screens make room for the host tab bar; pushed screens and typing use plain safe area. */
export function rootBottomInset(state: AtumHostChromeState): number {
  return state.depth === 0 && !state.keyboardVisible ? state.bottomTabBarInset : 0;
}

/**
 * How far the root list starts below the system safe area, or null when T3 draws its own root
 * header. It belongs to the root screen, not to the live depth: the root keeps its inset while a
 * pushed screen covers it, so nothing jumps during a push or an interactive back swipe.
 */
export function rootHeaderInset(state: AtumHostChromeState): number | null {
  return state.nativeRootHeader ? state.topHeaderInset : null;
}

export interface AtumHostChromeOptions {
  readonly send: (message: Record<string, unknown>) => void;
  readonly getGeneration: () => number;
  readonly initialBottomTabBarInset?: unknown;
  readonly initialTopHeaderInset?: unknown;
  readonly initialNativeRootHeader?: unknown;
}

export interface AtumHostChrome {
  readonly getSnapshot: () => AtumHostChromeState;
  readonly subscribe: (listener: () => void) => () => void;
  readonly setDepth: (depth: number) => void;
  readonly setKeyboardVisible: (visible: boolean) => void;
  /** The host's last search, kept for a workspace that mounts later; null before the first. */
  readonly getSearch: () => AtumHostSearch | null;
  readonly subscribeSearch: (listener: () => void) => () => void;
  /** Runs `chrome.action`. An action that arrives with no workspace mounted is dropped. */
  readonly setActionHandler: (handler: (action: AtumChromeAction) => void) => () => void;
  /** Sends `chrome.rootState` when it differs from the last one sent. */
  readonly reportRootState: (state: AtumChromeRootState) => void;
  /** Feed every host message; anything but a valid current-generation chrome op is ignored. */
  readonly handleHostMessage: (message: unknown) => void;
  readonly dispose: () => void;
}

export function createAtumHostChrome(options: AtumHostChromeOptions): AtumHostChrome {
  let state: AtumHostChromeState = {
    depth: 0,
    keyboardVisible: false,
    bottomTabBarInset: sanitizeBottomTabBarInset(options.initialBottomTabBarInset),
    topHeaderInset: sanitizeTopHeaderInset(options.initialTopHeaderInset),
    nativeRootHeader: options.initialNativeRootHeader === true,
  };
  let reported: { depth: number; keyboardVisible: boolean } | null = null;
  let reportedRootState: AtumChromeRootState | null = null;
  let search: AtumHostSearch | null = null;
  let actionHandler: ((action: AtumChromeAction) => void) | null = null;
  let disposed = false;
  const listeners = new Set<() => void>();
  const searchListeners = new Set<() => void>();

  const report = () => {
    if (disposed) return;
    if (
      reported !== null &&
      reported.depth === state.depth &&
      reported.keyboardVisible === state.keyboardVisible
    )
      return;
    reported = { depth: state.depth, keyboardVisible: state.keyboardVisible };
    try {
      options.send({
        op: ATUM_CHROME_STATE_OP,
        generation: options.getGeneration(),
        depth: state.depth,
        keyboardVisible: state.keyboardVisible,
      });
    } catch {
      // The host is tearing down; the next change reports again.
      reported = null;
    }
  };

  const update = (next: Partial<AtumHostChromeState>) => {
    if (disposed) return;
    const merged = { ...state, ...next };
    if (
      merged.depth === state.depth &&
      merged.keyboardVisible === state.keyboardVisible &&
      merged.bottomTabBarInset === state.bottomTabBarInset &&
      merged.topHeaderInset === state.topHeaderInset
    )
      return;
    state = merged;
    for (const listener of listeners) listener();
    report();
  };

  /**
   * Each inset is applied on its own, so a host that sends only one leaves the other alone. The
   * host sends a zero header while a pushed screen hides it. The covered root keeps the last real
   * height, or its list would come back resting underneath the header.
   */
  const applyInsets = (record: Record<string, unknown>) => {
    const next: { bottomTabBarInset?: number; topHeaderInset?: number } = {};
    if (isInset(record.bottomTabBarInset))
      next.bottomTabBarInset = sanitizeBottomTabBarInset(record.bottomTabBarInset);
    if (isInset(record.topHeaderInset)) {
      const inset = sanitizeTopHeaderInset(record.topHeaderInset);
      if (inset > 0 || !state.nativeRootHeader) next.topHeaderInset = inset;
    }
    update(next);
  };

  const applySearch = (record: Record<string, unknown>) => {
    const { query, active } = record;
    if (typeof query !== "string" || typeof active !== "boolean") return;
    if (search !== null && search.query === query && search.active === active) return;
    search = { query, active };
    for (const listener of searchListeners) listener();
  };

  const runAction = (record: Record<string, unknown>) => {
    const action = ATUM_CHROME_ACTIONS.find((candidate) => candidate === record.action);
    if (action !== undefined) actionHandler?.(action);
  };

  report();

  return {
    getSnapshot: () => state,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
    setDepth: (depth) =>
      update({ depth: Number.isSafeInteger(depth) && depth > 0 ? Math.min(depth, 64) : 0 }),
    setKeyboardVisible: (visible) => update({ keyboardVisible: visible === true }),
    getSearch: () => search,
    subscribeSearch: (listener) => {
      searchListeners.add(listener);
      return () => {
        searchListeners.delete(listener);
      };
    },
    setActionHandler: (handler) => {
      // Each workspace mount must announce readiness after installing its listener,
      // even when its capabilities match the previous workspace in this generation.
      reportedRootState = null;
      actionHandler = handler;
      return () => {
        if (actionHandler === handler) actionHandler = null;
      };
    },
    reportRootState: (next) => {
      if (
        disposed ||
        (reportedRootState !== null &&
          reportedRootState.canNewTask === next.canNewTask &&
          reportedRootState.canNewProject === next.canNewProject &&
          reportedRootState.activeTab === next.activeTab &&
          reportedRootState.connectionBanner === next.connectionBanner)
      )
        return;
      reportedRootState = next;
      try {
        options.send({
          op: ATUM_CHROME_ROOT_STATE_OP,
          generation: options.getGeneration(),
          canNewTask: next.canNewTask,
          canNewProject: next.canNewProject,
          activeTab: next.activeTab,
          connectionBanner: next.connectionBanner,
        });
      } catch {
        // The host is tearing down; the next change reports again.
        reportedRootState = null;
      }
    },
    handleHostMessage: (message) => {
      if (disposed || typeof message !== "object" || message === null) return;
      const record = message as Record<string, unknown>;
      if (record.generation !== options.getGeneration()) return;
      switch (record.op) {
        case ATUM_CHROME_UPDATE_OP:
        case "host.chrome":
          applyInsets(record);
          break;
        case ATUM_CHROME_SEARCH_OP:
          applySearch(record);
          break;
        case ATUM_CHROME_ACTION_OP:
          runAction(record);
          break;
      }
    },
    dispose: () => {
      disposed = true;
      listeners.clear();
      searchListeners.clear();
      actionHandler = null;
    },
  };
}

interface NavigationRefLike {
  readonly addListener: (event: "state", callback: () => void) => () => void;
  readonly isReady: () => boolean;
  readonly getRootState: () => NavigationStateLike | undefined;
}

interface KeyboardLike {
  readonly isVisible?: () => boolean;
  readonly addListener: (
    event: "keyboardWillShow" | "keyboardWillHide" | "keyboardDidShow" | "keyboardDidHide",
    callback: () => void,
  ) => { remove(): void };
}

/**
 * Follows T3's root navigation container and the iOS keyboard. No upstream edit: the container
 * ref queues listeners until `App.tsx` attaches it. `Will` events let the host hide its bar with
 * the keyboard animation; `Did` events repair a missed `Will`.
 */
export function installAtumChromeObservers(
  chrome: AtumHostChrome,
  deps: { readonly navigation: NavigationRefLike; readonly keyboard: KeyboardLike },
): () => void {
  let mounted = true;
  const setVisible = (visible: boolean) => {
    if (mounted) chrome.setKeyboardVisible(visible);
  };
  const syncDepth = () => {
    if (!mounted) return;
    chrome.setDepth(
      deps.navigation.isReady() ? computeNavigationDepth(deps.navigation.getRootState()) : 0,
    );
  };
  const removeState = deps.navigation.addListener("state", syncDepth);
  const subscriptions = [
    deps.keyboard.addListener("keyboardWillShow", () => setVisible(true)),
    deps.keyboard.addListener("keyboardDidShow", () => setVisible(true)),
    deps.keyboard.addListener("keyboardWillHide", () => setVisible(false)),
    deps.keyboard.addListener("keyboardDidHide", () => setVisible(false)),
  ];
  syncDepth();
  setVisible(deps.keyboard.isVisible?.() ?? false);
  return () => {
    mounted = false;
    chrome.setKeyboardVisible(false);
    chrome.setDepth(0);
    removeState();
    for (const subscription of subscriptions) subscription.remove();
  };
}
