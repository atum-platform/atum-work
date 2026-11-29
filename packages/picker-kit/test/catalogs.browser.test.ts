import { expect, it } from "vite-plus/test";

import en from "../../../apps/web/src/i18n/translations/en.json";
import { PICKER_KIT_CATALOGS, PICKER_KIT_WORDS } from "../src/translations";

it("translates only strings T3 still renders, the same set in every locale", () => {
  const locales = Object.values(PICKER_KIT_CATALOGS);
  expect(locales.length).toBeGreaterThan(0);
  const keys = Object.keys(locales[0]!).toSorted();
  for (const catalog of locales) {
    expect(Object.keys(catalog).toSorted()).toEqual(keys);
    for (const key of keys) {
      expect(en).toHaveProperty(key);
      // ICU variables survive translation.
      const variables = (text: string) => (text.match(/\{\w+\}/g) ?? []).toSorted();
      expect(variables(catalog[key]!)).toEqual(
        variables(String((en as unknown as Record<string, unknown>)[key])),
      );
    }
  }
});

it("has the host's words in every locale the kit translates", () => {
  for (const locale of Object.keys(PICKER_KIT_CATALOGS)) {
    expect(
      Object.keys(PICKER_KIT_WORDS[locale as keyof typeof PICKER_KIT_WORDS]).toSorted(),
    ).toEqual(Object.keys(PICKER_KIT_WORDS.en).toSorted());
  }
});
