# 2026-12-14 — Work cowork W3a: Docs studio (BetterOffice editor, EigenPal fallback, live edits)

Owner request `REQ-WORK-COWORK-UPGRADE-01`, wave W3a (plan Rev 4 §6.1, §5.2, §5.4, §5.5, §6.4–§6.5).
Branch `feat/work-cowork-w3a-docs-1214` from `origin/feat/work-runtime-0.1.16` (`429f31a6cf`).
Local commit only: not pushed, no PR, no CI.

## State: built, flag off (not live for users)

`work.docsStudio.betterOffice` defaults to **off** until BO-PROOF passes on the packaged, signed
Mac mini build. With the flag off, `.docx` opens in the EigenPal `WorkDocxEditor` exactly as before
(the seam mounts the same lazy component with the same props). Turn it on per machine with
`localStorage["work.docsStudio.betterOffice"] = "1"`, or for a build with
`VITE_WORK_DOCS_STUDIO_BETTER_OFFICE=1`.

## What changed

- **Dependency.** `@betteroffice/docx-react@0.6.1` (exact, matching `@betteroffice/docx@0.6.1`).
  New transitive packages: `@betteroffice/docx-i18n@0.6.1` (Apache-2.0), `sonner@2.0.8` (MIT);
  `@radix-ui/react-select` and `clsx` were already installed. docx-react bundles Lucide (ISC) and
  Feather (MIT) icon paths; all recorded in `NOTICE`. EigenPal (`@docx-editor.dev/core`, `/react`
  2.41.1) is untouched and still ships.
- **Licence gate (plan 6.5).** `scripts/atum-work/license-gate.mjs` (+ test) refuses AGPL, GPL (not
  LGPL), SSPL, BUSL, NOASSERTION and unknown licences across the web and server production
  dependencies (691 packages). JSZip `(MIT OR GPL-3.0-or-later)` passes only through the written
  MIT election; three proprietary upstream provider SDKs (Claude Agent SDK, Cursor SDK and its
  binary) are listed as reviewed exceptions with reasons. `third-party-licenses.config.json` needed
  no change: the generator picks the three new packages up from their own licence files.
- **Studio mount (S-1 only).** `seams.ts` `filePreviewRenderer` mounts the lazy
  `atum/studios/WorkDocsStudio.tsx` in Work mode when the flag is on; Code mode still returns `null`
  (upstream `WordDocument.tsx`). No upstream file gained a change it did not already carry.
- **`WorkDocsStudio`** routes a file to the studio editor; if that editor refuses the file
  (`onError` without `recoverable`, or the bytes cannot load) the file opens in the EigenPal
  editor with the calm locked notice ("Opened in the backup Word editor", badge, tracked-changes
  note, Dismiss), the local fallback counter (`work.docsStudio.fallbackCount`) counts the file once,
  and it stays on the backup editor for the session. Only when the backup editor also fails does
  the read-only viewer show, with the locked read-only notice.
- **`WorkBetterOfficeDocsEditor`** (its own lazy chunk; engine in its Web Worker):
  - `configureFontCdn({ baseUrl: false })` runs when the chunk evaluates, before the first mount;
    measurement fonts come from the fork's `wordFonts()` provider (bundled Latin, intl and CJK packs).
  - Toolbar composed from BetterOffice's command parts (`EditorToolbar.Toolbar`, `ToolbarGroup`,
    `ToolbarCommand`) under a `DocxCommandProvider` whose store records formatting commands for the
    journal. Atum chrome: Editing / Suggesting / Viewing switcher (persisted as the file view's
    `mode`), save status (Saved / Saving… / Unsaved changes / Couldn’t save + Retry save), Add
    comment composer, Comments toggle with count, tracked-changes review bar (pending count,
    previous / next, Accept, Reject, Accept all / Reject all with confirmations, "All suggestions
    reviewed"), and the live-undo hint. All strings are the locked W3 copy.
  - **File sync:** `ArtifactFileSync` directly — `document-change` → `edited()`, `save()` → bytes,
    autosave through `projects.writeFile` with `expectedSha256`, `requestId` and `liveRequestIds`;
    typed `flush()` answers broker flushes; `work-panel-renamed` re-binds the broker and restore
    registrations without a reload; version history, restore banner, the 3-way conflict dialog and
    the hold notice work as for the EigenPal editor (same registrations and `WorkConflictResolver`).
  - **Awareness (5.2):** the `selection-settle` plugin event reports
    `paragraph <paraId>: <first 200 characters>` as the panel selection. Each saved manual edit
    queues typed journal entries (`text` with a paragraph diff, `format` with the properties, else
    `opaque`) through the new `queueWorkUserEdits` in `workPanel.ts`, which the W1b controller sends
    as `patch.userEdits` (re-queued if the report is not recorded). Live edits are the assistant's
    and never enter the journal.
  - **Live edits (5.5):** `studios/docsLiveEdits.ts` answers broker `live_edit` requests:
    `readParagraphs`/`readContent`, `findText`, `validateEdits`, `applyEdits`, `proposeChanges`,
    `selectText`, `highlight`. Path, loaded hash, editor version and (when given) selection are
    checked first; any mismatch, or the engine's `stale-version`, answers `stale_target` and
    records `not_applied`. Mutations run through `executeLiveRequest` (64-id replay memory, one
    `editorInstanceId` per load) and `applyEdits({ history: "separate", source: "agent" })`, so one
    verified edit is one `Cmd+Z`. In Suggesting mode edit steps get a `suggest` stamp; proposals use
    the engine's own proposals on session paragraph anchors and are reviewed in the bar; Viewing
    mode refuses direct edits. `workPanelTransport.ts` routes `live_edit` to an editor that has a
    `liveEdit` handler and reports its `editorVersion`; the EigenPal editor still answers
    `file_backed_editor` and its broker report is unchanged.
- **Smoke fix.** `scripts/atum-work/smoke.mjs` sends the Settings RPC with request id `"1"`
  (Effect 4.2 answers numeric-string ids only), fixing "Settings RPC timed out" on v0.1.15.
- **Test commands** (`apps/web/vite.config.ts`, already a fork-modified file):
  `blockExternalNetwork` / `externalNetworkRequests` / `localNetworkRequests` (Playwright context
  routing, workers included) and `officeVerifyDocx` (BetterOffice's `openDocx().verify()`, the
  engine behind `office_verify`, run in Node on bytes the browser saved).

## Verification (local, this commit)

| Check                                                                                                                   | Result                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                  |
| ----------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| W3a copy lock                                                                                                           | 7/7: 67 keys x 5 locales = 335 strings verbatim, 29 common + 38 docs, Undo only on the 2 live keys, 0 jargon, placeholders/NFC/voice                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    |
| W3a unit (`studios/docsStudio.test.ts`)                                                                                 | 12/12                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| W3a Chromium (`WorkW3aDocs`, `WorkW3aDocsFallback`)                                                                     | 7/7: Vietnamese + CJK open offline, type, bold via toolbar, autosave, journal `text` + `format`, `office_verify` reopened + structure ok; 0 external requests (guard proven live), worker, WASM, Noto JP/SC and Latin packs from the local origin; selection-settle; stale version/path/base/selection/engine version; live `applyEdits` applied once (replay deduplicated), `liveRequestIds` in the autosave, one `Cmd+Z` undoes it; proposals Accept / Reject / Accept all; comment; Viewing refuses; flag-off keeps EigenPal; fallback to EigenPal (not viewer) with notice and counter; recoverable error stays; both fail → viewer |
| Web regression set (13 files incl. W3a, W2bUi, W2b, W2a, W1b, WorkDocxEditor, docxFileSync, workPanel, seams, W2b copy) | 96/96                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| Server (`WorkW2b`, `WorkFileWriter`, `WorkPanelBroker`, `WorkToolkit`)                                                  | 34/34                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |
| S-4 `code-mode-gate.mjs`                                                                                                | stock 204/204, fork 204/204, browser 4 (CodeModeParity now also asserts 0 studio mounts with the flag on), 0 regressions, 0 allowlisted                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                 |
| Typecheck contracts + server + web                                                                                      | 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                     |
| `vp lint --report-unused-disable-directives`                                                                            | 0 errors                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                |
| `license-gate.mjs` / its test                                                                                           | pass (691 packages) / 3/3                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| `fork-surface.mjs --check`                                                                                              | modified 387/387 (+0)                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                   |

Size: the studio is lazy. Production web build: `WorkBetterOfficeDocsEditor` 414.6 KB raw /
126.7 KB gzip, two docx-react shared chunks 338.7 KB + 540.4 KB raw (105.8 + 161.5 KB gzip), CSS
49.6 KB / 9.3 KB gzip, router 8.8 KB; none in the entry bundle. npm unpacked: +3.2 MB
(docx-react 1.5 MB, docx-i18n 1.5 MB, sonner 0.2 MB). BO-7 (compressed DMG delta) is measured on
the packaged build, not here.

## Not done in this slice / follow-ups

- **BO-PROOF** (BO-1..BO-7 on the packaged, signed, notarised Mac mini build, network off) is not
  run here; the Chromium test proves BO-1..BO-3 in a browser only. The flag stays off until then.
- **Agent entry point for live edits.** Added in the subsequent bridge commit `5b28983fc1`.
  The Work-only tool carries a numeric sync version separately from the engine version in its
  payload. Unresolved outcomes hold the path until reconciliation, including on duplicate calls.
- The person's own comments are saved without an author name (none is known to the client).
- EigenPal removal stays behind its own gate (superset proof + one release with fallback count 0).

## Single-pass review and fixes

Chromium reproduced an acknowledged edit disappearing when the tab closed before autosave.
The native editor now has its own React root so the sync controller can drain pending input,
mutations and writes before releasing the worker. Reopening waits for that flush. If a conflict
or write failure prevents it, a serialized draft retains the original base, journal entries and
pending live ids in memory for the next mount. This protects tab changes within the running app.
The draft is not crash recovery.

The broker now requires the sending connection even with only one editor open. Disconnect removes
presence but preserves the turn binding. New user turns and steering messages without panel context
clear old bindings. The editor reports its incremented version, checks the target again after
asynchronous work, and treats an ambiguous worker failure as unknown. Saves cannot capture a later
mutation without its live id. Render failures use the same backup path as load failures.

Focused verification covered the 13 server suites (120 tests), the studio and file-sync unit tests,
and both Chromium suites. Regressions exercise immediate close, conflict recovery, version reporting,
mode changes, worker failure, overlap with autosave, stale validation and hold precedence over replay.
Use a fresh TMPDIR and a Node build with the required SQLite API (verified with 24.21.0).
Packaged BO-PROOF remains the activation gate.
