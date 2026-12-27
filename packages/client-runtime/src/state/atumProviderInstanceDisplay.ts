import type { ProviderDriverKind, ServerProvider } from "@t3tools/contracts";
import { atumProviderName } from "@t3tools/shared/atumModels";

import {
  normalizeProviderAccentColor,
  resolveProviderInstanceDisplayName as upstreamResolveProviderInstanceDisplayName,
} from "./providerInstanceDisplay.ts";

export * from "./providerInstanceDisplay.ts";

export function resolveProviderInstanceDisplayName(
  snapshot: Pick<ServerProvider, "instanceId" | "driver" | "displayName">,
): string {
  const managedName = atumProviderName(snapshot.instanceId, snapshot.driver);
  if (managedName) return managedName;
  return upstreamResolveProviderInstanceDisplayName(snapshot);
}

function isAtumProviderInstance(entry: {
  readonly instanceId?: string | undefined;
  readonly driverKind: ProviderDriverKind;
}): boolean {
  return (
    entry.instanceId !== undefined &&
    atumProviderName(entry.instanceId, entry.driverKind) !== undefined
  );
}

interface ProviderInstanceBadgeEntry {
  readonly instanceId?: string | undefined;
  readonly driverKind: ProviderDriverKind;
  readonly acpRegistryAgentId?: string | undefined;
  readonly enabled: boolean;
  readonly showInPicker?: boolean | undefined;
}

function isBadgeSibling(entry: ProviderInstanceBadgeEntry, candidate: ProviderInstanceBadgeEntry) {
  if (candidate.driverKind !== entry.driverKind) return false;
  if (isAtumProviderInstance(candidate)) return false;
  if ((candidate.showInPicker === false) !== (entry.showInPicker === false)) return false;
  if (entry.enabled && !candidate.enabled) return false;
  return (
    entry.driverKind !== "acpRegistry" || candidate.acpRegistryAgentId === entry.acpRegistryAgentId
  );
}

export function shouldShowInstanceBadge(
  entry: ProviderInstanceBadgeEntry & { readonly accentColor?: string | undefined },
  entries: Iterable<ProviderInstanceBadgeEntry>,
): boolean {
  if (normalizeProviderAccentColor(entry.accentColor)) return true;
  if (isAtumProviderInstance(entry)) return false;
  let sharedProviderCount = 0;
  for (const candidate of entries) {
    if (isBadgeSibling(entry, candidate) && ++sharedProviderCount > 1) return true;
  }
  return false;
}
