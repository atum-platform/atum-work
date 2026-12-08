# REQ-WORK-PET-COMPOSER-FLOOR-01: Work pet walks the floor in front of the composer

Branch `feat/work-pet-composer-floor-parity`, base `b54f224549`.

What changed:

- Removed the five composer `data-pet-avoid` markers that #60 added: `ChatComposer`'s `petAvoid` prop and
  its four markers (collapsed narrow row, mobile pending-answer actions, footer, resting controls), plus the
  marker on ChatView's `BranchToolbar` wrapper. Each one carved the floor in front of the composer out of the
  pet's world, so in Work she could not walk where she walks in Chats.
- Kept `petAvoid` on `ScrollToEndButton`. It is Chats' only marker (Desktop `scroll-to-bottom.tsx`).
- Nothing else needed changing. The stage z-index, the composer perch and the kit's `dom-world.ts` were
  already Chats' engine unchanged. `showComposerContextStrip` is `!atumWork`, so the BranchToolbar marker
  never rendered in Work mode anyway.

Decision: in Chats her hit box may sit over composer controls while she stands in front of them. Work now
matches. The `docs/work-pet-native-stage-1208.md` marker table already listed only `Scroll to end`, and it
now records why.

Tests:

- `WorkPet.browser.test.tsx`: "never lands over composer footer Send controls" became "walks the unbroken
  floor in front of the composer footer". It checks that the world's floor is one span `[0, width − body]`
  and that a drop in front of Send stays at that x. The collapsed-row perch test became a floating
  `data-pet-avoid` Scroll-to-end pill test: she steps off it and a real click reaches it.
- `WorkPanels.browser.test.tsx`: the footer is not inside `[data-pet-avoid]`, every marker in the stage is
  Scroll to end, and `readPetWindowWorld` on the real stage has a floor span that covers the composer card.
- `ChatView.browser.test.tsx`: the collapsed narrow row test now blurs the auto-focused editor first. The old
  version never saw the collapsed row because opening a thread focuses the editor. It asserts that the
  prompt, Send and composer host sit outside `[data-pet-avoid]`. With the app stylesheet loaded and the
  timeline scrolled up, it also asserts that the only marker in the stage is `[data-scroll-to-end]`. The
  standalone "leaks no Atum pet stage markers" test is unchanged.
- Before the fix (source reverted, new tests kept): the ChatView and both WorkPanels themes fail. After the
  fix they pass.

Verified locally:

- `VITE_ATUM_WORK_BUILD=1`: WorkPet and WorkPanels 19/19, run twice. ChatView full file: 25 passed, 1 skipped (standalone-only), 2 failed. The two
  failures ("opens a linked Linear issue…" and "a shortcut conditioned on rightPanelOpen…") also fail on the
  untouched HEAD.
- Default build: ChatView, WorkPanels and WorkPet: 38 passed, 8 skipped, 1 failed. The failure is the
  same pre-existing rightPanelOpen test.
- Web typecheck: exit 0. `vp lint` and `vp fmt --check` on the touched files: clean.
  `brand.mjs --check`: ok. `git diff --check`: clean.

State: built, not live. Next: a cross-family review, then the runtime release and the Desktop pin bump.
