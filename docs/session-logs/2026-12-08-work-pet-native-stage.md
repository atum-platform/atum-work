# REQ-WORK-PET-NATIVE-STAGE-01: Work pet roams the native stage

Branch `t3/work-pet-native-stage`, base `16b97bbb87`. Durable notes are in `docs/work-pet-native-stage-1208.md`.

What changed:

- `data-pet-stage-root="work"` moved from WorkPet's 224px strip to ChatView's workspace split, as in Chats'
  main split.
- `ComposerSurface.Host` is now the `composer` perch.
- The composer anchor is the kit's composer dock, so approvals count as furniture.
- `Scroll to end` carries `data-pet-avoid`.
- WorkPet is a zero-height anchor.
- The "Your turn" bubble is portalled into the stage root as her own layer.

All markers are gated on `isAtumWorkBuild && !embedded`. The vendored kit is unchanged.

Verified locally:

- `WorkPet.browser.test.tsx`: 15/15, both standalone and with `VITE_ATUM_WORK_BUILD=1`. Three tests are new:
  the world shows the full-width floor plus the composer perch; drag off the composer, drop on the floor,
  and she stays there; the bubble is in stage-root coordinates, marked `data-pet-own`, and tracks her.
- `WorkPanels.browser.test.tsx`: 2/2. Its new assertions: the stage root is the panel split, the list is
  outside it, the perch is the composer host, and the right panel is inside the stage.
- `workPet.logic.test.ts`: 14/14.
- `ChatView.browser.test.tsx`, Atum CI filter plus the new marker test: 7/7.
- `ChatView.browser.test.tsx`, full standalone run: 19 passed, 1 failed. The failure ("a shortcut
  conditioned on rightPanelOpen") also fails on the untouched base in a full-file run, as recorded in
  2026-12-08-work-unified-shell-s0. The new standalone "leaks no Atum pet stage markers" test passes.
- `vp run typecheck` (web): 0 errors.
- `vp lint --report-unused-disable-directives` and `vp fmt --check` on the touched files: clean.
- `pet-kit.mjs --check`: 27 files verified. Brand tests: 3/3. `brand.mjs --check`: ok.
- `vp build`, standalone and Atum: both succeed. The standalone JS has no ChatView pet markers; they appear
  only in sourcemaps.

State: built, not live. Next: a cross-family review, then the runtime release and the Desktop pin bump.
