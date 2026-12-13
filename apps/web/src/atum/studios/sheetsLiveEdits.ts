/**
 * Sheets studio `live_edit` handler (plan 5.5, 6.2): bound to path, hash, editor version, engine
 * `expectVersion` and selection (`stale_target`, nothing applied, on any mismatch). A mutation is
 * one `history: "separate"` batch one `Cmd+Z` undoes; rows, columns and sheets are `unsupported`.
 */
import type {
  XlsxCellRead,
  XlsxEditRequest,
  XlsxEditResult,
  XlsxEditStep,
  XlsxFindRequest,
  XlsxFindResult,
  XlsxPngOptions,
  XlsxPngTarget,
  XlsxReadRequest,
  XlsxReadResult,
  XlsxValidationResult,
} from "@betteroffice/xlsx";
import type {
  WorkPanelBrokerLiveEditRequest,
  WorkPanelBrokerLiveEditResponse,
} from "@t3tools/contracts";

import * as Schema from "effect/Schema";

import type { ArtifactFileSync } from "../../components/files/artifactFileSync";
import { bytesToBase64 } from "../../components/files/artifactFileSync";
import {
  parseQualifiedA1,
  qualifiedA1,
  rangeA1,
  rangeCellCount,
  type SheetsCellRange,
} from "./sheetsA1.logic";

export interface SheetsCatalogEntry {
  readonly sheetId: string;
  readonly name: string;
  readonly editable: boolean;
}

export interface SheetsProposalEdit {
  readonly sheet: number;
  readonly row: number;
  readonly col: number;
  readonly input: string;
}

export type SheetsProposalAnswer =
  | {
      readonly ok: true;
      readonly proposal: {
        readonly id: string;
        readonly cells: ReadonlyArray<{
          readonly a1: string;
          readonly sheet: number;
          readonly oldText: string;
          readonly newText: string;
        }>;
      };
    }
  | { readonly ok: false; readonly failure: { readonly code: string; readonly message?: string } };

/** The part of the BetterOffice async editor API the live handler uses. */
export interface SheetsLiveEditorApi {
  readonly version: () => Promise<string>;
  readonly readCells: (request: XlsxReadRequest) => Promise<XlsxReadResult>;
  readonly findText: (request: XlsxFindRequest) => Promise<XlsxFindResult>;
  readonly validateEdits: (request: XlsxEditRequest) => Promise<XlsxValidationResult>;
  readonly applyEdits: (request: XlsxEditRequest) => Promise<XlsxEditResult>;
  readonly proposeChanges?:
    | ((request: {
        agentId: string;
        note?: string | null;
        edits: SheetsProposalEdit[];
      }) => Promise<SheetsProposalAnswer>)
    | undefined;
  readonly renderPng: (target: XlsxPngTarget, options?: XlsxPngOptions) => Promise<Uint8Array>;
}

export type SheetsLiveSync = Pick<
  ArtifactFileSync,
  | "hasConflict"
  | "pendingLiveRequestIds"
  | "flush"
  | "baseSha256"
  | "editorVersion"
  | "executeLiveRequest"
  | "recordLiveRequestNotApplied"
  | "lookupLiveRequest"
>;

export interface SheetsNavigationTarget {
  readonly sheetId: string;
  readonly range: SheetsCellRange;
  readonly highlight: boolean;
}

export interface SheetsLiveEditContext {
  readonly api: () => SheetsLiveEditorApi | null;
  readonly sync: () => SheetsLiveSync | null;
  readonly relativePath: () => string;
  /** Read-only (Viewing): mutations refuse with `viewing`. */
  readonly readOnly: () => boolean;
  /** The sending window's current selection label, as reported to the panel. */
  readonly selection: () => string | undefined;
  /** The active sheet's id, for ranges an agent names without a sheet. */
  readonly activeSheetId: () => string | undefined;
  /** Selects (and for `highlight`, flashes) a range; false when the editor cannot show it. */
  readonly navigate: (target: SheetsNavigationTarget) => Promise<boolean>;
  readonly assistantId: string;
  /**
   * Wraps an engine mutation so the editor does not count it as the person's own edit (the
   * request already counts it once through `executeLiveRequest`).
   */
  readonly asLiveMutation: <T>(mutation: () => Promise<T>) => Promise<T>;
  /** A mutation landed in place; `undoable` when it is one step `Cmd+Z` can undo. */
  readonly onApplied?:
    | ((event: { readonly operation: string; readonly undoable: boolean }) => void)
    | undefined;
  /** A proposal was staged for review. */
  readonly onProposed?:
    | ((proposal: {
        readonly id: string;
        readonly requestId: string;
        readonly range: string;
        readonly count: number;
      }) => void)
    | undefined;
}

const READ_OPERATIONS = new Set(["readCells", "readContent", "findText", "validateEdits"]);
const RENDER_OPERATIONS = new Set(["renderPng"]);
const NAVIGATION_OPERATIONS = new Set(["selectRange", "highlight"]);
const MUTATING_OPERATIONS = new Set(["applyEdits", "proposeChanges"]);
const BATCH_OPS = new Set([
  "setCellInputs",
  "setCellValues",
  "setFormulas",
  "setNumberFormat",
  "patchStyle",
  "replaceText",
]);
const STRUCTURAL_OPS = new Set([
  "insertRows",
  "deleteRows",
  "insertColumns",
  "deleteColumns",
  "insertSheet",
  "addSheet",
  "deleteSheet",
  "renameSheet",
  "duplicateSheet",
  "moveSheet",
  "sort",
  "filter",
]);
/** Bounds a read answer: the agent pages with smaller ranges for larger sheets. */
export const SHEETS_MAX_READ_CELLS = 5_000;
const MAX_CELL_TEXT = 2_000;
const DEFAULT_READ_RANGE: SheetsCellRange = { top: 0, left: 0, bottom: 49, right: 25 };
const MAX_PROPOSAL_CELLS = 2_000;
export const SHEETS_MAX_PNG_BYTES = 1024 * 1024;
const PNG_MAX_EDGE = 2_000;

class LiveRefusal extends Schema.TaggedError<LiveRefusal>()("LiveRefusal", {
  code: Schema.String,
}) {}
const isLiveRefusal = Schema.is(LiveRefusal);

type Payload = Record<string, unknown>;

function asPayload(value: unknown): Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

function stringField(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function sheetField(payload: Payload): string | undefined {
  const sheet = stringField(payload, "sheet");
  if (payload.sheet !== undefined && sheet === undefined)
    throw new LiveRefusal({ code: "invalid-step" });
  return sheet;
}

function stale(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
  sync: SheetsLiveSync | null,
): WorkPanelBrokerLiveEditResponse {
  if (sync !== null && MUTATING_OPERATIONS.has(event.operation)) {
    sync.recordLiveRequestNotApplied(event.requestId);
  }
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "stale_target",
    reason,
    ...(sync === null ? {} : { editorVersion: sync.editorVersion, currentSha256: sync.baseSha256 }),
  };
}

function failed(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
): WorkPanelBrokerLiveEditResponse {
  return { kind: "live_edit", requestId: event.requestId, status: "failed", reason };
}

function applied(
  event: WorkPanelBrokerLiveEditRequest,
  editorVersion: number,
  result: unknown,
): WorkPanelBrokerLiveEditResponse {
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "applied",
    editorVersion,
    result: JSON.parse(JSON.stringify(result ?? null)) as never,
  };
}

async function catalog(api: SheetsLiveEditorApi): Promise<{
  readonly version: string;
  readonly sheets: ReadonlyArray<SheetsCatalogEntry>;
}> {
  const result = await api.readCells({ ranges: [] });
  if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
  return {
    version: result.version,
    sheets: result.sheets.map((sheet) => ({
      sheetId: sheet.sheetId,
      name: sheet.name,
      editable: sheet.editable,
    })),
  };
}

function resolveSheet(
  sheets: ReadonlyArray<SheetsCatalogEntry>,
  name: string | undefined,
  fallbackSheetId: string | undefined,
): SheetsCatalogEntry {
  if (name === undefined) {
    const active =
      fallbackSheetId === undefined
        ? sheets[0]
        : sheets.find((sheet) => sheet.sheetId === fallbackSheetId);
    if (active === undefined) throw new LiveRefusal({ code: "missing-target" });
    return active;
  }
  const match =
    sheets.find((sheet) => sheet.name === name) ??
    sheets.find((sheet) => sheet.sheetId === name) ??
    sheets.find((sheet) => sheet.name.toLowerCase() === name.toLowerCase());
  if (match === undefined) throw new LiveRefusal({ code: "missing-target" });
  return match;
}

interface ResolvedRange {
  readonly sheet: SheetsCatalogEntry;
  readonly range: SheetsCellRange;
}

/** `"Sheet1!B2:D9"`, `"B2:D9"` (with `sheet`), or `{ sheet, range }`. */
function resolveRange(
  sheets: ReadonlyArray<SheetsCatalogEntry>,
  raw: unknown,
  defaultSheet: string | undefined,
  context: SheetsLiveEditContext,
): ResolvedRange {
  const item = typeof raw === "string" ? { range: raw } : asPayload(raw);
  const address = asPayload(item.range);
  const text =
    stringField(item, "range") ??
    stringField(item, "a1") ??
    (address.kind === "a1" ? stringField(address, "a1") : undefined);
  if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
  const parsed = parseQualifiedA1(text);
  if (parsed === null) throw new LiveRefusal({ code: "invalid-step" });
  const sheetName = parsed.sheet ?? sheetField(item) ?? defaultSheet;
  if (item.sheetId !== undefined) {
    const sheet = sheets.find((entry) => entry.sheetId === item.sheetId);
    if (!sheet || (sheetName !== undefined && resolveSheet(sheets, sheetName, undefined) !== sheet))
      throw new LiveRefusal({ code: "missing-target" });
    return { sheet, range: parsed.range };
  }
  return {
    sheet: resolveSheet(sheets, sheetName, context.activeSheetId()),
    range: parsed.range,
  };
}

function a1Target(resolved: ResolvedRange) {
  return {
    sheetId: resolved.sheet.sheetId,
    range: { kind: "a1" as const, a1: rangeA1(resolved.range) },
  };
}

function clipCell(cell: XlsxCellRead) {
  return {
    a1: cell.a1,
    value:
      cell.value.kind === "text" && cell.value.value.length > MAX_CELL_TEXT
        ? { kind: "text" as const, value: cell.value.value.slice(0, MAX_CELL_TEXT) }
        : cell.value,
    formula: cell.formula === null ? null : `=${cell.formula}`,
    displayText: cell.displayText.slice(0, MAX_CELL_TEXT),
  };
}

async function readCells(
  api: SheetsLiveEditorApi,
  payload: Payload,
  context: SheetsLiveEditContext,
) {
  const { sheets } = await catalog(api);
  const defaultSheet = sheetField(payload);
  const requested: unknown[] = Array.isArray(payload.ranges)
    ? [...payload.ranges]
    : payload.range !== undefined
      ? [payload.range]
      : [];
  if (requested.length === 0) {
    // Default: the sending window's selection, else the top-left of the active sheet.
    const selection = defaultSheet === undefined ? context.selection() : undefined;
    requested.push(selection ?? rangeA1(DEFAULT_READ_RANGE));
  }
  let remaining = SHEETS_MAX_READ_CELLS;
  let truncated = false;
  const targets: ResolvedRange[] = [];
  for (const raw of requested.slice(0, 32)) {
    if (remaining <= 0) {
      truncated = true;
      break;
    }
    const resolved = resolveRange(sheets, raw, defaultSheet, context);
    const width = resolved.range.right - resolved.range.left + 1;
    let range = resolved.range;
    if (rangeCellCount(range) > remaining) {
      const rows = Math.max(1, Math.floor(remaining / width));
      range = { ...range, bottom: range.top + rows - 1 };
      truncated = true;
    }
    if (rangeCellCount(range) > remaining) {
      range = { ...range, right: range.left + remaining - 1 };
    }
    remaining -= rangeCellCount(range);
    targets.push({ sheet: resolved.sheet, range });
  }
  if (requested.length > 32) truncated = true;
  const result = await api.readCells({ ranges: targets.map(a1Target) });
  if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
  return {
    version: result.version,
    sheets: result.sheets.map((sheet) => ({
      sheetId: sheet.sheetId,
      name: sheet.name,
      editable: sheet.editable,
    })),
    ...(context.selection() === undefined ? {} : { selection: context.selection() }),
    truncated,
    ranges: result.ranges.map((read, index) => ({
      sheet: targets[index]!.sheet.name,
      range: qualifiedA1(targets[index]!.sheet.name, targets[index]!.range),
      cells: read.cells.map((row) => row.map(clipCell)),
    })),
    calculation: {
      cycleCells: result.calculation.cycleCells.slice(0, 50).map((cell) => cell.a1),
      unevaluatedCells: (result.calculation.unevaluatedCells ?? [])
        .slice(0, 50)
        .map((cell) => cell.a1),
    },
  };
}

function stripEquals(matrix: unknown): string[][] {
  if (!Array.isArray(matrix)) throw new LiveRefusal({ code: "invalid-step" });
  return matrix.map((row) => {
    if (!Array.isArray(row)) throw new LiveRefusal({ code: "invalid-step" });
    return row.map((value) => {
      if (typeof value !== "string") throw new LiveRefusal({ code: "invalid-step" });
      return value.startsWith("=") ? value.slice(1) : value;
    });
  });
}

/**
 * Engine steps from an agent's payload. Each step names its target as an A1 string
 * (`"Sheet1!E2:E9"`), `{ sheet, range }`, or the engine's own `{ sheetId, range: { kind, a1 } }`.
 */
async function editSteps(
  api: SheetsLiveEditorApi,
  payload: Payload,
  context: SheetsLiveEditContext,
): Promise<XlsxEditStep[]> {
  const steps = payload.steps;
  if (!Array.isArray(steps) || steps.length === 0) throw new LiveRefusal({ code: "invalid-step" });
  const { sheets } = await catalog(api);
  const defaultSheet = sheetField(payload);
  return steps.map((raw) => {
    const step = asPayload(raw);
    const op = stringField(step, "op");
    if (op !== undefined && STRUCTURAL_OPS.has(op)) throw new LiveRefusal({ code: "unsupported" });
    if (op === undefined || !BATCH_OPS.has(op)) throw new LiveRefusal({ code: "invalid-step" });
    const nativeTarget = asPayload(step.target);
    const target =
      typeof nativeTarget.sheetId === "string" && typeof nativeTarget.range === "object"
        ? (nativeTarget as unknown as XlsxEditStep["target"])
        : a1Target(
            resolveRange(
              sheets,
              typeof step.target === "string" ? step.target : (step.range ?? step.target),
              sheetField(step) ?? defaultSheet,
              context,
            ),
          );
    const sheetEntry = sheets.find((sheet) => sheet.sheetId === target.sheetId);
    if (sheetEntry === undefined) throw new LiveRefusal({ code: "missing-target" });
    const {
      range: _range,
      sheet: _sheet,
      target: _target,
      ...rest
    } = step as Payload & { range?: unknown; sheet?: unknown; target?: unknown };
    if (op === "setFormulas") {
      return { ...rest, op, target, formulas: stripEquals(step.formulas) } as XlsxEditStep;
    }
    return { ...rest, op, target } as unknown as XlsxEditStep;
  });
}

async function proposalEdits(
  api: SheetsLiveEditorApi,
  payload: Payload,
  context: SheetsLiveEditContext,
): Promise<{ readonly edits: SheetsProposalEdit[]; readonly range: string }> {
  const { sheets } = await catalog(api);
  const defaultSheet = sheetField(payload);
  const edits: SheetsProposalEdit[] = [];
  const touched: Array<{ sheet: string; row: number; col: number }> = [];
  const push = (sheetEntry: SheetsCatalogEntry, row: number, col: number, input: string) => {
    edits.push({ sheet: sheets.indexOf(sheetEntry), row, col, input });
    touched.push({ sheet: sheetEntry.name, row, col });
  };
  const items = payload.edits ?? payload.cells ?? payload.proposals;
  if (Array.isArray(items)) {
    for (const raw of items) {
      const item = asPayload(raw);
      const input = typeof item.input === "string" ? item.input : undefined;
      const cell = stringField(item, "cell") ?? stringField(item, "range");
      if (input === undefined || cell === undefined)
        throw new LiveRefusal({ code: "invalid-step" });
      const resolved = resolveRange(
        sheets,
        { range: cell, sheet: item.sheet },
        defaultSheet,
        context,
      );
      if (rangeCellCount(resolved.range) !== 1) throw new LiveRefusal({ code: "invalid-step" });
      push(resolved.sheet, resolved.range.top, resolved.range.left, input);
    }
  } else if (payload.range !== undefined && Array.isArray(payload.inputs)) {
    const resolved = resolveRange(sheets, payload.range, defaultSheet, context);
    const inputs = payload.inputs as unknown[];
    const { top, left, bottom, right } = resolved.range;
    if (inputs.length !== bottom - top + 1) throw new LiveRefusal({ code: "invalid-step" });
    inputs.forEach((row, rowOffset) => {
      if (!Array.isArray(row) || row.length !== right - left + 1)
        throw new LiveRefusal({ code: "invalid-step" });
      row.forEach((input, colOffset) => {
        if (typeof input !== "string") throw new LiveRefusal({ code: "invalid-step" });
        push(resolved.sheet, top + rowOffset, left + colOffset, input);
      });
    });
  }
  if (edits.length === 0 || edits.length > MAX_PROPOSAL_CELLS)
    throw new LiveRefusal({ code: "invalid-step" });
  const sheetsTouched = [...new Set(touched.map((cell) => cell.sheet))];
  const rows = touched.map((cell) => cell.row);
  const cols = touched.map((cell) => cell.col);
  const bounds: SheetsCellRange = {
    top: Math.min(...rows),
    left: Math.min(...cols),
    bottom: Math.max(...rows),
    right: Math.max(...cols),
  };
  return {
    edits,
    range:
      sheetsTouched.length === 1
        ? qualifiedA1(sheetsTouched[0]!, bounds)
        : sheetsTouched.join(", "),
  };
}

async function renderPng(
  api: SheetsLiveEditorApi,
  payload: Payload,
  context: SheetsLiveEditContext,
) {
  const { sheets } = await catalog(api);
  const sheet = sheetField(payload);
  const raw = payload.range ?? (sheet === undefined ? context.selection() : undefined);
  const resolved =
    raw === undefined || raw === "used"
      ? { sheet: resolveSheet(sheets, sheet, context.activeSheetId()) }
      : resolveRange(sheets, raw, sheet, context);
  const target: XlsxPngTarget =
    "range" in resolved
      ? {
          sheet: resolved.sheet.name,
          range: { kind: "a1", a1: rangeA1(resolved.range) },
        }
      : { sheet: resolved.sheet.name, range: "used" };
  let bytes: Uint8Array;
  try {
    bytes = await api.renderPng(target, { maxWidth: PNG_MAX_EDGE, maxHeight: PNG_MAX_EDGE });
  } catch {
    throw new LiveRefusal({ code: "unsupported" });
  }
  if (bytes.byteLength > SHEETS_MAX_PNG_BYTES) throw new LiveRefusal({ code: "limit-exceeded" });
  return {
    mimeType: "image/png",
    sheet: resolved.sheet.name,
    ...("range" in resolved ? { range: qualifiedA1(resolved.sheet.name, resolved.range) } : {}),
    byteLength: bytes.byteLength,
    pngBase64: bytesToBase64(bytes),
  };
}

async function runRead(
  api: SheetsLiveEditorApi,
  event: WorkPanelBrokerLiveEditRequest,
  context: SheetsLiveEditContext,
) {
  const payload = asPayload(event.payload);
  switch (event.operation) {
    case "readCells":
    case "readContent":
      return readCells(api, payload, context);
    case "findText": {
      const text = stringField(payload, "text");
      if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
      const { sheets } = await catalog(api);
      const sheet = sheetField(payload);
      const result = await api.findText({
        text,
        ...(payload.range !== undefined
          ? { range: a1Target(resolveRange(sheets, payload.range, sheet, context)) }
          : sheet === undefined
            ? {}
            : { sheetIds: [resolveSheet(sheets, sheet, context.activeSheetId()).sheetId] }),
        ...(payload.lookIn === "formulas" ? { lookIn: "formulas" as const } : {}),
        ...(payload.matchCase === true ? { matchCase: true } : {}),
        ...(payload.entireCell === true ? { entireCell: true } : {}),
        limit: Math.min(typeof payload.limit === "number" ? payload.limit : 100, 1_000),
      });
      return result;
    }
    default: {
      const expectVersion = stringField(payload, "expectVersion");
      if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });
      return api.validateEdits({
        expectVersion,
        source: "agent",
        steps: await editSteps(api, payload, context),
      });
    }
  }
}

/** Answers one broker `live_edit` request against the open Sheets studio. */
export async function answerSheetsLiveEdit(
  context: SheetsLiveEditContext,
  event: WorkPanelBrokerLiveEditRequest,
): Promise<WorkPanelBrokerLiveEditResponse> {
  const sync = context.sync();
  const api = context.api();
  // Nothing can have been applied in either case, so the request settles as not applied.
  if (sync === null || api === null) return stale(event, "editor_not_ready", null);

  const remembered = sync.lookupLiveRequest(event.requestId);
  if (remembered.found) {
    return remembered.outcome === "applied"
      ? applied(event, remembered.editorVersion, remembered.result)
      : stale(event, "not_applied", null);
  }

  const { operation } = event;
  if (
    !READ_OPERATIONS.has(operation) &&
    !RENDER_OPERATIONS.has(operation) &&
    !NAVIGATION_OPERATIONS.has(operation) &&
    !MUTATING_OPERATIONS.has(operation)
  ) {
    return stale(event, "unsupported_operation", null);
  }
  // Bound to the file and the exact bytes this editor loaded.
  if (event.relativePath !== context.relativePath()) return stale(event, "path", sync);
  if (event.baseSha256 !== sync.baseSha256) return stale(event, "base", sync);
  if (event.expectedVersion !== sync.editorVersion) return stale(event, "version", sync);
  if (event.selection !== undefined && event.selection !== context.selection())
    return stale(event, "selection", sync);

  const payload = asPayload(event.payload);
  try {
    if (READ_OPERATIONS.has(operation)) {
      const result = await runRead(api, event, context);
      if ("ok" in result && !result.ok)
        throw new LiveRefusal({ code: result.failure?.code ?? "invalid-step" });
      return applied(event, sync.editorVersion, result);
    }
    if (RENDER_OPERATIONS.has(operation)) {
      return applied(event, sync.editorVersion, await renderPng(api, payload, context));
    }
    if (NAVIGATION_OPERATIONS.has(operation)) {
      const { sheets } = await catalog(api);
      const resolved = resolveRange(sheets, payload.range ?? payload, sheetField(payload), context);
      const shown = await context.navigate({
        sheetId: resolved.sheet.sheetId,
        range: resolved.range,
        highlight: operation === "highlight",
      });
      if (!shown) throw new LiveRefusal({ code: "missing-target" });
      return applied(event, sync.editorVersion, {
        range: qualifiedA1(resolved.sheet.name, resolved.range),
      });
    }

    // Recheck after every await: autosave, catalog reads or the person may have moved on.
    const checkTarget = () => {
      if (
        context.sync() !== sync ||
        context.api() !== api ||
        context.relativePath() !== event.relativePath
      )
        throw new LiveRefusal({ code: "path" });
      if (sync.hasConflict || event.baseSha256 !== sync.baseSha256)
        throw new LiveRefusal({ code: "base" });
      if (event.expectedVersion !== sync.editorVersion) throw new LiveRefusal({ code: "version" });
      if (event.selection !== undefined && event.selection !== context.selection())
        throw new LiveRefusal({ code: "selection" });
      if (context.readOnly() && operation === "applyEdits")
        throw new LiveRefusal({ code: "viewing" });
    };
    checkTarget();
    // ProjectWriteFileInput accepts at most 64 live ids. Drain this batch before
    // accepting any more, even if a steady stream of edits keeps resetting autosave.
    if (sync.pendingLiveRequestIds.length >= 64) {
      if ((await sync.flush()).status !== "clean") throw new LiveRefusal({ code: "save_pending" });
      checkTarget();
    }
    const expectVersion = stringField(payload, "expectVersion");
    if (operation === "proposeChanges" && api.proposeChanges === undefined)
      throw new LiveRefusal({ code: "unsupported" });
    if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });

    // Resolve the agent's targets before the transaction; a refusal here applies nothing.
    const steps = operation === "applyEdits" ? await editSteps(api, payload, context) : null;
    const proposal =
      operation === "proposeChanges" ? await proposalEdits(api, payload, context) : null;
    checkTarget();

    const outcome = await sync.executeLiveRequest(
      event.requestId,
      () =>
        context.asLiveMutation(async () => {
          checkTarget();
          if (steps !== null) {
            const result = await api.applyEdits({
              expectVersion,
              source: "agent",
              history: "separate",
              steps,
            });
            if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
            return {
              version: result.version,
              applied: result.applied,
              changedCells: result.receipts.reduce(
                (count, receipt) => count + receipt.changedCells.length,
                0,
              ),
              changedSheets: result.changedSheets,
            };
          }
          // Proposals take no engine version; bind them to the one the agent read.
          if ((await api.version()) !== expectVersion)
            throw new LiveRefusal({ code: "stale-version" });
          checkTarget();
          const note = stringField(payload, "note");
          const staged = await api.proposeChanges!({
            agentId: context.assistantId,
            note: note ?? null,
            edits: proposal!.edits,
          });
          if (!staged.ok) throw new LiveRefusal({ code: staged.failure.code });
          return {
            proposalId: staged.proposal.id,
            range: proposal!.range,
            cells: staged.proposal.cells.slice(0, 200).map((cell) => ({
              a1: cell.a1,
              oldText: cell.oldText,
              newText: cell.newText,
            })),
            applied: false,
          };
        }),
      operation === "proposeChanges" ? "staged" : "applied",
    );
    const result = outcome.result as { applied?: boolean; proposalId?: string; range?: string };
    if (result.proposalId !== undefined && !outcome.deduplicated) {
      context.onProposed?.({
        id: result.proposalId,
        requestId: event.requestId,
        range: result.range ?? "",
        count: proposal?.edits.length ?? 0,
      });
    }
    context.onApplied?.({
      operation,
      undoable: operation === "applyEdits" && result.applied === true,
    });
    return applied(event, outcome.editorVersion, outcome.result);
  } catch (error) {
    if (isLiveRefusal(error)) {
      // `stale-version` is the engine's own refusal of a changed workbook.
      const reason =
        error.code === "stale-version"
          ? "version"
          : error.code === "read-only"
            ? "viewing"
            : error.code;
      return stale(event, reason, sync);
    }
    const reason = error instanceof Error ? error.message.slice(0, 200) : "failed";
    if (!MUTATING_OPERATIONS.has(operation)) return stale(event, reason, null);
    // A worker failure is ambiguous. Never offer "not_applied" as reconciliation proof.
    return failed(event, reason);
  }
}
