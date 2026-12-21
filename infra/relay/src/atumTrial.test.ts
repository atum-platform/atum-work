import { expect, it } from "@effect/vitest";
import { DEFAULT_SERVER_SETTINGS } from "@t3tools/contracts/settings";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import { selectedPlanetscaleDatabase } from "./db.ts";
import { RelayObservability } from "./observability.ts";

it.effect("trial omits Axiom before evaluating any provider or stack resource", () =>
  Effect.gen(function* () {
    const load = RelayObservability.pipe(
      Effect.provide(
        ConfigProvider.layer(ConfigProvider.fromUnknown({ ATUM_CONNECT_TRIAL: "true" })),
      ),
    );
    // Missing services deliberately fail at runtime if trial mode ever evaluates a resource.
    const observability = yield* load as Effect.Effect<unknown, unknown>;
    expect(observability).toBeNull();
    expect(DEFAULT_SERVER_SETTINGS.requireConnectDeviceApproval).toBe(true);
  }),
);

it.effect("keeps PlanetScale resources out of default and external relay stacks", () =>
  Effect.gen(function* () {
    for (const config of [{}, { RELAY_DATABASE_PROVIDER: "external" }]) {
      // No Alchemy stack or provider exists here. Evaluating a paid resource would fail.
      const selected = selectedPlanetscaleDatabase.pipe(
        Effect.provide(ConfigProvider.layer(ConfigProvider.fromUnknown(config))),
      );
      expect(yield* selected as Effect.Effect<unknown, unknown>).toBeUndefined();
    }
  }),
);
