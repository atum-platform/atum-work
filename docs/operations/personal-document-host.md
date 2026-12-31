# Verify the personal document host

This is a private, disabled-by-default Work integration for one synthetic document. It adds no listener, MCP tool, UI, grant or provider setting. The personal adapter runs the native Codex orchestration adapter and Atum session wrapper against a single application-owned app-server client. The usual provider discovery path may load user environment, credentials and managed tools. Never use that path here.

**Live use is blocked.** No installed provider, account setup or application callback in this change supplies independent proof of exclusive authentication, process isolation and an enforced zero-spend limit. Keep the application and host disabled unless these guarantees are established. Never turn an account snapshot or fixture result into permission.

## Run the disposable check

Use Node 24 and existing workspace dependencies from the repository root.

```sh
vp exec effect-tsgo vp check apps/server/src/atum/personalDocument*.ts apps/server/src/provider/Drivers/CodexUnattendedHomeLayout.ts
(cd apps/server && ./node_modules/.bin/vp test run --maxWorkers=1 src/atum/personalDocumentHost.test.ts src/provider/Drivers/CodexHomeLayout.atum.test.ts src/orchestration-v2/RuntimePolicy.atum.test.ts src/mcp/RelayFastPath.test.ts)
node scripts/atum-work/fork-surface.mjs --check
```

The focused run passed 20 tests in four files on Node 24.21.0. The [host exercise](../../apps/server/src/atum/personalDocumentHost.test.ts) uses a disposable SQLite database, native thread launch, worker and interrupt, synthetic identity and authority callbacks, and the in-memory app-server protocol fixture. The positive login, limits, configuration and thread replies are checked against generated schemas. It verifies one launch, one file, rejection on disconnect, refusal when allowance disappears after thread creation, rejection of a missing final newline, stop during dispatch, and recovery after interrupting the receipt write. It rebuilds the service graph in process. OS process death, a live encrypted connection and real provider isolation remain untested.

## Use the scoped integration fixture

From a Vitest test beside the [test support module](../../apps/server/src/atum/personalDocumentHost.testkit.ts), import `withPersonalDocumentFixture` from `./personalDocumentHost.testkit.ts`. Call `await withPersonalDocumentFixture({ owner, agent, resolve, original, unseal, claim, fenceStop }, async work => { ... })` with synthetic principals and Promise callbacks matching the corresponding `PersonalDocumentConnection` operations. The helper returns the callback result and closes the disposable graph. Await every operation inside the callback.

Read `work.connectionId`, `environmentId`, normalized public `environmentKeyPem`, `providerBindingSha256` and `model` from this instance. Use `work.probe({ connectionId, challenge }, signal)` with a fresh challenge before assigning identifiers. A claim can call the same probe again. Resolve the assigned request to `{ requestId, owner, agent, workspaceId, documentId, model, inputDigest, fingerprint, expiresAt }` with expiry in epoch milliseconds. The fixture uses one synthetic provider binding and a fresh connection, environment and signing key per graph.

Await `work.launch(requestId)`, then `work.waitForTerminal(requestId)` for the original native run. Check `work.lookup(requestId)` for a completed receipt before `work.document(requestId)`. Compare `work.readDocument(documentId)` with the expected UTF-8 text and assert `work.turnCount() === 1`. The fixture also exposes `stop` and `reconcile`. The late-binding test verifies both reentrant claims and that `work.current()` becomes false on scope exit. All authority callbacks in this test are in memory. It does not verify an external receiver or publication.

## Verify before enabling

Use [makePersonalDocumentAdapter](../../apps/server/src/atum/personalDocumentDriver.ts) in a disposable scoped Work graph. Both the application and host require explicit opt-in. Supply the resulting adapter as the only registry instance and return that exact object from the connection’s eligibility check. Close the scope on replacement. The adapter binds one request UUID and consumes its single dispatch before attempting the write.

1. The trusted application must implement `authorize(client, requestId)`. Before opening, both arguments are null. Revalidate the same approval against the exact client and, once bound, the invocation. Verify the live owner, agent, audience, original consent revision, current recipient, account and connection epochs, exclusive ChatGPT account, exact Plus or Pro subscription, approved driver binary digest, version, model and immutable provider binding. Require an enforced ban on fallback charges and automatic retries. Return null on any uncertainty.
2. Only an independently confined application process may implement `openIsolated`. Use the exact verified build and supplied arguments, empty working directory and replacement environment. The native unattended home helper receives a null source and never accesses source authentication files or a keyring. The application owns sole-account authentication and process lifetime. Enforce no inherited configuration, user files, hooks, other sessions, tools or network beyond the approved provider channel. A read-only Codex sandbox alone cannot establish these guarantees.
3. The adapter checks effective configuration, login and included allowance on that client before signing a probe, before unsealing, on thread creation and before model dispatch. It reconstructs only an ephemeral thread and one fixed turn, permits targeted interruption and refuses raw RPC and server requests. Active permission and the original binding are rechecked at dispatch.

The [generated protocol](../../packages/effect-codex-app-server/src/_generated/schema.gen.ts) defines `ordinaryUsageAllowed` as permission for included usage validated against the active account. Missing permission or account ID fails closed. The limits account ID must hash to the independently approved account ID. Email cannot establish identity. Neither this flag, credit balance nor `spendControlReached` guarantees that overage billing is disabled. The pinned API exposes no enforceable extra-usage switch. Missing effective settings, unsupported versions and ambiguous limit buckets also refuse admission.

## Compose privately

Construct [makePersonalDocumentHost](../../apps/server/src/atum/personalDocumentHost.ts) once per authenticated internal connection in the existing Work graph. Use an isolated disposable profile and scratch root. Supply the original direct native owner DM invocation context with orchestration permission. Never construct it from request fields. Set `enabled` explicitly for the fixture only.

- Bind `authenticate` to fresh native session and consent checks for that same connection. Invalidate it on disconnect, logout, account change or revocation. The host rejects browser origins, relay, linked, scheduled, narrowed, thread, managed and company contexts.
- Use `eligibility` for a separate live check of the owner, consent revision, selected adapter, build, model, account entitlement, isolation and spending constraints. Return null or fail if any proof is missing. Work checks this before signing and again at dispatch. A signature alone cannot attest to these properties.
- Send a fresh 32-byte lowercase hex challenge and the connection UUID to `probe`. Verify the Ed25519 signature over the **binary SHA-256 digest** of the UTF-8 bytes in the [public test vector](../../apps/server/src/atum/personalDocumentProbe.fixture.json). Reconstruct those bytes with the current challenge, connection and returned host. Compare against the independently enrolled environment and key. The personal key digest uses UTF-8 public key PEM with LF line endings, trimmed with no final LF. Pin the random process generation for this connection and discard the proof on replacement. The receiver owns challenge freshness and single use.
- Resolve the request UUID to authoritative, immutable metadata including the approved model on each call. Keep that model in original and stop bindings too. Compute `personalLaunchFingerprint` from the verified host, connection UUID, provider binding digest and SHA-256 of this intake's sealed bytes. Keep the expiry within 15 minutes. The online authority must grant each phase atomically at most once. Only after launch admission may `unseal` return the authenticated bytes and body. Work checks the sealed digest and separately requires exactly `Create one document\n` in UTF-8.
- Use the request UUID as native client request ID, workspace UUID as thread ID and document UUID as message ID. Accept `lookup().work` only for the single completed exact response. After separate document admission, `openNew` must confine the document UUID to the private disposable directory and return a fresh scoped exclusive read/write handle (`wx+`, mode `0600`) without following links. Work writes `One document\n`, syncs and verifies the same handle. Delivery and publication are outside the host.

## Stop and recover

Persist the original binding outside the process. For stop, atomically block further phases in `fenceStop` before interrupting the original native run. For rollback, fence pending work, stop active runs and disable the integration. Preserve the database and original bindings until reconciliation. An authenticated private reconciler can use `original` and `reconcile` for metadata while new work is disabled.

On lost acknowledgement, look up the original receipt and run. A committed run can restore a missing receipt run ID by matching the original thread and message. Native receipts expire after 24 hours. Treat missing, expired, conflicting or ambiguous evidence as unknown. Never reset a claim, repeat the turn, overwrite a file or infer delivery from a completed run.
