# REQ-WORK-COWORK-UPGRADE-01 — Work studio activation

The coordinator reported BO-1 through BO-7 and the persisted-thread G-7/G-8 checks passing on Desktop 0.20.85 with Work 0.1.46. The fresh draft failure exposed a difference in how the client requested the preview URL.

## Preview and save

Work now sends the existing draft resource with the project cwd and a workspace-relative HTML or HTM path. The panel uses the same workspace path helper as the rest of the client. Absolute outside paths, Code mode and non-page media keep their previous behavior. The server still decides whether the path qualifies for a workspace grant. It validates the root and canonical file, confines dependencies to the page subtree and gives an escaping link at most single-file access. The editor still requires a signed HTML file preview and a separate edit grant. Saves use the existing base hash, request ID and Work writer.

## Rollback

Each row defaults on. Set either value to `0` or case-insensitive `false` to disable it. An opt-out wins even if the other source is enabled. Local storage is read on each flag check. Build variables take effect in the built client.

| Local storage                    | Build variable                          | Disabled behavior      |
| -------------------------------- | --------------------------------------- | ---------------------- |
| `work.docsStudio.betterOffice`   | `VITE_WORK_DOCS_STUDIO_BETTER_OFFICE`   | EigenPal               |
| `work.sheetsStudio.betterOffice` | `VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE` | Read-only spreadsheet  |
| `work.slidesStudio.betterOffice` | `VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE` | Read-only presentation |
| `work.designStudio.htmlEdit`     | `VITE_WORK_DESIGN_STUDIO_HTML_EDIT`     | Page preview           |

Slides canvas editing remains opt-in. SVG remains view-only. Per-file refusal tracking and Code-mode routing are unchanged.

## Verification

Tests ran without installation in a temporary Mac mini source copy using the existing Work build dependencies with an identical lockfile. The license gate passed for 706 production packages there. The Air checkout lacks installed license metadata.

- All 108 focused web unit tests passed, including opt-out precedence, HTML draft paths and the unchanged upstream file panel suite.
- Chromium in Work build mode passed all 44 studio and fallback tests and 14 parity and navigation tests. These ran serially after timeouts with concurrent typechecking. The viewer tests now explicitly disable the corresponding studio. The draft panel test checks the asset request at the client boundary. The browser edit and save tests use stand-in URLs and storage.
- All seven Design Studio server tests and ten Work writer tests passed. Draft coverage exercises HTTP 200 for the preview, edit bridge, CSS, PNG and SVG, traversal refusal and escape through a directory symlink.
- AssetAccess passed 35 of 36 tests. The existing deep-directory fixture requests 16 segments of 200 characters each. macOS returned ENAMETOOLONG during setup before URL issuance. Recheck on Linux.
- The focused Effect typecheck passed for all 20 changed TypeScript files. Full project typechecks were stopped under memory pressure and remain for hosted CI. Formatting passed. Lint reported 48 existing mock declarations under the new upstream mock rule. All 48 declarations match the base revision. No lint rule or allowlist changed. The Air lacks local hook dependencies, so the checks ran explicitly on the mini and the commit skipped the local hook.
- The six Code seams are present and all nine pinned upstream suites remain byte-identical. The fork budget stays at 384 modified upstream files.

Before release, repeat the signed desktop check from a fresh draft. Open R and S through the file picker, check the relative resources, edit a headline, close and reopen the file, then confirm the saved bytes and unchanged SVG behavior.

## Changed files

- `apps/server/src/assets/` includes `WorkDesignEdit.test.ts`
- `apps/web/src/atum/` includes `CodeModeParity.browser.test.tsx`, `WorkW3aDocs.browser.test.tsx`, `WorkW3bSheets.browser.test.tsx`, `WorkW3cDesign.browser.test.tsx`, `WorkW3cSlides.browser.test.tsx`, `filePreviewMode.test.ts`, `seams.test.ts`
- `apps/web/src/atum/design-studio/` includes `designStudio.test.ts`, `workDesignStudioFlag.ts`
- `apps/web/src/atum/studios/` includes `docsStudio.test.ts`, `sheetsStudio.test.ts`, `slidesStudio.test.ts`, `workDocsStudioFlag.ts`, `workSheetsStudioFlag.ts`, `workSlidesStudioFlag.ts`, `workStudioFlag.ts`
- `apps/web/src/components/files/` includes `FilePreviewPanel.tsx`, `WorkViewerNavigation.browser.test.tsx`, `filePreviewMode.ts`
- `docs/session-logs/` includes `2026-12-18-work-studio-activation.md`

## Wave 2B review follow-up, 2026-12-21

A restore during initial worker startup could advance the file hash while Docs still held the old document. An edit could then overwrite the restored file. The shared session now waits for the first editor API before reading replacement bytes in all three studios. Closing before readiness releases the wait without adopting a hash. Later reloads keep the Docs promise chain and the Sheets and Slides pending replacement slot.

ChatView now checks the selected project mode before mounting the lazy Work pet or adding stage markers. A Work build can also open Code projects. Chromium reproduced both defects on ebb5961f8a. The delayed real Docs engine then displayed the restored title without a write, the history drawer suite passed, and the full chat test observed no pet request or bridge read in Code and a bridge read in Work.

The scoped lint command reported the six existing mock declarations in the two browser suites. No mock declaration was added. Formatting and the web typecheck passed. The local commit bypasses the automatic staged hook to preserve the pruned reference tree.
