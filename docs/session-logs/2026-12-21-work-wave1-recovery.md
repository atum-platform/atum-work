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
