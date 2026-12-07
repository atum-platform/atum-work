import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  canOpenHostSettings,
  hostsSettingsFrame,
  openHostSettings,
  readStoredSettingsReturnHref,
  registerSettingsCloseRequest,
  reportSettingsClosedToHost,
  requestSettingsClose,
  storeSettingsReturnHref,
} from "./hostSettings";

afterEach(() => {
  vi.unstubAllEnvs();
  vi.unstubAllGlobals();
});

function stubHost(atumWork: Record<string, unknown> | undefined, build = "1") {
  vi.stubEnv("VITE_ATUM_WORK_BUILD", build);
  vi.stubGlobal("window", { atumWork });
}

describe("Atum host Settings bridge", () => {
  it("asks the host to open Settings › Work and reports whether it took the request", async () => {
    const openSettings = vi.fn(async () => true);
    stubHost({ openSettings });
    expect(canOpenHostSettings()).toBe(true);
    await expect(openHostSettings("work")).resolves.toBe(true);
    expect(openSettings).toHaveBeenCalledWith("work");
  });

  it.each([
    ["an older host without the member", {}, "1"],
    ["a host that refuses", { openSettings: async () => false }, "1"],
    ["a host that throws", { openSettings: async () => Promise.reject(new Error("no")) }, "1"],
    ["a standalone T3 build, even with a bridge", { openSettings: async () => true }, "0"],
  ])("falls back to Work's own Settings with %s", async (_name, bridge, build) => {
    stubHost(bridge, build);
    await expect(openHostSettings("work")).resolves.toBe(false);
  });

  it("draws the host frame only in the Atum build with a host that says so", () => {
    stubHost({ hostsSettingsFrame: true });
    expect(hostsSettingsFrame()).toBe(true);
    stubHost({ hostsSettingsFrame: true }, "0");
    expect(hostsSettingsFrame()).toBe(false);
    stubHost({});
    expect(hostsSettingsFrame()).toBe(false);
    stubHost(undefined);
    expect(hostsSettingsFrame()).toBe(false);
  });

  it("reports a close only to a host that listens", async () => {
    const reportSettingsClosed = vi.fn();
    stubHost({ reportSettingsClosed });
    reportSettingsClosedToHost();
    await vi.waitFor(() => expect(reportSettingsClosed).toHaveBeenCalledOnce());
    stubHost({});
    expect(() => reportSettingsClosedToHost()).not.toThrow();
  });

  it("answers absent with no dialog, and the dialog's own answer while one is registered", () => {
    expect(requestSettingsClose()).toBe("absent");
    const first = registerSettingsCloseRequest(() => "declined");
    expect(requestSettingsClose()).toBe("declined");
    const second = registerSettingsCloseRequest(() => "closing");
    first(); // A stale unregister does not remove the newer dialog.
    expect(requestSettingsClose()).toBe("closing");
    second();
    expect(requestSettingsClose()).toBe("absent");
  });

  it("keeps the return location in session storage only in the Atum build", () => {
    const store = new Map<string, string>();
    vi.stubGlobal("sessionStorage", {
      getItem: (key: string) => store.get(key) ?? null,
      setItem: (key: string, value: string) => void store.set(key, value),
    });
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "0");
    storeSettingsReturnHref("/env/thread");
    expect(store.size).toBe(0);
    expect(readStoredSettingsReturnHref()).toBeNull();
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    storeSettingsReturnHref("/env/thread");
    expect(readStoredSettingsReturnHref()).toBe("/env/thread");
  });
});
