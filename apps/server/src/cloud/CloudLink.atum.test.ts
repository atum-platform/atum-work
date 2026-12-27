import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { wrapServerSettingsForAtum } from "../atum/serverSettingsWrapper.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";

it.effect(
  "Atum server settings wrapper defaults requireConnectDeviceApproval to true while preserving explicit false",
  () =>
    Effect.gen(function* () {
      const settings = yield* ServerSettings.ServerSettingsService;
      yield* settings.start;
      const initial = yield* settings.getSettings;
      assert.isTrue(initial.requireConnectDeviceApproval);

      const updated = yield* settings.updateSettings({ requireConnectDeviceApproval: false });
      assert.isFalse(updated.requireConnectDeviceApproval);

      const after = yield* settings.getSettings;
      assert.isFalse(after.requireConnectDeviceApproval);
    }).pipe(
      Effect.provide(
        wrapServerSettingsForAtum(
          ServerSettings.layer.pipe(Layer.provide(ServerSecretStore.layer)),
        ).pipe(
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "atum-cloud-link-" })),
          Layer.provide(NodeCrypto.layer),
          Layer.provide(NodeServices.layer),
        ),
      ),
    ),
);
