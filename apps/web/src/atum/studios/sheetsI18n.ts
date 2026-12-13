/**
 * The spreadsheet engine's own chrome (cell menus, sheet tab menu, find and replace, proposal
 * cards) in the app's language: BetterOffice's shipped locale for it, with the locked W3 Sheets
 * strings laid over the entries that mean the same thing, so the studio says one thing one way.
 */
import { deepMerge, en, ja, vi, zhCN, zhTW, type Translations } from "@betteroffice/xlsx-i18n";

import {
  formatWorkCoworkW3Copy,
  type WorkCoworkW3Key,
  type WorkCoworkW3Locale,
} from "../workCoworkW3Copy.logic";

const ENGINE_LOCALES: Record<WorkCoworkW3Locale, Translations> = {
  en,
  vi,
  ja,
  zh: zhCN,
  "zh-Hant": zhTW,
};

export function sheetsEngineTranslations(locale: WorkCoworkW3Locale): Translations {
  const t = (key: WorkCoworkW3Key) => formatWorkCoworkW3Copy(key, locale);
  const locked: Translations = {
    toolbar: {
      bold: t("work.cowork.w3.sheets.formatBoldAction"),
      italic: t("work.cowork.w3.sheets.formatItalicAction"),
      textColor: t("work.cowork.w3.sheets.formatTextColorAction"),
      fillColor: t("work.cowork.w3.sheets.formatFillColorAction"),
      horizontalAlignment: t("work.cowork.w3.sheets.formatAlignLabel"),
      textWrapping: t("work.cowork.w3.sheets.formatWrapTextAction"),
      formulaBarLabel: t("work.cowork.w3.sheets.formulaBarLabel"),
      formulaPlaceholder: t("work.cowork.w3.sheets.formulaBarPlaceholder"),
      numberFormats: {
        number: t("work.cowork.w3.sheets.formatNumberAction"),
        currency: t("work.cowork.w3.sheets.formatCurrencyAction"),
        percent: t("work.cowork.w3.sheets.formatPercentAction"),
        date: t("work.cowork.w3.sheets.formatDateAction"),
      },
      wrapping: { wrap: t("work.cowork.w3.sheets.formatWrapTextAction") },
    },
    commands: {
      numberFormat: t("work.cowork.w3.sheets.numberFormatLabel"),
      insertSheet: t("work.cowork.w3.sheets.addSheetAction"),
      deleteSheet: t("work.cowork.w3.sheets.deleteSheetAction"),
      renameSheet: t("work.cowork.w3.sheets.renameSheetAction"),
      reasons: { lastSheet: t("work.cowork.w3.sheets.lastSheetDeleteError") },
    },
    editor: {
      sheetTabsLabel: t("work.cowork.w3.sheets.sheetTabsLabel"),
      renameSheetLabel: t("work.cowork.w3.sheets.renameSheetPlaceholder"),
    },
    proposals: {
      accept: t("work.cowork.w3.sheets.acceptChangesAction"),
      reject: t("work.cowork.w3.sheets.rejectChangesAction"),
    },
  };
  return deepMerge(
    deepMerge(en as Record<string, unknown>, ENGINE_LOCALES[locale] as Record<string, unknown>),
    locked as Record<string, unknown>,
  ) as Translations;
}
