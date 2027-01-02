#!/usr/bin/env node
/** Standalone Atum Work archive packager, keeping upstream `scripts/build-cli-archive.ts` untouched. */
import * as NodeRuntime from "@effect/platform-node/NodeRuntime";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as Config from "effect/Config";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Command, Flag } from "effect/cli";
import { ChildProcess, ChildProcessSpawner } from "effect/process";

import * as HostProcess from "@t3tools/shared/HostProcess";
import { fromYaml } from "@t3tools/shared/schemaYaml";
import { resolveSpawnCommand } from "@t3tools/shared/shell";
import rootPackageJson from "../../package.json" with { type: "json" };
import serverPackageJson from "../../apps/server/package.json" with { type: "json" };

import {
  assertStagedPathWithinStageDir,
  createStagePatchedDependencies,
  createStageWorkspaceConfig,
  pruneOnnxBindings,
  resolveFffNativeDependencies,
  STAGE_INSTALL_ARGS,
} from "../build-desktop-artifact.ts";
import {
  cliArchiveFileName,
  cliArchivePlatformKey,
  cliArchiveStem,
  CliArchiveCommandFailedError,
  CliArchiveInputMissingError,
  CliArchiveNotarizationRejectedError,
} from "../build-cli-archive.ts";
import { selectCliRuntimeExternalDependencies } from "../lib/cli-external-packages.ts";
import { resolveCatalogDependencies } from "../lib/resolve-catalog.ts";
import {
  BETTEROFFICE_RUNTIME_FONT_OVERRIDES,
  filterAtumWorkRuntimeExternals,
  pruneBetterOfficeServerDuplicates,
} from "./pruneBetterOfficeRuntime.ts";
import { writeRuntimeNotices } from "./runtimeNotices.ts";

const BuildPlatform = Schema.Literals(["mac", "linux", "win"]);
const BuildArch = Schema.Literals(["arm64", "x64"]);
type BuildPlatform = typeof BuildPlatform.Type;
type BuildArch = typeof BuildArch.Type;

const WorkspaceConfig = Schema.Struct({
  catalog: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  overrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  patchedDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  allowBuilds: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
});
const decodeWorkspaceConfig = Schema.decodeEffect(fromYaml(WorkspaceConfig));
const decodeJsonString = Schema.decodeEffect(Schema.fromJsonString(Schema.Unknown));
const encodeJsonString = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));
const StageWorkspaceConfig = Schema.Struct({
  enableGlobalVirtualStore: Schema.optional(Schema.Boolean),
  supportedArchitectures: Schema.Struct({
    os: Schema.Array(Schema.String),
    cpu: Schema.Array(Schema.String),
    libc: Schema.optional(Schema.Array(Schema.String)),
  }),
  allowBuilds: Schema.optional(Schema.Record(Schema.String, Schema.Boolean)),
  patchedDependencies: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  overrides: Schema.optional(Schema.Record(Schema.String, Schema.String)),
  nodeLinker: Schema.optional(Schema.Literals(["hoisted"])),
});
const encodeStageWorkspaceConfig = Schema.encodeEffect(fromYaml(StageWorkspaceConfig));

const RepoRoot = Effect.service(Path.Path).pipe(
  Effect.flatMap((path) => path.fromFileUrl(new URL("../..", import.meta.url))),
);

const runCommand = Effect.fn("buildWorkArchive.runCommand")(function* (
  command: ChildProcess.Command,
  label: string,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.isStandardCommand(command)
      ? ChildProcess.make(command.command, command.args, {
          ...command.options,
          stdout: "inherit",
          stderr: "inherit",
        })
      : command,
  );
  const exitCode = Number(yield* child.exitCode);
  if (exitCode !== 0) {
    return yield* new CliArchiveCommandFailedError({ command: label, exitCode });
  }
});

const requireInput = Effect.fn("buildWorkArchive.requireInput")(function* (
  inputPath: string,
  hint: string,
) {
  const fs = yield* FileSystem.FileSystem;
  if (!(yield* fs.exists(inputPath))) {
    return yield* new CliArchiveInputMissingError({ inputPath, hint });
  }
});

export function resolveWorkGzipLevel(raw: string | undefined): 9 | 11 {
  return raw?.trim() === "11" ? 11 : 9;
}

const removeNestedBinDirectories = Effect.fn("buildWorkArchive.removeNestedBinDirectories")(
  function* (
    fs: FileSystem.FileSystem,
    path: Path.Path,
    root: string,
  ): Effect.fn.Return<void, PlatformError.PlatformError> {
    const entries = yield* fs.readDirectoryEntries(root).pipe(Effect.orElseSucceed(() => []));
    for (const { name: entry, type } of entries) {
      const child = path.join(root, entry);
      if (entry === ".bin") {
        yield* fs.remove(child, { recursive: true, force: true });
        continue;
      }
      const kind =
        type === "Unknown"
          ? yield* fs.lstat(child).pipe(
              Effect.map((info) => info.type),
              Effect.orElseSucceed(() => undefined),
            )
          : type;
      if (kind === "Directory") {
        yield* removeNestedBinDirectories(fs, path, child);
      }
    }
  },
);

/** Installed runtimes cannot rely on pnpm's store layout surviving archival. */
export const stageWorkRuntimeExternals = Effect.fn("buildWorkArchive.stageWorkRuntimeExternals")(
  function* (input: {
    readonly repoRoot: string;
    readonly stageDir: string;
    readonly platform: BuildPlatform;
    readonly arch: BuildArch;
    readonly version: string;
    readonly atumWorkSlim?: boolean;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspace = yield* decodeWorkspaceConfig(
      yield* fs.readFileString(path.join(input.repoRoot, "pnpm-workspace.yaml")),
    );
    const catalog = workspace.catalog ?? {};
    const serverDependencies = resolveCatalogDependencies(
      serverPackageJson.dependencies,
      catalog,
      "apps/server",
    );
    const fffNodeVersion = serverDependencies["@ff-labs/fff-node"];
    if (fffNodeVersion === undefined) {
      return yield* new CliArchiveInputMissingError({
        inputPath: "apps/server/package.json#dependencies['@ff-labs/fff-node']",
        hint: "The archive stages fff's platform binary from this version.",
      });
    }
    const selectedExternals = selectCliRuntimeExternalDependencies(serverDependencies);
    const dependencies = {
      ...(input.atumWorkSlim
        ? filterAtumWorkRuntimeExternals(selectedExternals, {
            platform: input.platform,
            arch: input.arch,
          })
        : selectedExternals),
      ...resolveFffNativeDependencies(input.platform, input.arch, fffNodeVersion),
      "@betteroffice/agents": "0.4.0",
    };
    const patchedDependencies = createStagePatchedDependencies(
      workspace.patchedDependencies ?? {},
      dependencies,
    );

    yield* fs.writeFileString(
      path.join(input.stageDir, "package.json"),
      `${yield* encodeJsonString({
        name: "t3-runtime",
        version: input.version,
        private: true,
        packageManager: rootPackageJson.packageManager,
        dependencies,
      })}\n`,
    );
    yield* fs.writeFileString(
      path.join(input.stageDir, "pnpm-workspace.yaml"),
      yield* encodeStageWorkspaceConfig({
        ...createStageWorkspaceConfig({
          platform: input.platform,
          arch: input.arch,
          ...(workspace.allowBuilds ? { allowBuilds: workspace.allowBuilds } : {}),
          patchedDependencies,
          overrides: {
            ...BETTEROFFICE_RUNTIME_FONT_OVERRIDES,
            ...resolveCatalogDependencies(workspace.overrides ?? {}, catalog, "apps/server"),
          },
        }),
        nodeLinker: "hoisted",
      }),
    );
    if (Object.keys(patchedDependencies).length > 0) {
      yield* fs.copy(path.join(input.repoRoot, "patches"), path.join(input.stageDir, "patches"));
    }

    const install = yield* resolveSpawnCommand("vp", [...STAGE_INSTALL_ARGS]);
    yield* runCommand(
      ChildProcess.make(install.command, install.args, {
        cwd: input.stageDir,
        shell: install.shell,
        stdout: "inherit",
        stderr: "inherit",
      }),
      "vp install --prod (work archive runtime externals)",
    );

    if ("onnxruntime-node" in dependencies) {
      yield* pruneOnnxBindings(input.stageDir, input.platform, input.arch);
    }
    const platformKey = cliArchivePlatformKey(input.platform, input.arch);
    const prebuildsDir = path.join(input.stageDir, "node_modules/node-pty/prebuilds");
    const foreignPrebuilds = (yield* fs
      .readDirectory(prebuildsDir)
      .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []))).filter(
      (entry) => entry !== platformKey,
    );
    if (foreignPrebuilds.length > 0) {
      yield* assertStagedPathWithinStageDir(
        input.stageDir,
        prebuildsDir,
        "prune node-pty prebuilds",
      );
    }
    for (const entry of [
      "package.json",
      "pnpm-workspace.yaml",
      "pnpm-lock.yaml",
      "patches",
      "node_modules/.pnpm",
      "node_modules/.modules.yaml",
      "node_modules/.pnpm-workspace-state-v1.json",
      "node_modules/.bin",
      ...foreignPrebuilds.map((entry) => `node_modules/node-pty/prebuilds/${entry}`),
    ]) {
      yield* fs.remove(path.join(input.stageDir, entry), { recursive: true, force: true });
    }
    yield* removeNestedBinDirectories(fs, path, path.join(input.stageDir, "node_modules"));
  },
);

/** Stages built web client assets, pruning sourcemaps, unused `.vite/` manifests, and whitespace in license JSON. */
export const stageWorkWebClient = Effect.fn("buildWorkArchive.stageWorkWebClient")(function* (
  source: string,
  target: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  yield* fs.copy(source, target);
  yield* fs.remove(path.join(target, ".vite"), { recursive: true, force: true });
  const maps = (yield* fs.readDirectory(target, { recursive: true })).filter((entry) =>
    entry.endsWith(".map"),
  );
  for (const entry of maps) {
    yield* fs.remove(path.join(target, entry), { force: true });
  }
  const licensePath = path.join(target, "third-party-licenses.json");
  if (yield* fs.exists(licensePath)) {
    const raw = yield* fs.readFileString(licensePath);
    const minified = yield* decodeJsonString(raw).pipe(Effect.flatMap(encodeJsonString));
    if (minified.length < raw.length) {
      yield* fs.writeFileString(licensePath, minified);
    }
  }
});

const MATRIX_BRIDGE_REQUIRED_FILES = ["bridge.mjs", "engine-child.mjs"] as const;
const MATRIX_BRIDGE_FORBIDDEN_FILE = "engine-host.mjs";

const validateMatrixBridgeDirectory = Effect.fn("buildWorkArchive.validateMatrixBridgeDirectory")(
  function* (
    fs: FileSystem.FileSystem,
    path: Path.Path,
    dir: string,
  ): Effect.fn.Return<void, PlatformError.PlatformError | CliArchiveInputMissingError> {
    const entries = (yield* fs.readDirectory(dir)).toSorted();
    for (const entry of entries) {
      const fullPath = path.join(dir, entry);
      const stat = yield* fs.lstat(fullPath);
      if (entry === MATRIX_BRIDGE_FORBIDDEN_FILE) {
        return yield* new CliArchiveInputMissingError({
          inputPath: fullPath,
          hint: "ATUM_WORK_MATRIX_BRIDGE_DIR must never contain proof-only engine-host.mjs.",
        });
      }
      if (stat.type === "SymbolicLink") {
        return yield* new CliArchiveInputMissingError({
          inputPath: fullPath,
          hint: "ATUM_WORK_MATRIX_BRIDGE_DIR must not contain symlinks inside the staged tree.",
        });
      }
      if (stat.type === "Directory") {
        yield* validateMatrixBridgeDirectory(fs, path, fullPath);
      } else if (stat.type !== "File") {
        return yield* new CliArchiveInputMissingError({
          inputPath: fullPath,
          hint: `Unsupported entry type (${stat.type}) in ATUM_WORK_MATRIX_BRIDGE_DIR.`,
        });
      }
    }
  },
);

/**
 * Validates and stages an optional `matrix-bridge` directory into the archive
 * before signing and hashing so macOS codesigning and `runtimeDigest` cover it.
 */
export const stageWorkMatrixBridge = Effect.fn("buildWorkArchive.stageWorkMatrixBridge")(function* (
  sourceDir: string,
  targetDir: string,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const rootStat = yield* fs.lstat(sourceDir).pipe(Effect.option);
  if (Option.isNone(rootStat)) {
    return yield* new CliArchiveInputMissingError({
      inputPath: sourceDir,
      hint: "ATUM_WORK_MATRIX_BRIDGE_DIR must point to an existing directory.",
    });
  }
  if (rootStat.value.type !== "Directory") {
    return yield* new CliArchiveInputMissingError({
      inputPath: sourceDir,
      hint: "ATUM_WORK_MATRIX_BRIDGE_DIR must be a real directory, not a symlink or file.",
    });
  }

  const forbiddenPath = path.join(sourceDir, MATRIX_BRIDGE_FORBIDDEN_FILE);
  const forbiddenPresent = yield* fs.lstat(forbiddenPath).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (forbiddenPresent) {
    return yield* new CliArchiveInputMissingError({
      inputPath: forbiddenPath,
      hint: "ATUM_WORK_MATRIX_BRIDGE_DIR must never contain proof-only engine-host.mjs.",
    });
  }

  for (const requiredFile of MATRIX_BRIDGE_REQUIRED_FILES) {
    const filePath = path.join(sourceDir, requiredFile);
    const stat = yield* fs.lstat(filePath).pipe(Effect.option);
    if (Option.isNone(stat)) {
      return yield* new CliArchiveInputMissingError({
        inputPath: filePath,
        hint: `ATUM_WORK_MATRIX_BRIDGE_DIR must contain ${requiredFile}.`,
      });
    }
    if (stat.value.type !== "File") {
      return yield* new CliArchiveInputMissingError({
        inputPath: filePath,
        hint: `${requiredFile} inside ATUM_WORK_MATRIX_BRIDGE_DIR must be a regular file, not a symlink or directory.`,
      });
    }
  }

  const sourceNodeModules = path.join(sourceDir, "node_modules");
  const nodeModulesStat = yield* fs.lstat(sourceNodeModules).pipe(Effect.option);
  if (Option.isSome(nodeModulesStat)) {
    if (nodeModulesStat.value.type !== "Directory") {
      return yield* new CliArchiveInputMissingError({
        inputPath: sourceNodeModules,
        hint: "node_modules inside ATUM_WORK_MATRIX_BRIDGE_DIR must be a real directory, not a symlink.",
      });
    }
    yield* validateMatrixBridgeDirectory(fs, path, sourceNodeModules);
  }

  yield* fs.makeDirectory(targetDir, { recursive: true });
  for (const requiredFile of MATRIX_BRIDGE_REQUIRED_FILES) {
    yield* fs.copyFile(path.join(sourceDir, requiredFile), path.join(targetDir, requiredFile));
  }
  if (Option.isSome(nodeModulesStat)) {
    yield* fs.copy(sourceNodeModules, path.join(targetDir, "node_modules"));
  }
  yield* validateMatrixBridgeDirectory(fs, path, targetDir);
});

const MacSigningConfig = Config.all({
  identity: Config.String("T3CODE_CLI_MAC_SIGN_IDENTITY").pipe(Config.option),
  // oxlint-disable-next-line t3code/prefer-redacted-config -- not the key: notarytool's --key takes the path of the .p8 file
  appleApiKey: Config.String("APPLE_API_KEY").pipe(Config.option),
  appleApiKeyId: Config.String("APPLE_API_KEY_ID").pipe(Config.option),
  appleApiIssuer: Config.String("APPLE_API_ISSUER").pipe(Config.option),
  gzipLevel: Config.String("ATUM_WORK_GZIP_LEVEL").pipe(Config.option),
});

const NotarySubmission = Schema.Struct({
  id: Schema.NonEmptyString,
  status: Schema.optional(Schema.String),
});
const rejectedNotaryStatuses: ReadonlySet<string> = new Set(["Invalid", "Rejected"]);
const decodeNotarySubmission = Schema.decodeEffect(Schema.fromJsonString(NotarySubmission));

const resolveNotaryCredentials = Effect.fn("buildWorkArchive.resolveNotaryCredentials")(
  function* () {
    const signing = yield* MacSigningConfig;
    const identity = Option.getOrUndefined(signing.identity)?.trim() || "-";
    const key = Option.getOrUndefined(signing.appleApiKey);
    const keyId = Option.getOrUndefined(signing.appleApiKeyId);
    const issuer = Option.getOrUndefined(signing.appleApiIssuer);
    const credentials =
      identity !== "-" && key && keyId && issuer
        ? Option.some(["--key", key, "--key-id", keyId, "--issuer", issuer])
        : Option.none<ReadonlyArray<string>>();
    return {
      identity,
      credentials,
      gzipLevel: resolveWorkGzipLevel(Option.getOrUndefined(signing.gzipLevel)),
    };
  },
);

const notarytool = Effect.fn("buildWorkArchive.notarytool")(function* (
  args: ReadonlyArray<string>,
  credentials: ReadonlyArray<string>,
) {
  const spawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const child = yield* spawner.spawn(
    ChildProcess.make("xcrun", ["notarytool", ...args, ...credentials, "--output-format", "json"], {
      stdout: "pipe",
      stderr: "inherit",
    }),
  );
  const [stdout, exitCode] = yield* Effect.all(
    [Stream.mkString(Stream.decodeText(child.stdout)), child.exitCode],
    { concurrency: "unbounded" },
  );
  const submission = yield* decodeNotarySubmission(stdout).pipe(Effect.option);
  const status = Option.getOrUndefined(submission)?.status;
  if (Option.isSome(submission) && status !== undefined && rejectedNotaryStatuses.has(status)) {
    yield* runCommand(
      ChildProcess.make("xcrun", ["notarytool", "log", submission.value.id, ...credentials]),
      "notarytool log",
    ).pipe(Effect.ignore);
    return yield* new CliArchiveNotarizationRejectedError({
      submissionId: submission.value.id,
      status,
    });
  }
  if (Number(exitCode) !== 0 || Option.isNone(submission)) {
    return yield* new CliArchiveCommandFailedError({
      command: `notarytool ${args[0]}`,
      exitCode: Number(exitCode),
    });
  }
  return submission.value;
}, Effect.scoped);

const requireAccepted = Effect.fn("buildWorkArchive.requireAccepted")(function* (
  submission: typeof NotarySubmission.Type,
) {
  if (submission.status !== "Accepted") {
    return yield* new CliArchiveNotarizationRejectedError({
      submissionId: submission.id,
      status: submission.status ?? "without a status",
    });
  }
  yield* Effect.log(`[work-archive] Notarized t3 (${submission.id}).`);
});

export const signMacWorkArchiveContents = Effect.fn("buildWorkArchive.signMacWorkArchiveContents")(
  function* (input: {
    readonly repoRoot: string;
    readonly contentDir: string;
    readonly executablePath: string;
    readonly notarySubmissionFile: Option.Option<string>;
  }) {
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const { identity, credentials } = yield* resolveNotaryCredentials();
    const deferred = Option.getOrUndefined(input.notarySubmissionFile);
    if (deferred !== undefined) yield* fs.remove(deferred, { force: true });

    const entitlements = path.join(input.repoRoot, "apps/server/resources/cli-entitlements.plist");
    const libraries = (yield* fs.readDirectory(input.contentDir, { recursive: true }))
      .filter(
        (entry) =>
          entry.endsWith(".node") ||
          entry.endsWith(".dylib") ||
          entry.endsWith("spawn-helper") ||
          entry.endsWith("t3-resource-monitor"),
      )
      .map((entry) => path.join(input.contentDir, entry));

    // Strip local symbols (-x keeps all global/N-API exports) from staged native addons/helpers
    // before codesign, leaving the Node SEA executable untouched so its embedded blob stays intact.
    yield* Effect.forEach(
      libraries,
      (target) =>
        runCommand(
          ChildProcess.make("strip", ["-x", target]),
          `strip -x ${path.relative(input.contentDir, target)}`,
        ),
      { concurrency: 4, discard: true },
    );

    yield* Effect.forEach(
      libraries,
      (target) =>
        runCommand(
          ChildProcess.make("codesign", [
            "--force",
            "--sign",
            identity,
            ...(identity === "-" ? [] : ["--options", "runtime", "--timestamp"]),
            target,
          ]),
          `codesign ${path.relative(input.contentDir, target)}`,
        ),
      { concurrency: 4, discard: true },
    );

    yield* runCommand(
      ChildProcess.make("codesign", [
        "--force",
        "--sign",
        identity,
        ...(identity === "-" ? [] : ["--options", "runtime", "--timestamp"]),
        "--entitlements",
        entitlements,
        input.executablePath,
      ]),
      `codesign ${path.relative(input.contentDir, input.executablePath)}`,
    );
    if (identity === "-") {
      yield* Effect.log("[work-archive] Signed ad hoc (no T3CODE_CLI_MAC_SIGN_IDENTITY).");
      return;
    }
    if (Option.isNone(credentials)) {
      yield* Effect.logWarning(
        "[work-archive] Developer ID signed but not notarized (missing APPLE_API_KEY*).",
      );
      return;
    }
    const notarizeZip = path.join(path.dirname(input.executablePath), ".notarize-t3.zip");
    yield* runCommand(
      ChildProcess.make("ditto", ["-c", "-k", "--keepParent", input.executablePath, notarizeZip]),
      "ditto (notarization zip)",
    );
    const submission = yield* notarytool(
      ["submit", notarizeZip, ...(deferred === undefined ? ["--wait"] : [])],
      credentials.value,
    ).pipe(Effect.ensuring(fs.remove(notarizeZip, { force: true }).pipe(Effect.ignore)));
    if (deferred === undefined) {
      yield* requireAccepted(submission);
      return;
    }
    yield* fs.writeFileString(deferred, submission.id);
    yield* Effect.log(
      `[work-archive] Submitted t3 for notarization (${submission.id}). Run await-notarization before publishing.`,
    );
  },
);

export const buildWorkArchive = Effect.fn("buildWorkArchive.buildWorkArchive")(function* (input: {
  readonly platform: BuildPlatform;
  readonly arch: BuildArch;
  readonly version: string;
  readonly outputDir: string;
  readonly resourceMonitorDir: Option.Option<string>;
  readonly noticeDir: Option.Option<string>;
  readonly notarySubmissionFile: Option.Option<string>;
  readonly atumWorkSlim?: boolean;
}) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const repoRoot = yield* RepoRoot;
  const serverDir = path.join(repoRoot, "apps/server");
  const executableName = input.platform === "win" ? "t3.exe" : "t3";
  const targetKey = `${input.platform === "mac" ? "darwin" : input.platform}-${input.arch}`;
  const targetExecutable = path.join(
    serverDir,
    "dist-exe",
    `t3-${targetKey}${input.platform === "win" ? ".exe" : ""}`,
  );
  const hostPlatform = yield* HostProcess.Platform;
  const hostKey = `${hostPlatform === "win32" ? "win" : hostPlatform}-${yield* HostProcess.Architecture}`;
  const builtExecutable = (yield* fs.exists(targetExecutable))
    ? targetExecutable
    : targetKey === hostKey
      ? path.join(serverDir, "dist-exe", executableName)
      : targetExecutable;
  const webClient = path.join(serverDir, "dist/client");
  const resourceMonitorDir = Option.getOrElse(input.resourceMonitorDir, () =>
    path.join(serverDir, "dist/resource-monitor"),
  );

  yield* requireInput(
    builtExecutable,
    `Run \`node apps/server/scripts/cli.ts build-exe${targetKey === hostKey ? "" : ` --target ${targetKey}`}\` first.`,
  );
  yield* requireInput(path.join(webClient, "index.html"), "Run `vp run --filter t3 build` first.");
  yield* requireInput(
    resourceMonitorDir,
    "Build the resource monitor or pass --resource-monitor-dir.",
  );

  const stem = cliArchiveStem(input.version, input.platform, input.arch);
  const stageRoot = yield* fs.makeTempDirectoryScoped({ prefix: "atum-work-archive-" });
  const contentDir = path.join(stageRoot, stem);
  yield* fs.makeDirectory(contentDir, { recursive: true });

  yield* Effect.log(`[work-archive] Staging ${stem}...`);
  yield* fs.copyFile(builtExecutable, path.join(contentDir, executableName));
  yield* stageWorkWebClient(webClient, path.join(contentDir, "client"));
  yield* fs.copy(resourceMonitorDir, path.join(contentDir, "resource-monitor"));
  yield* stageWorkRuntimeExternals({
    repoRoot,
    stageDir: contentDir,
    platform: input.platform,
    arch: input.arch,
    version: input.version,
    atumWorkSlim: input.atumWorkSlim ?? false,
  });

  const pruned = yield* Effect.promise(() =>
    pruneBetterOfficeServerDuplicates(path.join(contentDir, "node_modules"), {
      linkClientFonts: input.platform === "mac" && Option.isSome(input.noticeDir),
      platform: input.platform,
      arch: input.arch,
      atumWorkSlim: input.atumWorkSlim ?? false,
    }),
  );
  if (pruned.bytesReclaimed > 0) {
    yield* Effect.log(
      `[work-archive] Pruned server runtime duplicates: ${pruned.removedDirs.length} dirs, ${pruned.removedFiles} files (${(pruned.bytesReclaimed / 1e6).toFixed(1)} MB uncompressed).`,
    );
  }

  if (Option.isSome(input.noticeDir)) {
    const target = path.join(contentDir, "licenses");
    yield* fs.copy(input.noticeDir.value, target);
    for (const notice of ["LICENSE", "NOTICE"]) {
      yield* fs.copyFile(path.join(repoRoot, notice), path.join(contentDir, notice));
    }
    if (input.platform === "mac") {
      const workCli = path.join(contentDir, "atum");
      yield* fs.copyFile(path.join(repoRoot, "scripts/atum-work/atum"), workCli);
      yield* fs.chmod(workCli, 0o755);
    }
    yield* Effect.promise(() => writeRuntimeNotices(contentDir, repoRoot));
  }

  const rawMatrixBridgeDir = Option.getOrUndefined(
    yield* Config.String("ATUM_WORK_MATRIX_BRIDGE_DIR").pipe(Config.option),
  )?.trim();
  if (rawMatrixBridgeDir) {
    yield* stageWorkMatrixBridge(rawMatrixBridgeDir, path.join(contentDir, "matrix-bridge"));
  }

  const executablePath = path.join(contentDir, executableName);
  if (input.platform === "mac") {
    yield* signMacWorkArchiveContents({
      repoRoot,
      contentDir,
      executablePath,
      notarySubmissionFile: input.notarySubmissionFile,
    });
  }
  if (input.platform !== "win") {
    yield* fs.chmod(executablePath, 0o755);
  }

  yield* fs.makeDirectory(input.outputDir, { recursive: true });
  const archivePath = path.join(
    input.outputDir,
    cliArchiveFileName(input.version, input.platform, input.arch),
  );
  yield* fs.remove(archivePath, { force: true });

  const { gzipLevel } = yield* resolveNotaryCredentials();
  const hasPigz = yield* runCommand(
    ChildProcess.make("sh", ["-c", "command -v pigz >/dev/null"]),
    "detect pigz",
  ).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  const pigzProgram = `pigz -${String(gzipLevel)}`;
  yield* runCommand(
    ChildProcess.make(
      "tar",
      [
        ...(input.platform === "linux" ? ["--hard-dereference"] : []),
        ...(hasPigz ? [`--use-compress-program=${pigzProgram}`, "-cf"] : ["-czf"]),
        archivePath,
        "-C",
        stageRoot,
        stem,
      ],
      {
        env: {
          ...process.env,
          GZIP: "-9",
        },
      },
    ),
    hasPigz ? `tar (${pigzProgram})` : "tar (gzip -9)",
  );

  const stat = yield* fs.stat(archivePath);
  yield* Effect.log(`[work-archive] Wrote ${archivePath} (${String(stat.size)} bytes).`);
  return archivePath;
});

const command = Command.make(
  "build-work-archive",
  {
    platform: Flag.Literals("platform", BuildPlatform.literals),
    arch: Flag.Literals("arch", BuildArch.literals),
    version: Flag.String("version").pipe(
      Flag.withDescription("Release version for the archive name."),
    ),
    outputDir: Flag.String("output-dir").pipe(Flag.withDefault("release-cli")),
    resourceMonitorDir: Flag.String("resource-monitor-dir").pipe(
      Flag.withDescription(
        "Directory laid out like dist/resource-monitor (defaults to apps/server/dist/resource-monitor).",
      ),
      Flag.optional,
    ),
    noticeDir: Flag.String("notice-dir").pipe(
      Flag.withDescription("Copy standalone runtime notices beside the executable."),
      Flag.optional,
    ),
    notarySubmissionFile: Flag.String("notary-submission-file").pipe(
      Flag.withDescription(
        "macOS: submit for notarization without waiting and write the submission id here.",
      ),
      Flag.optional,
    ),
    atumWorkSlim: Flag.Boolean("atum-work-slim").pipe(
      Flag.withDefault(false),
      Flag.withDescription(
        "Omit optional cleanup, math narration and Electron-only externals from Atum Work.",
      ),
    ),
  },
  (input) => buildWorkArchive(input).pipe(Effect.scoped),
).pipe(Command.withDescription("Package the Atum Work single-executable archive."));

if (import.meta.main) {
  Command.run(command, { version: "0.0.0" }).pipe(
    Effect.provide(Layer.mergeAll(Logger.layer([Logger.consolePretty()]), NodeServices.layer)),
    NodeRuntime.runMain,
  );
}
