# Work settings inside Atum's one Settings (2026-12-07), Work side of REQ-SETTINGS-STREAMLINE-01

Owner, 2026-12-07 13:36 ICT (Minh): "…we want Settings to be clear and unconfusing, no hidden nesting, no
confusing like 'what setting is this settings screen', while still preserving the control, functionalities,
and the hierarchy setup we have."

Plan: `settings-streamline-plan.md` rev 2 (Fable, approved by Astra round 2). This branch carries the Work
side of slices S1, S2, S3 and S5. The Desktop side (bridge members, trip state, the bar) is a separate
atum-desktop change. S4 and S6 are Desktop only.

Branch `feat/work-settings-streamline` on `feat/work-runtime-0.1.16` (`0620bfc32b`).

**State: built, not live.** Desktop ships a pinned Work runtime (`0.1.31` @ `ecf571265e`). None of this
reaches users until a Work runtime release carries it and Desktop's pin advances, with the packaged-pair
check from the plan.

## Gating

Every change sits behind the build flag `VITE_ATUM_WORK_BUILD=1`. Where it needs the host, it also checks
for the bridge member at call time (`apps/web/src/atum/hostSettings.ts`):

| Check                                         | Means                                       | Falls back to                         |
| --------------------------------------------- | ------------------------------------------- | ------------------------------------- |
| `window.atumWork.openSettings`                | Atum can open its own Settings on a section | Work's own `/settings`                |
| `window.atumWork.hostsSettingsFrame === true` | Atum draws the bar, Back and address        | T3's modal, title "Settings", close X |
| `window.atumWork.reportSettingsClosed`        | Atum wants to hear when Settings closed     | nothing is sent                       |

The standalone T3 bundle compiles the gate to `function e(){return!1}`, so every new path short-circuits.
An Atum build under an older Desktop sees none of the members and behaves as today. There is no half-frame.

## Bridge

Guest to host, on `window.atumWork` (types in `components/chat/workSubmitAccess.ts`):

- `openSettings(target)`, where `target` is `"work" | "aiPlans"` (a closed list).
- `hostsSettingsFrame: true`.
- `reportSettingsClosed()`.

Host to guest, on `window.atumWorkCommands` (`atum/workCommands.ts`):

- `openSettings(page, { instance?, machine?: "local" })`. `page` is one of `general, chat, appearance,
  keybindings, providers`. It resolves `false` for any other page, a URL, an unknown machine token, or a
  malformed instance (`atum/hostSettingsNavigation.ts`).
- `requestSettingsClose()` answers `"closing" | "declined" | "absent"`.

## What changed

| Slice | Change                                                                                                                                                                                                                                                                                                                                                                                                        | Where                                                                                                    |
| ----- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | -------------------------------------------------------------------------------------------------------- |
| S1    | Work's gear, the palette's "Open settings" and the `open-settings` menu action ask Atum for Settings › Work. They open `/settings` only when the host is absent or refuses.                                                                                                                                                                                                                                   | `sidebar/SidebarChrome.tsx`, `CommandPalette.tsx`, `AppSidebarLayout.tsx`                                |
| S2    | One dismissal for every exit: Esc, X, backdrop and host Back. Back blurs a focused field so commit-on-blur rows save, then closes. It declines while a layer is above the dialog and moves focus into that layer. Layers are a nested Base UI dialog, a modal that made the popup inert, the shared confirm dialog, or a foreign modal holding focus. It answers `absent` when no Settings dialog is mounted. | `components/AppRouteModal.tsx`                                                                           |
| S2    | An intentional Settings close reports once, after the router resolves on the close's own target. It never reports at the stop before the return entry that `history.go` passes through. Leaving Settings any other way sends no report, for example opening an archived thread or a project.                                                                                                                  | `sidebar/mainAppLocation.ts`                                                                             |
| S2    | When hosted: full-bleed (no floating window), title, root crumb, nav area and search say **Work preferences**, and no X. Esc still works. The page list and search stay.                                                                                                                                                                                                                                      | `routes/_chat.settings.tsx`, `settings/SettingsBreadcrumb.tsx`, `settings/SettingsSidebarNav.tsx`        |
| S3    | Focus is inferred from hosted + `/settings/providers` + an explicit `instanceId`. There is no `focus` parameter, so the sign-in return sanitizer keeps it (`packages/shared/src/providerAuthReturnUrl.ts` is unchanged).                                                                                                                                                                                      | `atum/hostSettings.ts` `isFocusedProviderSetup`                                                          |
| S3    | A focused page has no sidebar. It renders only the selected provider's existing editor, or the existing "no longer available" message. Every gate stays: device unavailable, no devices, access, and the read-only notice. The list, Add provider, fallback order, usage, text generators and Advanced are left out. **All Work preferences** opens the same route on the same machine without the instance.  | `routes/_chat.settings.tsx`, `routes/_chat.settings.providers.tsx`, `settings/ProviderSettingsPanel.tsx` |
| S3    | `machine: "local"` resolves to this Mac's environment (`localEnvironmentIdAtom`: primary, else the host environment). Navigation goes through `router.navigate` with every scope axis named, so T3's retain middleware cannot keep a remote machine or project.                                                                                                                                               | `atum/hostSettingsNavigation.ts`                                                                         |
| S3    | The model picker's "Provider settings" passes its thread's `environmentId` (Atum build only).                                                                                                                                                                                                                                                                                                                 | `chat/ModelPickerContent.tsx`                                                                            |
| S3    | Atum build: Settings' return location is mirrored to `sessionStorage` (`atum.work.settingsReturnHref`). A document that starts on Settings, such as after a sign-in reload, reads it back once. Only a same-origin app path that is not a modal or shell-less page is accepted.                                                                                                                               | `sidebar/mainAppLocation.ts`                                                                             |
| S3    | Atum build, with the host bridge: "Plans for your account are in Settings › Connections. Open AI plans" calls `openSettings("aiPlans")`. It sits under the editor on the focused page and at the top of the full page.                                                                                                                                                                                        | `settings/ProviderSettingsPanel.tsx`                                                                     |
| S5    | Atum build: the `system` appearance tile reads **Follow Atum** (aria "Follow Atum's appearance"). Light, Dark and the theme library are unchanged and still override it.                                                                                                                                                                                                                                      | `settings/ThemeSettings.tsx` (`appearanceModeCopy`)                                                      |
| S5    | Atum build: the "Connections" nav group heading becomes **Machines & access**. Its pages are unchanged: Environments, Sharing & access, Secrets.                                                                                                                                                                                                                                                              | `settings/settingsSearch.ts` (`settingsNavGroups`)                                                       |
| S5    | Atum build: About's version section is titled **Work**. Legal notices and Open source licenses are unchanged.                                                                                                                                                                                                                                                                                                 | `settings/SettingsPanels.tsx`                                                                            |
| i18n  | 12 new keys, appended to `en.json` and every locale in English (repo convention).                                                                                                                                                                                                                                                                                                                             | `src/i18n/translations/*.json`                                                                           |

## Open checks from the plan

- **U8, confirmed in code and test.** `@base-ui/react` 1.9.0 `DialogPopup` sets `data-nested-dialog-open`
  while `nestedOpenDialogCount > 0` (`dialog/popup/DialogPopup.mjs`). A dialog rendered inside the Settings
  tree, such as the scheduled-task editor, is nested. The shared confirm dialog lives at the root and is not
  nested, so the close request also checks `isConfirmDialogActive()`, `[inert]` on the popup, and a foreign
  `role=dialog` or `aria-modal` element holding focus. Test: `AppRouteModal.browser.test.tsx` asserts the
  attribute and the decline.
- **U9, confirmed in test.** A raw history entry (what Desktop's legacy `pushState` script writes) does not
  pass through `retainSettingsScope`. `router.navigate` with only an `instanceId` does inherit a remote
  `machine` (the T11 trap). Test: `atum/hostSettingsNavigation.test.ts`.
- **U10, confirmed in code; needs the installed pair.** `primaryEnvironmentIdAtom` is the catalog entry
  whose target is `PrimaryConnectionTarget`, the same-origin server that serves the view, which in the embed
  is the sidecar. `machine: "local"` uses `localEnvironmentIdAtom` (the primary, else the desktop-reported
  host environment). Only a run on the installed pair proves the embed's primary is the sidecar.

## Verification (local, Mac, Node 23.10)

| Check                                                 | Result                                                                                                                                                               |
| ----------------------------------------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `vp run typecheck` (apps/web, effect-tsgo)            | pass                                                                                                                                                                 |
| `vp lint` and `vp fmt` on changed files               | pass, 0 findings                                                                                                                                                     |
| knip exports (apps/web)                               | no new unused exports                                                                                                                                                |
| Focused unit and browser tests, standalone (13 files) | 124 passed                                                                                                                                                           |
| Same, `VITE_ATUM_WORK_BUILD=1`                        | 124 passed (one existing test updated for the renamed heading)                                                                                                       |
| Tests beside the changed files, standalone (9 files)  | 103 passed                                                                                                                                                           |
| Same, Atum build                                      | 99 passed. 4 failures in `Sidebar.browser.test.tsx` "sidebar header new thread" also fail without this change: `SidebarChromeHeader` returns null in the Atum build. |
| New browser tests, 3 consecutive runs                 | 31 passed each run                                                                                                                                                   |
| `packages/shared` `providerAuthReturnUrl.test.ts`     | 6 passed                                                                                                                                                             |
| `vp build` standalone and `VITE_ATUM_WORK_BUILD=1`    | both pass. In standalone the gate is a constant `false`.                                                                                                             |
| `vp run check:changed`                                | not runnable here: needs Node 26 (`import.meta.main`). Its steps were run by hand above.                                                                             |
| `vp run i18n:check`                                   | red before and after this change, from the pre-existing `<T>` runtime-children errors and catalog drift. The new keys are in every catalog.                          |

Not verifiable locally, and needed before live: the Desktop side of S1–S3, a real sign-in per provider on
the installed pair (U3, U10), and the plan's packaged-pair acceptance.

## Follow-ups

- Desktop: implement the bridge members listed above, the trip state machine, and the bar (plan S2/S3).
- Work runtime release, then Desktop pin bump and packaged-pair check (own backlog row).
