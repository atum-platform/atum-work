# Work doc mode and start screen quick fixes (2026-11-29)

Owner feedback on the Work 0.1.23 test build:

- "Work: doc write mode has this ugly scrappy right panel screen? Also with another panel for file
  list or something opened by default in the beginning?"
- "Work init screen: We already have the chips, drop the Create drop down list."
- Follow-up: "since we're removing the Create drop down from Work init screen, we should move the
  Project or folder dropdown there in its place - inside the composer".

## What changed

- **Start screen.** The Create menu is gone; the Write / Design / Analyze numbers / Slides chips are
  the one way to start a file (`WorkSessionChips`). The project picker (`DraftHeroHeadline`, Work
  #13) now portals into the composer footer where Create sat (`workProjectPicker` slot in
  `ChatComposer`), instead of a row under the composer. Same picker, same `sm-pill` ghost button.
- **One document header.** A workspace document showed three rows: the panel's breadcrumb row, a
  second "File › name" row from `AttachmentFilePreview`, then "1 page · Fit to width". Now the panel's
  breadcrumb row is the only header and carries Save (`SaveFileAction`, extracted from
  `LargeFileActions`); `AttachmentFilePreview` takes `headerless` for this host. The page count floats
  over the pages as a small pill (`OpenXmlOfficeViewer`); spreadsheets keep their details row. This
  applies in Code mode too: the doubled header was upstream T3 behaviour, not a Work choice.
- **File list closed in Work.** `fileExplorerPreference` gives Work its own remembered choice
  (`atum.work.fileExplorerOpen`, closed by default); Code keeps `t3code.fileExplorerOpen` (open).
- The catalog key for the retired "File" label (`37cbd2ecc659a007`) is removed from all ten locales.

## Not changed, on purpose

- The document is still a read-only canvas render (upstream T3's OpenXML viewer, adapted from
  opencode). Hand editing needs an editor graft; the plan and licence review are in the research note
  (`_research/work-doc-mode-1129.md` outside this repo): EigenPal `@docx-editor.dev` (Apache-2.0),
  roughly 250-400 lines with save-back and agent-edit reload, waiting for the owner's go.
- "Open in Drive" exists only for finished run deliverables (`WorkDeliverableReceipt`). The starter
  file opened in the panel has no deliverable identity yet, so the header offers Open in (Finder) and
  Save; Drive placement belongs with the editor work.
- The breadcrumb root still reads the project name ("No project" for scratch sessions).

## Verification

- `vp fmt --check` and `vp lint` on the changed files; `effect-tsgo tsrs --noEmit` for apps/web.
- Browser and unit tests: `FilePreviewPanel` (unit + browser), `WorkSessionChips`, `WorkProjects`,
  `WorkProjectsScratch`, `AttachmentFilePreview` (+ office): all pass (217 tests). New assertions: one
  subheader and a Save button for workspace documents; no Create button; the project chip sits inside
  the composer footer, once; doc mode opens with the file list closed.
- Brand gate: `node scripts/atum-work/brand.mjs --check atum-work/brand.json` and the three brand
  tests pass. Agent context budget (`AgentContextBudget.test.ts`) passes on Node 24 (host Node 23.10
  lacks the node:sqlite APIs the server needs).
- i18n: the web catalog check shows no drift from this change. The base branch already drifts
  (35 Work-only strings missing from en.json, 4 stale), unchanged here.
- Screenshots (before/after) were captured outside the repo.
