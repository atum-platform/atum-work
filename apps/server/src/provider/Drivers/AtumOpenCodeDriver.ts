import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { make as makeProviderAuthFlow } from "@t3tools/provider-core/server/providerAuthFlow";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { OpenCodeDriver } from "@t3tools/provider-opencode/server/driver";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import { runBrowserLoginCommand } from "@t3tools/shared/browserLoginCommand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as OpenCode2ClientService from "../../../../../packages/provider-opencode/src/server/v2/OpenCode2ClientService.ts";
import {
  authorizeOpenRouter,
  hasOpenRouterCredential,
  openRouterSetupError,
  readOpenRouterQuota,
  removeOpenRouterKeys,
  saveOpenRouterKey,
} from "../../../../../packages/provider-opencode/src/server/openRouterFreeAuth.ts";
import { installOpenRouterFreeOpenCode } from "../../../../../packages/provider-opencode/src/server/openRouterFreeInstall.ts";
import {
  OPENROUTER_FREE_INSTANCE,
  OPENROUTER_FREE_POLICY,
  openRouterFreeConfig,
  openRouterFreePlugin,
  supportsOpenRouterFreeVersion,
} from "../../../../../packages/provider-opencode/src/server/openRouterFreePolicy.ts";

const DRIVER_KIND = ProviderDriverKind.make("opencode");

const parseVersionFromStdout = (stdout: string): string | null => {
  const match = stdout.match(/(?:^|[^0-9.])v?(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/iu);
  return match?.[1] ?? null;
};

/**
 * Verifies that an OpenCode 2.3.x server instance has activated the required OpenRouter Free
 * pricing policy plugin (`atum.openrouter-free`).
 */
export const verifyOpenRouterFreePolicyPlugin = Effect.fn(
  "AtumOpenCodeDriver.verifyOpenRouterFreePolicyPlugin",
)(function* (
  connection: Pick<OpenCode2Server.OpenCode2Connection, "client" | "version">,
  directory: string,
) {
  const error = new OpenCodeRuntime.OpenCodeRuntimeError({
    operation: "plugin.list",
    detail: "OpenRouter Free could not verify its pricing policy.",
  });
  if (!supportsOpenRouterFreeVersion(connection.version)) {
    return yield* error;
  }
  const location = { directory };
  // OpenCode activates location plugins on the first model inventory read.
  const plugins = yield* connection.client.model.list({ location }).pipe(
    Effect.andThen(connection.client.plugin.list({ location })),
    Effect.timeout("15 seconds"),
    Effect.mapError(() => error),
  );
  if (
    !plugins.data.some(
      (plugin) => plugin.id === OPENROUTER_FREE_POLICY && plugin.state.status === "active",
    )
  ) {
    return yield* error;
  }
});

/**
 * Verifies the pricing policy on one managed OpenCode server process. Every server this instance
 * starts passes through here, including the one the stock driver uses for sessions, so a session
 * never runs on a server whose policy plugin failed to activate.
 */
export const verifyOpenRouterFreeServerProcess = Effect.fn(
  "AtumOpenCodeDriver.verifyOpenRouterFreeServerProcess",
)(function* (
  openCode2Client: OpenCode2ClientService.OpenCode2Client["Service"],
  server: Pick<OpenCodeRuntime.OpenCodeServerProcess, "url" | "serverPassword" | "version">,
  directory: string,
) {
  const api = yield* openCode2Client.connect({
    baseUrl: server.url,
    password: Redacted.make(server.serverPassword ?? ""),
  });
  yield* verifyOpenRouterFreePolicyPlugin(
    { client: api.client, version: server.version },
    directory,
  );
});

export const AtumOpenCodeDriver = {
  ...OpenCodeDriver,
  create: Effect.fn("AtumOpenCodeDriver.create")(function* (
    input: Parameters<typeof OpenCodeDriver.create>[0],
  ) {
    if (input.instanceId !== OPENROUTER_FREE_INSTANCE) {
      return yield* OpenCodeDriver.create(input);
    }

    const { instanceId, enabled } = input;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;
    const hostEnv = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    const architecture = yield* HostProcess.Architecture;
    const baseRuntime = yield* OpenCodeRuntime.OpenCodeRuntime;

    const isolatedRoot = pathService.join(host.paths.baseDir, OPENROUTER_FREE_INSTANCE);
    const pluginDir = pathService.join(isolatedRoot, "policy");
    yield* fileSystem.makeDirectory(pluginDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(
        fileSystem.writeFileString(pathService.join(pluginDir, "index.ts"), openRouterFreePlugin),
      ),
      Effect.mapError(
        () =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Could not prepare OpenRouter Free on this Mac.",
          }),
      ),
    );

    const sanitizedHostEnv: NodeJS.ProcessEnv = { ...hostEnv };
    for (const key of Object.keys(sanitizedHostEnv)) {
      if (key.startsWith("OPENCODE_") || key.startsWith("OPENROUTER_")) {
        delete sanitizedHostEnv[key];
      }
    }
    const isolatedEnvValues: Record<string, string> = {
      PATH: [pathService.join(isolatedRoot, "bin"), sanitizedHostEnv.PATH ?? "/usr/bin:/bin"].join(
        platform === "win32" ? ";" : ":",
      ),
      XDG_DATA_HOME: pathService.join(isolatedRoot, "data"),
      XDG_CONFIG_HOME: pathService.join(isolatedRoot, "config"),
      XDG_STATE_HOME: pathService.join(isolatedRoot, "state"),
      XDG_CACHE_HOME: pathService.join(isolatedRoot, "cache"),
      OPENCODE_DISABLE_PROJECT_CONFIG: "1",
      OPENCODE_DISABLE_CLAUDE_CODE: "1",
      OPENCODE_CONFIG_CONTENT: openRouterFreeConfig(pluginDir),
    };
    const isolatedEntries = [
      ...input.environment.filter(
        ({ name }) =>
          !name.startsWith("OPENCODE_") &&
          !name.startsWith("OPENROUTER_") &&
          !(name in isolatedEnvValues),
      ),
      ...Object.entries(isolatedEnvValues).map(([name, value]) => ({
        name,
        value,
        sensitive: false,
      })),
    ];
    const processEnv = yield* mergeProviderInstanceEnvironment(isolatedEntries, sanitizedHostEnv);

    const dbPath = pathService.join(isolatedRoot, "data", "opencode", "opencode.db");
    const openRouterConnected = hasOpenRouterCredential(dbPath);
    const allowUnauthenticatedServer = yield* Ref.make(false);
    const openCode2Client = yield* OpenCode2ClientService.makeLazy;

    // Enforce OpenCode 2.3.x and prevent launching a managed server before first connection.
    const guardedRuntime: OpenCodeRuntime.OpenCodeRuntime["Service"] = {
      ...baseRuntime,
      runOpenCodeCommand: (commandInput) =>
        baseRuntime.runOpenCodeCommand(commandInput).pipe(
          Effect.tap((result) => {
            if (commandInput.args.includes("--version")) {
              const version = parseVersionFromStdout(result.stdout);
              if (version === null || !supportsOpenRouterFreeVersion(version)) {
                return Effect.fail(
                  new OpenCodeRuntime.OpenCodeRuntimeError({
                    operation: "version",
                    detail: "OpenRouter Free requires OpenCode 2.3.x.",
                  }),
                );
              }
            }
            return Effect.void;
          }),
        ),
      startOpenCodeServerProcess: (startInput) =>
        Effect.gen(function* () {
          const permitted =
            (yield* Ref.get(allowUnauthenticatedServer)) || (yield* openRouterConnected);
          if (!permitted) {
            return yield* new OpenCodeRuntime.OpenCodeRuntimeError({
              operation: "start",
              detail: "OpenRouter Free is not connected yet.",
            });
          }
          const server = yield* baseRuntime.startOpenCodeServerProcess(startInput);
          yield* verifyOpenRouterFreeServerProcess(openCode2Client, server, startInput.directory);
          return server;
        }),
    };

    const openCode2Server = yield* OpenCode2Server.make({
      binaryPath: "opencode",
      serverUrl: "",
      serverPassword: "",
      directory: host.paths.cwd,
      environment: processEnv,
    }).pipe(
      Effect.provideService(OpenCode2ClientService.OpenCode2Client, openCode2Client),
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, guardedRuntime),
    );

    const withVerifiedConnection = <A, E, R>(
      use: (connection: OpenCode2Server.OpenCode2Connection) => Effect.Effect<A, E, R>,
    ) =>
      openCode2Server.withConnection((connection) =>
        verifyOpenRouterFreePolicyPlugin(connection, host.paths.cwd).pipe(
          Effect.andThen(use(connection)),
        ),
      );

    const base = yield* OpenCodeDriver.create({
      ...input,
      environment: isolatedEntries,
      config: {
        ...input.config,
        serverUrl: "",
        customModels: [],
        binaryPath: "opencode",
      },
    }).pipe(
      Effect.provideService(HostProcess.Environment, sanitizedHostEnv),
      Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, guardedRuntime),
    );

    const decorateSnapshot = Effect.fn("AtumOpenCodeDriver.decorateSnapshot")(function* (
      provider: ServerProvider,
    ): Effect.fn.Return<ServerProvider> {
      const connected = enabled ? yield* openRouterConnected : false;
      const account =
        enabled && connected
          ? yield* withVerifiedConnection((connection) =>
              readOpenRouterQuota(connection.client),
            ).pipe(Effect.orElseSucceed(() => undefined))
          : { authenticated: false as const, limits: undefined };
      const versionOk =
        provider.version !== null && supportsOpenRouterFreeVersion(provider.version);
      const installed = provider.installed && provider.version !== null && versionOk;
      return {
        ...provider,
        installed,
        auth: {
          ...provider.auth,
          status: account?.authenticated
            ? provider.auth.status
            : account
              ? ("unauthenticated" as const)
              : ("unknown" as const),
          canLogout: account?.authenticated ?? false,
        },
        models: account?.authenticated ? provider.models : [],
        setup: {
          ...provider.setup,
          canInstall: false,
          canAuthenticate: installed || platform === "darwin",
        },
        usageLimits: account?.limits,
      };
    });

    const decoratedSnapshot: typeof base.snapshot = {
      ...base.snapshot,
      getSnapshot: base.snapshot.getSnapshot.pipe(Effect.flatMap(decorateSnapshot)),
      refresh: base.snapshot.refresh.pipe(Effect.flatMap(decorateSnapshot)),
      streamChanges: base.snapshot.streamChanges.pipe(Stream.mapEffect(decorateSnapshot)),
    };

    const openRouterAuth = yield* makeProviderAuthFlow({
      instanceId,
      credentialBinding: {
        owner: "provider",
        key: `opencode:${host.paths.baseDir}:${instanceId}`,
      },
      methods: Effect.succeed([
        { id: "browser", name: "Connect OpenRouter", description: null, type: "agent" },
      ]),
      authenticate: Effect.fn("OpenRouterFree.connect")(function* (_method, flow) {
        const error = openRouterSetupError(
          instanceId,
          "start",
          "Could not connect OpenRouter. Try again.",
        );
        const current = yield* decoratedSnapshot.refresh.pipe(
          Effect.orElseSucceed(() => undefined),
        );
        if (!current?.installed) {
          yield* installOpenRouterFreeOpenCode({
            instanceId,
            directory: isolatedRoot,
            platform,
            architecture,
          }).pipe(
            Effect.provideService(FileSystem.FileSystem, fileSystem),
            Effect.provideService(Path.Path, pathService),
            Effect.provideService(ChildProcessSpawner.ChildProcessSpawner, spawner),
          );
          yield* decoratedSnapshot.refresh.pipe(Effect.mapError(() => error));
        }
        yield* Effect.acquireUseRelease(
          Ref.set(allowUnauthenticatedServer, true),
          () =>
            Effect.gen(function* () {
              yield* withVerifiedConnection(() => Effect.void).pipe(
                Effect.mapError(() =>
                  openRouterSetupError(
                    instanceId,
                    "start",
                    "Could not verify OpenRouter Free’s pricing rules. Try again.",
                  ),
                ),
              );
              const runPromise = Effect.runPromiseWith(yield* Effect.context<never>());
              const key = yield* Effect.tryPromise({
                try: (signal) =>
                  authorizeOpenRouter(
                    (url) =>
                      runPromise(
                        runBrowserLoginCommand(spawner, "/usr/bin/open", [url], {
                          cwd: host.paths.cwd,
                          env: processEnv,
                          error,
                        }),
                        { signal },
                      ),
                    signal,
                  ),
                catch: () => error,
              });
              yield* flow.verifying;
              yield* withVerifiedConnection(({ client }) => saveOpenRouterKey(client, key)).pipe(
                Effect.mapError(() => error),
              );
            }),
          () => Ref.set(allowUnauthenticatedServer, false),
        );
        yield* decoratedSnapshot.refresh;
      }),
      logout: withVerifiedConnection(({ client }) => removeOpenRouterKeys(client)).pipe(
        Effect.mapError(() =>
          openRouterSetupError(instanceId, "logout", "Could not disconnect OpenRouter."),
        ),
        Effect.andThen(decoratedSnapshot.refresh),
        Effect.asVoid,
      ),
    });

    const guardedAdapter: typeof base.orchestrationAdapter = {
      ...base.orchestrationAdapter,
      openSession: (openInput) =>
        withVerifiedConnection(() => Effect.void).pipe(
          Effect.mapError(
            (cause) =>
              new ProviderDriverError({
                driver: DRIVER_KIND,
                instanceId,
                detail: "OpenRouter Free could not verify its pricing policy.",
                cause,
              }) as never,
          ),
          Effect.andThen(base.orchestrationAdapter.openSession(openInput)),
        ),
    };

    return {
      ...base,
      snapshot: decoratedSnapshot,
      snapshotForCwd: (cwd) =>
        base.snapshotForCwd
          ? base.snapshotForCwd(cwd).pipe(Effect.flatMap(decorateSnapshot))
          : decoratedSnapshot.getSnapshot,
      orchestrationAdapter: guardedAdapter,
      auth: openRouterAuth,
      invalidateCaches: Effect.all([base.invalidateCaches ?? Effect.void, openCode2Server.forget], {
        discard: true,
      }),
    };
  }),
};

/**
 * Replaces the stock OpenCode driver slot in `BUILT_IN_DRIVERS` during server startup so upstream
 * `packages/provider-opencode/src/server/driver.ts` and `v2/OpenCode2Server.ts` stay verbatim.
 */
export function installAtumOpenCodeDriver<Env>(
  drivers: ReadonlyArray<AnyProviderDriver<Env>>,
): void {
  const mutable = drivers as Array<AnyProviderDriver<Env>>;
  const index = mutable.findIndex((driver) => (driver as unknown) === (OpenCodeDriver as unknown));
  if (index !== -1) {
    mutable[index] = AtumOpenCodeDriver as unknown as AnyProviderDriver<Env>;
  }
}
