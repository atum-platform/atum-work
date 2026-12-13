/**
 * Typed `userEdits` journal entries for a saved manual Slides edit (plan 5.2), by outline
 * comparison: `text`, `format`, `layout`, else `opaque`. Assistant live edits and accepted
 * proposals move the baseline, so they never reach the journal.
 */
import type { WorkUserEditInput } from "@t3tools/contracts";

/** One shape as the journal compares it. */
export interface SlidesOutlineShape {
  /** Session id: what navigation and labels use (it follows the shape's paint order). */
  readonly shapeId: string;
  /** Stable identity on its slide: the shape's own id in the file. */
  readonly key: string;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  /** Paragraph texts joined by `\n`, every story of the shape. */
  readonly text: string;
  /** Run and paragraph styles, comparable as a whole. */
  readonly style: Readonly<Record<string, string>>;
  readonly fill: string;
  readonly outline: string;
}

export interface SlidesOutlineSlide {
  /** Session id (stable while the deck is open, whatever the slide's position). */
  readonly slideId: string;
  readonly key: string;
  readonly notes: string;
  readonly shapes: ReadonlyArray<SlidesOutlineShape>;
}

export type SlidesOutline = ReadonlyArray<SlidesOutlineSlide>;

const MAX_LINE_CHARS = 200;
const MAX_DIFF_CHARS = 1_200;
/** Entries one save may add before the rest fold into one line. */
export const SLIDES_JOURNAL_MAX_ENTRIES = 24;

function clip(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_LINE_CHARS ? `${single.slice(0, MAX_LINE_CHARS - 1)}…` : single;
}

/** `Slide 4 › Title 1 (shapeId)`: the slide number and the shape the person sees. */
export function slidesShapeAnchor(slide: number, shape: { name: string; shapeId: string }): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- An agent-facing anchor in the journal and the live-edit binding, never shown as UI copy.
  return `Slide ${slide} › ${shape.name.trim() || "Shape"} (${shape.shapeId})`;
}

/**
 * The panel's selection label: the slide, and for a selected shape its name, id and the first
 * 200 characters of its text (`Slide 4 › Title 1 (id): “…”`). Live edits bind to it.
 */
export function slidesSelectionLabel(
  slide: number,
  shape?: { readonly name: string; readonly shapeId: string; readonly text: string } | undefined,
): string {
  // oxlint-disable-next-line t3code/no-untranslated-copy -- An agent-facing selection label the live edits bind to; the badge shows locked copy.
  if (shape === undefined) return `Slide ${slide}`;
  const snippet = clip(shape.text);
  return `${slidesShapeAnchor(slide, shape)}${snippet.length > 0 ? `: “${snippet}”` : ""}`;
}

function textDiff(before: string, after: string): string {
  const removed = before.split("\n").filter((line) => !after.split("\n").includes(line));
  const added = after.split("\n").filter((line) => !before.split("\n").includes(line));
  const lines = [
    ...removed.filter((line) => line.trim().length > 0).map((line) => `- ${clip(line)}`),
    ...added.filter((line) => line.trim().length > 0).map((line) => `+ ${clip(line)}`),
  ];
  const diff = lines.join("\n");
  return diff.length > MAX_DIFF_CHARS ? `${diff.slice(0, MAX_DIFF_CHARS - 1)}…` : diff;
}

/**
 * Style properties whose values changed. When the text changed too, a property counts only when
 * a value it had is gone: newly typed runs bring explicit values of their own, which is typing.
 */
function styleProperties(
  before: Readonly<Record<string, string>>,
  after: Readonly<Record<string, string>>,
  textChanged: boolean,
): string[] {
  const values = (style: Readonly<Record<string, string>>, key: string) =>
    new Set((style[key] ?? "").split("|").filter((value) => value.length > 0));
  const keys = new Set([...Object.keys(before), ...Object.keys(after)]);
  return [...keys]
    .filter((key) => {
      if (before[key] === after[key]) return false;
      if (!textChanged) return true;
      const now = values(after, key);
      return [...values(before, key)].some((value) => !now.has(value));
    })
    .toSorted();
}

function rect(shape: SlidesOutlineShape): string {
  const pt = (emu: number) => Math.round(emu / 12_700);
  return `${pt(shape.x)},${pt(shape.y)} ${pt(shape.width)}×${pt(shape.height)} pt`;
}

export function slidesJournalEntries(input: {
  readonly path: string;
  readonly at?: string | undefined;
  readonly before: SlidesOutline;
  readonly after: SlidesOutline;
}): WorkUserEditInput[] {
  const { path } = input;
  const at = input.at === undefined ? {} : { at: input.at };
  const summaries: WorkUserEditInput["summary"][] = [];
  const beforeIndex = new Map(input.before.map((slide, index) => [slide.key, index]));
  const afterIndex = new Map(input.after.map((slide, index) => [slide.key, index]));

  // Slides added, removed or moved.
  input.after.forEach((slide, index) => {
    if (!beforeIndex.has(slide.key)) {
      summaries.push({ kind: "layout", target: `Slide ${index + 1}`, action: "insert" });
    }
  });
  input.before.forEach((slide, index) => {
    if (!afterIndex.has(slide.key)) {
      summaries.push({ kind: "layout", target: `Slide ${index + 1}`, action: "delete" });
    }
  });
  const keptBefore = input.before.filter((slide) => afterIndex.has(slide.key));
  const keptAfter = input.after.filter((slide) => beforeIndex.has(slide.key));
  keptAfter.forEach((slide, position) => {
    if (keptBefore[position]?.key === slide.key) return;
    summaries.push({
      kind: "layout",
      target: `Slide ${afterIndex.get(slide.key)! + 1}`,
      action: "reorder",
      from: `Slide ${beforeIndex.get(slide.key)! + 1}`,
      to: `Slide ${afterIndex.get(slide.key)! + 1}`,
    });
  });

  // Shapes and notes on the slides that stayed.
  for (const slide of keptAfter) {
    const number = afterIndex.get(slide.key)! + 1;
    const previous = input.before[beforeIndex.get(slide.key)!]!;
    const previousShapes = new Map(previous.shapes.map((shape) => [shape.key, shape]));
    const currentKeys = new Set(slide.shapes.map((shape) => shape.key));
    for (const shape of slide.shapes) {
      const anchor = slidesShapeAnchor(number, shape);
      const old = previousShapes.get(shape.key);
      if (old === undefined) {
        summaries.push({ kind: "layout", target: anchor, action: "insert" });
        if (shape.text.trim().length > 0) {
          summaries.push({ kind: "text", path, anchor, diff: textDiff("", shape.text) });
        }
        continue;
      }
      if (old.text !== shape.text) {
        summaries.push({ kind: "text", path, anchor, diff: textDiff(old.text, shape.text) });
      }
      const properties = styleProperties(old.style, shape.style, old.text !== shape.text);
      if (old.fill !== shape.fill) properties.push("fill");
      if (old.outline !== shape.outline) properties.push("outline");
      if (properties.length > 0) {
        summaries.push({ kind: "format", target: anchor, properties });
      }
      if (old.x !== shape.x || old.y !== shape.y) {
        summaries.push({
          kind: "layout",
          target: anchor,
          action: "move",
          from: rect(old),
          to: rect(shape),
        });
      }
      if (old.width !== shape.width || old.height !== shape.height) {
        summaries.push({
          kind: "layout",
          target: anchor,
          action: "resize",
          from: rect(old),
          to: rect(shape),
        });
      }
    }
    for (const old of previous.shapes) {
      if (!currentKeys.has(old.key)) {
        summaries.push({
          kind: "layout",
          target: slidesShapeAnchor(number, old),
          action: "delete",
        });
      }
    }
    if (previous.notes !== slide.notes) {
      summaries.push({
        kind: "text",
        path,
        anchor: `Slide ${number} › Speaker notes`,
        diff: textDiff(previous.notes, slide.notes),
      });
    }
  }

  const kept = summaries.slice(0, SLIDES_JOURNAL_MAX_ENTRIES);
  if (summaries.length > kept.length) {
    kept.push({
      kind: "opaque",
      path,
      note: `${summaries.length - kept.length} more changes on the slides`,
    });
  }
  return kept.map((summary) => ({ path, ...at, summary }));
}

/** A saved manual edit the outline comparison could not describe (an image crop, a table). */
export function slidesOpaqueEntry(path: string, at?: string): WorkUserEditInput {
  return {
    path,
    ...(at === undefined ? {} : { at }),
    summary: { kind: "opaque", path, note: "changed, details unavailable" },
  };
}

interface ReadShape {
  readonly id: string;
  readonly sourceId: number;
  readonly name: string;
  readonly x: number;
  readonly y: number;
  readonly width: number;
  readonly height: number;
  readonly fill: unknown;
  readonly outline: unknown;
  readonly textStories: ReadonlyArray<{
    readonly paragraphs: ReadonlyArray<{
      readonly alignment: string | null;
      readonly bulletJson: string | null;
      readonly runs: ReadonlyArray<{
        readonly text: string;
        readonly style: object;
      }>;
    }>;
  }>;
  readonly children: ReadonlyArray<ReadShape>;
}

const STYLE_NAMES: Readonly<Record<string, string>> = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strike: "strikethrough",
  fontFamily: "font",
  fontSizePt: "font size",
  color: "text color",
  spacingPt: "character spacing",
  baselinePct: "baseline",
};

/**
 * The distinct explicit values of each style property in the shape. A typed run that inherits
 * its style adds no value, so typing is not reported as a formatting change.
 */
function shapeStyle(shape: ReadShape): Record<string, string> {
  const style: Record<string, Set<string>> = {};
  const add = (name: string, value: unknown) => {
    const values = (style[name] ??= new Set());
    if (value !== undefined && value !== null && value !== "") values.add(String(value));
  };
  for (const story of shape.textStories) {
    for (const paragraph of story.paragraphs) {
      add("alignment", paragraph.alignment);
      add("list", paragraph.bulletJson);
      for (const run of paragraph.runs) {
        for (const [key, name] of Object.entries(STYLE_NAMES))
          add(name, (run.style as Readonly<Record<string, unknown>>)[key]);
      }
    }
  }
  return Object.fromEntries(
    Object.entries(style).map(([key, values]) => [key, [...values].toSorted().join("|")]),
  );
}

/** The outline the journal compares, from the engine's `readContent` slides. */
export function slidesOutline(
  slides: ReadonlyArray<{
    readonly id: string;
    readonly notes?: string | undefined;
    readonly shapes: ReadonlyArray<ReadShape>;
  }>,
): SlidesOutline {
  const flatten = (shapes: ReadonlyArray<ReadShape>): ReadShape[] =>
    shapes.flatMap((shape) => [shape, ...flatten(shape.children)]);
  return slides.map((slide) => ({
    slideId: slide.id,
    key: slide.id,
    notes: slide.notes ?? "",
    shapes: flatten(slide.shapes).map((shape) => ({
      shapeId: shape.id,
      key: String(shape.sourceId),
      name: shape.name,
      x: shape.x,
      y: shape.y,
      width: shape.width,
      height: shape.height,
      text: shape.textStories
        .map((story) =>
          story.paragraphs
            .map((paragraph) => paragraph.runs.map((run) => run.text).join(""))
            .join("\n"),
        )
        .join("\n"),
      style: shapeStyle(shape),
      fill: JSON.stringify(shape.fill ?? null),
      outline: JSON.stringify(shape.outline ?? null),
    })),
  }));
}
