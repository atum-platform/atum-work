import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as AnalyticsService from "./AnalyticsService.ts";

/**
 * Defaults `T3CODE_TELEMETRY_ENABLED=0` for Atum Work server startups unless the caller explicitly
 * opts in via environment or config, allowing upstream `AnalyticsService.ts` to stay unmodified.
 */
export const layerAtumAnalytics = Layer.unwrap(
  Effect.gen(function* () {
    const env = yield* HostProcess.Environment;
    const provider = yield* ConfigProvider.ConfigProvider;
    const optOutFallback = ConfigProvider.fromEnv({ env: { T3CODE_TELEMETRY_ENABLED: "0" } });
    const nextEnv =
      env.T3CODE_TELEMETRY_ENABLED === undefined ? { ...env, T3CODE_TELEMETRY_ENABLED: "0" } : env;
    return AnalyticsService.layer.pipe(
      Layer.provide(Layer.succeed(HostProcess.Environment, nextEnv)),
      Layer.provide(ConfigProvider.layer(ConfigProvider.orElse(provider, optOutFallback))),
    );
  }),
);
