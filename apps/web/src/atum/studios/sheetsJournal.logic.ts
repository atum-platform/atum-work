/**
 * Typed `userEdits` journal entries for a saved manual edit in the Sheets studio (plan 5.2):
 * `cells`, `format`, `layout`, `structure`, else `opaque`. Built only from the person's own
 * commits and commands; assistant live edits never reach these inputs.
 */
import { WORK_USER_EDITS_MAX_CELL_SAMPLES, type WorkUserEditInput } from "@t3tools/contracts";

import { boundingRange, cellA1, qualifiedA1, rangeA1 } from "./sheetsA1.logic";

/** One cell the person typed, cleared, pasted or cut (the engine's `beforeCellCommit` record). */
export interface SheetsCellCommit {
  readonly sheet: string;
  readonly row: number;
  readonly col: number;
  readonly kind: "value" | "formula" | "clear";
  /** What the cell now holds as typed; formulas start with `=`. */
  readonly input: string;
  /** What the cell held before, when the studio had read it. */
  readonly before?: string | undefined;
}

export interface SheetsFormatChange {
  /** `Sheet1!B2:D9`. */
  readonly target: string;
  /** Human property name, such as `bold` or `number format`. */
  readonly property: string;
}

export interface SheetsLayoutChange {
  /** `Sheet1!3:4` for rows, `Sheet1!C:C` for columns, the sheet name for a sheet. */
  readonly target: string;
  readonly action: "insert" | "delete";
  readonly to?: string | undefined;
}

export interface SheetsStructureChange {
  readonly change: string;
  readonly detail?: string | undefined;
}

export interface SheetsJournalInput {
  readonly path: string;
  readonly at?: string | undefined;
  readonly commits: ReadonlyArray<SheetsCellCommit>;
  readonly formats: ReadonlyArray<SheetsFormatChange>;
  readonly layouts: ReadonlyArray<SheetsLayoutChange>;
  readonly structures?: ReadonlyArray<SheetsStructureChange> | undefined;
}

const MAX_SAMPLE_CHARS = 120;
const MAX_TARGETS = 8;
/** Records kept per save; a paste of a whole sheet still counts every cell. */
export const SHEETS_JOURNAL_MAX_COMMITS = 10_000;

function clip(text: string): string {
  const single = text.replace(/\s+/g, " ").trim();
  return single.length > MAX_SAMPLE_CHARS ? `${single.slice(0, MAX_SAMPLE_CHARS - 1)}…` : single;
}

function joinTargets(targets: ReadonlyArray<string>): string {
  const shown = targets.slice(0, MAX_TARGETS).join(", ");
  return targets.length > MAX_TARGETS ? `${shown} +${targets.length - MAX_TARGETS}` : shown;
}

export function sheetsJournalEntries(input: SheetsJournalInput): WorkUserEditInput[] {
  const { path } = input;
  const at = input.at === undefined ? {} : { at: input.at };
  const entries: WorkUserEditInput[] = [];

  // The last record per cell wins: a cell typed twice is one change.
  const latest = new Map<string, SheetsCellCommit>();
  for (const commit of input.commits)
    latest.set(`${commit.sheet}\u0000${commit.row}:${commit.col}`, commit);
  const groups = new Map<string, SheetsCellCommit[]>();
  for (const commit of latest.values()) {
    const valueKind = commit.kind === "formula" ? "formula" : "value";
    const key = `${commit.sheet}\u0000${valueKind}`;
    const group = groups.get(key);
    if (group === undefined) groups.set(key, [commit]);
    else group.push(commit);
  }
  for (const [key, commits] of groups) {
    const [sheet, valueKind] = key.split("\u0000") as [string, "value" | "formula"];
    const range = boundingRange(commits)!;
    const ordered = commits.toSorted((a, b) => a.row - b.row || a.col - b.col);
    entries.push({
      path,
      ...at,
      summary: {
        kind: "cells",
        sheet,
        range: rangeA1(range),
        valueKind,
        count: commits.length,
        samples: ordered.slice(0, WORK_USER_EDITS_MAX_CELL_SAMPLES).map((commit) => ({
          cell: cellA1(commit.row, commit.col),
          ...(commit.before === undefined ? {} : { before: clip(commit.before) }),
          after: commit.kind === "clear" ? "" : clip(commit.input),
        })),
      },
    });
  }

  const targets = new Set<string>();
  const properties = new Set<string>();
  for (const change of input.formats) {
    if (change.target.trim().length > 0) targets.add(change.target);
    if (change.property.trim().length > 0) properties.add(change.property);
  }
  if (properties.size > 0) {
    entries.push({
      path,
      ...at,
      summary: {
        kind: "format",
        target: targets.size > 0 ? joinTargets([...targets]) : path,
        properties: [...properties],
      },
    });
  }

  for (const change of input.layouts) {
    if (change.target.trim().length === 0) continue;
    entries.push({
      path,
      ...at,
      summary: {
        kind: "layout",
        target: change.target,
        action: change.action,
        ...(change.to === undefined ? {} : { to: change.to }),
      },
    });
  }

  for (const change of input.structures ?? []) {
    if (change.change.trim().length === 0) continue;
    entries.push({
      path,
      ...at,
      summary: {
        kind: "structure",
        change: change.change,
        ...(change.detail === undefined ? {} : { detail: change.detail }),
      },
    });
  }
  return entries;
}

/** A saved manual edit the engine reported but nothing above describes (an undo, a fill drag). */
export function sheetsOpaqueEntry(path: string, at?: string): WorkUserEditInput {
  return {
    path,
    ...(at === undefined ? {} : { at }),
    summary: { kind: "opaque", path, note: "changed, details unavailable" },
  };
}

/** Sheet catalog changes between two saves: added and removed sheets, and a single rename. */
export function sheetCatalogChanges(
  before: ReadonlyArray<string>,
  after: ReadonlyArray<string>,
): { readonly layouts: SheetsLayoutChange[]; readonly structures: SheetsStructureChange[] } {
  const added = after.filter((name) => !before.includes(name));
  const removed = before.filter((name) => !after.includes(name));
  if (added.length === 1 && removed.length === 1 && before.length === after.length) {
    return {
      layouts: [],
      structures: [{ change: "sheet renamed", detail: `${removed[0]} → ${added[0]}` }],
    };
  }
  return {
    layouts: [
      ...added.map((name) => ({ target: name, action: "insert" as const })),
      ...removed.map((name) => ({ target: name, action: "delete" as const })),
    ],
    structures: [],
  };
}

/** The layout record for the studio's row and column commands, against the selection. */
export function sheetsLayoutForCommand(
  commandId: string,
  args: unknown,
  sheetName: string,
  range: {
    readonly top: number;
    readonly left: number;
    readonly bottom: number;
    readonly right: number;
  },
): SheetsLayoutChange | null {
  const rows = `${range.top + 1}:${range.bottom + 1}`;
  const columns = `${cellA1(0, range.left).replace(/\d+$/u, "")}:${cellA1(0, range.right).replace(/\d+$/u, "")}`;
  const position = (args as { readonly position?: unknown } | null)?.position;
  switch (commandId) {
    case "insertRows":
      return {
        target: qualifiedA1(sheetName, rows),
        action: "insert",
        ...(typeof position === "string" ? { to: position } : {}),
      };
    case "deleteRows":
      return { target: qualifiedA1(sheetName, rows), action: "delete" };
    case "insertColumns":
      return {
        target: qualifiedA1(sheetName, columns),
        action: "insert",
        ...(typeof position === "string" ? { to: position } : {}),
      };
    case "deleteColumns":
      return { target: qualifiedA1(sheetName, columns), action: "delete" };
    default:
      return null;
  }
}

/** Formatting command ids the studio toolbar and shortcuts report, as journal property names. */
export const SHEETS_FORMAT_COMMAND_PROPERTIES: Readonly<Record<string, string>> = {
  bold: "bold",
  italic: "italic",
  strikethrough: "strikethrough",
  paintFormat: "paint format",
  fontFamily: "font",
  fontSize: "font size",
  fontSizeStep: "font size",
  textColor: "text color",
  fillColor: "fill color",
  numberFormat: "number format",
  decimalPlaces: "decimal places",
  borderPreset: "borders",
  borderStyle: "borders",
  borderColor: "borders",
  merge: "merge",
  horizontalAlignment: "alignment",
  verticalAlignment: "alignment",
  textWrapping: "wrap text",
};
