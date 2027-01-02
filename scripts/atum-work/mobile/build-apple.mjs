#!/usr/bin/env node
// Atum Work graft Apple producer build (plan §2.2, §2.4), build host only. Usage: --out <dir>
// [--dry-run] [--skip-install] [--install-filter] [--simulator-arm64-only] | --restore.
// Stages graft configs under a journal, always restores upstream, writes the SwiftPM package,
// storageManifest.json and receipt.json. See docs/atum/mobile-graft.md.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { ratexSources } from "./apple-provenance.mjs";
import {
  loadModulesFromSourceMap,
  verifyModuleGraph,
  verifyArtifact,
} from "./verify-module-graph.mjs";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const WORKSPACE_ROOT = NodePath.resolve(scriptDir, "../../..");
export const PROJECT_ROOT = NodePath.join(WORKSPACE_ROOT, "apps/mobile");
export const PACKAGE_NAME = "AtumWorkMobile";
export const BUILD_HOST_PATTERN = /mac-?mini/i;
const JOURNAL = ".atum-graft-staging.json";

// Upstream Ghostty debug objects otherwise transfer the builder's home path to
// our dSYMs. Keep the originals outside the xcframework until journal recovery.
export const terminalSteps = ["ios-arm64", "ios-arm64-simulator"].map((slice) => ({
  kind: "strip",
  file: `modules/t3-terminal/Vendor/libghostty-vt/ghostty-vt.xcframework/${slice}/libghostty-vt-fat.a`,
  backup: `.atum-ghostty-${slice}.a`,
}));

function stageTerminal(file, original) {
  const symbols = (input) => {
    const names = capture("xcrun", ["nm", "-gjU", input]);
    if (!names || capture("xcrun", ["lipo", "-archs", input]) !== "arm64")
      throw new Error("Invalid arm64 terminal archive.");
    return names.split("\n").sort().join("\n");
  };
  const before = symbols(original);
  NodeChildProcess.execFileSync("xcrun", ["strip", "-S", "-o", file, original]);
  if (symbols(file) !== before) throw new Error("Terminal symbols changed.");
  return { original: sha256(original), staged: sha256(file) };
}

/** The staged files. Shims only import the committed overlay; nothing is generated from templates. */
export function stagingPlan(projectRoot = PROJECT_ROOT, stagedPackageJson) {
  return [
    {
      kind: "move",
      file: "app.config.ts",
      aside: "app.config.upstream.ts",
      shim:
        "// Staged by scripts/atum-work/mobile/build-apple.mjs; restored after the build.\n" +
        'import upstream from "./app.config.upstream.ts";\n' +
        'import { toAtumGraftConfig } from "./app.config.atum.ts";\n\n' +
        "export default toAtumGraftConfig(upstream);\n",
    },
    {
      kind: "move",
      file: "metro.config.js",
      aside: "metro.config.upstream.js",
      // Expo's `export:embed` (and Xcode's bundle phase) ignore `--config`; the shim is the seam.
      shim:
        "// Staged by scripts/atum-work/mobile/build-apple.mjs; restored after the build.\n" +
        'module.exports = require("./metro.config.atum.js");\n',
    },
    {
      kind: "replace",
      file: "package.json",
      backup: "package.json.atum-upstream",
      contents: stagedPackageJson,
    },
  ].map((step) => ({ ...step, projectRoot }));
}

export async function stagedPackageJsonText(projectRoot = PROJECT_ROOT) {
  const { toAtumGraftPackageJson } = await import(
    NodeURL.pathToFileURL(NodePath.join(projectRoot, "app.config.atum.ts")).href
  );
  const pkg = JSON.parse(NodeFS.readFileSync(NodePath.join(projectRoot, "package.json"), "utf8"));
  return `${JSON.stringify(toAtumGraftPackageJson(pkg), null, 2)}\n`;
}

export function applyStaging(plan, projectRoot = PROJECT_ROOT) {
  const journalPath = NodePath.join(projectRoot, JOURNAL);
  if (NodeFS.existsSync(journalPath)) {
    throw new Error(`A previous staging was not restored (${JOURNAL}); run with --restore first.`);
  }
  const done = plan.map(({ kind, file, aside, backup }) => ({ kind, file, aside, backup }));
  for (const step of done) {
    const backup = NodePath.join(projectRoot, step.aside ?? step.backup);
    if (NodeFS.existsSync(backup)) throw new Error("Refusing to overwrite " + backup);
  }
  // Write ahead once. Every step uses an atomic rename before creating a replacement.
  NodeFS.writeFileSync(journalPath, JSON.stringify(done), { flag: "wx" });
  const terminal = [];
  try {
    for (const step of plan) {
      const file = NodePath.join(projectRoot, step.file);
      const original = NodePath.join(projectRoot, step.aside ?? step.backup);
      NodeFS.renameSync(file, original);
      if (step.kind === "strip") terminal.push(stageTerminal(file, original));
      else NodeFS.writeFileSync(file, step.shim ?? step.contents);
    }
    return terminal;
  } catch (error) {
    restoreStaging(projectRoot);
    throw error;
  }
}

/** Undo every journaled step, newest first. Safe to call when nothing is staged. */
export function restoreStaging(projectRoot = PROJECT_ROOT) {
  const journalPath = NodePath.join(projectRoot, JOURNAL);
  if (!NodeFS.existsSync(journalPath)) return false;
  const done = JSON.parse(NodeFS.readFileSync(journalPath, "utf8"));
  const allowed = [...stagingPlan(projectRoot, ""), ...terminalSteps];
  if (
    !Array.isArray(done) ||
    !done.every(
      (step, i) =>
        allowed[i] &&
        ["kind", "file", "aside", "backup"].every((key) => step[key] === allowed[i][key]),
    )
  )
    throw new Error("Invalid staging journal");
  for (const step of [...done].reverse()) {
    const file = NodePath.join(projectRoot, step.file);
    const original = NodePath.join(projectRoot, step.aside ?? step.backup);
    if (NodeFS.existsSync(original)) NodeFS.renameSync(original, file);
  }
  NodeFS.unlinkSync(journalPath);
  return true;
}

const sha256 = (file) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");

/** Wait for the staged command to stop before finally restores its inputs. */
async function runBuildStep([command, args, cwd], env) {
  console.log("$ " + [command, ...args].join(" "));
  await new Promise((resolve, reject) => {
    const child = NodeChildProcess.spawn(command, args, { cwd, env, stdio: "inherit" });
    let interrupted = false;
    const stop = () => {
      interrupted = true;
      child.kill("SIGTERM");
    };
    process.on("SIGINT", stop);
    process.on("SIGTERM", stop);
    child.once("error", reject);
    child.once("close", (code, signal) => {
      process.off("SIGINT", stop);
      process.off("SIGTERM", stop);
      if (interrupted || code !== 0)
        reject(new Error(command + " failed or interrupted (" + String(signal ?? code) + ")"));
      else resolve();
    });
  });
}

function run(command, args, options = {}) {
  console.log(`$ ${[command, ...args].join(" ")}`);
  const result = NodeChildProcess.spawnSync(command, args, { stdio: "inherit", ...options });
  if (result.status !== 0) {
    throw new Error(
      `${command} ${args[0] ?? ""} failed with exit ${String(result.status ?? result.signal)}`,
    );
  }
}

function capture(command, args, options = {}) {
  const result = NodeChildProcess.spawnSync(command, args, { encoding: "utf8", ...options });
  return result.status === 0 ? result.stdout.trim() : null;
}

function readVersion(name, from = PROJECT_ROOT) {
  try {
    return JSON.parse(
      NodeFS.readFileSync(NodePath.join(from, "node_modules", name, "package.json"), "utf8"),
    ).version;
  } catch {
    return null;
  }
}

export function listFiles(root, predicate, found = []) {
  if (!NodeFS.existsSync(root)) return found;
  for (const entry of NodeFS.readdirSync(root, { withFileTypes: true })) {
    const full = NodePath.join(root, entry.name);
    if (predicate(full, entry)) found.push(full);
    if (entry.isDirectory() && !entry.isSymbolicLink()) listFiles(full, predicate, found);
  }
  return found;
}

// Node's recursive copy can turn the three upstream Catalyst links into
// absolute references to Pods. Preserve the published, self-contained layout.
export function restoreHermesLinks(packageDir, projectRoot = PROJECT_ROOT) {
  const catalyst = "hermesvm.xcframework/ios-arm64_x86_64-maccatalyst/hermesvm.framework";
  const source = NodePath.join(
    projectRoot,
    "ios/Pods/hermes-engine/destroot/Library/Frameworks/universal",
    catalyst,
  );
  const dest = NodePath.join(packageDir, "xcframeworks", catalyst);
  for (const [leaf, target] of [
    ["Versions/Current", "1"],
    ["Resources", "Versions/Current/Resources"],
    ["hermesvm", "Versions/Current/hermesvm"],
  ]) {
    const link = NodePath.join(dest, leaf);
    const original = NodePath.join(source, leaf);
    const value = NodeFS.readlinkSync(link);
    const expected = NodePath.resolve(NodePath.dirname(original), target);
    if (
      NodeFS.readlinkSync(original) !== target ||
      ![target, expected, NodeFS.realpathSync(expected)].includes(value) ||
      NodeFS.realpathSync(NodePath.dirname(link)) !==
        NodePath.join(
          NodeFS.realpathSync(packageDir),
          NodePath.relative(packageDir, NodePath.dirname(link)),
        )
    )
      throw new Error("Unexpected Hermes link.");
    if (value !== target) {
      NodeFS.unlinkSync(link);
      NodeFS.symlinkSync(target, link);
    }
  }
}

/** One record per xcframework: zip for SwiftPM, checksums, per-slice minos and size. */
function describeFrameworks(artifactsDir, zipDir) {
  NodeFS.mkdirSync(zipDir, { recursive: true });
  const frameworks = listFiles(
    artifactsDir,
    (file, entry) => entry.isDirectory() && file.endsWith(".xcframework"),
  );
  return frameworks.map((xcframework) => {
    const name = NodePath.basename(xcframework, ".xcframework");
    const zip = NodePath.join(zipDir, `${name}.xcframework.zip`);
    run("ditto", ["-c", "-k", "--sequesterRsrc", "--keepParent", xcframework, zip]);
    const slices = NodeFS.readdirSync(xcframework, { withFileTypes: true })
      .filter((entry) => entry.isDirectory() && entry.name.startsWith("ios-"))
      .map((slice) => {
        const binary = NodePath.join(xcframework, slice.name, `${name}.framework`, name);
        const build = NodeFS.existsSync(binary)
          ? capture("xcrun", ["vtool", "-show-build", binary])
          : null;
        return {
          slice: slice.name,
          sizeBytes: NodeFS.existsSync(binary) ? NodeFS.statSync(binary).size : null,
          minos: build
            ? [...new Set([...build.matchAll(/minos\s+(\S+)/g)].map((m) => m[1]))]
            : null,
        };
      });
    const swiftpmChecksum = capture("swift", ["package", "compute-checksum", zip]);
    const digest = sha256(zip);
    if (
      swiftpmChecksum !== digest ||
      !slices.length ||
      slices.some((slice) => !slice.sizeBytes || !slice.minos?.length)
    )
      throw new Error("Incomplete checksum or iOS slice metadata for " + name);
    return {
      name,
      sha256: digest,
      swiftpmChecksum,
      slices,
    };
  });
}

/**
 * Opt-in low-disk mode for the 8 GiB build host. expo-brownfield 58.0.20 runs one fixed
 * `xcodebuild` (both generic destinations, no `-jobs` or `ARCHS` passthrough), so the only
 * non-invasive lever is `XCODE_XCCONFIG_FILE`, which xcodebuild applies above every target's
 * settings. Excluding x86_64 halves the simulator slice; Apple Silicon simulators need only arm64.
 */
export const ARM64_SIMULATOR_XCCONFIG = "EXCLUDED_ARCHS[sdk=iphonesimulator*] = x86_64\n";

export function composeSimulatorXcconfig(baseXcconfig) {
  const base = baseXcconfig?.trim();
  if (!base) return ARM64_SIMULATOR_XCCONFIG;
  const resolved = NodeFS.realpathSync(base);
  if (/[\r\n"]/.test(resolved)) throw new Error("Invalid XCODE_XCCONFIG_FILE path.");
  return `#include "${resolved}"\n${ARM64_SIMULATOR_XCCONFIG}`;
}

export function parseArgs(argv) {
  const args = {
    out: null,
    dryRun: false,
    restore: false,
    skipInstall: false,
    installFilter: false,
    simulatorArm64Only: false,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--out") args.out = NodePath.resolve(argv[++index] ?? "");
    else if (arg === "--dry-run") args.dryRun = true;
    else if (arg === "--restore") args.restore = true;
    else if (arg === "--skip-install") args.skipInstall = true;
    // Installs only @t3tools/mobile and its workspace dependencies (same frozen lockfile).
    else if (arg === "--install-filter") args.installFilter = true;
    else if (arg === "--simulator-arm64-only") args.simulatorArm64Only = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  if (args.dryRun && !args.out) args.out = NodePath.join(NodeOS.tmpdir(), "atum-work-dry-run");
  if (!args.restore && !args.out) throw new Error("Pass --out <dir> (outside the repository).");
  if (args.out && !NodePath.relative(WORKSPACE_ROOT, args.out).startsWith(".." + NodePath.sep)) {
    throw new Error("--out must be outside the repository so the tree stays clean.");
  }
  return args;
}

export function inspectSwiftPackage(artifactsDir) {
  const packages = [PACKAGE_NAME, PACKAGE_NAME + "-release"].filter((name) =>
    NodeFS.existsSync(NodePath.join(artifactsDir, name, "Package.swift")),
  );
  if (packages.length !== 1) throw new Error("Expected exactly one Release Swift package");
  const packageDir = NodePath.join(artifactsDir, packages[0]);
  const manifest = NodeFS.readFileSync(NodePath.join(packageDir, "Package.swift"), "utf8");
  for (const name of [PACKAGE_NAME, "hermesvm"]) {
    const relative = "xcframeworks/" + name + ".xcframework";
    if (!manifest.includes(relative) || !NodeFS.existsSync(NodePath.join(packageDir, relative)))
      throw new Error("Missing SwiftPM binary target " + name);
  }
  const root = NodePath.join(packageDir, "xcframeworks", PACKAGE_NAME + ".xcframework");
  const bundles = {};
  for (const slice of NodeFS.readdirSync(root).filter(
    (name) => name.startsWith("ios-") && !name.includes("maccatalyst"),
  )) {
    const platform = slice.includes("simulator") ? "iphonesimulator" : "iphoneos";
    const file = NodePath.join(root, slice, PACKAGE_NAME + ".framework", "main.jsbundle");
    if (bundles[platform] || !NodeFS.existsSync(file))
      throw new Error("Invalid embedded bundle for " + platform);
    bundles[platform] = file;
  }
  if (!bundles.iphoneos || !bundles.iphonesimulator)
    throw new Error("Expected both iOS destinations");
  return { packageDir, bundles };
}

async function build(args) {
  const pkg = JSON.parse(NodeFS.readFileSync(NodePath.join(PROJECT_ROOT, "package.json"), "utf8"));
  const lock = NodeFS.readFileSync(NodePath.join(WORKSPACE_ROOT, "pnpm-lock.yaml"), "utf8");
  // §2.2 step 1 / G0.1: pinned and locked before anything resolves it.
  if (
    pkg.dependencies?.["expo-brownfield"] !== "58.0.20" ||
    !lock.includes("expo-brownfield@58.0.20")
  ) {
    throw new Error(
      "expo-brownfield must be pinned to 58.0.20 in package.json and pnpm-lock.yaml.",
    );
  }
  const plan = [...stagingPlan(PROJECT_ROOT, await stagedPackageJsonText()), ...terminalSteps];
  const artifactsDir = NodePath.join(args.out, "artifacts-release");
  const preflightMap = NodePath.join(args.out, "preflight", "main.jsbundle.map");
  const embeddedDir = NodePath.join(args.out, "embedded");
  const commands = [
    [
      "pnpm",
      [
        "install",
        "--frozen-lockfile",
        ...(args.installFilter ? ["--filter", "@t3tools/mobile..."] : []),
      ],
      WORKSPACE_ROOT,
    ],
    [
      "pnpm",
      [
        "exec",
        "expo",
        "export:embed",
        "--platform",
        "ios",
        "--dev",
        "false",
        "--entry-file",
        "index.atum.ts",
        "--bundle-output",
        NodePath.join(args.out, "preflight", "main.jsbundle"),
        "--sourcemap-output",
        preflightMap,
        "--assets-dest",
        NodePath.join(args.out, "preflight", "assets"),
      ],
      PROJECT_ROOT,
    ],
    ["pnpm", ["exec", "expo", "prebuild", "--clean", "--platform", "ios"], PROJECT_ROOT],
    [
      "pnpm",
      [
        "exec",
        "expo-brownfield",
        "build:ios",
        "--release",
        "--scheme",
        PACKAGE_NAME,
        "--package",
        PACKAGE_NAME,
        "--artifacts",
        artifactsDir,
      ],
      PROJECT_ROOT,
    ],
  ];

  if (args.dryRun) {
    console.log(
      JSON.stringify(
        {
          staging: plan.map(({ kind, file }) => ({ kind, file })),
          commands,
          simulatorArchs: args.simulatorArm64Only ? ["arm64"] : "standard",
        },
        null,
        2,
      ),
    );
    return;
  }
  if (
    // oxlint-disable-next-line t3code/no-global-process-runtime -- one-shot host guard in a build script, outside Effect
    NodeOS.platform() !== "darwin" ||
    !(BUILD_HOST_PATTERN.test(NodeOS.hostname()) || process.env.ATUM_BUILD_HOST === "1")
  ) {
    throw new Error(
      "build-apple.mjs runs on the build host only (nms-mac-mini); set ATUM_BUILD_HOST=1 to override.",
    );
  }
  if (capture("git", ["status", "--porcelain"], { cwd: WORKSPACE_ROOT }) !== "") {
    throw new Error("The worktree must be clean at the commit being built.");
  }
  NodeFS.mkdirSync(args.out, { recursive: true });

  if (
    NodeFS.readdirSync(args.out).length ||
    !NodePath.relative(WORKSPACE_ROOT, NodeFS.realpathSync(args.out)).startsWith(
      ".." + NodePath.sep,
    )
  )
    throw new Error("Use a fresh empty output directory outside the worktree.");
  const env = {
    ...process.env,
    CI: "1",
    ENTRY_FILE: "index.atum.ts",
    EXPO_NO_GIT_STATUS: "1",
  };
  const graphs = { embedded: {} };
  let artifact;
  if (!args.skipInstall) await runBuildStep(commands[0], env);
  if (readVersion("expo-brownfield") !== "58.0.20")
    throw new Error("Installed expo-brownfield is not 58.0.20.");
  // During synchronous graph checks Node dispatches signals at the next event-loop turn.
  // Keep handlers installed until the tracked originals are restored.
  const interrupted = () => {
    process.exitCode = 130;
  };
  process.on("SIGINT", interrupted);
  process.on("SIGTERM", interrupted);
  const terminal = applyStaging(plan);
  try {
    env.NODE_ENV = "production";
    NodeFS.mkdirSync(NodePath.dirname(preflightMap), { recursive: true });
    await runBuildStep(commands[1], env);
    graphs.preflight = verifyModuleGraph({
      modules: loadModulesFromSourceMap(preflightMap, WORKSPACE_ROOT),
    });
    NodeFS.writeFileSync(
      NodePath.join(args.out, "module-graph.preflight.json"),
      `${JSON.stringify(graphs.preflight, null, 2)}\n`,
    );
    if (!graphs.preflight.ok) throw new Error("Module-graph check failed before the native build.");
    verifyArtifact(NodePath.join(args.out, "preflight", "main.jsbundle"), true);
    await runBuildStep(commands[2], env);
    if (!NodeFS.existsSync(NodePath.join(PROJECT_ROOT, "ios/Podfile.lock"))) {
      throw new Error("expo prebuild did not produce ios/Podfile.lock (pod install failed).");
    }
    ratexSources(PROJECT_ROOT);
    NodeFS.mkdirSync(embeddedDir);
    // Both destinations build concurrently. Source a literal expression in Expo's bundle phase,
    // so the platform is resolved by Xcode and no user-controlled path becomes shell code.
    const localEnv = NodePath.join(PROJECT_ROOT, "ios/.xcode.env.local");
    const originalEnv = NodeFS.existsSync(localEnv) ? NodeFS.readFileSync(localEnv) : null;
    try {
      NodeFS.appendFileSync(
        localEnv,
        '\nexport SOURCEMAP_FILE="$PROJECT_DIR/atum-$PLATFORM_NAME.map"\n',
      );
      const xcconfig = NodePath.join(args.out, "atum-arm64-simulator.xcconfig");
      if (args.simulatorArm64Only) {
        NodeFS.writeFileSync(xcconfig, composeSimulatorXcconfig(env.XCODE_XCCONFIG_FILE));
      }
      await runBuildStep(
        commands[3],
        args.simulatorArm64Only ? { ...env, XCODE_XCCONFIG_FILE: xcconfig } : env,
      );
    } finally {
      if (originalEnv === null) NodeFS.rmSync(localEnv, { force: true });
      else NodeFS.writeFileSync(localEnv, originalEnv);
    }
    artifact = inspectSwiftPackage(artifactsDir);
    restoreHermesLinks(artifact.packageDir);
    for (const [platform, bundle] of Object.entries(artifact.bundles)) {
      const embeddedMap = NodePath.join(embeddedDir, platform + ".map");
      NodeFS.copyFileSync(
        NodePath.join(PROJECT_ROOT, "ios", "atum-" + platform + ".map"),
        embeddedMap,
      );
      const graph = verifyModuleGraph({
        modules: loadModulesFromSourceMap(embeddedMap, WORKSPACE_ROOT),
      });
      NodeFS.writeFileSync(
        NodePath.join(args.out, "module-graph." + platform + ".json"),
        JSON.stringify(graph, null, 2) + "\n",
      );
      if (!graph.ok) throw new Error("Embedded module-graph check failed for " + platform);
      verifyArtifact(bundle, true);
      graphs.embedded[platform] = { graph, mapSha256: sha256(embeddedMap) };
    }
  } finally {
    restoreStaging();
    process.off("SIGINT", interrupted);
    process.off("SIGTERM", interrupted);
  }

  const manifestModule = await import(
    NodeURL.pathToFileURL(NodePath.join(PROJECT_ROOT, "src/atum/storageManifest.ts")).href
  );
  const manifestErrors = manifestModule.validateWorkGraftStorageManifest(
    manifestModule.WORK_GRAFT_STORAGE_MANIFEST,
  );
  if (manifestErrors.length > 0)
    throw new Error(`Storage manifest invalid: ${manifestErrors.join("; ")}`);
  const manifestPath = NodePath.join(args.out, "storageManifest.json");
  NodeFS.writeFileSync(manifestPath, manifestModule.serializeWorkGraftStorageManifest());

  for (const bundle of Object.values(artifact.bundles))
    NodeFS.copyFileSync(
      manifestPath,
      NodePath.join(NodePath.dirname(bundle), "storageManifest.json"),
    );
  for (const file of listFiles(artifactsDir, (_file, entry) => entry.isFile()))
    verifyArtifact(file);

  const configModule = await import(
    NodeURL.pathToFileURL(NodePath.join(PROJECT_ROOT, "app.config.atum.ts")).href
  );
  const contracts = NodeFS.readFileSync(
    NodePath.join(WORKSPACE_ROOT, "packages/contracts/src/environment.ts"),
    "utf8",
  );
  const podLock = NodePath.join(PROJECT_ROOT, "ios/Podfile.lock");
  const hermes = NodeFS.existsSync(podLock)
    ? (/^\s+- hermes-engine \(([^)]+)\)/m.exec(NodeFS.readFileSync(podLock, "utf8"))?.[1] ?? null)
    : null;
  // The manifest actually bundled: upstream's, with payment URLs redacted by metro.config.atum.js.
  const licenseModule = NodePath.join(
    PROJECT_ROOT,
    ".generated/atum/third-party-licenses/index.js",
  );
  const overlayFiles = [
    "app.config.atum.ts",
    "metro.config.atum.js",
    "index.atum.ts",
    "src/atum/graftAliases.cjs",
    "src/atum/paymentHosts.cjs",
  ];
  const commit = capture("git", ["rev-parse", "HEAD"], { cwd: WORKSPACE_ROOT });
  const forkSurface = JSON.parse(
    NodeFS.readFileSync(
      NodePath.join(WORKSPACE_ROOT, "scripts/atum-work/fork-surface.json"),
      "utf8",
    ),
  );
  const summarize = (graph) => ({
    ok: graph.ok,
    moduleCount: graph.moduleCount,
    forbidden: graph.forbidden.length,
    contentHits: graph.contentHits.length,
    aliasTargets: graph.aliasTargets,
  });

  const receipt = {
    schema: "atum-work-mobile-build-receipt/1",
    terminal,
    swiftPackage: NodePath.relative(args.out, artifact.packageDir),
    atumWorkCommit: commit,
    upstreamTag: forkSurface.upstreamTag,
    mobileTreeSha: capture("git", ["rev-parse", `${commit}:apps/mobile`], { cwd: WORKSPACE_ROOT }),
    orchestrationProtocolVersion: Number(
      /ORCHESTRATION_PROTOCOL_VERSION = (\d+)/.exec(contracts)?.[1] ?? Number.NaN,
    ),
    versions: {
      expo: readVersion("expo"),
      reactNative: readVersion("react-native"),
      hermes,
      expoBrownfield: readVersion("expo-brownfield"),
      node: process.version,
    },
    pnpmLockSha256: sha256(NodePath.join(WORKSPACE_ROOT, "pnpm-lock.yaml")),
    overlayConfigSha256: Object.fromEntries(
      overlayFiles.map((file) => [file, sha256(NodePath.join(PROJECT_ROOT, file))]),
    ),
    excludedModules: JSON.parse(plan.find((step) => step.file === "package.json").contents).expo
      .autolinking.ios.exclude,
    strippedPlugins: configModule.ATUM_STRIPPED_PLUGINS,
    aliasTableSha256: sha256(NodePath.join(PROJECT_ROOT, "src/atum/graftAliases.cjs")),
    t3StorageManifest: {
      sha256: sha256(manifestPath),
      schemaGaps: manifestModule.ATUM_STORAGE_SCHEMA_GAPS,
    },
    moduleGraph: {
      preflight: summarize(graphs.preflight),
      embedded: Object.fromEntries(
        Object.entries(graphs.embedded).map(([platform, { graph, mapSha256 }]) => [
          platform,
          { ...summarize(graph), mapSha256 },
        ]),
      ),
    },
    simulatorArchs: args.simulatorArm64Only ? ["arm64"] : "standard",
    xcode: capture("xcodebuild", ["-version"]),
    iphoneosSdkBuild: capture("xcrun", ["--sdk", "iphoneos", "--show-sdk-build-version"]),
    frameworks: describeFrameworks(artifactsDir, NodePath.join(args.out, "zips")),
    jsBundleSha256: Object.values(artifact.bundles).map((file) => ({
      path: NodePath.relative(args.out, file),
      sha256: sha256(file),
    })),
    licenseManifestSha256: NodeFS.existsSync(licenseModule) ? sha256(licenseModule) : null,
  };
  if (
    !receipt.licenseManifestSha256 ||
    !receipt.versions.hermes ||
    !receipt.orchestrationProtocolVersion ||
    !receipt.xcode ||
    !receipt.iphoneosSdkBuild
  )
    throw new Error("Build receipt metadata is incomplete.");
  if (capture("git", ["status", "--porcelain"], { cwd: WORKSPACE_ROOT }) !== "") {
    throw new Error("The build left tracked changes behind; inspect `git status`.");
  }
  const receiptPath = NodePath.join(args.out, "receipt.json");
  NodeFS.writeFileSync(receiptPath, JSON.stringify(receipt, null, 2) + "\n");
  NodeFS.writeFileSync(receiptPath + ".sha256", sha256(receiptPath) + "  receipt.json\n");
  console.log(`receipt: ${NodePath.join(args.out, "receipt.json")}`);
}

async function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(2);
  }
  if (args.restore) {
    console.log(restoreStaging() ? "Restored the staged files." : "Nothing was staged.");
    return;
  }
  try {
    await build(args);
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    process.exit(1);
  }
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url))
  await main();
