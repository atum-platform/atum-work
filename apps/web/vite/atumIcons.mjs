import * as NodeFS from "node:fs";
import * as NodeURL from "node:url";

const root = new URL("../src/atum/", import.meta.url);
const map = JSON.parse(NodeFS.readFileSync(new URL("atum-icon-map.json", root), "utf8"));
const kit = JSON.parse(NodeFS.readFileSync(new URL("phosphor-icons.json", root), "utf8"));
const runtimePath = NodeURL.fileURLToPath(new URL("lucide-phosphor.tsx", root));
const VIRTUAL_ICONS_ID = "\0atum-lucide-phosphor.js";

export function generateAtumIconsModule() {
  const lines = [
    `import { icon, kitSpinner } from ${JSON.stringify(runtimePath)};`,
    `export { createLucideIcon } from ${JSON.stringify(runtimePath)};`,
  ];
  for (const [name, row] of Object.entries(map)) {
    if (row.name === "spinner") {
      lines.push(
        `export const ${name} = kitSpinner(${JSON.stringify(name)});`,
        `export const ${name}Icon = ${name};`,
      );
      continue;
    }
    const paths = kit[row.weight ?? "light"]?.[row.name];
    if (!paths) throw new Error(`Missing Kit glyph ${name}: ${row.name}`);
    lines.push(
      `export const ${name} = icon(${JSON.stringify(name)}, ${JSON.stringify(paths)}, ${!!row.mirror});`,
      `export const ${name}Icon = ${name};`,
    );
  }
  return `${lines.join("\n")}\n`;
}

export const atumIconAlias = {
  find: /^lucide-react$/,
  replacement: VIRTUAL_ICONS_ID,
};

export function checkAtumIconImports(source, file) {
  if (
    /import\s+(?!type\b)(?:\*\s+as\s+\w+|\w+)\s+from\s*["']lucide-react["']|import\s*\(["']lucide-react["']\)/s.test(
      source,
    )
  )
    throw new Error(`${file}: use named mapped Lucide imports`);
  for (const match of source.matchAll(
    /(?:import|export)\s+(type\s+)?\{([^}]+)\}\s+from\s*["']lucide-react["']/gs,
  )) {
    if (match[1]) continue;
    for (const item of match[2].split(",")) {
      const name = item.trim().split(/\s+as\s+/)[0];
      if (
        !name ||
        name.startsWith("type ") ||
        ["LucideIcon", "LucideProps", "IconNode", "createLucideIcon"].includes(name)
      )
        continue;
      if (!map[name] && !map[name.replace(/Icon$/, "")])
        throw new Error(`${file}: unmapped Lucide icon ${name}`);
    }
  }
}

export function checkAtumIconDirectory(
  srcDir = NodeURL.fileURLToPath(new URL("../src", import.meta.url)),
) {
  function visit(dir) {
    for (const item of NodeFS.readdirSync(dir, { withFileTypes: true })) {
      const path = `${dir}/${item.name}`;
      if (item.isDirectory()) visit(path);
      else if (
        /\.[jt]sx?$/.test(path) &&
        !path.includes("/atum/lucide-phosphor") &&
        !path.includes(".test.") &&
        !path.endsWith("/lib/lucideIconByName.ts")
      )
        checkAtumIconImports(NodeFS.readFileSync(path, "utf8"), path);
    }
  }
  visit(srcDir);
}

export function atumIconsPlugin() {
  let cachedModule = null;
  return {
    name: "atum-icons",
    enforce: "pre",
    resolveId(source, importer) {
      if (source !== "lucide-react") return null;
      if (
        importer &&
        (importer.endsWith("/lib/lucideIconByName.ts") ||
          importer.endsWith("/atum/lucide-phosphor.tsx"))
      ) {
        return null;
      }
      return VIRTUAL_ICONS_ID;
    },
    load(id) {
      if (id !== VIRTUAL_ICONS_ID) return null;
      cachedModule ??= generateAtumIconsModule();
      return cachedModule;
    },
  };
}
