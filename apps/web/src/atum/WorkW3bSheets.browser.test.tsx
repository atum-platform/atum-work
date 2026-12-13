import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { makeWorkbook, type FixtureCell } from "../../test/fixtures/xlsx/makeWorkbook";
import { render } from "../../test/render";

import { bytesToBase64, sha256Hex } from "~/components/files/artifactFileSync";
import { filePreviewRenderer } from "./seams";
import {
  readQueuedWorkUserEditsForTests,
  resetQueuedWorkUserEditsForTests,
  selectWorkFileViewState,
  useWorkFileViewStore,
} from "./workPanel";
import { answerWorkEditorRequest } from "./workPanelTransport";
import {
  resetWorkSheetsStudioFallbacksForTests,
  setWorkSheetsStudioFlagForTests,
  workSheetsStudioFallbackCount,
} from "./studios/workSheetsStudioFlag";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    blockExternalNetwork: () => Promise<void>;
    externalNetworkRequests: () => Promise<string[]>;
    localNetworkRequests: () => Promise<string[]>;
    officeVerifyXlsx: (
      base64: string,
      refs?: ReadonlyArray<{ readonly sheet: string; readonly range: string }>,
    ) => Promise<unknown>;
  }
}

const disk = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: [] as Array<{
    readonly bytes: Uint8Array;
    readonly expectedSha256: string | undefined;
    readonly requestId: string | undefined;
    readonly liveRequestIds: ReadonlyArray<string> | undefined;
  }>,
}));
const broker = vi.hoisted(() => ({
  editor: undefined as
    | Parameters<typeof import("./workPanelTransport").attachWorkEditor>[2]
    | undefined,
  refreshes: 0,
  reportedVersion: -1,
}));

// The "server": the file on disk, served by URL and written by projects.writeFile with its
// stale-write rule.
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => async () =>
    URL.createObjectURL(new Blob([disk.bytes as Uint8Array<ArrayBuffer>])),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    async (request: {
      readonly input: {
        readonly contents: string;
        readonly expectedSha256?: string;
        readonly requestId?: string;
        readonly liveRequestIds?: ReadonlyArray<string>;
      };
    }) => {
      const current = await sha256Hex(disk.bytes);
      if (request.input.expectedSha256 !== current) {
        return AsyncResult.failure(
          (await import("effect/Cause")).fail({
            _tag: "ProjectWriteFileError",
            failure: "stale_file",
          }) as never,
        );
      }
      const bytes = Uint8Array.from(atob(request.input.contents), (char) => char.charCodeAt(0));
      disk.bytes = bytes;
      disk.writes.push({
        bytes,
        expectedSha256: request.input.expectedSha256,
        requestId: request.input.requestId,
        liveRequestIds: request.input.liveRequestIds,
      });
      return AsyncResult.success({
        relativePath: "Ngân sách Q4.xlsx",
        resultSha256: await sha256Hex(bytes),
      });
    }) as never,
}));
// The broker registration the studio makes; the test answers its requests directly.
vi.mock(import("./workPanelTransport"), async (original) => ({
  ...(await original()),
  attachWorkEditor: (_ref, _path, editor) => {
    broker.editor = editor;
    return {
      refresh: () => {
        broker.refreshes += 1;
        broker.reportedVersion = editor.editorVersion ?? -1;
      },
      rebind: () => undefined,
      dispose: () => {
        if (broker.editor === editor) broker.editor = undefined;
      },
    };
  },
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3b");
const threadRef = { environmentId, threadId };
const RELATIVE_PATH = "Ngân sách Q4.xlsx";
const SHEET = "Doanh thu";
const CJK_SHEET = "東京";
const SELECTED = "'Doanh thu'!B2:D9";
const FORMULA_PLACEHOLDER = "Enter a value or formula (e.g. =SUM(A1:A10))";

/** Regional revenue in Vietnamese with Japanese and Chinese branch names, and a CJK sheet. */
async function fixture(): Promise<Uint8Array<ArrayBuffer>> {
  const regions: FixtureCell[] = [
    "Hà Nội",
    { text: "東京支店", font: "Yu Gothic" },
    { text: "上海分公司", font: "Microsoft YaHei" },
    "Đà Nẵng",
    "Cần Thơ",
    "Huế",
    "Hải Phòng",
    "Nha Trang",
  ];
  return makeWorkbook([
    {
      name: SHEET,
      rows: [
        ["Khu vực", "Quý 1", "Quý 2", "Quý 3"],
        ...regions.map((region, index) => [region, 10 + index, 20 + index, 30 + index]),
        ["Tổng", { formula: "SUM(B2:B9)" }, { formula: "SUM(C2:C9)" }, { formula: "SUM(D2:D9)" }],
        ...Array.from({ length: 80 }, (_, index) => [`Ghi chú ${index + 1}`, index]),
      ],
    },
    {
      name: CJK_SHEET,
      rows: [
        [{ text: "売上", font: "Yu Gothic" }, "数量"],
        ...Array.from({ length: 120 }, (_, index) => [index + 1, index * 2]),
      ],
    },
  ]);
}

function mountStudio(revision = "r1") {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1000px;height:800px";
  return render(
    filePreviewRenderer(
      {
        environmentId,
        threadRef,
        resource: { _tag: "media-file", threadId, path: `/workspace/${RELATIVE_PATH}` },
        cwd: "/workspace",
        relativePath: RELATIVE_PATH,
        revision,
        fallback: <p>Read-only viewer</p>,
      },
      "work",
    ),
    { container, router: false },
  );
}

let requestCounter = 0;

interface LiveAnswer {
  readonly status: string;
  readonly reason?: string;
  readonly editorVersion?: number;
  readonly result?: never;
}

async function liveEdit(
  operation: string,
  payload: unknown,
  overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
): Promise<LiveAnswer> {
  const editor = broker.editor!;
  return answerWorkEditorRequest(editor, {
    kind: "live_edit",
    requestId: overrides?.requestId ?? `live-${operation}-${(requestCounter += 1)}`,
    threadId,
    relativePath: RELATIVE_PATH,
    baseSha256: await sha256Hex(disk.bytes),
    expectedVersion: editor.editorVersion ?? 0,
    operation,
    payload: payload as never,
    ...overrides,
  }) as unknown as Promise<LiveAnswer>;
}

interface CellsRead {
  readonly version: string;
  readonly ranges: ReadonlyArray<{
    readonly range: string;
    readonly cells: ReadonlyArray<
      ReadonlyArray<{ a1: string; formula: string | null; displayText: string }>
    >;
  }>;
}

async function readCells(...ranges: string[]): Promise<CellsRead> {
  const response = await liveEdit("readCells", { ranges });
  expect(response.status).toBe("applied");
  return response.result as unknown as CellsRead;
}

const fileView = () =>
  selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, threadRef, RELATIVE_PATH);

async function waitForStudio(screen: Awaited<ReturnType<typeof mountStudio>>) {
  await expect
    .poll(() => screen.container.querySelector("[data-work-sheets-studio]"), { timeout: 20_000 })
    .not.toBeNull();
  await expect.poll(() => broker.editor?.liveEdit !== undefined, { timeout: 20_000 }).toBe(true);
  // The engine is up once a live read answers.
  await expect
    .poll(async () => (await liveEdit("readCells", { ranges: ["A1"] })).status, {
      timeout: 20_000,
    })
    .toBe("applied");
}

async function waitForSave(count: number) {
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  await expect.poll(() => broker.editor?.dirty, { timeout: 15_000 }).toBe(false);
}

/** Selects a cell the way a person does: the name box, then Enter. */
async function goTo(reference: string) {
  const nameBox = page.getByPlaceholder("Name box");
  await userEvent.click(nameBox);
  await userEvent.fill(nameBox, reference);
  await userEvent.keyboard("{Enter}");
}

/** Types into the formula bar and commits with Enter. */
async function enter(value: string) {
  const formula = page.getByPlaceholder(FORMULA_PLACEHOLDER);
  await userEvent.click(formula);
  await userEvent.fill(formula, value);
  await userEvent.keyboard("{Enter}");
}

/** Each test's environment: the flag, a fresh file and journal, and the network guard. */
async function studioSession(options?: { readonly flag?: boolean | undefined }) {
  await page.viewport(1280, 900);
  await commands.blockExternalNetwork();
  setWorkSheetsStudioFlagForTests(options === undefined ? true : options.flag);
  resetWorkSheetsStudioFallbacksForTests();
  resetQueuedWorkUserEditsForTests();
  useWorkFileViewStore.getState().clearThreadFiles(threadRef);
  disk.bytes = await fixture();
  disk.writes = [];
  broker.editor = undefined;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkSheetsStudioFlagForTests(undefined);
      resetQueuedWorkUserEditsForTests();
      expect(
        (await commands.externalNetworkRequests()).filter(
          (url) => url !== "https://fonts.bunny.net/css?family=probe",
        ),
      ).toEqual([]);
    },
  };
}

it("edits values and formulas across Vietnamese and CJK sheets offline and saves a verified workbook", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  // Mounted through the Work seam as the studio, not the read-only viewer.
  expect(screen.container.textContent).not.toContain("Read-only viewer");
  expect(workSheetsStudioFallbackCount()).toBe(0);
  expect(await liveEdit("renderPng", { range: "'東京'!A1:B3" })).toMatchObject({
    status: "applied",
    result: { sheet: CJK_SHEET, pngBase64: expect.stringMatching(/^iVBOR/u) },
  });
  // The formula bar and toolbar speak the locked copy.
  await expect.element(page.getByPlaceholder(FORMULA_PLACEHOLDER)).toBeVisible();

  // A formula and a Vietnamese + CJK label on the first sheet, then bold.
  await goTo("F2");
  await enter("=SUM(B2:D2)*2");
  await goTo("A12");
  await enter("Tổng cộng 合計");
  await goTo("A12");
  await userEvent.click(page.getByRole("button", { name: /^Bold/u }).first());
  // A value on the CJK sheet, and an inserted row there.
  expect((await liveEdit("selectRange", { range: `'${CJK_SHEET}'!C3` })).status).toBe("applied");
  await enter("=B3*1.1");
  await userEvent.click(screen.getByRole("button", { name: "Insert row" }));
  await waitForSave(1);
  await expect.poll(() => broker.editor?.dirty, { timeout: 15_000 }).toBe(false);

  // Recalculated in the editor.
  const live = await readCells(
    `'${SHEET}'!F2`,
    `'${SHEET}'!A12`,
    `'${CJK_SHEET}'!C3`,
    `'${CJK_SHEET}'!A4:A5`,
  );
  expect(live.ranges[0]!.cells[0]![0]).toMatchObject({
    formula: "=SUM(B2:D2)*2",
    displayText: "120",
  });
  expect(live.ranges[1]!.cells[0]![0]).toMatchObject({ displayText: "Tổng cộng 合計" });
  expect(live.ranges[2]!.cells[0]![0]).toMatchObject({ formula: "=B3*1.1", displayText: "2.2" });
  // Enter moved the selection to C4, so the new row went in above row 4.
  expect(live.ranges[3]!.cells.flat().map((cell) => cell.displayText)).toEqual(["", "3"]);

  // Typed journal entries for the saved manual edits (plan 5.2): cells with the formula,
  // the format, and the inserted row; requestIds on every save.
  const journal = readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary);
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "cells",
      sheet: SHEET,
      valueKind: "formula",
      samples: expect.arrayContaining([
        expect.objectContaining({ cell: "F2", after: "=SUM(B2:D2)*2" }),
      ]),
    }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "cells",
      sheet: SHEET,
      valueKind: "value",
      samples: [expect.objectContaining({ cell: "A12", after: "Tổng cộng 合計" })],
    }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({ kind: "format", target: `'${SHEET}'!A12`, properties: ["bold"] }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({ kind: "layout", action: "insert", target: `'${CJK_SHEET}'!4:4` }),
  );
  expect(disk.writes.every((write) => (write.requestId ?? "").length > 0)).toBe(true);

  // The saved file reopens clean with live formulas and both sheets (BetterOffice office_verify).
  const verified = (await commands.officeVerifyXlsx(bytesToBase64(disk.bytes), [
    { sheet: SHEET, range: "F2" },
    { sheet: SHEET, range: "B10" },
    { sheet: CJK_SHEET, range: "C3" },
  ])) as { verify: unknown; sheets: unknown; reads: unknown };
  expect(JSON.stringify(verified.sheets)).toContain(SHEET);
  expect(JSON.stringify(verified.sheets)).toContain(CJK_SHEET);
  expect(JSON.stringify(verified.reads)).toContain("SUM(B2:D2)*2");
  expect(JSON.stringify(verified.reads)).toContain("SUM(B2:B9)");
  expect(JSON.stringify(verified.reads)).toContain("B3*1.1");
  expect(verified.verify).toMatchObject({ reopened: true });

  // BO-1..BO-3 in Chromium: the worker, WebAssembly and fonts never left the test server.
  // (The guard's own probes, from this file or one running beside it, are the only entries.)
  expect(
    (await commands.externalNetworkRequests()).filter((url) => !/[?&]family=probe/iu.test(url)),
  ).toEqual([]);
  const external = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(location.origin) && !/^(data|blob):/u.test(name));
  expect(external).toEqual([]);
  // ...and came from the bundled packages: the engine worker, its WebAssembly, and the Latin
  // and CJK font packs the Vietnamese, Japanese and Chinese cells use.
  const local = await commands.localNetworkRequests();
  expect(local.some((url) => /xlsxSessionWorker\.mjs/u.test(url))).toBe(true);
  expect(local.some((url) => /xlsx_wasm[a-z_]*_bg\.wasm/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-cjk\/assets\/NotoSansJP-/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-cjk\/assets\/NotoSansSC-/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-latin\/assets\//u.test(url))).toBe(true);
  // The guard is live: a request that would leave the machine is refused and recorded.
  await fetch("https://fonts.bunny.net/css?family=probe").catch(() => undefined);
  expect(await commands.externalNetworkRequests()).toContain(
    "https://fonts.bunny.net/css?family=probe",
  );
});

it("writes formulas for the selected B2:D9 into E2:E9 as one live transaction one Cmd+Z undoes", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);

  // The person selects B2:D9; the panel reports the sheet and the A1 range.
  expect((await liveEdit("selectRange", { range: SELECTED })).status).toBe("applied");
  await expect.poll(() => fileView()?.selection, { timeout: 5_000 }).toBe(SELECTED);
  expect(fileView()?.sheet).toBe(SHEET);
  await expect
    .element(screen.getByLabelText(`Selected cell range ${SELECTED}`))
    .toHaveTextContent(`Selected: ${SELECTED}`);

  const read = await readCells(SELECTED);
  expect(await liveEdit("findText", { text: "Hà Nội", range: SELECTED })).toMatchObject({
    status: "applied",
    result: { matches: [] },
  });
  const formulas = Array.from({ length: 8 }, (_, index) => [`=SUM(B${index + 2}:D${index + 2})`]);
  const step = { op: "setFormulas", range: `'${SHEET}'!E2:E9`, formulas };
  const versionBefore = broker.editor!.editorVersion!;
  expect(
    await liveEdit("validateEdits", { expectVersion: read.version, steps: [step] }),
  ).toMatchObject({
    status: "applied",
    result: { ok: true },
  });
  expect(
    await liveEdit("applyEdits", {
      expectVersion: read.version,
      steps: [step, { op: "insertRows", range: "A1" }],
    }),
  ).toMatchObject({
    status: "stale_target",
    reason: "unsupported",
  });

  // Stale bindings change nothing: path, hash, editor version, engine version, selection.
  for (const [overrides, reason] of [
    [{ relativePath: "Other.xlsx" }, "path"],
    [{ baseSha256: "0".repeat(64) }, "base"],
    [{ expectedVersion: versionBefore + 5 }, "version"],
    [{ selection: "'Doanh thu'!B2:D8" }, "selection"],
  ] as const) {
    expect(
      await liveEdit("applyEdits", { expectVersion: read.version, steps: [step] }, overrides),
    ).toMatchObject({ status: "stale_target", reason });
  }

  // The person edits a cell before the agent's edit arrives: its read is stale.
  await goTo("B2");
  await enter("11");
  await expect.poll(() => fileView()?.selection, { timeout: 5_000 }).not.toBe(SELECTED);
  expect(
    await liveEdit(
      "applyEdits",
      { expectVersion: read.version, steps: [step] },
      { selection: SELECTED },
    ),
  ).toMatchObject({ status: "stale_target", reason: "selection" });
  expect(
    await liveEdit("applyEdits", { expectVersion: read.version, steps: [step] }),
  ).toMatchObject({ status: "stale_target", reason: "version" });
  expect(
    (await readCells(`'${SHEET}'!E2:E9`)).ranges[0]!.cells.flat().every(
      (cell) => cell.displayText === "",
    ),
  ).toBe(true);
  await waitForSave(1);
  resetQueuedWorkUserEditsForTests();

  // Back on B2:D9, the agent re-reads and writes the column as one transaction.
  expect((await liveEdit("selectRange", { range: SELECTED })).status).toBe("applied");
  await expect.poll(() => fileView()?.selection, { timeout: 5_000 }).toBe(SELECTED);
  const fresh = await readCells(SELECTED);
  const requestId = "live-sum-e";
  const applied = await liveEdit(
    "applyEdits",
    { expectVersion: fresh.version, steps: [step] },
    { requestId, selection: SELECTED },
  );
  expect(applied).toMatchObject({ status: "applied" });
  expect(broker.reportedVersion).toBe(applied.editorVersion);
  const column = (await readCells(`'${SHEET}'!E2:E9`)).ranges[0]!.cells.flat();
  expect(column.map((cell) => cell.formula)).toEqual(formulas.map(([formula]) => formula));
  expect(column[0]!.displayText).toBe("61");
  expect(column[7]!.displayText).toBe("81");
  await expect
    .element(page.getByText(/Applied in place\. Press (⌘|Ctrl\+)Z to undo\./u))
    .toBeVisible();
  // A replay of the same request id applies nothing a second time.
  expect(
    await liveEdit(
      "applyEdits",
      { expectVersion: fresh.version, steps: [step] },
      { requestId, expectedVersion: 0 },
    ),
  ).toMatchObject({ status: "applied", editorVersion: applied.editorVersion });

  // The autosave lists the live edit it contains; the journal stays the person's alone.
  await waitForSave(2);
  expect(disk.writes.at(-1)!.liveRequestIds).toEqual([requestId]);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);

  // One Cmd+Z in the grid undoes the whole column.
  await userEvent.click(page.getByRole("application", { name: "Spreadsheet editor" }), {
    position: { x: 400, y: 300 },
  });
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect
    .poll(async () =>
      (await readCells(`'${SHEET}'!E2:E9`)).ranges[0]!.cells.flat().map((cell) => cell.displayText),
    )
    .toEqual(Array(8).fill(""));
  // ...and nothing before it: the person's B2 is still 11.
  expect((await readCells(`'${SHEET}'!B2`)).ranges[0]!.cells[0]![0]!.displayText).toBe("11");
  expect((await broker.editor!.flush()).status).toBe("clean");
});

it("stages proposals for review with Accept changes and Reject changes", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const read = await readCells(`'${SHEET}'!E2:E3`);
  expect(
    await liveEdit("proposeChanges", {
      expectVersion: read.version,
      note: "Totals per region",
      range: `'${SHEET}'!E2:E3`,
      inputs: [["=SUM(B2:D2)"], ["=SUM(B3:D3)"]],
    }),
  ).toMatchObject({ status: "applied" });
  const bar = screen.getByRole("region", { name: "Assistant proposed spreadsheet changes" });
  await expect.element(bar).toBeVisible();
  await expect.element(bar.getByText(`Proposed edits in '${SHEET}'!E2:E3`)).toBeVisible();
  await expect.element(bar.getByText("2 cells updated")).toBeVisible();
  // Staged, not written.
  expect((await readCells(`'${SHEET}'!E2`)).ranges[0]!.cells[0]![0]!.displayText).toBe("");
  expect((await broker.editor!.flush()).status).toBe("clean");
  expect(disk.writes).toHaveLength(0);
  await userEvent.click(bar.getByRole("button", { name: "Accept changes" }));
  await expect
    .poll(async () => (await readCells(`'${SHEET}'!E2`)).ranges[0]!.cells[0]![0]!.displayText)
    .toBe("60");
  expect(screen.container.querySelector("[data-work-sheets-proposal-bar]")).toBeNull();

  // One cell, then Reject.
  const again = await readCells(`'${SHEET}'!F2`);
  await liveEdit("proposeChanges", {
    expectVersion: again.version,
    edits: [{ cell: `'${SHEET}'!F2`, input: "Xem lại" }],
  });
  await expect.element(page.getByText("1 cell updated")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Reject changes" }));
  await expect
    .poll(() => screen.container.querySelector("[data-work-sheets-proposal-bar]"))
    .toBeNull();
  expect((await readCells(`'${SHEET}'!F2`)).ranges[0]!.cells[0]![0]!.displayText).toBe("");
  // Accepting the assistant's cells is not the person's typing.
  await waitForSave(1);
  expect(disk.writes.flatMap((write) => write.liveRequestIds ?? [])).toHaveLength(1);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);

  // Read-only takes no direct edits.
  await userEvent.click(screen.getByRole("button", { name: "Read-only" }));
  const viewing = await readCells("A1");
  expect(
    await liveEdit("applyEdits", {
      expectVersion: viewing.version,
      steps: [{ op: "setCellInputs", range: "A1", inputs: [["x"]] }],
    }),
  ).toMatchObject({ status: "stale_target", reason: "viewing" });
});

it("restores the active sheet, selection and scroll position when the workbook reopens", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mountStudio();
    await waitForStudio(screen);
    expect((await liveEdit("selectRange", { range: `'${CJK_SHEET}'!B90:C91` })).status).toBe(
      "applied",
    );
    await expect
      .poll(() => fileView()?.selection, { timeout: 5_000 })
      .toBe(`'${CJK_SHEET}'!B90:C91`);
    expect(fileView()?.sheet).toBe(CJK_SHEET);
    await expect
      .poll(
        () => {
          const scroll = fileView()?.scroll;
          return scroll !== undefined && "anchor" in scroll ? scroll.anchor : null;
        },
        { timeout: 5_000 },
      )
      .toMatch(/^'東京'!A(\d+)$/u);
  }
  const saved = fileView()!;
  const anchor = (saved.scroll as { anchor: string }).anchor;
  expect(Number(/A(\d+)$/u.exec(anchor)![1])).toBeGreaterThan(40);

  // A relaunch hydrates shared file state without the previous connection's presence.
  const { selection: _selection, ...shared } = saved;
  useWorkFileViewStore.getState().clearThreadFiles(threadRef);
  useWorkFileViewStore.getState().updateFileView(threadRef, RELATIVE_PATH, shared);
  expect(fileView()?.selection).toBeUndefined();
  await using reopened = await mountStudio();
  await waitForStudio(reopened);
  await expect
    .element(reopened.getByLabelText(`Selected cell range '${CJK_SHEET}'!B90:C91`))
    .toBeVisible();
  // After the restore settles, the top-left cell is where it was (a lost scroll reports A1).
  await expect
    .poll(() => {
      const scroll = fileView()?.scroll;
      return scroll !== undefined && "anchor" in scroll ? scroll.anchor : null;
    })
    .toBe(anchor);
  expect(fileView()?.selection).toBe(`'${CJK_SHEET}'!B90:C91`);
  expect(
    reopened.container
      .querySelector("[data-work-sheets-selection]")
      ?.getAttribute("data-work-sheets-selection"),
  ).toBe(`'${CJK_SHEET}'!B90:C91`);
  // The agent's read defaults to that selection.
  const read = await liveEdit("readCells", {});
  expect((read.result as unknown as CellsRead).ranges[0]!.range).toBe(`'${CJK_SHEET}'!B90:C91`);
});

it("saves an acknowledged live edit when the workbook closes before autosave", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const read = await readCells("A1");
  const result = await liveEdit(
    "applyEdits",
    {
      expectVersion: read.version,
      steps: [{ op: "setCellInputs", range: `'${SHEET}'!H1`, inputs: [["Đóng trước khi lưu"]] }],
    },
    { requestId: "close-live" },
  );
  expect(result.status).toBe("applied");
  await screen.unmount();
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBe(1);
  expect(disk.writes[0]?.liveRequestIds).toEqual(["close-live"]);
  const verified = (await commands.officeVerifyXlsx(bytesToBase64(disk.bytes), [
    { sheet: SHEET, range: "H1" },
  ])) as { reads: unknown };
  expect(JSON.stringify(verified.reads)).toContain("Đóng trước khi lưu");
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
});

it("drains an immediate proposal acceptance on close without recording a manual edit", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const read = await readCells("A1");
  expect(
    await liveEdit(
      "proposeChanges",
      {
        expectVersion: read.version,
        range: "F2",
        inputs: [["Accepted"]],
      },
      { requestId: "accept-close" },
    ),
  ).toMatchObject({ status: "applied" });
  await expect.element(page.getByRole("button", { name: "Accept changes" })).toBeVisible();
  screen.container.querySelector<HTMLButtonElement>("[data-work-sheets-accept]")!.click();
  await screen.unmount();
  await using reopened = await mountStudio();
  await waitForStudio(reopened);
  expect((await readCells("F2")).ranges[0]!.cells[0]![0]!.displayText).toBe("Accepted");
  expect(disk.writes.at(-1)?.liveRequestIds).toEqual(["accept-close"]);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
});

it("keeps a conflicting workbook draft and its live id across a tab switch", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mountStudio();
    await waitForStudio(screen);
    const { version } = await readCells("A1");
    expect(
      await liveEdit(
        "applyEdits",
        {
          expectVersion: version,
          steps: [{ op: "setCellInputs", range: "A1", inputs: [["Mine"]] }],
        },
        { requestId: "draft-live" },
      ),
    ).toMatchObject({ status: "applied" });
    disk.bytes = await makeWorkbook([{ name: SHEET, rows: [["Newer"]] }]);
    expect((await broker.editor!.flush()).status).toBe("conflict");
  }
  await using _reopened = await mountStudio("r2");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("button", { name: "Use the newer file" })).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "See changes" }));
  await expect.element(dialog.getByText("Doanh thu!A1: Mine")).toBeVisible();
  await expect.element(dialog.getByText("Doanh thu!A1: Newer")).toBeVisible();
  expect(disk.writes).toHaveLength(0);
  const newer = await sha256Hex(disk.bytes);
  await userEvent.click(dialog.getByRole("button", { name: "Keep mine" }));
  await waitForSave(1);
  expect(disk.writes[0]).toMatchObject({ expectedSha256: newer, liveRequestIds: ["draft-live"] });
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
  expect((await readCells("A1")).ranges[0]!.cells[0]![0]!.displayText).toBe("Mine");
});

it("keeps the read-only spreadsheet viewer when the flag is off (the default)", async () => {
  await using _session = await studioSession({ flag: undefined });
  const rendered = filePreviewRenderer(
    {
      environmentId,
      threadRef,
      resource: { _tag: "media-file", threadId, path: `/workspace/${RELATIVE_PATH}` },
      cwd: "/workspace",
      relativePath: RELATIVE_PATH,
      revision: "r1",
      fallback: <p>Read-only viewer</p>,
    },
    "work",
  );
  // The seam falls through, so the panel renders upstream's read-only viewer.
  expect(rendered).toBeNull();
  expect(broker.editor).toBeUndefined();
});
