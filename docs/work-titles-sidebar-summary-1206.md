# Work titles, T3 sidebar rows and the Summary card (2026-12-06)

Owner, 2026-12-06 22:40 ICT, looking at Work mode (`No project / Untitled`, two threads stuck at
`Untitled 1d` and `Untitled 2d`, only the `(i)` icon on the right):

> Work threads don't have auto generated titles like T3 threads? Actually the whole panel and rows of
> threads - I think T3 itself does it very well, for Work mode we just strip out a few very code-specific
> UI elements, but the rest is good. Also the Work mode - I think I asked for the same Summary tab on the
> right like Code?

Branch `feat/work-titles-sidebar-summary`, based on `feat/work-runtime-0.1.16` at `a587173363`.

## 1. Work threads get generated titles

There were two causes, and both are fixed.

**A. Work document starters never seeded a title.** `useWorkStarter` launched Document, Presentation and
Spreadsheet starters titled `gt("Untitled")`. `hasTitleSetBeforeFirstMessage` (Orchestrator) exempts only
`"New thread"` and agent placeholders (`… thread N`), so it read `"Untitled"` as a title the user chose. The
first message therefore neither seeded the title nor queued `thread-title.generate`.

- `ThreadLaunchService` now creates every `workFormat` launch as `"New thread"` (`UNTITLED_THREAD_TITLE`),
  whatever placeholder the client sent. This also covers localized `gt("Untitled")`.
- `isUntitledThreadTitle` (in `placeholderThreadTitle.ts`) treats `"New thread"` and the legacy
  `"Untitled"` as replaceable on a thread with no messages.
- **Existing stuck threads.** A thread still titled exactly `"Untitled"` that is not renamed, not a fork
  and not a side chat arms a `regenerate` title job on its next user message. That job titles the thread
  from its whole conversation. Once the title changes, later messages leave it alone.
- User renames (`titleRenamed: true`) and MCP or pre-titled launches keep their names, as before.

**B. The title model fallback picked a model the provider does not serve.** The default title model is
`codex/gpt-6-luna`. A Work user on Atum's built-in OpenCode instance, without Codex or Claude signed in,
fell back to `DEFAULT_TEXT_GENERATION_MODEL_BY_PROVIDER.opencode` = `opencode/big-pickle`. That model is not
in Atum's catalog, and the check (`models.find(...)?.supportsTextGeneration !== false`) passed for a
missing slug.

- `fallbackTextGenerationModelSelection` (shared) takes `listedModels` and `preferredModelSelections`.
  If a provider reports a catalog, a driver default missing from it is skipped. When no driver default
  qualifies, a second round tries the preferred selections on each instance and then each catalog's own
  models, in catalog order. The existing order (driver defaults across instances first) is unchanged.
- `TextGeneration.generate` passes each snapshot's model slugs and prefers, in order, the thread's own
  model (`ThreadTitleGenerationInput.threadModelSelection`, set by `ThreadTitleRegenerationService`) and then
  `defaultModelSelection`.
- An unregistered selected instance (for example `codex` in a build without Codex) now counts as unusable
  and falls back, instead of failing with "No provider instance registered".

## 2. Work keeps T3's sidebar panel and rows

- `SidebarThreadRow`: the `chatLikeCard` flattening (11-27) is gone. Work rows are T3's card again: draft
  indicator, project favicon and name, pin, provider stack, status, hover Settle and Snooze. Work hides
  only the code-only parts: the PR badge, the issue badge (and its issue-state fetch), the diff count and
  terminal status. The hover card also drops branch, worktree, branch mismatch, the PR list and terminal
  status in Work.
- `Sidebar`: Work no longer forces T3's Labs "project folders" layout (`useWorkProjectFolders`, 11-28).
  It is T3's own panel, Active, Pinned, Working and Settled shelves included, and it honours the Labs toggle
  like Code. The project filter still works. **This reverses the 11-28 "sessions grouped by project"
  default** because of the owner's newer instruction. To restore it, put `useWorkProjectFolders` back
  around `boringSidebarEnabled` in `Sidebar.tsx`.
- These already followed the rule and are unchanged: `SidebarChrome` hides Pull requests and Issues
  outside Code. The plus menu drops "New thread in a worktree" in Work. Work says "session".

## 3. Work's Summary card stays on screen like Code's

`WorkThreadDetailsPanel` no longer passes `hideWhenEmpty`. It is Code's `ThreadDetailsCard`: inline on wide
viewports while the panel is open, toggled by the top-right button, a popover on narrow screens. It shows:

1. **Open in**: the thread's folder through `OpenInPicker` (panel mode, same props and shortcut rule as
   Code), when the picker applies and the thread has a folder.
2. **Models & helpers**: `ThreadRelationshipsPanel` (`presentation="work"`) now always shows the **Lead**
   row with the thread's model, helpers or not. Helpers, earlier helpers and side chats follow.
3. **Automations**, when present.
4. **Usage limits** and **Context window**, off by default as in Code.
5. **Choose what to show**, if every section is hidden.

It never shows environment or worktree, scripts, branch, Git actions, changes, repositories or servers.
Right-clicking the card toggles `WORK_THREAD_DETAILS_ITEMS`: Open in editor, Automations, Models & helpers
(the lineage item, relabelled), Side chats, Usage limits, Context window. These are the same client
settings keys Code uses.

i18n: the removed empty hint ("Helper models this chat brings in will appear here.") is deleted from all 11
catalogs. Every other string reuses an existing key, including "Models & helpers", "Workspace" and
"Choose what to show".

## Verification (2026-12-06, Asia/Ho_Chi_Minh, Node 24.21)

| Check            | Command / scope                                                                                                                                                                                                                                  | Result                                                                                                                                                  |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------ | ------------------------------------------------------------------------------------------------------------------------------------------------------- |
| server tests     | `vp test run` ThreadLaunchService, ThreadTitleRegenerationService, ThreadForkService, SubagentProjection, runtimeLayer, `src/textGeneration`, GitManager, `src/speech`, PullRequestReviewGuideService, providerMaintenanceRunner, serverSettings | 27 files, 822 passed                                                                                                                                    |
| shared tests     | `vp test run src/serverSettings.test.ts src/projectSettings.test.ts`                                                                                                                                                                             | all passed                                                                                                                                              |
| web tests        | WorkThreadDetailsPanel, ThreadRelationshipsControl, ThreadDetailsCard, SidebarThreadHeader, WorkSessionChips, workMode.logic, workProjects.logic, Sidebar.browser, Sidebar.workRows (new), WorkProjects, WorkProjectsScratch, OpenInPicker.logic | 12 files, 65 passed                                                                                                                                     |
| ChatView.browser | full file                                                                                                                                                                                                                                        | 18 passed. 1 failed, also on base `a587173363`: "a shortcut conditioned on rightPanelOpen…" times out with the full file and passes alone               |
| typecheck        | `effect-tsgo tsrs --noEmit` in apps/server and apps/web; `pnpm --filter` shared, provider-core, contracts                                                                                                                                        | 0 errors                                                                                                                                                |
| fmt / lint       | `vp fmt` / `vp lint` on changed files                                                                                                                                                                                                            | clean                                                                                                                                                   |
| i18n             | `gt generate --ignore-errors` compared with en.json                                                                                                                                                                                              | no new missing or stale keys. `i18n:check` is red on base (gt syntax errors in WorkflowRunsView and the multiple-accounts FAQ link; mobile "Work tool") |
| knip hook        | pre-commit `knip:check`                                                                                                                                                                                                                          | skipped: red on base (11 unused files, 21 unused exports, none from this branch)                                                                        |

New regression tests:

- Work starter `"Untitled"` and `"New thread"` threads seed and generate on the first message; a renamed
  `"Untitled"` keeps its name.
- A legacy `"Untitled"` thread with history regenerates once on its next message and not after.
- A workFormat launch is titled `"New thread"`.
- OpenCode with only Atum models and Codex unregistered titles with the first listed text-capable model,
  or with the thread's model when given.
- Shared fallback unit tests for listed and preferred models.
- Work rows keep the card and project name and hide the issue badge; Code shows it.
- The Work Summary stays visible on a single-model chat with a Lead row, shows Open in, offers Choose what
  to show, and its menu has six items.

## Follow-ups

- `ThreadDetailsCard`'s `hideWhenEmpty` prop now has no production caller. Remove it with its tests, or
  keep it for a future empty-collapsing card.
- Threads already stuck at a localized "Untitled" (non-English UI) do not match the legacy rule. A rename
  or "Regenerate title" fixes them.
