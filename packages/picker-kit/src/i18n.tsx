// The kit's words go through GT, as in T3. A host that has no GT of its own wraps the kit in
// PickerKitI18nProvider, which sets GT up once with the kit's own catalogs. Nothing is fetched.
import { GTProvider, initializeGTSPA } from "gt-react";
import type { ReactNode } from "react";

import type * as Api from "./api";
import { PICKER_KIT_CATALOGS, PICKER_KIT_WORDS } from "./translations";

const DEFAULT_LOCALE = "en";

/** The kit's catalogs by GT's canonical locale code; English is the source text. */
const catalogs: Readonly<Record<string, Readonly<Record<string, string>>>> = PICKER_KIT_CATALOGS;

/** GT's code for a locale the kit has words for, else English. */
export const resolvePickerKitLocale: typeof Api.resolvePickerKitLocale = (locale) => {
  const wanted = (locale ?? DEFAULT_LOCALE).toLowerCase();
  const known = Object.keys(catalogs).find((code) => code.toLowerCase() === wanted);
  if (known) return known;
  // Traditional Chinese by script or region.
  if (/^zh-(hant|tw|hk|mo)\b/.test(wanted) && "zh-Hant" in catalogs) return "zh-Hant";
  const language = wanted.split("-")[0]!;
  return Object.keys(catalogs).find((code) => code.toLowerCase() === language) ?? DEFAULT_LOCALE;
};

let initialized = false;

function initializeOnce(locale: string) {
  if (initialized) return;
  initialized = true;
  void initializeGTSPA({
    defaultLocale: DEFAULT_LOCALE,
    locales: [DEFAULT_LOCALE, ...Object.keys(catalogs)],
    locale,
    loadTranslations: async (code: string) => catalogs[code] ?? {},
    // GT's default drops a catalog from its cache after 60 s.
    cacheExpiryTime: null,
  });
}

export const PickerKitI18nProvider: typeof Api.PickerKitI18nProvider = (props: {
  readonly locale?: string | undefined;
  readonly children?: ReactNode;
}) => {
  const locale = resolvePickerKitLocale(props.locale);
  initializeOnce(locale);
  return (
    <GTProvider locale={locale} translations={{ [locale]: catalogs[locale] ?? {} }}>
      {props.children}
    </GTProvider>
  );
};

export const pickerKitWords: typeof Api.pickerKitWords = (locale) => {
  const resolved = resolvePickerKitLocale(locale);
  return resolved in PICKER_KIT_WORDS
    ? PICKER_KIT_WORDS[resolved as keyof typeof PICKER_KIT_WORDS]
    : PICKER_KIT_WORDS.en;
};
