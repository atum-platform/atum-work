import type { EnvironmentId } from "@t3tools/contracts";
import type { AtumWorkSettings } from "@t3tools/shared/workSettings";

export const cachedWorkSettingsByEnvironment = new Map<EnvironmentId, AtumWorkSettings>();
export const inflightWorkSettingsByEnvironment = new Map<EnvironmentId, symbol>();
const listeners = new Set<() => void>();

export function notifyWorkSettingsListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeWorkSettings(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function seedWorkSettingsCacheForTests(
  environmentId: EnvironmentId,
  settings: AtumWorkSettings,
): void {
  cachedWorkSettingsByEnvironment.set(environmentId, settings);
  notifyWorkSettingsListeners();
}

export function resetWorkSettingsCacheForTests(): void {
  cachedWorkSettingsByEnvironment.clear();
  inflightWorkSettingsByEnvironment.clear();
  notifyWorkSettingsListeners();
}
