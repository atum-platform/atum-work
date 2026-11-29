# One picker artifact: the picker kit (2026-11-29): built, not live

Owner, 2026-11-29: "parity (maybe even reuse the same artifact) for model pickers everywhere",
on top of the standing 2026-11-08 decision (one model picker everywhere). Work and Code mode
already draw T3's own picker. Atum's agent chats draw a second React copy in atum-desktop. This
change is the Work half of making them one artifact: T3's picker pieces as a self-contained build
the desktop can pin. The plan is atum-desktop `docs/agent-picker-parity-1129.md`, "Step 2"; the
audit is `picker-parity-1129` in the research notes. Coordinator decisions (2026-11-29): picker
words in `vi` and `zh-Hant` are hand-written (no paid GT translation); the Atum-only changes stay
small, upstream-shaped fork patches; the desktop pins a committed build keyed to a Work commit (D1,
a later lane).

Nothing here changes what Work draws or does. Before and after screenshots of Work's picker, in a
normal and an Atum build, are identical; the browser tests below pass unchanged in both builds.

## Slices

- **W1, presentational effort column.** `apps/web/src/components/chat/ComposerEffortColumnView.tsx`
  draws the effort column from plain props: heading, model label, levels (label, description,
  default), the selected level, `onSelect`, and a locked state with a note. It holds the row, the
  radio group's tab stop rule and the Up, Down and first-letter keys. `ComposerEffortColumn` stays
  the stateful wrapper (traits, picker context) and renders through it.
- **W2, row slots.** `ModelListRow` takes optional `subtitle` (a second line) and `trailing`
  (before the star). Work passes neither. The desktop needs them for the Proton price line, Mac
  marks on plan models, taglines and reasons. A row without them renders the same DOM as before.
- **W3, `packages/picker-kit`.** One entry exports `ModelPickerSidebar`, `ModelListRow`,
  `ProviderInstanceIcon`, `ComposerEffortColumnView`, `EffortLevelRows`, `NoEffortRow`, the
  `Combobox` root, search input, list and empty state, `pickerProviderEntries` (plain host
  providers to rail entries through T3's own `deriveProviderInstanceEntries`), `showInstanceBadge`,
  the model key helpers and `PickerKitI18nProvider`. The sources stay in `apps/web`; the kit only
  re-exports them, so upstream syncs stay clean. See `packages/picker-kit/README.md` for the API,
  the CSS layer contract and the build notes.
- **W4, `vi` and `zh-Hant` picker words.** Hand-written, in the kit's own catalogs
  (`packages/picker-kit/src/translations.ts`), so Work's language list is unchanged. They cover
  the 17 strings the kit's components render, keyed by GT's hash of each source string and
  context (computed with `generaltranslation`'s `hashSource` and checked against Work's
  `en.json`). `pickerKitWords(locale)` gives the host the words it passes in: the search
  placeholder, the Effort and Options headings, On and Off. A test fails if a key stops being one
  of T3's (a reworded source string) or a translation drops an ICU variable.

| Key                | English source                                              |
| ------------------ | ----------------------------------------------------------- |
| `2f77cc3105ddd7f8` | Providers (rail label)                                      |
| `4314e052a3524c51` | Favorites (rail button)                                     |
| `3b205a1c17c06fbd` | Favorites (rail tooltip, JSX)                               |
| `b16ecc66f9dc0600` | {label}: Disabled in settings.                              |
| `a2a2f2c9350c53c9` | {label}: Unavailable. {message}                             |
| `089043f7a037d2df` | {label}: Limited. {message}                                 |
| `265b9bcb1e4d29de` | {label}: Not ready. {message}                               |
| `bd84801775a23a37` | {label}: Unavailable.                                       |
| `ae0ce3cad2ae99ef` | {label}: Limited.                                           |
| `afe27891aab8cf37` | {label}: Not ready.                                         |
| `60a0764e22592973` | New model                                                   |
| `67daabe2b2e6e200` | New (badge on a newly added model)                          |
| `5c07d8f2e865bc06` | Unavailable (badge on a model that cannot be selected, JSX) |
| `c87cfa43e7dd640d` | Remove from favorites                                       |
| `45fd74f7e1c728ba` | Add to favorites                                            |
| `f59314a884aae1ff` | Default (marks the default option)                          |
| `1ed68d1bf9db2d7a` | No effort levels (JSX)                                      |

## Decisions

- **The kit is an Atum build** (`VITE_ATUM_WORK_BUILD=1`, Work's Kit glyphs via the Lucide alias),
  because its consumer is Atum's desktop and must look like Work's Atum build. The Atum mark is
  inlined as a data URI at build time, so the host serves no file.
- **React is a peer.** `react`, `react-dom` and their subpaths are external. The only bundled
  CommonJS `require("react")` callers were `use-sync-external-store`'s shims, so they are aliased
  to ES modules over React 19's own hook (`src/shims/`, the selector one ported from React, MIT).
  Rolldown's `esmExternalRequirePlugin` was tried first and does not take effect under vite-plus's
  library build.
- **Two layers, not one.** One `picker-kit` layer ordered below the host would lose to the host's
  reset (`* { padding: 0 }` in Tailwind's preflight beats the kit's `px-2`). One ordered above
  would let the kit's `:root` tokens repaint the host. So variables go in `picker-kit-theme`
  (below the host's theme) and utilities in `picker-kit` (above the host's base). The host names
  the order once; the README shows it.
- **Tokens are extracted, not copied.** The build reads `apps/web/src/index.css`: its `@theme`,
  `@custom-variant` and `@utility` blocks, its `:root` token blocks (custom properties only), and
  the theme-role mapping (`html[data-theme-id]`, retargeted to `:root`), then paints the roles from
  `atum-work/theme/atum.json`. It fails the build if index.css stops mapping theme roles.
  `@reference` was tried first: it suppresses theme variables, so the kit had none.
- **Tree shaking.** `apps/web` and workspace sources are treated as free of import-time side
  effects, which drops the app state that `lib/utils.ts` and others also import (the 4,900-line
  draft store). `node_modules` keep their own side-effect flags.
- **Declarations by hand, checked.** No declaration bundler is in the lockfile, and emitting
  declarations for the web sources would leak T3's branded types. `src/api.d.ts` is the API with
  plain string ids; `src/index.ts` is typed against it.
- **Licences.** `dist/LICENSE` (T3, MIT), `dist/PHOSPHOR-LICENSE`, and
  `dist/third-party-licenses.json` trimmed to the 24 bundled packages (Work's manifest plugin lists
  all of Work's dependencies; the build fails if a bundled package has no notice).

## Size

`dist/picker-kit.js` 876 kB (259 kB gzip), `dist/picker-kit.css` 98 kB (14 kB gzip). Most of the
JS is effect (T3's contracts and the ACP icon's atoms), base-ui and GT. The desktop renderer pays
this once; trimming effect out of `ProviderInstanceIcon`'s import closure is the next lever.

## Verification

- Web: typecheck 0; fmt and lint clean on touched files; browser tests
  `ProviderModelPicker.browser`, `.atumSpec.browser`, `.composition.browser`,
  `ComposerModelEffort.browser`, `ComposerEffortColumnView.browser` (new) and
  `ModelListRow.browser` (new) pass in a normal and a `VITE_ATUM_WORK_BUILD=1` build.
- Kit: `vp build`, `vp run typecheck` 0, knip clean for the workspace, and
  `test/picker-kit.browser.test.tsx` renders every export from `dist/` in a bare React root under
  a host reset: rail readiness and badges, measures (rail 44, item 36, row 32), the slots, a pick,
  search, effort keys, the inlined mark, and that all its CSS sits in its two layers.; the rail
  and effort column in `vi` and `zh-Hant`; and `test/catalogs.browser.test.ts`, the catalog
  invariants.
- CI: `.github/workflows/atum-work.yml` installs the kit, typechecks and lints it, runs the two new
  web browser tests, and builds and tests the kit.

## What the desktop lanes need

- **D1, pin the kit.** Build at a Work commit, commit `dist/` into a vendor directory keyed to that
  commit (SHA in the path or a manifest), with `LICENSE`, `PHOSPHOR-LICENSE` and the notices. The
  desktop's `styles.css` adds `@layer picker-kit-theme, theme, base, picker-kit, components,
  utilities;` before its first import, then imports `picker-kit.css`.
- **D2, the adapter.** Map `PickerFilterSource` to `PickerKitProvider` (plan providers to `codex`,
  `claudeAgent`, `antigravity`; Atum to `acpRegistry` named "Atum" with instance id
  `atum-managed`, so it draws the mark and no badge), `PickerRoute` to row props plus slots, and
  `PickerEffortChoice` to `EffortLevel`. Wrap the picker in `PickerKitI18nProvider` with the
  desktop's locale. Then delete the desktop's own panel, list, filter, effort column and provider
  mark. Check the desktop's unlayered rules against the kit's components.
