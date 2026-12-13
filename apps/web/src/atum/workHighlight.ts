import type { WorkPanelHighlightTarget } from "@t3tools/contracts";
import { msg } from "gt-react";
import { m } from "~/i18n/messages";

export const WORK_HIGHLIGHT_FLASH_MS = 1_800;
export const WORK_HTML_HIGHLIGHT_MESSAGE_TYPE = "atum-work-highlight" as const;

export interface WorkHtmlHighlightMessage {
  readonly type: typeof WORK_HTML_HIGHLIGHT_MESSAGE_TYPE;
  readonly selector?: string;
  readonly elementId?: string;
  readonly text?: string;
}

export function buildWorkHtmlHighlightMessage(
  target: WorkPanelHighlightTarget,
): WorkHtmlHighlightMessage | null {
  if (target.kind === "htmlElement") {
    return {
      type: WORK_HTML_HIGHLIGHT_MESSAGE_TYPE,
      ...(target.selector === undefined ? {} : { selector: target.selector }),
      ...(target.elementId === undefined ? {} : { elementId: target.elementId }),
      ...(target.text === undefined ? {} : { text: target.text }),
    };
  }
  if (target.kind === "text" && target.text !== undefined) {
    return {
      type: WORK_HTML_HIGHLIGHT_MESSAGE_TYPE,
      text: target.text,
    };
  }
  if (target.kind === "slideShape") {
    return {
      type: WORK_HTML_HIGHLIGHT_MESSAGE_TYPE,
      ...(target.shapeId === undefined ? {} : { elementId: target.shapeId }),
      ...(target.text === undefined ? {} : { text: target.text }),
    };
  }
  return null;
}

export function formatWorkHighlightLabel(target: WorkPanelHighlightTarget): string {
  switch (target.kind) {
    case "cellRange":
      return target.sheet ? `${target.sheet}!${target.range}` : target.range;
    case "slideShape": {
      const parts: string[] = [];
      if (target.slide !== undefined) parts.push(m(msg`Slide ${{ slide: target.slide }}`));
      if (target.shapeId !== undefined) parts.push(target.shapeId);
      if (target.text !== undefined) parts.push(target.text.slice(0, 60));
      return parts.join(" · ") || m(msg("Slide highlight"));
    }
    case "htmlElement":
      return target.elementId ?? target.selector ?? target.text?.slice(0, 60) ?? m(msg("Element"));
    case "text":
      if (target.text) return target.text.slice(0, 60);
      if (target.paragraphId) return target.paragraphId;
      if (target.paragraphIndex !== undefined) {
        return m(msg`Paragraph ${{ index: target.paragraphIndex + 1 }}`);
      }
      return m(msg("Text highlight"));
  }
}

export function flashWorkHighlightElement(
  element: HTMLElement,
  options?: {
    readonly scroll?: boolean;
    readonly durationMs?: number;
  },
): () => void {
  if (options?.scroll !== false && typeof element.scrollIntoView === "function") {
    try {
      element.scrollIntoView({ behavior: "smooth", block: "center" });
    } catch {
      element.scrollIntoView();
    }
  }
  const previousOutline = element.style.outline;
  const previousOutlineOffset = element.style.outlineOffset;
  const previousTransition = element.style.transition;
  const previousBackground = element.style.backgroundColor;
  element.dataset.workHighlightFlash = "true";
  element.style.transition = "outline-color 180ms ease, background-color 180ms ease";
  element.style.outline = "2px solid var(--color-primary, #3b82f6)";
  element.style.outlineOffset = "2px";
  element.style.backgroundColor =
    "color-mix(in srgb, var(--color-primary, #3b82f6) 14%, transparent)";

  const timer = window.setTimeout(() => {
    delete element.dataset.workHighlightFlash;
    element.style.outline = previousOutline;
    element.style.outlineOffset = previousOutlineOffset;
    element.style.transition = previousTransition;
    element.style.backgroundColor = previousBackground;
  }, options?.durationMs ?? WORK_HIGHLIGHT_FLASH_MS);

  return () => {
    window.clearTimeout(timer);
    delete element.dataset.workHighlightFlash;
    element.style.outline = previousOutline;
    element.style.outlineOffset = previousOutlineOffset;
    element.style.transition = previousTransition;
    element.style.backgroundColor = previousBackground;
  };
}

export function findAndFlashTextInContainer(
  container: HTMLElement,
  target: Extract<WorkPanelHighlightTarget, { kind: "text" }>,
): () => void {
  let matched: HTMLElement | null = null;
  if (target.paragraphId !== undefined) {
    const escaped =
      typeof CSS !== "undefined" && typeof CSS.escape === "function"
        ? CSS.escape(target.paragraphId)
        : target.paragraphId.replace(/["\\]/gu, "\\$&");
    matched =
      container.querySelector<HTMLElement>(`[data-paragraph-id="${escaped}"], #${escaped}`) ?? null;
  }
  if (matched === null && target.text !== undefined) {
    const needle = target.text.trim().toLowerCase();
    if (needle.length > 0) {
      const candidates = container.querySelectorAll<HTMLElement>(
        "p, h1, h2, h3, h4, h5, h6, li, td, th, span, div[data-paragraph-id]",
      );
      for (const candidate of candidates) {
        const text = candidate.textContent?.toLowerCase() ?? "";
        if (text.includes(needle)) {
          matched = candidate;
          break;
        }
      }
    }
  }
  if (matched === null && target.paragraphIndex !== undefined) {
    const paragraphs = container.querySelectorAll<HTMLElement>(
      "p, [data-paragraph-id], h1, h2, h3, h4, h5, h6",
    );
    matched = paragraphs[target.paragraphIndex] ?? null;
  }
  return flashWorkHighlightElement(matched ?? container, { scroll: matched !== null });
}

export interface ParsedA1Range {
  readonly sheet?: string | undefined;
  readonly start: { readonly row: number; readonly col: number };
  readonly end: { readonly row: number; readonly col: number };
}

function columnLettersToIndex(letters: string): number {
  let col = 0;
  const upper = letters.toUpperCase();
  for (let index = 0; index < upper.length; index += 1) {
    col = col * 26 + (upper.charCodeAt(index) - 64);
  }
  return col - 1;
}

function parseSingleCellRef(ref: string): { readonly row: number; readonly col: number } | null {
  const match = /^\$?([A-Za-z]{1,3})\$?(\d+)$/u.exec(ref.trim());
  if (!match) return null;
  const col = columnLettersToIndex(match[1]!);
  const row = Number.parseInt(match[2]!, 10) - 1;
  if (!Number.isSafeInteger(col) || !Number.isSafeInteger(row) || col < 0 || row < 0) return null;
  return { row, col };
}

export function parseA1CellRange(rawRange: string, explicitSheet?: string): ParsedA1Range | null {
  let sheet = explicitSheet?.trim() || undefined;
  let rangePart = rawRange.trim();
  const bang = rangePart.lastIndexOf("!");
  if (bang > 0) {
    const parsedSheet = rangePart
      .slice(0, bang)
      .trim()
      .replace(/^'|'$/gu, "")
      .replaceAll("''", "'");
    if (sheet === undefined && parsedSheet.length > 0) {
      sheet = parsedSheet;
    }
    rangePart = rangePart.slice(bang + 1).trim();
  }
  const [startRef, endRef] = rangePart.split(":", 2);
  if (!startRef) return null;
  const start = parseSingleCellRef(startRef);
  if (!start) return null;
  const end = endRef ? parseSingleCellRef(endRef) : start;
  if (!end) return null;
  return {
    ...(sheet === undefined ? {} : { sheet }),
    start: {
      row: Math.min(start.row, end.row),
      col: Math.min(start.col, end.col),
    },
    end: {
      row: Math.max(start.row, end.row),
      col: Math.max(start.col, end.col),
    },
  };
}
