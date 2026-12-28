import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";
import * as NodeURL from "node:url";

const REPO_ROOT = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "../..");
const WEB_SRC_ROOT = NodePath.join(REPO_ROOT, "apps/web/src");
const ENTRY = NodePath.join(REPO_ROOT, "apps/web/test/fakeEnvironment.atum.ts");

const FORBIDDEN_PATTERNS = [
  /packages\/client-runtime\/src\/connection\/driver(\.ts)?$/,
  /apps\/web\/src\/connection\//,
  /apps\/web\/src\/rpc\/atomRegistry(\.ts)?$/,
  /apps\/web\/src\/atum\/workRpcClient(\.ts)?$/,
  /apps\/web\/src\/atum\/workCapabilities(\.ts)?$/,
  /apps\/web\/src\/atum\/workSettings(\.ts)?$/,
  /apps\/web\/src\/atum\/workPanelStreamStore(\.ts)?$/,
];

const EXTENSIONS = [".ts", ".tsx", ".mts", ".mjs", ".js", ".jsx"];

/**
 * Extracts runtime (non-`import type` / non-`export type`) static module specifiers from source text.
 */
function extractRuntimeSpecifiers(source) {
  // Strip single-line and multi-line comments so commented imports do not trigger false positives.
  const stripped = source
    .replace(/\/\*[\s\S]*?\*\//g, "")
    .replace(/^\s*\/\/.*$/gm, "");
  const specifiers = [];
  const importExportRe =
    /(?:^|[\n;])\s*(import|export)\s+([\s\S]*?)\s+from\s+["']([^"']+)["']/g;
  let match;
  while ((match = importExportRe.exec(stripped)) !== null) {
    const clause = match[2].trim();
    const spec = match[3];
    // Pure type-only import/export: `import type ...` or `export type ...`
    if (/^type\b/.test(clause)) continue;
    // Named-only clause where every single specifier is `type Foo`
    const namedMatch = /^\{([\s\S]*)\}$/.exec(clause);
    if (namedMatch) {
      const items = namedMatch[1]
        .split(",")
        .map((item) => item.trim())
        .filter((item) => item.length > 0);
      if (items.length > 0 && items.every((item) => /^type\s+/.test(item))) {
        continue;
      }
    }
    specifiers.push(spec);
  }
  const sideEffectRe = /(?:^|[\n;])\s*import\s+["']([^"']+)["']/g;
  while ((match = sideEffectRe.exec(stripped)) !== null) {
    specifiers.push(match[1]);
  }
  return specifiers;
}

function resolveCandidateFile(basePath) {
  if (NodeFS.existsSync(basePath) && NodeFS.statSync(basePath).isFile()) {
    return basePath;
  }
  for (const ext of EXTENSIONS) {
    const withExt = basePath + ext;
    if (NodeFS.existsSync(withExt) && NodeFS.statSync(withExt).isFile()) {
      return withExt;
    }
  }
  for (const ext of EXTENSIONS) {
    const indexFile = NodePath.join(basePath, `index${ext}`);
    if (NodeFS.existsSync(indexFile) && NodeFS.statSync(indexFile).isFile()) {
      return indexFile;
    }
  }
  return null;
}

function resolveSpecifier(fromFile, specifier) {
  if (specifier.startsWith("~/")) {
    return resolveCandidateFile(NodePath.join(WEB_SRC_ROOT, specifier.slice(2)));
  }
  if (specifier.startsWith("./") || specifier.startsWith("../")) {
    return resolveCandidateFile(NodePath.resolve(NodePath.dirname(fromFile), specifier));
  }
  if (specifier.startsWith("@t3tools/client-runtime/")) {
    const subpath = specifier.slice("@t3tools/client-runtime/".length);
    return resolveCandidateFile(NodePath.join(REPO_ROOT, "packages/client-runtime/src", subpath));
  }
  if (specifier.startsWith("@t3tools/shared/")) {
    const subpath = specifier.slice("@t3tools/shared/".length);
    return resolveCandidateFile(NodePath.join(REPO_ROOT, "packages/shared/src", subpath));
  }
  return null;
}

NodeTest.test("fakeEnvironment.atum.ts has zero static runtime edges into connection/driver or RPC client", () => {
  NodeAssert.ok(NodeFS.existsSync(ENTRY), `Missing entry file: ${ENTRY}`);

  const visited = new Set();
  const violations = [];
  const queue = [{ file: ENTRY, trail: [NodePath.relative(REPO_ROOT, ENTRY)] }];

  while (queue.length > 0) {
    const { file, trail } = queue.shift();
    if (visited.has(file)) continue;
    visited.add(file);

    const source = NodeFS.readFileSync(file, "utf8");
    for (const specifier of extractRuntimeSpecifiers(source)) {
      const resolved = resolveSpecifier(file, specifier);
      if (resolved === null) continue;
      const rel = NodePath.relative(REPO_ROOT, resolved).replaceAll("\\", "/");
      const nextTrail = [...trail, rel];
      if (FORBIDDEN_PATTERNS.some((pattern) => pattern.test(rel))) {
        violations.push(nextTrail.join(" -> "));
        continue;
      }
      if (!visited.has(resolved)) {
        queue.push({ file: resolved, trail: nextTrail });
      }
    }
  }

  NodeAssert.deepEqual(
    violations,
    [],
    `Forbidden ESM TLA cycle risk from fakeEnvironment.atum.ts:\n${violations.join("\n")}`,
  );
});

NodeTest.test("leaf cache modules have zero runtime imports", () => {
  const leafCaches = [
    NodePath.join(REPO_ROOT, "apps/web/src/atum/workCapabilitiesCache.ts"),
    NodePath.join(REPO_ROOT, "apps/web/src/atum/workSettingsCache.ts"),
  ];
  for (const leaf of leafCaches) {
    NodeAssert.ok(NodeFS.existsSync(leaf), `Missing leaf cache module: ${leaf}`);
    const specifiers = extractRuntimeSpecifiers(NodeFS.readFileSync(leaf, "utf8"));
    NodeAssert.deepEqual(
      specifiers,
      [],
      `Leaf cache ${NodePath.relative(REPO_ROOT, leaf)} must have zero runtime imports, found: ${specifiers.join(", ")}`,
    );
  }
});
