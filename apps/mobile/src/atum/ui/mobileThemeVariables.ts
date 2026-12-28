// Atum Work graft tier 1: replaces `src/lib/mobileThemeVariables.ts`. Every theme id and platform
// resolves to Atum's palette (`./atumPalette.ts`), so a theme saved by stock T3 (Ocean, Material
// You, …) can never repaint Work inside Atum. The host's light or dark appearance still picks the
// variant. Keeps upstream's one invariant: a selected sidebar row stays visible on the drawer.
import {
  flattenThemeColor,
  themeColorWithContrast,
  type MobileThemeAppearance,
  type MobileThemeId,
  type MobileThemeVariables,
} from "@t3tools/shared/mobileTheme";

import { getAtumThemeVariables } from "./atumPalette";

function withVisibleSelection(variables: MobileThemeVariables): MobileThemeVariables {
  const selected = themeColorWithContrast(
    flattenThemeColor(variables["--color-thread-selected"], variables["--color-drawer"]),
    flattenThemeColor(variables["--color-drawer"], variables["--color-screen"]),
    1.2,
  );
  return {
    ...variables,
    "--color-thread-selected": selected,
    "--color-thread-selected-foreground": themeColorWithContrast(
      variables["--color-thread-selected-foreground"],
      selected,
    ),
    "--color-thread-selected-foreground-muted": themeColorWithContrast(
      variables["--color-thread-selected-foreground-muted"],
      selected,
    ),
  };
}

const cache = new Map<MobileThemeAppearance, MobileThemeVariables>();

export function getMobileThemeRuntimeVariables(
  _themeId: MobileThemeId,
  appearance: MobileThemeAppearance,
  _platform: string,
): MobileThemeVariables {
  let variables = cache.get(appearance);
  if (variables === undefined) {
    variables = Object.freeze(withVisibleSelection(getAtumThemeVariables(appearance)));
    cache.set(appearance, variables);
  }
  return variables;
}
