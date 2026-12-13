/**
 * A1 addresses for the Sheets studio: the selection label the panel reports and a live edit's
 * `selection` binds to (`Sheet1!B2:D9`, `'Doanh thu'!B2:D9`), and parsing of the ranges an agent
 * names. Zero-based rows and columns, inclusive ranges, as the BetterOffice engine uses them.
 */

export interface SheetsCellRange {
  readonly top: number;
  readonly left: number;
  readonly bottom: number;
  readonly right: number;
}

export interface SheetsSelectionCells {
  readonly anchor: { readonly row: number; readonly col: number };
  readonly focus: { readonly row: number; readonly col: number };
  readonly range?: SheetsCellRange | undefined;
}

/** Excel's limits: 1,048,576 rows and 16,384 columns (XFD). */
export const SHEETS_MAX_ROWS = 1_048_576;
export const SHEETS_MAX_COLS = 16_384;

export function columnName(index: number): string {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

export function cellA1(row: number, col: number): string {
  return `${columnName(col)}${row + 1}`;
}

export function rangeA1(range: SheetsCellRange): string {
  const start = cellA1(range.top, range.left);
  return range.top === range.bottom && range.left === range.right
    ? start
    : `${start}:${cellA1(range.bottom, range.right)}`;
}

export function selectionRange(cells: SheetsSelectionCells): SheetsCellRange {
  if (cells.range !== undefined) return cells.range;
  return {
    top: Math.min(cells.anchor.row, cells.focus.row),
    left: Math.min(cells.anchor.col, cells.focus.col),
    bottom: Math.max(cells.anchor.row, cells.focus.row),
    right: Math.max(cells.anchor.col, cells.focus.col),
  };
}

/** A sheet name as an Excel reference writes it: quoted unless it is a plain identifier. */
export function quoteSheetName(name: string): string {
  return /^[A-Za-z_][A-Za-z0-9_.]*$/u.test(name) && !/^[A-Za-z]{1,3}\d+$/u.test(name)
    ? name
    : `'${name.replaceAll("'", "''")}'`;
}

export function qualifiedA1(sheetName: string, range: SheetsCellRange | string): string {
  return `${quoteSheetName(sheetName)}!${typeof range === "string" ? range : rangeA1(range)}`;
}

function parseColumn(letters: string): number {
  let value = 0;
  for (const letter of letters.toUpperCase()) value = value * 26 + (letter.charCodeAt(0) - 64);
  return value - 1;
}

const CELL = /^\$?([A-Za-z]{1,3})\$?(\d{1,7})$/u;

function parseCell(text: string): { readonly row: number; readonly col: number } | null {
  const match = CELL.exec(text.trim());
  if (!match) return null;
  const col = parseColumn(match[1]!);
  const row = Number(match[2]) - 1;
  if (row < 0 || row >= SHEETS_MAX_ROWS || col < 0 || col >= SHEETS_MAX_COLS) return null;
  return { row, col };
}

/** `B2` or `B2:D9` (`$` allowed), normalized so `top <= bottom` and `left <= right`. */
export function parseRangeA1(text: string): SheetsCellRange | null {
  const [first, second, extra] = text.split(":");
  if (first === undefined || extra !== undefined) return null;
  const start = parseCell(first);
  const end = second === undefined ? start : parseCell(second);
  if (start === null || end === null) return null;
  return {
    top: Math.min(start.row, end.row),
    left: Math.min(start.col, end.col),
    bottom: Math.max(start.row, end.row),
    right: Math.max(start.col, end.col),
  };
}

/** `Sheet1!B2:D9`, `'Doanh thu'!B2` or a bare `B2:D9` (sheet `undefined`). */
export function parseQualifiedA1(
  text: string,
): { readonly sheet: string | undefined; readonly range: SheetsCellRange } | null {
  const trimmed = text.trim();
  const bang = trimmed.lastIndexOf("!");
  if (bang === -1) {
    const range = parseRangeA1(trimmed);
    return range === null ? null : { sheet: undefined, range };
  }
  let sheet = trimmed.slice(0, bang);
  if (sheet.startsWith("'") && sheet.endsWith("'") && sheet.length >= 2) {
    sheet = sheet.slice(1, -1).replaceAll("''", "'");
  }
  const range = parseRangeA1(trimmed.slice(bang + 1));
  return range === null || sheet.length === 0 ? null : { sheet, range };
}

export function rangeCellCount(range: SheetsCellRange): number {
  return (range.bottom - range.top + 1) * (range.right - range.left + 1);
}

/** The smallest range holding every cell. */
export function boundingRange(
  cells: ReadonlyArray<{ readonly row: number; readonly col: number }>,
): SheetsCellRange | null {
  if (cells.length === 0) return null;
  let top = Infinity;
  let left = Infinity;
  let bottom = -Infinity;
  let right = -Infinity;
  for (const cell of cells) {
    top = Math.min(top, cell.row);
    left = Math.min(left, cell.col);
    bottom = Math.max(bottom, cell.row);
    right = Math.max(right, cell.col);
  }
  return { top, left, bottom, right };
}
