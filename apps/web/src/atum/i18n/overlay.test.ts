import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../../i18n/locales";
import {
  atumI18nPlugin,
  atumInitializeI18nPath,
  stockInitializeI18nPath,
} from "../../../vite/atumI18n.mjs";
import { initializeI18n } from "./initializeI18n";
import {
  loadAtumOverlay,
  loadMergedCatalog,
  loadStockCatalog,
  loadTranslations,
  mergeTranslationCatalogs,
  OVERLAY_LOCALES,
} from "./overlay";

const EXPECTED_ATUM_KEYS = {
  "22dc536ba3ce3eb4": "Work tool",
  c8d372b6991cbdcc: "Saved to Atum Drive",
  ef8c19c1983f723c: "Open in Drive",
  "0ae7023bf5712741": "Work preferences",
  "97fa258c6708006f":
    "In Atum Work, threads this app starts or messages may read your connected Google account and Atum chats.",
} as const;

afterEach(() => {
  vi.unstubAllEnvs();
  vi.restoreAllMocks();
});

describe("Atum i18n overlay", () => {
  it("covers every supported locale with consistent overlay keys", async () => {
    expect([...OVERLAY_LOCALES].toSorted()).toEqual([...SUPPORTED_LOCALES].toSorted());

    const enOverlay = await loadAtumOverlay("en");
    expect(enOverlay).not.toBeNull();
    const expectedKeys = Object.keys(enOverlay!).toSorted();
    expect(expectedKeys.length).toBeGreaterThan(100);

    for (const locale of SUPPORTED_LOCALES) {
      const overlay = await loadAtumOverlay(locale);
      expect(overlay, `overlay missing for ${locale}`).not.toBeNull();
      expect(Object.keys(overlay!).toSorted(), `overlay keys mismatch for ${locale}`).toEqual(
        expectedKeys,
      );
      for (const [hash, expectedCopy] of Object.entries(EXPECTED_ATUM_KEYS)) {
        expect(overlay![hash], `missing Atum copy ${hash} in ${locale}`).toBe(expectedCopy);
      }
    }
  });

  it("merges stock catalogs and Atum overlays cleanly for all 11 locales in Work mode", async () => {
    for (const locale of SUPPORTED_LOCALES) {
      const [stock, overlay, merged] = await Promise.all([
        loadStockCatalog(locale),
        loadAtumOverlay(locale),
        loadMergedCatalog(locale, { includeOverlay: true }),
      ]);
      expect(overlay).not.toBeNull();

      const stockKeys = Object.keys(stock);
      const overlayKeys = Object.keys(overlay!);
      expect(stockKeys.length).toBeGreaterThan(10_000);
      expect(Object.keys(merged).length).toBe(new Set([...stockKeys, ...overlayKeys]).size);

      for (const [key, value] of Object.entries(overlay!)) {
        expect(merged[key], `overlay key ${key} missing in merged ${locale}`).toEqual(value);
      }
      // Sample stock keys stay intact after merging.
      for (const key of stockKeys.slice(0, 20)) {
        if (!(key in overlay!)) {
          expect(merged[key]).toEqual(stock[key]);
        }
      }
    }
  });

  it("retains 100% stock upstream catalogs when VITE_ATUM_WORK_BUILD is not enabled", async () => {
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "0");

    for (const locale of ["de", "ja", "zh"] as const) {
      const [stock, loaded, mergedDisabled] = await Promise.all([
        loadStockCatalog(locale),
        loadTranslations(locale),
        loadMergedCatalog(locale),
      ]);

      expect(loaded).toEqual(stock);
      expect(mergedDisabled).toEqual(stock);
      for (const key of Object.keys(EXPECTED_ATUM_KEYS)) {
        expect(key in (loaded as Record<string, unknown>)).toBe(false);
      }
    }
  });

  it("applies Atum overlays through loadTranslations when VITE_ATUM_WORK_BUILD=1 and keeps English fast-path", async () => {
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");

    expect(await loadTranslations(DEFAULT_LOCALE)).toEqual({});

    for (const locale of ["de", "fr", "ja"] as const) {
      const [stock, overlay, loaded] = await Promise.all([
        loadStockCatalog(locale),
        loadAtumOverlay(locale),
        loadTranslations(locale),
      ]);
      expect(loaded).toEqual(mergeTranslationCatalogs(stock, overlay));
      for (const [key, copy] of Object.entries(EXPECTED_ATUM_KEYS)) {
        expect((loaded as Record<string, unknown>)[key]).toBe(copy);
      }
    }
  });

  it("falls back cleanly to stock catalog when a locale has no Atum overlay", async () => {
    expect(await loadAtumOverlay("vi")).toBeNull();
    const stock = { hello: "world" };
    expect(mergeTranslationCatalogs(stock, null)).toBe(stock);
    expect(mergeTranslationCatalogs(stock, { extra: "atum" })).toEqual({
      hello: "world",
      extra: "atum",
    });
  });

  it("initializes GT with loadTranslations resolving merged stock + Atum overlay catalogs", async () => {
    vi.stubEnv("VITE_ATUM_WORK_BUILD", "1");
    let capturedConfig:
      | {
          readonly defaultLocale?: string;
          readonly locales?: ReadonlyArray<string>;
          readonly loadTranslations?: (locale: string) => Promise<unknown>;
        }
      | undefined;
    initializeI18n((config) => {
      capturedConfig = config as typeof capturedConfig;
    });

    expect(capturedConfig).toEqual({
      defaultLocale: DEFAULT_LOCALE,
      locales: [...SUPPORTED_LOCALES],
      loadTranslations,
    });
    const deCatalog = (await capturedConfig?.loadTranslations?.("de")) as
      | Record<string, unknown>
      | undefined;
    const [stockDe, overlayDe] = await Promise.all([loadStockCatalog("de"), loadAtumOverlay("de")]);

    expect(deCatalog).toBeDefined();
    for (const [key, copy] of Object.entries(EXPECTED_ATUM_KEYS)) {
      expect(deCatalog![key]).toBe(copy);
    }
    const sampleStockKey = Object.keys(stockDe)[0]!;
    expect(deCatalog![sampleStockKey]).toEqual(stockDe[sampleStockKey]);
    expect(Object.keys(deCatalog!).length).toBe(
      Object.keys(mergeTranslationCatalogs(stockDe, overlayDe)).length,
    );
  });

  it("activates Atum initializeI18n via Vite plugin when VITE_ATUM_WORK_BUILD=1 and keeps stock otherwise", async () => {
    const imported = (await import("../../i18n/initializeI18n")) as {
      readonly initializeI18n?: typeof initializeI18n;
      readonly ATUM_I18N_OVERLAY?: boolean;
    };
    if (import.meta.env.VITE_ATUM_WORK_BUILD === "1") {
      expect(imported.initializeI18n).toBe(initializeI18n);
      expect(imported.ATUM_I18N_OVERLAY).toBe(true);
    } else {
      expect(imported.ATUM_I18N_OVERLAY).toBeUndefined();
    }
  });

  it("redirects stock initializeI18n imports through atumI18nPlugin", async () => {
    const plugin = atumI18nPlugin();
    const resolveId = plugin.resolveId as (
      this: { resolve: (source: string, importer: string) => Promise<{ id: string } | null> },
      source: string,
      importer: string | undefined,
      options: Record<string, unknown>,
    ) => Promise<string | null>;

    const redirected = await resolveId.call(
      { resolve: async () => ({ id: stockInitializeI18nPath }) },
      "./initializeI18n",
      "/repo/apps/web/src/i18n/runtime.ts",
      {},
    );
    expect(redirected).toBe(atumInitializeI18nPath);

    const redirectedWithQuery = await resolveId.call(
      { resolve: async () => ({ id: `${stockInitializeI18nPath}?t=123` }) },
      "./initializeI18n",
      "/repo/apps/web/src/i18n/runtime.ts",
      {},
    );
    expect(redirectedWithQuery).toBe(`${atumInitializeI18nPath}?t=123`);

    const unrelated = await resolveId.call(
      { resolve: async () => ({ id: "/repo/apps/web/src/i18n/locales.ts" }) },
      "./locales",
      "/repo/apps/web/src/i18n/runtime.ts",
      {},
    );
    expect(unrelated).toBeNull();

    // Production builds stub unshipped non-Work locale catalogs while preserving shipped Work locales.
    const configResolved = plugin.configResolved as (config: { command: string }) => void;
    configResolved({ command: "build" });
    const ruId = stockInitializeI18nPath.replace("initializeI18n.ts", "translations/ru.json");
    const jaId = stockInitializeI18nPath.replace("initializeI18n.ts", "translations/ja.json");
    const stubbedRu = await resolveId.call(
      { resolve: async () => ({ id: ruId }) },
      "../../i18n/translations/ru.json",
      "/repo/apps/web/src/atum/i18n/overlay.ts",
      {},
    );
    expect(stubbedRu).toBe("\0atum-work-empty-locale");
    const keptJa = await resolveId.call(
      { resolve: async () => ({ id: jaId }) },
      "../../i18n/translations/ja.json",
      "/repo/apps/web/src/atum/i18n/overlay.ts",
      {},
    );
    expect(keptJa).toBeNull();
    const load = plugin.load as (id: string) => string | null;
    expect(load("\0atum-work-empty-locale")).toBe("export default {};");
  });
});
