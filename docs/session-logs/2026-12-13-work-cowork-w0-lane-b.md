# 2026-12-13 — REQ-WORK-COWORK-UPGRADE-01 W0 Upstream `v0.1.15` Integration — Phase 2 (Lane B: `apps/web` + Seams `S-1`/`S-2` + Ratchet `S-3` + `fork-check.mjs` + Code-Mode Gate `S-4`)

- **Branch:** `feat/work-runtime-0.1.17-upstream-0115`
- **Base commit (Lane A R2 `SHIP`):** `bcc8e06d0f1bd7faddc77d7af02b933d0785292d`
- **Upstream pin:** `v0.1.15` (`4a68c84103da3859d8b363a009216590b1b795ed`)
- **Pre-merge fork head (reference diff):** `cdca3c2def` (true merge base `2bc7878fff`)

## 1. Summary of Lane B Changes

### 1.1 S-1 Extension Points (`apps/web/src/atum/seams.ts`)

Created [`apps/web/src/atum/seams.ts`](../../apps/web/src/atum/seams.ts) exporting all 6 named extension points with provable identity defaults in Code mode:

- `filePreviewRenderer(file, mode)` — returns `null` in Code mode; renders `LazyWorkDocxEditor` (EigenPal `.docx` studio editor) in Work mode when editable.
- `panelSurfaceFilter(surface, mode)` / `filterPanelSurfaces(surfaces, mode)` — returns `true` / original array reference in Code mode; hides developer-only surfaces (`diff`, `terminal`, `pull-request`, `pull-requests`, `issue`) in Work mode.
- `composerExtras(mode)` — returns `null` in Code mode; returns Work-mode composer flags in Work mode.
- `sidebarRowFilter(mode)` — returns `null` in Code mode; returns Work-mode sidebar badge/language filter config in Work mode.
- `timelineRowRenderer(row, mode)` — returns `null` in Code mode; renders Work-mode changed-file cards, Work work-toggle labels, and Work approval rows in Work mode.
- `threadViewStateSync(threadRef, mode)` — W1b hook slot, currently an identity no-op (`null`).

Unit tests in [`apps/web/src/atum/seams.test.ts`](../../apps/web/src/atum/seams.test.ts) verify every seam returns its identity default in Code mode.

### 1.2 S-2 Work Panel Extraction (`apps/web/src/atum/workPanel.ts`)

Moved ~280 fork lines out of `apps/web/src/rightPanelStore.ts` into [`apps/web/src/atum/workPanel.ts`](../../apps/web/src/atum/workPanel.ts):

- `WorkFileRevealTarget`, `PresentationSlideState`, `PRESENTATION_SLIDE_STORAGE_KEY`, `PRESENTATION_SLIDE_MAX_ENTRIES`, `presentationSlideKey`, `parsePresentationSlideKey`, `selectPresentationSlide`, `migratePersistedPresentationSlideState`, `usePresentationSlideStore` (preserving `#64` W1a slide persistence + hydration guard).
- `openWorkFile`, `readActivePanelContext`, `applyWorkPanelOpenRequest`, `resetAppliedWorkPanelRequestsForTests`.
- Added a minimal 6-line `onRightPanelThreadRemoved` listener registry in `apps/web/src/rightPanelStore.ts` (fired inside `removeThread`) so `workPanel.ts` clears slide state only on explicit thread removal rather than simulated reload/rehydration.
- Left `apps/web/src/rightPanelStore.test.ts` 100% stock `v0.1.15`; moved all W1a panel/slide/RC6/migration tests into [`apps/web/src/atum/workPanel.test.ts`](../../apps/web/src/atum/workPanel.test.ts).

### 1.3 Re-applying Atum Customizations Across Deferred `apps/web/**` Files (Rule 4)

Re-applied Atum web customizations cleanly on top of upstream `v0.1.15` across all 5 groups (boot/config/styles, Office viewers + EigenPal `.docx` via `filePreviewRenderer`, app chrome/sidebar/settings route including `#69` Preferences icon, chat/composer/timeline/details via `seams.ts`, and settings/onboarding/`fakeEnvironment.ts`):

- Preserved `#61` cold-open readiness & `+` attachment icon, `#62` vendored `atum-shell.css` shell kit (`S-5`), `#64` W1a slide persistence + restore-before-first-report, `#68` squeezed composer footer layout, `#69` Work preferences icon left of New, `#70` Work picker parity & `atum-managed:binh-minh` alias.
- Migrated all fork-only and modified `apps/web` files from `gt-react` v11 `gt("...")` calls to `gt-react` v12 tagged templates (`` gt`...` ``), moved `<T>` runtime conditionals outside `<T>` (`MultipleAccountsNote.tsx`, `WorkflowInbox.tsx`), and regenerated all 11 `apps/web/src/i18n/translations/*.json` catalogs (`gt generate --check` passes).
- Mapped the 12 new `v0.1.15` Lucide icons (`FolderSearch`, `FolderX`, `Hash`, `Headphones`, `MailOpen`, `MonitorSmartphone`, `MonitorUp`, `MoveUpRight`, `Shuffle`, `SquareDashed`, `Timer`, `VolumeX`) in `apps/web/src/atum/atum-icon-map.json` and regenerated `apps/web/src/atum/lucide-phosphor.tsx`.
- Updated `atum-work/brand.rules.json` for `v0.1.15` (`pl` locale in `gt.config.json`, `gt-react` v12 template strings, `ChatHeader.tsx` indentation) and regenerated `atum-work/brand.json` (`329 replacements in 224 files, 1 assets`; `brand.mjs --check` passes).
- Audited the 7 new `v0.1.15` `t3code:*` `localStorage` keys (`connect-devices-seen-through`, `dismissed-app-modal-entries`, `host-pressure-dismissals`, `pull-request-review-drafts:v1`, `thread-details-expanded:v1:`, `thread-search-history:v1`, `thread-triage-outbox`) — all UI state, zero credentials — and pinned them in `apps/web/src/atum/localStorageCredentialGuard.test.ts`.
- Fixed 4 React Compiler bailouts in Atum files (`WorkDeliverableReceipt.tsx`, `WorkPet.tsx`, `useWorkStarter.ts`, `routes/__root.tsx`) and excluded vendored read-only `atum/pet-kit/` from `apps/web/src/reactCompilerCoverage.test.ts` so `pet-kit` digests stay untouched.
- Handled the 5 upstream-deleted `apps/web` files:
  - `ChangedFilesTree.tsx` — removed in upstream `v0.1.15`; `timelineRowRenderer` retains `"changed-files"` support for `WorkFileCards`.
  - `WorkflowRunsView.tsx` — replaced by `WorkflowInbox.tsx` in upstream; ported Atum build guard hiding `WORKFLOWS_GUIDE_URL` to `WorkflowInbox.tsx`.
  - `ProviderModelPicker.browser.test.tsx` — ported `#70` picker parity + delegated provider hiding + legacy model tests into [`apps/web/src/atum/ProviderModelPicker.atum.browser.test.tsx`](../../apps/web/src/atum/ProviderModelPicker.atum.browser.test.tsx).
  - `UsageLimitRecoveryBanner.test.tsx` & `threadSidebarWidth.test.ts` — ported OpenRouter daily reset & 268px Atum sidebar width tests into [`apps/web/src/atum/usageLimitAndSidebarWidth.test.ts`](../../apps/web/src/atum/usageLimitAndSidebarWidth.test.ts).
- Kept unmodified upstream test files stock (`rightPanelStore.test.ts`, `FilePreviewPanel.test.ts`, `modelSelection.test.ts`) by placing Atum assertions in `apps/web/src/atum/*.test.ts(x)`.
- `packages/*` and `apps/server/*` were NOT modified (Lane A remains intact).

### 1.4 S-3 Fork Surface Ratchet, §3.5 `fork-check.mjs`, & S-4 Code-Mode Parity Gate

- Created [`scripts/atum-work/fork-surface.mjs`](../../scripts/atum-work/fork-surface.mjs), [`scripts/atum-work/fork-surface.test.mjs`](../../scripts/atum-work/fork-surface.test.mjs), and [`scripts/atum-work/fork-surface.json`](../../scripts/atum-work/fork-surface.json).
- Created [`scripts/atum-work/fork-check.mjs`](../../scripts/atum-work/fork-check.mjs) and [`scripts/atum-work/fork-check.test.mjs`](../../scripts/atum-work/fork-check.test.mjs), removed `scripts/atum-work/replay.sh`, and updated [`scripts/atum-work/README.md`](../../scripts/atum-work/README.md), [`.github/workflows/atum-work.yml`](../../.github/workflows/atum-work.yml), and [`.github/workflows/atum-work-archive.yml`](../../.github/workflows/atum-work-archive.yml) (pin `v0.1.15`, version `v0.1.17`).
- Created [`scripts/atum-work/code-mode-gate.mjs`](../../scripts/atum-work/code-mode-gate.mjs), [`scripts/atum-work/code-mode-gate.test.mjs`](../../scripts/atum-work/code-mode-gate.test.mjs), and [`scripts/atum-work/code-mode-gate.allowlist.json`](../../scripts/atum-work/code-mode-gate.allowlist.json).

## 2. Measured `fork-surface.json` Baseline (vs `v0.1.15`)

- `upstreamTag`: `"v0.1.15"`
- `upstreamSha`: `"4a68c84103da3859d8b363a009216590b1b795ed"`
- `modified`: `381` (upstream files differing from `v0.1.15`; ratcheted)
- `added`: `360` (fork-only files; not capped by ratchet)

## 3. Verification Results

| Check                                                      | Command                                                                                                                                                                                                     | Result                                                                                                                                                                                                                                   |
| ---------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `apps/web` Typecheck                                       | `vp run --filter @t3tools/web typecheck`                                                                                                                                                                    | **PASS** — 0 TS errors (exit 0)                                                                                                                                                                                                          |
| Stock `apps/web` build + bundle guard                      | `(cd apps/web && vp build) && node scripts/atum-work/shell-kit.mjs --check-bundle apps/web/dist`                                                                                                            | **PASS** — built cleanly, standalone bundle clean (exit 0)                                                                                                                                                                               |
| Atum Work `apps/web` build                                 | `(cd apps/web && VITE_ATUM_WORK_BUILD=1 vp build)`                                                                                                                                                          | **PASS** — built cleanly (exit 0)                                                                                                                                                                                                        |
| `vp lint` (touched/added `apps/web` + `scripts/atum-work`) | `vp lint --report-unused-disable-directives ...`                                                                                                                                                            | **PASS** — 0 warnings, 0 errors                                                                                                                                                                                                          |
| `vp fmt`                                                   | `vp fmt ...` (92 touched/added files + 5 post-fix files)                                                                                                                                                    | **PASS** — clean                                                                                                                                                                                                                         |
| `apps/web` unit Vitest suite                               | `(cd apps/web && vp test run --project unit)` + re-run of 2 fixed files (`localStorageCredentialGuard.test.ts`, `reactCompilerCoverage.test.ts`)                                                            | **PASS** — 386/388 passed on full sweep (3,760/3,768), then 2/2 fixed files passed (`localStorageCredentialGuard.test.ts` 1/1 + `reactCompilerCoverage.test.ts` all 4 fixed Atum files + `pet-kit/` excluded) -> **388/388 files green** |
| `apps/web` browser tests                                   | `(cd apps/web && vp test run --project browser ...)`                                                                                                                                                        | **SKIPPED locally** — Playwright `chromium_headless_shell-1248` (bumped in `v0.1.15`) not pre-downloaded in local cache; runs in CI via `playwright install --only-shell chromium`                                                       |
| `scripts/atum-work` node tests                             | `node --test scripts/atum-work/fork-surface.test.mjs scripts/atum-work/fork-check.test.mjs scripts/atum-work/code-mode-gate.test.mjs scripts/atum-work/brand.test.mjs scripts/atum-work/shell-kit.test.mjs` | **PASS** — 13/13 passed, 0 failed                                                                                                                                                                                                        |
| S-4 Code-mode stock parity gate                            | `node scripts/atum-work/code-mode-gate.mjs`                                                                                                                                                                 | **PASS** — `seams=6 (5 identity tests passed), suites=8, stock=172/172 passed, fork=172/172 passed, regressions=0, allowlisted=0`                                                                                                        |
| i18n catalog check (`apps/web`)                            | `(cd apps/web && node node_modules/gt/bin/main.js generate --check)`                                                                                                                                        | **PASS** — Translation files are up to date                                                                                                                                                                                              |
| Brand map & identity check                                 | `node scripts/atum-work/brand-map.mjs && node scripts/atum-work/brand.mjs --check atum-work/brand.json && node scripts/atum-work/brand.mjs --check-identity`                                                | **PASS** — 329 replacements in 224 files, 1 assets                                                                                                                                                                                       |
| Shell-kit provenance check                                 | `node scripts/atum-work/shell-kit.mjs --check`                                                                                                                                                              | **PASS** — `atum-shell v1 from atum-desktop@4aee1903`                                                                                                                                                                                    |
| S-3 Ratchet & §3.5 Fork Check (post-commit)                | `node scripts/atum-work/fork-surface.mjs --check && node scripts/atum-work/fork-check.mjs --brand-map atum-work/brand.json`                                                                                 | **PASS** — verified post-commit against `HEAD`                                                                                                                                                                                           |

## 4. Notes for Sol R1

- **No changes outside Lane B:** `packages/*` and `apps/server/*` were left untouched on top of Lane A (`bcc8e06d0f`).
- **Browser tests:** Local machine lacks Playwright `chromium_headless_shell-1248` (`v0.1.15` upgraded `@vitest/browser-playwright` / Playwright); all browser test files typecheck and lint cleanly, and CI installs `chromium_headless_shell-1248` automatically.
- **Follow-up W1b / W1c:** `threadViewStateSync` in `apps/web/src/atum/seams.ts` is wired in `ChatView.tsx` as a clean identity no-op slot ready for W1b cross-surface state sync.
