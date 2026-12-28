// Atum Work graft tier 1 (§3.5): the theme mode is always `system` (`Appearance.setColorScheme` is
// process-global, so the host's appearance drives both apps), and every theme id and palette lookup
// answers with Atum's palette, so a theme saved by stock T3 never overrides it (REQ-T3-MOBILE-UI-
// ASSIMILATION-01). Everything else passes through to the shared theme module.
export * from "@t3tools/shared/mobileTheme";
import {
  DEFAULT_MOBILE_THEME_ID,
  themeColorToNativeColor,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeIds,
  type MobileThemeMode,
  type MobileThemeVariables,
} from "@t3tools/shared/mobileTheme";
import type { ThemeColors } from "@t3tools/shared/themePalettes";
import type { ThemePreviewColors } from "@t3tools/shared/themePreview";

import { ATUM_THEME_COLORS, getAtumThemeVariables } from "../ui/atumPalette";

export function normalizeMobileThemeMode(_value: unknown): MobileThemeMode {
  return "system";
}

const ATUM_THEME_IDS: MobileThemeIds = Object.freeze({
  light: DEFAULT_MOBILE_THEME_ID,
  dark: DEFAULT_MOBILE_THEME_ID,
});

export function resolveMobileThemeIds(_preferences: unknown): MobileThemeIds {
  return ATUM_THEME_IDS;
}

/** The only theme Work offers inside Atum. */
export const MOBILE_THEME_OPTIONS: ReadonlyArray<{
  readonly id: MobileThemeId;
  readonly label: string;
  // oxlint-disable-next-line t3code/no-untranslated-copy -- the palette's product name
}> = Object.freeze([{ id: DEFAULT_MOBILE_THEME_ID, label: "Atum" }]);

export function getMobileThemeColors(
  _themeId: unknown,
  appearance: MobileThemeAppearance,
): ThemeColors {
  return ATUM_THEME_COLORS[appearance];
}

export function getMobileThemeVariables(
  _themeId: unknown,
  appearance: MobileThemeAppearance,
  overrides: Partial<MobileThemeVariables> | null = null,
): MobileThemeVariables {
  const variables = getAtumThemeVariables(appearance);
  return overrides ? ({ ...variables, ...overrides } as MobileThemeVariables) : variables;
}

export function getMobileThemePreviewColors(
  _themeId: unknown,
  appearance: MobileThemeAppearance,
): ThemePreviewColors {
  const colors = ATUM_THEME_COLORS[appearance];
  return {
    canvas: themeColorToNativeColor(colors.canvas),
    accent: themeColorToNativeColor(colors.accent),
    messageAction: themeColorToNativeColor(colors.messageAction),
  };
}
