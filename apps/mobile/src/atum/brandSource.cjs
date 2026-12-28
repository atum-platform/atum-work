// Bundle-time product copy rebrand (REQ-T3-MOBILE-UI-ASSIMILATION-01): Desktop Work's
// `atum-work/brand.rules.json` tokens rewrite source text before Babel, so messages, `<T>` children
// and literals ship as Atum. Only source text changes, never thread content, input or server data.
// CommonJS so the Metro transformer, Node scripts and Vitest share it.
"use strict";

const fs = require("node:fs");
const path = require("node:path");

const PROJECT_ROOT = path.resolve(__dirname, "../..");
const WORKSPACE_ROOT = path.resolve(PROJECT_ROOT, "../..");
const BRAND_RULES_PATH = path.join(WORKSPACE_ROOT, "atum-work/brand.rules.json");
/** Desktop's rules are written relative to apps/web; their skip paths resolve from there. */
const DESKTOP_RULES_BASE = path.join(WORKSPACE_ROOT, "apps/web");

/** Roots the brand tokens rewrite: the app, and the packages Desktop's tokens also cover. */
const ATUM_BRAND_SCAN_ROOTS = Object.freeze([
  path.join(PROJECT_ROOT, "src"),
  path.join(WORKSPACE_ROOT, "packages/shared/src"),
  path.join(WORKSPACE_ROOT, "packages/client-runtime/src"),
]);

/**
 * Bundled packages that take exact entries only, never tokens (Desktop: "contracts takes explicit
 * message-text entries, never schema shapes or literals"). What stays is not phone UI: agent
 * prompts (`orchestrationV2`, `orchestratorMcp`), the `.t3` project file schema, the relay API's
 * metadata and the GitHub App's real name.
 */
const ATUM_BRAND_EXACT_ROOTS = Object.freeze([
  path.join(WORKSPACE_ROOT, "packages/contracts/src"),
  path.join(WORKSPACE_ROOT, "packages/provider-opencode/src"),
]);

/** Never rewritten: Atum's own overlay (already Atum copy) and test sources. */
const MOBILE_EXCLUDE = Object.freeze([/[/\\]apps[/\\]mobile[/\\]src[/\\]atum[/\\]/]);

/**
 * Mobile-only exact rewrites for bare "T3" text and T3 sample data that no token can reach without
 * touching code. Paths are relative to apps/mobile. Each pins its occurrence count so an upstream
 * change fails the leak guard instead of leaking.
 */
const ATUM_MOBILE_BRAND_FILES = Object.freeze([
  {
    file: "src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    from: '"T3"',
    to: '"A"',
    count: 1,
    why: "The thread-row preview's sample project monogram.",
  },
  {
    file: "src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    from: '"t3code"',
    to: '"atum"',
    count: 1,
    why: "The thread-row preview's sample project name.",
  },
  {
    file: "src/features/settings/SettingsThreadRowsRouteScreen.tsx",
    from: '"t3/mobile-workflows"',
    to: '"atum/mobile-workflows"',
    count: 2,
    why: "The thread-row preview's sample branch.",
  },
  {
    file: "../../packages/client-runtime/src/threadRowPreviewThreads.ts",
    from: '"t3code"',
    to: '"atum"',
    count: 1,
    why: "The thread-row preview's sample project.",
  },
  {
    file: "../../packages/client-runtime/src/threadRowPreviewThreads.ts",
    from: '"T3"',
    to: '"A"',
    count: 1,
    why: "The thread-row preview's sample project and monogram.",
  },
  {
    file: "../../packages/client-runtime/src/threadRowPreviewThreads.ts",
    from: '"t3/mobile-workflows"',
    to: '"atum/mobile-workflows"',
    count: 1,
    why: "The thread-row preview's sample branch.",
  },
  {
    file: "../../packages/client-runtime/src/threadRowPreviewThreads.ts",
    from: '"pingdotgg/t3code"',
    to: '"atum/work"',
    count: 2,
    why: "The thread-row preview's sample repository.",
  },
  {
    file: "../../packages/contracts/src/guestShare.ts",
    from: "Guest links need a running T3 Connect tunnel.",
    to: "Guest links need a running Connect tunnel.",
    count: 1,
    why: "A guest-share error the share sheet shows.",
  },
  {
    file: "../../packages/contracts/src/agentTools.ts",
    from: "is reserved for T3 Code.",
    to: "is reserved for Atum.",
    count: 1,
    why: "An MCP server name validation message.",
  },
  {
    file: "../../packages/contracts/src/preview.ts",
    from: "shares a process group with T3 Code,",
    to: "shares a process group with Atum,",
    count: 1,
    why: "A preview server stop error.",
  },
  {
    file: "../../packages/contracts/src/managedPolicy.ts",
    from: '"T3 Connect"',
    to: '"Connect"',
    count: 1,
    why: "The managed-policy feature label in its block message.",
  },
  {
    file: "../../packages/provider-opencode/src/settings.ts",
    from: "Leave blank to let T3 Code spawn the server when needed.",
    to: "Leave blank to let Atum spawn the server when needed.",
    count: 1,
    why: "The OpenCode provider settings field description.",
  },
  {
    file: "src/widgets/subscriptionUsageSnapshot.ts",
    from: '"T3"',
    to: '"Atum"',
    count: 7,
    why: "The usage snapshot names the app to open.",
  },
]);

const EXTENSIONS = new Set([".ts", ".tsx", ".js", ".jsx", ".mjs", ".cjs"]);

function toPosix(value) {
  return value.split(path.sep).join("/");
}

function readBrandRules(rulesPath = BRAND_RULES_PATH) {
  return JSON.parse(fs.readFileSync(rulesPath, "utf8"));
}

/** Desktop's tokens, its exact entries for packages, and its exclusions, with paths made absolute. */
function loadAtumBrandRules(rulesPath = BRAND_RULES_PATH) {
  const rules = readBrandRules(rulesPath);
  if (!Array.isArray(rules.tokens) || rules.tokens.length === 0)
    throw new Error("atum-work/brand.rules.json has no tokens");
  const packagesRoot = path.join(WORKSPACE_ROOT, "packages") + path.sep;
  return {
    // Desktop's exact entries for packages the phone bundles too (contracts, shared, runtime).
    files: (rules.files ?? [])
      .map((entry) => ({
        from: entry.from.replace(/^label: /, ""),
        to: entry.to.replace(/^label: /, ""),
        path: path.resolve(DESKTOP_RULES_BASE, entry.file),
      }))
      .filter((entry) => entry.path.startsWith(packagesRoot)),
    tokens: rules.tokens.map((token) => ({
      from: token.from,
      to: token.to,
      skip: (token.skip ?? []).map((file) => path.resolve(DESKTOP_RULES_BASE, file)),
    })),
    exclude: (rules.exclude ?? []).map((pattern) => new RegExp(pattern)),
  };
}

let cachedRules = null;
function defaultRules() {
  cachedRules ??= loadAtumBrandRules();
  return cachedRules;
}

function isProductSource(absolute, roots, rules) {
  if (!EXTENSIONS.has(path.extname(absolute))) return false;
  if (absolute.includes(`${path.sep}node_modules${path.sep}`)) return false;
  if (!roots.some((root) => absolute.startsWith(root + path.sep))) return false;
  const posix = toPosix(absolute);
  if (MOBILE_EXCLUDE.some((pattern) => pattern.test(posix))) return false;
  return !rules.exclude.some((pattern) => pattern.test(posix));
}

/** True when `filename` is product source the brand tokens rewrite. */
function isAtumBrandSource(filename, rules = defaultRules()) {
  return isProductSource(path.resolve(filename), ATUM_BRAND_SCAN_ROOTS, rules);
}

// Only translate English source copy. The graft has no translated catalogs. In particular,
// expressions inside a message can be arbitrary code, even calls with protocol strings.
function messageTag(node) {
  const tag = node?.tag;
  return ["gt", "msg", "part"].includes(tag?.name ?? tag?.callee?.name);
}

function isDisplayText(p, file) {
  const parent = p.parent;
  if (p.isJSXText()) return true;
  if (p.isTemplateElement() && messageTag(p.parentPath.parent)) return true;
  if (p.isStringLiteral()) {
    if (p.parentPath.isJSXAttribute())
      return ["title", "label", "accessibilityLabel", "placeholder"].includes(parent.name.name);
    if (p.parentPath.isCallExpression() && ["gt", "msg", "part"].includes(parent.callee.name))
      return parent.arguments[0] === p.node;
    if (p.parentPath.isObjectProperty() && parent.value === p.node) {
      const container = p.parentPath.parentPath.parentPath;
      if (container.isTemplateLiteral() && messageTag(container.parent))
        return ["product", "app", "appName", "account", "connect"].includes(parent.key.name);
      if (container.isCallExpression() && container.node.callee.name === "select")
        return container.node.arguments[1] === p.parentPath.parent;
    }
  }

  // Untagged display slots are opt-in. Never infer copy just because a string contains "T3".
  const slot = p.isTemplateElement() ? p.parentPath : p;
  const owner = slot.parentPath;
  const field = owner.isObjectProperty() && slot.key === "value" ? owner.node.key.name : null;
  const binding = owner.isVariableDeclarator() ? owner.node.id.name : null;
  switch (file) {
    case "src/features/settings/SettingsThreadRowsRouteScreen.tsx":
      return ["title", "text", "branch", "headRef"].includes(field);
    case "../../packages/client-runtime/src/threadRowPreviewThreads.ts":
      return (
        field === "repository" ||
        field === "scope" ||
        owner.isArrayExpression() ||
        owner.node.callee?.name === "project"
      );
    case "../../packages/contracts/src/managedPolicy.ts":
      return field === "connect" || owner.isReturnStatement();
    case "../../packages/contracts/src/browserImport.ts":
      return field === "needsFullDiskAccess";
    case "../../packages/contracts/src/device.ts":
      return field === "package_manager_missing";
    case "../../packages/contracts/src/guestShare.ts":
      return field === "connect_unavailable";
    case "../../packages/contracts/src/agentTools.ts":
      return owner.isConditionalExpression();
    case "../../packages/contracts/src/preview.ts":
    case "../../packages/contracts/src/pullRequest.ts":
      return owner.isReturnStatement();
    case "../../packages/provider-opencode/src/settings.ts":
      return field === "description";
    case "../../packages/shared/src/themePalettes.ts":
    case "src/lib/authClientMetadata.ts":
    case "src/features/settings/SettingsAuthRouteScreen.tsx":
    case "../../packages/shared/src/mobileTheme.ts":
      return field === "label";
    case "src/widgets/agentActivityWidgetTimeline.ts":
    case "src/features/agent-awareness/remoteRegistration.ts":
    case "src/features/read-aloud/playback.ts":
    case "src/features/showcase/showcaseAgentActivity.ts":
      return field === "title";
    case "src/widgets/SubscriptionUsage.tsx":
    case "src/widgets/SubscriptionUsage.android.tsx":
      return field === "refresh" || field === "detail";
    case "src/widgets/AgentActivityWidget.tsx":
    case "src/features/threads/LinkRequestCard.tsx":
      return owner.isConditionalExpression();
    case "src/features/connection/PullRequestRoutingSettings.tsx":
    case "src/features/threads/ThreadComposer.tsx":
      return owner.isLogicalExpression() && slot.key === "right";
    case "src/features/threads/McpAppWebView.tsx":
      return binding === "PRODUCT_NAME";
    case "src/features/diagnostics/crash-log-model.ts":
      return binding === "header";
    case "../../packages/client-runtime/src/connection/diagnosis.ts":
      return (
        binding === "T3_CONNECT_NAME" ||
        owner.isConditionalExpression() ||
        owner.isArrayExpression()
      );
    case "../../packages/client-runtime/src/connection/routes.ts":
      return binding === "T3_CONNECT_NAME";
    case "../../packages/shared/src/codexAuthCallback.ts":
    case "../../packages/shared/src/codexAuthHandoff.ts":
      return (
        owner.isNewExpression() ||
        (owner.isCallExpression() && slot.node.value?.startsWith("<!doctype html>"))
      );
    case "../../packages/shared/src/managedPolicyFile.ts":
      return (
        owner.isReturnStatement() ||
        field === "error" ||
        owner.isConditionalExpression() ||
        owner.node.callee?.name === "refuse"
      );
    case "../../packages/shared/src/otelEnvironment.ts":
      return field === "warning";
    case "../../packages/shared/src/promptLinks.ts":
      return owner.isReturnStatement();
    case "../../packages/shared/src/relayClient.ts":
      return field === "message";
    default:
      return false;
  }
}

/** Apply a desktop message rule to raw template text only, preserving every expression verbatim. */
function templateRule(p, source, entry) {
  const template = p.parent;
  if (
    !messageTag(p.parentPath.parent) ||
    !source.slice(template.start + 1, template.end - 1).startsWith(entry.from)
  )
    return null;
  const slots = /(\$\{\{[^}]*\}\})/g;
  const from = entry.from.split(slots);
  const to = entry.to.split(slots);
  if (from.length !== to.length || from.some((part, i) => i % 2 && part !== to[i])) return null;
  const index = p.key * 2;
  return from[index] ? { from: from[index], to: to[index] } : null;
}

function rebrandSource(filename, source, rules = defaultRules()) {
  const absolute = path.resolve(filename);
  const tokens = isProductSource(absolute, ATUM_BRAND_SCAN_ROOTS, rules);
  if (!tokens && !isProductSource(absolute, ATUM_BRAND_EXACT_ROOTS, rules)) return source;
  const file = toPosix(path.relative(PROJECT_ROOT, absolute));
  const exact = [
    ...rules.files.filter((entry) => absolute === entry.path),
    ...ATUM_MOBILE_BRAND_FILES.filter((entry) => entry.file === file),
  ];
  if (!(tokens && source.includes("T3 ")) && !exact.some((entry) => source.includes(entry.from)))
    return source;

  // Use the app's Babel parser, without running Expo plugins twice. Slice raw literal ranges so
  // escapes, comments, regexps, line numbers and expression boundaries survive byte-for-byte.
  const babel = require("@babel/core");
  const ast = babel.parseSync(source, {
    babelrc: false,
    configFile: false,
    parserOpts: { plugins: file.endsWith(".ts") ? ["typescript"] : ["typescript", "jsx"] },
  });
  const edits = [];
  babel.traverse(ast, {
    "StringLiteral|JSXText|TemplateElement"(p) {
      const { start, end } = p.node;
      const raw = source.slice(start, end);
      if (!raw.includes("T3") && !exact.length) return;
      if (!isDisplayText(p, file) || /(?:\w+:\/\/|\.t3[\\/]|[\\/]T3 )/.test(raw)) return;
      let text = raw;
      for (const entry of exact) {
        if (entry.from.includes("${{")) {
          const part = p.isTemplateElement() && templateRule(p, source, entry);
          if (part) text = text.replace(part.from, () => part.to);
        } else if (raw === entry.from) {
          text = entry.to;
        } else if (!tokens && !entry.from.startsWith('"')) {
          text = text.replaceAll(entry.from, () => entry.to);
        }
      }
      if (tokens) {
        for (const token of rules.tokens) {
          if (!token.skip.includes(absolute)) text = text.replaceAll(token.from, () => token.to);
        }
      }
      if (text !== raw) edits.push({ start, end, text });
    },
  });
  for (const { start, end, text } of edits.sort((a, b) => b.start - a.start))
    source = source.slice(0, start) + text + source.slice(end);
  return source;
}

/** A stable key for the transform cache: the rules file and this module. */
function atumBrandCacheKey() {
  return [fs.readFileSync(BRAND_RULES_PATH, "utf8"), fs.readFileSync(__filename, "utf8")].join(
    "\0",
  );
}

module.exports = {
  ATUM_BRAND_EXACT_ROOTS,
  ATUM_BRAND_SCAN_ROOTS,
  ATUM_MOBILE_BRAND_FILES,
  BRAND_RULES_PATH,
  PROJECT_ROOT,
  WORKSPACE_ROOT,
  atumBrandCacheKey,
  isAtumBrandSource,
  loadAtumBrandRules,
  rebrandSource,
};
