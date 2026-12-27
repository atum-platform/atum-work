import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import { isCompanyAllowedInstance } from "./companyLaunchGuard.ts";
import { getActiveCompanyMode } from "./companyMode.ts";

/**
 * Wraps `ProviderAdapterRegistryV2` so company-mode deployments only expose and resolve
 * company-allowed provider instances (`atum-managed` / `acpRegistry`) without modifying upstream
 * `ProviderAdapterRegistry.ts`.
 */
export const wrapProviderAdapterRegistryForCompanyMode = <E, R>(
  baseLayer: Layer.Layer<ProviderAdapterRegistry.ProviderAdapterRegistryV2, E, R>,
) =>
  Layer.effect(
    ProviderAdapterRegistry.ProviderAdapterRegistryV2,
    Effect.gen(function* () {
      const base = yield* ProviderAdapterRegistry.ProviderAdapterRegistryV2;
      const companyModeActive = yield* getActiveCompanyMode;
      if (companyModeActive === null) return base;

      return ProviderAdapterRegistry.ProviderAdapterRegistryV2.of({
        ...base,
        get: Effect.fn("ProviderAdapterRegistryV2.company.get")(function* (instanceId) {
          if (!isCompanyAllowedInstance(companyModeActive, instanceId)) {
            return yield* new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
              instanceId,
            });
          }
          const adapter = yield* base.get(instanceId);
          if (!isCompanyAllowedInstance(companyModeActive, instanceId, adapter.driver)) {
            return yield* new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
              instanceId,
            });
          }
          return adapter;
        }),
        list: Effect.fn("ProviderAdapterRegistryV2.company.list")(function* () {
          const all = yield* base.list();
          const allowed: Array<(typeof all)[number]> = [];
          for (const instanceId of all) {
            if (!isCompanyAllowedInstance(companyModeActive, instanceId)) continue;
            if (base.getMetadata) {
              const meta = yield* base.getMetadata(instanceId).pipe(Effect.option);
              if (
                meta._tag === "None" ||
                !isCompanyAllowedInstance(companyModeActive, instanceId, meta.value.driver)
              ) {
                continue;
              }
            } else {
              const adapter = yield* base.get(instanceId).pipe(Effect.option);
              if (
                adapter._tag === "None" ||
                !isCompanyAllowedInstance(companyModeActive, instanceId, adapter.value.driver)
              )
                continue;
            }
            allowed.push(instanceId);
          }
          return allowed;
        }),
        ...(base.getMetadata
          ? {
              getMetadata: Effect.fn("ProviderAdapterRegistryV2.company.getMetadata")(
                function* (instanceId) {
                  if (!isCompanyAllowedInstance(companyModeActive, instanceId)) {
                    return yield* new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                      instanceId,
                    });
                  }
                  const meta = yield* base.getMetadata!(instanceId);
                  if (!isCompanyAllowedInstance(companyModeActive, instanceId, meta.driver)) {
                    return yield* new ProviderAdapterRegistry.ProviderAdapterRegistryLookupError({
                      instanceId,
                    });
                  }
                  return meta;
                },
              ),
            }
          : {}),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
