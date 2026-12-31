import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import type { BootServiceStep, BootServiceCommandError } from "../cloud/bootService.ts";
import { waitForServiceLauncherExit } from "../serviceLauncher.ts";
import packageJson from "../../package.json" with { type: "json" };
import {
  pinnedRuntimePaths,
  PinnedRuntimeInstallError,
  type ensurePinnedRuntimeInstalled,
} from "../cloud/pinnedRuntime.ts";
import { runStagedServicePreflight } from "../cloud/servicePreflight.ts";
import { SERVICE_LAUNCHER_PROTOCOL } from "../cloud/serviceProtocol.ts";
import * as ProcessRunner from "../processRunner.ts";
import {
  assertRepairVersion,
  assertWorkHome,
  bundledWorkRuntime,
  stageWorkRuntime,
  verifyWorkRuntime,
} from "./workService.ts";

// macOS 15 rejects bootout --wait. Keep the service manager's timeout, but
// require the label and the actual server lock to clear before repair or removal.
export function workLaunchdStep(
  step: BootServiceStep,
  runner: ProcessRunner.ProcessRunner["Service"],
  ownerLock: string,
  Failure: typeof BootServiceCommandError,
): BootServiceStep {
  if (!("command" in step) || step.command !== "launchctl" || step.args[0] !== "bootout") {
    return step;
  }
  const target = step.args.at(-1);
  const failure = (code?: number | null) =>
    new Failure({ step: step.step, exitCode: code ?? undefined });
  return {
    step: step.step,
    timeout: step.timeout ?? Duration.seconds(120),
    run: Effect.gen(function* () {
      if (!target || !/^gui\/\d+\/[^/]+$/.test(target)) return yield* failure();
      const launchctl = (command: string, id: string) =>
        runner
          .run({ command: "launchctl", args: [command, id], timeout: Duration.seconds(5) })
          .pipe(Effect.mapError((cause) => new Failure({ step: step.step, cause })));
      const stopped = yield* launchctl("bootout", target);
      // A pending removal may still be visible. A rejected one is harmless
      // only when the job is already absent from an existing GUI domain.
      for (;;) {
        const job = yield* launchctl("print", target);
        if (job.code === 113) break;
        if (stopped.code !== 0 && stopped.code !== 36) return yield* failure(stopped.code);
        if (job.code !== 0) return yield* failure(job.code);
        yield* Effect.sleep(Duration.millis(100));
      }
      const domain = yield* launchctl("print", target.slice(0, target.lastIndexOf("/")));
      if (domain.code !== 0) return yield* failure(domain.code);
      yield* Effect.tryPromise({
        try: (signal) => waitForServiceLauncherExit(ownerLock, signal),
        catch: (cause) => new Failure({ step: step.step, cause }),
      });
    }),
  };
}

export const ensureBundledRuntime: typeof ensurePinnedRuntimeInstalled = Effect.fn(
  "WorkService.ensureBundledRuntime",
)(function* (input: Parameters<typeof ensurePinnedRuntimeInstalled>[0]) {
  const { baseDir, version, path, platform } = input;
  const runtime = pinnedRuntimePaths(path, baseDir, version, platform);
  yield* Effect.tryPromise({
    try: async () => {
      assertWorkHome(baseDir);
      assertRepairVersion(baseDir, version);
      await verifyWorkRuntime(baseDir, version, bundledWorkRuntime(version).expected);
    },
    catch: (cause) => new PinnedRuntimeInstallError({ step: "work-service-install", cause }),
  });
  yield* input.validate(runtime);
  return runtime;
});

export async function stageCurrentBundle() {
  const baseDir = process.env.T3CODE_HOME ?? "";
  assertWorkHome(baseDir);
  const version = packageJson.version;
  await stageWorkRuntime({
    baseDir,
    version,
    ...bundledWorkRuntime(version),
    preflight: (entryPath) =>
      Effect.runPromise(
        Effect.gen(function* () {
          const path = yield* Path.Path;
          const versionDir = path.dirname(entryPath);
          yield* runStagedServicePreflight({
            runtime: {
              entryPath,
              versionDir,
              sentinelPath: path.join(versionDir, ".install-complete"),
            },
            databasePath: path.join(baseDir, "userdata", "statev2.sqlite"),
            launcherProtocol: SERVICE_LAUNCHER_PROTOCOL,
            targetVersion: version,
            runner: yield* ProcessRunner.ProcessRunner,
          });
        }).pipe(Effect.provide(ProcessRunner.layer.pipe(Layer.provideMerge(NodeServices.layer)))),
      ),
  });
}
