# Work list filter back in Work mode (2026-11-28)

Owner, 2026-11-28, testing desktop 0.20.55 with Work 0.1.20: "Filter button now added to Chat but gone
from Work?"

## Cause

`e92ded6a29` (Atum layout consistency, Work 0.1.20) hid the project-scope filter in Work mode: "Work mode
names one folder, so its filter is noise there". The Atum build opens in Work mode, so the filter was gone
for everyone. Meanwhile the desktop gave Chat's roster a filter between search and plus "like Work"
(atum-desktop #154). The premise did not hold either: the mode is per project and the list still holds
every project's threads, so the filter still narrows it.

## Change (Atum build only; the upstream build is unchanged)

- `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`: the header is search, filter, plus in every
  mode whenever there is a project to filter by.
- `apps/web/src/components/Sidebar.tsx`: in the Atum build the filter's trigger is Chat's funnel (the
  same 28 px button), filled while a scope is on, in place of T3's folder or project favicons. Its label
  and menu (All projects, pick one, Shift-click for several) are unchanged.

## Verification

| Check        | Command                                                                                                | Result                          |
| ------------ | ------------------------------------------------------------------------------------------------------ | ------------------------------- |
| browser test | `vp test run --project browser src/components/sidebar/SidebarThreadHeader.browser.test.tsx` (apps/web) | 2 passed                        |
| typecheck    | `vp run typecheck` (apps/web)                                                                          | rc 0                            |
| lint         | `vp lint <changed files>`                                                                              | rc 0                            |
| format       | `vp fmt --check <changed files>`                                                                       | clean                           |
| i18n         | `vp run i18n:check`                                                                                    | catalogs match (no new strings) |

The desktop pins a Work runtime, so the owner sees this after the next runtime pin.

The pre-commit `knip:check` hook is red on the base (11 unused files, none touched here), so this
commit skipped it, as `docs/work-layout-consistency-1127.md` recorded for the same base.

## Integration refresh (2026-11-29)

GitHub Actions run `46129363296` stopped in stable-tag replay when the integration history supplied
upstream commit `d6cdb4f16` to the replay on `v0.1.10`. It conflicted in
`PullRequestThreadDialog.tsx` before typecheck or product tests ran. Merging the runtime branch
through `07793d50a5` brings in `c2ec9261a3` (#18), which scopes the replay to the linear fork
maintenance queue. The feature workflow still checks branding and runs the scoped product checks.

The Work list browser scenario now exercises the real funnel trigger with two projects. Selecting
one hides the other project's sessions, and choosing All projects restores them. The screenshot
uses the existing `VITE_COWORK_EVIDENCE` option with a path inside the test workspace.

Local verification used Node 24 and the frozen CI dependency filters. The workspace's pinned
Vite+ executable resolved the Effect test adapter to the same Vitest instance as the runner.
The standalone archive smoke requires the release Node pin and a Rust toolchain. The local
merge uses the focused workflow checks in place of the repository-wide `knip` hook.
