# Work composer footer in a squeezed panel (2026-12-12)

Owner, 2026-12-12: "look problem when main panel is squeezed". With the thread list and the
Browser pane open, the centre panel was about 310 px wide. The "Project or folder" chip in the Work
home composer ran into the model chip, the mic and the send button.

Branch `fix/work-composer-narrow`, base `a939e2719f` (`feat/work-runtime-0.1.16`, the Work commit
Desktop pins for Work 0.1.41).

## Cause

The project chip is Atum's own (portalled into `data-atum-work-project-row` in the composer footer).
Upstream T3 has no project chip in that footer (checked `pingdotgg/t3code` main `80f2236365`), so
there was nothing to graft. Upstream's footer controls already collapse labels to icons through
`useRestingComposerControlsLayout`. That only helps if the controls get the space. The actions group
was `flex-1` (zero basis), so the chip always kept its full width, and the controls overflowed
leftwards over it.

## Fix (CSS only, Work home composer only)

- The actions group is content-sized (`flex-[1_1_auto]`) when the Work chip is present. The chip
  slot shrinks first (`shrink-[999]`) down to `min-w-20`, so the label truncates with an ellipsis
  while the model chip keeps its label.
- Below `26rem`, measured on the existing `@container/composer-surface`, the footer wraps into two
  rows: attach and project chip above, model, mic and send below. Visual order stays DOM/tab order.
- The Code-mode composer and threads with messages don't render the chip, so they keep upstream
  classes.

## Verification

`apps/web/src/atum/WorkProjectsScratch.browser.test.tsx` now sweeps 280, 320, 400, 480 and 600 px
panel widths in light and dark. It fails when any visible footer control overlaps another, spills out
of the footer, or (for the project chip and model picker) overflows its own box. It failed on the base
with the owner's overlaps and passes with the fix. Set `VITE_COWORK_EVIDENCE` to capture screenshots.

## Known follow-up (P2)

With a long project title, after widening from a narrow panel, "Full access" can stay icon-only
while the project label keeps the extra room. The upstream collapse hook doesn't re-expand into
space the chip already took. Nothing overlaps; a fresh render at the same width truncates the title
instead.

## Local checks

| Check                                                           | Result                                                                                  |
| --------------------------------------------------------------- | --------------------------------------------------------------------------------------- |
| `vp run --filter @t3tools/web typecheck`                        | pass (0 errors)                                                                         |
| `vp lint` (changed files)                                       | pass                                                                                    |
| `vp fmt --check` (changed files)                                | pass                                                                                    |
| Browser: WorkProjectsScratch, WorkProjects, WorkPanels, WorkPet | 4 files, 24 tests pass                                                                  |
| `knip:check` pre-commit hook                                    | skipped: red on the base (82 unused files, mobile/marketing configs), none touched here |

Disk was tight, so dependencies were installed with
`pnpm install --frozen-lockfile --filter . --filter "@t3tools/web..." --filter oxlint-plugin-t3code`.
`vp run check:changed` needs the `scripts` package, so its steps were run one by one, as above.
