import type { ServerProviderModel } from "@t3tools/contracts";

import catalog from "./atum-display-2026-11-27.json" with { type: "json" };

const modelsByAlias = new Map(
  [...catalog.shortlist, ...catalog.showMore].map((model, rank) => [
    model.alias,
    { ...model, rank, isLegacy: rank >= catalog.shortlist.length },
  ]),
);

const LEGACY_ALIASES_BY_CANONICAL_ALIAS: Readonly<Record<string, ReadonlyArray<string>>> = {
  "nguyet-thuc": ["binh-minh", "default"],
};

export function atumProviderName(instanceId: string, driver: string | null): string | undefined {
  if (driver !== "acpRegistry") return undefined;
  if (instanceId === "atum-managed") return catalog.provider;
  if (instanceId === "atum-managed-delegated") return "Atum Delegated";
}

function routeAlias(slug: string): string {
  return slug.replace(/^(?:atum-managed|atum-managed-delegated):/u, "");
}

function canonicalRouteAlias(alias: string): string {
  return alias === "default" || alias === "binh-minh" ? "nguyet-thuc" : alias;
}

/**
 * Rewrites legacy Atum route aliases (e.g. `atum-managed:binh-minh`, `atum-managed:default`,
 * `binh-minh`) to their canonical ACP model slug (`nguyet-thuc`), while preserving bare `"default"`
 * so ACP can keep the session's current model untouched.
 */
export function resolveAtumCanonicalModelSlug(slug: string): string {
  if (slug === "default") return slug;
  const alias = routeAlias(slug);
  const canonical = canonicalRouteAlias(alias);
  if (canonical === alias) return slug;
  const prefix = slug.slice(0, slug.length - alias.length);
  return `${prefix}${canonical}`;
}

function projectedAliasesForSlug(
  slug: string,
  alias: string,
  existing: ReadonlyArray<string> | undefined,
): ReadonlyArray<string> | undefined {
  const legacyAliases = LEGACY_ALIASES_BY_CANONICAL_ALIAS[alias];
  if (!legacyAliases && !existing?.length) return undefined;
  const prefix = slug.slice(0, slug.length - alias.length);
  const merged = new Set<string>(existing ?? []);
  for (const legacy of legacyAliases ?? []) {
    if (prefix) merged.add(`${prefix}${legacy}`);
    merged.add(legacy);
  }
  return merged.size > 0 ? [...merged] : undefined;
}

export function atumModelDisplayName(slug: string): string | undefined {
  return modelsByAlias.get(canonicalRouteAlias(routeAlias(slug)))?.name;
}

export function atumUpstreamModelId(slug: string): string | undefined {
  return modelsByAlias.get(canonicalRouteAlias(routeAlias(slug)))?.model;
}

// ACP supplies eligibility and capabilities. The display catalog supplies names and ordering only.
export function projectAtumModels(
  models: ReadonlyArray<ServerProviderModel>,
): ServerProviderModel[] {
  return models
    .flatMap((model) => {
      if (model.isCustom) return [{ model, rank: modelsByAlias.size }];
      const alias = routeAlias(model.slug);
      const display = modelsByAlias.get(alias);
      if (!display) return [];
      const { subProvider: _backend, ...rest } = model;
      const aliases = projectedAliasesForSlug(model.slug, alias, model.aliases);
      return [
        {
          model: {
            ...rest,
            name: display.name,
            shortName: display.name,
            isLegacy: display.isLegacy,
            ...(aliases ? { aliases } : {}),
          },
          rank: display.rank,
        },
      ];
    })
    .sort((left, right) => left.rank - right.rank)
    .map(({ model }) => model);
}

/**
 * Reads Atum's `showInPicker` flag from a provider instance config, checking both the nested
 * `config.showInPicker` (upstream-compatible) and top-level `showInPicker` (legacy/tests).
 */
export function readAtumShowInPicker(
  instance: { readonly config?: unknown; readonly showInPicker?: unknown } | null | undefined,
): boolean | undefined {
  if (!instance) return undefined;
  if (typeof instance.showInPicker === "boolean") return instance.showInPicker;
  const config = instance.config;
  if (
    typeof config === "object" &&
    config !== null &&
    typeof (config as { readonly showInPicker?: unknown }).showInPicker === "boolean"
  ) {
    return (config as { readonly showInPicker: boolean }).showInPicker;
  }
  return undefined;
}
