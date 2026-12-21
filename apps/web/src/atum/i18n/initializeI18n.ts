import { initializeGT } from "gt-react";

import { DEFAULT_LOCALE, SUPPORTED_LOCALES } from "../../i18n/locales";
import { loadTranslations } from "./overlay";

/** Marker exported only by the Atum overlay initializer (absent on stock `i18n/initializeI18n`). */
export const ATUM_I18N_OVERLAY = true;

/** Sets up GT's singletons with the Atum Work translation overlay merged over stock catalogs. */
export function initializeI18n(init: typeof initializeGT = initializeGT): void {
  init({
    defaultLocale: DEFAULT_LOCALE,
    locales: [...SUPPORTED_LOCALES],
    loadTranslations,
  });
}

// Match stock `apps/web/src/i18n/initializeI18n.ts` (v0.1.17+), which initializes GT on module import.
initializeI18n();
