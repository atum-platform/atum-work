import { useState } from "react";

import { type ResizableWidthHandlers, useResizableWidth } from "./useResizableWidth";
import { observeResize } from "../lib/observeResize";
import {
  RIGHT_PANEL_DEFAULT_RATIO,
  RIGHT_PANEL_MIN_WIDTH,
  rightPanelWidthBounds,
} from "./panelWidth.logic";

export interface PreviewPanelInlineSize {
  readonly width: number;
  readonly handlers: ResizableWidthHandlers;
  /** Ref-callback body for the panel host: measures the row the panel shares. */
  readonly observeRow: (host: HTMLElement) => () => void;
}

const PREVIEW_PANEL_WIDTH_STORAGE_KEY = "t3code:preview-panel-width";

interface RowMeasure {
  readonly max: number;
  /** The pixels the panel's share is taken of: the row it splits with the chat, else the window. */
  readonly basis: number;
}

function measureRow(viewportWidth: number, rowWidth?: number): RowMeasure {
  return {
    max: rightPanelWidthBounds(viewportWidth, rowWidth).max,
    basis: Math.max(1, Math.floor(rowWidth ?? viewportWidth)),
  };
}

export function usePreviewPanelInlineSize(
  options: {
    readonly enabled?: boolean | undefined;
    readonly widthStorageKey?: string | undefined;
    readonly defaultWidth?: number | undefined;
    readonly container?: HTMLElement | null | undefined;
  } = {},
): PreviewPanelInlineSize {
  const enabled = options.enabled ?? true;
  const container = options.container;
  const [row, setRow] = useState(() =>
    measureRow(typeof window === "undefined" ? 1280 : window.innerWidth),
  );
  const { width, handlers } = useResizableWidth({
    storageKey: options.widthStorageKey ?? PREVIEW_PANEL_WIDTH_STORAGE_KEY,
    defaultWidth: options.defaultWidth ?? Math.round(row.basis * RIGHT_PANEL_DEFAULT_RATIO),
    minWidth: RIGHT_PANEL_MIN_WIDTH,
    maxWidth: row.max,
    edge: "left",
    basis: row.basis,
  });
  const observeRow = (host: HTMLElement) => {
    const rowElement = container ?? (enabled ? host.parentElement : null) ?? null;
    // Ref callbacks run before paint, so the width is set without an over-wide flash on mount.
    // The width follows the row, so a sidebar drag re-renders the panel's owner per changed pixel;
    // an unchanged row skips it.
    const measure = () => {
      const next = measureRow(window.innerWidth, rowElement?.clientWidth);
      setRow((current) =>
        current.max === next.max && current.basis === next.basis ? current : next,
      );
    };
    measure();
    let frame = 0;
    const onResize = () => {
      if (frame !== 0) return;
      frame = window.requestAnimationFrame(() => {
        frame = 0;
        measure();
      });
    };
    window.addEventListener("resize", onResize);
    const stopObserving = rowElement ? observeResize(rowElement, measure) : undefined;
    return () => {
      window.removeEventListener("resize", onResize);
      if (frame !== 0) window.cancelAnimationFrame(frame);
      stopObserving?.();
    };
  };
  return { width, handlers, observeRow };
}
