import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkEnvironmentCapabilities } from "@t3tools/shared/workRpc";

export const cachedWorkCapabilitiesByEnvironment = new Map<
  EnvironmentId,
  WorkEnvironmentCapabilities
>();
export const inflightWorkCapabilitiesByEnvironment = new Map<EnvironmentId, symbol>();
const listeners = new Set<() => void>();

export function notifyWorkCapabilitiesListeners(): void {
  for (const listener of listeners) {
    listener();
  }
}

export function subscribeWorkCapabilities(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function resetWorkCapabilitiesCacheForTests(): void {
  cachedWorkCapabilitiesByEnvironment.clear();
  inflightWorkCapabilitiesByEnvironment.clear();
  notifyWorkCapabilitiesListeners();
}
