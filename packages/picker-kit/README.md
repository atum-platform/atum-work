# @t3tools/picker-kit

T3's own model picker pieces, unchanged, as one self-contained build for another React host:
the provider rail, the model row, the provider icon, the combobox the rows live in and the effort
column. Atum's desktop draws its agent-chat picker from this build, so Work, Code mode and the
agent chats show one picker (owner, 2026-11-08 and 2026-11-29).

The kit holds no app state. The host owns its data, selection, favourites and search, maps them to
the props below, and composes the pieces in its own card. The sources stay in `apps/web`, so an
upstream T3 sync moves the kit with it. The kit is an Atum build: Work's Kit glyphs stand in for
Lucide's and the Atum mark is inlined.

## Build and test

```bash
vp install --frozen-lockfile --filter=@t3tools/picker-kit...
cd packages/picker-kit
vp build          # dist/: picker-kit.js, .css, .d.ts, LICENSE, PHOSPHOR-LICENSE, third-party-licenses.json
vp test run       # renders every export from dist/ in a bare React root (build first)
vp run typecheck
```

## Using it

```tsx
import "@t3tools/picker-kit/picker-kit.css";
import {
  Combobox, ComboboxList, ComboboxSearchInput, ComposerEffortColumnView, ModelListRow,
  ModelPickerSidebar, PickerKitI18nProvider, modelPickerModelKey, pickerProviderEntries,
} from "@t3tools/picker-kit";

const entries = pickerProviderEntries([
  { instanceId: "codex", driver: "codex", displayName: "Codex", status: "ready", models },
]);

<PickerKitI18nProvider locale="vi">
  <ModelPickerSidebar instanceEntries={entries} selectedInstanceId="codex" … />
  <Combobox inline open items={keys} filter={null} onValueChange={…}>
    <ComboboxSearchInput placeholder="…" />
    <ComboboxList>{rows.map((row, index) => <ModelListRow index={index} … />)}</ComboboxList>
  </Combobox>
  <ComposerEffortColumnView heading="Reasoning" levels={levels} selectedId={…} onSelect={…} />
</PickerKitI18nProvider>
```

`test/picker-kit.browser.test.tsx` is a complete, working host.

- **React is a peer dependency.** The bundle imports `react`, `react-dom` and
  `react/jsx-runtime` from the host, so there is one React. Everything else (base-ui, GT,
  tailwind-merge, the icons, the T3 sources) is bundled.
- **Ids are plain strings.** T3's branded ids are type-only. `driver` picks the logo: `codex`,
  `claudeAgent`, `antigravity`, `opencode`, `acpRegistry` and the others in T3's driver list.
- **Rows have two slots** for host-only content: `subtitle` (a second line, such as a price) and
  `trailing` (before the star, such as Mac marks or a status).
- **Words.** Wrap the kit in `PickerKitI18nProvider locale="…"`. It sets GT up once with the
  kit's catalogs (English, plus hand-written `vi` and `zh-Hant` in `src/translations.ts`) and
  fetches nothing; other locales render English. `pickerKitWords(locale)` has the words a host
  passes in (search placeholder, Effort and Options headings, On and Off). Level labels and model
  names come from the host's data.

## CSS

`picker-kit.css` holds two cascade layers and nothing else (bar Tailwind's `@property`
registrations, which CSS does not allow in a layer):

| Layer              | Holds                                                                                                              |
| ------------------ | ------------------------------------------------------------------------------------------------------------------ |
| `picker-kit-theme` | variables: Tailwind's theme values and T3's tokens, painted with Work's Atum palette (`atum-work/theme/atum.json`) |
| `picker-kit`       | the utilities the kit's components use                                                                             |

The host orders them around its own layers once, before any of its CSS:

```css
@layer picker-kit-theme, theme, base, picker-kit, components, utilities;
```

Then the host's values for shared token names (`--background`, `--foreground`, `--primary`) win
over the kit's, the kit's utilities win over the host's reset, and the host's utilities and
unlayered rules win over the kit. The kit ships no preflight; the host's reset applies. The tokens
come from `apps/web/src/index.css` at build time (its `:root` token blocks and the theme-role
mapping), and the theme definitions from its `@theme`, `@custom-variant` and `@utility` blocks, so
nothing is copied by hand.

## Notes

- `src/api.d.ts` is the public API. The build ships it as `dist/picker-kit.d.ts`, and
  `src/index.ts` is typed against it, so the declarations cannot drift from the exports.
- The build treats `apps/web` and workspace sources as free of import-time side effects, so app
  state that some picker modules also import (draft stores, settings) drops out.
- `use-sync-external-store`'s shims are aliased to ES modules over React's own hook
  (`src/shims/`); their CommonJS builds call `require("react")`, which an ES module bundle with
  React external cannot do.
- Licences: T3 Code's MIT licence ships as `dist/LICENSE`, Phosphor's (Work's Kit glyphs) as
  `dist/PHOSPHOR-LICENSE`, and the notices of the bundled packages, and only those, as
  `dist/third-party-licenses.json`.
