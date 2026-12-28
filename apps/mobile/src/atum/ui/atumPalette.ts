// Work's palette in Atum Mobile (REQ-T3-MOBILE-UI-ASSIMILATION-01): Desktop Work's T3 theme file
// (`atum-work/theme/atum.json`) through upstream's own `createMobileThemeVariables`. Only the
// surfaces come from Atum Mobile (ground, cells, bubble, inset fill), so Chats, Work and Drive
// share one ground.
import {
  createMobileThemeVariables,
  type MobileThemeAppearance,
  type MobileThemeVariables,
} from "@t3tools/shared/mobileTheme";
import {
  THEME_COLOR_ROLES,
  type ThemeColorRole,
  type ThemeColors,
} from "@t3tools/shared/themePalettes";

import atumPaletteFile from "../../../../../atum-work/theme/atum.json";

/**
 * Atum Mobile's phone surfaces, from `ios/Vendor/AtumDesign/phone-design.json` (approved design
 * commit ab95e8fc16e92878ea1702f8ca20bad9f1075fb2), as sRGB hex. `atumPalette.test.ts` re-derives
 * them from that export when the Atum Mobile checkout is present.
 */
export const ATUM_PHONE_SURFACES = Object.freeze({
  light: Object.freeze({
    ground: "#f4f5f7",
    cell: "#ffffff",
    glassOpaque: "#fcfcfc",
    bubble: "#e6e8eb",
    frame: "#e6e8ec",
    ink: "#1b1d22",
    muted: "#5f646d",
    eclipseTile: "#1b1d22",
  }),
  dark: Object.freeze({
    ground: "#17181c",
    cell: "#232429",
    glassOpaque: "#26272b",
    bubble: "#2c2e33",
    frame: "#0e0f11",
    ink: "#ecedf0",
    muted: "#9da2ab",
    eclipseTile: "#0e0f11",
  }),
} as const);

/**
 * The Atum Kit's inset fill (`sunk`, `ios/Vendor/AtumDesign/atum-kit-tokens.json`, Kit 0.1.0) for
 * quiet fills on the ground: search fields, chips and secondary buttons. Desktop's `muted` is
 * tuned for its white window and would vanish on the phone's ground.
 */
export const ATUM_KIT_FILLS = Object.freeze({
  light: Object.freeze({ sunk: "#ebedf0" }),
  dark: Object.freeze({ sunk: "#2a2b31" }),
} as const);

type AtumPaletteFile = {
  readonly version: number;
  readonly name: string;
  readonly colors: Readonly<Record<string, string>>;
  readonly variants: { readonly dark: Readonly<Record<string, string>> };
};

const palette = atumPaletteFile as AtumPaletteFile;

function completeColors(colors: Readonly<Record<string, string>>, label: string): ThemeColors {
  const missing = THEME_COLOR_ROLES.filter((role) => typeof colors[role] !== "string");
  if (missing.length > 0) throw new Error(`Atum palette (${label}) lacks ${missing.join(", ")}`);
  return Object.fromEntries(THEME_COLOR_ROLES.map((role) => [role, colors[role]!])) as ThemeColors;
}

/** Desktop Work's palette for each appearance, exactly as the desktop publishes it. */
export const ATUM_DESKTOP_THEME_COLORS: Readonly<Record<MobileThemeAppearance, ThemeColors>> =
  Object.freeze({
    light: completeColors(palette.colors, "light"),
    dark: completeColors({ ...palette.colors, ...palette.variants.dark }, "dark"),
  });

/** The roles Atum Mobile's phone surfaces take over from Desktop's window palette. */
function phoneSurfaceRoles(
  appearance: MobileThemeAppearance,
): Partial<Record<ThemeColorRole, string>> {
  const phone = ATUM_PHONE_SURFACES[appearance];
  const kit = ATUM_KIT_FILLS[appearance];
  return {
    canvas: phone.ground,
    chrome: phone.ground,
    toolbar: phone.ground,
    toolbarControl: phone.cell,
    surface: phone.cell,
    surfaceRaised: phone.cell,
    surfaceOverlay: phone.glassOpaque,
    sidebar: phone.ground,
    sidebarControlSurface: kit.sunk,
    muted: kit.sunk,
    secondary: kit.sunk,
    messageSurface: phone.bubble,
    terminalBackground: phone.ground,
  };
}

/** Work's palette inside Atum Mobile: Desktop's roles on Atum Mobile's phone surfaces. */
export const ATUM_THEME_COLORS: Readonly<Record<MobileThemeAppearance, ThemeColors>> =
  Object.freeze({
    light: Object.freeze({ ...ATUM_DESKTOP_THEME_COLORS.light, ...phoneSurfaceRoles("light") }),
    dark: Object.freeze({ ...ATUM_DESKTOP_THEME_COLORS.dark, ...phoneSurfaceRoles("dark") }),
  });

/** Every `--color-*` variable, derived by upstream's own palette mapping. */
export function getAtumThemeVariables(appearance: MobileThemeAppearance): MobileThemeVariables {
  const colors = ATUM_THEME_COLORS[appearance];
  // Grouped lists sit as cells on the ground, like Atum Mobile's settings and rosters.
  return createMobileThemeVariables(colors, appearance, ATUM_PHONE_SURFACES[appearance].cell);
}

export const ATUM_PALETTE_NAME = palette.name;
