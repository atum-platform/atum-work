/**
 * Where `index.atum.ts` keeps the opaque owner token of the last run (plan §3.4 launch-time
 * fence). In the graft bundle `expo-secure-store` resolves to `stubs/scopedSecureStore.ts`, so the
 * item lives under the graft Keychain service and the native wipe removes it with everything else.
 */
import * as SecureStore from "expo-secure-store";

import type { OwnerTokenStorage } from "./accountFence";
import { ATUM_GRAFT_KEYCHAIN_SERVICE } from "./storageManifest";

export const ATUM_OWNER_TOKEN_KEY = "t3code.atum.owner-token.v1";

const deviceOnly = {
  keychainService: ATUM_GRAFT_KEYCHAIN_SERVICE,
  keychainAccessible: SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY,
};

export function createSecureOwnerTokenStorage(
  storage: Pick<
    typeof import("expo-secure-store"),
    "getItemAsync" | "setItemAsync" | "deleteItemAsync"
  > = SecureStore,
): OwnerTokenStorage {
  return {
    getOwnerToken: () => storage.getItemAsync(ATUM_OWNER_TOKEN_KEY, deviceOnly),
    setOwnerToken: (token) => storage.setItemAsync(ATUM_OWNER_TOKEN_KEY, token, deviceOnly),
    clearOwnerToken: () => storage.deleteItemAsync(ATUM_OWNER_TOKEN_KEY, deviceOnly),
  };
}
