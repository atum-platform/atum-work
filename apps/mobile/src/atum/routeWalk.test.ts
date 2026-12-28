// Route walk over T3's navigator (`src/Stack.tsx`): every screen import is either kept (its real
// file exists) or tier-2 aliased, and an alias target exports every name Stack.tsx imports from it.
// Routes Atum owns or compiles out must be aliased; a new upstream route in those families fails.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const { ATUM_ROUTE_ALIASES } = require("./graftAliases.cjs") as {
  ATUM_ROUTE_ALIASES: Readonly<Record<string, string>>;
};

const srcRoot = NodePath.resolve(NodePath.dirname(NodeURL.fileURLToPath(import.meta.url)), "..");
const atumRoot = NodePath.join(srcRoot, "atum");

/** Families the graft never shows as T3 screens (plan §3.5, §3.6.3, §3.6.7, Atum Macs §3.3). */
const MUST_ALIAS =
  /^features\/(?:connection\/(?:Welcome|ConnectionsNew)RouteScreen|cloud\/ConnectOnboarding|settings\/Settings(?:Voice|Appearance|Navigation|Notifications|Auth)|usage\/)/;

interface StackImport {
  readonly key: string;
  readonly names: ReadonlyArray<string>;
}

function stackImports(): StackImport[] {
  const source = NodeFS.readFileSync(NodePath.join(srcRoot, "Stack.tsx"), "utf8");
  const imports: StackImport[] = [];
  for (const match of source.matchAll(
    /import\s+(type\s+)?\{([^}]*)\}\s+from\s+"\.\/(features\/[^"]+)"/g,
  )) {
    if (match[1]) continue;
    const names = match[2]!
      .split(",")
      .map((part) => part.trim())
      .filter((part) => part.length > 0 && !part.startsWith("type "))
      .map((part) => part.split(/\s+as\s+/)[0]!.trim());
    if (names.length > 0) imports.push({ key: match[3]!, names });
  }
  return imports;
}

function exportsName(file: string, name: string): boolean {
  const source = NodeFS.readFileSync(file, "utf8");
  return new RegExp(
    `export\\s+(?:const|function|class|let)\\s+${name}\\b|export\\s*\\{[^}]*\\b(?:\\w+\\s+as\\s+)?${name}\\b[^}]*\\}`,
  ).test(source);
}

function upstreamFile(key: string): string | null {
  for (const extension of [".tsx", ".ts", ".ios.tsx", ".ios.ts"]) {
    const file = NodePath.join(srcRoot, `${key}${extension}`);
    if (NodeFS.existsSync(file)) return file;
  }
  return null;
}

describe("graft route walk over Stack.tsx", () => {
  const imports = stackImports();

  it("finds T3's screens", () => {
    expect(imports.length).toBeGreaterThan(40);
  });

  it.each(imports.map((entry) => [entry.key, entry] as const))("%s", (key, entry) => {
    const alias = ATUM_ROUTE_ALIASES[key];
    if (MUST_ALIAS.test(key)) expect(alias, `${key} must be aliased`).toBeDefined();
    const file = alias !== undefined ? NodePath.join(atumRoot, alias) : upstreamFile(key);
    expect(file, `${key} resolves`).not.toBeNull();
    for (const name of entry.names)
      expect(exportsName(file!, name), `${NodePath.basename(file!)} exports ${name}`).toBe(true);
  });

  it("keeps the alias table free of stale route keys", () => {
    for (const [key, target] of Object.entries(ATUM_ROUTE_ALIASES)) {
      expect(upstreamFile(key), `upstream ${key} still exists`).not.toBeNull();
      expect(NodeFS.existsSync(NodePath.join(atumRoot, target)), target).toBe(true);
    }
  });
});
