# Company Door review · REQ-SPACE-WORK-SPLIT-01 W1b

Reviewed the local build at `5df3655909` against the frozen Company Work v1
pack pinned at `ea76cb7fee5e2e4ba2ffccdc61c5922f15fee125c747ab65e9235985fb525ffc`
and the Desktop host and connector.

Adding the production-style wildcard web route to the HTTP fixture reproduced
HTTP 200 for both the Personal phone path in Company Mode and the unmounted
Company Door. The router now captures Company Mode during layer construction
and returns 404 before the web fallback. Local controls and the identity alias
share the company bearer check. Only the dedicated company connector settings
are used, and unmounted children do not register a scope poller.

W1a stores queued messages before creating timeline items. Detail and event
replay now project these messages and pre-start withdrawals from their runs.
Stop and activeRunId use native interruptible run states, including waiting.
History uses positions from the full visible timeline because the snapshot
window renumbers its rows. The SQLite erasure receipt and attribution scrub
commit together. Late action and resolver writes consult the erasure ledger
within the write. Reads redact actor references if that ledger cannot be read.
The native event log remains intact.

The W1b suite passed on Node 24, including 133 items across history pages,
erasure during settlement, queued and withdrawn event replay, the HTTP shell
fallback and a waiting run. Direct fixture comparisons matched all seven
actions, six host operations, eight auxiliary domains including HostStatement,
four valid JWT parses and all 15 Door refusal statuses. The HTTP tests use a
loopback connector fixture. Live Desktop and Platform integration, including
custody discharge and Personal acceptance floors, belongs to the assembled
host rollout. AllowOnce and Answer remain disabled.
