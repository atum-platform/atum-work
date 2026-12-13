# RD-7 W-U3b phone detail and command outcomes

The native bounded snapshot keeps pending request cards in `turnItems` after they leave
`visibleTurnItems`. Phone detail now includes these retained local cards once, so a
thread marked `needs_you` still presents its question or approval after a long turn.
History continues to use the native cursor.

The outbox can finish without appending a thread event. Event cursors now carry the
IDs of projected requests still awaiting delivery. When their status changes, the
next poll returns the existing `replaced` response and the client reloads detail.
This can take one long-poll interval. No synthetic sequence is allocated.

New dispatches use the stored events returned by the native command. Recovery still
reads events by command ID. Missing event history yields an unknown outcome, since
the current run may have moved on since the command committed.

The offline HTTP and SQLite tests reproduced a missing pending question after 80
later items, stale delivery after outbox settlement, and a queued result without
the original event. The six focused tests passed after the fixes, including the
failed-delivery path through a replay cursor. Live Desktop and iPhone acceptance
and an independent security review remain outstanding.
