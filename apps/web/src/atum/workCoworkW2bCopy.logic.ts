/**
 * Locked 5-locale copy for Work's version history, replacement banner, conflict dialog and
 * live-edit hold notice (REQ-WORK-COWORK-UPGRADE-01, copy lock 2026-12-14). Strings come
 * verbatim from `workCoworkW2bCopyTable.json`; this module only picks the locale and fills the
 * positional placeholders (`%1$@`, `%2$@`, `%1$lld`).
 */
import { resolveLocale } from "@t3tools/client-runtime/locales";

import {
  formatWorkCoworkTemplate,
  WORK_COWORK_LOCALES,
  type WorkCoworkCopyTable,
  type WorkCoworkLocale,
} from "./workCoworkCopyLoader";
import rawTable from "./workCoworkW2bCopyTable.json";

export type WorkCoworkW2bKey = keyof typeof rawTable;
export const WORK_COWORK_W2B_COPY_TABLE: WorkCoworkCopyTable<WorkCoworkW2bKey> = rawTable;
export const WORK_COWORK_W2B_LOCALES = WORK_COWORK_LOCALES;
export type WorkCoworkW2bLocale = WorkCoworkLocale;

export function formatWorkCoworkCopy(
  key: WorkCoworkW2bKey,
  locale: WorkCoworkW2bLocale,
  ...args: ReadonlyArray<string | number>
): string {
  return formatWorkCoworkTemplate(WORK_COWORK_W2B_COPY_TABLE, key, locale, args);
}

/**
 * The app language when it is one of the five Work copy locales; "system" follows the host's
 * languages (so a Vietnamese or Traditional Chinese system gets its own copy even though the
 * app catalog lacks it). Any other explicit app language falls back to English.
 */
export function resolveWorkCoworkLocale(
  language: string,
  systemLocales: ReadonlyArray<string>,
): WorkCoworkW2bLocale {
  const supported: ReadonlyArray<string> = WORK_COWORK_W2B_LOCALES;
  if (supported.includes(language)) return language as WorkCoworkW2bLocale;
  if (language !== "system") return "en";
  // The shared resolver matches Traditional Chinese only by exact tag; regions map to zh-Hant here.
  const tags = systemLocales.map((tag) =>
    /^zh[-_](hant|tw|hk|mo)\b/i.test(tag.trim()) ? "zh-Hant" : tag,
  );
  return resolveLocale(language, tags, supported, "en") as WorkCoworkW2bLocale;
}
