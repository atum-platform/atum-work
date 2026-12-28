import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import {
  flattenThemeColor,
  getMobileThemeVariables as getStockMobileThemeVariables,
  themeColorContrastRatio,
  type MobileThemeAppearance,
  type MobileThemeVariables,
} from "@t3tools/shared/mobileTheme";
import { THEME_COLOR_ROLES } from "@t3tools/shared/themePalettes";
import { describe, expect, it } from "vite-plus/test";

import defaultThemeVariables from "../../../generated-uniwind-default-theme-variables.json";
import { createNativeComposerTheme } from "../../lib/nativeComposerTheme";
import {
  getMobileThemeColors,
  getMobileThemePreviewColors,
  getMobileThemeVariables,
  MOBILE_THEME_OPTIONS,
  normalizeMobileThemeMode,
  resolveMobileThemeIds,
} from "../stubs/mobileTheme";
import {
  ATUM_DESKTOP_THEME_COLORS,
  ATUM_KIT_FILLS,
  ATUM_PHONE_SURFACES,
  ATUM_THEME_COLORS,
  getAtumThemeVariables,
} from "./atumPalette";
import { getMobileThemeRuntimeVariables } from "./mobileThemeVariables";

const workspaceRoot = NodePath.resolve(import.meta.dirname, "../../../../..");
const desktopPalette = JSON.parse(
  NodeFS.readFileSync(NodePath.join(workspaceRoot, "atum-work/theme/atum.json"), "utf8"),
);
const APPEARANCES: ReadonlyArray<MobileThemeAppearance> = ["light", "dark"];

/** Atum Mobile's design exports, when this machine has the Atum Mobile checkout. */
const DESIGN_DIR =
  process.env.ATUM_MOBILE_DESIGN_DIR ??
  NodePath.join(
    process.env.HOME ?? "",
    "Projects/atum-mobile-client-agent-screen/ios/Vendor/AtumDesign",
  );
const PHONE_DESIGN_PATH = NodePath.join(DESIGN_DIR, "phone-design.json");
const KIT_TOKENS_PATH = NodePath.join(DESIGN_DIR, "atum-kit-tokens.json");

function hexOf(color: { red: number; green: number; blue: number }): string {
  return `#${[color.red, color.green, color.blue]
    .map((channel) =>
      Math.round(channel * 255)
        .toString(16)
        .padStart(2, "0"),
    )
    .join("")}`;
}

describe("Atum palette", () => {
  it("is Desktop Work's palette, role for role", () => {
    for (const role of THEME_COLOR_ROLES) {
      expect(ATUM_DESKTOP_THEME_COLORS.light[role]).toBe(desktopPalette.colors[role]);
      expect(ATUM_DESKTOP_THEME_COLORS.dark[role]).toBe(
        desktopPalette.variants.dark[role] ?? desktopPalette.colors[role],
      );
    }
  });

  it("paints Atum Mobile's phone surfaces and keeps Desktop's ink, accents and states", () => {
    for (const appearance of APPEARANCES) {
      const colors = ATUM_THEME_COLORS[appearance];
      const phone = ATUM_PHONE_SURFACES[appearance];
      expect(colors.canvas).toBe(phone.ground);
      expect(colors.sidebar).toBe(phone.ground);
      expect(colors.surface).toBe(phone.cell);
      expect(colors.messageSurface).toBe(phone.bubble);
      expect(colors.text).toBe(phone.ink);
      expect(colors.textMuted).toBe(phone.muted);
      for (const role of [
        "text",
        "accent",
        "messageAction",
        "error",
        "warning",
        "border",
      ] as const) {
        expect(colors[role]).toBe(ATUM_DESKTOP_THEME_COLORS[appearance][role]);
      }
    }
    expect(ATUM_THEME_COLORS.light.canvas).toBe("#f4f5f7");
    expect(ATUM_THEME_COLORS.dark.canvas).toBe("#17181c");
  });

  it.skipIf(!NodeFS.existsSync(PHONE_DESIGN_PATH))(
    "matches the Atum Mobile phone design export",
    () => {
      const design = JSON.parse(NodeFS.readFileSync(PHONE_DESIGN_PATH, "utf8"));
      for (const appearance of APPEARANCES) {
        for (const [role, hex] of Object.entries(ATUM_PHONE_SURFACES[appearance])) {
          expect(hexOf(design[appearance][role]), `${appearance}.${role}`).toBe(hex);
        }
      }
    },
  );

  it.skipIf(!NodeFS.existsSync(KIT_TOKENS_PATH))("matches the Atum Kit's fills", () => {
    const kit = JSON.parse(NodeFS.readFileSync(KIT_TOKENS_PATH, "utf8"));
    for (const appearance of APPEARANCES) {
      expect(hexOf(kit[appearance].sunk)).toBe(ATUM_KIT_FILLS[appearance].sunk);
      expect(hexOf(kit[appearance].ground)).toBe(ATUM_PHONE_SURFACES[appearance].ground);
      expect(hexOf(kit[appearance].ink)).toBe(ATUM_PHONE_SURFACES[appearance].ink);
    }
  });

  it("pins Work's key tokens to Atum's light and dark values", () => {
    const pinned = {
      light: {
        "--color-screen": "#f4f5f7",
        "--color-drawer": "#f4f5f7",
        "--color-card": "#ffffff",
        "--color-grouped-card": "#ffffff",
        "--color-subtle": "#ebedf0",
        "--color-foreground": "#1b1d22",
        "--color-foreground-muted": "#5f646d",
        "--color-primary": "#1b1d22",
        "--color-primary-foreground": "#ffffff",
        "--color-user-bubble": "#e6e8eb",
        "--color-danger-foreground": "#b42318",
        "--color-warning-foreground": "#9a5800",
      },
      dark: {
        "--color-screen": "#17181c",
        "--color-drawer": "#17181c",
        "--color-card": "#232429",
        "--color-grouped-card": "#232429",
        "--color-subtle": "#2a2b31",
        "--color-foreground": "#ecedf0",
        "--color-foreground-muted": "#9da2ab",
        "--color-primary": "#ecedf0",
        "--color-primary-foreground": "#17181c",
        "--color-user-bubble": "#2c2e33",
        "--color-danger-foreground": "#f0716a",
        "--color-warning-foreground": "#f0a93b",
      },
    } as const;
    for (const appearance of APPEARANCES) {
      const variables = getMobileThemeRuntimeVariables("t3-code", appearance, "ios");
      for (const [name, value] of Object.entries(pinned[appearance])) {
        expect(variables[name as keyof MobileThemeVariables], `${appearance} ${name}`).toBe(value);
      }
    }
  });

  it("replaces every stock T3 surface and text variable", () => {
    const stock = defaultThemeVariables as Record<MobileThemeAppearance, MobileThemeVariables>;
    for (const appearance of APPEARANCES) {
      const atum = getAtumThemeVariables(appearance);
      expect(Object.keys(atum).sort()).toEqual(Object.keys(stock[appearance]).sort());
      for (const variable of [
        "--color-screen",
        "--color-grouped-card",
        "--color-drawer",
        "--color-header",
        "--color-subtle",
        "--color-border",
        "--color-foreground",
        "--color-foreground-muted",
        "--color-primary",
        "--color-user-bubble",
      ] as const) {
        expect(atum[variable], `${appearance} ${variable}`).not.toBe(stock[appearance][variable]);
      }
    }
  });
});

describe("Atum palette lock", () => {
  it("ignores every saved T3 theme and platform", () => {
    for (const appearance of APPEARANCES) {
      const expected = getMobileThemeRuntimeVariables("t3-code", appearance, "ios");
      for (const themeId of ["t3-chat", "ocean", "grove", "material-you"] as const) {
        for (const platform of ["ios", "android"]) {
          expect(getMobileThemeRuntimeVariables(themeId, appearance, platform)).toBe(expected);
        }
      }
      expect(expected["--color-screen"]).toBe(ATUM_PHONE_SURFACES[appearance].ground);
    }
    expect(
      resolveMobileThemeIds({ themeId: "ocean", lightThemeId: "ember", darkThemeId: "iris" }),
    ).toEqual({ light: "t3-code", dark: "t3-code" });
    expect(normalizeMobileThemeMode("dark")).toBe("system");
    expect(MOBILE_THEME_OPTIONS).toEqual([{ id: "t3-code", label: "Atum" }]);
  });

  it("answers terminal, HTML and preview palette lookups with Atum's colours", () => {
    for (const appearance of APPEARANCES) {
      expect(getMobileThemeColors("ocean", appearance)).toBe(ATUM_THEME_COLORS[appearance]);
      expect(getMobileThemeVariables("iris", appearance)).toEqual(
        getAtumThemeVariables(appearance),
      );
      expect(getMobileThemePreviewColors("ember", appearance).canvas).toBe(
        ATUM_PHONE_SURFACES[appearance].ground,
      );
      // The stock derivation is untouched outside the graft.
      expect(getStockMobileThemeVariables("ocean", appearance)["--color-screen"]).not.toBe(
        ATUM_PHONE_SURFACES[appearance].ground,
      );
    }
  });

  it("gives the native composer Atum ink and placeholder", () => {
    for (const appearance of APPEARANCES) {
      const theme = createNativeComposerTheme(
        getMobileThemeRuntimeVariables("t3-code", appearance, "ios"),
      );
      expect(theme.text).toBe(ATUM_PHONE_SURFACES[appearance].ink);
      expect(theme.placeholder).toMatch(/^#[\da-f]{6}$/i);
    }
  });
});

describe("Atum palette contrast (WCAG AA)", () => {
  const TEXT_ROLES = [
    "--color-foreground",
    "--color-foreground-secondary",
    "--color-foreground-muted",
    "--color-placeholder",
    "--color-primary-text",
    "--color-md-link",
    "--color-header-foreground",
  ] as const;
  const PAIRS = [
    ["--color-primary-foreground", "--color-primary"],
    ["--color-prominent-action-foreground", "--color-prominent-action"],
    ["--color-user-bubble-foreground", "--color-user-bubble"],
    ["--color-danger-foreground", "--color-danger"],
    ["--color-warning-foreground", "--color-warning"],
    ["--color-thread-selected-foreground", "--color-thread-selected"],
    ["--color-thread-selected-foreground-muted", "--color-thread-selected"],
    ["--color-drawer-foreground", "--color-drawer"],
    ["--color-drawer-foreground-muted", "--color-drawer"],
    ["--color-secondary-foreground", "--color-secondary"],
    ["--color-md-code-text", "--color-md-code-bg"],
  ] as const;

  function resolved(appearance: MobileThemeAppearance) {
    const v = getMobileThemeRuntimeVariables("t3-code", appearance, "ios");
    const screen = v["--color-screen"];
    const opaque = (color: string) => flattenThemeColor(color, screen);
    const surfaces = {
      screen,
      card: opaque(v["--color-card"]),
      groupedCard: opaque(v["--color-grouped-card"]),
      drawer: opaque(v["--color-drawer"]),
      header: opaque(v["--color-header"]),
      sheet: opaque(v["--color-sheet-solid"]),
      subtle: opaque(v["--color-subtle"]),
    };
    return { v, opaque, surfaces };
  }

  it.each(APPEARANCES)("keeps body text at 4.5:1 on every %s surface", (appearance) => {
    const { v, opaque, surfaces } = resolved(appearance);
    for (const role of TEXT_ROLES) {
      for (const [name, surface] of Object.entries(surfaces)) {
        const ratio = themeColorContrastRatio(opaque(v[role]), surface);
        expect(ratio, `${appearance} ${role} on ${name}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });

  it.each(APPEARANCES)("keeps paired foregrounds at 4.5:1 in %s", (appearance) => {
    const { v, opaque } = resolved(appearance);
    for (const [foreground, background] of PAIRS) {
      const ratio = themeColorContrastRatio(opaque(v[foreground]), opaque(v[background]));
      expect(ratio, `${appearance} ${foreground} on ${background}`).toBeGreaterThanOrEqual(4.5);
    }
  });

  it.each(APPEARANCES)("keeps a selected row visible on the %s list", (appearance) => {
    const { v, surfaces } = resolved(appearance);
    expect(
      themeColorContrastRatio(v["--color-thread-selected"], surfaces.drawer),
    ).toBeGreaterThanOrEqual(1.2);
  });
});
