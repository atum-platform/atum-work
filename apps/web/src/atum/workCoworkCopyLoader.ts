/** Shared typed loader and positional formatter for locked 5-locale Work cowork copy tables. */
export const WORK_COWORK_LOCALES = ["en", "vi", "ja", "zh", "zh-Hant"] as const;
export type WorkCoworkLocale = (typeof WORK_COWORK_LOCALES)[number];
export type WorkCoworkCopyTable<K extends string = string> = Readonly<
  Record<K, Readonly<Record<WorkCoworkLocale, string>>>
>;

const PLACEHOLDER = /%(\d+)\$(?:@|lld)/g;

export function formatWorkCoworkTemplate<K extends string>(
  table: WorkCoworkCopyTable<K>,
  key: K,
  locale: WorkCoworkLocale,
  args: ReadonlyArray<string | number>,
): string {
  const template = table[key][locale];
  return template.replace(PLACEHOLDER, (match, position: string) => {
    const value = args[Number(position) - 1];
    return value === undefined ? match : String(value);
  });
}
