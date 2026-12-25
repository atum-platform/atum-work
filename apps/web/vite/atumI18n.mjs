import * as NodePath from "node:path";
import * as NodeURL from "node:url";

export const stockInitializeI18nPath = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/i18n/initializeI18n.ts", import.meta.url)),
);
export const atumInitializeI18nPath = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/atum/i18n/initializeI18n.ts", import.meta.url)),
);
const stockTranslationsDir = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/i18n/translations", import.meta.url)),
);
const atumTranslationsDir = NodePath.resolve(
  NodeURL.fileURLToPath(new URL("../src/atum/i18n/translations", import.meta.url)),
);
const EMPTY_LOCALE_VIRTUAL_ID = "\0atum-work-empty-locale";

/** Locales actively shipped by Atum Work production builds; others stub to `{}` at build time. */
export const ATUM_WORK_SHIPPED_LOCALES = new Set(["en", "vi", "ja", "zh", "zh-Hant"]);

function isUnshippedTranslationJson(cleanId) {
  if (!cleanId.endsWith(".json")) return false;
  const inStock = cleanId.startsWith(stockTranslationsDir + NodePath.sep);
  const inAtum = cleanId.startsWith(atumTranslationsDir + NodePath.sep);
  if (!inStock && !inAtum) return false;
  const locale = NodePath.basename(cleanId, ".json");
  return !ATUM_WORK_SHIPPED_LOCALES.has(locale);
}

/**
 * Redirects imports of stock `src/i18n/initializeI18n.ts` to Atum's overlay-aware initializer
 * when `VITE_ATUM_WORK_BUILD=1`, keeping all upstream `src/i18n/*` files unmodified. In
 * production builds, also stubs unshipped non-Work locale JSON catalogs to `{}` to avoid
 * emitting ~8.5 MB of dead locale chunks.
 */
export function atumI18nPlugin() {
  let isBuild = false;
  return {
    name: "atum-i18n-overlay",
    enforce: "pre",
    configResolved(config) {
      isBuild = config.command === "build";
    },
    async resolveId(source, importer, options) {
      if (!importer) return null;
      if (source.includes("initializeI18n")) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        const queryIndex = resolved.id.indexOf("?");
        const cleanId = queryIndex === -1 ? resolved.id : resolved.id.slice(0, queryIndex);
        if (NodePath.resolve(cleanId) !== stockInitializeI18nPath) return null;
        const suffix = queryIndex === -1 ? "" : resolved.id.slice(queryIndex);
        return `${atumInitializeI18nPath}${suffix}`;
      }
      if (isBuild && source.includes("translations/") && source.endsWith(".json")) {
        const resolved = await this.resolve(source, importer, { ...options, skipSelf: true });
        if (!resolved) return null;
        const queryIndex = resolved.id.indexOf("?");
        const cleanId = NodePath.resolve(
          queryIndex === -1 ? resolved.id : resolved.id.slice(0, queryIndex),
        );
        if (isUnshippedTranslationJson(cleanId)) {
          return EMPTY_LOCALE_VIRTUAL_ID;
        }
      }
      return null;
    },
    load(id) {
      if (id === EMPTY_LOCALE_VIRTUAL_ID) {
        return "export default {};";
      }
      return null;
    },
  };
}
