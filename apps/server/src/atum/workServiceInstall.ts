import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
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
