import { DEFAULT_LOCALE } from "../../i18n/locales";

export type TranslationCatalog = Readonly<Record<string, unknown>>;

type CatalogLoader = () => Promise<{ readonly default: TranslationCatalog }>;

const ATUM_OVERLAY_LOADERS: Readonly<Record<string, CatalogLoader>> = {
  de: () => import("./translations/de.json"),
  en: () => import("./translations/en.json"),
  es: () => import("./translations/es.json"),
  fr: () => import("./translations/fr.json"),
  ja: () => import("./translations/ja.json"),
  ko: () => import("./translations/ko.json"),
  pl: () => import("./translations/pl.json"),
  "pt-BR": () => import("./translations/pt-BR.json"),
  ru: () => import("./translations/ru.json"),
  sv: () => import("./translations/sv.json"),
  zh: () => import("./translations/zh.json"),
};

export const OVERLAY_LOCALES: ReadonlyArray<string> = Object.keys(ATUM_OVERLAY_LOADERS);

export function mergeTranslationCatalogs(
  stock: TranslationCatalog,
  overlay: TranslationCatalog | null | undefined,
): TranslationCatalog {
  if (!overlay) return stock;
  return { ...stock, ...overlay };
}

export async function loadStockCatalog(locale: string): Promise<TranslationCatalog> {
  const module: { default: TranslationCatalog } = await import(
    `../../i18n/translations/${locale}.json`
  );
  return module.default;
}

export async function loadAtumOverlay(locale: string): Promise<TranslationCatalog | null> {
  const loader = ATUM_OVERLAY_LOADERS[locale];
  if (!loader) return null;
  const module = await loader();
  return module.default;
}

export async function loadMergedCatalog(
  locale: string,
  options?: { readonly includeOverlay?: boolean },
): Promise<TranslationCatalog> {
  const includeOverlay = options?.includeOverlay ?? import.meta.env.VITE_ATUM_WORK_BUILD === "1";
  if (!includeOverlay) {
    return loadStockCatalog(locale);
  }
  const [stock, overlay] = await Promise.all([loadStockCatalog(locale), loadAtumOverlay(locale)]);
  return mergeTranslationCatalogs(stock, overlay);
}

/**
 * GT `loadTranslations` callback for Atum Work builds.
 * English is the source text, so it never loads a chunk.
 * Non-English locales merge the stock upstream catalog with the Atum Work overlay when
 * `VITE_ATUM_WORK_BUILD === "1"`, or return stock-only catalogs otherwise.
 */
export async function loadTranslations(locale: string): Promise<unknown> {
  if (locale === DEFAULT_LOCALE) return {};
  return loadMergedCatalog(locale);
}
