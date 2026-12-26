import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  type ManagedPolicyDocument,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import { createModelSelection } from "@t3tools/shared/model";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as CompanyMode from "./atum/company/companyMode.ts";
import { loadCompanyProfileAndMode } from "./atum/company/companyProfile.ts";
import { wrapServerSettingsForCompanyMode } from "./atum/company/companyServerSettingsWrapper.ts";
import * as ServerSecretStore from "./auth/ServerSecretStore.ts";
import * as ServerConfig from "./config.ts";
import * as SqlitePersistence from "./persistence/Sqlite.ts";
import * as ManagedPolicy from "./policy/ManagedPolicy.ts";
import * as ServerSettingsModule from "./serverSettings.ts";

const layerServerSettings = (policy?: ManagedPolicyDocument) =>
  ServerSettingsModule.layer.pipe(
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ManagedPolicy.layerTest(policy)),
    Layer.provideMerge(Layer.fresh(SqlitePersistence.layerMemory)),
    Layer.provideMerge(
      Layer.fresh(
        ServerConfig.layerTest(process.cwd(), {
          prefix: "t3code-server-settings-atum-test-",
        }),
      ),
    ),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))("server settings (Atum)", (it) => {
  it.effect("vets the final provider mutation under the company policy before saving", () =>
    Effect.gen(function* () {
      const driver = ProviderDriverKind.make("acpRegistry");
      const { active, policy } = yield* loadCompanyProfileAndMode(
        {
          companyId: "company",
          designationId: "designation",
          designationEpoch: 1,
          homeId: "home",
          workspaceRoot: process.cwd(),
          launchCommandPath: "/opt/atum/bin/hermes-acp",
          launchCommandArgs: [],
          launchEnvironment: {},
          profileJson: JSON.stringify({
            schemaVersion: 1,
            organization: "Acme Corp",
            limits: {
              maxRuntimeMode: "approval-required",
              webhookTasks: false,
              browserCookieImport: false,
              previewTunnel: false,
              providers: { allowedDrivers: [driver] },
            },
          }),
        },
        { systemPolicyOverride: { source: "none", document: undefined } },
      );
      const settings = wrapServerSettingsForCompanyMode(
        ServerSettingsModule.layer.pipe(Layer.provide(ServerSecretStore.layer)),
      ).pipe(
        Layer.provide(CompanyMode.layerActive(active)),
        Layer.provide(Layer.succeed(ManagedPolicy.ManagedPolicy, policy)),
        Layer.provide(SqlitePersistence.layerMemory),
        Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "atum-company-settings-" })),
      );
      yield* Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        const result = yield* service
          .updateProviderInstance(
            {
              operation: "create",
              instanceId: ProviderInstanceId.make("second"),
              instance: { driver, enabled: true },
            },
            { providerInstances: {} },
          )
          .pipe(Effect.result);
        assert.equal(result._tag, "Failure");
        if (result._tag === "Failure")
          assert.equal(result.failure.operation, "write-managed-setting");
        const updated = yield* service.updateSettings({ autoUpdateProviders: false });
        assert.deepEqual(Object.keys(updated.providerInstances), ["atum-managed"]);
      }).pipe(Effect.provide(settings));
    }),
  );

  it.effect("reloads Atum model preferences and the saved route after service restart", () =>
    Effect.gen(function* () {
      const provider = ProviderInstanceId.make("atum-managed");
      const luna = "atum-managed:nguyet-thuc";
      const terra = "atum-managed:nhat-thuc";
      const opus = "atum-managed:opus";
      const defaultModelSelection = createModelSelection(provider, luna);
      const settingsLayer = ServerSettingsModule.layer.pipe(
        Layer.provide(ServerSecretStore.layer),
        Layer.provide(ManagedPolicy.layerTest()),
      );
      yield* Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        yield* service.updateSettings({
          defaultModelSelection,
          setModelFavorites: [{ provider, model: opus, favorite: true }],
          setModelsHidden: [{ provider, model: terra, hidden: true }],
          setProviderModelOrder: { provider, modelOrder: [opus, luna, terra] },
        });
      }).pipe(Effect.provide(Layer.fresh(settingsLayer)));
      const saved = yield* Effect.gen(function* () {
        const service = yield* ServerSettingsModule.ServerSettingsService;
        return yield* service.getSettings;
      }).pipe(Effect.provide(Layer.fresh(settingsLayer)));
      assert.deepEqual(saved.defaultModelSelection, defaultModelSelection);
      assert.deepEqual(saved.favorites, [{ provider, model: opus }]);
      assert.deepEqual(saved.providerModelPreferences?.[provider], {
        hiddenModels: [terra],
        modelOrder: [opus, luna, terra],
      });
    }).pipe(
      Effect.provide(
        Layer.merge(
          SqlitePersistence.layerMemory,
          ServerConfig.layerTest(process.cwd(), { prefix: "t3code-atum-model-prefs-" }),
        ),
      ),
    ),
  );

  it.effect("serializes concurrent model preference edits without cancelling duplicate adds", () =>
    Effect.gen(function* () {
      const service = yield* ServerSettingsModule.ServerSettingsService;
      const provider = ProviderInstanceId.make("codex_work");
      yield* Effect.all(
        [
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "sol", favorite: true }],
          }),
          service.updateSettings({
            setModelFavorites: [{ provider, model: "luna", favorite: true }],
          }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "astra", hidden: true }] }),
          service.updateSettings({ setModelsHidden: [{ provider, model: "luna", hidden: true }] }),
          service.updateSettings({
            setProviderModelOrder: { provider, modelOrder: ["luna", "sol"] },
          }),
        ],
        { concurrency: "unbounded" },
      );
      const settings = yield* service.getSettings;
      assert.deepEqual(settings.favorites?.map((entry) => entry.model).sort(), ["luna", "sol"]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.hiddenModels.toSorted(), [
        "astra",
        "luna",
      ]);
      assert.deepEqual(settings.providerModelPreferences?.[provider]?.modelOrder, ["luna", "sol"]);
    }).pipe(Effect.provide(layerServerSettings())),
  );
});
