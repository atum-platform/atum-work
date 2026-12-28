import {
  DEFAULT_TEXT_GENERATION_MODEL,
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  ProviderDriverKind,
  ProviderInstanceId,
  defaultInstanceIdForDriver,
  type ModelPreferences,
  type ModelSelection,
  type ServerSettings,
  type ServerSettingsPatch,
} from "@t3tools/contracts";

import { readCustomModelEntries } from "./model.ts";
import * as UpstreamServerSettings from "./serverSettings.ts";

export * from "./serverSettings.ts";

const TEXT_GENERATION_FALLBACK_DRIVERS: ReadonlyArray<ProviderDriverKind> = [
  "codex",
  "claudeAgent",
  "cursor",
  "muse",
  "pi",
  "opencode",
  "antigravity",
].map((driver) => ProviderDriverKind.make(driver));

export interface AtumFallbackTextGenerationOptions {
  readonly defaultModelSelection?: ModelSelection | null;
  /**
   * Models a provider reports. A driver default that a catalog does not list (for example
   * Big Pickle on a provider that only serves Atum models) is skipped, and the listed models
   * become a second round of candidates after every driver default.
   */
  readonly listedModels?: (instanceId: ProviderInstanceId) => ReadonlyArray<string> | undefined;
  /** Optional alias-aware catalog membership predicate for round-one and preferred candidates. */
  readonly isModelListed?: (instanceId: ProviderInstanceId, model: string) => boolean;
  /** Selections to try on their instance, ahead of its listed models, in the second round. */
  readonly preferredModelSelections?: ReadonlyArray<ModelSelection | null | undefined>;
}

/** Configured instances come after every default instance, so they only win when no default qualifies. */
export function fallbackTextGenerationModelSelection(
  providerInstances: ServerSettings["providerInstances"],
  isEnabled: (instanceId: ProviderInstanceId, driver: ProviderDriverKind, model: string) => boolean,
  options?: AtumFallbackTextGenerationOptions,
): ModelSelection | null {
  if (
    options?.listedModels === undefined &&
    options?.isModelListed === undefined &&
    options?.preferredModelSelections === undefined
  ) {
    return UpstreamServerSettings.fallbackTextGenerationModelSelection(
      providerInstances,
      isEnabled,
      options,
    );
  }
  const threadDefault = options.defaultModelSelection;
  const selectionsFor = (instanceId: ProviderInstanceId, driver: ProviderDriverKind) => {
    const instance = providerInstances[instanceId];
    if (instance && instance.driver !== driver) return [];
    const config = instance?.config as { customModels?: unknown } | undefined;
    const driverDefault = {
      instanceId,
      model:
        DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER[
          driver as keyof typeof DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER
        ] ?? DEFAULT_TEXT_GENERATION_MODEL,
    };
    return threadDefault?.instanceId === instanceId &&
      readCustomModelEntries(config?.customModels).some(
        (entry) => entry.slug === threadDefault.model,
      )
      ? [threadDefault, driverDefault]
      : [driverDefault];
  };
  const candidates = [
    ...TEXT_GENERATION_FALLBACK_DRIVERS.map(
      (driver) => [defaultInstanceIdForDriver(driver), driver] as const,
    ),
    ...Object.entries(providerInstances).flatMap(([instanceId, instance]) =>
      TEXT_GENERATION_FALLBACK_DRIVERS.includes(instance.driver)
        ? [[ProviderInstanceId.make(instanceId), instance.driver] as const]
        : [],
    ),
  ];
  const listed = (instanceId: ProviderInstanceId) => {
    const models = options.listedModels?.(instanceId);
    return models === undefined || models.length === 0 ? undefined : models;
  };
  const isListed = (instanceId: ProviderInstanceId, model: string) =>
    options.isModelListed
      ? options.isModelListed(instanceId, model)
      : (listed(instanceId)?.includes(model) ?? true);
  for (const [instanceId, driver] of candidates) {
    for (const selection of selectionsFor(instanceId, driver)) {
      if (isListed(instanceId, selection.model) && isEnabled(instanceId, driver, selection.model)) {
        return selection;
      }
    }
  }
  for (const [instanceId, driver] of candidates) {
    const preferred = (options.preferredModelSelections ?? []).flatMap((selection) =>
      selection?.instanceId === instanceId && isListed(instanceId, selection.model)
        ? [{ instanceId, model: selection.model }]
        : [],
    );
    const models = [
      ...preferred,
      ...(listed(instanceId) ?? []).map((model) => ({ instanceId, model })),
    ];
    for (const selection of models) {
      if (isEnabled(instanceId, driver, selection.model)) return selection;
    }
  }
  return null;
}

export function applyServerSettingsPatch(
  current: ServerSettings,
  patch: ServerSettingsPatch,
): ServerSettings {
  const next = UpstreamServerSettings.applyServerSettingsPatch(current, patch);
  if (patch.providerFallbackOrder === undefined) return next;
  return {
    ...next,
    providerFallbackOrder: patch.providerFallbackOrder,
  };
}

type ModelFavorite = ModelPreferences["favorites"][number];
type FavoriteModels = ReadonlyArray<{
  readonly slug: string;
  readonly aliases?: ReadonlyArray<string> | undefined;
}>;
export type FavoriteCatalog = ReadonlyArray<{
  readonly instanceId: ProviderInstanceId;
  readonly models: FavoriteModels;
}>;

const slugsByModelName = new WeakMap<FavoriteModels, Map<string, string>>();

export function resolveModelFavoriteSlug(
  providers: FavoriteCatalog,
  favorite: ModelFavorite,
): string {
  const models = providers.find((provider) => provider.instanceId === favorite.provider)?.models;
  if (!models) return favorite.model;
  let slugs = slugsByModelName.get(models);
  if (!slugs) {
    slugs = new Map();
    for (const model of models) {
      for (const alias of model.aliases ?? []) {
        if (!slugs.has(alias)) slugs.set(alias, model.slug);
      }
    }
    for (const model of models) slugs.set(model.slug, model.slug);
    slugsByModelName.set(models, slugs);
  }
  return slugs.get(favorite.model) ?? favorite.model;
}

export function modelFavoriteChanges(
  providers: FavoriteCatalog,
  favorites: ReadonlyArray<ModelFavorite>,
  row: ModelFavorite,
  favorite: boolean,
): NonNullable<ServerSettingsPatch["setModelFavorites"]> {
  const saved = favorite
    ? []
    : favorites
        .filter(
          (candidate) =>
            candidate.provider === row.provider &&
            resolveModelFavoriteSlug(providers, candidate) === row.model,
        )
        .map((candidate) => candidate.model);
  return [...new Set([row.model, ...saved])].map((model) => ({
    provider: row.provider,
    model,
    favorite,
  }));
}
