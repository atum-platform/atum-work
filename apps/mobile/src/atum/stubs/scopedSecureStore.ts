// Graft `expo-secure-store` (§3.4): the real module, with every keyed call scoped to the graft
// service by `../scopedSecureStore.ts`. The storage manifest lists the service's three spellings
// (bare, `:no-auth`, `:auth`), because expo-secure-store suffixes it on write.
import * as SecureStore from "expo-secure-store";

import { createScopedSecureStore } from "../scopedSecureStore";

export type { KeychainAccessibilityConstant, SecureStoreOptions } from "expo-secure-store";
export { scopeSecureStoreOptions } from "../scopedSecureStore";

export const AFTER_FIRST_UNLOCK = SecureStore.AFTER_FIRST_UNLOCK;
export const AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY = SecureStore.AFTER_FIRST_UNLOCK_THIS_DEVICE_ONLY;
export const ALWAYS = SecureStore.ALWAYS;
export const WHEN_PASSCODE_SET_THIS_DEVICE_ONLY = SecureStore.WHEN_PASSCODE_SET_THIS_DEVICE_ONLY;
export const ALWAYS_THIS_DEVICE_ONLY = SecureStore.ALWAYS_THIS_DEVICE_ONLY;
export const WHEN_UNLOCKED = SecureStore.WHEN_UNLOCKED;
export const WHEN_UNLOCKED_THIS_DEVICE_ONLY = SecureStore.WHEN_UNLOCKED_THIS_DEVICE_ONLY;

export const {
  isAvailableAsync,
  canUseBiometricAuthentication,
  getItemAsync,
  setItemAsync,
  deleteItemAsync,
  getItem,
  setItem,
} = createScopedSecureStore(SecureStore);
