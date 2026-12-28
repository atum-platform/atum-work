import type { EnvironmentId } from "@t3tools/contracts";
import type { WorkEnvironmentCapabilities } from "@t3tools/shared/workRpc";

export interface WorkCapabilitiesCacheEntry {
  readonly capabilities: WorkEnvironmentCapabilities;
  readonly fetchedAt: number;
  readonly unsupported?: boolean | undefined;
  readonly retryAfter?: number | undefined;
}

export const cachedWorkCapabilitiesByEnvironment = new Map<
  EnvironmentId,
  WorkCapabilitiesCacheEntry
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

export function invalidateWorkCapabilitiesCache(environmentId: EnvironmentId): void {
  const hadCached = cachedWorkCapabilitiesByEnvironment.delete(environmentId);
  const hadInflight = inflightWorkCapabilitiesByEnvironment.delete(environmentId);
  if (hadCached || hadInflight) {
    notifyWorkCapabilitiesListeners();
  }
}

export function resetWorkCapabilitiesCacheForTests(): void {
  cachedWorkCapabilitiesByEnvironment.clear();
  inflightWorkCapabilitiesByEnvironment.clear();
  notifyWorkCapabilitiesListeners();
}
