import * as NodeServices from "@effect/platform-node/NodeServices";
import { it } from "@effect/vitest";
import {
  DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  type ModelSelection,
  type ServerProvider,
} from "@t3tools/contracts";
import type { ProviderInstance } from "@t3tools/provider-core/server/driver";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";
import { expect } from "vite-plus/test";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as SourceControlProviderRegistry from "../sourceControl/SourceControlProviderRegistry.ts";
import { generateAtumThreadTitle, makeAtumTextGeneration } from "../atum/textGenerationWrapper.ts";
import * as TextGeneration from "./TextGeneration.ts";
import * as TextGenerators from "./TextGenerators.ts";

it.effect.each([
  { name: "no thread model", threadModel: undefined, expected: "atum/fast-model" },
  { name: "the thread model", threadModel: "atum/lead-model", expected: "atum/lead-model" },
])(
  "titles with an Atum model when OpenCode lists no Big Pickle and Codex is unregistered ($name)",
  ({ threadModel, expected }) =>
    Effect.gen(function* () {
      const opencode = ProviderInstanceId.make("opencode");
      const driver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: opencode,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: opencode },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: opencode,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            // Atum's catalog: no "opencode/big-pickle", and one model that cannot write text.
            models: [
              {
                slug: "atum/image-model",
                name: "Image",
                isCustom: false,
                supportsTextGeneration: false,
                capabilities: null,
              },
              { slug: "atum/fast-model", name: "Fast", isCustom: false, capabilities: null },
              { slug: "atum/lead-model", name: "Lead", isCustom: false, capabilities: null },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      } satisfies ProviderInstance;
      const service = yield* makeAtumTextGeneration.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([instance]),
              getInstance: (id) => Effect.succeed(id === opencode ? instance : undefined),
            }),
            // Atum builds configure the OpenCode instance that serves their models.
            ServerSettings.layerTest({
              providerInstances: { [opencode]: { driver, enabled: true } },
            }),
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* generateAtumThreadTitle(service, {
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        // The default title model: a Codex model in a build that registers no Codex instance.
        modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-6-luna" },
        ...(threadModel === undefined
          ? {}
          : { threadModelSelection: { instanceId: opencode, model: threadModel } }),
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([{ instanceId: opencode, model: expected }]);
    }),
);

it.effect(
  "falls back from settings-resolved opencode/big-pickle when OpenCode only serves Atum models",
  () =>
    Effect.gen(function* () {
      const opencode = ProviderInstanceId.make("opencode");
      const driver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const instance = {
        instanceId: opencode,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: opencode },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: opencode,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models: [
              {
                slug: "atum/lead-model",
                name: "Atum Lead",
                isCustom: false,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      } satisfies ProviderInstance;
      const settingsLayer = ServerSettings.layerTest({
        providerInstances: {
          [ProviderInstanceId.make("codex")]: {
            driver: ProviderDriverKind.make("codex"),
            enabled: false,
          },
          [ProviderInstanceId.make("claudeAgent")]: {
            driver: ProviderDriverKind.make("claudeAgent"),
            enabled: false,
          },
          [ProviderInstanceId.make("cursor")]: {
            driver: ProviderDriverKind.make("cursor"),
            enabled: false,
          },
          [ProviderInstanceId.make("grok")]: {
            driver: ProviderDriverKind.make("grok"),
            enabled: false,
          },
          [ProviderInstanceId.make("muse")]: {
            driver: ProviderDriverKind.make("muse"),
            enabled: false,
          },
          [ProviderInstanceId.make("pi")]: {
            driver: ProviderDriverKind.make("pi"),
            enabled: false,
          },
          [ProviderInstanceId.make("antigravity")]: {
            driver: ProviderDriverKind.make("antigravity"),
            enabled: false,
          },
          [opencode]: { driver, enabled: true },
        },
      });
      const resolvedSelection = yield* Effect.flatMap(
        ServerSettings.ServerSettingsService,
        (settings) => settings.getSettings,
      ).pipe(
        Effect.map((settings) => settings.textGenerationModelSelection),
        Effect.provide(settingsLayer),
      );
      expect(resolvedSelection).toEqual({
        instanceId: opencode,
        model: "opencode/big-pickle",
      });
      const service = yield* makeAtumTextGeneration.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([instance]),
              getInstance: (id) => Effect.succeed(id === opencode ? instance : undefined),
            }),
            settingsLayer,
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* service.generateThreadTitle({
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        modelSelection: resolvedSelection,
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([{ instanceId: opencode, model: "atum/lead-model" }]);
    }),
);

it.effect(
  "review-guide fallback checks the snapshot driver rather than a spoofed codex instance id",
  () =>
    Effect.gen(function* () {
      const codexId = ProviderInstanceId.make("codex");
      const opencodeDriver = ProviderDriverKind.make("opencode");
      const calls: ModelSelection[] = [];
      const spoofedInstance = {
        instanceId: codexId,
        driverKind: opencodeDriver,
        continuationIdentity: { driverKind: opencodeDriver, continuationKey: codexId },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId: codexId,
            driver: opencodeDriver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models: [
              {
                slug: "atum/lead-model",
                name: "Atum Lead",
                isCustom: false,
                capabilities: null,
              },
            ],
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateThreadTitle: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateReviewGuide: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return {} as TextGeneration.ReviewGuideGenerationResult;
            }),
        }),
      } satisfies ProviderInstance;
      const service = yield* makeAtumTextGeneration.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed([spoofedInstance]),
              getInstance: (id) => Effect.succeed(id === codexId ? spoofedInstance : undefined),
            }),
            ServerSettings.layerTest({
              providerInstances: {
                [codexId]: { driver: opencodeDriver, enabled: true },
              },
            }),
            Layer.mock(TextGenerators.TextGenerators)({
              runner: (id) =>
                Effect.succeed(
                  id === "openrouter"
                    ? () => Effect.die("a text generator cannot investigate")
                    : undefined,
                ),
            }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const failure = yield* Effect.flip(
        service.generateReviewGuide({
          cwd: "/tmp",
          projectCwd: "/tmp",
          number: 1,
          title: "Change",
          description: "",
          baseBranch: "main",
          baseCommit: "abc",
          settledReview: "",
          modelSelection: {
            instanceId: ProviderInstanceId.make("openrouter"),
            model: "some/model",
          },
        }),
      );
      expect(failure.detail).toMatch(
        /^Review guides need a coding agent that can read the checkout/,
      );
      expect(calls).toEqual([]);
    }),
);

it.effect("keeps an advertised catalog alias instead of falling back to another provider", () =>
  Effect.gen(function* () {
    const claude = ProviderInstanceId.make("claudeAgent");
    const claudeDriver = ProviderDriverKind.make("claudeAgent");
    const codex = ProviderInstanceId.make("codex");
    const codexDriver = ProviderDriverKind.make("codex");
    const calls: ModelSelection[] = [];
    const makeInstance = (
      instanceId: ProviderInstanceId,
      driver: ProviderDriverKind,
      models: ServerProvider["models"],
    ) =>
      ({
        instanceId,
        driverKind: driver,
        continuationIdentity: { driverKind: driver, continuationKey: instanceId },
        displayName: undefined,
        enabled: true,
        snapshot: {
          getSnapshot: Effect.succeed<ServerProvider>({
            instanceId,
            driver,
            enabled: true,
            installed: true,
            status: "ready",
            auth: { status: "authenticated" },
            version: null,
            checkedAt: "1970-01-01T00:00:00Z",
            models,
            slashCommands: [],
            skills: [],
          }),
        } as ProviderInstance["snapshot"],
        orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
        textGeneration: TextGeneration.TextGeneration.of({
          generateCommitMessage: () => Effect.die("unused"),
          generatePrContent: () => Effect.die("unused"),
          generateBranchName: () => Effect.die("unused"),
          generateReviewGuide: () => Effect.die("unused"),
          generateTranscriptionPostProcessing: () => Effect.die("unused"),
          generateThreadTitle: (input) =>
            Effect.sync(() => {
              calls.push(input.modelSelection);
              return { title: "Generated title" };
            }),
        }),
      }) satisfies ProviderInstance;
    const claudeInstance = makeInstance(claude, claudeDriver, [
      {
        slug: "claude-sonnet-5-5",
        name: "Claude Sonnet 5.5",
        aliases: ["sonnet", "sonnet-5.5", "claude-sonnet-5.5"],
        isCustom: false,
        capabilities: null,
      },
    ]);
    const codexInstance = makeInstance(codex, codexDriver, [
      {
        slug: "gpt-6-luna",
        name: "GPT-6 Luna",
        isCustom: false,
        capabilities: null,
      },
    ]);
    const instances = [claudeInstance, codexInstance];
    const settingsLayer = ServerSettings.layerTest({
      textGenerationModelSelection: { instanceId: claude, model: "sonnet" },
    });
    const resolvedSelection = yield* Effect.flatMap(
      ServerSettings.ServerSettingsService,
      (settings) => settings.getSettings,
    ).pipe(
      Effect.map((settings) => settings.textGenerationModelSelection),
      Effect.provide(settingsLayer),
    );
    expect(resolvedSelection).toMatchObject({ instanceId: claude, model: "sonnet" });
    const service = yield* TextGeneration.make.pipe(
      Effect.provide(
        Layer.mergeAll(
          Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
            listInstances: Effect.succeed(instances),
            getInstance: (id) =>
              Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
          }),
          settingsLayer,
          Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
          Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
            resolveLink: () => Effect.die("unused"),
          }),
          ProviderInstallationGate.layer,
        ),
      ),
    );
    const generated = yield* service.generateThreadTitle({
      cwd: "/tmp",
      message: "Draft a launch plan",
      linkedContext: "",
      modelSelection: resolvedSelection,
    });
    expect(generated).toEqual({ title: "Generated title" });
    expect(calls).toEqual([resolvedSelection]);
  }),
);

it.effect(
  "preserves Codex family-matched slugs instead of falling back to Claude when Codex lists prefixed models",
  () =>
    Effect.gen(function* () {
      const codex = ProviderInstanceId.make("codex");
      const codexDriver = ProviderDriverKind.make("codex");
      const claude = ProviderInstanceId.make("claudeAgent");
      const claudeDriver = ProviderDriverKind.make("claudeAgent");
      const calls: ModelSelection[] = [];
      const makeInstance = (
        instanceId: ProviderInstanceId,
        driver: ProviderDriverKind,
        models: ServerProvider["models"],
      ) =>
        ({
          instanceId,
          driverKind: driver,
          continuationIdentity: { driverKind: driver, continuationKey: instanceId },
          displayName: undefined,
          enabled: true,
          snapshot: {
            getSnapshot: Effect.succeed<ServerProvider>({
              instanceId,
              driver,
              enabled: true,
              installed: true,
              status: "ready",
              auth: { status: "authenticated" },
              version: null,
              checkedAt: "1970-01-01T00:00:00Z",
              models,
              slashCommands: [],
              skills: [],
            }),
          } as ProviderInstance["snapshot"],
          orchestrationAdapter: {} as ProviderInstance["orchestrationAdapter"],
          textGeneration: TextGeneration.TextGeneration.of({
            generateCommitMessage: () => Effect.die("unused"),
            generatePrContent: () => Effect.die("unused"),
            generateBranchName: () => Effect.die("unused"),
            generateReviewGuide: () => Effect.die("unused"),
            generateTranscriptionPostProcessing: () => Effect.die("unused"),
            generateThreadTitle: (input) =>
              Effect.sync(() => {
                calls.push(input.modelSelection);
                return { title: "Generated title" };
              }),
          }),
        }) satisfies ProviderInstance;
      const instances = [
        makeInstance(codex, codexDriver, [
          {
            slug: "openai.gpt-5.6-luna",
            name: "GPT-5.6 Luna",
            isCustom: false,
            capabilities: null,
          },
        ]),
        makeInstance(claude, claudeDriver, [
          {
            slug: "claude-haiku-5-5",
            name: "Claude Haiku 5.5",
            isCustom: false,
            capabilities: null,
          },
        ]),
      ];
      const settingsLayer = ServerSettings.layerTest({
        textGenerationModelSelection: { instanceId: codex, model: "gpt-5.6-luna" },
      });
      const resolvedSelection = yield* Effect.flatMap(
        ServerSettings.ServerSettingsService,
        (settings) => settings.getSettings,
      ).pipe(
        Effect.map((settings) => settings.textGenerationModelSelection),
        Effect.provide(settingsLayer),
      );
      const service = yield* makeAtumTextGeneration.pipe(
        Effect.provide(
          Layer.mergeAll(
            Layer.mock(ProviderInstanceRegistry.ProviderInstanceRegistry)({
              listInstances: Effect.succeed(instances),
              getInstance: (id) =>
                Effect.succeed(instances.find((candidate) => candidate.instanceId === id)),
            }),
            settingsLayer,
            Layer.mock(TextGenerators.TextGenerators)({ runner: () => Effect.undefined }),
            Layer.mock(SourceControlProviderRegistry.SourceControlProviderRegistry)({
              resolveLink: () => Effect.die("unused"),
            }),
            ProviderInstallationGate.layer,
          ),
        ),
      );
      const generated = yield* service.generateThreadTitle({
        cwd: "/tmp",
        message: "Draft a launch plan",
        linkedContext: "",
        modelSelection: resolvedSelection,
      });
      expect(generated).toEqual({ title: "Generated title" });
      expect(calls).toEqual([resolvedSelection]);
    }),
);
