# Atum Work 0.1.57 Wave 6 review

Reviewed `2594ada9b0..8f01dac557` (Wave 6, 13 upstream files restored behind wrappers) against
upstream `v0.1.17`. Fixes are in one stacked commit on `feat/work-wave6-0157`. The fork surface
stays at 55 modified upstream files and 0 deleted; every file touched here was already modified
or is fork-owned.

## Corrections

- **Platform launch contract on `/mcp`.** Wave 6 pruned the programmatic input properties from
  every advertised schema and dropped the `work-learning-v1` marker from the `t3_thread_launch`
  description to match the upstream context budget. The Atum platform relay reads `tools/list`
  and refuses to launch, attach servers, or use the fast path without them. The non-Work `/mcp`
  transport now advertises them again (`AtumAdvertiseProgrammaticMcpFields`). The Work agent view
  and the upstream budget measurement stay pruned, so `agentContextBudget.json` is unchanged.
- **Self-update trial order.** `launcher.prepareTrial` commits the update trial, so it runs after
  the HTTP listener is up again, as upstream does, instead of concurrently with the wait.
- **Native consent binding.** `exchangeCode` dropped the consent binding before upstream had
  spent the code. A malformed first request (for example no `code_verifier`) then let a valid
  retry mint a session without `nativeForwardConsent`. The binding is now removed only inside
  the consent hook.
- **Deliverable receipt.** Nothing recorded `workDeliverableId` on the run any more, so the chat
  never showed the deliverable receipt. Finalization writes it from the pinned run, and every run
  is pinned so host-synced deliverables from non-normal turns are found.
- **Edit journal cursor.** The manual-edit journal was acknowledged whenever `startRootRun`
  returned, including after a failed or cancelled dispatch, which lost those edits. It is now
  acknowledged when the provider accepts the turn.
- **Steer working directory.** Steer context takes the cwd from the live provider session again,
  not from the thread's worktree path.
- **Migration 009.** The partial index predicate used a bare `json_extract`, which fails the
  migration (server does not start) and later writes when a thread payload is not valid JSON. It
  now guards with `json_valid`, as upstream's payload indexes do.
- **Pi extension.** The Atum file-system wrapper was provided when a session opened, after the
  upstream adapter had already captured the stock file system, so Pi sessions got the stock
  extension. It is now provided when the driver is created.
- **OpenRouter Free pricing policy.** The policy plugin was verified on a second server owned by
  the wrapper, not on the server that runs sessions. Every server this instance starts is now
  verified before it is handed out.
- **Type errors.** `setManagedRelaySession` return type and a `null` parent check in
  `packages/client-runtime`.
- **Stale tests.** `ProviderTurnControlService.test.ts`, `WorkJournalCursor.test.ts` and
  `handlers.atum.test.ts` still exercised the base layers and failed; they now use the wrappers.

## Verification

Run with Node 24 and the workspace `vp` 1.9.0, no dependency install, no build, no push.

- `fork-check.mjs`, `fork-surface.mjs --check`, `brand.mjs --check`, `verify-web-anchors.mjs`,
  and `node --test` for brand, pruneBetterOfficeRuntime and fork-surface: see the commit's
  handoff report for the exact-commit results.
- Typecheck (`effect-tsgo vp check`) reports no errors in `apps/server`. The remaining errors are
  in files this branch does not change and come from the filtered `node_modules` of this checkout
  (`gt-react`, `gt-i18n`, `alchemy`).
- New or extended tests: `AgentContextBudget.atum.test.ts` (platform contract),
  `McpHttpServer.nativeConsent.test.ts` (binding survives a malformed exchange),
  `RunFinalizationService.atum.test.ts`, `AtumMigrations.test.ts`, `AtumPiDriver.test.ts`,
  `AtumOpenCodeDriver.test.ts`.

## Known, not changed

- These server tests fail on this Mac before and after this commit and touch no Wave 6 file:
  `ProviderTurnStartService.test.ts` (targets behaviour now in wrappers, not in the CI list),
  `Orchestrator.control-reads.test.ts` (needs Node 26), `AgentSessionScanner.test.ts`
  (`/private/var` path), `AntigravityInstallation.test.ts` (timeouts), `ClaudeSkills.test.ts`.
- Follow-ups, not release blockers: the model-unavailable pre-check in `workTurnStartWrapper.ts`
  emits failure events without `node.updated` or analytics; the Work starter is prepared after
  thread creation; OpenRouter Free runs two OpenCode server processes; the Pi extension is
  rewritten on every session open; `ws.ts` reads `DesktopPeerSessionManager` with
  `serviceOption`, which fails open if the layer is ever omitted.
