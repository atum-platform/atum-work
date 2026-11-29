# Work doc mode: hand-editable .docx (2026-11-29)

Owner, on Work 0.1.23: "the document is not actually hand-editable, I can't click and type on it".
The coordinator approved the graft recommended in the research note
(`_research/work-doc-mode-1129.md` and `-editors.md`, outside this repo). Stacked on
`fix/work-doc-mode-1129` (17168a4e0, the single-header quick fixes).

## What changed

- **Editor graft.** Work opens a workspace `.docx` in the EigenPal editor
  (`@docx-editor.dev/react` + `/core`, Apache-2.0, pinned exactly to 2.41.1, used unmodified). It
  edits the file's real bytes and keeps OOXML it does not model on save. Only `react`, `core` and
  `i18n` are used; `pro`, `editor-api`, `docx-to-pdf` and `telemetry` (evaluation-licensed) are not
  installed or imported. No SuperDoc, ONLYOFFICE or other AGPL/GPL code was read or copied.
- **Lazy, with the old viewer as fallback.** `WorkDocxEditor` loads through `lazy()` from
  `WorkspaceDocumentPreview` only when `workEditableDocxPath` allows it: Work mode, a workspace (not
  host) `.docx`, filesystem write scope, and a server that advertises `binaryFileWrites`. A failed
  chunk (error boundary), an unreadable file or a refused open (`useOpenFailure`) shows the existing
  read-only Open XML viewer. Code mode, spreadsheets and slides are unchanged.
- **Binary writes with a stale-write check.** `projects.writeFile` takes optional
  `encoding: "base64"` and `expectedSha256`. The server hashes the file on disk and refuses with
  `failure: "stale_file"` (`WorkspaceStaleFileError`) when it no longer matches, so a user's save never
  overwrites a newer agent edit. New capability `binaryFileWrites`: an older server would ignore the
  new keys and write the base64 text into the document, so clients send binary writes only when the
  server says it understands them.
- **Autosave and agent edits.** `DocxFileSync` (framework-free, unit-tested) runs a debounced
  (800 ms), single-flight autosave against the hash of the bytes the editor started from. When the
  file's revision moves, it re-reads the bytes: our own save matches the base and is ignored, a
  clean editor reloads, and unsaved edits get one bar, "This file changed while you were editing
  it." with **Reload** / **Keep mine**. A stale save lands in the same choice. Pending edits flush
  when the panel closes.
- No new settings or toggles. The single header from 17168a4e0 stays; the editor adds its
  formatting toolbar under it (no title bar, menu or rulers).
- Licence notices: `@nodable/entities@3.1.0` (MIT, a new transitive dependency without a notice
  file) gets a generated notice in `third-party-licenses.config.json`, like 2.1.1 before it.
- i18n: three new strings in all ten web locales.

## Decisions

- **Content hash, not mtime.** The precondition is SHA-256 of the bytes, which survives clock
  skew and catches same-size rewrites; the client already has the bytes it loaded.
- **Hash on the client for our own saves.** The client hashes what it sent, so the revision our
  save produces is recognised without a new result field.
- **In-place write kept.** Binary writes reuse the text path's `O_NOFOLLOW` in-place write. The
  client never reconciles while its own save is in flight.
- **Toolbar kept.** Typing works without it, but bold/lists/undo are what a document editor is
  for; it is the editor's controls, not a second file header.

## Known limits / follow-ups

- Bundle: the lazy editor chunk is 5.74 MB JS (1.74 MB gzip) + 192 kB CSS (30 kB gzip), plus a
  42 kB shaper chunk and the 444 kB HarfBuzz wasm (fetched only with a fonts config, which Work
  does not pass). The main bundle is unchanged apart from the lazy-import reference. Desktop
  installers grow by about 6.4 MB uncompressed.
- Without a `fonts` configuration the editor estimates line breaks with a fixed-width measurer;
  glyphs paint in their real faces. `@docx-editor.dev/fonts` could improve pagination later.
- Fidelity is "structure, not bytes": charts, SmartArt and content controls survive on disk but
  cannot be seen or edited. Hyperlinks without a character style render unstyled in the editor.
- Edits made in the last 800 ms before closing the panel are flushed best effort; if that flush is
  stale, the choice cannot be shown and the agent's version wins.
- The editor chrome is English (its bundled catalogue); mapping Work's locale to
  `@docx-editor.dev/i18n` is a follow-up.
- "Open in Drive" in the header still waits for the open file to carry a deliverable identity.

## Verification

- Server: `WorkspaceFileSystem.test.ts` 34 pass (new: base64 bytes written exactly; a save against
  changed bytes is refused and leaves the agent's edit, then lands against the current hash).
- Web unit: `docxFileSync.test.ts` 9 pass (debounce, own-save ignored, clean reload, ask, Reload,
  Keep mine, stale save becomes the choice, flush, base64); `FilePreviewPanel.test.ts` adds the
  `workEditableDocxPath` rules (Work only, .docx only, write scope, capability required).
- Web browser: `WorkDocxEditor.browser.test.tsx` opens the python-docx fixture
  (`apps/web/test/fixtures/docx/`, regenerate with its script), clicks the heading, types, and checks
  the autosaved bytes keep headings, list styles, bold/italic, the table and the hyperlink, with the
  save made against the loaded hash; a non-zip file falls back to the viewer.
  `FilePreviewPanel.browser.test.tsx` still passes (18 browser tests in total).
- Contracts tests 210 pass. `vp fmt`, `vp lint` on changed files: clean. `effect-tsgo` for web,
  contracts and client-runtime: clean; server `src/` clean (errors only in `scripts/cli.ts` and
  `../../scripts/lib`, untouched here). `knip --include dependencies,unlisted --workspace apps/web`:
  clean. `vp build` for apps/web passes.
- Screenshots in `_research/work-doc-editor-1129/` (component harness in Chromium, not the full
  app): `before-*` the read-only viewer ignores a click and typing; `after-*` typing lands, then the
  reload-or-keep bar after a simulated agent rewrite, then Reload.
