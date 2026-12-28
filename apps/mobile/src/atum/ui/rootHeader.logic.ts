/** Pure decisions behind the native root header (P3 native chrome); see `rootCard.ts`. */

/** `list`: a workspace tab's list. `settings`: T3's Settings list. Null: any other screen. */
export type AtumRootCard = "list" | "settings" | null;

export function rootCardOf(input: {
  readonly routeName: string | undefined;
  readonly column: string | undefined;
  readonly pane: string | null;
  readonly settingsOpen: boolean;
}): AtumRootCard {
  // The detail and inspector columns can inherit the root's route from the navigator around them.
  if (input.routeName !== "Home" || input.pane === "inspector") return null;
  if (input.column !== undefined && input.column !== "primary") return null;
  return input.settingsOpen ? "settings" : "list";
}

/**
 * The host's header stands over the root list. In one column that is true of the card itself, even
 * while a pushed screen covers it. Beside a detail column the list stays on screen after the host
 * hides its header (`depth > 0`), so T3's own header returns there.
 */
export function hostOwnsRootHeader(input: {
  readonly card: AtumRootCard;
  readonly split: boolean;
  readonly atRoot: boolean;
}): boolean {
  return input.card === "list" && (!input.split || input.atRoot);
}

const noItems = () => [];

const NO_HEADER = {
  headerShown: false,
  headerTitle: undefined,
  headerLeft: undefined,
  headerRight: undefined,
  headerSearchBarOptions: undefined,
  unstable_headerLeftItems: noItems,
  unstable_headerCenterItems: noItems,
  unstable_headerRightItems: noItems,
  // UIKit draws a bottom toolbar even when the navigation bar is hidden.
  unstable_headerToolbarItems: noItems,
};

/** The root list's header options with every visible part removed. `title` stays: Back names it. */
export function withoutRootHeader<Options extends object>(
  options: Options,
): Omit<Options, keyof typeof NO_HEADER> & typeof NO_HEADER {
  return { ...options, ...NO_HEADER };
}

/**
 * T3 leaves its Settings list by tab, and the graft has no T3 tabs, so the list gets the same
 * leading Back button its pages have.
 */
export function withSettingsBack<Options extends object>(
  options: Options,
  back: { readonly label: string; readonly onPress: () => void },
) {
  const item = {
    type: "button" as const,
    identifier: "atum-settings-back",
    label: back.label,
    accessibilityLabel: back.label,
    icon: { type: "sfSymbol" as const, name: "chevron.left" as const },
    onPress: back.onPress,
  };
  return { ...options, unstable_headerLeftItems: () => [item] };
}
