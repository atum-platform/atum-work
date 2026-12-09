# REQ-PROVIDER-AUTO-UPDATE-01: provider installers never overlap a running turn

Branch `fix/provider-update-turn-gate`, base `6e6fb7c9cd` (`feat/work-runtime-0.1.16`). This is the
Work side of Sol R1 P1 #2 on Desktop's `feat/provider-auto-update-idle`.

## Problem

Desktop reads an idle snapshot (`orchestration.subscribeShell`), then calls
`server.updateProvider` on another socket. `ProviderInstallationGate` only covered opening a
provider session (`ProviderSessionManager` → `installationGate.execute(adapter.openSession)`) and
Claude query opens. A turn on an already-open session called `runtime.startTurn` outside the gate,
so a turn started after Desktop's snapshot could run while the installer replaced the binary, on
the updated instance or any instance sharing its installation (same update `lockKey`).

## What changed

- `apps/server/src/provider/ProviderInstallationGate.ts` (same gate, no second lock):
  - `hold(instanceId)`: the turnstile-then-room entry `execute` already uses, but the room permit
    is taken with `Semaphore.takeScoped`. The permit and its release go into the caller's scope in
    one step, so an interrupt cannot leak it.
  - `update` waits at most `DEFAULT_UPDATE_DRAIN_TIMEOUT` (30 s) for running work to drain while it
    holds the turnstile. If work is still running, it returns every drained permit, releases the
    turnstile and fails with `ProviderInstallationBusyError`. It never runs the installer
    alongside a turn. The wait has to be bounded because turns are long-lived (unattended routines
    can run for hours) and can need new work on the same installation mid-turn, such as Claude
    opening a query inside `startTurn` or a parent turn waiting on a delegated child. An unbounded
    wait would block every new turn on the installation for the whole drain and could deadlock.
- `apps/server/src/orchestration-v2/ProviderSessionManager.ts`: the decorated `startTurn` is the
  one entry point for turns on new and existing sessions, and each turn now takes
  `installationGate.hold(runtime.instanceId)` before `markBusy`/`runtime.startTurn`. While an
  update runs or waits, the start waits too (and can still be interrupted). The lease's scope is
  stored per runtime and per busy-turn key, and it lives exactly as long as that key is in the
  runtime's `busyTurns`. `settleTurnLeases` closes leases whose key is gone, and it runs after
  `markIdle` (`turn.terminal`, failed start), after `removeLiveEntry` (release, crash, stream
  failure, stop, `closeInstance`, idle release) and after registration. Failed or interrupted
  starts also close the lease directly through `onError`. A layer finalizer closes whatever is
  left at shutdown.
- `providerMaintenanceRunner.ts` is unchanged. Its `catchCause(recordFailedUpdate)` turns the
  busy error into `updateState.status: "failed"` with the message "Provider work is still running
  on this installation. The update will be retried once it finishes."

## Review round 2 (Sol, P1 on `efe44e1222`) and fix

- P1: `removeLiveEntry` removed the entry and settled its turn leases before `releaseEntry` closed
  the adapter scope. During Force Stop (`ThreadManagementService` stop → `releaseUnlessBusy`), or
  any release with a slow adapter finalizer, a queued installer could start while the provider
  process was still alive.
- Fix (`ProviderSessionManager.ts`): `settleTurnLeases` no longer releases the leases of a removed
  entry until that entry's session scope has closed. The manager records `sessionScopeByRuntime`
  at open and adds a finalizer to the session scope before `adapter.openSession`. Scope finalizers
  run in reverse order, so this one runs after all of the adapter's finalizers. It marks the scope
  closed and settles.
  - Every removal path goes through `releaseEntry` → `closeScopeWithin`. That covers Force Stop,
    detach, `closeInstance`, stream failure/crash, idle release and server shutdown.
  - `closeScopeWithin` forks the close detached, so the leases are released when the close really
    finishes: on time, after the 30 s timeout, after a failed finalizer, or after the releasing
    fiber is interrupted.
  - A finalizer that never finishes leaves its provider process alive. Its installation then stays
    held, and `update` reports busy after the drain rather than overwriting a live binary.
- Regression test: `keeps a released turn's installation share until its provider has stopped`,
  run as `closeInstance` and as an interrupted release. The test harness's hanging adapter
  finalizer can now be resumed (`resumeSessionScopeClose`). The update must not run while the
  finalizer is paused and must run as soon as it finishes. Both cases fail against `efe44e1222`
  and pass with the fix.
- R2 verification: `ProviderSessionManager`, `ProviderInstallationGate`,
  `providerMaintenanceRunner` and `ClaudeAdapterV2` tests: 4 files, 635 tests passed.
  `effect-tsgo tsrs --noEmit`: exit 0 with 0 diagnostics. Lint: exit 0. `fmt --check`: clean.

## Desktop interplay

`coordinator.ts` already skips plans while a sharing instance has a run in flight
(`waiting_for_turn`). Only the snapshot race can reach Work now. In that race the RPC answers
within about 30 s with `failed`, and Desktop's backoff retries it. `wire.ts`'s 10-minute
`UPDATE_TIMEOUT_MS` is not reached. A manual update clicked during a turn gets the same busy
answer and does not hang.

Known follow-up (Desktop, not blocking): Desktop counts that busy answer as a failure for backoff.
A dedicated busy status could map it to `waiting_for_turn` instead.

## Verification (Node 24, local `vp`)

| Check                                                                                                                                                                             | Result                              |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------- |
| `vp test run` `ProviderSessionManager.test.ts`, `providerMaintenanceRunner.test.ts`, `ProviderInstallationGate.test.ts`, `ClaudeAdapterV2.test.ts`, `CodexTextGeneration.test.ts` | 5 files, 675 tests passed           |
| New overlap tests run against the base `ProviderSessionManager.ts`                                                                                                                | 3 of 3 fail (proves the regression) |
| Leak tests with settle and `onError` release removed (mutation)                                                                                                                   | 3 of 3 fail (proves leak detection) |
| `effect-tsgo tsrs --noEmit` (apps/server)                                                                                                                                         | exit 0, 0 diagnostics               |
| `vp lint --report-unused-disable-directives` (changed files)                                                                                                                      | exit 0                              |
| `vp fmt --check` (changed files)                                                                                                                                                  | clean                               |

New regression tests:

- A turn on an already-open session waits for a running update.
- An update requested for a sharing instance (`codex_work`) waits for a running turn on `codex`
  until `turn.terminal`.
- A turn that outlasts the drain gets busy, and the session can still start turns afterwards.
- A failed start, an interrupted start and a released session each free the lease.
- At gate level: `hold` with queueing behind a waiting update, and the drain timeout returning
  every permit.
- At runner level: busy without running the installer while a sharing instance holds the
  installation.
