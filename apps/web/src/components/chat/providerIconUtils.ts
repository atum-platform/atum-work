import type { ProviderDriverKind } from "@t3tools/contracts";
import { resolveModelShortName } from "@t3tools/client-runtime/provider-clients";
import { atumModelDisplayName, atumProviderName } from "@t3tools/shared/atumModels";
import { formatModelSlugName } from "@t3tools/shared/model";

export type ModelEsque = {
  slug: string;
  name: string;
  shortName?: string | undefined;
  subProvider?: string | undefined;
  aliases?: ReadonlyArray<string> | undefined;
  isDefault?: boolean | undefined;
  badge?: "new" | undefined;
  isLegacy?: boolean | undefined;
  isUnavailable?: boolean | undefined;
};

function escapeRegExp(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function stripLeadingQualifier(value: string, qualifier: string | null | undefined): string {
  const trimmedQualifier = qualifier?.trim();
  if (!trimmedQualifier) {
    return value;
  }

  const pattern = new RegExp(`^${escapeRegExp(trimmedQualifier)}(?:\\s*[.:/-]\\s*|\\s+)`, "iu");
  return value.replace(pattern, "").trim() || value;
}

export function getDisplayModelName(
  model: ModelEsque,
  options?: { preferShortName?: boolean },
): string {
  const name = options?.preferShortName && model.shortName ? model.shortName : model.name;
  return stripLeadingQualifier(name, model.subProvider);
}

export function getTriggerDisplayModelName(
  model: ModelEsque,
  driverKind: ProviderDriverKind | null | undefined,
): string {
  const shortName = resolveModelShortName(model, driverKind);
  return getDisplayModelName({ ...model, shortName }, { preferShortName: true });
}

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
