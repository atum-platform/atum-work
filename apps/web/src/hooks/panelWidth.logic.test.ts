import { describe, expect, it } from "vite-plus/test";

import {
  pixelsToStoredWidth,
  RIGHT_PANEL_DEFAULT_RATIO,
  RIGHT_PANEL_MIN_WIDTH,
  rightPanelWidthBounds,
  SIBLING_COLUMN_MIN_WIDTH,
  storedWidthToPixels,
} from "./panelWidth.logic";

// What the panel host renders: the stored share of the row, else the default share, within the bounds.
function panelWidth(stored: number, row: number, viewport: number) {
  const { min, max } = rightPanelWidthBounds(viewport, row);
  const width = storedWidthToPixels(stored, row) ?? Math.round(RIGHT_PANEL_DEFAULT_RATIO * row);
  return Math.max(min, Math.min(max, width));
}

describe("right panel width", () => {
  it("keeps its share of the row when the sidebar hides", () => {
    const withSidebar = panelWidth(0.4, 1100, 1440);
    const withoutSidebar = panelWidth(0.4, 1400, 1440);
    expect(withSidebar / 1100).toBeCloseTo(0.4, 2);
    expect(withoutSidebar / 1400).toBeCloseTo(0.4, 2);
    // The chat column grows by its share of the freed space, not all of it.
    expect(1400 - withoutSidebar - (1100 - withSidebar)).toBeLessThan(300);
  });

  it("a dragged width becomes a share that resolves back to the same width on the same row", () => {
    const stored = pixelsToStoredWidth(612, 1180);
    expect(stored).toBeLessThanOrEqual(1);
    expect(panelWidth(stored, 1180, 1600)).toBe(612);
  });

  it("reads a width saved in pixels as unset, so the panel takes the default share", () => {
    expect(storedWidthToPixels(540, 1200)).toBeNull();
    expect(panelWidth(540, 1200, 1440)).toBe(600);
  });

  it("never squeezes the chat column below its minimum", () => {
    const row = 900;
    const width = panelWidth(0.9, row, 1440);
    expect(row - width).toBeGreaterThanOrEqual(SIBLING_COLUMN_MIN_WIDTH);
  });

  it("never shrinks below the panel minimum, even when the row is too narrow for both", () => {
    const bounds = rightPanelWidthBounds(600, 600);
    expect(bounds.max).toBeGreaterThanOrEqual(bounds.min);
    expect(panelWidth(0.1, 600, 600)).toBe(RIGHT_PANEL_MIN_WIDTH);
  });

  it("caps the panel at a share of the window on very wide rows", () => {
    const viewport = 3000;
    expect(panelWidth(0.95, 2900, viewport)).toBeLessThanOrEqual(viewport * 0.7);
  });

  it("falls back to the default share for a non-finite or empty share", () => {
    expect(panelWidth(Number.NaN, 1000, 1440)).toBe(Math.round(RIGHT_PANEL_DEFAULT_RATIO * 1000));
    expect(panelWidth(0, 1000, 1440)).toBe(Math.round(RIGHT_PANEL_DEFAULT_RATIO * 1000));
  });

  it("stores a share only against a measured row", () => {
    expect(pixelsToStoredWidth(500, 0)).toBe(500);
    expect(pixelsToStoredWidth(5000, 1000)).toBe(1);
  });
});
