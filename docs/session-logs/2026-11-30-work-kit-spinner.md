# 2026-11-30 — Work waits use the Kit spinner

Owner, 2026-11-30: "loading indicator in Work looks different than our kit loading indicator?"

## Before

A Work build aliases `lucide-react` to `apps/web/src/atum/lucide-phosphor.tsx`. `LoaderCircle` (the
glyph behind the stock `Spinner` and `AudioPreview`) became a filled ¾ arc in text colour, spun by
Tailwind's `animate-spin` (1s), sized by the call site (12–20px, floored at 16). It carried an
`ak-spinner` class, but Work had no CSS for it, so it never looked like the Kit.

## Change

- `apps/web/scripts/build-atum-icons.mjs` (and the regenerated `lucide-phosphor.tsx`): the `spinner`
  map row now emits `kitSpinner`, a `<span class="ak-spinner" data-ak-spinner>` box instead of a glyph.
- `apps/web/src/index.css`: the Kit's `.ak-spinner` rule value for value (Kit `components.css` and
  `approved-0.1.css`): 16px, 22px with `ak-spinner--lg`, 2px ring in `--ak-line-2`, top quarter in
  `--ak-ink-2` (light `#3b3f47` / `rgba(23,25,31,.14)`, dark `#c9ccd2` / `rgba(255,255,255,.14)`),
  `ak-spin` 800ms linear, 2400ms under reduced motion. It is unlayered so it wins over call-site size
  and spin utilities while keeping `visible-animate-spin`'s visible-only play state.
- `apps/web/src/components/ui/spinner.tsx`: `size="lg"` (area waits) adds `ak-spinner--lg`. In the stock
  T3 build the class has no effect.

Every Work spinner, Code tab included, goes through `Spinner`/`LoaderCircle`, so no call site changed.
The desktop's own Work "starting" state (`apps/desktop/src/app/work/work-screen.tsx` `QuietState`)
already draws `.ak-spinner`; unchanged.

## Verification

- `src/atum/KitSpinner.browser.test.tsx` (computed size, border, colours, animation; light, dark, lg),
  green with and without `VITE_ATUM_WORK_BUILD=1`.
- `vp run --filter @t3tools/web typecheck`, `vp lint`, `vp fmt --check` on changed files: clean.
- CI's Atum-build ChatView browser subset: 7 passed.
