/**
 * Typed `userEdits` journal entries for a saved manual edit in the Docs studio (plan 5.2): a
 * `text` entry with a paragraph-level diff, a `format` entry for formatting that changed no
 * text, and an `opaque` entry when a change touched neither (so it is never invisible).
 */
import type { WorkUserEditInput } from "@t3tools/contracts";

export interface DocsParagraphSnapshot {
  readonly paraId: string;
  readonly text: string;
  readonly styleId?: string | undefined;
}

export interface DocsFormatChange {
  /** Paragraph id the formatting was applied at. */
  readonly target: string;
  /** Human property name, such as `bold` or `font size`. */
  readonly property: string;
}

const MAX_DIFF_CHARS = 1_200;
const MAX_LINE_CHARS = 200;
const MAX_ANCHORS = 8;

function clip(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_LINE_CHARS ? `${single.slice(0, MAX_LINE_CHARS - 1)}…` : single;
}

function joinTargets(ids: ReadonlyArray<string>): string {
  const shown = ids.slice(0, MAX_ANCHORS).join(", ");
  return ids.length > MAX_ANCHORS ? `${shown} +${ids.length - MAX_ANCHORS}` : shown;
}

export function docsJournalEntries(input: {
  readonly path: string;
  readonly at?: string | undefined;
  readonly before: ReadonlyArray<DocsParagraphSnapshot>;
  readonly after: ReadonlyArray<DocsParagraphSnapshot>;
  readonly formatChanges: ReadonlyArray<DocsFormatChange>;
}): WorkUserEditInput[] {
  const { path } = input;
  const at = input.at === undefined ? {} : { at: input.at };
  const before = new Map(input.before.map((paragraph) => [paragraph.paraId, paragraph]));
  const after = new Map(input.after.map((paragraph) => [paragraph.paraId, paragraph]));

  const textAnchors: string[] = [];
  const diffLines: string[] = [];
  const styleTargets: string[] = [];
  for (const paragraph of input.after) {
    const previous = before.get(paragraph.paraId);
    if (previous === undefined) {
      if (paragraph.text.trim().length === 0) continue;
      textAnchors.push(paragraph.paraId);
      diffLines.push(`+ ${clip(paragraph.text)}`);
    } else if (previous.text !== paragraph.text) {
      textAnchors.push(paragraph.paraId);
      if (previous.text.trim().length > 0) diffLines.push(`- ${clip(previous.text)}`);
      if (paragraph.text.trim().length > 0) diffLines.push(`+ ${clip(paragraph.text)}`);
    } else if ((previous.styleId ?? "") !== (paragraph.styleId ?? "")) {
      styleTargets.push(paragraph.paraId);
    }
  }
  for (const paragraph of input.before) {
    if (after.has(paragraph.paraId) || paragraph.text.trim().length === 0) continue;
    textAnchors.push(paragraph.paraId);
    diffLines.push(`- ${clip(paragraph.text)}`);
  }

  const entries: WorkUserEditInput[] = [];
  if (textAnchors.length > 0) {
    let diff = diffLines.join("\n");
    if (diff.length > MAX_DIFF_CHARS) diff = `${diff.slice(0, MAX_DIFF_CHARS - 1)}…`;
    entries.push({
      path,
      ...at,
      summary: { kind: "text", path, anchor: joinTargets(textAnchors), diff },
    });
  }

  const formatTargets = new Set(styleTargets);
  const properties = new Set(styleTargets.length > 0 ? ["paragraph style"] : []);
  for (const change of input.formatChanges) {
    // Formatting inside a paragraph whose text also changed is still reported: it is the
    // formatting people most want kept.
    if (change.target.trim().length > 0) formatTargets.add(change.target);
    if (change.property.trim().length > 0) properties.add(change.property);
  }
  if (properties.size > 0) {
    entries.push({
      path,
      ...at,
      summary: {
        kind: "format",
        target: formatTargets.size > 0 ? joinTargets([...formatTargets]) : path,
        properties: [...properties],
      },
    });
  }
  return entries;
}

/** A saved manual edit the paragraph comparison could not describe. */
export function docsOpaqueEntry(path: string, at?: string): WorkUserEditInput {
  return {
    path,
    ...(at === undefined ? {} : { at }),
    summary: { kind: "opaque", path, note: "changed, details unavailable" },
  };
}

/** Formatting command ids the studio toolbar and shortcuts report, as journal property names. */
export const DOCS_FORMAT_COMMAND_PROPERTIES: Readonly<Record<string, string>> = {
  bold: "bold",
  italic: "italic",
  underline: "underline",
  strikethrough: "strikethrough",
  superscript: "superscript",
  subscript: "subscript",
  clearFormatting: "clear formatting",
  paragraphStyle: "paragraph style",
  fontFamily: "font",
  fontSize: "font size",
  textColor: "text color",
  highlightColor: "highlight",
  alignment: "alignment",
  lineSpacing: "line spacing",
  paragraphSpacing: "paragraph spacing",
  bulletList: "bulleted list",
  numberedList: "numbered list",
  indent: "indent",
  outdent: "indent",
};
