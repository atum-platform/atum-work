import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const stockInitializeI18nPath = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/i18n/initializeI18n.ts", import.meta.url)),
);
export const atumInitializeI18nPath = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/atum/i18n/initializeI18n.ts", import.meta.url)),
);

/**
 * Redirects imports of stock `src/i18n/initializeI18n.ts` to Atum's overlay-aware initializer
 * when `VITE_ATUM_WORK_BUILD=1`, keeping all upstream `src/i18n/*` files unmodified.
 */
export function atumI18nPlugin() {
  return {
    name: "atum-i18n-overlay",
    enforce: "pre",
    async resolveId(source, importer, options) {
      if (!importer || !source.includes("initializeI18n")) return null;
      const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
      if (!resolved) return null;
      const queryIndex = resolved.id.indexOf("?");
      const cleanId = queryIndex === -1 ? resolved.id : resolved.id.slice(0, queryIndex);
      if (NodePath.resolve(cleanId) !== stockInitializeI18nPath) return null;
      const suffix = queryIndex === -1 ? "" : resolved.id.slice(queryIndex);
      return `${atumInitializeI18nPath}${suffix}`;
    },
  };
}
