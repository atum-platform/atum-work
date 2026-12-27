import * as NodeFileSystem from "@effect/platform-node/NodeFileSystem";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderDriverKind,
  ProviderInstanceId,
  type ServerProvider,
  type ServerProviderUpdateState,
} from "@t3tools/contracts";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import {
  makeProviderMaintenanceCapabilities,
  type ProviderMaintenanceCapabilities,
} from "@t3tools/provider-core/server/maintenanceResolver";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import * as Sink from "effect/Sink";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";
import { HttpClient, HttpClientResponse } from "effect/http";
import { ChildProcessSpawner } from "effect/process";

import * as ModelManifest from "./ModelManifest.ts";
import {
  AtumInstallationHold,
  DEFAULT_UPDATE_DRAIN_TIMEOUT,
  layerAtumInstallationGate,
} from "../atum/providerInstallationGateWrapper.ts";
import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";
import * as ProviderRegistry from "./ProviderRegistry.ts";
import * as ProviderMaintenanceRunner from "./providerMaintenanceRunner.ts";

const CODEX_DRIVER = ProviderDriverKind.make("codex");
const OPENCODE_DRIVER = ProviderDriverKind.make("opencode");
const CODEX_INSTANCE_ID = ProviderInstanceId.make("codex");
const encoder = new TextEncoder();

const layerNonWindowsPlatform = Layer.succeed(HostProcess.Platform, "linux");

function lifecycleFor(provider: ProviderDriverKind): ProviderMaintenanceCapabilities {
  return makeProviderMaintenanceCapabilities({
    provider,
    packageName: provider === OPENCODE_DRIVER ? "opencode-ai" : "@openai/codex",
    updateExecutable: "npm",
    updateArgs:
      provider === OPENCODE_DRIVER
        ? ["install", "-g", "opencode-ai@latest"]
        : ["install", "-g", "@openai/codex@latest"],
    updateLockKey: "npm-global",
  });
}

const baseProvider: ServerProvider = {
  instanceId: CODEX_INSTANCE_ID,
  driver: CODEX_DRIVER,
  enabled: true,
  installed: true,
  version: "0.0.0",
  status: "ready",
  auth: { status: "authenticated" },
  checkedAt: "2026-04-10T00:00:00.000Z",
  models: [],
  slashCommands: [],
  skills: [],
};

const layerLatestVersionHttpClient = (version: string) =>
  Layer.succeed(
    HttpClient.HttpClient,
    HttpClient.make((request) =>
      Effect.succeed(
        HttpClientResponse.fromWeb(
          request,
          Response.json({ version }, { headers: { "content-type": "application/json" } }),
        ),
      ),
    ),
  );

function layerMockSpawner(
  handler: (
    command: string,
    args: ReadonlyArray<string>,
    options: { readonly env?: NodeJS.ProcessEnv | undefined },
  ) => {
    readonly stdout?: string;
    readonly stderr?: string;
    readonly code?: number;
    readonly exitCode?: Effect.Effect<ChildProcessSpawner.ExitCode>;
  },
) {
  return Layer.succeed(
    ChildProcessSpawner.ChildProcessSpawner,
    ChildProcessSpawner.make((command) => {
      const childProcess = command as unknown as {
        readonly command: string;
        readonly args: ReadonlyArray<string>;
        readonly options: { readonly env?: NodeJS.ProcessEnv | undefined };
      };
      const result = handler(childProcess.command, childProcess.args, childProcess.options);
      const exitCode =
        result.exitCode ?? Effect.succeed(ChildProcessSpawner.ExitCode(result.code ?? 0));
      return Effect.succeed(
        ChildProcessSpawner.makeHandle({
          pid: ChildProcessSpawner.ProcessId(1),
          exitCode,
          exitStatus: Effect.map(exitCode, (code) => ({ _tag: "Exited", code })),
          isRunning: Effect.succeed(false),
          kill: () => Effect.void,
          unref: Effect.succeed(Effect.void),
          stdin: Sink.drain,
          stdout: Stream.make(encoder.encode(result.stdout ?? "")),
          stderr: Stream.make(encoder.encode(result.stderr ?? "")),
          all: Stream.empty,
          getInputFd: () => Sink.drain,
          getOutputFd: () => Stream.empty,
        }),
      );
    }),
  );
}

function makeRegistry(
  initialProviders: ServerProvider | ReadonlyArray<ServerProvider> = baseProvider,
  options?: { readonly installedVersionAfterUpdate?: string },
) {
  return Effect.gen(function* () {
    const providersRef = yield* Ref.make<ReadonlyArray<ServerProvider>>(
      Array.isArray(initialProviders) ? initialProviders : [initialProviders],
    );
    const setProviderMaintenanceActionState = Effect.fn(
      "providerMaintenanceRunner.atum.test.setProviderMaintenanceActionState",
    )(function* (input: {
      readonly instanceIds: ReadonlyArray<ProviderInstanceId>;
      readonly action: "update";
      readonly state: ServerProviderUpdateState | null;
    }) {
      const targetIds = new Set(input.instanceIds);
      const updateState = input.state;
      return yield* Ref.updateAndGet(providersRef, (providers) =>
        providers.map((candidate) => {
          if (!targetIds.has(candidate.instanceId)) return candidate;
          if (!updateState) {
            const { updateState: _updateState, ...rest } = candidate;
            return rest;
          }
          return { ...candidate, updateState };
        }),
      );
    });

    const registry: ProviderRegistry.ProviderRegistry["Service"] = {
      getProviders: Ref.get(providersRef),
      refresh: () => Ref.get(providersRef),
      refreshInstance: () => Ref.get(providersRef),
      reloadSecretsAndRefresh: () => Ref.get(providersRef),
      rebuildMissingAndRefresh: Ref.get(providersRef),
      applySecretAndRefresh: () => Ref.get(providersRef),
      prepareUpdate: () => Effect.void,
      refreshAfterUpdate: () => {
        const version = options?.installedVersionAfterUpdate;
        if (version === undefined) return Ref.get(providersRef);
        return Ref.updateAndGet(providersRef, (providers) =>
          providers.map((provider) => ({ ...provider, version })),
        );
      },
      refreshWorkspaceSnapshot: () => Ref.get(providersRef),
      rescanWorkspace: () => Effect.void,
      preloadAdapter: () => Effect.void,
      runtimeModeLimits: () => Effect.succeed([]),
      invalidateModelCaches: () => Effect.void,
      refreshModelCatalog: Effect.void,
      refreshUsageLimits: () => Effect.void,
      getProviderMaintenanceCapabilitiesForInstance: (_instanceId, provider) =>
        Effect.succeed(lifecycleFor(provider)),
      setProviderMaintenanceActionState,
      streamChanges: Stream.empty,
    };
    return { registry };
  });
}

const makeTestRunner = (registry: ProviderRegistry.ProviderRegistry["Service"]) => {
  const manifest: ModelManifest.ModelManifestData = {
    version: 1,
    currentModels: {},
    compatibility: [CODEX_DRIVER, OPENCODE_DRIVER].map((driver) => ({
      driver,
      t3CodeRange: ">=0.0.42",
      ranges: [],
    })),
  };
  return Layer.build(
    ProviderMaintenanceRunner.layer.pipe(
      Layer.provide(
        Layer.mergeAll(
          Layer.succeed(ProviderRegistry.ProviderRegistry, registry),
          Layer.succeed(ModelManifest.ModelManifest, {
            current: Effect.succeed(manifest),
            refresh: Effect.succeed(manifest),
            forceRefresh: Effect.succeed(manifest),
            refreshOnDemand: Effect.succeed(manifest),
            refreshInBackground: Effect.void,
          }),
          ProviderLatestVersions.layer,
          NodeFileSystem.layer,
          layerAtumInstallationGate,
        ),
      ),
    ),
  ).pipe(Effect.map(Context.get(ProviderMaintenanceRunner.ProviderMaintenanceRunner)));
};

describe("providerMaintenanceRunner (Atum)", () => {
  it.effect("reports busy without installing while a turn holds a shared installation", () => {
    const CODEX_WORK_INSTANCE_ID = ProviderInstanceId.make("codex_work");
    const log: Array<string> = [];
    return Effect.gen(function* () {
      const { registry } = yield* makeRegistry(
        [baseProvider, { ...baseProvider, instanceId: CODEX_WORK_INSTANCE_ID }],
        { installedVersionAfterUpdate: "1.0.0" },
      );
      const draining = yield* Deferred.make<void>();
      const updater = yield* makeTestRunner({
        ...registry,
        setProviderMaintenanceActionState: Effect.fn(
          "providerMaintenanceRunner.atum.test.signalDraining",
        )(function* (input) {
          const providers = yield* registry.setProviderMaintenanceActionState(input);
          if (input.state?.message === "Waiting for running provider work to finish.") {
            yield* Deferred.succeed(draining, undefined);
          }
          return providers;
        }),
      });
      const hold = yield* AtumInstallationHold;
      yield* hold.hold(CODEX_WORK_INSTANCE_ID);

      const update = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.forkScoped);
      yield* Deferred.await(draining);
      for (let i = 0; i < 10; i += 1) yield* Effect.yieldNow;
      yield* TestClock.adjust(DEFAULT_UPDATE_DRAIN_TIMEOUT);
      const result = yield* Fiber.join(update);

      assert.strictEqual(result.providers[0]?.updateState?.status, "failed");
      assert.include(result.providers[0]?.updateState?.message ?? "", "still running");
      assert.deepStrictEqual(log, []);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layerAtumInstallationGate,
          layerNonWindowsPlatform,
          layerLatestVersionHttpClient("1.0.0"),
          layerMockSpawner(() => ({
            exitCode: Effect.sync(() => log.push("update command ran")).pipe(
              Effect.as(ChildProcessSpawner.ExitCode(0)),
            ),
          })),
        ),
      ),
    );
  });

  it.effect("finishes a queued update whose caller is interrupted", () =>
    Effect.gen(function* () {
      const { registry } = yield* makeRegistry(baseProvider, {
        installedVersionAfterUpdate: "1.0.0",
      });
      const firstFinished = yield* Deferred.make<void>();
      let blockQueuedState = true;
      const queuedStateWrittenLatch: { resolve: () => void } = { resolve: () => {} };
      const releaseQueuedStateLatch: { resolve: () => void } = { resolve: () => {} };
      const queuedStateWritten = new Promise<void>((resolve) => {
        queuedStateWrittenLatch.resolve = resolve;
      });
      const releaseQueuedState = new Promise<void>((resolve) => {
        releaseQueuedStateLatch.resolve = resolve;
      });

      const updater = yield* makeTestRunner({
        ...registry,
        setProviderMaintenanceActionState: Effect.fn(
          "providerMaintenanceRunner.atum.test.blockQueuedState",
        )(function* (input) {
          const providers = yield* registry.setProviderMaintenanceActionState(input);
          if (input.state?.status === "queued" && blockQueuedState) {
            queuedStateWrittenLatch.resolve();
            yield* Effect.promise(() => releaseQueuedState);
          }
          if (input.state?.status === "succeeded") {
            yield* Deferred.succeed(firstFinished, undefined);
          }
          return providers;
        }),
      });

      const first = yield* updater.updateProvider(CODEX_DRIVER).pipe(Effect.forkScoped);
      yield* Effect.promise(() => queuedStateWritten);
      blockQueuedState = false;

      yield* Fiber.interrupt(first);
      releaseQueuedStateLatch.resolve();
      yield* Deferred.await(firstFinished);
    }).pipe(
      Effect.provide(
        Layer.mergeAll(
          layerNonWindowsPlatform,
          layerLatestVersionHttpClient("1.0.0"),
          layerMockSpawner(() => ({ stdout: "updated" })),
        ),
      ),
    ),
  );
});
