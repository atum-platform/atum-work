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

## Cross-family security review (Claude Opus 5.5, single pass)

Reviewed the door's authorization, crypto and contract boundary against plan
§6.5–§6.9, §7.3, §9–§11 and Desktop `origin/main` `c50109314` (`protocol.ts`,
`admission.ts`, `connector/http.ts`, `owner-session.ts`, `host-statement.ts`).
Two P1 defects were fixed:

- **Answer digest ambiguity.** `answersSha256` was checked against the raw bytes
  of the first top-level `"answers"` key, while the answers actually converted
  came from `JSON.parse`, which keeps the last duplicate. A body altered in
  transit with a second `"answers"` key kept a valid signature but delivered
  different answers. The raw extractor now refuses a duplicated key, and the
  door converts the parsed digest-covered bytes only.
- **Admission cache bound to an unverified field.** The 1 s positive admission
  cache was keyed by the assertion's `jti`, read without verification, so a
  different assertion naming the same `jti` could reuse a verified answer. The
  key now also carries the SHA-256 of the whole assertion.

Noted, not changed (P2): the door also accepts Ed25519 phone signatures, while
Desktop accepts P-256 only. Desktop never issues a non-P-256 key, so the branch
is unreachable. The 200 focused tests, typecheck, repo lint (0 errors) and
`fork-surface --check` pass on Node 24.
