/**
 * Locked 5-locale copy for Work's studios (REQ-WORK-COWORK-UPGRADE-01 W3, copy lock 2026-12-14):
 * the shared studio shell and the Docs, Sheets and Slides studios. Strings come verbatim from
 * `workCoworkW3CopyTable.json`; this module only picks the locale and fills the positional
 * placeholders (`%1$@`, `%1$lld`). Locale resolution is the W2b copy's.
 */
import {
  formatWorkCoworkTemplate,
  WORK_COWORK_LOCALES,
  type WorkCoworkCopyTable,
  type WorkCoworkLocale,
} from "./workCoworkCopyLoader";
import { resolveWorkCoworkLocale } from "./workCoworkW2bCopy.logic";
import rawTable from "./workCoworkW3CopyTable.json";

export { resolveWorkCoworkLocale };
export type WorkCoworkW3Key = keyof typeof rawTable;
export const WORK_COWORK_W3_COPY_TABLE: WorkCoworkCopyTable<WorkCoworkW3Key> = rawTable;
export const WORK_COWORK_W3_LOCALES = WORK_COWORK_LOCALES;
export type WorkCoworkW3Locale = WorkCoworkLocale;

export function formatWorkCoworkW3Copy(
  key: WorkCoworkW3Key,
  locale: WorkCoworkW3Locale,
  ...args: ReadonlyArray<string | number>
): string {
  return formatWorkCoworkTemplate(WORK_COWORK_W3_COPY_TABLE, key, locale, args);
}

/** The singular key for a count of one, the plural key otherwise (the lock's rule). */
export function countedW3Copy(
  locale: WorkCoworkW3Locale,
  count: number,
  single: WorkCoworkW3Key,
  plural: WorkCoworkW3Key,
): string {
  return count === 1
    ? formatWorkCoworkW3Copy(single, locale)
    : formatWorkCoworkW3Copy(plural, locale, count);
}

/** The platform key chord for a shortcut hint: `⌘Z` on Apple platforms, `Ctrl+Z` elsewhere. */
export function shortcutChord(key: string, platform: string): string {
  return /mac|iphone|ipad/i.test(platform) ? `⌘${key}` : `Ctrl+${key}`;
}
