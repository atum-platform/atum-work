import { describe, expect, it, vi } from "vite-plus/test";

import {
  hostOwnsRootHeader,
  rootCardOf,
  withoutRootHeader,
  withSettingsBack,
} from "./rootHeader.logic";

describe("root card", () => {
  const home = { routeName: "Home", column: undefined, pane: null, settingsOpen: false };

  it("is T3's Home route in the primary or only column", () => {
    expect(rootCardOf(home)).toBe("list");
    expect(rootCardOf({ ...home, column: "primary" })).toBe("list");
    expect(rootCardOf({ ...home, settingsOpen: true })).toBe("settings");
  });

  it("is never a pushed screen, sheet, detail column or inspector", () => {
    for (const routeName of [undefined, "Thread", "Settings", "SettingsEnvironmentNew", "NewTask"])
      expect(rootCardOf({ ...home, routeName })).toBeNull();
    for (const column of ["detail", "empty-detail"])
      expect(rootCardOf({ ...home, column })).toBeNull();
    expect(rootCardOf({ ...home, pane: "inspector" })).toBeNull();
  });

  it("belongs to the host while it is a list, whatever covers it on iPhone", () => {
    for (const atRoot of [true, false]) {
      expect(hostOwnsRootHeader({ card: "list", split: false, atRoot })).toBe(true);
      expect(hostOwnsRootHeader({ card: "settings", split: false, atRoot })).toBe(false);
      expect(hostOwnsRootHeader({ card: null, split: false, atRoot })).toBe(false);
      // Beside a detail column the host's header leaves with depth, so T3's returns.
      expect(hostOwnsRootHeader({ card: "list", split: true, atRoot })).toBe(atRoot);
    }
  });
});

describe("root header options", () => {
  it("removes the bar, the search field and every button, and keeps the screen's name", () => {
    const item = () => [{ type: "button", label: "New chat" }];
    const options = withoutRootHeader({
      title: "Threads",
      headerShown: true,
      headerTitle: () => null,
      headerSearchBarOptions: { placeholder: "Search threads" },
      unstable_headerLeftItems: item,
      unstable_headerCenterItems: item,
      unstable_headerRightItems: item,
      unstable_headerToolbarItems: item,
    });
    expect(options.headerShown).toBe(false);
    expect(options.title).toBe("Threads");
    expect(options.headerTitle).toBeUndefined();
    expect(options.headerSearchBarOptions).toBeUndefined();
    for (const items of [
      options.unstable_headerLeftItems,
      options.unstable_headerCenterItems,
      options.unstable_headerRightItems,
      options.unstable_headerToolbarItems,
    ])
      expect(items()).toEqual([]);
  });

  it("gives the Settings list a Back button and leaves its other items alone", () => {
    const right = () => [];
    const onPress = vi.fn();
    const options = withSettingsBack(
      { title: "Settings", headerShown: true, unstable_headerRightItems: right },
      { label: "Back", onPress },
    );
    expect(options).toMatchObject({ title: "Settings", headerShown: true });
    expect(options.unstable_headerRightItems).toBe(right);
    const [back] = options.unstable_headerLeftItems();
    expect(back).toMatchObject({
      type: "button",
      accessibilityLabel: "Back",
      icon: { type: "sfSymbol", name: "chevron.left" },
    });
    back!.onPress();
    expect(onPress).toHaveBeenCalledOnce();
  });
});
