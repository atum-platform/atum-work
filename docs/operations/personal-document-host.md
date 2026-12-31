# Verify the personal document host

This is a private, disabled-by-default Work integration for one synthetic document. It adds no listener, MCP tool, UI, grant or provider setting. The only eligible adapter is the in-memory [capture fixture](../../apps/server/src/atum/personalDocumentDriver.ts) in a dedicated single-adapter registry. An installed Codex driver can resolve ambient credentials. Keep it ineligible until account isolation, tool restrictions and absence of paid fallback can be established independently.

## Run the disposable check

Use Node 24 and existing workspace dependencies from the repository root.

```sh
vp exec effect-tsgo vp check apps/server/src/atum/personalDocument*.ts
(cd apps/server && ./node_modules/.bin/vp test run --maxWorkers=1 src/atum/personalDocumentHost.test.ts src/orchestration-v2/RuntimePolicy.atum.test.ts src/mcp/RelayFastPath.test.ts)
node scripts/atum-work/fork-surface.mjs --check
```

The focused run passed 12 tests on Node 24.21.0. The [host exercise](../../apps/server/src/atum/personalDocumentHost.test.ts) uses a disposable SQLite database, native thread launch, worker and interrupt, synthetic identity and authority callbacks, and a scripted turn. It verifies one launch, one file, rejection on disconnect, stop during dispatch, and recovery after interrupting the receipt write. It rebuilds the service graph in process. OS process death, a live encrypted connection and real provider isolation remain untested.

## Compose privately

Construct [makePersonalDocumentHost](../../apps/server/src/atum/personalDocumentHost.ts) once per authenticated internal connection in the existing Work graph. Use an isolated disposable profile and scratch root. Supply the original direct native owner DM invocation context with orchestration permission. Never construct it from request fields. Set `enabled` explicitly for the fixture only.

- Bind `authenticate` to fresh native session and consent checks for that same connection. Invalidate it on disconnect, logout, account change or revocation. The host rejects browser origins, relay, linked, scheduled, narrowed, thread, managed and company contexts.
- Use `eligibility` for a separate live check of the owner, consent revision, selected adapter, build, model, account entitlement, isolation and spending constraints. Return null or fail if any proof is missing. Work checks this before signing and again at dispatch. A signature alone cannot attest to these properties.
- Send a fresh 32-byte lowercase hex challenge and the connection UUID to `probe`. Verify the Ed25519 signature over the **binary SHA-256 digest** of the UTF-8 bytes in the [public test vector](../../apps/server/src/atum/personalDocumentProbe.fixture.json). Reconstruct those bytes with the current challenge, connection and returned host. Compare against the independently enrolled environment and key. The personal key digest uses UTF-8 public key PEM with LF line endings, trimmed with no final LF. Pin the random process generation for this connection and discard the proof on replacement. The receiver owns challenge freshness and single use.
- Resolve the request UUID to authoritative, immutable metadata on each call. Compute `personalLaunchFingerprint` from the verified host, connection UUID, provider binding digest and SHA-256 of this intake's sealed bytes. Keep the expiry within 15 minutes. The online authority must grant each phase atomically at most once. Only after launch admission may `unseal` return the authenticated bytes and body. Work checks the sealed digest and separately requires exactly `Create one document\n` in UTF-8.
- Use the request UUID as native client request ID, workspace UUID as thread ID and document UUID as message ID. Accept `lookup().work` only for the single completed scripted response. After separate document admission, `openNew` must confine the document UUID to the private disposable directory and return a fresh scoped exclusive read/write handle (`wx+`, mode `0600`) without following links. Work writes `One document\n`, syncs and verifies the same handle. Delivery and publication are outside the host.

## Stop and recover

Persist the original binding outside the process. For stop, atomically block further phases in `fenceStop` before interrupting the original native run. For rollback, fence pending work, stop active runs and disable the integration. Preserve the database and original bindings until reconciliation. An authenticated private reconciler can use `original` and `reconcile` for metadata while new work is disabled.

On lost acknowledgement, look up the original receipt and run. A committed run can restore a missing receipt run ID by matching the original thread and message. Native receipts expire after 24 hours. Treat missing, expired, conflicting or ambiguous evidence as unknown. Never reset a claim, repeat the turn, overwrite a file or infer delivery from a completed run.
