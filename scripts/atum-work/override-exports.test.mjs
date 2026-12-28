import * as NodeAssert from "node:assert/strict";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";
import { test } from "./testRunner.mjs";

import { BASENAME_HINTS, RESOLVE_OVERRIDES } from "../../apps/web/vite/atumWorkOverrides.mjs";

const EXPORT_DECL_RE =
  /^\s*export\s+(?:async\s+)?(?:function|const|let|var|class|enum)\s+([A-Za-z_$][\w$]*)/gmu;
const EXPORT_NAMED_RE = /^\s*export\s+\{([^}]+)\}/gmu;

function extractValueExports(source) {
  const names = new Set();
  for (const match of source.matchAll(EXPORT_DECL_RE)) {
    names.add(match[1]);
  }
  for (const match of source.matchAll(EXPORT_NAMED_RE)) {
    const body = match[1];
    for (const part of body.split(",")) {
      const cleaned = part.trim();
      if (!cleaned || cleaned.startsWith("type ")) continue;
      const asMatch = /\bas\s+([A-Za-z_$][\w$]*)$/u.exec(cleaned);
      const name = asMatch ? asMatch[1] : cleaned;
      if (/^[A-Za-z_$][\w$]*$/u.test(name)) names.add(name);
    }
  }
  return names;
}

const toKebabCase = (name) => name.replace(/([a-z0-9])([A-Z])/gu, "$1-$2").toLowerCase();

test("every RESOLVE_OVERRIDES entry registers both camelCase and kebab-case BASENAME_HINTS", () => {
  NodeAssert.ok(RESOLVE_OVERRIDES.size > 0);
  for (const upstreamPath of RESOLVE_OVERRIDES.keys()) {
    const base = NodePath.basename(upstreamPath, NodePath.extname(upstreamPath));
    const kebab = toKebabCase(base);
    NodeAssert.ok(BASENAME_HINTS.has(base), `BASENAME_HINTS missing camelCase hint: ${base}`);
    NodeAssert.ok(BASENAME_HINTS.has(kebab), `BASENAME_HINTS missing kebab-case hint: ${kebab}`);
  }
});

test("every RESOLVE_OVERRIDES module re-exports a superset of its upstream value exports", () => {
  for (const [upstreamPath, overridePath] of RESOLVE_OVERRIDES.entries()) {
    const upstreamSrc = NodeFS.readFileSync(upstreamPath, "utf8");
    const overrideSrc = NodeFS.readFileSync(overridePath, "utf8");
    // Star re-export guarantees full upstream surface parity.
    if (/^\s*export\s+\*\s+from\s+/mu.test(overrideSrc)) {
      continue;
    }
    const upstreamExports = extractValueExports(upstreamSrc);
    const overrideExports = extractValueExports(overrideSrc);
    const missing = [...upstreamExports].filter((sym) => !overrideExports.has(sym));
    NodeAssert.deepEqual(
      missing,
      [],
      `Override ${NodePath.basename(overridePath)} is missing upstream exports from ${NodePath.basename(upstreamPath)}: ${missing.join(", ")}`,
    );
  }
});
