# W1a company run lifecycle · 2026-12-14

Local functional review of REQ-SPACE-WORK-SPLIT-01 Phase 2 on top of `56ec06a06e`.

The orchestrator now runs the queue's native hold checks before asking Desktop to
open a reservation. A withdrawal reselects the next eligible run under the same
thread lock, including when the user selected a specific run. A steering restart
rechecks the original run ID and actor before replacing the active attempt.

Workspace setup can execute project scripts, so its initial check remains in
place. Release checks the same run again. When Desktop refuses release, the
command records successful setup, a cancelled run, attempt and node, and a
terminal withdrawal notice in one commit. No provider start is scheduled. This
uses the native terminal reaction to advance waiting work.

The W1a orchestration fixture reproduced a reservation request on a held queue
and an exception on refused release before the fix. All five cases passed locally
on Node 24.21.0 after the fix, including a rejected restart and concurrent
dispatches competing for the last thread and actor slots. Server typecheck and
focused lint passed. The fixture uses an in-memory database and a fake Desktop
gate. Live Desktop reservation and settlement remain integration work.
