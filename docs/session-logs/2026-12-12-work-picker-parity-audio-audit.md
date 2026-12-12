# Work model picker parity and audio audit (2026-12-12)

Owner asked for T3's model picker behaviour in Atum Work, and a single voice-note mic. Branch
`fix/work-picker-parity-1212`, base `0f25e7951e` (`feat/work-runtime-0.1.16`). Reference: upstream
T3 `ed478ae0ae` (`ModelPickerContent.tsx` 1108+, `ProviderModelPicker.tsx`, `resolveModelShortName`,
mobile-nitro `ModelPicker.tsx`). No provider, session or release changes.

## Audit result

Work already runs T3's own picker (`ProviderModelPicker` → `ModelPickerContent`). Against
`ed478ae0ae` the differences are i18n call style, tooltip primitive, the Atum rail
(`atumPickerRail`) and Atum alias/display handling. Checked on the real ChatView entry point in
the Work build (`ChatView.workPicker.browser.test.tsx`):

- Hover and arrow-key highlight only highlight: no `thread.model-selection.set`, no route change,
  the chip and the effort column keep the saved model and effort.
- ArrowRight on a highlighted model chooses it (one save) and then focuses its reasoning levels.
- Choosing another provider's model in a new thread shows that provider's levels at once (no save
  or reopen). The chip shows the short name beside the icon (`Opus 4.6`, not `Claude Opus 4.6`).
- Legacy models behind Show more (`isLegacy`), the current and favourite models staying visible,
  and Atum alias resolution were already covered by `ProviderModelPicker.browser.test.tsx`.

## Gaps fixed

- **Search did not match a model's slug, or mixed accent encodings.** Ported upstream
  `packages/client-runtime/src/modelSearch.ts` verbatim (slug field, NFC normalisation, stable field
  weights) and passed `slug` from `ModelPickerContent` as upstream does. Searching `nguyet` now finds
  GPT-6 Luna.
- **Thread rows showed raw slugs for renamed Atum routes.** The sidebar thread row (both variants)
  and the thread chip hover card matched the stored slug exactly, so a thread saved as
  `atum-managed:binh-minh` or `atum-managed:default` showed that slug beside the Atum icon while
  the composer chip said GPT-6 Luna. New `getThreadModelLabel` (`providerIconUtils.ts`) uses Atum's
  display catalog for Atum instances, otherwise a slug or alias match with T3's short name, and
  falls back to `formatModelSlugName` (upstream's fallback).

## Audio audit (no code change)

Work has one composer mic, and it is T3's speech-to-text: Start voice input → recording pill with
Finish (stop) and Cancel → transcript lands in the editor for review → Send. Send while recording
finishes the transcript and sends it. The editor is an ordinary contenteditable, so OS keyboard
dictation keeps working; T3's shortcut is `mod+shift+d`. Contracts carry only image and file
attachments, so there is no transport for sending recorded audio. A real voice-message (send audio
to the agent) is new scope across contracts, server and providers and was not built. Removing the
mic would remove Work's only audio feature, so it stays.

## Verification

Node 24.21.0, pnpm 12.14.0. The worktree's linked `node_modules` resolved `@t3tools/*` into the
sibling `screen-preferences-1212` checkout (pnpm's relative workspace links followed the symlink),
so the fake connection mock missed and every AppRoot test hung. The node_modules symlinks were
replaced locally with link farms that keep pnpm's link text (third-party packages still come from
the shared store); nothing was installed.

- `VITE_ATUM_WORK_BUILD=1 vp test run --project browser`: `ChatView.workPicker`,
  `ProviderModelPicker`, `ProviderModelPicker.atumSpec`, `ProviderModelPicker.composition`,
  `ComposerModelEffort`, `ChatView.modelPick`, `Sidebar.workRows`, `SidebarThreadHeader` pass.
  `Sidebar.browser` "sidebar header new thread" (4 cases) fails in the Work build with and without
  this change (pre-existing, unrelated project picker).
- Standalone build: the same files pass (Work-only cases skip).
- Unit: `providerIconUtils.test.ts` (new), `modelSelection.test.ts`, client-runtime
  `modelSearch.test.ts` (accent, slug and sub-provider cases from upstream),
  `composerModelMentions.test.ts`.
- `vp run typecheck` in `apps/web` and `packages/client-runtime`; `vp fmt` and `vp lint` on changed
  files.

Not covered on the real entry point: an Atum-selected thread. The fake server's settings do not
reach the composer's provider-instance settings, so `atum-managed` resolves disabled there; Atum
picker behaviour stays covered at component level.

## Integration with Work Preferences

Rebased on 2b804213cf. The picker row beside the provider icon now uses the same
short-name resolver as the trigger for Atum Work. Search still indexes the full
catalog identity. Hover and arrow navigation keep the selection untouched.

Four upstream sidebar cases target a standalone “New thread” button. They pass
in standalone mode and fail when forced into the Atum build, which has a “New”
menu. The Atum-specific sidebar, Preferences, model selection and project
filtering checks cover the product controls. The scoped web typecheck and
lint passed. No live provider, saved session or release pin was changed.

Final integration checks on the shortened Work picker rows passed 17 Chromium cases
across five Work suites. The four standalone header cases passed under the standalone
configuration. The shared search file matches upstream ed478ae0 byte for byte.

## Review correction for model retention

Both Chromium probes failed at 5841a76acf. Collapsing older rows hid selected
Opus 5.5, and a saved Luna alias opened the provider list instead of Favorites.
The fold and height calculation now exclude selected and favorite rows.
The picker uses T3 ed478ae0's resolveModelFavoriteSlug and modelFavoriteChanges
from packages/shared/src/serverSettings.ts with the projected picker catalog.
Exact IDs win within each provider. Removing a star clears saved aliases in
one settings patch. Opening a picker never migrates stored preferences.

After correction, 16 Work Chromium cases passed across ProviderModelPicker
and useSettings.favorites. All 47 shared settings tests passed with the
workspace Vite+ binary, including alias removal and re-starring. Web type
checking, formatting and lint passed. The broader check:changed run reported
Knip findings outside these files in the partial install. Hosted checks and
targeted review remain separate gates.
