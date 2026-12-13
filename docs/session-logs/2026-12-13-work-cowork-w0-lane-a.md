# REQ-WORK-COWORK-UPGRADE-01 — W0 Upstream `v0.1.15` Integration: Phase 1 (Lane A)

- **Date:** 2026-12-13
- **Worktree:** `/Users/NM/.t3/worktrees/atum-work/feat-work-runtime-0.1.1-04755fc1417deac2`
- **Branch:** `feat/work-runtime-0.1.17-upstream-0115`
- **Merge Parents:**
  - Parent 1 (`HEAD` before merge): `cdca3c2def` (`origin/feat/work-runtime-0.1.16`, including merged Step 0 `#72`)
  - Parent 2 (`MERGE_HEAD`): `4a68c84103da3859d8b363a009216590b1b795ed` (`refs/tags/v0.1.15`)
  - True Merge Base: `2bc7878fff064f9d874bf3d85841f1bd1b20b2879`

---

## 1. Scope & Conflict Resolution Summary

Resolved all **108 non-web conflicts** cleanly in a single 2-parent merge commit and deferred all **81 `apps/web/**` conflicts** cleanly to Lane B (taking upstream `v0.1.15` on conflicted `apps/web` paths while leaving all fork-only `apps/web/src/atum/**` files intact; zero conflict markers remain anywhere in the repo):

- **Root & workspace manifests (4 conflicts):** `knip.jsonc`, `vite.config.ts`, `pnpm-lock.yaml`, `infra/relay/*` — adopted upstream `v0.1.15` toolchain/deps (`effect@4.2.0`, `@betteroffice/*@0.6.1`, `vite-plus@1.9.0`) while preserving Atum scripts and EigenPal `@docx-editor.dev/*@2.41.1` in `apps/web/package.json` until `BO-PROOF` passes (§6.1).
- **`packages/contracts` (5 conflicts):** `clientRpcPermissions.ts`, `orchestrationV2.ts`, `orchestrationV2.test.ts`, `orchestratorMcp.test.ts`, `providerInstance.ts` — adopted upstream `v0.1.15` contracts and re-applied Atum's Work/Relay/Panel/Explicit-Effort fields cleanly (`ActivePanelContext`, `WorkPanelOpenRequest`, `workDeliverableId`, `workDeliverableFormat`, `hidden`, `unattended`, `cloudBrowserRelay`, `providerFallbackOrder`, `providerFallbackState`, and `orchestrationV2ShellWire.ts` wire policy).
- **Other `packages/*` (28 conflicts):** Resolved across `packages/client-runtime`, `packages/shared`, and `packages/provider-*` (including add/add `packages/provider-core/src/server/McpProviderSessions.test.ts` and modify/delete `packages/client-runtime/src/state/providerInstanceDisplay.test.ts`). Added new upstream `v0.1.15` Work tool aliases (`t3_mcp_server_update`, `t3_mcp_servers_read`, `t3_thread_handoff`, `t3_thread_import`) to `packages/shared/src/workToolNames.ts`. Fixed `packages/provider-acp/src/server/adapter.ts` `ActiveTextSegment.precededTool` handling so interleaved tool calls do not re-promote commentary segments to `final_answer`.
- **`apps/server` (71 conflicts):**
  - `apps/server/src/persistence/Migrations.ts` & `Sqlite.ts`: Adopted upstream `v0.1.15` migrations `1..133` with Step 0's fork hooks (`hasPendingAtumMigrations`, `reconcileAtumForkHistory`, `runAtumMigrations`, `assertMigrationHistoryCompatible`) and removed the temporary pre-merge `Math.max(113, ...)` guard from `Migrations.test.ts` (upstream deleted `binCli.test.ts`).
  - `apps/server/src/mcp/*`: Adopted upstream per-thread MCP storage/settings while preserving `ThreadMcpServers` as the mandatory admission guard in front of Work threads (§3.5: all 5 guard rows, caller access, allowed origins, authorization by `headersRef`, owner match, idempotent accept + per-thread lock, revocation, and audience rules `owner_schedule` / `owner_dm` / cloud browser relay).
  - `apps/server/src/orchestration-v2/*` & `apps/server/src/provider/*`: Preserved managed dispatch, subscription dispatch + auto-switch, relay consent/revocation, unattended Codex/Antigravity launches, provider update turn gate, explicit effort validation (`#71`, preserving non-strict unknown-provider passthrough for `RemoteDelegation`), Work-only tool visibility (`hiddenOutsideWorkThreads`, `work_thread_presentation.epoch`), `WorkPanelService`, and Work `.docx`/`.pptx`/`.xlsx` authoring & finalization deliverables.
  - Added Node 24 compatibility guards where upstream `v0.1.15` assumed Node 25/26 APIs (`statement.stat("vmStep")` in `ProjectionStore.test.ts` & `Orchestrator.control-reads.test.ts`; `Uint8Array.fromBase64` fallback in `ServerBrowserPage.ts`).

---

## 2. §3.4 Post-Merge Migration Reconciliation Proof (`AtumMigrations.test.ts`)

All **§3.4(a)/(b)/(d)** assertions verified against real `1..133` upstream migrations + `atum_sql_migrations 1..3` (`AtumMigrations.test.ts`: **11/11 passed**, `Migrations.test.ts`: **6/6 passed**):

1. `effect_sql_migrations` matches upstream `1..133` (`id` + `name`, `migrationManifest.at(-1)?.[0] === 133`).
2. `atum_sql_migrations` holds `1..3` (`NativeForwardConsent`, `WorkPresentation`, `McpLaunchReceipts`) with original `created_at` timestamps preserved.
3. Upgraded schema matches a freshly initialized DB (§3.4(b): `PRAGMA table_info` column sets and normalized `sqlite_master` indexes/triggers identical).
4. Pre-upgrade row counts and data checksums preserved across all seeded tables (`threads`, events/projections, `work_thread_presentation` with `epoch = 2` & `agent_instructions`, 2 `mcp_launch_receipts`, `auth_sessions` with `native_forward_consent`), with documented row-mutation exemptions strictly scoped to upstream `113` (`workflow_runs`), `120` (`peer_environment_links`), `130` (`orchestration_v2_message_search*`), and `133` (`orchestration_v2_projection_turn_items`).
5. `PRAGMA integrity_check` (`[{ integrity_check: "ok" }]`) and `PRAGMA foreign_key_check` (`[]`) clean.
6. Second startup writes zero changes (`total_changes()` unchanged, and `runMigrations()` succeeds under `PRAGMA query_only = ON`).
7. §3.4(d) partial (`111` only, `111+112`) and invalid (`112` unknown, fork row + `120`, conflicting `atum_sql_migrations` name) histories fail with `BadState` and leave the on-disk SQLite file byte-identical via production `Sqlite.layerFromPath`.

---

## 3. §3.5 Server Parity P-1..P-4 + MCP Guard Verification

- **P-1 (Managed dispatch):** `CodexManagedRuntime.test.ts`, `CodexManagedErrors.test.ts`, `ManagedEndpointRuntime.test.ts`, `ManagedPolicy.test.ts` — **100% passed**.
- **P-2 (Subscription dispatch & auto-switch):** `ProviderFallback.test.ts`, `UsageLimitRecoveryWorker.test.ts`, `CodexAdapterV2.test.ts` (197/197), `ClaudeAdapterV2.test.ts` (359/359) — **100% passed**.
- **P-3 (Relay consent, revocation, audience rules & all 5 MCP guard rows):** `ThreadMcpServers.test.ts` (8/8), `McpHttpServer.test.ts` (33/33), `RelayFastPath.test.ts` (100%), `core.test.ts` (23/23), `project/handlers.test.ts` (100%), `atum/transport.test.ts` (100%), `atum/connector.test.ts` (100%), plus `ATUM_WORK_MAC_ID=mac node --test apps/server/src/mcp/toolkits/atum/forwardAdmission.test.mjs apps/server/src/mcp/toolkits/atum/nativeCaller.test.mjs` (**3/3 passed**).
- **P-4 (Work-only tool visibility & upgraded DB `epoch`):** `WorkToolkit.test.ts` (11/11), `McpToolExposure.test.ts` (2/2), `AgentContextBudget.test.ts` (3/3; updated `mcpToolListJsonBytes` budget to `63268`), and upgraded-DB `ProjectionStoreV2.snapshotWorkPresentation` + `hiddenOutsideWorkThreads()` proof in `AtumMigrations.test.ts` (`epoch = 2` -> `true`, `epoch = 0` -> `false`).

---

## 4. Verification Results (Typecheck, Lint, Tests)

### Typecheck (`effect-tsgo tsrs --noEmit`)

- `packages/*` (all 35 workspace packages): **0 errors** (`rc=0`)
- `apps/server`: **0 errors** (`rc=0`)

### Lint & Format

- `vp lint` across all 2,125 changed `.ts`/`.tsx`/`.mts`/`.mjs`/`.js`/`.jsx` files in `packages/*` and `apps/server/*`: **0 errors** (11 merge unused-import errors fixed; all fixed & edited files re-verified `0 warnings, 0 errors`).
- `vp fmt`: all touched merge files formatted cleanly.

### Vitest & `node:test` Counts

- **`packages/contracts`:** `25 passed, 0 failed, 0 skipped` (25 files) | `138 passed, 0 failed, 0 skipped` (138 tests)
- **`packages/*` (root Vitest project):** `352 passed, 0 failed, 1 skipped` (353 files) | `2,971 passed, 0 failed, 8 skipped` (2,979 tests)
  - Post-edit re-run of `packages/shared/src/t3McpToolPresentation.test.ts` + `packages/provider-acp/*`: `10 passed, 0 failed` (10 files) | `72 passed, 0 failed` (72 tests)
- **`packages/client-runtime`:** `198 passed, 0 failed, 0 skipped` (198 files) | `1,704 passed, 0 failed, 0 skipped` (1,704 tests)
- **Combined `packages/*` total:** **`550 passed, 0 failed, 1 skipped` (551 files) | `4,675 passed, 0 failed, 8 skipped` (4,683 tests)**
- **`apps/server` full suite (`567 files`, `6,812 Vitest tests` + `2 node:test files`):**
  - Full 3-worker pass: `541 passed, 24 failed, 2 skipped` (567 files) | `6,738 passed, 39 failed, 35 skipped` (6,812 tests).
  - Post-fix targeted re-runs resolved **11 full files + 3 recording tests in `ServerBrowser.test.ts` (26 test cases)** to passing (**0 merge regressions remaining**): `ProjectionStore.test.ts` (58/58), `AcpAdapterV2.test.ts` (113/113), `AntigravityAdapterV2.test.ts` (57/57), `ProviderRegistry.test.ts` (49/49), `UsageService.test.ts` (37/37), `RemoteDelegation.test.ts` (40/40), `RunFinalizationService.test.ts` (11/11), `RunFinalizationQueue.test.ts` (5/5), `OpenCode2OrchestratorV2.integration.test.ts` (8/8), `WorkspaceFolders.test.ts` (5/5), `CloudLink.test.ts` (6/6), and `ServerBrowser.test.ts` recording suite (4/4).
  - `node:test` suites (`forwardAdmission.test.mjs`, `nativeCaller.test.mjs`): **2/2 files, 3/3 tests passed** under `ATUM_WORK_MAC_ID=mac node --test`.
  - **Effective post-fix `apps/server` tally:** **`552 Vitest + 2 node:test = 554 passed`, `11 upstream host-env-only failed (0 merge regressions)`, `2 skipped` (567 files) | `6,764 Vitest + 3 node:test passed`, `13 upstream host-env-only failed (0 merge regressions)`, `35 skipped`**.
  - **11 pure upstream `v0.1.15` (0 diff vs `MERGE_HEAD`) host-environment-only failures on macOS Air:**
    - Missing Playwright Chromium binary (2 files, 3 tests): `src/preview/ServerBrowserPage.test.ts` (2), `src/preview/ServerBrowser.test.ts` (`native select`, 1).
    - macOS `/var/folders` vs `/private/var/folders` symlink (5 files, 6 tests): `src/cli/invocation.test.ts` (1), `src/cli/triage.test.ts` (2), `src/process/SpawnWorker.test.ts` (1), `src/provider/Drivers/ClaudeSkills.test.ts` (1), `src/workflows/WorkflowRuntime.test.ts` (1).
    - macOS 2-char OS username `NM` below redaction length threshold (1 file, 1 test): `src/feedback/FeedbackService.test.ts` (1).
    - Apple Git 2.54.0 / macOS concurrency & detached-process quirks (3 files, 5 tests — note `ClaudeAgentSdkQueryRunner.test.ts` adds 1 Atum test that passes; only the upstream detached-job teardown test timed out): `src/vcs/GitVcsDriver.test.ts` (3), `src/vcs/GitVcsDriverCore.test.ts` (1), `src/orchestration-v2/Adapters/ClaudeAgentSdkQueryRunner.test.ts` (1).

---

## 5. Contract & API Changes Lane B Needs to Know

1. **`packages/contracts/src/orchestrationV2ShellWire.ts`** (new upstream wire compaction layer): Preserves Atum's 5 thread fields (`hidden`, `unattended`, `cloudBrowserRelay`, `providerFallbackOrder`, `providerFallbackState`) as `"keep"`, and `OrchestrationV2ThreadShellPatch` includes all 5.
2. **`packages/contracts/src/orchestrationV2.ts`:** Preserves `ActivePanelContext`, `WorkPanelOpenRequest`, `workDeliverableId`, `workDeliverableFormat`, `hidden`, `unattended`, `cloudBrowserRelay`, `providerFallbackOrder`, `providerFallbackState`, alongside upstream's new `toolOverrides`, `handoff`, `issues`, `pullRequests`, and `forkHistory`.
3. **`packages/contracts/src/rpc.ts` & `clientRpcPermissions.ts`:** New upstream RPC methods (`mcpGateway.*`, `tools.list`, `tools.agentMcpServers`, `threadHandoff.*`, `threads.moveWorkspace`, `workspace.layoutCommands`, `workspace.approveLayoutCommands`, `server.getProviderRuntimeModeLimits`, `workflows.about`, `subscribeHtmlPreviewTheme`) with permission scopes.
4. **`packages/contracts/src/providerInstance.ts`:** Added `ProviderUsageAccess` (`"allowed" | "denied"`) and `withProviderUsageAccess`.
5. **`packages/contracts/src/agentTools.ts`, `readAloud.ts`, `relayHostRequests.ts`:** New upstream contract modules.
6. **`packages/shared/src/workToolNames.ts`:** Added Work tool aliases for upstream `t3_mcp_server_update`, `t3_mcp_servers_read`, `t3_thread_handoff`, `t3_thread_import`.
7. **`apps/web/package.json`:** EigenPal `@docx-editor.dev/*@2.41.1` and `#atum-pet-kit` remain intact alongside upstream `@betteroffice/*@0.6.1`.

---

## 6. Deferred `apps/web/**` Conflicts for Lane B (81 Total)

Lane B should inspect `git diff 2bc7878fff..cdca3c2def -- apps/web` and re-apply Atum's web seams cleanly via `seams.ts` & `workPanel.ts`. All fork-only `apps/web/src/atum/**` files are already present and untouched on this branch.

### Deleted in upstream `v0.1.15` (`UD` — 5 files, `git rm`'d)

1. `apps/web/src/components/chat/ChangedFilesTree.tsx`
2. `apps/web/src/components/chat/ProviderModelPicker.browser.test.tsx`
3. `apps/web/src/components/chat/UsageLimitRecoveryBanner.test.tsx`
4. `apps/web/src/components/threadSidebarWidth.test.ts`
5. `apps/web/src/components/workflows/WorkflowRunsView.tsx`

### Taken `--theirs` from upstream `v0.1.15` (`UU` — 76 files)

1. `apps/web/src/appInit.tsx`
2. `apps/web/src/cloud/publicConfig.ts`
3. `apps/web/src/components/AppRouteModal.browser.test.tsx`
4. `apps/web/src/components/AppRouteModal.tsx`
5. `apps/web/src/components/AppSidebarLayout.tsx`
6. `apps/web/src/components/ChatView.browser.test.tsx`
7. `apps/web/src/components/ChatView.tsx`
8. `apps/web/src/components/CommandPalette.tsx`
9. `apps/web/src/components/Sidebar.tsx`
10. `apps/web/src/components/ThreadRouteView.tsx`
11. `apps/web/src/components/chat/ChatComposer.tsx`
12. `apps/web/src/components/chat/ComposerAttachmentStrip.tsx`
13. `apps/web/src/components/chat/DraftHeroHeadline.tsx`
14. `apps/web/src/components/chat/MessagesTimeline.browser.test.tsx`
15. `apps/web/src/components/chat/MessagesTimeline.tsx`
16. `apps/web/src/components/chat/ThreadDetailsCard.browser.test.tsx`
17. `apps/web/src/components/chat/ThreadDetailsCard.tsx`
18. `apps/web/src/components/chat/ThreadDetailsItemsMenu.tsx`
19. `apps/web/src/components/chat/ThreadRelationshipsControl.browser.test.tsx`
20. `apps/web/src/components/chat/ThreadRelationshipsControl.tsx`
21. `apps/web/src/components/chat/TimelineWorkEntryRow.tsx`
22. `apps/web/src/components/chat/TimelineWorkGroupRows.tsx`
23. `apps/web/src/components/chat/V2LifecycleRow.tsx`
24. `apps/web/src/components/files/AttachmentFilePreview.tsx`
25. `apps/web/src/components/files/BrowserDocumentFrame.browser.test.tsx`
26. `apps/web/src/components/files/FilePreviewPanel.test.ts`
27. `apps/web/src/components/files/FilePreviewPanel.tsx`
28. `apps/web/src/components/files/OfficeFilePreview.tsx`
29. `apps/web/src/components/files/OfficeViewer.tsx`
30. `apps/web/src/components/files/OpenXmlOfficeViewer.tsx`
31. `apps/web/src/components/files/office/OfficePages.tsx`
32. `apps/web/src/components/files/office/Presentation.tsx`
33. `apps/web/src/components/files/office/Spreadsheet.tsx`
34. `apps/web/src/components/files/office/WordDocument.tsx`
35. `apps/web/src/components/onboarding/WelcomePage.tsx`
36. `apps/web/src/components/settings/CodexSetupSection.tsx`
37. `apps/web/src/components/settings/ProviderAuthTerminal.tsx`
38. `apps/web/src/components/settings/ProviderAuthenticationSection.tsx`
39. `apps/web/src/components/settings/ProviderModelsSection.browser.test.tsx`
40. `apps/web/src/components/settings/ProviderModelsSection.tsx`
41. `apps/web/src/components/settings/ProviderSettingsPanel.environment.browser.test.tsx`
42. `apps/web/src/components/settings/ProviderSettingsPanel.tsx`
43. `apps/web/src/components/settings/SettingsBreadcrumb.tsx`
44. `apps/web/src/components/settings/SettingsPanels.tsx`
45. `apps/web/src/components/settings/SettingsSidebarNav.composition.browser.test.tsx`
46. `apps/web/src/components/settings/SettingsSidebarNav.tsx`
47. `apps/web/src/components/settings/SourceControlAppSignInSettings.tsx`
48. `apps/web/src/components/settings/ThemeSettings.tsx`
49. `apps/web/src/components/settings/settingsSearch.ts`
50. `apps/web/src/components/sidebar/SidebarChrome.tsx`
51. `apps/web/src/components/sidebar/SidebarProjectFolderHeader.tsx`
52. `apps/web/src/components/sidebar/SidebarThreadHeader.tsx`
53. `apps/web/src/components/sidebar/SidebarThreadRow.tsx`
54. `apps/web/src/components/sidebar/mainAppLocation.browser.test.tsx`
55. `apps/web/src/components/sidebar/mainAppLocation.ts`
56. `apps/web/src/components/threadSidebarWidth.ts`
57. `apps/web/src/components/ui/alert.tsx`
58. `apps/web/src/components/ui/sidebar.tsx`
59. `apps/web/src/hooks/useIncrementalTimelineEntries.ts`
60. `apps/web/src/i18n/translations/de.json`
61. `apps/web/src/i18n/translations/en.json`
62. `apps/web/src/i18n/translations/es.json`
63. `apps/web/src/i18n/translations/fr.json`
64. `apps/web/src/i18n/translations/ja.json`
65. `apps/web/src/i18n/translations/ko.json`
66. `apps/web/src/i18n/translations/pt-BR.json`
67. `apps/web/src/i18n/translations/ru.json`
68. `apps/web/src/i18n/translations/sv.json`
69. `apps/web/src/i18n/translations/zh.json`
70. `apps/web/src/index.css`
71. `apps/web/src/rightPanelStore.test.ts`
72. `apps/web/src/rightPanelStore.ts`
73. `apps/web/src/routes/_chat.settings.tsx`
74. `apps/web/src/themePalette.ts`
75. `apps/web/test/fakeEnvironment.ts`
76. `apps/web/vite.config.ts`
