# 2026-12-14 — Work cowork W3c-Design: HTML design studio (OpenDesign graft G-1..G-8)

Owner request `REQ-WORK-COWORK-UPGRADE-01`, wave W3c, second PR (plan Rev 4 §6.3 G-1..G-8, §5.2,
§5.4, §5.5). Branch `feat/work-cowork-w3c-design-1214` from `origin/feat/work-runtime-0.1.16`
(`725754e82f`). Local commit only: not pushed, no PR, no CI.

## State: built, flag off (BUILT-NOT-LIVE)

`work.designStudio.htmlEdit` defaults to **off**. With it off, `.html` opens in upstream's page
preview exactly as before (the seam returns `null`). Turn it on per machine with
`localStorage["work.designStudio.htmlEdit"] = "1"`, or for a build with
`VITE_WORK_DESIGN_STUDIO_HTML_EDIT=1`. Code mode never mounts it, flag or not. Activation gate
(G-7): fixture S imported, edited, closed/reopened, relaunched and settled through
`work_deliverable_save` in a **packaged** Mac mini build, landing in Drive. The Chromium tests
below prove the same path with Desktop's own markup gate, not the packaged app.

## What changed

- **G-1 vendoring.** `apps/web/src/atum/design-studio/vendor/open-design/` holds OpenDesign's
  `apps/web/src/edit-mode/{bridge,source-patches,types}.ts` and `LICENSE`, byte for byte, from
  `nexu-io/open-design` tag `open-design-v0.27.3` (`2fadcd53cdd628e4e5f771f31a7298c15a288658`,
  Apache-2.0), with per-file SHA-256 in `provenance.json`. `scripts/atum-work/open-design-kit.mjs`
  (`--check`, `--write-bridge`, `--sync`) verifies the pin, digests and that the vendor dir holds
  nothing else, and generates `packages/shared/src/workDesignBridge.generated.ts`
  (`buildManualEditBridge(true)` + `buildManualEditBridgeStyle()` output) so the server never
  imports web code. fmt/lint ignore the vendor dir and the generated file. No templates or brand
  systems were imported.
- **Licences.** `NOTICE` item 6. `license-gate.mjs` now also gates vendored source through its
  provenance (allowed licence, named in NOTICE, carried by the web licence manifest). Upstream's
  `third-party-licenses.config.json` is **not** modified (fork-surface ratchet); the web build reads
  the fork-owned `third-party-licenses.atum.config.json` = upstream's entries + `ATUM_CUSTOM_NOTICES`
  (`license-gate.mjs --write-config`; the gate fails while it is stale). This deviates from the brief's
  "add to third-party-licenses.config.json" to keep `modified 387/387 (+0)`.
- **G-2/G-4 server (`apps/server/src/assets/WorkDesignEdit.ts`, `http.ts` asset route).** The frame
  still loads the signed URL (`src`, sandbox, no `srcdoc`). `file-edit` is the same URL plus
  `atum-render=file-edit&atum-edit-grant=<sig>`, where the grant is the asset signer's HMAC over
  `atum-file-edit:<token>:<entry path>` (like the MCP app document proof), minted by the new
  `work.design.editGrant` RPC (filesystem read scope), which also returns the exact bytes and
  `sourceSha256`. The response is the file's bytes, stamped, with the relay + bridge style + bridge
  injected after `<head>`, `Cache-Control: no-store`, and
  `sandbox allow-scripts allow-forms allow-popups allow-downloads; script-src 'nonce-<per response>';
  object-src 'none'; base-uri 'none'` (opaque origin kept, no `allow-same-origin`). The preview policy
  and response are unchanged. Forged/missing/cross-token grants answer 404, never the preview.
- **G-5 stamps and binding (`packages/shared/src/workDesignEdit.ts`).** One parse5 (8.0.1, now a
  `@t3tools/shared` dependency) pass inserts `data-od-source-path="path-i-j…"` (body element paths,
  the vendored patcher's own scheme) as the **first** attribute of each start tag; every other byte
  is unchanged. A nonce'd relay runs before the bridge, replaces `window.parent` (a [Replaceable]
  property) and adds `sourceSha256` to every message the bridge posts.
- **G-5/G-6 host adapter (`design-studio/designEdit.logic.ts`).** Allow-list: `set-text`,
  `set-style` (vendored style props, no `url(`/escapes/`;`), five named attributes, `set-image` only
  for an image file inside the page's folder under the same grant, `set-link` only `http`, `https`,
  `mailto` or relative; `set-full-source`, `set-outer-html`, `remove-element`, `set-token` refused;
  16 KiB bound. Stamps applied in memory (DOMParser), target must resolve statically
  (`readManualEditOuterHtml`, else the runtime-element copy), the vendored `applyManualEditPatch`
  runs, stamps are stripped, then the audit rejects any runtime override element/style, extra
  `<script>`, new `on*` attribute, new external address (other than a link's requested `href`) or
  surviving stamp, leaving the file untouched. Fragments are refused (the patcher would drop their
  head content).
- **G-7 settlement shape.** Desktop's gate parses HTML as XML (`<meta … />`). A source already in
  that shape is written back with a small XML-compatible HTML serializer (void elements
  self-close, raw text kept) instead of the patcher's HTML serialization; anything else keeps the
  patcher's output. Fixture S stays `ready 1200x1600` after edits; a second no-op edit is detected
  before writing and changes zero bytes.
- **Studio (`design-studio/WorkDesignStudio.tsx`, `DesignInspector.tsx`).** Preview shows upstream's
  frame untouched; Edit loads the `file-edit` frame through `BrowserDocumentFrame` (new
  `onShownFrameMessage` hook). Messages are accepted only in edit mode, from the shown frame's
  window, with the held `sourceSha256` (else dropped and the frame reloads once per revision); a
  frame edit needs the frame focused, an inspector edit a focused window. Writes go through
  `ArtifactFileSync` (`expectedSha256` = the frame's revision), with 3-way conflict UI, typed
  journal entries (`text`, `format`, `layout` for transform/size), undo/redo as hash-bound file
  writes, the selection report `<tag> path-…: <≤1 KiB outerHTML>`, assistant edits as file
  replacements with "Restore previous version", linked-assets note, HTML deck slide rail, and
  assistant `htmlElement` highlights. Registered with the broker as a file-backed editor (no live
  edits; the agent replaces the file).
- **Seams.** `filePreviewRenderer` mounts the lazy studio for `.html`/`.htm` in Work mode with the
  flag (`.svg` never: G-8); `workEditableOfficePath` returns `.html` only with the flag;
  `FilePreviewPanel`'s `WorkspaceBrowserPreview` calls the seam with the preview URL.
- **Copy.** All 51 `work.cowork.w3.design.*` keys (255 strings) added verbatim; the lock test now
  covers 198 keys / 990 strings byte for byte (NFC). 41 are rendered; `svgViewOnly*` (3) and
  `export*` (7) are locked and tested but not rendered (no SVG notice or export in this slice).

## Verification (local, Node 24.21 for server suites)

| Check                                                                                                                                                             | Result                                                                                                                                                                                                                                                                                                                                      |
| ----------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `open-design-kit.mjs --check`                                                                                                                                     | 4 files from open-design-v0.27.3 (2fadcd53cdd6), generated bridge current                                                                                                                                                                                                                                                                   |
| `license-gate.mjs` / script tests                                                                                                                                 | pass, 695 packages + vendored OpenDesign Apache-2.0 / kit + gate 8/8                                                                                                                                                                                                                                                                        |
| Server (`WorkDesignEdit` new 5, `http`, `AssetAccess`, `RpcAuthorization`, Work toolkit/live-edit/W2b, broker, writer, MCP exposure, context budget, deliverable) | 12 files, 154/154                                                                                                                                                                                                                                                                                                                           |
| `ws.test.ts` / contracts / shared `workDesignEdit`                                                                                                                | 56/56 / 25 files 138/138 / 3/3                                                                                                                                                                                                                                                                                                              |
| W3 copy lock                                                                                                                                                      | 7/7: 198 keys × 5 = 990 strings                                                                                                                                                                                                                                                                                                             |
| Web unit (design studio + W3a/b/c, copy, seams, workPanel, history, filePreviewMode, docxFileSync, FilePreviewPanel)                                              | 12 files, 127/127                                                                                                                                                                                                                                                                                                                           |
| Chromium design (`designEdit` 13, `WorkW3cDesign` 4)                                                                                                              | 17/17                                                                                                                                                                                                                                                                                                                                       |
| Chromium regression, Work build (design ×2, `CodeModeParity`, W1b, W2a, W2b, W2bUi, W3a ×2, W3b ×2, W3c Slides ×2, `BrowserDocumentFrame`, `FilePreviewPanel`)    | 15 files, 94/99. Two `WorkW3aDocs` tests timed out at 15 s under the 15-file parallel load and pass when run on their own. Three `FilePreviewPanel` tests (Markdown task saves ×2, HTML refresh) fail identically on the untouched base `725754e82f` under `VITE_ATUM_WORK_BUILD=1` (pre-existing; all 18 pass in the stock build here too) |
| S-4 `code-mode-gate.mjs`                                                                                                                                          | stock 204/204, fork 204/204, browser 5 (`CodeModeParity` now also asserts 0 design-studio mounts for `.html` in Code mode with the flag on, and 1 in Work mode), 0 regressions, 0 allowlisted                                                                                                                                               |
| Typecheck contracts + server + web / `vp lint --report-unused-disable-directives`                                                                                 | 3/3 / 0 errors                                                                                                                                                                                                                                                                                                                              |
| `fork-surface.mjs --check`                                                                                                                                        | modified 387/387 (+0), added 499 (+30)                                                                                                                                                                                                                                                                                                      |

Chromium (`WorkW3cDesign`): preview runs the page script and loads `style.css` + `img/stall.png`;
a page-script-forged edit in preview and a foreign-window message in edit change nothing; in edit
the page script does not run, the bridge does, stamps match, the same colour and image render
(G-3); headline typed in the page, colour and image from the inspector (an external image is
refused with the locked copy); undo/redo; zero `data-od-*` on disk; journal `text, format, format`;
reopen shows the edits; Desktop's gate reports R `invalid` without touching the file and S
`ready 1200x1600` after headline/colour/spacing edits, before and after reopen; no-op edit writes
nothing; a frame showing another revision is dropped without a write; 0 external requests.

## Not done / follow-ups

- Packaged Mac mini proof of fixture S through `work_deliverable_save` (activation gate; flag off).
- "Relaunch" is a fresh mount over the same file in the browser tests, not an app relaunch.
- Export (HTML deck → `.pptx`, PDF) and the SVG view-only notice are not built; their keys are
  locked. SVG manual editing stays off until its XML-preserving proof (G-8).
- Drag-to-move works through the bridge's `od-edit-drag-commit` (→ `layout` entry) but has no
  pointer-drag Chromium test yet.
- The test-only copy of Desktop's gate (`apps/web/test/fixtures/design/desktop-work-design-gate.py`,
  provenance beside it) must be re-copied when Desktop's gate changes.

## Local review and recovery fixes above e71c61a6ea

- Compared all four files directly with upstream commit `2fadcd53cdd628e4e5f771f31a7298c15a288658`. Both the kit and license checks now verify the pinned digests independently of regenerated provenance. The vendor directory and generated bridge are unchanged.
- Reproduced a failed write followed by a successful Retry save leaving Undo disabled. The studio now completes history and revision changes from the clean notification of the existing `ArtifactFileSync`. It keeps one pending edit together with its journal, blocks further edits until resolution and discards that journal when taking the newer file. Reopening waits for the prior close and recovers unresolved edits using the same in-memory approach as the Docs studio. This does not persist drafts through a process exit.
- A different file or thread gets a distinct studio. A disk replacement clears the selection and history. After a local save, the inspector reads fresh fields for the selected element from the new frame. The selection excerpt is taken from source and truncated on a UTF-8 boundary.
- Edit mode limits styles, images, media and fonts to local resources or permitted inline data. Preview retains its existing policy. The adapter counts UTF-8 bytes, checks template contents and existing script markup, and declines output with residual OpenDesign attributes.
- Before commit, the kit and license script tests passed 9/9 and the Design Studio Chromium suites passed 20/20. Coverage includes retry and undo, replacement, discarded journal entries, switching away from an unresolved conflict, keeping the draft on reopen and editing with a remote image reference while the request log stays local. Focused lint and web typecheck passed. These are functional checks, not an independent adversarial assessment.
- The default flag remains off. The packaged relaunch, settlement and Drive proof above remains the activation gate. Local handoff only.
