import type { ProviderDriverKind } from "@t3tools/contracts";
import { atumModelDisplayName, atumProviderName } from "@t3tools/shared/atumModels";
import { formatModelSlugName } from "@t3tools/shared/model";

import { getTriggerDisplayModelName, type ModelEsque } from "../components/chat/providerIconUtils";

/**
 * A thread's model label beside its provider icon. Atum names come from its display catalog, which
 * folds renamed routes onto their model; elsewhere a stored alias resolves to its model's short name.
 */
export function getThreadModelLabel(input: {
  readonly model: string;
  readonly instanceId: string;
  readonly models: ReadonlyArray<ModelEsque> | undefined;
  readonly driverKind: ProviderDriverKind | null | undefined;
}): string {
  const atumName = atumProviderName(input.instanceId, input.driverKind ?? null)
    ? atumModelDisplayName(input.model)
    : undefined;
  if (atumName) return atumName;
  const lowered = input.model.toLowerCase();
  const match =
    input.models?.find((option) => option.slug === input.model) ??
    input.models?.find((option) =>
      option.aliases?.some((alias) => alias.toLowerCase() === lowered),
    );
  return match
    ? getTriggerDisplayModelName(match, input.driverKind)
    : formatModelSlugName(input.model.trim());
}
