/* oxlint-disable t3code/no-mock-soup-in-tests -- React Native and react-native-svg cannot load in Node; the mocks only turn their host views into markup */
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import type { ReactNode } from "react";
import { renderToStaticMarkup } from "react-dom/server";
import { describe, expect, it, vi } from "vite-plus/test";

vi.mock("react-native", () => ({
  StyleSheet: { flatten: (style: unknown) => style },
  View: (props: { children?: ReactNode }) => <div data-view="">{props.children}</div>,
}));
vi.mock("react-native-svg", () => ({
  default: (props: {
    children?: ReactNode;
    viewBox: string;
    width: number;
    height: number;
    accessibilityLabel?: string;
  }) => (
    <svg
      viewBox={props.viewBox}
      width={props.width}
      height={props.height}
      aria-label={props.accessibilityLabel}
    >
      {props.children}
    </svg>
  ),
  Path: (props: { d: string; fill: string; stroke?: string }) => (
    <path d={props.d} fill={props.fill} stroke={props.stroke} />
  ),
}));
vi.mock("uniwind", () => ({ withUniwind: (component: unknown) => component }));

import { SymbolView } from "./AppSymbol";
import {
  ATUM_ICON_BY_MATERIAL_NAME,
  ATUM_ICON_BY_SF_SYMBOL,
  ATUM_PHOSPHOR_FILL,
  ATUM_PHOSPHOR_LIGHT,
  type AtumPhosphorIconRef,
  atumIconFor,
  atumPhosphorPaths,
} from "./atumPhosphorIcons";
import IconAlertTriangle from "./tabler/IconAlertTriangle";
import IconGitCommit from "./tabler/IconGitCommit";

const MOBILE_SRC = NodePath.resolve(import.meta.dirname, "../..");
const read = (file: string) => NodeFS.readFileSync(NodePath.join(MOBILE_SRC, file), "utf8");
/** The bracket keeps the guard from finding itself. */
const EXCLUDED = /gi[f]t/i;

/** The keys of one of upstream's Android icon tables, read from its source. */
function upstreamNames(table: string): string[] {
  const body = read("components/ui/AppSymbol.android.tsx")
    .split(`const ${table} = {`)[1]!
    .split("} satisfies")[0]!;
  return [...body.matchAll(/^\s+(?:"([^"]+)"|(\w+)): Icon/gm)].map(
    (match) => match[1] ?? match[2]!,
  );
}

describe("Atum Phosphor icons", () => {
  it("copies every path unchanged from Atum Mobile's catalog when it is present", () => {
    const design =
      process.env.ATUM_MOBILE_DESIGN_DIR ??
      NodePath.join(
        process.env.HOME ?? "",
        "Projects/atum-mobile-client-agent-screen/ios/Vendor/AtumDesign",
      );
    const file = NodePath.join(design, "../AtumKitIcons/phosphor-icons.json");
    if (!NodeFS.existsSync(file)) return;
    const catalog = JSON.parse(NodeFS.readFileSync(file, "utf8")) as {
      readonly viewBox: readonly number[];
      readonly light: Readonly<Record<string, readonly string[]>>;
      readonly fill: Readonly<Record<string, readonly string[]>>;
    };
    expect(catalog.viewBox).toEqual([0, 0, 256, 256]);
    for (const [name, paths] of Object.entries(ATUM_PHOSPHOR_LIGHT))
      expect(paths, name).toEqual(catalog.light[name]);
    for (const [name, paths] of Object.entries(ATUM_PHOSPHOR_FILL))
      expect(paths, name).toEqual(catalog.fill[name]);
  });

  it("maps every name upstream's AppSymbol declares, and nothing else", () => {
    const symbols = upstreamNames("ANDROID_ICON_BY_SF_SYMBOL");
    const materials = upstreamNames("ANDROID_ICON_BY_MATERIAL_NAME");
    expect(symbols.length).toBeGreaterThan(150);
    expect(Object.keys(ATUM_ICON_BY_SF_SYMBOL).toSorted()).toEqual(symbols.toSorted());
    expect(Object.keys(ATUM_ICON_BY_MATERIAL_NAME).toSorted()).toEqual(materials.toSorted());
    // iOS draws these itself instead of asking for an SF Symbol; the overlay must know each one.
    const custom = read("components/ui/AppSymbol.tsx").split("const CUSTOM_ICONS = {")[1]!;
    for (const [, quoted, bare] of custom
      .split("};")[0]!
      .matchAll(/^\s+(?:"([^"]+)"|(\w+)): Icon/gm))
      expect(symbols).toContain(quoted ?? bare);
  });

  it("resolves every mapping to real paths and embeds no unused icon", () => {
    const refs: AtumPhosphorIconRef[] = [
      ...Object.values(ATUM_ICON_BY_SF_SYMBOL),
      ...Object.values(ATUM_ICON_BY_MATERIAL_NAME),
      "git-commit",
      "warning",
    ];
    const light = new Set<string>();
    const fill = new Set<string>();
    for (const ref of refs) {
      const paths = atumPhosphorPaths(ref);
      expect(paths.length).toBeGreaterThan(0);
      for (const path of paths) expect(path).toMatch(/^M[\d.,\- a-zA-Z]+$/);
      if (typeof ref === "string") light.add(ref);
      else fill.add(ref.name);
    }
    expect(Object.keys(ATUM_PHOSPHOR_LIGHT).toSorted()).toEqual([...light].toSorted());
    expect(Object.keys(ATUM_PHOSPHOR_FILL).toSorted()).toEqual([...fill].toSorted());
  });

  it("uses Atum Mobile's own choices for the root chrome, and Fill only for filled states", () => {
    expect(ATUM_ICON_BY_SF_SYMBOL).toMatchObject({
      plus: "plus",
      magnifyingglass: "magnifying-glass",
      "slider.horizontal.3": "sliders-horizontal",
      "square.and.pencil": "note-pencil",
      gearshape: "gear",
      ellipsis: "dots-three",
      "chevron.left": "caret-left",
      xmark: "x",
      "square.and.arrow.up": "share-network",
    });
    const filled = Object.entries(ATUM_ICON_BY_SF_SYMBOL).filter(
      ([, ref]) => typeof ref !== "string",
    );
    expect(filled.map(([name]) => name).toSorted()).toEqual([
      "folder.fill",
      "line.3.horizontal.decrease.circle.fill",
      "star.fill",
      "stop.fill",
    ]);
  });

  it("carries none of the names App Review guards exclude", () => {
    for (const file of [
      "atum/ui/atumPhosphorIcons.ts",
      "atum/ui/atumPhosphorIcons.test.tsx",
      "atum/ui/AppSymbol.tsx",
      "atum/ui/AtumPhosphorIcon.tsx",
    ])
      expect(read(file), file).not.toMatch(EXCLUDED);
  });
});

describe("AppSymbol overlay", () => {
  it("draws the catalog path at the asked size and colour", () => {
    const html = renderToStaticMarkup(
      <SymbolView name="square.and.pencil" size={18} tintColor="#123456" />,
    );
    expect(html).toContain('viewBox="0 0 256 256" width="18" height="18"');
    expect(html).toContain(`<path d="${ATUM_PHOSPHOR_LIGHT["note-pencil"][0]}" fill="#123456"`);
    expect(html).not.toContain("aria-label");
    expect(renderToStaticMarkup(<SymbolView name="plus" accessibilityLabel="Add" />)).toContain(
      'width="24" height="24" aria-label="Add"',
    );
  });

  it("prefers the Material half of a paired name, which knows an open folder", () => {
    expect(atumIconFor({ ios: "folder.fill", android: "folder_open" })).toBe("folder-open");
    expect(atumIconFor({ ios: "lock.fill", android: "lock" })).toBe("lock-simple");
    expect(atumIconFor("folder.fill")).toEqual({ name: "folder-simple", weight: "fill" });
  });

  it("falls back only to what the caller passed for an undeclared name", () => {
    for (const name of ["not.a.symbol", "toString", "constructor"]) {
      expect(atumIconFor(name as never)).toBeNull();
      expect(renderToStaticMarkup(<SymbolView name={name as never} />)).toBe("");
      expect(renderToStaticMarkup(<SymbolView name={name as never} fallback={<b>x</b>} />)).toBe(
        "<b>x</b>",
      );
    }
  });

  it("rotates a wrapping view, not the SVG path", () => {
    const html = renderToStaticMarkup(
      <SymbolView name="chevron.right" style={{ transform: [{ rotate: "90deg" }] }} />,
    );
    expect(html).toMatch(/^<div data-view="">.*<svg/);
  });

  it("covers the two screens that import Tabler directly", () => {
    expect(renderToStaticMarkup(<IconGitCommit size={17} color="#111111" />)).toContain(
      ATUM_PHOSPHOR_LIGHT["git-commit"][0],
    );
    expect(renderToStaticMarkup(<IconAlertTriangle size={15} color="#222222" />)).not.toContain(
      "stroke",
    );
    expect(
      renderToStaticMarkup(<IconAlertTriangle size={15} color="#333333" fill="#333333" />),
    ).toContain('stroke="#333333"');
  });
});

describe("native bar buttons on pushed screens", () => {
  it("name their icons to UIKit and never take a drawn Phosphor icon", () => {
    // `UIBarButtonItem` takes an SF Symbol name or an image. A React element there would crash or
    // draw nothing, so these modules must stay independent of the `AppSymbol` component.
    for (const file of ["components/ui/Toolbar.tsx", "native/NativeHeaderToolbar.tsx"])
      expect(read(file), file).not.toMatch(/import\s+\{[^}]*\bSymbolView\b[^}]*\}\s+from/);
    expect(read("native/NativeHeaderToolbar.tsx")).toContain(
      'if (typeof icon === "string") return { type: "sfSymbol", name: icon as never };',
    );
    // AppBar passes names on as strings; the overlay keeps the same name type, so they stay valid.
    expect(read("components/ui/AppBar.tsx")).not.toContain("<SymbolView");
  });
});
