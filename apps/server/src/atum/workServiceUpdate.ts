import { ServerSelfUpdateError } from "@t3tools/contracts";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { ServerConfig } from "../config.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { managedUpdateMirror, managedUpdateRefusal } from "../policy/managedUpdates.ts";
import { pinnedRuntimePaths } from "../cloud/pinnedRuntime.ts";
import { ServiceLauncherClient } from "../cloud/serviceLauncherClient.ts";
import { runStagedServicePreflight } from "../cloud/servicePreflight.ts";
import * as SelfUpdate from "../cloud/selfUpdate.ts";
import { isWorkService, verifyWorkRuntime } from "./workService.ts";

// The upstream layer also periodically downloads and prunes releases. Keep the native
// launcher transaction, but only admit locally published Work versions on this profile.
export const layerWorkServiceUpdate = Layer.unwrap(
  Effect.gen(function* () {
    const { baseDir, dbPath } = yield* ServerConfig;
    if (!isWorkService(baseDir, yield* HostProcess.Environment)) return SelfUpdate.layer;
    const launcher = yield* ServiceLauncherClient;
    const path = yield* Path.Path;
    const runner = yield* ProcessRunner.make();
    const { document } = yield* ManagedPolicy;
    const denied = () => new ServerSelfUpdateError({ reason: "work-service-bundle-only" });
    return Layer.succeed(SelfUpdate.ServerSelfUpdate, {
      commitDesktopUpdate: Effect.fn("WorkService.commitDesktopUpdate")(() =>
        Effect.fail(denied()),
      ),
      update: Effect.fn("WorkService.update")(function* (
        ...args: Parameters<SelfUpdate.ServerSelfUpdate["Service"]["update"]>
      ) {
        const [{ targetVersion, channel, stageOnly }, , onHandoffAccepted] = args;
        if (
          !launcher.managed ||
          launcher.protocol !== 4 ||
          channel !== undefined ||
          !/^\d+\.\d+\.\d+$/.test(targetVersion) ||
          managedUpdateRefusal(document, "stable") ||
          managedUpdateMirror(document)
        )
          return yield* denied();
        yield* Effect.tryPromise({
          try: () => verifyWorkRuntime(baseDir, targetVersion),
          catch: denied,
        });
        yield* runStagedServicePreflight({
          runner,
          runtime: pinnedRuntimePaths(path, baseDir, targetVersion, "darwin"),
          databasePath: dbPath,
          targetVersion,
          launcherProtocol: launcher.protocol,
        }).pipe(Effect.mapError(denied));
        if (stageOnly) return { targetVersion, method: "boot-service" as const };
        const updateId = yield* launcher.requestUpdate({ targetVersion, dbPath }).pipe(
          Effect.mapError(denied),
          Effect.tap(() => onHandoffAccepted?.() ?? Effect.void),
          Effect.uninterruptible,
        );
        return { targetVersion, method: "boot-service" as const, updateId };
      }),
    });
  }),
);
