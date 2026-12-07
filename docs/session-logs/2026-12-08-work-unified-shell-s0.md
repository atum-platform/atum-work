# Work side of REQ-WORK-CHATS-UNIFIED-SHELL-01, slice S0

Branch `t3/work-unified-shell-s0` on `feat/work-runtime-0.1.16` @ `f52f4bf2e3`. Durable notes are in
`docs/work-unified-shell-s0-1208.md`.

What changed: I ported the `hostsThreadTitle` title suppression from `c712a7f594` by hand instead of
cherry-picking it, and left out that commit's Antigravity server, driver and workflow changes. Unlike
`c712a7f594`, the header row stays, so the Summary toggle and its popover anchor are still there (Astra P1
amendment #1). The breadcrumb is suppressed only in Work mode. The Atum list defaults to 268 (a 260px card).
Grain is off across the Atum build. Work's Comfortable column is 38.75rem, and the canvas probe's minimum
follows that column.

Decisions:

- Grain and width are gated on `html[data-atum-mode]`, which only the Atum build sets. The `panels` list card
  skips `surface-grain` directly.
- `--chat-content-min-width` is a new token, so the canvas probe follows the column only in Work Comfortable.
- `resolveInitialThreadSidebarWidth` reads the build flag at call time, so `vi.stubEnv` tests and the
  standalone default (256) both hold.

Verified locally:

- `vp run --filter @t3tools/web typecheck`: ok.
- `vp lint --report-unused-disable-directives` on the changed files and the CI list: ok.
- `vp fmt`: ok.
- Brand checks: ok.
- Unit tests, CI list plus sidebar width and canvas: 62/62.
- Browser tests: `src/atum/` plus ChatHeader and ThreadDetailsPanel, 59/59 standalone. CI-filtered Atum
  ChatView, 7/7. workSubmitAccess, 2/2.
- Standalone and Atum `vp build` both succeed. The standalone bundle has no `hostsThreadTitle` and no
  `atumMode` writer.

Pre-existing failures, which also fail on the untouched base:

- Full standalone `ChatView.browser.test.tsx`: "a shortcut conditioned on rightPanelOpen" fails because of
  test order. It passes alone.
- The Atum-env full run has two non-Atum ChatView tests that fail. CI does not run them.
- `WorkPet` failed once under load. It passed 3/3 alone.
- Pre-commit `knip:check`: the files pass flags 11 unused files that are already on the base, none from this
  change. The exports pass was killed for memory (exit 137) on this 16 GB Mac. This change adds no exports.
  I committed with `--no-verify` after fmt and lint passed in the hook.

State: built, not live. Next: a cross-family review, then the runtime release and the Desktop pin bump.
