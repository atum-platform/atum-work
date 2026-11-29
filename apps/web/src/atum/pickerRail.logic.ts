import { atumProviderName } from "@t3tools/shared/atumModels";

interface PickerRailEntry {
  readonly instanceId: string;
  readonly driverKind: string;
  readonly installed: boolean;
  readonly status: string;
  readonly snapshot: { readonly modelsRetained?: boolean | undefined };
}

/**
 * T3's own check found nothing to run: the CLI or ACP executable is absent, or its registry agent
 * has no build here. A check still in flight reports `warning`, so a provider being checked keeps
 * its place, and one that is installed but signed out keeps T3's Not ready state and its setup.
 */
function isReportedMissing(entry: PickerRailEntry): boolean {
  return !entry.installed && entry.status === "error" && entry.snapshot.modelsRetained !== true;
}

/**
 * The Work picker rail (owner 2026-11-29): Atum's own provider first, then the providers the
 * native provider check found on this machine, in the server's order. The selected instance always
 * stays, so the current choice is never orphaned.
 */
export function atumPickerRail<T extends PickerRailEntry>(
  entries: ReadonlyArray<T>,
  activeInstanceId: string,
): T[] {
  const shown = entries.filter(
    (entry) => entry.instanceId === activeInstanceId || !isReportedMissing(entry),
  );
  const isAtum = (entry: T) => atumProviderName(entry.instanceId, entry.driverKind) !== undefined;
  return [...shown.filter(isAtum), ...shown.filter((entry) => !isAtum(entry))];
}
