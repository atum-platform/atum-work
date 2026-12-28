import { beforeEach, describe, expect, it } from "vite-plus/test";

import {
  createScopedSecureStore,
  scopeSecureStoreOptions,
  type SecureStoreApi,
} from "./scopedSecureStore";
import { ATUM_GRAFT_KEYCHAIN_SERVICE } from "./storageManifest";

const calls: Array<{ readonly fn: string; readonly args: ReadonlyArray<unknown> }> = [];
const record =
  <T>(fn: string, result: T) =>
  (...args: unknown[]) => {
    calls.push({ fn, args });
    return result;
  };

/** A fake of the native module's surface; the scoping is pure, so no module mocking is needed. */
const fakeStore = {
  isAvailableAsync: record("isAvailableAsync", Promise.resolve(true)),
  canUseBiometricAuthentication: record("canUseBiometricAuthentication", false),
  getItemAsync: record("getItemAsync", Promise.resolve("value")),
  setItemAsync: record("setItemAsync", Promise.resolve()),
  deleteItemAsync: record("deleteItemAsync", Promise.resolve()),
  getItem: record("getItem", "value"),
  setItem: record("setItem", undefined),
} as unknown as SecureStoreApi;

const SecureStore = createScopedSecureStore(fakeStore);

const hostile = {
  keychainService: "app",
  accessGroup: "TEAMID.com.atum.shared",
  keychainAccessible: 6,
  requireAuthentication: false,
} as const;

describe("scopedSecureStore", () => {
  beforeEach(() => {
    calls.length = 0;
  });

  it("uses the dedicated graft service", () => {
    expect(ATUM_GRAFT_KEYCHAIN_SERVICE).toBe("com.atum.mobile.work-graft");
  });

  it("forces the service and drops the access group on every keyed call", async () => {
    await SecureStore.getItemAsync("k1", hostile);
    await SecureStore.setItemAsync("k2", "v", hostile);
    await SecureStore.deleteItemAsync("k3", hostile);
    SecureStore.getItem("k4", hostile);
    SecureStore.setItem("k5", "v", hostile);
    await SecureStore.getItemAsync("k6");
    SecureStore.setItem("k7", "v");

    expect(calls.map((call) => call.fn)).toEqual([
      "getItemAsync",
      "setItemAsync",
      "deleteItemAsync",
      "getItem",
      "setItem",
      "getItemAsync",
      "setItem",
    ]);
    for (const call of calls) {
      const options = call.args.at(-1) as Record<string, unknown>;
      expect(options.keychainService).toBe(ATUM_GRAFT_KEYCHAIN_SERVICE);
      expect(options).not.toHaveProperty("accessGroup");
    }
    // Everything else the caller asked for is kept.
    expect(calls[0]?.args).toEqual([
      "k1",
      {
        keychainAccessible: 6,
        requireAuthentication: false,
        keychainService: ATUM_GRAFT_KEYCHAIN_SERVICE,
      },
    ]);
    expect(calls[1]?.args.slice(0, 2)).toEqual(["k2", "v"]);
  });

  it("does not mutate the caller's options", () => {
    const options = { ...hostile };
    scopeSecureStoreOptions(options);
    expect(options).toEqual(hostile);
  });

  it("passes the keyless capability checks through", async () => {
    await expect(SecureStore.isAvailableAsync()).resolves.toBe(true);
    expect(SecureStore.canUseBiometricAuthentication()).toBe(false);
  });
});
