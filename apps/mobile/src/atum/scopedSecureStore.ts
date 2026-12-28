/**
 * Every graft Keychain item lives under one service the native wiper deletes by service (§3.4), so
 * dynamic keys need no list. Callers cannot choose another service or an access group.
 */
import type * as SecureStoreModule from "expo-secure-store";

import { ATUM_GRAFT_KEYCHAIN_SERVICE } from "./storageManifest";

export type SecureStoreApi = Pick<
  typeof SecureStoreModule,
  | "getItemAsync"
  | "setItemAsync"
  | "deleteItemAsync"
  | "getItem"
  | "setItem"
  | "isAvailableAsync"
  | "canUseBiometricAuthentication"
>;

/** The caller's options with the graft service forced and any access group dropped. */
export function scopeSecureStoreOptions(
  options?: SecureStoreModule.SecureStoreOptions,
): SecureStoreModule.SecureStoreOptions {
  const { accessGroup: _accessGroup, keychainService: _keychainService, ...rest } = options ?? {};
  return { ...rest, keychainService: ATUM_GRAFT_KEYCHAIN_SERVICE };
}

export function createScopedSecureStore(store: SecureStoreApi): SecureStoreApi {
  return {
    isAvailableAsync: () => store.isAvailableAsync(),
    canUseBiometricAuthentication: () => store.canUseBiometricAuthentication(),
    getItemAsync: (key, options) => store.getItemAsync(key, scopeSecureStoreOptions(options)),
    setItemAsync: (key, value, options) =>
      store.setItemAsync(key, value, scopeSecureStoreOptions(options)),
    deleteItemAsync: (key, options) => store.deleteItemAsync(key, scopeSecureStoreOptions(options)),
    getItem: (key, options) => store.getItem(key, scopeSecureStoreOptions(options)),
    setItem: (key, value, options) => store.setItem(key, value, scopeSecureStoreOptions(options)),
  };
}
