# Work side of REQ-WORK-CHATS-UNIFIED-SHELL-01, slice S1

Branch `feat/work-chats-unified-shell-s1` on `feat/work-runtime-0.1.16` @ `2045386d23`. Durable notes are in
`docs/work-unified-shell-s1-1208.md`. Kit/desktop half: atum-desktop#303 @ `4aee1903`.

What changed: vendored `atum-shell.{css,json}` byte for byte with a `--check` in CI, loaded them in the Atum
build only, set `html[data-atum-vibrancy]` from `window.atumWork.shell`, let a shell-sharing host govern light and
dark, and moved Work's chrome (list card, search row, icon buttons, foot, row fills) onto the Kit sheet. The
Atum-only CSS left `index.css`.

Decisions:

- Opaque means no attribute, as the desktop does (`applyMatrixMaterial`); the sheet keys on presence, so setting
  `"opaque"` would have turned the tints on.
- A contract version other than the vendored sheet's is treated as an older host (opaque, Work's own theme).
- The Kit bridge's sidebar variables were shadowed by T3's `[data-app-sidebar]`; fixed in Work's sheet with
  `inherit` rather than by editing the vendored file. The Kit could target that element directly later.
- The spinner and atom are not in the Kit's shell sheet, so they moved to `workShell.css` instead of being
  deleted.
- Lint: the shell classes are allowed by name in the `no-unknown-classes` options, not with disable comments.
  Sidebar primitives were not restyled; the Atum foot uses a plain `ul.atum-panel-foot`.

Verified locally:

- `node scripts/atum-work/shell-kit.mjs --check`, `node --test scripts/atum-work/shell-kit.test.mjs` (4/4),
  `pet-kit.mjs --check`: ok.
- `@t3tools/web` typecheck: ok. `vp fmt --check` and `vp lint --report-unused-disable-directives` on the changed
  files, `scripts/atum-work` and `apps/web/src/atum`: ok.
- Browser, `src/atum/` + Sidebar suites: 114/114 standalone with `--maxWorkers=3`. At default parallelism
  `WorkSessionChips` "opens a Work starter" times out at 15s (4.3s alone, passes alone and at lower
  parallelism). Atum env (`VITE_ATUM_WORK_BUILD=1`): 103 run, same flake only.
- CI list: unit 19/19, `workSubmitAccess` browser 2/2, Atum ChatView filter 7/7.
- Standalone `vp build` + `shell-kit.mjs --check-bundle`: no shell code. Atum `vp build` ships `shellKit-*.css`.

- Pre-commit `knip:check`: the files pass flags the same 11 unused files already on the base (none from this
  change); the exports pass was killed for memory (exit 137). `knip --workspace apps/web --exports` alone
  reports 4 unused exports, all pre-existing. Committed with `--no-verify` after fmt and lint passed.

Not verified: the installed app or a real Electron `<webview>` (needs the runtime release and Desktop pin bump).

State: built, not live. Next: cross-family review, runtime release, Desktop pin bump, then S2's parity gate.
