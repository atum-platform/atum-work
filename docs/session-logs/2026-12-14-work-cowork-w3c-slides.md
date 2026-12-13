# 2026-12-14 — Work cowork W3c-Slides: Slides studio (BetterOffice pptx-react, read-only fallback, live edits)

Owner request `REQ-WORK-COWORK-UPGRADE-01`, wave W3c, first of two PRs (plan Rev 4 §6.3, §5.2, §5.4,
§5.5). `W3c-Design` (`.html` click-to-edit) is the next PR. Branch `feat/work-cowork-w3c-slides-1214`
from `origin/feat/work-runtime-0.1.16` (`11eaff9dbb`). Local commit only: not pushed, no PR, no CI.

## State: built, flag off (not live for users)

`work.slidesStudio.betterOffice` defaults to **off** until BO-PROOF passes on the packaged, signed
Mac mini build. With the flag off, `.pptx` opens in upstream's read-only `office/Presentation.tsx`
exactly as before (the seam returns `null`). Turn it on per machine with
`localStorage["work.slidesStudio.betterOffice"] = "1"`, or for a build with
`VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE=1`. Code mode never mounts it. Plan 6.3's level 2 (our
Duplicate slide / Delete slide-with-confirmation buttons and the text box / shape / image tools) is
a second flag, `work.slidesStudio.canvasEditing`, also off until its pointer-edit and PowerPoint
round-trip proofs pass.

## What changed

- **Dependencies.** `@betteroffice/pptx-react@0.6.1` and `@betteroffice/pptx-i18n@0.6.1` (exact,
  both Apache-2.0, matching `@betteroffice/pptx@0.6.1`). No other new transitive packages. `NOTICE`
  lists both; licence gate passes (695 packages).
- **Seam (S-1 only).** `seams.ts` `filePreviewRenderer` mounts the lazy `studios/WorkSlidesStudio`
  for `.pptx` (not `.ppt`/`.odp`) in Work mode when the flag is on, and now carries `targetSlide`
  (from `work_open_file`). `filePreviewMode.ts` `workEditableOfficePath` returns a `.pptx` path only
  with the flag on, so `FilePreviewPanel` passes it to the seam and marks history editor-backed.
- **Fallback ladder.** `WorkSlidesStudio` routes a refused deck (engine `onError` with no live
  session or a failed one, a render crash in the editor's own React root, a chunk or load failure)
  to the read-only viewer with the locked shared notice, counted once per file in
  `work.slidesStudio.fallbackCount`; the file stays on the viewer for the session. A failed session
  with unsaved edits saves `recoverySave()` bytes first.
- **`WorkBetterOfficeSlidesEditor`** (own lazy chunk; engine in its Web Worker):
  - Offline: `configureFontCdn({ baseUrl: false })`, `fonts={[]}` and the engine's default bundled
    faces, served by the app (pptx-react has no `remoteFonts` prop; nothing is fetched remotely).
  - Engine chrome (slide strip, canvas, notes panel, slideshow, proposal review) follows the app
    language through pptx-i18n with the locked Slides strings laid over (`studios/slidesI18n.ts`;
    engine placeholders pass through the positional locked strings).
  - Atum chrome: Previous / Next slide and `Slide N of M`, `Selected: <shape>` badge, save status +
    Retry, Notes toggle, Start slideshow (from slide 1), Present from current slide, Read-only
    toggle (persisted as the file view's `mode`), a formatting rail composed from pptx-react command
    parts (undo/redo, font, size, bold/italic/underline, text colour, alignment, shape fill and
    outline, zoom), the proposal bar (`Assistant proposed slide changes`, `Proposed edits on slide N`,
    Accept changes / Reject changes, toasts) and the live-undo hint.
  - **File sync:** `ArtifactFileSync` exactly as W3a/W3b: hash-bound autosave with `requestId` and
    `liveRequestIds`, version history, restore banner, 3-way conflict dialog (with slide-by-slide
    "See changes": `Slide 2: text`, `Slide 2 notes: text`, in `workCompareText.ts`), hold notice,
    typed `flush()`, rename re-bind, close-drain with a draft kept for a fast reopen.
  - **Awareness (5.2):** the engine plugin's `selection-change` / `layout-change` report the 1-based
    slide and count (`slide`, `slideCount`, plus the presentation-slide store) and the selection
    label `Slide 4 › Title 1 (<shapeId>): “first 200 chars”`. Reopen/relaunch restores the slide
    (`initialSlide`) and the selected shape (label, else a per-device cursor).
  - **Typed journal (`slidesJournal.logic.ts`):** an outline comparison at save time (the engine
    exposes no per-edit records): `text` (slide text and speaker notes, `- / +` diff), `format`
    (bold, font, size, colour, alignment, list, fill, outline; typing a run is not formatting),
    `layout` (shape move/resize/insert/delete; slide insert/delete/reorder), else `opaque`; capped
    at 24 entries a save. Slides are keyed by session id, shapes by their file id (`sourceId`), so
    inserts do not shift identity. Assistant live edits and accepted proposals (ours or the
    engine's own review controls) move the baseline and never reach the journal.
- **Live edits (`slidesLiveEdits.ts`)**: `readSlides`/`readContent` (bounded to 20 slides, 400
  shapes, 4,000 chars of text; selection and selected shape), `findText`, `validateEdits`,
  `applyEdits` (`replaceText`, `insertText`, `deleteText`, `formatText`, `setParagraphAlignment`,
  `setSlideNotes`, `setSlideBackground`, `setShapeRect`, `setShapeFill`, `setShapeStroke`,
  `setShapeAdjust`; targets default to the selected shape, by `shapeId`/`shape` name, `find` or
  `paragraph`, or the engine's own `target`), `proposeChanges` (friendly or native proposal edits
  via `access.propose` + `refreshProposals`), `goToSlide`, `selectShape`, `highlight` (flash
  overlay from `geometry.getShapeRect`). Every mutation is bound to path, base hash, editor version,
  engine `expectVersion` and selection (`stale_target`, nothing applied), runs through
  `executeLiveRequest` (64-id replay) as one `history: "separate"` batch (one ⌘Z), and Read-only
  refuses with `viewing` (server: `VIEWING_MODE`). Slide/shape creation steps and `renderPng` are
  `unsupported` (non-retryable, with the file-backed tools hint).
- **Server.** `work_live_edit` descriptions list the Slides operations; the `.pptx` authoring hint
  in `workDeliverable.ts` points at `work_live_edit` when the deck is open in the live studio
  (context budget unchanged; Code mode unaffected). New Slides end-to-end test in
  `WorkLiveEdit.test.ts`.
- **Test harness** (`apps/web/vite.config.ts`, already fork-modified): `officeVerifyPptx`
  (BetterOffice agents `openPptx` verify/outline + export-reopen in Node), `pointerMove` for canvas
  drags, pptx-react/pptx-i18n pre-bundled. `test/fixtures/pptx/makeDeck.ts` builds small real
  decks (master, blank layout, theme, text boxes, filled rectangles, per-run fonts).

## pptx-react 0.6.1 API notes and gaps (verified in Chromium)

- Async editor API: `version`, `readContent`, `findText`, `validateEdits`, `applyEdits`, `save`,
  `recoverySave`, `goToSlide`, `selectText`, `refreshProposals`, `handleAsync()` (document access:
  `propose`, `listProposals`, `acceptProposal`, `snapshot`, `layoutSlide`, …), `commands`.
  **No `renderPng`** on the API or the access object (only the `exportPng` command, which
  downloads), so the live `renderPng` operation is a structured `unsupported`.
- Selection, navigation and geometry come only from a plugin (`definePptxPlugin`):
  `selection-change` (slide + `slide`/`shape`/`text` target), `layout-change`,
  `navigation.goToSlide`/`selectShape`/`selectText`, `geometry.getShapeRect`.
- `applyEdits` with `history: "separate"` = one undo step (verified: text + fill undone by one ⌘Z).
  Steps that overlap the same text range in one batch are refused (`overlapping-steps`).
  Batches never create or remove slides or shapes; those go through proposals or `pptx_edit`.
- Session ids are `slide:<origin>:<sldId>` and `…:shape:<paint index>`; a new slide gets a random
  origin and sldId 0 until saved.
- No `remoteFonts` prop (unlike xlsx-react); `fonts` is required; `defaultFonts` loads the bundled
  Latin and CJK packs from the app's own origin.
- The engine's slide strip already has Add slide / Delete slide (labelled through the locked keys);
  the speaker-notes panel is always mounted (our Notes toggle hides it, keeping its text).
- Locked keys used: 34 of 37. `toolbarList` (no list command in 0.6.1) and `slideThumbnailAriaLabel`
  (the strip's thumbnails use the engine's single canvas label key) are locked and tested but not
  rendered (no dead buttons). `slideshowExitHint` is likewise unused (the engine's own slideshow
  shows `exitSlideshowAction`).

## Builder verification (local, 3de45e416e)

| Check                                                                                                                                                                                               | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Copy lock (`workCoworkW3Copy.test.ts`)                                                                                                                                                              | 7/7: 147 keys × 5 locales = 735 strings verbatim (29 common + 38 docs + 43 sheets + 37 slides), Undo only on the 2 live keys, 0 jargon                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |
| W3c unit (`studios/slidesStudio.test.ts`)                                                                                                                                                           | 15/15 (journal kinds incl. typing-is-not-format and stable ids, selection label, outline; live handler: bounded reads, selected-shape default, one batch, replay, all stale bindings, ambiguous/missing targets, structural/unknown/renderPng/Viewing refusals, proposals, navigation; flag/counter; seam; `workEditableOfficePath`)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                             |
| W3c Chromium (`WorkW3cSlides`, `WorkW3cSlidesFallback`)                                                                                                                                             | 13/13: offline (0 external; guard proven, also through the fallback path), worker + WASM + Noto JP + Latin from the local origin; typed Vietnamese and CJK text, ⌘B, a pointer drag, autosave, typed `text`/`format`/`layout` journal, `office_verify` reopen; selected-shape rewrite + fill as one transaction undone by one ⌘Z, stale path/base/version/selection, a person's edit first → `STALE_TARGET`, duplicate `requestId` applied once, `liveRequestIds` in the autosave, empty journal for live edits; proposals Accept / Reject; Read-only refuses; slide + shape restore on reopen; close-before-autosave saves the live edit; conflict draft + slide-by-slide See changes + Keep mine; level 2 duplicate/delete with confirmation; flag off → viewer; real-engine refusal, editor refusal (once per file), render crash → viewer + notice; recoverable error keeps the studio; Code mode → 0 mounts |
| Web unit regression (W3a/W3b/W3c studio, copy W2b/W3, seams, workPanel, version history, filePreviewMode, docxFileSync)                                                                             | 10 files, 108/108                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| Web Chromium regression (`CodeModeParity`, W1b, W2a, W2b, W2bUi, W3a ×2, W3b ×2, W3c ×2; Work build)                                                                                                | 11 files, 56/56                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| Server (fresh `TMPDIR`, Node 24.21: `WorkLiveEdit` incl. new Slides e2e, `WorkToolkit`, `WorkW2b`, `WorkPanelBroker`, `WorkFileWriter`, `McpToolExposure`, `AgentContextBudget`, `workDeliverable`) | 8 files, 65/65                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| S-4 `code-mode-gate.mjs`                                                                                                                                                                            | stock 204/204, fork 204/204, browser 4 (CodeModeParity now also asserts 0 Slides studio mounts with the flag on), 0 regressions, 0 allowlisted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Typecheck contracts + server + web                                                                                                                                                                  | 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| `vp lint --report-unused-disable-directives`                                                                                                                                                        | 0 errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                         |
| `license-gate.mjs` / its test                                                                                                                                                                       | pass (695 packages) / 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                        |
| `fork-surface.mjs --check` + `fork-check.mjs`                                                                                                                                                       | modified 387/387 (+0), added 469 (+11)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                           |

Size (production web build, Work): entry graph unchanged (4 chunks, 21.0 KB raw; no Slides or
pptx-react code). Slides-only lazy payload: `WorkBetterOfficeSlidesEditor` 91.9 KB raw / 28.8 KB
gzip, `WorkSlidesStudio` 5.5 / 2.6 KB, pptx-react + pptx-i18n + pptx session chunks ≈ 1.1 MB raw /
355 KB gzip in total for JS, plus the editor's `pptxSessionWorker` (345 KB) and two WebAssembly
assets the upstream viewer did not load: `pptx_wasm_lean_bg` 6.3 MB (2.4 MB gzip) and
`metafile_svg_wasm_bg` 295 KB. npm unpacked: +0.58 MB (pptx-react) + 0.54 MB (pptx-i18n). The DMG
delta (BO-7) is measured on the packaged build.

## Not done in this slice / follow-ups

- **BO-PROOF** on the packaged, signed Mac mini build (network off) is the activation gate; the
  Chromium tests prove BO-1..BO-3 in a browser only. Flag stays off.
- §6.3 level 1 acceptance with a real client deck reopened in PowerPoint (no repair prompt,
  master and layout untouched) needs the packaged build and PowerPoint; level 2 needs its
  pointer-edit and round-trip proofs before `work.slidesStudio.canvasEditing` is switched on.
- Live slide images wait for an engine `renderPng`; the file-backed render tools cover it today.
- Zoom is not restored on reopen (the engine reports a resolved zoom, not the person's choice).

## Single-pass review of 3de45e416e

The editor now reports a slide-only selection as well as a selected shape. Invalid explicit
targets, ambiguous names and empty searches refuse before mutation. Friendly text proposals
using slide and shape IDs resolve to the engine's story ranges. Structural batch aliases return
the same unsupported result as the native operation names.

The locked review action opens BetterOffice's own proposal panel and canvas preview. Its
decisions and the banner share the same ArtifactFileSync transaction and close promise. This
removes the asynchronous proposal-list check that could delay marking a manual edit dirty.
The engine has no separate object gesture switch or proposal-decision hook in 0.6.1. The
adapter cancels level-one object drags and slide reordering, hides the unconfirmed slide
deletion path and routes native review clicks by proposal ID. Recheck these DOM bindings
when updating the pinned engine.

The refusal boundary now loads with the seam so even a failed editor import is counted.
The editor and its engine remain lazy. The bundle figures above precede this change.
The Chromium test project initializes Vitest's dynamic import helper before the upstream
presentation worker's static dependencies. Production worker code is untouched.
With three Chromium workers, Vitest reused contexts and nine fallback assertions inherited
an earlier suite's blocked probe. The per-context route stays installed and starts a fresh
request log for each guarded test, so each assertion measures that test's traffic.

Focused verification before committing passed all 15 Slides Chromium tests, including a
real read-only viewer open under the offline guard, both levels of pointer editing, and
immediate tab closure after native preview acceptance. The manual save before acceptance
had no live ID. Reopening showed the accepted text and exactly one saved request ID with
no assistant entry in the journal. Both flags remain off pending the packaged proofs above.
