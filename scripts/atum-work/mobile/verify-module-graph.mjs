#!/usr/bin/env node
// Atum Work graft module-graph absence proof (plan §4.4) over a Metro source map, plus disk
// presence of every alias target and aliased upstream module (so a rename cannot bypass an alias).
// Usage: verify-module-graph.mjs --sourcemap <bundle.map> [--bundle <file>] [--json-out <file>] | --targets-only
// Exit 0 = proof holds, 1 = a hit or a missing target, 2 = usage error.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

const scriptDir = NodePath.dirname(NodeURL.fileURLToPath(import.meta.url));
export const DEFAULT_WORKSPACE_ROOT = NodePath.resolve(scriptDir, "../../..");
export const DEFAULT_PROJECT_ROOT = NodePath.join(DEFAULT_WORKSPACE_ROOT, "apps/mobile");

const require = NodeModule.createRequire(import.meta.url);

export function loadAliasTable(projectRoot = DEFAULT_PROJECT_ROOT) {
  return require(NodePath.join(projectRoot, "src/atum/graftAliases.cjs"));
}

/** Whole source folders that must never be in the bundle in their real form. */
export const FORBIDDEN_SOURCE_PREFIXES = Object.freeze([
  "features/voice-input/",
  "../modules/t3-preview-tunnel/",
  "../modules/t3-voice-transcription/",
  "../.generated/third-party-licenses/",
]);

/**
 * Call sites that must not exist (§4.4). `firstParty` rules ignore `node_modules`: `expo-audio`
 * itself defines and forwards these functions, and only app code decides to own the session.
 * `all` rules scan every module, dependencies included, and allow only the reviewed entries in
 * `allow` (workspace-relative path fragments, each with its reason). A `function name(` definition is not a call site.
 */
// Shared with the graft's license-manifest redaction: the host's App Review scanner PAYMENT_HOSTS
// plus LinkPolicy.purchaseHosts, bare hosts included (`stripe.com`, not just `checkout.stripe.com`).
const paymentHosts = require(NodePath.join(DEFAULT_PROJECT_ROOT, "src/atum/paymentHosts.cjs"));
export const PAYMENT_HOSTS = paymentHosts.ATUM_PAYMENT_HOSTS;
export const PURCHASE_HOSTS = paymentHosts.ATUM_PAYMENT_HOST_PATTERN;
const bannedNative =
  /\b(?:T3PreviewTunnel|T3SocksListener|T3VoiceTranscription|CMPedometer|CMMotionActivityManager)\b|u\.expo\.dev|clerk\.t3\.codes|\.clerk\.accounts\.dev/;
const hardBanned = /gift|payout|element x|qr[-_ ]?payment|pay by qr/i;

/** Scan actual bytes, including Hermes UTF-16 string storage. Never log surrounding payloads. */
export function verifyArtifact(file, bundle = false) {
  const fd = NodeFS.openSync(file, "r");
  const buffer = Buffer.alloc(1024 * 1024);
  let tail = "";
  try {
    let size;
    while ((size = NodeFS.readSync(fd, buffer)) > 0) {
      const chunk = tail + buffer.toString("latin1", 0, size);
      for (const value of [chunk, chunk.replaceAll("\0", "")]) {
        if (
          PURCHASE_HOSTS.test(value) ||
          (bundle && (hardBanned.test(value) || bannedNative.test(value)))
        ) {
          throw new Error("Forbidden App Review or native marker in " + NodePath.basename(file));
        }
      }
      tail = chunk.slice(-128);
    }
    if (bundle && !tail) throw new Error("Empty embedded bundle");
  } finally {
    NodeFS.closeSync(fd);
  }
}

export const CONTENT_RULES = Object.freeze([
  { id: "excluded native feature", pattern: bannedNative, scope: "all", allow: [] },
  { id: "purchase host", pattern: PURCHASE_HOSTS, scope: "all", allow: [] },
  {
    id: "native linking bypass",
    pattern:
      /\b(?:LinkingIOS|NativeLinkingManager|RCTLinkingManager|LinkingManager)\b|\bopenURL\b(?!\s*\()/,
    scope: "firstParty",
    allow: [],
  },
  {
    id: "Linking.openURL(",
    pattern:
      /\b(?:Linking(?:IOS)?|NativeModules(?:\.\w+)?|TurboModuleRegistry[^;\n]{1,90})\s*\??\s*(?:\.\s*openURL|\[["']openURL["']\])\s*(?:\?\.)?\s*\(/,
    scope: "all",
    allow: [
      {
        fragment: "/node_modules/react-native-webview/src/WebViewShared.tsx",
        reason:
          "Fallback for URLs outside originWhitelist; unreachable because stubs/incognitoWebView.tsx " +
          "always passes originWhitelist ['*'] and routes refused URLs through src/atum/webViewLinkGuard.ts",
      },
    ],
  },
  {
    id: "setAudioModeAsync(",
    pattern: /(?<!function\s)\bsetAudioModeAsync\s*\(/,
    scope: "firstParty",
    allow: [],
  },
  {
    id: "setIsAudioActiveAsync(",
    pattern: /(?<!function\s)\bsetIsAudioActiveAsync\s*\(/,
    scope: "firstParty",
    allow: [],
  },
]);

const toPosix = (value) => value.split(NodePath.sep).join("/");
const isNodeModule = (file) => toPosix(file).includes("/node_modules/");

function packageNameOf(file) {
  const parts = toPosix(file).split("/node_modules/");
  if (parts.length < 2) return null;
  const tail = parts.at(-1).split("/");
  return tail[0]?.startsWith("@") ? `${tail[0]}/${tail[1]}` : (tail[0] ?? null);
}

/**
 * Absolute module paths (and optional sources) from a Metro source map. Expo writes sources
 * relative to its server root (the workspace root) with a leading `/`, e.g.
 * `/apps/mobile/index.atum.ts`; real absolute paths and map-relative paths are accepted too.
 */
export function loadModulesFromSourceMap(mapFile, serverRoot = DEFAULT_WORKSPACE_ROOT) {
  const map = JSON.parse(NodeFS.readFileSync(mapFile, "utf8"));
  const flatten = (part) =>
    Array.isArray(part.sections)
      ? part.sections.flatMap((section) => flatten(section.map))
      : [part];
  const sections = flatten(map);
  const mapDir = NodePath.dirname(NodePath.resolve(mapFile));
  const modules = [];
  for (const section of sections) {
    const root = section.sourceRoot ? NodePath.resolve(mapDir, section.sourceRoot) : mapDir;
    (section.sources ?? []).forEach((source, index) => {
      if (typeof source !== "string" || source.length === 0) return;
      // Metro virtual modules (`__prelude__`, `require-…`) have no file.
      if (!source.includes("/") && !source.includes(NodePath.sep)) return;
      const file =
        /^(?:apps\/mobile|packages|node_modules)\//.test(source) && !section.sourceRoot
          ? NodePath.join(serverRoot, source)
          : !NodePath.isAbsolute(source)
            ? NodePath.resolve(root, source)
            : source.startsWith(`${serverRoot}${NodePath.sep}`)
              ? source
              : NodePath.join(serverRoot, source);
      const content = section.sourcesContent?.[index];
      modules.push({ path: file, source: typeof content === "string" ? content : undefined });
    });
  }
  return modules;
}

/** Disk presence of every alias target and every aliased upstream module (§4.4 last line). */
export function checkAliasTargets(projectRoot = DEFAULT_PROJECT_ROOT) {
  const table = loadAliasTable(projectRoot);
  const { srcRoot, targets, aliasedSources } = table.listAtumAliasTargets(projectRoot);
  const missingTargets = targets.filter((target) => !NodeFS.existsSync(target));
  const missingUpstream = aliasedSources
    .filter(({ key }) => {
      const base = NodePath.join(srcRoot, key);
      return ![".ts", ".tsx", ".js", ".jsx", ".ios.ts", ".ios.tsx"].some((ext) =>
        NodeFS.existsSync(`${base}${ext}`),
      );
    })
    .map(({ key, tier }) => ({ key, tier }));
  const translationsDir = NodePath.join(srcRoot, table.ATUM_TRANSLATIONS_DIRECTORY);
  const sourceCatalog = NodePath.join(translationsDir, table.ATUM_SOURCE_LOCALE_CATALOG);
  if (!NodeFS.existsSync(sourceCatalog)) {
    missingUpstream.push({ key: `${table.ATUM_TRANSLATIONS_DIRECTORY}/en.json`, tier: 1 });
  }
  return {
    targetCount: targets.length,
    aliasedSourceCount: aliasedSources.length,
    missingTargets,
    missingUpstream,
  };
}

/**
 * The proof itself. `modules` is Metro's module list: `{ path, source? }` with absolute paths;
 * a missing `source` is read from disk.
 */
export function verifyModuleGraph({
  modules,
  projectRoot = DEFAULT_PROJECT_ROOT,
  workspaceRoot = DEFAULT_WORKSPACE_ROOT,
  readSource = (file) => (NodeFS.existsSync(file) ? NodeFS.readFileSync(file, "utf8") : ""),
}) {
  const table = loadAliasTable(projectRoot);
  const srcRoot = NodePath.join(projectRoot, "src");
  const strippedPackages = [
    ...Object.keys(table.ATUM_PACKAGE_ALIASES),
    "expo-video",
    "expo-auth-session",
    "expo-web-browser",
  ];
  const strippedScopes = Object.keys(table.ATUM_PACKAGE_SCOPE_ALIASES);
  const aliasedKeys = new Set([
    ...Object.keys(table.ATUM_SOURCE_ALIASES),
    ...Object.keys(table.ATUM_ROUTE_ALIASES),
  ]);

  const forbidden = [];

  const contentHits = [];
  const present = new Set();

  for (const module of modules) {
    const file = module.path;
    const relativeToWorkspace = toPosix(NodePath.relative(workspaceRoot, file));
    present.add(NodePath.resolve(file));

    const pkg = packageNameOf(file);
    if (pkg !== null) {
      if (strippedPackages.includes(pkg) || strippedScopes.some((scope) => pkg.startsWith(scope))) {
        forbidden.push({ module: relativeToWorkspace, rule: `package ${pkg}` });
      }
    } else {
      const key = table.sourceKeyOf(srcRoot, file);
      const relativeToSrc = toPosix(NodePath.relative(srcRoot, file));
      if (key !== null && aliasedKeys.has(key)) {
        forbidden.push({ module: relativeToWorkspace, rule: `real ${key} (aliased)` });
      }
      if (table.isNonEnglishCatalog(srcRoot, file)) {
        forbidden.push({ module: relativeToWorkspace, rule: "non-English catalog" });
      }
      const prefix = FORBIDDEN_SOURCE_PREFIXES.find((candidate) =>
        relativeToSrc.startsWith(candidate),
      );
      if (prefix !== undefined) {
        forbidden.push({ module: relativeToWorkspace, rule: `real ${prefix}*` });
      }
    }

    const scanned = CONTENT_RULES.filter((rule) => rule.scope === "all" || !isNodeModule(file));
    if (scanned.length === 0) continue;
    const source = module.source ?? readSource(file);
    if (module.source === undefined && !source && !NodeFS.existsSync(file)) {
      forbidden.push({ module: relativeToWorkspace, rule: "source unavailable" });
    }
    if (
      !isNodeModule(file) &&
      /\bopenURL\s*\(/.test(source) &&
      !CONTENT_RULES.some((rule) => rule.id === "Linking.openURL(" && rule.pattern.test(source))
    ) {
      contentHits.push({ module: relativeToWorkspace, rule: "unscoped openURL" });
    }
    for (const rule of scanned) {
      if (!rule.pattern.test(source)) continue;
      if (rule.allow.some(({ fragment }) => toPosix(file).endsWith(fragment))) continue;
      contentHits.push({ module: relativeToWorkspace, rule: rule.id });
    }
  }

  const requiredWrappers = Object.entries(table.ATUM_WRAPPED_PACKAGES)
    .filter(([pkg]) => modules.some((module) => packageNameOf(module.path) === pkg))
    .map(([, target]) => NodePath.join(srcRoot, "atum", target));
  const required = [
    ...requiredWrappers,
    NodePath.join(projectRoot, "index.atum.ts"),
    NodePath.join(srcRoot, "atum/openExternalUrl.ts"),
    NodePath.join(projectRoot, ".generated/atum/third-party-licenses/index.js"),
  ];
  const missingRequired = required
    .filter((file) => !present.has(NodePath.resolve(file)))
    .map((file) => toPosix(NodePath.relative(workspaceRoot, file)));

  const aliasTargets = checkAliasTargets(projectRoot);
  const unreachedStubs = table
    .listAtumAliasTargets(projectRoot)
    .targets.filter((target) => !present.has(NodePath.resolve(target)))
    .map((target) => toPosix(NodePath.relative(workspaceRoot, target)));

  const ok =
    forbidden.length === 0 &&
    contentHits.length === 0 &&
    missingRequired.length === 0 &&
    aliasTargets.missingTargets.length === 0 &&
    aliasTargets.missingUpstream.length === 0;

  return {
    ok,
    moduleCount: modules.length,
    forbidden,
    contentHits,
    missingRequired,

    aliasTargets: {
      ...aliasTargets,
      missingTargets: aliasTargets.missingTargets.map((file) =>
        toPosix(NodePath.relative(workspaceRoot, file)),
      ),
    },
    // Informational: a stub nothing imports (its upstream module also left the graph).
    unreachedStubs,
  };
}

function parseArgs(argv) {
  const args = {
    sourcemap: null,
    jsonOut: null,
    targetsOnly: false,
    projectRoot: DEFAULT_PROJECT_ROOT,
  };
  for (let index = 0; index < argv.length; index++) {
    const arg = argv[index];
    if (arg === "--sourcemap") args.sourcemap = argv[++index];
    else if (arg === "--bundle") args.bundle = argv[++index];
    else if (arg === "--json-out") args.jsonOut = argv[++index];
    else if (arg === "--project-root") args.projectRoot = NodePath.resolve(argv[++index]);
    else if (arg === "--targets-only") args.targetsOnly = true;
    else throw new Error(`Unknown argument: ${arg}`);
  }
  return args;
}

function main() {
  let args;
  try {
    args = parseArgs(process.argv.slice(2));
    if (!args.targetsOnly && !args.sourcemap)
      throw new Error("Pass --sourcemap or --targets-only.");
  } catch (error) {
    console.error(String(error instanceof Error ? error.message : error));
    process.exit(2);
  }
  const result = args.targetsOnly
    ? (() => {
        const aliasTargets = checkAliasTargets(args.projectRoot);
        return {
          ok: aliasTargets.missingTargets.length === 0 && aliasTargets.missingUpstream.length === 0,
          aliasTargets,
        };
      })()
    : verifyModuleGraph({
        modules: loadModulesFromSourceMap(
          args.sourcemap,
          NodePath.resolve(args.projectRoot, "../.."),
        ),
        projectRoot: args.projectRoot,
        workspaceRoot: NodePath.resolve(args.projectRoot, "../.."),
      });
  if (args.bundle) verifyArtifact(args.bundle, true);
  const text = `${JSON.stringify(result, null, 2)}\n`;
  if (args.jsonOut) NodeFS.writeFileSync(args.jsonOut, text);
  process.stdout.write(text);
  process.exit(result.ok ? 0 : 1);
}

if (process.argv[1] && NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url))
  main();
