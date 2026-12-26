import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as ConfigProvider from "effect/ConfigProvider";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpClient from "effect/http/HttpClient";
import * as HttpClientResponse from "effect/http/HttpClientResponse";

import * as ServerConfig from "../config.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as AnalyticsService from "./AnalyticsService.ts";
import { layerAtumAnalytics } from "./atumAnalytics.ts";

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("layerAtumAnalytics", (it) => {
  it.effect("disables telemetry by default when T3CODE_TELEMETRY_ENABLED is unset", () =>
    Effect.gen(function* () {
      const capturedPaths: Array<string> = [];
      const layerServerConfig = ServerConfig.ServerConfig.layerTest(process.cwd(), {
        prefix: "t3-atum-analytics-test-",
      });
      const layerHttpClient = Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make((request) => {
          capturedPaths.push(request.url);
          return Effect.succeed(
            HttpClientResponse.fromWeb(request, new Response(null, { status: 200 })),
          );
        }),
      );
      const layer = layerAtumAnalytics.pipe(
        Layer.provideMerge(layerServerConfig),
        Layer.provide(layerHttpClient),
        Layer.provide(ManagedPolicy.layerTest()),
        Layer.provide(Layer.succeed(HostProcess.Environment, {})),
        Layer.provide(
          ConfigProvider.layer(
            ConfigProvider.fromUnknown({
              T3CODE_TELEMETRY_KEY: "phc_test_key",
              T3CODE_TELEMETRY_HOST: "http://localhost",
            }),
          ),
        ),
      );

      yield* Effect.gen(function* () {
        const analytics = yield* AnalyticsService.AnalyticsService;
        yield* analytics.record("app_opened");
        yield* analytics.flush;
      }).pipe(Effect.provide(layer));

      assert.deepEqual(capturedPaths, []);
    }),
  );
});
