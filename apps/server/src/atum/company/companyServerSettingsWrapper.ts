import type { ServerSettings } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "../../serverSettings.ts";
import { getActiveCompanyMode } from "./companyMode.ts";
import {
  applyCompanyLaunchSettingsOverlay,
  vetCompanyProviderSettingsWrite,
} from "./companyLaunchGuard.ts";

export const wrapServerSettingsForCompanyMode = <E, R>(
  baseLayer: Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R>,
): Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R | ManagedPolicy.ManagedPolicy> =>
  Layer.unwrap(
    Effect.gen(function* () {
      const active = yield* getActiveCompanyMode;
      if (active === null) return baseLayer;

      // Vet the normalized candidate under the settings write lock, after both the patch and
      // provider mutation have been applied. A preflight read can disagree with the saved value.
      const guarded = baseLayer.pipe(
        Layer.updateService(ManagedPolicy.ManagedPolicy, (policy) => ({
          ...policy,
          providers: {
            ...policy.providers,
            vetWrite: (current, next) => {
              const vetted = policy.providers.vetWrite(current, next);
              if (vetted._tag !== "Allowed") return vetted;
              const company = vetCompanyProviderSettingsWrite(
                current,
                vetted.settings,
                active.trustedLaunch,
              );
              return company.ok ? vetted : { _tag: "Locked", path: "providerInstances" };
            },
          },
        })),
      );

      // Keep the trusted launch overlay out of the persisted settings.
      const overlay = (settings: ServerSettings) =>
        applyCompanyLaunchSettingsOverlay(settings, active.trustedLaunch);
      return Layer.effect(
        ServerSettingsModule.ServerSettingsService,
        Effect.map(ServerSettingsModule.ServerSettingsService, (base) =>
          ServerSettingsModule.ServerSettingsService.of({
            ...base,
            getSettings: Effect.map(base.getSettings, overlay),
            updateSettings: Effect.fn("ServerSettingsService.companyUpdateSettings")(
              (...args: Parameters<typeof base.updateSettings>) =>
                Effect.map(base.updateSettings(...args), overlay),
            ),
            updateProviderInstance: Effect.fn(
              "ServerSettingsService.companyUpdateProviderInstance",
            )((...args: Parameters<typeof base.updateProviderInstance>) =>
              Effect.map(base.updateProviderInstance(...args), overlay),
            ),
            updateProjectMcpServer: Effect.fn(
              "ServerSettingsService.companyUpdateProjectMcpServer",
            )((...args: Parameters<typeof base.updateProjectMcpServer>) =>
              Effect.map(base.updateProjectMcpServer(...args), overlay),
            ),
            withSettingsSnapshot: Effect.fn("ServerSettingsService.companyWithSettingsSnapshot")(
              function* (use) {
                return yield* base.withSettingsSnapshot((settings) => use(overlay(settings)));
              },
            ),
            streamChanges: Stream.map(base.streamChanges, overlay),
            subscribeChanges: Effect.map(base.subscribeChanges, (stream) =>
              Stream.map(stream, overlay),
            ),
          }),
        ),
      ).pipe(Layer.provide(guarded));
    }),
  );
