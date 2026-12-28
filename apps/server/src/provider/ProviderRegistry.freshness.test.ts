import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import { ProviderDriverKind, ProviderInstanceId, type ServerProvider } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as PubSub from "effect/PubSub";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Stream from "effect/Stream";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import { makeManualOnlyProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";

import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as ModelManifest from "./ModelManifest.ts";
import * as ProviderInstanceRegistry from "./ProviderInstanceRegistry.ts";
import * as ProviderInstanceRegistryMutator from "./ProviderInstanceRegistryMutator.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import { wrapProviderRegistryFreshness } from "../atum/providerRegistryFreshnessWrapper.ts";
import {
  readProviderStatusCache,
  resolveProviderStatusCachePath,
  writeProviderStatusCache,
} from "./providerStatusCache.ts";

describe("ProviderRegistry boot freshness", () => {
  it.effect(
    "boots from providerStatusCache with freshness: 'cached' and switches to freshness: 'live' after background refresh",
    () =>
      Effect.gen(function* () {
        const driver = ProviderDriverKind.make("codex");
        const instanceId = ProviderInstanceId.make("codex");

        const cachedSnapshot: ServerProvider = {
          instanceId,
          driver,
          enabled: true,
          installed: true,
          version: "1.2.3",
          status: "ready",
          auth: { status: "authenticated" },
          checkedAt: "2026-12-06T00:00:00.000Z",
          models: [
            {
              slug: "gpt-5.4",
              name: "GPT-5.4",
              isCustom: false,
              capabilities: null,
            },
          ],
          slashCommands: [],
          skills: [],
        };

        const placeholderSnapshot: ServerProvider = {
          ...cachedSnapshot,
          installed: false,
          version: null,
          status: "warning",
          auth: { status: "unknown" },
          checkedAt: "2026-12-06T00:00:01.000Z",
          message: "Pending initial probe",
        };

        const liveSnapshot: ServerProvider = {
          ...cachedSnapshot,
          checkedAt: "2026-12-06T00:05:00.000Z",
          version: "1.2.4",
        };

        const awaitingRef = yield* Ref.make(true);
        const snapshotRef = yield* Ref.make<ServerProvider>(placeholderSnapshot);
        const changes = yield* PubSub.unbounded<ServerProvider>();

        const instance = {
          instanceId,
          driverKind: driver,
          enabled: true,
          displayName: "Codex",
          continuationIdentity: { driver, instanceId },
          snapshot: {
            getSnapshot: Ref.get(snapshotRef),
            isAwaitingFirstCheck: Ref.get(awaitingRef),
            refresh: Effect.gen(function* () {
              yield* Ref.set(awaitingRef, false);
              yield* Ref.set(snapshotRef, liveSnapshot);
              return liveSnapshot;
            }),
            streamChanges: Stream.fromPubSub(changes),
            resolveMaintenance: () =>
              Effect.succeed(
                makeManualOnlyProviderMaintenanceCapabilities({
                  provider: driver,
                  packageName: null,
                }),
              ),
            applyUsageLimits: () => Effect.void,
          },
          orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
          textGeneration: {} as ProviderInstance["textGeneration"],
        } as unknown as ProviderInstance;

        const configLayer = ServerConfig.layerTest(process.cwd(), {
          prefix: "t3-provider-freshness-test-",
        });
        const config = yield* ServerConfig.ServerConfig.pipe(
          Effect.provide(configLayer.pipe(Layer.provide(NodeServices.layer))),
        );

        const cachePath = yield* resolveProviderStatusCachePath({
          cacheDir: config.providerStatusCacheDir,
          instanceId,
        }).pipe(Effect.provide(NodeServices.layer));

        yield* writeProviderStatusCache({
          filePath: cachePath,
          provider: cachedSnapshot,
        }).pipe(Effect.provide(NodeServices.layer));

        const scope = yield* Scope.make();
        yield* Effect.addFinalizer(() => Scope.close(scope, Exit.void));

        const runtimeLayer = wrapProviderRegistryFreshness(ProviderRegistry.layer).pipe(
          Layer.provide(
            Layer.succeed(ProviderInstanceRegistry.ProviderInstanceRegistry, {
              getInstance: (requestedId) =>
                Effect.succeed(requestedId === instanceId ? instance : undefined),
              listInstances: Effect.succeed([instance]),
              listUnavailable: Effect.succeed([]),
              streamChanges: Stream.empty,
              subscribeChanges: Effect.flatMap(PubSub.unbounded<void>(), PubSub.subscribe),
            }),
          ),
          Layer.provide(
            Layer.mock(ProviderInstanceRegistryMutator.ProviderInstanceRegistryMutator)({
              rebuild: () => Effect.void,
              reloadSecrets: () => Effect.void,
              applySecret: () => Effect.succeed([]),
            }),
          ),
          Layer.provide(
            Layer.mock(ModelManifest.ModelManifest)({
              current: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
              refresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
              forceRefresh: Effect.succeed(ModelManifest.BUNDLED_MODEL_MANIFEST),
            }),
          ),
          Layer.provide(
            Layer.mock(ProviderLatestVersions.ProviderLatestVersions)({
              invalidate: () => Effect.void,
            }),
          ),
          Layer.provide(Layer.succeed(ServerConfig.ServerConfig, config)),
          Layer.provide(ServerSettings.layerTest()),
          Layer.provideMerge(NodeServices.layer),
        );

        const built = yield* Layer.build(runtimeLayer).pipe(Scope.provide(scope));

        yield* Effect.gen(function* () {
          const registry = yield* ProviderRegistry.ProviderRegistry;

          const readFreshness = (provider: unknown) =>
            (provider as { readonly freshness?: string } | undefined)?.freshness;

          // Immediately after boot, cached snapshot is served with freshness: "cached"
          const booted = yield* registry.getProviders;
          expect(booted).toHaveLength(1);
          expect(booted[0]?.status).toBe("ready");
          expect(booted[0]?.version).toBe("1.2.3");
          expect(readFreshness(booted[0])).toBe("cached");

          // After background refreshProviders completes, freshness transitions to "live"
          const refreshed = yield* registry.refresh();
          expect(refreshed).toHaveLength(1);
          expect(refreshed[0]?.version).toBe("1.2.4");
          expect(readFreshness(refreshed[0])).toBe("live");

          const afterRefresh = yield* registry.getProviders;
          expect(readFreshness(afterRefresh[0])).toBe("live");

          // Persisted disk cache strips freshness so on-disk format stays backward-compatible
          const persisted = yield* readProviderStatusCache(cachePath);
          expect(persisted?.version).toBe("1.2.4");
          expect(readFreshness(persisted)).toBeUndefined();
        }).pipe(Effect.provide(built));
      }).pipe(Effect.scoped),
  );
});
