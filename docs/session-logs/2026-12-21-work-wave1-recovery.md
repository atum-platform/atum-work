# Work Wave 1 recovery and consent review

Local review of 0cb8175354f9 for REQ-DESKTOP-WORK-10X-LEANDOWN-01 and REQ-WORK-MOBILE-T3-SYNC-01. No deployment.

## Save recovery

The post-rename insert allowed two paths to publish the same request and left no replay record after a process crash. Startup also removed unrelated files matching the temp naming convention. The writer now opens an exclusive random temp, records the prepared request and its exact path in one WAL transaction, writes and syncs the contents, then publishes and finalizes the request and any live reconciliation in a second transaction. The existing recovery code handles both new and legacy rows. Only explicitly supplied roots get a recursive orphan sweep. A crash before registration can leave an empty random temp, which does not block a retry.

The two directory syncs protect the recovery decision based on the staged name and the final publication. History is synced before pruning. The shared connection stays at the server default WAL NORMAL. This covers process restarts. As with other server transactions, a power loss before checkpoint can roll back recent log entries, including live dispatch state.

## Office and consent

Concurrent Office calls share a per-thread queue. Shutdown rejects new calls and drains active work before closing handles. Failed client setup closes acquired resources. The static catalog still loads without the Office runtime.

The 20-second cache applies only to local private snapshots. The host can revoke without rewriting that file, so connector-backed admissions query the host each time. Local reads check file identity, permissions and nanosecond timestamps and refuse symlinks.

## Verification

Before the fix, focused tests reproduced cross-path duplicate publication, loss of the post-rename replay record, deletion of an unrelated file and closure of a busy session. The corrected focused run passed 26 tests including a temporary connector revocation check. The two Node suites passed four tests. Final revision verification belongs to the coordinator handoff.

## Wave 2A follow-up on the same Work runtime

Review of 12a2b2648474 reproduced a Company Mode WebSocket upgrade for an unknown subject on loopback. Both ticket and direct upgrades now require a recognized local bootstrap or development session. Resolver attribution uses the same positive check. Company startup also retires Personal Desktop peer grants and sessions. Personal Mode keeps native T3 pairing and sync.

Company Door list, detail and event rows now share the batched query and the native shell count that excludes rolled-back and held items. A replay computes its current row once. Thread events still use the native per-thread event stream. Desktop scope changes and member erasure invalidate waiting reads separately. The auth integration test covers direct and ticket credentials. A SQLite fixture checked the three queries with foreign rows, pending requests, nonblocking messages and rollback.

Chromium reproduced immediate restore during a pending DOCX replacement sending a valid document into read-only fallback. The studio serializes those loads and drains them before worker teardown. The browser fixtures now exercise the BetterOffice canvas and restrict the no-Undo assertion to recovery controls. The disabled studio returns control to the upstream viewer. An engine refusal shows the read-only notice.

Node 24.21.0 lacks the SQLite statement.stat method used by one additional projection performance test. The other 59 projection tests and all 10 Company Door tests passed in that run. The coordinator handoff carries the final revision checks.
