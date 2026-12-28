// Tier 1 for `components/CompactBrandTitle`. Owner ruling (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01):
// the Work header has no logo and no "Work" title, because Atum Mobile's own root header names the
// place. Nothing is drawn; `WorkspaceConnectionTitle` still swaps in T3's connection status.

/** Upstream aligns its title with this offset; there is no title to align. */
export function brandTitleOffset(): number {
  return 0;
}

export function CompactBrandTitle(
  _props: {
    readonly allowFontScaling?: boolean;
    readonly accessibilityLabel?: string;
    readonly fit?: boolean;
  } = {},
) {
  return null;
}
