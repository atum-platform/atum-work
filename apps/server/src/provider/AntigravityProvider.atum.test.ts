import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  AntigravitySettings,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSetupError,
} from "@t3tools/contracts";
import type * as AcpSessionRuntime from "@t3tools/provider-acp/server/AcpSessionRuntime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import type * as EffectAcpErrors from "effect-acp/errors";
import type * as EffectAcpSchema from "effect-acp/compat";

import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as BackgroundPolicy from "../background/BackgroundPolicy.ts";
import * as HostPowerMonitor from "../background/HostPowerMonitor.ts";
import * as ServerConfig from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { buildAntigravityModelsFromSession } from "./AntigravityProvider.ts";
import {
  makeAtumAntigravityProvider,
  mergeAntigravityModels,
} from "./Drivers/AtumAntigravityAcpSupport.ts";
import * as ProviderHostLive from "./ProviderHostLive.ts";

const decodeSettings = Schema.decodeSync(AntigravitySettings);
const instanceId = ProviderInstanceId.make("antigravity-atum-test");
const driver = ProviderDriverKind.make("antigravity");

const initializeResult = {
  protocolVersion: 1,
  agentCapabilities: {
    loadSession: true,
    promptCapabilities: { image: true, audio: true, embeddedContext: true },
    sessionCapabilities: { list: {}, resume: {} },
  },
  authMethods: [{ id: "oauth-personal", name: "Log in with Google" }],
  agentInfo: {
    name: "antigravity-acp",
    title: "Google Antigravity",
    version: "1.5.12",
  },
} satisfies EffectAcpSchema.InitializeResponse;

const modelOptions = [
  { value: "gemini-3.8-flash-high", name: "Gemini 3.8 Flash (High)" },
  { value: "gemini-3.8-flash-medium", name: "Gemini 3.8 Flash (Medium)" },
  { value: "gemini-3.8-flash-low", name: "Gemini 3.8 Flash (Low)" },
  { value: "gemini-3.7-flash-high", name: "Gemini 3.7 Flash (High)" },
  { value: "gemini-3.7-flash-medium", name: "Gemini 3.7 Flash (Medium)" },
  { value: "gemini-3.7-flash-low", name: "Gemini 3.7 Flash (Low)" },
  { value: "gemini-3.6-flash-high", name: "Gemini 3.6 Flash (High)" },
  { value: "gemini-3.6-flash-medium", name: "Gemini 3.6 Flash (Medium)" },
  { value: "gemini-3.6-flash-low", name: "Gemini 3.6 Flash (Low)" },
  { value: "gemini-pro-agent", name: "Gemini 3.1 Pro (High)" },
  { value: "gemini-3.1-pro-low", name: "Gemini 3.1 Pro (Low)" },
];

const modelConfig = {
  id: "model",
  name: "Model",
  category: "model",
  type: "select",
  currentValue: "gemini-3.7-flash-high",
  options: modelOptions,
} satisfies EffectAcpSchema.SessionConfigOption;

const sessionSetupResult = {
  sessionId: "session-1",
  models: {
    currentModelId: "gemini-3.7-flash-high",
    availableModels: modelOptions.map((option) => ({ modelId: option.value, name: option.name })),
  },
  configOptions: [
    modelConfig,
    {
      id: "mode",
      name: "Session Mode",
      category: "mode",
      type: "select",
      currentValue: "default",
      options: [
        { value: "default", name: "Default" },
        { value: "yolo", name: "YOLO" },
      ],
    },
  ],
} satisfies EffectAcpSchema.NewSessionResponse;

const started = {
  sessionId: "session-1",
  initializeResult,
  sessionSetupResult,
  modelConfigId: "model",
} satisfies AcpSessionRuntime.AcpSessionRuntimeStartResult;

const layerTest = ProviderHostLive.layer.pipe(
  Layer.provideMerge(
    BackgroundPolicy.layer.pipe(
      Layer.provide(Layer.effect(HostPowerMonitor.HostPowerMonitor, HostPowerMonitor.make())),
    ),
  ),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(ServerSecretStore.layer),
  Layer.provide(
    ServerConfig.layerTest(process.cwd(), { prefix: "t3-antigravity-provider-atum-test-" }).pipe(
      Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
    ),
  ),
);

type ProbeError = EffectAcpErrors.AcpError | ProviderSetupError;

const makeHarness = Effect.fn("makeAntigravityProviderAtumHarness")(function* () {
  const initialProbe = yield* Deferred.make<EffectAcpSchema.InitializeResponse, ProbeError>();
  const probe = yield* Ref.make<Effect.Effect<EffectAcpSchema.InitializeResponse, ProbeError>>(
    Deferred.await(initialProbe),
  );
  const provider = yield* makeAtumAntigravityProvider(
    decodeSettings({ enabled: true, customModels: ["do-not-seed-me"] }),
    {
      stampIdentity: (snapshot) => Effect.succeed({ ...snapshot, instanceId, driver }),
      usageAccess: Effect.succeed(true),
      rememberRuntimeModes: () => Effect.void,
      probe: Ref.get(probe).pipe(Effect.flatten),
      supportsTextGeneration: Effect.succeed(true),
    },
  );
  const initialUpdate = yield* Stream.toPull(
    provider.snapshot.streamChanges.pipe(
      Stream.filter((snapshot) => snapshot.installed || snapshot.status === "error"),
    ),
  );
  const initialize = Deferred.succeed(initialProbe, initializeResult).pipe(
    Effect.andThen(initialUpdate),
    Effect.asVoid,
  );
  return { provider, probe, initialProbe, initialUpdate, initialize };
});

it.layer(layerTest)("Antigravity provider snapshots (Atum)", (it) => {
  const ownModelOnly = (value: string, name: string) =>
    [{ ...modelConfig, currentValue: value, options: [{ value, name }] }] as const;

  it.effect("keeps the full model list when a thread session reports only its own model", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      const full = (yield* harness.provider.snapshot.getSnapshot).models;
      expect(full).toHaveLength(modelOptions.length);

      yield* harness.provider.onConfigOptionsUpdated(
        ownModelOnly("gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"),
        "/workspace",
      );
      const afterSwitch = (yield* harness.provider.snapshot.getSnapshot).models;
      expect(afterSwitch.map((model) => model.slug)).toEqual(full.map((model) => model.slug));
      expect(afterSwitch.filter((model) => model.isDefault).map((model) => model.slug)).toEqual(
        full.filter((model) => model.isDefault).map((model) => model.slug),
      );

      yield* harness.provider.onSessionStarted(
        {
          ...started,
          sessionSetupResult: {
            sessionId: "session-2",
            configOptions: ownModelOnly("gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"),
          },
        },
        "/workspace",
      );
      expect((yield* harness.provider.snapshot.getSnapshot).models).toHaveLength(
        modelOptions.length,
      );
    }),
  );

  it.effect("still lets the catalog probe replace the list, so a removed model goes away", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.onConfigOptionsUpdated(
        ownModelOnly("gemini-3.8-flash-high", "Gemini 3.8 Flash (High)"),
      );
      expect((yield* harness.provider.snapshot.getSnapshot).models.map((m) => m.slug)).toEqual([
        "gemini-3.8-flash-high",
      ]);
    }),
  );

  it("merges a thread's view without dropping models or moving the default", () => {
    const known = buildAntigravityModelsFromSession({ configOptions: [modelConfig] });
    const view = buildAntigravityModelsFromSession({
      configOptions: [
        {
          ...modelConfig,
          currentValue: "brand-new",
          options: [{ value: "brand-new", name: "Brand New" }],
        },
      ],
    });
    const merged = mergeAntigravityModels(known, view);
    expect(merged.map((model) => model.slug)).toEqual([...known.map((m) => m.slug), "brand-new"]);
    expect(merged.filter((model) => model.isDefault).map((model) => model.slug)).toEqual([
      "gemini-3.7-flash-high",
    ]);
    expect(mergeAntigravityModels([], view)).toEqual(view);
  });

  it.effect("does not guess a version before a custom launcher's first handshake", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* Deferred.succeed(harness.initialProbe, {
        ...initializeResult,
        agentInfo: { ...initializeResult.agentInfo, version: "unknown" },
      });
      yield* harness.initialUpdate;
      expect((yield* harness.provider.snapshot.getSnapshot).version).toBeNull();
    }),
  );

  it.effect("does not replace a handshake version with an unknown custom-launcher probe", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted({
        ...started,
        initializeResult: {
          ...initializeResult,
          agentInfo: { ...initializeResult.agentInfo, version: "1.5.13" },
        },
      });
      yield* Ref.set(
        harness.probe,
        Effect.succeed({
          ...initializeResult,
          agentInfo: { ...initializeResult.agentInfo, version: "unknown" },
        }),
      );
      expect((yield* harness.provider.snapshot.refresh).version).toBe("1.5.13");
    }),
  );

  it.effect("replaces one account's catalog instead of combining accounts", () =>
    Effect.gen(function* () {
      const harness = yield* makeHarness();
      yield* harness.initialize;
      yield* harness.provider.onSessionStarted(started);
      yield* harness.provider.onSignedOut;
      yield* harness.provider.onSessionStarted({
        ...started,
        sessionSetupResult: {
          sessionId: "new-account-session",
          configOptions: [
            { ...modelConfig, currentValue: "gemini-pro-agent", options: [modelOptions[9]!] },
          ],
        },
      });
      expect(
        (yield* harness.provider.snapshot.getSnapshot).models.map((model) => model.slug),
      ).toEqual(["gemini-pro-agent"]);
    }),
  );
});
