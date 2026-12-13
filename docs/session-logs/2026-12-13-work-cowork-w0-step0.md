# W0 Step 0: Atum Migration Ledger Split & Upstream `v0.1.15` Audit (`REQ-WORK-COWORK-UPGRADE-01`)

Branch `feat/work-cowork-w0-step0` based on `origin/feat/work-runtime-0.1.16` @ `7da56e8615`.
Plan reference: Rev 4 locked plan (`plan-work-cowork-upgrade-20261208.md`, §3.2 step 5.1, §3.4, §3.5, §3.6).
Scope: pre-merge standalone preparation — upstream `v0.1.15` is **not** merged into HEAD yet.

## 1. `effect/sql/Migrator` `table` Option Verification

- **Current fork tree (`effect@4.1.5`)**: verified directly in `effect/dist/sql/Migrator.d.ts` and `effect/dist/sql/Migrator.js`. `MigratorOptions` accepts `readonly table?: string` (default `"effect_sql_migrations"`). On SQLite it executes:
  ```sql
  CREATE TABLE IF NOT EXISTS <table_name> (
    migration_id integer PRIMARY KEY NOT NULL,
    created_at datetime NOT NULL DEFAULT current_timestamp,
    name VARCHAR(255) NOT NULL
  )
  ```
- **Upstream `v0.1.15` (`4a68c84103`)**: `pnpm-workspace.yaml` pins `effect: 4.2.0` (semver minor within Effect 4.x, preserving `MigratorOptions.table`).
- **Decision**: use `effect/sql/Migrator` directly with `table: "atum_sql_migrations"`, only invoking `Migrator.make({})` when pending Atum migrations exist so read-only startup (`PRAGMA query_only = ON`) takes zero write locks and `total_changes()` stays zero on re-runs.

## 2. Standalone Atum Migration Ledger & Reconciler Delivered

- Moved Atum's 3 fork migrations out of `apps/server/src/persistence/Migrations/` into `apps/server/src/persistence/AtumMigrations/`:
  - `001_NativeForwardConsent.ts` -> `1_NativeForwardConsent`
  - `002_WorkPresentation.ts` -> `2_WorkPresentation`
  - `003_McpLaunchReceipts.ts` -> `3_McpLaunchReceipts`
- Added fork-owned registry and reconciler `apps/server/src/persistence/AtumMigrations/AtumMigrations.ts`:
  - `reconcileAtumForkHistory`: performs read-only validation of `effect_sql_migrations` rows `>= 111` first (zero writes on no-op or `BadState`, leaving on-disk SQLite files byte-identical), then moves matching legacy fork rows (`111/NativeForwardConsent`, `112/WorkPresentation`, `113/McpLaunchReceipts`) into `atum_sql_migrations` (`1..3`) inside a single `sql.withTransaction` via `INSERT OR IGNORE` (preserving `created_at`) and deletes only those exact rows from `effect_sql_migrations`.
  - Rejects with `Migrator.MigrationError({ kind: "BadState" })` naming offending rows for: unknown names at `111..113`, fork rows alongside any row `> 113`, mixed fork + upstream rows at `111..113`, and non-contiguous fork prefixes.
  - `hasPendingAtumMigrations`: counts legacy fork rows at `111..113` or a missing/behind `atum_sql_migrations` table as pending.
  - `runAtumMigrations`: runs pending Atum migrations after upstream migrations complete (skipped when `toMigrationInclusive` is set for partial upstream test seeding).
  - `reconciledAtumForkHistory`: pure helper wired into `apps/server/src/cloud/servicePreflight.ts` (parallel to `reconciledV2PreviewHistory`) so preflight allows pre-upgrade `0.1.35` databases and blocks unknown `111..113` rows.
- Minimal hooks in `apps/server/src/persistence/Migrations.ts`: removed the 3 fork entries (`111..113`), added `hasPendingAtumMigrations()`, `reconcileAtumForkHistory()` immediately before `assertV2MigrationsCanRun`, and `runAtumMigrations()` after the upstream loop (ensuring `DATABASE_MIGRATIONS_FINISHED_MESSAGE` always follows `DATABASE_MIGRATIONS_STARTED_MESSAGE`).
- **Temporary pre-merge test guard (remove during W0 Lane A merge of `v0.1.15`)**: `apps/server/src/persistence/Migrations.test.ts` and `apps/server/src/binCli.test.ts` compute `newerMigrationId`/`futureId` as `Math.max(113, ...migrationManifest.map(([id]) => id)) + 1` (= `114` pre-merge) because `110 + 1 = 111` collides with the reserved Atum fork collision range until upstream `111..133` land. Once `v0.1.15` merges (`head = 133`), take upstream's versions verbatim.

## 3. Read-Only Audit of Upstream `v0.1.15` (`4a68c84103`) Migrations `111`–`133`

Inspected every migration `111`–`133` at tag `v0.1.15` via `git show v0.1.15:apps/server/src/persistence/Migrations/<file>`.

| Id | Name | Objects Touched | Rebuilds `auth_sessions` or Touches Fork Tables? | Row Mutations (for Test 3.4(a) Checksum Exemptions) |
|---|---|---|---|---|
| 111 | `SupersededRunAttemptIndex` | `CREATE INDEX` on `orchestration_v2_projection_run_attempts` | No | None |
| 112 | `LayoutCommandApprovals` | `CREATE TABLE layout_command_approvals` | No | None |
| 113 | `WorkflowSkippedRuns` | `CREATE INDEX` + `UPDATE workflow_runs` | No | Sets `workflow_runs.input_json = NULL` on skipped root runs |
| 114 | `WorkflowRunIndexes` | `DROP INDEX` + 3 `CREATE INDEX` on `workflow_runs` | No | None |
| 115 | `WorkflowRunTags` | `ALTER TABLE workflow_runs ADD COLUMN tags_json` | No | Default `'[]'` on existing rows |
| 116 | `ForkHistoryMembership` | `ALTER TABLE orchestration_v2_projection_threads ADD COLUMN fork_run_ids_json` | No | None (`NULL`) |
| 117 | `WorkflowMailSender` | `ALTER TABLE workflow_mail ADD COLUMN sender_json` | No | None (`NULL`) |
| 118 | `WorkflowPools` | `CREATE TABLE workflow_pool_places` + index | No | None |
| 119 | `WorkflowRunSubject` | 4 `ALTER TABLE workflow_runs ADD COLUMN` + 2 indexes | No | None (`NULL`) |
| 120 | `PeerLinkReachabilityErrors` | `UPDATE peer_environment_links` | No | Clears transient transport/timeout `last_error` values |
| 121 | `AgentFeedbackErrorCode` | `ALTER TABLE agent_feedback ADD COLUMN error_code` + index | No | None (`NULL`) |
| 122 | `WorkflowOpenedRunReceipts` | `CREATE TABLE workflow_opened_run_receipts WITHOUT ROWID` | No | None |
| 123 | `WorkflowRunTagIndex` | `CREATE INDEX` on `workflow_runs` | No | None |
| 124 | `PullRequestThreadIndex` | `CREATE INDEX` on `orchestration_v2_projection_threads` | No | None |
| 125 | `WorkflowRunReferenceLookup` | 2 `CREATE INDEX` on `workflow_run_references` | No | None |
| 126 | `ScheduledTaskPendingOutcome` | 2 `ALTER TABLE scheduled_tasks ADD COLUMN` | No | None (`NULL`) |
| 127 | `ScheduledRunPromptIndex` | `CREATE INDEX` on `orchestration_v2_projection_runs` | No | None |
| 128 | `RunRestartContinuationIndex` | `CREATE INDEX` on `orchestration_v2_projection_runs` | No | None |
| 129 | `PendingSettleScripts` | `CREATE TABLE pending_settle_scripts` | No | None |
| 130 | `CleanMessageSearchIndex` | Recreates triggers & rebuilds `orchestration_v2_projection_message_search` | No | Rebuilds FTS search index (`orchestration_v2_projection_message_search*`) |
| 131 | `WorkflowRunResultPreviews` | `CREATE TABLE workflow_run_result_previews WITHOUT ROWID` | No | None |
| 132 | `DropCommandReceiptSequenceIndex` | `DROP INDEX idx_orch_command_receipts_sequence` | No | None |
| 133 | `StripStoredToolOutputImageBytes` | `UPDATE orchestration_v2_projection_turn_items` & `orchestration_events` | No | Strips unserved inline image bytes from `dynamic_tool` payloads |

**Audit conclusion:**
- **Zero** migrations in `111`–`133` rebuild or alter `auth_sessions`, so `native_forward_consent` is preserved without needing a re-add migration in `atum_sql_migrations`.
- **Zero** migrations touch `work_thread_presentation` or `mcp_launch_receipts`.
- Post-merge test 3.4(a) checksum exemptions are confirmed as: `113` (`workflow_runs`), `120` (`peer_environment_links`), `130` (`orchestration_v2_projection_message_search*`), and `133` (`orchestration_v2_projection_turn_items` / `orchestration_events` `dynamic_tool` image bytes).

## 4. Upstream Stable Tag Check

Checked `git ls-remote --tags https://github.com/pingdotgg/t3code 'refs/tags/v0.1.1*'`:
- **Rev 4 locked target (kept)**: `v0.1.15` (`4a68c84103da3859d8b363a009216590b1b795ed`, 2026-12-08).
- **Newer stable tag observed**: `v0.1.16` (`64fe9a63cd58b36bf61ef950796c1a2f7fcfcbff`, promoted from `v0.1.16-nightly.20261212.6106` on 2026-12-12), with `v0.1.17-nightly.20261213.6145` now active.
- **Recommendation**: Keep Rev 4's locked W0 target at `v0.1.15` so the audited migration surface (`111`–`133`) and contract/conflict baseline stay fixed, then absorb `v0.1.16` immediately after W0 ships as the first weekly intake merge (§3.2 step 6).

## 5. Updated `git merge-tree` Conflict Audit (`HEAD` @ `7da56e8615` vs `v0.1.15` @ `4a68c84103`)

Because `v0.1.15` was fetched shallowly (`3fac5b2ad2`), the trial merge used explicit merge-base `2bc7878fff` (verified ancestor of `HEAD`):
`git merge-tree --merge-base=2bc7878fff --write-tree --messages HEAD v0.1.15`

Fork commits since `2bc7878fff`: **216 total (167 non-merge)** — +9 commits since Rev 4's `f3842fdc37` baseline (`#64` W1a slide persistence through `#71` relay model guard).

Total conflicts: **188** (up +12 from Rev 4's 176): **180 content**, **7 modify/delete**, **1 add/add**.

| Area | Conflicts (Rev 4 @ `f3842fdc37`) | Conflicts (Current @ `7da56e8615`) | Owner Lane |
|---|---:|---:|---|
| `packages/contracts` | ~5 | **5** (4 content, 1 modify/delete) | Step 0 / Pre-lane contract lock |
| `packages/*` (other: `client-runtime` 7, `shared` 6, `provider-*` 15) | ~19 | **28** | Lane A (`client-runtime` coordinated w/ B) |
| `apps/server/src/persistence` | 1 | **1** (`Migrations.ts` — now 3 minimal hooks after Step 0) | Lane A |
| `apps/server/src/orchestration-v2` | 26 | **29** | Lane A |
| `apps/server/src/provider` | 11 | **15** | Lane A |
| `apps/server/src/mcp` | 12 | **12** | Lane A |
| `apps/server` (other) | ~5 | **12** | Lane A |
| `apps/web/src/components` | 55 | **61** | Lane B |
| `apps/web/src/i18n` | 10 | **10** | Lane B |
| `apps/web` (other) | ~10 | **10** | Lane B |
| `root/scripts/other` | ~7 | **5** | Assembly |
| **Total** | **176** | **188** | |

### `packages/contracts` Conflicts (5 files, +170/-2 fork lines across 5 files; 14 total fork-touched contract files)
1. `packages/contracts/src/clientRpcPermissions.ts` (content, fork +12/-1)
2. `packages/contracts/src/orchestrationV2.ts` (content, fork +106/-1 — `ActivePanelContext` & Work fields vs upstream +629)
3. `packages/contracts/src/orchestrationV2.test.ts` (content, fork +45)
4. `packages/contracts/src/orchestratorMcp.test.ts` (modify/delete: deleted in `v0.1.15`, fork +8)
5. `packages/contracts/src/providerInstance.ts` (content, fork +1)

### Modify/Delete (7) and Add/Add (1)
- Modify/delete (deleted in `v0.1.15`, modified in `HEAD`): `apps/web/src/components/chat/ChangedFilesTree.tsx`, `ProviderModelPicker.browser.test.tsx`, `UsageLimitRecoveryBanner.test.tsx`, `threadSidebarWidth.test.ts`, `WorkflowRunsView.tsx`, `packages/client-runtime/src/state/providerInstanceDisplay.test.ts`, `packages/contracts/src/orchestratorMcp.test.ts`.
- Add/add: `packages/provider-core/src/server/McpProviderSessions.test.ts`.

## 6. Updated Lane A / Lane B Effort Re-Estimate (§3.6 Checkpoint)

Rev 4 planning baseline: **4–6 builder-days** across Lane A + Lane B plus 1 assembly/review cycle.

**Re-estimate after Step 0:**
- **Migration risk retired**: zero `auth_sessions` rebuilds in `111`–`133`, `effect/sql/Migrator` `table` option works natively, and `AtumMigrations.test.ts` proves all 6 §3.4 ledger states pre-merge. Remaining post-merge Step 0 work is only wiring the 5 `packages/contracts` conflicts (0.5 day) and re-running test 3.4(a) against a real `0.1.35` binary DB + Mac mini real-data rehearsal (3.4(e)).
- **Lane A (`apps/server` + `packages/*`, 97 conflicts)**: **3.0–3.5 builder-days** (up ~0.5 day from Rev 4 due to +7 conflicts in `orchestration-v2` / `provider` from commits `#65`–`#71`: unattended Codex/Antigravity launches, provider update turn gate, relay model guard). Highest risk remains `orchestration-v2` (29), `provider` (15), and `mcp` (12) + parity proofs P-1..P-4.
- **Lane B (`apps/web`, 81 conflicts)**: **2.0–2.5 builder-days** (up ~0.25 day due to `#64` W1a slide persistence + `#68`–`#70` composer/picker fixes; mostly mechanical once `rightPanelStore.ts` / `FilePreviewPanel.tsx` / `ChatView.tsx` extract into `apps/web/src/atum/seams.ts` & `workPanel.ts` per §3.3 S-1/S-2).
- **Assembly, S-3/S-4 gates, P-1..P-5 parity, and real-data rehearsal (3.4(e))**: **1.0–1.5 builder-days**.
- **Updated total**: **5.0–6.0 builder-days** across parallel lanes (within the upper end of Rev 4's 4–6 day band) + 1.0–1.5 days assembly/parity/review.
