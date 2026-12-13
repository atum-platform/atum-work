# 2026-12-14 — Work cowork W3b: Sheets studio (BetterOffice xlsx-react, read-only fallback, live edits)

Owner request `REQ-WORK-COWORK-UPGRADE-01`, wave W3b (plan Rev 4 §6.2, §5.2, §5.4, §5.5).
Branch `feat/work-cowork-w3b-sheets-1214` from `origin/feat/work-runtime-0.1.16` (`b5de666481`).
Local commit only: not pushed, no PR, no CI.

## State: built, flag off (not live for users)

`work.sheetsStudio.betterOffice` defaults to **off** until BO-PROOF passes on the packaged, signed
Mac mini build. With the flag off, `.xlsx` opens in upstream's read-only `Spreadsheet.tsx` exactly
as before (the seam returns `null`). Turn it on per machine with
`localStorage["work.sheetsStudio.betterOffice"] = "1"`, or for a build with
`VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE=1`. Code mode never mounts it. `.csv` / `.tsv` stay on
upstream's `DelimitedTablePreview`.

## What changed

- **Dependencies.** `@betteroffice/xlsx-react@0.6.1` and `@betteroffice/xlsx-i18n@0.6.1` (exact,
  both Apache-2.0, matching `@betteroffice/xlsx@0.6.1`). No other new transitive packages. `NOTICE`
  lists both; licence gate passes (693 packages).
- **Seam (S-1 only).** `seams.ts` `filePreviewRenderer` mounts the lazy `studios/WorkSheetsStudio`
  for `.xlsx` in Work mode when the flag is on. `filePreviewMode.ts` `workEditableOfficePath`
  (renamed from `workEditableDocxPath`) returns a `.xlsx` path only with the flag on, so
  `FilePreviewPanel` passes it to the seam and marks the version-history banner editor-backed.
- **Fallback ladder.** `WorkSheetsStudio` routes a refused workbook (engine `onError` with no live
  session or a failed one, a render crash in the editor's own React root, a chunk or load failure)
  to the read-only viewer with the locked shared notice (`common.readOnlyFallbackTitle`,
  `readOnlyBadge`, `readOnlyFallbackNamedBody` — the lock has no `sheets.fallback.*` keys), counted
  once per file in `work.sheetsStudio.fallbackCount`; the file stays on the viewer for the session.
  A non-fatal error report from a live session keeps the studio. A failed session with unsaved
  edits saves `recoverySave()` bytes before stepping aside.
- **`WorkBetterOfficeSheetsEditor`** (own lazy chunk; engine in its Web Worker):
  - Offline: `configureFontCdn({ baseUrl: false })` and `remoteFonts="off"` (xlsx-react defaults to
    fonts.bunny.net). Workbook fonts come from the bundled packs (Calibri → Carlito, Yu Gothic →
    Noto Sans JP, Microsoft YaHei → Noto Sans SC).
  - Engine chrome (cell menus, sheet tabs, find/replace) follows the app language through
    xlsx-i18n (`en`, `vi`, `ja`, `zh-CN`, `zh-TW`) with the locked Sheets strings laid over the
    matching entries (`studios/sheetsI18n.ts`).
  - Atum chrome: selection badge (`Selected: 'Doanh thu'!B2:D9`), save status + Retry, Read-only
    toggle (persisted as the file view's `mode`), a formatting rail composed from BetterOffice's
    command parts (undo/redo, number format, font, bold/italic/strike, colours, borders, merge,
    alignment, wrap) under a tracked `XlsxCommandProvider`, Insert row / Insert column / Add sheet /
    Rename sheet (validated: empty, duplicate) / Delete sheet (confirm; last sheet refused), the
    formula bar (inside the editor), proposal bar (`Assistant proposed spreadsheet changes`,
    range, `N cells updated`, Accept changes / Reject changes, toasts) and the live-undo hint.
  - **File sync:** `ArtifactFileSync` — `onDocumentChange` → `edited()` (own versions from live
    edits and proposal decisions excluded), `api.save()` → bytes, autosave through
    `projects.writeFile` with `expectedSha256`, `requestId` and `liveRequestIds`; typed `flush()`
    for broker acknowledgements; rename re-bind; version history, restore banner, 3-way conflict
    dialog (now with a cell-level "See changes" for workbooks in `workCompareText.ts`) and hold
    notice; tab close drains pending live edits and keeps a draft for a fast reopen (W3a pattern).
  - **Awareness (5.2):** the live selection (`selection-change`) is what formatting/row commands
    and live-edit bindings use; the settled selection (`selection-settle`) is reported as the
    panel's `sheet` and `selection` (`Sheet!A1:B2`). The top-left visible cell is saved as
    `scroll: { anchor }`. Reopen/relaunch restores active sheet, selection and scroll through the
    plugin navigation API.
  - **Typed journal (`sheetsJournal.logic.ts`):** `cells` per sheet and kind (`formula` or `value`,
    range, count, up to 8 samples with before/after) from the engine's `beforeCellCommit` records;
    `format` from tracked toolbar commands and ⌘B/⌘I; `layout` for inserted/deleted rows and
    columns (our buttons) and added/deleted sheets (catalog diff, also catches the engine's own
    tab menu); `structure` for a rename; `opaque` for anything else (undo, fill drag). Live edits
    and accepted proposals never enter it.
- **Live edits (`sheetsLiveEdits.ts`)**: `readCells`/`readContent` (bounded to 5,000 cells, 32
  ranges; values, `=formulas`, display text, catalog, selection; defaults to the selection),
  `findText`, `validateEdits`, `applyEdits` (`setCellInputs`, `setCellValues`, `setFormulas`,
  `setNumberFormat`, `patchStyle`, `replaceText`; targets as `'Sheet'!A1:B2` strings or native),
  `proposeChanges` (cells or range+inputs, staged with the engine's proposals), `selectRange`,
  `highlight` (select + overlay flash), `renderPng` (range or used range, ≤ 1 MiB, base64). Every
  mutation is bound to path, base hash, editor version, engine `expectVersion` and selection
  (`stale_target`, nothing applied, on any mismatch; `not_applied` recorded), runs through
  `executeLiveRequest` (64-id replay) as one `history: "separate"` batch (one ⌘Z), and Read-only
  refuses with `viewing` (server: `VIEWING_MODE`).
- **Server.** `work_live_edit` descriptions list the Sheets operations; `unsupported` is a
  non-retryable stale reason with a hint to use BetterOffice tools + `work_commit_file`; the
  `.xlsx` authoring hint in `workDeliverable.ts` points at `work_live_edit` when the workbook is
  open in the live studio (stays inside the 3,600-byte context budget).
- **Test harness** (`apps/web/vite.config.ts`, already fork-modified): `officeVerifyXlsx`
  (BetterOffice `openXlsx().verify()` + `readCells` in Node), `insertText`, and the network guard
  is now per browser context (test files run side by side in separate contexts; one global guard
  left the second file unguarded and its evidence wiped). `test/fixtures/xlsx/makeWorkbook.ts`
  builds small real workbooks (inline strings, formulas, per-cell fonts).

## xlsx-react 0.6.1 API notes and gaps (verified in Chromium)

- Async editor API: `version`, `readCells`, `findText`, `validateEdits`, `applyEdits`, `save`,
  `renderPng`, optional `proposeChanges`, `commands`, `recoverySave`. No `selectCells` and no
  selection read: selection, navigation and geometry come only from a plugin
  (`defineXlsxPlugin`: `selection-change`/`selection-settle`, `navigation.selectCells`/
  `scrollToCell`, `geometry.getPositionAtPoint`/`getRangeRect`, `beforeCellCommit`).
- `applyEdits` with `history: "separate"` = one undo step (verified: a 2-step batch undone by one
  ⌘Z). Edit batches have **no row/column/sheet/sort/filter operations**; those are commands on
  the current selection (separate undo steps, not version-checked), so live structural edits are
  refused as `unsupported` and left to the file-backed BetterOffice tools.
- No sort, filter, freeze or duplicate-sheet commands in the 0.6.1 command store (freeze exists
  only in the engine's own context menu). The locked keys `sortAscendingAction`,
  `sortDescendingAction`, `filterToggleAction`, `clearFiltersAction`, `freezePanesAction`,
  `duplicateSheetAction`, `formulaApplyAction`, `formulaCancelAction` are locked and tested but not
  rendered (no dead buttons). The other 35 Sheets keys are used.
- `readCells` returns value, formula and display text; style attributes are not exposed
  (formatting shows only through `displayText`).
- A just-staged proposal reaches the command store on the editor's next refresh; the studio waits
  for `proposalAccept`/`proposalReject` to be enabled before deciding.
- `remoteFonts` defaults to `"bunny"` (fonts.bunny.net): must be `"off"` for offline.
- `EditorToolbar.FormulaBar` in the `toolbar` slot grows vertically (`flex: 1 1 320px` in a column)
  unless wrapped in a row container.
- `renderPng` works in the browser (range or `"used"`).

## Verification (local)

| Check                                                                                                                                                                                               | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copy lock (`workCoworkW3Copy.test.ts`)                                                                                                                                                              | 7/7: 110 keys x 5 locales = 550 strings verbatim (29 common + 38 docs + 43 sheets), Undo only on the 2 live keys, 0 jargon                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                          |
| W3b unit (`studios/sheetsStudio.test.ts`)                                                                                                                                                           | 15/15 (A1, journal, live handler: bounded reads, one-batch formulas, replay, all stale bindings, structural/unknown/read-only refusals, proposals, navigation, PNG, flag/counter, Code mode)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| W3b Chromium (`WorkW3bSheets`, `WorkW3bSheetsFallback`)                                                                                                                                             | 11/11: offline (0 external, guard proven), worker + WASM + Noto JP/SC + Latin from the local origin; values/formulas across a Vietnamese and a CJK sheet, bold, insert row, autosave, typed `cells`(formula/value) + `format` + `layout` journal, `office_verify` reopened with live formulas; B2:D9 → E2:E9 formulas as one transaction undone by one ⌘Z, stale path/base/version/selection, a person's edit before the agent's → `STALE_TARGET`, duplicate `requestId` applied once, `liveRequestIds` in the autosave, empty journal for live edits; proposals Accept / Reject; Read-only refuses; restore of sheet + selection + scroll on reopen; close-before-autosave saves the live edit; flag off → viewer; real-engine refusal, editor refusal (counted once per file), render crash → read-only viewer with notice; recoverable error keeps the studio; Code mode with flag on → 0 mounts |
| Web regression, unit (W3a/W3b studio, copy W2b/W3, seams, workPanel, version history, filePreviewMode, docxFileSync)                                                                                | 9 files, 92/92                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Web regression, Chromium (`CodeModeParity`, W1b, W2a, W2b, W2bUi, W3a x2, W3b x2)                                                                                                                   | 9 files, 41/41                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Server (fresh `TMPDIR`, Node 24.21: `WorkLiveEdit` incl. new Sheets e2e, `WorkToolkit`, `WorkW2b`, `WorkPanelBroker`, `WorkFileWriter`, `McpToolExposure`, `AgentContextBudget`, `workDeliverable`) | 8 files, 64/64                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| S-4 `code-mode-gate.mjs`                                                                                                                                                                            | stock 204/204, fork 204/204, browser 4 (CodeModeParity now also asserts 0 Sheets studio mounts with the flag on), 0 regressions, 0 allowlisted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                      |
| Typecheck contracts + server + web                                                                                                                                                                  | 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| `vp lint --report-unused-disable-directives`                                                                                                                                                        | 0 errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                            |
| `license-gate.mjs` / its test                                                                                                                                                                       | pass (693 packages) / 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| `fork-surface.mjs --check` + `fork-check.mjs`                                                                                                                                                       | modified 387/387 (+0), added 458                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |

Size (production web build): entry graph unchanged in content (4 chunks, 24.1 KB raw; no Sheets or
xlsx-react code). Lazy Sheets studio: `WorkBetterOfficeSheetsEditor` 48.8 KB raw / 16.0 KB gzip,
`WorkSheetsStudio` 5.8 / 2.7 KB, xlsx-react + xlsx-i18n chunks ≈ 686 KB raw / 220 KB gzip (total
≈ 740 KB raw / 239 KB gzip), plus the editor's `xlsxSessionWorker` 290 KB (new asset, lazy). The
xlsx WebAssembly engines were already shipped by upstream. npm unpacked: +0.7 MB (xlsx-react) +
≈0.3 MB (xlsx-i18n).

## Not done in this slice / follow-ups

- **BO-PROOF** on the packaged, signed Mac mini build (network off) is the activation gate; the
  Chromium tests prove BO-1..BO-3 in a browser only. Flag stays off.
- §6.2 corpus acceptance (20 workbooks incl. pivot tables and charts reopened in Excel with no
  repair prompt; a 50,000-row sheet scrolling smoothly) needs the packaged build and Excel.
- Sort / filter / freeze / duplicate sheet in the studio toolbar wait for engine commands.
- Scroll restore is by top-left cell (sheet pixels are not exposed).

## W3b review and fix

Chromium reproduced a failed PNG export on a named sheet and a lost proposal acceptance
when the tab closed immediately after the click. The editor now passes a tab name to the
native PNG exporter, respects explicit ranges and sheet targets, and checks proposal
versions and selection again after the worker responds.

Staging is in memory. Only acceptance puts the proposal request ID in the next save.
The decision uses the same save barrier as direct edits and keeps the original replay
response. Closing drains decisions and pending grid input before flushing. Reopening a
conflict restores the draft once, including its original base and outstanding request IDs.
History treats a fallback viewer as a viewer when the editor registration is gone.

The server deliberately omits connection presence on hydration. A device-local A1 cursor
keyed by environment, thread or workspace, file and sheet restores position when no live
selection exists. A scroll anchor on a different sheet cannot redirect the restored range.
The Docs and Sheets Chromium suites check external requests through teardown, including
fallback paths. Unit regression passed 93 tests. The nine Chromium suites passed 43 tests,
including real PNG output, immediate acceptance and close, and cell comparison across a
conflicting tab switch. Packaged proof and the Excel corpus remain outstanding. Both
studios stay off by default.
