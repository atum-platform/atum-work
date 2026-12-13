import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import type { XlsxEditRequest, XlsxEditStep } from "@betteroffice/xlsx";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ArtifactFileSync } from "../../components/files/artifactFileSync";
import { filePreviewRenderer } from "../seams";
import {
  boundingRange,
  cellA1,
  columnName,
  parseQualifiedA1,
  parseRangeA1,
  qualifiedA1,
  quoteSheetName,
  rangeA1,
  selectionRange,
} from "./sheetsA1.logic";
import {
  sheetCatalogChanges,
  sheetsJournalEntries,
  sheetsLayoutForCommand,
  sheetsOpaqueEntry,
} from "./sheetsJournal.logic";
import {
  answerSheetsLiveEdit,
  SHEETS_MAX_READ_CELLS,
  type SheetsLiveEditContext,
  type SheetsLiveEditorApi,
} from "./sheetsLiveEdits";
import {
  hasWorkSheetsStudioRefused,
  isWorkSheetsStudioEnabled,
  recordWorkSheetsStudioFallback,
  resetWorkSheetsStudioFallbacksForTests,
  setWorkSheetsStudioFlagForTests,
  workSheetsStudioFallbackCount,
} from "./workSheetsStudioFlag";

const BASE = "b".repeat(64);
const SELECTION = "'Doanh thu'!B2:D9";

/** A two-sheet workbook engine with version-checked batches, as the async editor API answers. */
function fakeEngine() {
  let version = 1;
  const cells = new Map<string, string>();
  const batches: XlsxEditRequest[] = [];
  const proposals: unknown[] = [];
  const sheets = [
    { sheetId: "sheet:0", name: "Doanh thu", editable: true, kind: "worksheet" as const },
    { sheetId: "sheet:1", name: "東京", editable: true, kind: "worksheet" as const },
  ];
  const api: SheetsLiveEditorApi = {
    version: async () => `v${version}`,
    readCells: async (request) => ({
      ok: true,
      version: `v${version}`,
      sheets,
      ranges: request.ranges.map((target) => {
        const range = parseRangeA1((target.range as { a1: string }).a1)!;
        const rows = [];
        for (let row = range.top; row <= range.bottom; row += 1) {
          const line = [];
          for (let col = range.left; col <= range.right; col += 1) {
            const input = cells.get(`${target.sheetId}:${cellA1(row, col)}`);
            line.push({
              a1: cellA1(row, col),
              value:
                input === undefined
                  ? { kind: "empty" as const }
                  : { kind: "text" as const, value: input },
              formula: input?.startsWith("=") ? input.slice(1) : null,
              displayText: input ?? "",
            });
          }
          rows.push(line);
        }
        return { target, cells: rows };
      }),
      calculation: { cycleCells: [], limitedCells: [], truncated: false },
    }),
    findText: async (request) =>
      ({ ok: true, version: `v${version}`, matches: [{ text: request.text }] }) as never,
    validateEdits: async (request) =>
      request.expectVersion === `v${version}`
        ? ({ ok: true, baseVersion: `v${version}`, wouldApply: true, previews: [] } as never)
        : {
            ok: false,
            version: `v${version}`,
            failure: { code: "stale-version", message: "stale" },
          },
    applyEdits: async (request) => {
      if (request.expectVersion !== `v${version}`) {
        return {
          ok: false,
          version: `v${version}`,
          failure: { code: "stale-version", message: "stale" },
        };
      }
      batches.push(request);
      for (const step of request.steps) {
        if (step.op === "setFormulas") {
          const range = parseRangeA1((step.target.range as { a1: string }).a1)!;
          step.formulas.forEach((row, rowOffset) =>
            row.forEach((formula, colOffset) =>
              cells.set(
                `${step.target.sheetId}:${cellA1(range.top + rowOffset, range.left + colOffset)}`,
                `=${formula}`,
              ),
            ),
          );
        }
      }
      version += 1;
      return {
        ok: true,
        baseVersion: `v${version - 1}`,
        version: `v${version}`,
        applied: true,
        receipts: request.steps.map((step, stepIndex) => ({
          stepIndex,
          changed: true,
          target: step.target,
          changedCells: [],
        })),
        source: "agent",
        changedSheets: [step0Sheet(request.steps)],
        calculation: { changed: [], cycleCells: [], limitedCells: [], truncated: false },
      };
    },
    proposeChanges: async (request) => {
      proposals.push(request);
      return {
        ok: true,
        proposal: {
          id: `p${proposals.length}`,
          cells: request.edits.map((edit) => ({
            a1: cellA1(edit.row, edit.col),
            sheet: edit.sheet,
            oldText: "",
            newText: edit.input,
          })),
        },
      };
    },
    renderPng: async () => new Uint8Array([137, 80, 78, 71]),
  };
  return {
    api,
    batches,
    proposals,
    cells,
    bump: () => {
      version += 1;
    },
  };
}

function step0Sheet(steps: readonly XlsxEditStep[]): string {
  return steps[0]?.target.sheetId ?? "sheet:0";
}

function fakeSync() {
  return new ArtifactFileSync(
    {
      serialize: async () => new Uint8Array([1]),
      load: () => undefined,
      write: async () => ({ status: "saved" }),
      readDisk: async () => new Uint8Array([1]),
      onStateChange: () => undefined,
    },
    BASE,
    60_000,
  );
}

function harness(options?: { readOnly?: boolean; selection?: string | undefined }) {
  const engine = fakeEngine();
  const sync = fakeSync();
  const appliedEvents: Array<{ operation: string; undoable: boolean }> = [];
  const navigations: unknown[] = [];
  const proposed: unknown[] = [];
  let mutations = 0;
  let selection = options && "selection" in options ? options.selection : SELECTION;
  const context: SheetsLiveEditContext = {
    api: () => engine.api,
    sync: () => sync,
    relativePath: () => "Q4 Budget.xlsx",
    readOnly: () => options?.readOnly ?? false,
    selection: () => selection,
    activeSheetId: () => "sheet:0",
    navigate: async (target) => {
      navigations.push(target);
      return true;
    },
    assistantId: "Atum Assistant",
    asLiveMutation: async (mutation) => {
      mutations += 1;
      return mutation();
    },
    onApplied: (event) => appliedEvents.push(event),
    onProposed: (proposal) => proposed.push(proposal),
  };
  let counter = 0;
  const request = (
    operation: string,
    payload: Record<string, unknown>,
    overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
  ): WorkPanelBrokerLiveEditRequest => ({
    kind: "live_edit",
    requestId: overrides?.requestId ?? `req-${(counter += 1)}`,
    threadId: ThreadId.make("thread-w3b"),
    relativePath: "Q4 Budget.xlsx",
    baseSha256: BASE,
    expectedVersion: sync.editorVersion,
    operation,
    payload: payload as never,
    ...overrides,
  });
  return {
    engine,
    sync,
    context,
    appliedEvents,
    navigations,
    proposed,
    mutations: () => mutations,
    setSelection: (next: string | undefined) => {
      selection = next;
    },
    answer: (
      operation: string,
      payload: Record<string, unknown>,
      overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
    ) => answerSheetsLiveEdit(context, request(operation, payload, overrides)),
  };
}

const SUM_STEP = {
  op: "setFormulas",
  range: "'Doanh thu'!E2:E9",
  formulas: Array.from({ length: 8 }, (_, index) => [`=SUM(B${index + 2}:D${index + 2})`]),
};

afterEach(() => {
  setWorkSheetsStudioFlagForTests(undefined);
  resetWorkSheetsStudioFallbacksForTests();
  vi.unstubAllEnvs();
});

describe("Sheets A1 addresses", () => {
  it("names columns, cells and ranges the way Excel does", () => {
    expect(columnName(0)).toBe("A");
    expect(columnName(25)).toBe("Z");
    expect(columnName(26)).toBe("AA");
    expect(columnName(16_383)).toBe("XFD");
    expect(rangeA1({ top: 1, left: 1, bottom: 8, right: 3 })).toBe("B2:D9");
    expect(rangeA1({ top: 4, left: 2, bottom: 4, right: 2 })).toBe("C5");
    expect(selectionRange({ anchor: { row: 8, col: 3 }, focus: { row: 1, col: 1 } })).toEqual({
      top: 1,
      left: 1,
      bottom: 8,
      right: 3,
    });
  });

  it("quotes sheet names that need it and parses them back", () => {
    expect(quoteSheetName("Sheet1")).toBe("Sheet1");
    expect(quoteSheetName("Doanh thu")).toBe("'Doanh thu'");
    expect(quoteSheetName("東京")).toBe("'東京'");
    expect(quoteSheetName("Bob's")).toBe("'Bob''s'");
    expect(quoteSheetName("A1")).toBe("'A1'");
    expect(qualifiedA1("Doanh thu", { top: 1, left: 1, bottom: 8, right: 3 })).toBe(SELECTION);
    expect(parseQualifiedA1(SELECTION)).toEqual({
      sheet: "Doanh thu",
      range: { top: 1, left: 1, bottom: 8, right: 3 },
    });
    expect(parseQualifiedA1("'Bob''s'!$A$1")).toEqual({
      sheet: "Bob's",
      range: { top: 0, left: 0, bottom: 0, right: 0 },
    });
    expect(parseQualifiedA1("D9:B2")).toEqual({
      sheet: undefined,
      range: { top: 1, left: 1, bottom: 8, right: 3 },
    });
    expect(parseQualifiedA1("Sheet1!")).toBeNull();
    expect(parseQualifiedA1("A1:B2:C3")).toBeNull();
    expect(parseQualifiedA1("XFE1")).toBeNull();
    expect(
      boundingRange([
        { row: 3, col: 4 },
        { row: 1, col: 6 },
      ]),
    ).toEqual({
      top: 1,
      left: 4,
      bottom: 3,
      right: 6,
    });
  });
});

describe("Sheets typed journal (plan 5.2)", () => {
  it("writes cells entries per sheet and kind, with formulas and up to eight samples", () => {
    const commits = [
      ...Array.from({ length: 10 }, (_, index) => ({
        sheet: "Doanh thu",
        row: index + 1,
        col: 4,
        kind: "formula" as const,
        input: `=SUM(B${index + 2}:D${index + 2})`,
      })),
      { sheet: "東京", row: 0, col: 0, kind: "value" as const, input: "売上", before: "Sales" },
      // Typed twice: one change.
      { sheet: "東京", row: 0, col: 0, kind: "value" as const, input: "売上高", before: "Sales" },
      { sheet: "東京", row: 2, col: 1, kind: "clear" as const, input: "", before: "42" },
    ];
    const entries = sheetsJournalEntries({
      path: "Q4 Budget.xlsx",
      commits,
      formats: [],
      layouts: [],
    });
    expect(entries).toHaveLength(2);
    expect(entries[0]!.summary).toMatchObject({
      kind: "cells",
      sheet: "Doanh thu",
      range: "E2:E11",
      valueKind: "formula",
      count: 10,
    });
    const formulas = entries[0]!.summary as unknown as {
      samples: Array<{ cell: string; after?: string }>;
    };
    expect(formulas.samples).toHaveLength(8);
    expect(formulas.samples[0]).toEqual({ cell: "E2", after: "=SUM(B2:D2)" });
    expect(entries[1]!.summary).toEqual({
      kind: "cells",
      sheet: "東京",
      range: "A1:B3",
      valueKind: "value",
      count: 2,
      samples: [
        { cell: "A1", before: "Sales", after: "売上高" },
        { cell: "B3", before: "42", after: "" },
      ],
    });
  });

  it("writes format, layout and structure entries, and an opaque entry when nothing describes it", () => {
    const entries = sheetsJournalEntries({
      path: "Q4 Budget.xlsx",
      commits: [],
      formats: [
        { target: SELECTION, property: "bold" },
        { target: SELECTION, property: "number format" },
        { target: "Sheet2!A1", property: "bold" },
      ],
      layouts: [
        sheetsLayoutForCommand("insertRows", { position: "above" }, "Doanh thu", {
          top: 2,
          left: 0,
          bottom: 3,
          right: 0,
        })!,
        sheetsLayoutForCommand("deleteColumns", null, "Sheet2", {
          top: 0,
          left: 2,
          bottom: 9,
          right: 3,
        })!,
      ],
      structures: [{ change: "sheet renamed", detail: "Sheet1 → Doanh thu" }],
    });
    expect(entries.map((entry) => entry.summary)).toEqual([
      {
        kind: "format",
        target: `${SELECTION}, Sheet2!A1`,
        properties: ["bold", "number format"],
      },
      { kind: "layout", target: "'Doanh thu'!3:4", action: "insert", to: "above" },
      { kind: "layout", target: "Sheet2!C:D", action: "delete" },
      { kind: "structure", change: "sheet renamed", detail: "Sheet1 → Doanh thu" },
    ]);
    expect(
      sheetsLayoutForCommand("bold", null, "Sheet1", { top: 0, left: 0, bottom: 0, right: 0 }),
    ).toBeNull();
    expect(sheetsOpaqueEntry("Q4 Budget.xlsx").summary).toEqual({
      kind: "opaque",
      path: "Q4 Budget.xlsx",
      note: "changed, details unavailable",
    });
  });

  it("describes sheet catalog changes as layout inserts and deletes, or one rename", () => {
    expect(sheetCatalogChanges(["Sheet1"], ["Sheet1", "Sheet2"])).toEqual({
      layouts: [{ target: "Sheet2", action: "insert" }],
      structures: [],
    });
    expect(sheetCatalogChanges(["Sheet1", "Old"], ["Sheet1"])).toEqual({
      layouts: [{ target: "Old", action: "delete" }],
      structures: [],
    });
    expect(sheetCatalogChanges(["Sheet1"], ["Doanh thu"])).toEqual({
      layouts: [],
      structures: [{ change: "sheet renamed", detail: "Sheet1 → Doanh thu" }],
    });
  });
});

describe("Sheets live edits (plan 5.5, 6.2)", () => {
  it("reads bounded cells with values, formulas and the selection, defaulting to the selection", async () => {
    const h = harness();
    h.engine.cells.set("sheet:0:E2", "=SUM(B2:D2)");
    const read = await h.answer("readCells", {});
    expect(read).toMatchObject({ status: "applied", editorVersion: 0 });
    const result = read.result as {
      version: string;
      selection: string;
      ranges: Array<{ range: string; cells: Array<Array<{ a1: string; formula: string | null }>> }>;
      truncated: boolean;
    };
    expect(result.version).toBe("v1");
    expect(result.selection).toBe(SELECTION);
    expect(result.ranges[0]!.range).toBe(SELECTION);
    expect(result.ranges[0]!.cells).toHaveLength(8);
    const big = await h.answer("readCells", { ranges: ["東京!A1:Z1000"] });
    const bounded = big.result as {
      truncated: boolean;
      ranges: Array<{ range: string; cells: unknown[][] }>;
    };
    expect(bounded.truncated).toBe(true);
    expect(bounded.ranges[0]!.range).toBe(`'東京'!A1:Z${Math.floor(SHEETS_MAX_READ_CELLS / 26)}`);
    expect(bounded.ranges[0]!.cells.flat().length).toBeLessThanOrEqual(SHEETS_MAX_READ_CELLS);
    // Reads never count as edits.
    expect(h.mutations()).toBe(0);
    expect(h.sync.dirty).toBe(false);
  });

  it("writes formulas for the selected range as one batch with one undo step", async () => {
    const h = harness();
    const result = await h.answer(
      "applyEdits",
      { expectVersion: "v1", steps: [SUM_STEP] },
      { requestId: "sum-e", selection: SELECTION },
    );
    expect(result).toMatchObject({ status: "applied", editorVersion: 1 });
    expect(h.engine.batches).toHaveLength(1);
    expect(h.engine.batches[0]).toMatchObject({
      expectVersion: "v1",
      source: "agent",
      history: "separate",
      steps: [
        {
          op: "setFormulas",
          target: { sheetId: "sheet:0", range: { kind: "a1", a1: "E2:E9" } },
          formulas: [
            ["SUM(B2:D2)"],
            ["SUM(B3:D3)"],
            ["SUM(B4:D4)"],
            ["SUM(B5:D5)"],
            ["SUM(B6:D6)"],
            ["SUM(B7:D7)"],
            ["SUM(B8:D8)"],
            ["SUM(B9:D9)"],
          ],
        },
      ],
    });
    expect(h.appliedEvents).toEqual([{ operation: "applyEdits", undoable: true }]);
    expect(h.sync.pendingLiveRequestIds).toEqual(["sum-e"]);
    // A duplicate request id replays without applying twice.
    expect(
      await h.answer(
        "applyEdits",
        { expectVersion: "v1", steps: [SUM_STEP] },
        { requestId: "sum-e", expectedVersion: 0, selection: SELECTION },
      ),
    ).toMatchObject({ status: "applied", editorVersion: 1 });
    expect(h.engine.batches).toHaveLength(1);
  });

  it("answers STALE_TARGET with nothing applied when anything it was bound to moved", async () => {
    const h = harness();
    const payload = { expectVersion: "v1", steps: [SUM_STEP] };
    for (const [overrides, reason] of [
      [{ relativePath: "Other.xlsx" }, "path"],
      [{ baseSha256: "0".repeat(64) }, "base"],
      [{ expectedVersion: 7 }, "version"],
      [{ selection: "'Doanh thu'!B2:D8" }, "selection"],
    ] as const) {
      expect(await h.answer("applyEdits", payload, overrides)).toMatchObject({
        status: "stale_target",
        reason,
      });
    }
    // The person typed after the agent read: the engine refuses the old version.
    h.engine.bump();
    expect(await h.answer("applyEdits", payload)).toMatchObject({
      status: "stale_target",
      reason: "version",
    });
    // The selection moved before the edit arrived.
    h.setSelection("'Doanh thu'!C3");
    expect(
      await h.answer("applyEdits", { ...payload, expectVersion: "v2" }, { selection: SELECTION }),
    ).toMatchObject({ status: "stale_target", reason: "selection" });
    expect(h.engine.batches).toHaveLength(0);
    expect(h.sync.dirty).toBe(false);
    // A stale request settles as not applied, so its replay never applies it either.
    const replay = await h.answer(
      "applyEdits",
      { ...payload, expectVersion: "v2" },
      {
        requestId: "req-6",
      },
    );
    expect(replay).toMatchObject({ status: "stale_target", reason: "not_applied" });
  });

  it("refuses structural steps, unknown operations and read-only mutations cleanly", async () => {
    const h = harness();
    expect(
      await h.answer("applyEdits", {
        expectVersion: "v1",
        steps: [{ op: "insertRows", range: "A3:A4" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "unsupported" });
    expect(
      await h.answer("applyEdits", { expectVersion: "v1", steps: [{ op: "bogus", range: "A1" }] }),
    ).toMatchObject({ status: "stale_target", reason: "invalid-step" });
    expect(await h.answer("applyEdits", { steps: [SUM_STEP] })).toMatchObject({
      status: "stale_target",
      reason: "invalid-step",
    });
    expect(await h.answer("mergeEverything", {})).toMatchObject({
      status: "stale_target",
      reason: "unsupported_operation",
    });
    expect(
      await h.answer("applyEdits", {
        expectVersion: "v1",
        steps: [{ ...SUM_STEP, range: "Missing!E2:E9" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "missing-target" });
    const viewing = harness({ readOnly: true });
    expect(
      await viewing.answer("applyEdits", { expectVersion: "v1", steps: [SUM_STEP] }),
    ).toMatchObject({ status: "stale_target", reason: "viewing" });
    expect(viewing.engine.batches).toHaveLength(0);
    expect(h.engine.batches).toHaveLength(0);
  });

  it("stages proposals for review, bound to the version the agent read", async () => {
    const h = harness({ selection: undefined });
    const staged = await h.answer("proposeChanges", {
      expectVersion: "v1",
      note: "Totals",
      range: "'Doanh thu'!E2:E3",
      inputs: [["=SUM(B2:D2)"], ["=SUM(B3:D3)"]],
    });
    expect(staged).toMatchObject({
      status: "applied",
      result: { proposalId: "p1", range: "'Doanh thu'!E2:E3", applied: false },
    });
    expect(h.engine.proposals).toEqual([
      {
        agentId: "Atum Assistant",
        note: "Totals",
        edits: [
          { sheet: 0, row: 1, col: 4, input: "=SUM(B2:D2)" },
          { sheet: 0, row: 2, col: 4, input: "=SUM(B3:D3)" },
        ],
      },
    ]);
    expect(h.proposed).toEqual([
      { id: "p1", requestId: "req-1", range: "'Doanh thu'!E2:E3", count: 2 },
    ]);
    expect(h.sync.dirty).toBe(false);
    expect(h.sync.pendingLiveRequestIds).toEqual([]);
    expect(await h.answer("proposeChanges", { edits: [{ cell: "A1", input: "1" }] })).toMatchObject(
      {
        status: "stale_target",
        reason: "invalid-step",
      },
    );
    h.setSelection(SELECTION);
    vi.spyOn(h.engine.api, "version").mockImplementationOnce(async () => {
      h.setSelection("東京!A1");
      return "v1";
    });
    const pending = h.answer(
      "proposeChanges",
      { expectVersion: "v1", edits: [{ cell: "A1", input: "1" }] },
      { selection: SELECTION },
    );
    expect(await pending).toMatchObject({ status: "stale_target", reason: "selection" });
    expect(h.engine.proposals).toHaveLength(1);
    expect(
      await h.answer("proposeChanges", {
        expectVersion: "v0",
        edits: [{ cell: "東京!A1", input: "1" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "version" });
    const unsupported = harness();
    (unsupported.engine.api as { proposeChanges?: unknown }).proposeChanges = undefined;
    expect(
      await unsupported.answer("proposeChanges", { edits: [{ cell: "A1", input: "1" }] }),
    ).toMatchObject({ status: "stale_target", reason: "unsupported" });
  });

  it("never substitutes the selected sheet for an explicit target", async () => {
    const h = harness();
    expect(await h.answer("readCells", { sheet: "東京" })).toMatchObject({
      result: { ranges: [{ range: "'東京'!A1:Z50" }] },
    });
    expect(
      await h.answer("applyEdits", {
        expectVersion: "v1",
        steps: [{ ...SUM_STEP, range: "E2:E9", sheet: 1 }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "invalid-step" });
    expect(h.engine.batches).toHaveLength(0);
    expect(
      await h.answer("applyEdits", {
        expectVersion: "v1",
        steps: [
          { op: "setFormulas", formulas: [["=2"]], target: { sheetId: "sheet:1", range: "A1" } },
        ],
      }),
    ).toMatchObject({ status: "applied" });
    expect(h.engine.cells.get("sheet:1:A1")).toBe("=2");
  });

  it("navigates and highlights ranges, and renders a bounded PNG", async () => {
    const h = harness();
    expect(await h.answer("selectRange", { range: "東京!B2:C4" })).toMatchObject({
      status: "applied",
      result: { range: "'東京'!B2:C4" },
    });
    expect(await h.answer("highlight", { range: "E2:E9" })).toMatchObject({ status: "applied" });
    expect(h.navigations).toEqual([
      { sheetId: "sheet:1", range: { top: 1, left: 1, bottom: 3, right: 2 }, highlight: false },
      { sheetId: "sheet:0", range: { top: 1, left: 4, bottom: 8, right: 4 }, highlight: true },
    ]);
    expect(await h.answer("renderPng", {})).toMatchObject({
      status: "applied",
      result: { mimeType: "image/png", range: SELECTION, byteLength: 4, pngBase64: "iVBORw==" },
    });
    (h.engine.api as { renderPng: unknown }).renderPng = async () => {
      throw new Error("png-unavailable");
    };
    expect(await h.answer("renderPng", {})).toMatchObject({
      status: "stale_target",
      reason: "unsupported",
    });
    expect(h.sync.dirty).toBe(false);
  });
});

describe("Sheets studio flag and fallback counter", () => {
  it("is off by default and on only when asked", () => {
    expect(isWorkSheetsStudioEnabled()).toBe(false);
    vi.stubEnv("VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE", "1");
    expect(isWorkSheetsStudioEnabled()).toBe(true);
    setWorkSheetsStudioFlagForTests(false);
    expect(isWorkSheetsStudioEnabled()).toBe(false);
  });

  it("counts a refused workbook once", () => {
    recordWorkSheetsStudioFallback("thread\u0000Q4.xlsx");
    recordWorkSheetsStudioFallback("thread\u0000Q4.xlsx");
    expect(hasWorkSheetsStudioRefused("thread\u0000Q4.xlsx")).toBe(true);
    expect(workSheetsStudioFallbackCount()).toBe(1);
  });

  it("never mounts the Sheets studio in Code mode, even with the flag on", () => {
    setWorkSheetsStudioFlagForTests(true);
    const input = {
      environmentId: EnvironmentId.make("env-1"),
      resource: {
        _tag: "workspace-file" as const,
        threadId: ThreadId.make("thread-1"),
        path: "/tmp/Q4.xlsx",
      },
      cwd: "/tmp",
      relativePath: "Q4.xlsx",
      revision: "r1",
      fallback: null,
    };
    expect(filePreviewRenderer(input, "code")).toBeNull();
    expect(filePreviewRenderer(input, "work")).not.toBeNull();
  });
});
