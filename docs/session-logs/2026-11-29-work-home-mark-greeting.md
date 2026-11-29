# 2026-11-29: Work home, real Atum mark and varied greeting

Owner, 2026-11-29, on the Work start screen: "is that black mark on top some kind of placeholder?
Should be the Atum mark at least right. And the Good morning is that hard coded? We should have
dynamic greetings - Hermes probably has it native?"

## What changed

- **Mark.** `AtumMark` (`apps/web/src/atum/WorkPresentation.tsx`) was a CSS stand-in: a
  `bg-foreground` squircle with a plain ring, so it flipped to white in dark mode. It now draws the
  shipped `apps/web/public/atum-provider-mark.svg`. That SVG is the Atum client's `BrandMark inset`
  (eclipse at 64% inside the `#141311` tile, hairline rim). Its fixed brand colours are correct in
  both themes, matching the desktop. No new brand asset.
- **Greeting.** `WorkDraftHero` picks one of three short lines per part of the day when the home
  opens. The parts are morning 05–12, afternoon 12–18, evening otherwise. Each part has "Good …"
  plus two variants: "What's first today?" / "Start the day here", "What's next?" / "Back at it",
  and "Anything left for today?" / "Winding down?". The pure pieces live in
  `apps/web/src/atum/workProjects.logic.ts`. `pickWorkGreeting(hour, seed, displayName?)` picks the
  line, and `workGreetingOpening` holds one pick per home (draft id). A remount of the same home
  keeps its line. A new home, or the same home seen in another part of the day, picks again.
- **Name.** Only the "Good …" line can carry a first name ("Good morning, {name}"). Work receives
  no profile name from the desktop: the `window.atumWork` preload exposes no profile, and the connect
  assertion carries only `sub`. Per the brief, no new plumbing was added, so the hero greets without
  a name. Once a display name reaches Work, pass it as the third argument.
- **i18n.** 12 strings (9 lines + 3 named forms) in all ten web locales. de uses du, fr uses vous
  and keeps its spaced "?".

## Research

- Native Hermes has no home greeting (only first-run onboarding text).
- Upstream T3 Code's draft hero is the static "What should we work on?" (`DraftHeroHeadline.tsx`),
  so there is nothing native to reuse. The varied, time-of-day line follows the Claude Cowork / Claude
  home pattern the owner pointed to on 2026-11-28.

## Verification

- `vp fmt --check` and `vp lint` on the changed files: clean.
- `effect-tsgo tsrs --noEmit` (apps/web): exit 0, with only the base branch's existing suggestions.
- Unit: `workProjects.logic.test.ts` passes 6 tests. They cover selection by hour, every line
  reachable, out-of-range seeds, a first name only on the greeting line and only when known,
  determinism for the same opening, and keep/redraw across remounts, homes and parts of the day.
- Browser: `WorkProjects.browser.test.tsx` passes 3 tests, now accepting any home line and asserting
  the real mark; `WorkSessionChips` and `WorkProjectsScratch` also pass.
- Brand gate: `node scripts/atum-work/brand.mjs --check atum-work/brand.json` passes, and
  `brand.test.mjs` passes 3 tests.
- i18n: the base branch's `gt generate` already fails on two `<T>` scan errors (MultipleAccountsNote,
  WorkflowRunsView), so `scripts/i18n-check.ts` exits 1 before and after this change. A
  `--ignore-errors` scan shows source-catalog drift falling from 44 missing / 5 stale to 32 / 5:
  exactly these 12 strings, nothing new.
- Screenshots (light and dark) are in `/Users/NM/Projects/_research/work-home-1129/`, outside the repo.
