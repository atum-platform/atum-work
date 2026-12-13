/**
 * Locked 5-locale copy for Work's version history, replacement banner, conflict dialog and
 * live-edit hold notice (REQ-WORK-COWORK-UPGRADE-01, copy lock 2026-12-14). Strings come
 * verbatim from `workCoworkW2bCopyTable.ts`; this module only picks the locale and fills the
 * positional placeholders (`%1$@`, `%2$@`, `%1$lld`).
 */
import { resolveLocale } from "@t3tools/client-runtime/locales";

import { WORK_COWORK_W2B_COPY_TABLE } from "./workCoworkW2bCopyTable";

export { WORK_COWORK_W2B_COPY_TABLE };
export const WORK_COWORK_W2B_LOCALES = ["en", "vi", "ja", "zh", "zh-Hant"] as const;
export type WorkCoworkW2bLocale = (typeof WORK_COWORK_W2B_LOCALES)[number];
export type WorkCoworkW2bKey = keyof typeof WORK_COWORK_W2B_COPY_TABLE;
type CopyArg = string | number;

const PLACEHOLDER = /%(\d+)\$(?:@|lld)/g;

export function formatWorkCoworkCopy(
  key: WorkCoworkW2bKey,
  locale: WorkCoworkW2bLocale,
  ...args: ReadonlyArray<CopyArg>
): string {
  const template = WORK_COWORK_W2B_COPY_TABLE[key][locale];
  return template.replace(PLACEHOLDER, (match, position: string) => {
    const value = args[Number(position) - 1];
    return value === undefined ? match : String(value);
  });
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
