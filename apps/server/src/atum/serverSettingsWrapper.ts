import * as Layer from "effect/Layer";

import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import type * as ServerSettingsModule from "../serverSettings.ts";

/**
 * Applies Atum's live server settings defaults (notably `requireConnectDeviceApproval: true`
 * when not explicitly overridden in `settings.json` or managed policy) while keeping upstream
 * `packages/contracts/src/settings.ts` and `apps/server/src/cloud/CloudLink.test.ts` defaults intact.
 */
export const wrapServerSettingsForAtum = <E, R>(
  baseLayer: Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R>,
): Layer.Layer<ServerSettingsModule.ServerSettingsService, E, R | ManagedPolicy.ManagedPolicy> =>
  baseLayer.pipe(
    Layer.updateService(ManagedPolicy.ManagedPolicy, (policy) => ({
      ...policy,
      settings: {
        ...policy.settings,
        defaults: {
          ...policy.settings.defaults,
          requireConnectDeviceApproval: true,
        },
        withDefaults: (raw) => {
          const base = policy.settings.withDefaults(raw);
          return typeof base === "object" && base !== null
            ? { requireConnectDeviceApproval: true, ...base }
            : base;
        },
      },
    })),
  );
