/**
 * Right panel width as a share of the row it splits with the chat, so hiding the sidebar or resizing the
 * window grows both columns together instead of handing every freed pixel to the chat.
 */
export const RIGHT_PANEL_MIN_WIDTH = 360;
/** Below this, the sibling chat column's composer overflows. */
export const SIBLING_COLUMN_MIN_WIDTH = 360;
const RIGHT_PANEL_MAX_VIEWPORT_FRACTION = 0.7;
export const RIGHT_PANEL_DEFAULT_RATIO = 0.5;

export interface PanelWidthBounds {
  readonly min: number;
  readonly max: number;
}

export function rightPanelWidthBounds(viewportWidth: number, rowWidth?: number): PanelWidthBounds {
  const fractionCap = Math.floor(viewportWidth * RIGHT_PANEL_MAX_VIEWPORT_FRACTION);
  const rowCap = rowWidth === undefined ? Infinity : Math.floor(rowWidth) - SIBLING_COLUMN_MIN_WIDTH;
  // Keep max >= min; an inverted clamp would overwrite the saved width on drag end.
  return {
    min: RIGHT_PANEL_MIN_WIDTH,
    max: Math.max(RIGHT_PANEL_MIN_WIDTH, Math.min(fractionCap, rowCap)),
  };
}

/**
 * A stored share of the row, in pixels. Widths saved in pixels before widths became shares (above 1) are
 * read as unset, so every panel starts following its row; the next drag stores a share.
 */
export function storedWidthToPixels(stored: number, basis: number): number | null {
  return stored > 0 && stored <= 1 ? Math.round(stored * basis) : null;
}

export function pixelsToStoredWidth(width: number, basis: number): number {
  if (!(basis > 0)) return width;
  return Math.min(1, Math.max(0, width / basis));
}
