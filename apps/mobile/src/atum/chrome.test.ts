import { describe, expect, it, vi } from "vite-plus/test";

import {
  ATUM_CHROME_ACTIONS,
  ATUM_MAX_BOTTOM_TAB_BAR_INSET,
  ATUM_MAX_TOP_HEADER_INSET,
  computeNavigationDepth,
  createAtumHostChrome,
  installAtumChromeObservers,
  rootBottomInset,
  rootHeaderInset,
  sanitizeBottomTabBarInset,
  sanitizeTopHeaderInset,
} from "./chrome";

function harness(
  generation = 5,
  initialBottomTabBarInset: unknown = 83,
  initial: { readonly topHeaderInset?: unknown; readonly nativeRootHeader?: unknown } = {},
) {
  const sent: Array<Record<string, unknown>> = [];
  let current = generation;
  const chrome = createAtumHostChrome({
    send: (message) => sent.push(message),
    getGeneration: () => current,
    initialBottomTabBarInset,
    initialTopHeaderInset: initial.topHeaderInset,
    initialNativeRootHeader: initial.nativeRootHeader,
  });
  return { chrome, sent, setGeneration: (next: number) => (current = next) };
}

describe("host chrome", () => {
  it("measures depth along the focused chain of stacks, ignoring tab switches", () => {
    expect(computeNavigationDepth(undefined)).toBe(0);
    expect(computeNavigationDepth({ index: 0, routes: [{}] })).toBe(0);
    expect(computeNavigationDepth({ index: 2, routes: [{}, {}, {}] })).toBe(2);
    expect(
      computeNavigationDepth({
        index: 0,
        routes: [
          {
            state: {
              type: "tab",
              index: 3,
              routes: [{}, {}, {}, { state: { type: "stack", index: 1, routes: [{}, {}] } }],
            },
          },
        ],
      }),
    ).toBe(1);
  });

  it("sanitizes the host inset", () => {
    expect(sanitizeBottomTabBarInset(83.3)).toBe(83.5);
    for (const bad of [-1, Number.NaN, Number.POSITIVE_INFINITY, "83", null, undefined])
      expect(sanitizeBottomTabBarInset(bad)).toBe(0);
    expect(sanitizeBottomTabBarInset(10_000)).toBe(ATUM_MAX_BOTTOM_TAB_BAR_INSET);
  });

  it("reports chrome.state immediately and once per change, stamped with the generation", () => {
    const { chrome, sent, setGeneration } = harness();
    expect(sent).toEqual([{ op: "chrome.state", generation: 5, depth: 0, keyboardVisible: false }]);
    chrome.setDepth(0);
    chrome.setKeyboardVisible(false);
    expect(sent).toHaveLength(1);
    chrome.setDepth(2);
    chrome.setKeyboardVisible(true);
    setGeneration(6);
    chrome.setDepth(1);
    expect(sent.slice(1)).toEqual([
      { op: "chrome.state", generation: 5, depth: 2, keyboardVisible: false },
      { op: "chrome.state", generation: 5, depth: 2, keyboardVisible: true },
      { op: "chrome.state", generation: 6, depth: 1, keyboardVisible: true },
    ]);
    for (const value of sent)
      expect(Object.keys(value).toSorted()).toEqual([
        "depth",
        "generation",
        "keyboardVisible",
        "op",
      ]);
  });

  it("applies the inset at root only, and only current-generation chrome.update", () => {
    const { chrome } = harness(5, 83);
    const listener = vi.fn();
    chrome.subscribe(listener);
    expect(rootBottomInset(chrome.getSnapshot())).toBe(83);
    chrome.handleHostMessage({ op: "chrome.update", generation: 4, bottomTabBarInset: 120 });
    chrome.handleHostMessage({ op: "peers.snapshot", generation: 5, bottomTabBarInset: 120 });
    chrome.handleHostMessage(null);
    expect(chrome.getSnapshot().bottomTabBarInset).toBe(83);
    chrome.handleHostMessage({ op: "chrome.update", generation: 5, bottomTabBarInset: 95 });
    expect(chrome.getSnapshot().bottomTabBarInset).toBe(95);
    expect(listener).toHaveBeenCalledTimes(1);
    chrome.handleHostMessage({ op: "host.chrome", generation: 5, bottomTabBarInset: 72 });
    chrome.handleHostMessage({ op: "host.chrome", generation: 5, bottomTabBarInset: "invalid" });
    expect(rootBottomInset(chrome.getSnapshot())).toBe(72);
    chrome.setDepth(1);
    expect(rootBottomInset(chrome.getSnapshot())).toBe(0);
    chrome.setDepth(0);
    chrome.setKeyboardVisible(true);
    expect(rootBottomInset(chrome.getSnapshot())).toBe(0);
  });

  it("goes silent after dispose and survives a throwing transport", () => {
    let fail = true;
    const sent: unknown[] = [];
    const chrome = createAtumHostChrome({
      send: (message) => {
        if (fail) throw new Error("tearing down");
        sent.push(message);
      },
      getGeneration: () => 1,
    });
    fail = false;
    chrome.setDepth(1);
    expect(sent).toHaveLength(1);
    chrome.dispose();
    chrome.setDepth(3);
    chrome.handleHostMessage({ op: "chrome.update", generation: 1, bottomTabBarInset: 50 });
    expect(sent).toHaveLength(1);
    expect(chrome.getSnapshot().depth).toBe(1);
  });

  it("follows navigation state and keyboard events, and removes every listener", () => {
    const { chrome, sent } = harness();
    const navListeners = new Set<() => void>();
    let rootState: { index: number; routes: object[] } | undefined;
    const keyboard = new Map<string, () => void>();
    const removed: string[] = [];
    const remove = installAtumChromeObservers(chrome, {
      navigation: {
        addListener: (_event, callback) => {
          navListeners.add(callback);
          return () => navListeners.delete(callback);
        },
        isReady: () => rootState !== undefined,
        getRootState: () => rootState,
      },
      keyboard: {
        addListener: (event, callback) => {
          keyboard.set(event, callback);
          return { remove: () => removed.push(event) };
        },
      },
    });
    rootState = { index: 1, routes: [{}, {}] };
    for (const listener of navListeners) listener();
    keyboard.get("keyboardWillShow")!();
    keyboard.get("keyboardDidHide")!();
    expect(sent.slice(1).map((m) => [m.depth, m.keyboardVisible])).toEqual([
      [1, false],
      [1, true],
      [1, false],
    ]);
    keyboard.get("keyboardDidShow")!();
    remove();
    keyboard.get("keyboardWillShow")!();
    expect(sent.at(-1)).toMatchObject({ depth: 0, keyboardVisible: false });
    expect(navListeners.size).toBe(0);
    expect(removed.toSorted()).toEqual([
      "keyboardDidHide",
      "keyboardDidShow",
      "keyboardWillHide",
      "keyboardWillShow",
    ]);
  });
});

describe("native root header (P3)", () => {
  it("sanitizes the top header inset exactly as the tab bar inset", () => {
    expect(ATUM_MAX_TOP_HEADER_INSET).toBe(200);
    for (const value of [0, 52, 104.2, 104.3, 199.9, 10_000, -1, Number.NaN, "60", null, undefined])
      expect(sanitizeTopHeaderInset(value), String(value)).toBe(sanitizeBottomTabBarInset(value));
    expect(sanitizeTopHeaderInset(104.3)).toBe(104.5);
  });

  it("is off unless the host passes exactly true, and then insets the root by the header", () => {
    for (const value of [undefined, null, false, 1, "true"]) {
      const { chrome } = harness(5, 83, { topHeaderInset: 104, nativeRootHeader: value });
      expect(chrome.getSnapshot().nativeRootHeader).toBe(false);
      expect(rootHeaderInset(chrome.getSnapshot())).toBeNull();
    }
    const { chrome } = harness(5, 83, { topHeaderInset: 104.3, nativeRootHeader: true });
    expect(rootHeaderInset(chrome.getSnapshot())).toBe(104.5);
    // The covered root keeps its inset, so its list does not jump under a push.
    chrome.setDepth(1);
    expect(rootHeaderInset(chrome.getSnapshot())).toBe(104.5);
  });

  it("applies each chrome.update inset on its own and ignores a bad one", () => {
    const { chrome, sent } = harness(5, 83, { topHeaderInset: 100, nativeRootHeader: true });
    const listener = vi.fn();
    chrome.subscribe(listener);
    const insets = () => {
      const { bottomTabBarInset, topHeaderInset } = chrome.getSnapshot();
      return [bottomTabBarInset, topHeaderInset];
    };
    const update = (fields: object, generation = 5) =>
      chrome.handleHostMessage({ op: "chrome.update", generation, ...fields });
    update({ topHeaderInset: 120 });
    expect(insets()).toEqual([83, 120]);
    update({ bottomTabBarInset: 90 });
    expect(insets()).toEqual([90, 120]);
    update({ bottomTabBarInset: "x", topHeaderInset: 52.3 });
    expect(insets()).toEqual([90, 52.5]);
    update({ bottomTabBarInset: 70, topHeaderInset: -4 });
    expect(insets()).toEqual([70, 52.5]);
    expect(listener).toHaveBeenCalledTimes(4);
    update({ topHeaderInset: 10 }, 4);
    update({});
    // `nativeRootHeader` is fixed at launch: the wire cannot turn it off.
    update({ nativeRootHeader: false });
    expect(insets()).toEqual([70, 52.5]);
    expect(chrome.getSnapshot().nativeRootHeader).toBe(true);
    expect(listener).toHaveBeenCalledTimes(4);
    // Insets are the host's own numbers, so they are never reported back.
    expect(sent).toHaveLength(1);
  });

  it("keeps the header height when the host zeroes it for a pushed screen", () => {
    const { chrome } = harness(5, 83, { topHeaderInset: 0, nativeRootHeader: true });
    const update = (topHeaderInset: number) => {
      chrome.handleHostMessage({ op: "chrome.update", generation: 5, topHeaderInset });
      return rootHeaderInset(chrome.getSnapshot());
    };
    // The host measures its header after mount, so the first height may arrive late.
    expect(rootHeaderInset(chrome.getSnapshot())).toBe(0);
    expect(update(104)).toBe(104);
    chrome.setDepth(1);
    expect(update(0)).toBe(104);
    // Text size changed while the root was covered.
    expect(update(120)).toBe(120);
    // The pop can reach JS before the host's restored height does.
    chrome.setDepth(0);
    expect(update(0)).toBe(120);
    // Without the native header the value is applied as sent.
    const plain = harness(5, 83, { topHeaderInset: 60 }).chrome;
    plain.handleHostMessage({ op: "chrome.update", generation: 5, topHeaderInset: 0 });
    expect(plain.getSnapshot().topHeaderInset).toBe(0);
  });

  it("keeps the last valid search for a workspace that mounts later", () => {
    const { chrome } = harness();
    const listener = vi.fn();
    expect(chrome.getSearch()).toBeNull();
    const search = (fields: object, generation = 5) =>
      chrome.handleHostMessage({ op: "chrome.search", generation, ...fields });
    search({ query: "fix", active: true });
    expect(chrome.getSearch()).toEqual({ query: "fix", active: true });
    const unsubscribe = chrome.subscribeSearch(listener);
    const before = chrome.getSearch();
    search({ query: "fix", active: true });
    expect(chrome.getSearch()).toBe(before);
    expect(listener).not.toHaveBeenCalled();
    for (const bad of [{ query: 4, active: true }, { query: "x" }, { active: false }, {}])
      search(bad);
    search({ query: "stale", active: true }, 4);
    expect(chrome.getSearch()).toBe(before);
    search({ query: "", active: false });
    expect(chrome.getSearch()).toEqual({ query: "", active: false });
    expect(listener).toHaveBeenCalledTimes(1);
    unsubscribe();
    search({ query: "a", active: true });
    expect(listener).toHaveBeenCalledTimes(1);
  });

  it("runs only allowlisted current-generation actions, and only while a workspace listens", () => {
    const { chrome } = harness();
    const run = (action: unknown, generation: unknown = 5) =>
      chrome.handleHostMessage({ op: "chrome.action", generation, action });
    const seen: string[] = [];
    run("newTask");
    const remove = chrome.setActionHandler((action) => seen.push(action));
    for (const action of ATUM_CHROME_ACTIONS) run(action);
    expect(seen).toEqual(["newTask", "newProject", "openEnvironments", "openSettings"]);
    for (const bad of ["", "NewTask", "toString", "openURL", null, 1, ["newTask"]]) run(bad);
    run("newTask", 4);
    run("newTask", "5");
    expect(seen).toHaveLength(4);
    // A replaced workspace's cleanup must not remove its successor's handler.
    const next = vi.fn();
    chrome.setActionHandler(next);
    remove();
    run("newTask");
    expect(next).toHaveBeenCalledExactlyOnceWith("newTask");
    expect(seen).toHaveLength(4);
  });

  it("reports chrome.rootState once per change, with exactly the contract's keys", () => {
    const { chrome, sent, setGeneration } = harness();
    const base = {
      canNewTask: true,
      canNewProject: false,
      activeTab: "threads",
      connectionBanner: "Reconnecting to Studio Mac",
    };
    chrome.reportRootState(base);
    chrome.reportRootState({ ...base });
    expect(sent.slice(1)).toEqual([{ op: "chrome.rootState", generation: 5, ...base }]);
    setGeneration(6);
    chrome.reportRootState({ ...base, canNewProject: true, connectionBanner: null });
    expect(sent.at(-1)).toEqual({
      op: "chrome.rootState",
      generation: 6,
      canNewTask: true,
      canNewProject: true,
      activeTab: "threads",
      connectionBanner: null,
    });
    expect(sent).toHaveLength(3);
  });

  it("drops search, actions and reports after dispose", () => {
    const { chrome, sent } = harness();
    const handler = vi.fn();
    const listener = vi.fn();
    chrome.setActionHandler(handler);
    chrome.subscribeSearch(listener);
    chrome.dispose();
    chrome.handleHostMessage({ op: "chrome.action", generation: 5, action: "newTask" });
    chrome.handleHostMessage({ op: "chrome.search", generation: 5, query: "x", active: true });
    chrome.reportRootState({
      canNewTask: true,
      canNewProject: true,
      activeTab: "threads",
      connectionBanner: null,
    });
    expect(handler).not.toHaveBeenCalled();
    expect(listener).not.toHaveBeenCalled();
    expect(sent).toHaveLength(1);
  });
});
