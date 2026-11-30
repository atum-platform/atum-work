# 2026-11-30 — Work shows Atum's orbit while the assistant works

Owner, 2026-11-30: "i thought we had the loading indicator like a orbit or something?" Decision: Atum's
orbit for assistant work, the same indicator as agent chats; Kit spinners only for app waits (#36).
Kit rule: atum-desktop `apps/desktop/src/components/ui/loader.tsx:5-7`, `packages/atum-kit/STYLE.md`
§10 ("The assistant at work shows the Atum atom") and the `.ak-spinner` app-wait rule.

## Before

- The live "Thinking" row (`TimelineWorkGroupRows.tsx` `ThinkingTimelineRow`) drew the brain glyph at
  70% opacity in every build.
- The "Working for …" header drew a home-made `AtumAtom` (`WorkPresentation.tsx`) only in Work mode,
  with different geometry (30% nucleus, 22% electron, 1.25 stroke at .45) and no CSS for its track, so
  it never moved.

## Change

- `apps/web/src/atum/AtumAtom.tsx`: the desktop's `AtumAtom` markup (atum-desktop
  `apps/desktop/src/components/brand/atum-atom.tsx`), replacing the one in `WorkPresentation.tsx`.
- `apps/web/src/index.css`: `.atum-atom` rules value for value from the desktop's `atum-atom.css`, sized
  and coloured as agent chats draw it (`matrix/typing-indicator.tsx:52`: `ak-icon` 18px, `--ak-ink-2`
  `#3b3f47` / dark `#c9ccd2`), 1.6s linear turn, electron resting at -45° under Reduce Motion.
  Unlayered so call-site utilities cannot drift it.
- `TimelineWorkGroupRows.tsx`: in an Atum build (`isAtumWorkBuild`) the Thinking row's glyph is the
  atom (undimmed; a provider-starting logo still wins). The header shows the atom only while compacting,
  when the Thinking row steps aside, so a turn never shows two. Stock T3 builds are unchanged.

## Verification

- `src/atum/AtumAtom.browser.test.tsx` (size, ink light/dark, orbit stroke, nucleus, animation,
  Reduce Motion via CDP) and the new `MessagesTimeline.browser.test.tsx` "assistant at work" case
  (one atom in an Atum build, none in stock): green with and without `VITE_ATUM_WORK_BUILD=1`.
- Full `MessagesTimeline.browser.test.tsx`: 75/75 stock; with `VITE_ATUM_WORK_BUILD=1` the same 6
  minimap/folder/approval cases fail as on the #36 base (pre-existing, unrelated).
- `vp run typecheck` (apps/web), `vp lint`, `vp fmt --check` on changed files: clean.
- Compare page: `/Users/NM/Projects/_research/work-orbit-1130/compare.html` (local, not committed).
