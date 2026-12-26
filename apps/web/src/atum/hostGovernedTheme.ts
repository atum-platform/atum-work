import {
  getThemeColorsForMode,
  getThemeDefinition,
  resolveThemeHalf,
  type ThemeAppearance,
  type ThemeHalves,
  type ThemePreference,
} from "../themePalette";
import { ATUM_PALETTE_THEME_ID } from "./atumPalette";

/**
 * When a shell-sharing Atum host governs appearance, a single-mode saved theme must never pin
 * Work to the opposite mode. Fall back to Atum's palette for the host's appearance when the
 * selected palette lacks colors for that mode.
 */
export function resolveHostGovernedThemeHalf(
  theme: ThemePreference,
  halves: ThemeHalves | null,
  appearance: ThemeAppearance,
): ThemePreference {
  const half = resolveThemeHalf(theme, halves, appearance);
  const definition = getThemeDefinition(half);
  if (definition && getThemeColorsForMode(definition, appearance) === null) {
    return getThemeDefinition(ATUM_PALETTE_THEME_ID) ? ATUM_PALETTE_THEME_ID : appearance;
  }
  return half;
}
