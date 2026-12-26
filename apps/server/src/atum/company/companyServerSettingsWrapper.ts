import { type ServerSettings, ServerSettingsError } from "@t3tools/contracts";
import { applyServerSettingsPatch } from "@t3tools/shared/serverSettings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ServerConfig from "../../config.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import { getActiveCompanyMode } from "./companyMode.ts";
import {
  applyCompanyLaunchSettingsOverlay,
  vetCompanyProviderSettingsWrite,
} from "./companyLaunchGuard.ts";

/**
 * Wrap `ServerSettingsService` in `server.ts` so company mode applies the trusted `atum-managed`
 * launch overlay and vets provider-instance mutations without modifying upstream `serverSettings.ts`.
 */
export const wrapServerSettingsForCompanyMode = <E, R>(
  baseLayer: Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R>,
): Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R | ServerConfig.ServerConfig> =>
  Layer.effect(
    ServerSettingsModule.ServerSettingsService,
    Effect.gen(function* () {
      const base = yield* ServerSettingsModule.ServerSettingsService;
      const companyModeActive = yield* getActiveCompanyMode;
      if (companyModeActive === null) {
        return base;
      }
      const { settingsPath } = yield* ServerConfig.ServerConfig;
      const trustedLaunch = companyModeActive.trustedLaunch;
      const overlay = (settings: ServerSettings) =>
        applyCompanyLaunchSettingsOverlay(settings, trustedLaunch);

      const vetCandidate = (current: ServerSettings, candidate: ServerSettings) => {
        const result = vetCompanyProviderSettingsWrite(current, candidate, trustedLaunch);
        if (!result.ok) {
          return Effect.fail(
            new ServerSettingsError({
              settingsPath,
              operation: "write-managed-setting",
              managedSetting: "providerInstances",
              managedBy: base.managedPolicy?.organization,
              cause: result.reason,
            }),
          );
        }
        return Effect.void;
      };

      const updateSettings = Effect.fn("ServerSettingsService.companyUpdateSettings")(function* (
        patch: Parameters<typeof base.updateSettings>[0],
      ) {
        const current = yield* base.getSettings;
        const candidate = applyServerSettingsPatch(current, patch);
        yield* vetCandidate(current, candidate);
        return overlay(yield* base.updateSettings(patch));
      });

      const updateProviderInstance = Effect.fn(
        "ServerSettingsService.companyUpdateProviderInstance",
      )(function* (
        mutation: Parameters<typeof base.updateProviderInstance>[0],
        patch?: Parameters<typeof base.updateProviderInstance>[1],
      ) {
        const current = yield* base.getSettings;
        const mutated = ServerSettingsModule.applyProviderInstanceMutation(current, mutation);
        const candidate = patch === undefined ? mutated : applyServerSettingsPatch(mutated, patch);
        yield* vetCandidate(current, candidate);
        return overlay(yield* base.updateProviderInstance(mutation, patch));
      });

      const updateProjectMcpServer = Effect.fn(
        "ServerSettingsService.companyUpdateProjectMcpServer",
      )(function* (
        projectId: Parameters<typeof base.updateProjectMcpServer>[0],
        name: Parameters<typeof base.updateProjectMcpServer>[1],
        server: Parameters<typeof base.updateProjectMcpServer>[2],
      ) {
        return overlay(yield* base.updateProjectMcpServer(projectId, name, server));
      });

      const withSettingsSnapshot: typeof base.withSettingsSnapshot = Effect.fn(
        "ServerSettingsService.companyWithSettingsSnapshot",
      )(function* (use) {
        return yield* base.withSettingsSnapshot((settings) => use(overlay(settings)));
      });

      return ServerSettingsModule.ServerSettingsService.of({
        ...base,
        getSettings: base.getSettings.pipe(Effect.map(overlay)),
        updateSettings,
        updateProviderInstance,
        updateProjectMcpServer,
        withSettingsSnapshot,
        streamChanges: Stream.map(base.streamChanges, overlay),
        subscribeChanges: base.subscribeChanges.pipe(
          Effect.map((stream) => Stream.map(stream, overlay)),
        ),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
