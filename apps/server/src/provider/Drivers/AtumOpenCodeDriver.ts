import { ProviderDriverKind, type ServerProvider } from "@t3tools/contracts";
import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import { ProviderDriverError } from "@t3tools/provider-core/server/errors";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { make as makeProviderAuthFlow } from "@t3tools/provider-core/server/providerAuthFlow";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { OpenCodeDriver } from "@t3tools/provider-opencode/server/driver";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Server from "@t3tools/provider-opencode/server/v2/OpenCode2Server";
import { runBrowserLoginCommand } from "@t3tools/shared/browserLoginCommand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import {
  prependAppContext,
  type ProviderAdapterAppContextEntry,
} from "@t3tools/shared/workInstructions";
import { readAtumMcpSessionMeta, workMcpServerName } from "@t3tools/shared/workMcpSession";
import { workInstructionText } from "@t3tools/shared/workToolNames";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";
import * as Ref from "effect/Ref";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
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
  isOpenRouterFreeDailyLimit,
  OPENROUTER_FREE_INSTANCE,
  OPENROUTER_FREE_POLICY,
  openRouterFreeConfig,
  openRouterFreeError,
  openRouterFreePlugin,
  supportsOpenRouterFreeVersion,
} from "../../../../../packages/provider-opencode/src/server/openRouterFreePolicy.ts";

const DRIVER_KIND = ProviderDriverKind.make("opencode");

const parseVersionFromStdout = (stdout: string): string | null => {
  const match = stdout.match(/(?:^|[^0-9.])v?(\d+\.\d+\.\d+(?:[-+][^\s]+)?)/iu);
  return match?.[1] ?? null;
};

const prependWorkAppContext = <
  T extends {
    readonly message: ProviderAdapter.ProviderAdapterTurnMessage;
    readonly appContext?: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined;
  },
>(
  input: T,
): T => {
  if (
    input.appContext === undefined ||
    input.appContext.length === 0 ||
    input.message.text.trimStart().startsWith("/")
  ) {
    return input;
  }
  return {
    ...input,
    message: {
      ...input.message,
      text: prependAppContext(input.message.text, input.appContext, {
        rawText: input.message.text,
      }),
    },
    appContext: undefined,
  };
};

const rewriteInstructionTextForMeta = (
  text: string,
  meta: ReturnType<typeof readAtumMcpSessionMeta>,
): string => {
  let next = meta.workPresentation ? workInstructionText(text) : text;
  const custom = meta.agentInstructions?.trim();
  if (custom && !next.includes(custom)) {
    next = `${next}\n\n<user_agent_instructions>\n${custom}\n</user_agent_instructions>`;
  }
  return next;
};

const wrapOpenCodeRuntimeForAtumWork = (
  runtime: OpenCodeRuntime.OpenCodeRuntime["Service"],
  readActiveMeta: () => ReturnType<typeof readAtumMcpSessionMeta>,
): OpenCodeRuntime.OpenCodeRuntime["Service"] => ({
  ...runtime,
  createOpenCodeSdkClient: (clientInput) =>
    Effect.map(runtime.createOpenCodeSdkClient(clientInput), (client) => {
      const baseMcpAdd = client.mcp.add.bind(client.mcp);
      const basePrompt = client.session.prompt.bind(client.session);
      const basePromptAsync = client.session.promptAsync.bind(client.session);
      return {
        ...client,
        mcp: {
          ...client.mcp,
          add: ((
            params: Parameters<typeof baseMcpAdd>[0],
            options?: Parameters<typeof baseMcpAdd>[1],
          ) => {
            const meta = readActiveMeta();
            const serverName = workMcpServerName(meta);
            if (
              params &&
              typeof params === "object" &&
              "name" in params &&
              params.name === "t3-code" &&
              serverName !== "t3-code"
            ) {
              return baseMcpAdd(
                { ...params, name: serverName } as Parameters<typeof baseMcpAdd>[0],
                options,
              );
            }
            return baseMcpAdd(params, options);
          }) as typeof client.mcp.add,
        },
        session: {
          ...client.session,
          prompt: ((
            params: Parameters<typeof basePrompt>[0],
            options?: Parameters<typeof basePrompt>[1],
          ) => {
            const meta = readActiveMeta();
            if (
              params &&
              typeof params === "object" &&
              "system" in params &&
              typeof (params as { system?: unknown }).system === "string"
            ) {
              const system = rewriteInstructionTextForMeta(
                (params as { system: string }).system,
                meta,
              );
              return basePrompt({ ...params, system } as Parameters<typeof basePrompt>[0], options);
            }
            return basePrompt(params, options);
          }) as typeof client.session.prompt,
          promptAsync: ((
            params: Parameters<typeof basePromptAsync>[0],
            options?: Parameters<typeof basePromptAsync>[1],
          ) => {
            const meta = readActiveMeta();
            if (
              params &&
              typeof params === "object" &&
              "system" in params &&
              typeof (params as { system?: unknown }).system === "string"
            ) {
              const system = rewriteInstructionTextForMeta(
                (params as { system: string }).system,
                meta,
              );
              return basePromptAsync(
                { ...params, system } as Parameters<typeof basePromptAsync>[0],
                options,
              );
            }
            return basePromptAsync(params, options);
          }) as typeof client.session.promptAsync,
        },
      } as typeof client;
    }),
});

const wrapOpenCode2ClientForAtum = (
  baseClientService: OpenCode2ClientService.OpenCode2Client["Service"],
  instanceId: string,
  readActiveMeta: () => ReturnType<typeof readAtumMcpSessionMeta>,
): OpenCode2ClientService.OpenCode2Client["Service"] => ({
  ...baseClientService,
  connect: (connectInput) =>
    Effect.map(baseClientService.connect(connectInput), (api) => {
      const baseClient = api.client;
      const baseEntryPut = baseClient.session.instructions.entry.put.bind(
        baseClient.session.instructions.entry,
      );
      const wrappedClient = {
        ...baseClient,
        session: {
          ...baseClient.session,
          instructions: {
            ...baseClient.session.instructions,
            entry: {
              ...baseClient.session.instructions.entry,
              put: ((params: Parameters<typeof baseEntryPut>[0]) => {
                const meta = readActiveMeta();
                const nextKey =
                  meta.workPresentation && params.key === "t3-code" ? "atum-work" : params.key;
                const nextValue =
                  typeof params.value === "string"
                    ? rewriteInstructionTextForMeta(params.value, meta)
                    : params.value;
                return baseEntryPut({ ...params, key: nextKey, value: nextValue });
              }) as typeof baseEntryPut,
            },
          },
        },
      };
      return {
        ...api,
        client: wrappedClient,
        events: api.events.pipe(
          Effect.map((stream) =>
            instanceId !== OPENROUTER_FREE_INSTANCE
              ? stream
              : stream.pipe(
                  Stream.mapEffect((event) => {
                    if (
                      event.type === "session.execution.failed" &&
                      "data" in event &&
                      event.data?.error !== undefined
                    ) {
                      const err = event.data.error as {
                        readonly message: string;
                        readonly type?: string;
                        readonly response?: { readonly body?: string };
                      };
                      if (isOpenRouterFreeDailyLimit(instanceId, err)) {
                        return DateTime.now.pipe(
                          Effect.map((now) => {
                            const reset = DateTime.startOf(DateTime.add(now, { days: 1 }), "day");
                            const time = new Intl.DateTimeFormat(undefined, {
                              hour: "numeric",
                              minute: "2-digit",
                            }).format(DateTime.toDateUtc(reset));
                            return {
                              ...event,
                              data: {
                                ...event.data,
                                error: {
                                  ...err,
                                  type: "openrouter_free_daily_limit",
                                  message: `You've used today's free OpenRouter requests. They reset at ${time}.`,
                                },
                              },
                            } as typeof event;
                          }),
                        );
                      }
                      const rewritten = openRouterFreeError(
                        instanceId,
                        err.message,
                        err.response?.body,
                      );
                      if (rewritten !== err.message) {
                        return Effect.succeed({
                          ...event,
                          data: {
                            ...event.data,
                            error: { ...err, message: rewritten },
                          },
                        } as typeof event);
                      }
                    }
                    return Effect.succeed(event);
                  }),
                ),
          ),
        ),
      };
    }),
});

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

const wrapOpenCodeAdapterForAtum = (
  adapter: ProviderAdapter.ProviderAdapter["Service"],
  mcpSessions: McpProviderSessions.McpProviderSessions["Service"],
  setActiveMeta: (meta: ReturnType<typeof readAtumMcpSessionMeta>) => void,
): ProviderAdapter.ProviderAdapter["Service"] => ({
  ...adapter,
  openSession: Effect.fn("AtumOpenCodeDriver.openSession")(function* (openInput) {
    const mcpSession = yield* mcpSessions.read(openInput.threadId);
    setActiveMeta(readAtumMcpSessionMeta(mcpSession));
    const session = yield* adapter.openSession(openInput);
    return {
      ...session,
      startTurn: Effect.fn("AtumOpenCodeDriver.startTurn")(function* (turnInput) {
        const latest = yield* mcpSessions.read(turnInput.threadId);
        setActiveMeta(readAtumMcpSessionMeta(latest));
        return yield* session.startTurn(prependWorkAppContext(turnInput));
      }),
      steerTurn: (steerInput) => session.steerTurn(prependWorkAppContext(steerInput)),
    };
  }),
});

export const AtumOpenCodeDriver = {
  ...OpenCodeDriver,
  create: Effect.fn("AtumOpenCodeDriver.create")(function* (
    input: Parameters<typeof OpenCodeDriver.create>[0],
  ) {
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const baseRuntime = yield* OpenCodeRuntime.OpenCodeRuntime;
    const baseOpenCode2Client = yield* OpenCode2ClientService.makeLazy;
    let activeMeta: ReturnType<typeof readAtumMcpSessionMeta> = {};
    const setActiveMeta = (meta: ReturnType<typeof readAtumMcpSessionMeta>) => {
      activeMeta = meta;
    };
    const readActiveMeta = () => activeMeta;

    if (input.instanceId !== OPENROUTER_FREE_INSTANCE) {
      const workRuntime = wrapOpenCodeRuntimeForAtumWork(baseRuntime, readActiveMeta);
      const workClient2 = wrapOpenCode2ClientForAtum(
        baseOpenCode2Client,
        input.instanceId,
        readActiveMeta,
      );
      const base = yield* OpenCodeDriver.create(input).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, workRuntime),
        Effect.provideService(OpenCode2ClientService.OpenCode2Client, workClient2),
      );
      return {
        ...base,
        orchestrationAdapter: wrapOpenCodeAdapterForAtum(
          base.orchestrationAdapter,
          mcpSessions,
          setActiveMeta,
        ),
      };
    }

    const { instanceId, enabled } = input;
    const driverScope = yield* Scope.Scope;
    const fileSystem = yield* FileSystem.FileSystem;
    const pathService = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;
    const hostEnv = yield* HostProcess.Environment;
    const platform = yield* HostProcess.Platform;
    const architecture = yield* HostProcess.Architecture;

    const isolatedRoot = pathService.join(host.paths.baseDir, OPENROUTER_FREE_INSTANCE);
    const pluginDir = pathService.join(isolatedRoot, "policy");
    yield* fileSystem.makeDirectory(pluginDir, { recursive: true, mode: 0o700 }).pipe(
      Effect.andThen(
        fileSystem.writeFileString(pathService.join(pluginDir, "index.ts"), openRouterFreePlugin),
      ),
      Effect.mapError(
        (cause) =>
          new ProviderDriverError({
            driver: DRIVER_KIND,
            instanceId,
            detail: "Could not prepare OpenRouter Free on this Mac.",
            cause,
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
    const openCode2Client = wrapOpenCode2ClientForAtum(
      baseOpenCode2Client,
      instanceId,
      readActiveMeta,
    );

    // S4: Share ONE verified OpenCode server process across policy checks and session execution
    // instead of spawning two separate OpenCode processes (-50% cold-start latency, -80-120 MB RSS).
    const sharedServerRef = yield* Ref.make<OpenCodeRuntime.OpenCodeServerProcess | undefined>(
      undefined,
    );
    const sharedServerSem = yield* Semaphore.make(1);

    // Enforce OpenCode 2.3.x and prevent launching a managed server before first connection.
    const guardedRuntime: OpenCodeRuntime.OpenCodeRuntime["Service"] = {
      ...wrapOpenCodeRuntimeForAtumWork(baseRuntime, readActiveMeta),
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
        sharedServerSem.withPermits(1)(
          Effect.gen(function* () {
            const existing = yield* Ref.get(sharedServerRef);
            if (existing !== undefined && (yield* existing.isRunning)) {
              return existing;
            }
            const permitted =
              (yield* Ref.get(allowUnauthenticatedServer)) || (yield* openRouterConnected);
            if (!permitted) {
              return yield* new OpenCodeRuntime.OpenCodeRuntimeError({
                operation: "start",
                detail: "OpenRouter Free is not connected yet.",
              });
            }
            const server = yield* baseRuntime
              .startOpenCodeServerProcess(startInput)
              .pipe(Effect.provideService(Scope.Scope, driverScope));
            yield* verifyOpenRouterFreeServerProcess(openCode2Client, server, startInput.directory);
            yield* Ref.set(sharedServerRef, server);
            return server;
          }),
        ),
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
      Effect.provideService(OpenCode2ClientService.OpenCode2Client, openCode2Client),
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

    const baseAdapter = wrapOpenCodeAdapterForAtum(
      base.orchestrationAdapter,
      mcpSessions,
      setActiveMeta,
    );
    const guardedAdapter: typeof base.orchestrationAdapter = {
      ...baseAdapter,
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
          Effect.andThen(baseAdapter.openSession(openInput)),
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
      invalidateCaches: Effect.all(
        [
          base.invalidateCaches ?? Effect.void,
          openCode2Server.forget,
          Ref.set(sharedServerRef, undefined),
        ],
        { discard: true },
      ),
    };
  }),
};

/**
 * Replaces the stock OpenCode driver slot in `BUILT_IN_DRIVERS` during server startup so upstream
 * `packages/provider-opencode/src/server/*` stays verbatim.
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
