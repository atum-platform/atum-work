import type { ProviderDriverKind } from "@t3tools/contracts";
import * as ModelCatalog from "@t3tools/provider-core/server/ModelCatalog";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ModelManifest from "../provider/ModelManifest.ts";

const ATUM_NEON_MODEL = {
  slug: "gemini-4-neon",
  name: "Gemini 4 Neon",
  status: "current",
} as const;

/**
 * Augments a `ModelManifestData` with Atum's `gemini-4-neon` entry in the Antigravity catalog
 * so upstream `apps/server/src/provider/model-manifest.json` stays byte-identical to `v0.1.17`.
 */
export function augmentAtumModelManifest(
  manifest: ModelManifest.ModelManifestData,
): ModelManifest.ModelManifestData {
  const antigravityCurrent = manifest.currentModels.antigravity;
  const nextCurrentModels =
    antigravityCurrent && !antigravityCurrent.includes(ATUM_NEON_MODEL.slug)
      ? {
          ...manifest.currentModels,
          antigravity: [ATUM_NEON_MODEL.slug, ...antigravityCurrent],
        }
      : manifest.currentModels;

  const antigravityProvider = manifest.providers?.antigravity;
  const nextProviders =
    antigravityProvider &&
    !antigravityProvider.models.some((model) => model.slug === ATUM_NEON_MODEL.slug)
      ? {
          ...manifest.providers,
          antigravity: {
            ...antigravityProvider,
            models: [ATUM_NEON_MODEL, ...antigravityProvider.models],
          },
        }
      : manifest.providers;

  if (nextCurrentModels === manifest.currentModels && nextProviders === manifest.providers) {
    return manifest;
  }
  return {
    ...manifest,
    currentModels: nextCurrentModels,
    ...(nextProviders === undefined ? {} : { providers: nextProviders }),
  };
}

export const ATUM_BUNDLED_MODEL_MANIFEST: ModelManifest.ModelManifestData =
  augmentAtumModelManifest(ModelManifest.BUNDLED_MODEL_MANIFEST);

export const wrapModelManifestForAtum = <E, R>(
  baseLayer: Layer.Layer<ModelManifest.ModelManifest, E, R>,
) =>
  Layer.effect(
    ModelManifest.ModelManifest,
    Effect.map(ModelManifest.ModelManifest, (base) =>
      ModelManifest.ModelManifest.of({
        ...base,
        current: Effect.map(base.current, augmentAtumModelManifest),
        refresh: Effect.map(base.refresh, augmentAtumModelManifest),
        forceRefresh: Effect.map(base.forceRefresh, augmentAtumModelManifest),
        refreshOnDemand: Effect.map(base.refreshOnDemand, augmentAtumModelManifest),
      }),
    ),
  ).pipe(Layer.provide(baseLayer));

export const layerAtumModelCatalog = Layer.effect(
  ModelCatalog.ModelCatalog,
  Effect.gen(function* () {
    const manifest = yield* ModelManifest.ModelManifest;
    return ModelCatalog.ModelCatalog.of({
      current: Effect.fn("ModelCatalog.atum.current")(function* (driverKind: ProviderDriverKind) {
        const data = yield* manifest.current;
        const nowMs = yield* Clock.currentTimeMillis;
        return ModelManifest.resolveProviderCatalog(data, driverKind, nowMs) ?? undefined;
      }),
      bundled: (driverKind) =>
        ModelManifest.resolveProviderCatalog(ATUM_BUNDLED_MODEL_MANIFEST, driverKind) ?? undefined,
      refreshInBackground: manifest.refreshInBackground,
    });
  }),
);
