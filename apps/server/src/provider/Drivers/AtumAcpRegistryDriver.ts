// Effect FileSystem has no API for filesystem capacity.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- statfs disk check for Copilot install
import * as NodeFSP from "node:fs/promises";
import {
  ProviderDriverKind,
  ProviderSetupError,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  AtumForceAcpHttpMcp,
  CompanyAcpLaunchGuard,
} from "@t3tools/provider-acp/server/adapter";
import { AcpRegistryDriver } from "@t3tools/provider-acp-registry/server/driver";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import type { AcpRegistrySettings } from "@t3tools/provider-acp-registry/settings";
import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import { mergeProviderInstanceEnvironment } from "@t3tools/provider-core/server/instanceEnvironment";
import { make as makeProviderAuthFlow } from "@t3tools/provider-core/server/providerAuthFlow";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import { atumProviderName, projectAtumModels } from "@t3tools/shared/atumModels";
import { runBrowserLoginCommand } from "@t3tools/shared/browserLoginCommand";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const DRIVER_KIND = ProviderDriverKind.make("acpRegistry");
const HERMES_ACP_EXECUTABLES = /^hermes-acp(?:\.exe)?$/iu;
const HERMES_ACP_MODULES = /^(?:-m)?acp_adapter\.(?:entry|managed|server|gateway_server)$/u;

/**
 * Returns true when an ACP Registry local agent is Hermes ACP, which natively consumes HTTP MCP
 * servers (`McpServerHttp` `{ url, headers }`) directly.
 */
export function isHermesAcpSettings(settings: AcpRegistrySettings): boolean {
  if (settings.source !== "local") return false;
  const executable = settings.commandPath.split(/[\\/]/u).pop() ?? "";
  return (
    HERMES_ACP_EXECUTABLES.test(executable) ||
    settings.commandArgs.some((argument) => HERMES_ACP_MODULES.test(argument))
  );
}

export function usesCopilotBrowserLogin(
  instanceId: string,
  settings: AcpRegistrySettings,
): boolean {
  return (
    instanceId === "copilot" &&
    settings.source === "local" &&
    settings.commandPath === "copilot" &&
    settings.commandArgs.length === 1 &&
    settings.commandArgs[0] === "--acp"
  );
}

/**
 * Applies Atum Work's managed ACP branding (`displayName = "Atum"`, curated `projectAtumModels`)
 * and native Copilot CLI auth affordances to an upstream `AcpRegistryDriver` snapshot.
 */
export function projectAtumAcpRegistrySnapshot(
  snapshot: ServerProvider,
  settings: AcpRegistrySettings,
): ServerProvider {
  const managedName = atumProviderName(snapshot.instanceId, DRIVER_KIND);
  const nativeCopilot = usesCopilotBrowserLogin(snapshot.instanceId, settings);
  return {
    ...snapshot,
    ...(managedName ? { displayName: managedName } : {}),
    auth: {
      ...snapshot.auth,
      canLogout: nativeCopilot
        ? snapshot.auth.status === "authenticated"
        : snapshot.auth.canLogout,
    },
    setup: {
      canInstall: snapshot.setup?.canInstall ?? false,
      ...(snapshot.setup?.documentationUrl
        ? { documentationUrl: snapshot.setup.documentationUrl }
        : {}),
      canAuthenticate: nativeCopilot || snapshot.setup?.canAuthenticate === true,
    },
    models: managedName ? projectAtumModels(snapshot.models) : snapshot.models,
  };
}

/**
 * Wraps `AcpRegistryCatalog` to enforce `CompanyAcpLaunchGuard` (`verifyInstance`, `extendEnv: false`,
 * `verifyEffectiveLaunch`) on every resolved spawn when company mode is active.
 */
export function wrapAcpRegistryCatalogForCompanyMode(
  catalog: AcpRegistrySupport.AcpRegistryCatalog["Service"],
  instanceId: string,
  guard: CompanyAcpLaunchGuard["Service"] | undefined,
): AcpRegistrySupport.AcpRegistryCatalog["Service"] {
  if (guard === undefined) return catalog;
  return {
    ...catalog,
    resolve: (settings, cwd, env) =>
      Effect.gen(function* () {
        yield* guard.verifyInstance({
          stage: "spawn",
          instanceId,
          driver: DRIVER_KIND,
        });
        const resolved = yield* catalog.resolve(settings, cwd, env);
        const effectiveSpawn = { ...resolved.spawn, extendEnv: false as const };
        yield* guard.verifyEffectiveLaunch({
          stage: "spawn",
          instanceId,
          driver: DRIVER_KIND,
          command: effectiveSpawn.command,
          args: effectiveSpawn.args,
          env: effectiveSpawn.env,
          extendEnv: false,
        });
        return {
          ...resolved,
          spawn: effectiveSpawn,
        };
      }) as ReturnType<AcpRegistrySupport.AcpRegistryCatalog["Service"]["resolve"]>,
  };
}

export const AtumAcpRegistryDriver = {
  ...AcpRegistryDriver,
  create: Effect.fn("AtumAcpRegistryDriver.create")(function* (
    input: Parameters<typeof AcpRegistryDriver.create>[0],
  ) {
    const { instanceId, config } = input;
    const companyLaunchGuard = Option.getOrUndefined(
      yield* Effect.serviceOption(CompanyAcpLaunchGuard),
    );
    const baseCatalog = yield* AcpRegistrySupport.AcpRegistryCatalog;
    const guardedCatalog = wrapAcpRegistryCatalogForCompanyMode(
      baseCatalog,
      instanceId,
      companyLaunchGuard,
    );
    const hostEnv = yield* HostProcess.Environment;
    const userHome = yield* HostProcess.HomeDirectory;
    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    const host = yield* ProviderHost.ProviderHost;

    // In company mode, ACP child processes must not inherit parent host env vars (§4.3).
    const effectiveHostEnv: NodeJS.ProcessEnv = companyLaunchGuard !== undefined ? {} : hostEnv;
    const processEnvironment = yield* mergeProviderInstanceEnvironment(
      input.environment,
      effectiveHostEnv,
    );
    const forceHttpMcp = isHermesAcpSettings(config);

    const base = yield* AcpRegistryDriver.create(input).pipe(
      Effect.provideService(AcpRegistrySupport.AcpRegistryCatalog, guardedCatalog),
      Effect.provideService(HostProcess.Environment, effectiveHostEnv),
      Effect.provideService(AtumForceAcpHttpMcp, forceHttpMcp),
    );

    const project = (snapshot: ServerProvider) => projectAtumAcpRegistrySnapshot(snapshot, config);
    const snapshot: typeof base.snapshot = {
      ...base.snapshot,
      getSnapshot: base.snapshot.getSnapshot.pipe(Effect.map(project)),
      refresh: base.snapshot.refresh.pipe(Effect.map(project)),
      streamChanges: base.snapshot.streamChanges.pipe(Stream.map(project)),
    };

    const nativeCopilot = usesCopilotBrowserLogin(instanceId, config);
    const copilotAuthEnvironment = () => {
      const cwd = host.paths.cwd;
      const home = processEnvironment.HOME ?? userHome;
      const env: NodeJS.ProcessEnv = { ...processEnvironment, HOME: home };
      // Use the account selected in the official browser flow.
      for (const name of Object.keys(env)) {
        if (
          name === "GH_TOKEN" ||
          name === "GITHUB_TOKEN" ||
          name.startsWith("COPILOT_PROVIDER_") ||
          name === "COPILOT_GITHUB_TOKEN"
        ) {
          delete env[name];
        }
      }
      return { cwd, home, env };
    };

    const auth = nativeCopilot
      ? yield* makeProviderAuthFlow({
          instanceId,
          credentialBinding: { owner: "provider", key: "copilot-cli" },
          methods: Effect.succeed([
            {
              id: "browser",
              name: "Sign in with GitHub",
              description: null,
              type: "agent",
            },
          ]),
          authenticate: Effect.fn("Copilot.browserLogin")(function* () {
            const failure = (detail: string) =>
              new ProviderSetupError({
                instanceId,
                operation: "start",
                detail,
              });
            const { cwd, home, env } = copilotAuthEnvironment();
            const resolved = yield* guardedCatalog.resolve(config, cwd, env).pipe(Effect.option);
            let command: string;
            if (Option.isSome(resolved)) {
              command = resolved.value.spawn.command;
            } else {
              const disk = yield* Effect.tryPromise({
                try: () => NodeFSP.statfs(home),
                catch: () => failure("Could not check available space for Copilot."),
              });
              if (disk.bavail * disk.bsize < 1.5 * 1024 ** 3) {
                return yield* failure("Free up 1.5 GB of disk space to install Copilot.");
              }
              const error = failure("Could not install GitHub Copilot. Try again.");
              const directory = yield* fileSystem
                .makeTempDirectoryScoped({ prefix: "atum-copilot-" })
                .pipe(Effect.mapError(() => error));
              const script = path.join(directory, "install.sh");
              yield* runBrowserLoginCommand(
                spawner,
                "/usr/bin/curl",
                [
                  "--fail",
                  "--silent",
                  "--show-error",
                  "--location",
                  "--output",
                  script,
                  "https://raw.githubusercontent.com/github/copilot-cli/main/install.sh",
                ],
                { cwd: directory, env, error },
              );
              const prefix = path.join(home, ".local");
              yield* runBrowserLoginCommand(spawner, "/bin/bash", [script], {
                cwd: directory,
                env: { ...env, PREFIX: prefix },
                error,
              });
              command = path.join(prefix, "bin", "copilot");
            }
            yield* runBrowserLoginCommand(spawner, command, ["login", "--web-flow"], {
              cwd,
              env,
              error: failure("Could not finish GitHub sign-in. Try again."),
            });
            yield* snapshot.refresh;
          }),
          logout: Effect.scoped(
            Effect.gen(function* () {
              const error = new ProviderSetupError({
                instanceId,
                operation: "logout",
                detail: "Could not sign out of GitHub Copilot. Try again.",
              });
              const { cwd, env } = copilotAuthEnvironment();
              const { spawn } = yield* guardedCatalog
                .resolve(config, cwd, env)
                .pipe(Effect.mapError(() => error));
              yield* runBrowserLoginCommand(spawner, spawn.command, ["auth", "logout"], {
                cwd,
                env,
                error,
              });
              yield* snapshot.refresh;
            }),
          ),
        })
      : base.auth;

    const guardedOrchestrationAdapter: typeof base.orchestrationAdapter = {
      ...base.orchestrationAdapter,
      openSession: (openInput) =>
        Effect.gen(function* () {
          if (companyLaunchGuard !== undefined) {
            yield* companyLaunchGuard
              .verifyInstance({
                stage: "adapter_create",
                instanceId,
                driver: DRIVER_KIND,
              })
              .pipe(Effect.mapError((cause) => cause as never));
          }
          return yield* base.orchestrationAdapter.openSession(openInput).pipe(
            Effect.provideService(AtumForceAcpHttpMcp, forceHttpMcp),
          );
        }),
    };

    return {
      ...base,
      snapshot,
      snapshotForCwd: (cwd: string) =>
        base.snapshotForCwd ? base.snapshotForCwd(cwd).pipe(Effect.map(project)) : snapshot.getSnapshot,
      orchestrationAdapter: guardedOrchestrationAdapter,
      ...(auth === undefined ? {} : { auth }),
    };
  }),
};

/**
 * Replaces the stock ACP Registry driver slot in `BUILT_IN_DRIVERS` during server startup so
 * upstream `packages/provider-acp-registry/src/server/{driver,adapter,mcpTransport}.ts` stay
 * unmodified while Atum Work keeps company launch-guard enforcement, managed model projection,
 * Hermes HTTP MCP transport, and Copilot browser login/logout.
 */
export function installAtumAcpRegistryDriver<Env>(
  drivers: ReadonlyArray<AnyProviderDriver<Env>>,
): void {
  const mutable = drivers as Array<AnyProviderDriver<Env>>;
  const index = mutable.findIndex((driver) => (driver as unknown) === (AcpRegistryDriver as unknown));
  if (index !== -1) {
    mutable[index] = AtumAcpRegistryDriver as unknown as AnyProviderDriver<Env>;
  }
}
