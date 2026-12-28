# Native forward consent during a Desktop stall (2026-12-28)

REQ-WORK-RELAY-DESKTOP-FREEZE-PERMANENT-FIX-01, local source checkpoint. Roll out
with the corresponding Desktop change. The installed runtime predates this protocol.

Desktop passes `ATUM_WORK_POLICY_OWNER` at child startup alongside the existing Mac ID,
grants path and private connector pipe. Presence selects signed-only mode. The account
owner and token are consumed before providers start. Only older launches without this
marker keep their previous connector or standalone-file behavior.

For membership, OAuth, native thread and pre/post MCP checks, read the private grant
array and its `.policy` sibling with no-follow opens and compare file identities before
and after reading. Verify HMAC-SHA256 keyed by the UTF-8 startup token over the UTF-8
prefix `atum-forward-policy-v1\n` followed by `JSON.stringify([body, grants])`.
`body.stamp` is the existing bigint snapshot stamp of the array. Reject mismatched
generations, identities, expired or revoked grants, sequence rollback, malformed or
missing files, and mixed generations during replacement. No HTTP retry on these errors.
Peer links and company access retain their separate authorization checks. Tools that
actually perform a Desktop action still require that service.

Local Node 24 and workspace Vite+: server typecheck and CI lint, six Node admission
tests, 73 server tests across nine files, and an opt-in real MCP probe with
`ATUM_CONSENT_BENCH=true` (HTTP 200 under 50 ms with zero connector calls). A separate
pipe test exercised the Desktop writer against the Work reader, allowed-agent refresh,
revoke and replay. The offline checkout needed the existing tar and lint plugin links;
the unrelated missing Unicode segmentation import was temporarily resolved with a
throwing stub, never called in these suites. Web dependencies predate the lockfile
(`gt-react` samsara.15 versus .21); the combined web check failed and the code-mode
gate reported 265/285 on both stock and fork, zero regressions, no browser cases run.
Repeat on the locked dependency set before release.

## Review pass (same day, one stacked commit)

Two defects in signed mode, both fixed in `forwardAdmission.ts`:

- With no grants Desktop signs an empty, not-granted list. The membership lookup treated
  that as an error, so OAuth approval for an ordinary (non-native) client answered 403 on
  any Mac without a Connect grant. Membership now needs only an authentic list; a listed
  client under a revoked signature is still refused, and nothing is admitted on it.
- Desktop replaces the array and then its signature with two durable renames. A request
  between them saw a torn pair and got 403, the same misclassification fixed for the
  connector path in `6e1bb61bda`. The pair is now re-read after 25, 50 and 75 ms. A
  verified revocation is never retried.

`McpHttpServer.nativeConsent.test.ts` covers both; the torn-pair case fails on the
previous commit (403) and passes here. Same offline limits as above: the missing
`unicode-segmenter` import was resolved with a temporary untracked stub, removed after
the run.
