import type { ProviderInstanceId, ServerProvider } from "@t3tools/contracts";
import type { ServerProviderFreshness } from "@t3tools/shared/workRpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

export type AtumServerProvider = ServerProvider & {
  readonly freshness?: ServerProviderFreshness | undefined;
};

export function readProviderFreshnessMap(
  providers: ReadonlyArray<ServerProvider>,
): Record<ProviderInstanceId, ServerProviderFreshness> {
  const result: Record<string, ServerProviderFreshness> = {};
  for (const provider of providers) {
    const freshness = (provider as AtumServerProvider).freshness;
    if (freshness === "cached" || freshness === "live") {
      result[provider.instanceId] = freshness;
    }
  }
  return result as Record<ProviderInstanceId, ServerProviderFreshness>;
}

import * as ServerConfig from "../config.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  readProviderStatusCache,
  resolveProviderStatusCachePath,
} from "../provider/providerStatusCache.ts";

/**
 * Wraps `ProviderRegistry` so disk-hydrated boot snapshots carry `freshness: "cached"` and
 * flip to `freshness: "live"` once a live probe updates `checkedAt` or `refresh` completes.
 * Disk cache files stay 100% upstream-compatible without persisting `freshness`.
 */
export const wrapProviderRegistryFreshness = <E, R>(
  baseLayer: Layer.Layer<ProviderRegistry.ProviderRegistry, E, R>,
) =>
  Layer.effect(
    ProviderRegistry.ProviderRegistry,
    Effect.gen(function* () {
      const base = yield* ProviderRegistry.ProviderRegistry;
      const config = yield* ServerConfig.ServerConfig;
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;

      // Record initial disk-cached checkedAt per instanceId so matching boot snapshots read as "cached".
      const initialProviders = yield* base.getProviders;
      const cachedCheckedAtByInstance = new Map<ProviderInstanceId, string>();
      const liveInstances = new Set<ProviderInstanceId>();

      for (const provider of initialProviders) {
        const cachePath = yield* resolveProviderStatusCachePath({
          cacheDir: config.providerStatusCacheDir,
          instanceId: provider.instanceId,
        }).pipe(Effect.provideService(Path.Path, path));
        const cached = yield* readProviderStatusCache(cachePath).pipe(
          Effect.provideService(FileSystem.FileSystem, fileSystem),
          Effect.orElseSucceed(() => undefined),
        );
        if (cached !== undefined && cached.checkedAt === provider.checkedAt) {
          cachedCheckedAtByInstance.set(provider.instanceId, cached.checkedAt);
        }
      }

      const tagProvider = (provider: ServerProvider): ServerProvider => {
        if (liveInstances.has(provider.instanceId)) {
          return { ...provider, freshness: "live" } as AtumServerProvider;
        }
        const cachedCheckedAt = cachedCheckedAtByInstance.get(provider.instanceId);
        if (cachedCheckedAt !== undefined && provider.checkedAt === cachedCheckedAt) {
          return { ...provider, freshness: "cached" } as AtumServerProvider;
        }
        if (cachedCheckedAt !== undefined && provider.checkedAt !== cachedCheckedAt) {
          cachedCheckedAtByInstance.delete(provider.instanceId);
          liveInstances.add(provider.instanceId);
          return { ...provider, freshness: "live" } as AtumServerProvider;
        }
        return provider;
      };

      const markLive = (providers: ReadonlyArray<ServerProvider>): ReadonlyArray<ServerProvider> =>
        providers.map((provider) => {
          cachedCheckedAtByInstance.delete(provider.instanceId);
          liveInstances.add(provider.instanceId);
          return { ...provider, freshness: "live" } as AtumServerProvider;
        });

      return ProviderRegistry.ProviderRegistry.of({
        ...base,
        getProviders: base.getProviders.pipe(Effect.map((providers) => providers.map(tagProvider))),
        refresh: Effect.fn("ProviderRegistry.ProviderRegistry.refresh")((targetProvider) =>
          base.refresh(targetProvider).pipe(
            Effect.map((providers) =>
              targetProvider === undefined
                ? markLive(providers)
                : providers.map((provider) => {
                    if (provider.driver === targetProvider) {
                      cachedCheckedAtByInstance.delete(provider.instanceId);
                      liveInstances.add(provider.instanceId);
                      return { ...provider, freshness: "live" } as AtumServerProvider;
                    }
                    return tagProvider(provider);
                  }),
            ),
          ),
        ),
        refreshInstance: Effect.fn("ProviderRegistry.ProviderRegistry.refreshInstance")(
          (instanceId) =>
            base.refreshInstance(instanceId).pipe(
              Effect.map((providers) =>
                providers.map((provider) => {
                  if (provider.instanceId === instanceId) {
                    cachedCheckedAtByInstance.delete(provider.instanceId);
                    liveInstances.add(provider.instanceId);
                    return { ...provider, freshness: "live" } as AtumServerProvider;
                  }
                  return tagProvider(provider);
                }),
              ),
            ),
        ),
        streamChanges: base.streamChanges.pipe(
          Stream.map((providers) => providers.map(tagProvider)),
        ),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
