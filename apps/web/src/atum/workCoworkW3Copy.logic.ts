/**
 * Locked 5-locale copy for Work's studios (REQ-WORK-COWORK-UPGRADE-01 W3, copy lock 2026-12-14):
 * the shared studio shell and the Docs, Sheets and Slides studios. Strings come verbatim from
 * `workCoworkW3CopyTable.ts`; this module only picks the locale and fills the positional
 * placeholders (`%1$@`, `%1$lld`). Locale resolution is the W2b copy's.
 */
import { resolveWorkCoworkLocale, type WorkCoworkW2bLocale } from "./workCoworkW2bCopy.logic";
import { WORK_COWORK_W3_COPY_TABLE } from "./workCoworkW3CopyTable";

export { resolveWorkCoworkLocale, WORK_COWORK_W3_COPY_TABLE };
export const WORK_COWORK_W3_LOCALES = ["en", "vi", "ja", "zh", "zh-Hant"] as const;
export type WorkCoworkW3Locale = WorkCoworkW2bLocale;
export type WorkCoworkW3Key = keyof typeof WORK_COWORK_W3_COPY_TABLE;

const PLACEHOLDER = /%(\d+)\$(?:@|lld)/g;

export function formatWorkCoworkW3Copy(
  key: WorkCoworkW3Key,
  locale: WorkCoworkW3Locale,
  ...args: ReadonlyArray<string | number>
): string {
  const template = WORK_COWORK_W3_COPY_TABLE[key][locale];
  return template.replace(PLACEHOLDER, (match, position: string) => {
    const value = args[Number(position) - 1];
    return value === undefined ? match : String(value);
  });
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
