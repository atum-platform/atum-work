# Work & Code machine picker: `atum.work-desktop-peer/1` (atum-work half)

Owner request (REQ-WORK-CODE-MACHINE-PICKER-01, P1): "Work/code should also have the 'which
machine do we work on for this' option like T3 code." One owner, several Macs signed in to Atum
Desktop: Work and Code can run a new thread on any of them.

This document is the contract between atum-work (this repo) and Atum Desktop (atum-desktop-pub).
It covers the atum-work half. The Desktop half (assertion minting, `/desktop-peer/verify`,
`getPeerEnvironments`, managed tunnel) lives in atum-desktop-pub.

## Flow

```
Caller Mac (Atum Desktop)                         Target Mac (Atum Desktop + atum-work server)
1. mints a caller assertion (platform-signed)
2. POST https://<target tunnel>/api/atum/desktop-peer/exchange  { assertion }
                                                  3. server -> Desktop loopback connector
                                                     POST <connector>/desktop-peer/verify
                                                     { assertion, environmentId }
                                                  4. 200 { ok: true, ...verified binding }
                                                  5. server asks /desktop-peer/check, then mints a
                                                     one-time pairing credential bound to the caller
   <- 200 { bootstrapToken, environmentId, expiresAtMs }   (Cache-Control: no-store)
6. window.atumWork.getPeerEnvironments() hands the peer to the caller's Work webview
7. webview pairs it through T3's native onboarding (ConnectionOnboarding.registerPairing):
   GET /.well-known/t3/environment, POST /oauth/token, then HTTP/WS with a bearer session
8. the peer is a normal environment in the catalog; the machine picker offers it
```

## Server: `POST /api/atum/desktop-peer/exchange`

Code: `apps/server/src/atum/desktopPeer/` (`protocol.ts`, `connector.ts`, `exchange.ts`,
`http.ts`), mounted from `apps/server/src/server.ts` next to the phone door.

- Mounted only when all hold, otherwise no route exists (router 404):
  - `ATUM_WORK_DESKTOP_PEER_ENABLED=1` in the server's environment;
  - not company mode (`CompanyMode.isCompanyMode` false);
  - no managed policy (`ManagedPolicy.document` undefined).
- Connector: Desktop’s `ATUM_WORK_CONNECTOR_URL` (origin `http://127.0.0.1:<port>`, normally with path `/ask`),
  with the connector token Desktop already passes through `ATUM_WORK_CONNECTOR_FD`
  (`apps/server/src/mcp/toolkits/atum/config.ts`). `ATUM_WORK_CONNECTOR_TOKEN` is never read from
  the environment; the config module removes it at startup. Missing URL or token: `503`.
- Request: `Content-Type: application/json`, body `{ "assertion": string }`, at most 8 KiB including
  the JSON envelope. Desktop’s compact serialization leaves 8,176 bytes for a nonempty JWT.
  Invalid requests receive `400` (`invalid_request` or `body_too_large`).
- Each server admits up to 12 requests per IP and 60 total in a rolling minute. The loopback
  tunnel supplies `CF-Connecting-IP`. Other connections use their socket address. Excess requests
  receive `429` (`rate_limited`) before body parsing or connector verification.
- Verify call: `POST <connector origin>/desktop-peer/verify`,
  `Authorization: Bearer <connector token>`, body `{ assertion, environmentId }`, 5 s timeout.
  - `200 { ok: true, ...binding }` approves (fields below). An approval without `assertionId` and
    `callerKind` comes from an older Desktop that cannot be asked again: `503 unavailable`.
  - Desktop refuses with `401 unauthorized`. Work returns `401 not_approved` for refusals and malformed
    approvals, preserving an explicit `403`. A missing verifier (`404 unavailable`), connector 5xx,
    timeout or transport error becomes `503 unavailable`. Desktop maps exchange 404/405 to
    `needs_update` and other exchange errors to `unavailable`.
- On approval the server asks `/desktop-peer/check` once, then mints a pairing link through
  `EnvironmentAuth.createPairingLink`: `AuthDesktopPeerClientScopes`, at most 2 minutes and never
  past the assertion's expiry, subject `atum-work-desktop-peer`, label `Atum Desktop peer <callerId>`.
  `POST /oauth/token` accepts it once, like any one-time pairing code, and issues the native session
  (30-day bearer, or a DPoP token that renews on a sliding 30-day window). An assertion that already
  minted a link gets `401 not_approved`, also after a server restart. The session shows in the
  target's connected clients and can be revoked there.
- Response: `200 { bootstrapToken, environmentId, expiresAtMs }`. Every answer carries
  `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Remote reach: the route does not depend on a loopback caller, so it works through the managed
  tunnel. `/.well-known/t3/environment`, `/oauth/token`, `/api/auth/*` and bearer HTTP/WS routes
  are already served over the tunnel and answered with the packaged wildcard (non-credentialed)
  CORS; nothing new was opened. Company mode keeps its own isolation and never mounts this route.

## Binding and online checks (REQ-MULTIMAC-T3-FAILOVER-01)

Code: `authority.ts` (rows and checks), `gate.ts` (sockets and responses), `connector.ts`,
`protocol.ts`; called from `auth/SessionStore.ts`, `auth/EnvironmentAuth.ts`,
`auth/RpcAuthorization.ts` and `ws.ts`. Table `atum_desktop_peer_bindings` (Atum migration 8).

**Verify answer.** JSON fields beside `ok: true`; extra fields are ignored.

| Field                                       | Rule                                                                    |
| ------------------------------------------- | ----------------------------------------------------------------------- |
| `assertionId`                               | `^[A-Za-z0-9._:@-]{1,256}$`; one use, stored                            |
| `owner`, `targetDeviceId`                   | UUID; the target is never the caller                                    |
| `callerKind`                                | `desktop` or `mobile`                                                   |
| `callerDeviceId` (or `callerId`)            | UUID for `desktop`; for `mobile` an opaque id, never looked up as a Mac |
| `callerEnrollmentEpoch`                     | above 0 for `desktop`, exactly 0 for `mobile`                           |
| `mobileSessionRef`                          | required for `mobile`, absent for `desktop`                             |
| `targetEnrollmentEpoch`, `targetRouteEpoch` | integers above 0                                                        |
| `targetEnvironmentId`                       | equals the `environmentId` that was asked                               |
| `expiresAt`                                 | epoch milliseconds, in the future, at most 10 minutes ahead             |

**Check.** `POST <connector origin>/desktop-peer/check`, same bearer, 5 s timeout, body
`{ version: 1, action, binding }`. `binding` holds the fields above with the caller as `callerId`;
`action` is `exchange`, `redeem`, `renew`, `http`, `ws`, `rpc`, `emit` or `reconcile`.

| Answer                                                      | Effect                                                   |
| ----------------------------------------------------------- | -------------------------------------------------------- |
| `200 { ok: true, status: "current", assertionId }`          | this one use goes ahead                                  |
| `200 { ok: false, status: "revoked", reason, assertionId }` | access has ended: session, tickets and grant are revoked |
| `200 { ok: false, status: "denied", assertionId }` or `403` | this use is refused, the session stays                   |
| anything else, a timeout, or another `assertionId`          | unavailable: this use is refused, the session stays      |

`reason` is `device_removed`, `epoch_changed`, `route_changed`, `signed_out`, `host_withdrawn`,
`company_restricted` or `session_revoked`. `expiresAt` dates the assertion, not the session: Desktop
must not answer `revoked` because it has passed.

- No answer is reused. Uses of one session that arrive while a check runs share the next check, so a
  busy socket asks about 40 times a second at most. An open socket or stream without traffic asks
  every 2 seconds, and every live binding is asked about each minute.
- A socket's incoming messages, its outgoing frames, an HTTP response's head and each streamed chunk
  wait for a check. A refusal closes the socket (code 1008) or ends the response, and what was being
  computed is not delivered.
- The binding, its session and its unspent grant are written and revoked in the same transactions as
  the native auth rows. If a removal cannot be stored, the peer stays refused in memory and the
  minute check stores it later.
- Startup ends peer grants and sessions that have no binding (made by an older Work), and every peer
  one in company mode or under a managed policy, before the server accepts requests.
- During a 0.1.49 upgrade, Desktop may run `t3 auth` before its database snapshot. With the
  upstream ledger current at 164 and Atum at 7, those commands revoke unbound peer credentials
  without creating tables. Server startup checks both ledgers and applies Atum migration 8,
  creating the binding and thread tables before peer checks run.
- MCP client sessions, `native-forward.json` grants and manual pairings have other subjects and are
  never part of any of this.

**Notice from Desktop.** `POST <Work origin>/atum-work/desktop-peer/revoke`, bearer connector token,
body `{ version: 1, id, owner, targetDeviceId, callerDeviceId | null, keep | null, issuedBefore,
reason }`. It ends every matching binding issued before `issuedBefore`, except one that already
carries all the epochs in `keep`. `204` means stored; Desktop sends any other outcome again.

**What a peer may do.** Orchestration, previews, terminals, source control and files. Whatever its
scopes, a peer cannot use peer links, hand threads off, share with guests, manage scheduled tasks or
their webhook tokens, approve an MCP client, or launch a thread without naming its id. An agent in a
thread a peer has driven, or in a subagent of one, cannot reach linked environments.

## Webview: `window.atumWork.getPeerEnvironments()`

Code: `apps/web/src/atum/peerEnvironments.logic.ts` (pure), `peerEnvironments.ts` (store and the
`AtumPeerEnvironmentSync` root mount in `routes/__root.tsx`, Atum Work builds only).

Both preload methods resolve to `{ revision, peers, localMac?, complete? }`. The entry type mirrors Desktop’s `sidecar/peer-contract.ts` in
[`peerEnvironments.logic.ts`](../../apps/web/src/atum/peerEnvironments.logic.ts).

- On mount and every 15 seconds, read `getPeerEnvironments()`. Opening the picker or focusing the
  window calls `refreshPeerEnvironments()` for fresh discovery and credentials, falling back to
  the ordinary read on older hosts. A refresh queued during a read runs once the read finishes.
- Only reachable, online or degraded `ready` entries with an environment ID, matching HTTP and
  WebSocket origins, a token and a future `bootstrapExpiresAtMs` can pair. Native onboarding
  verifies the expected environment ID before redemption and derives the WebSocket route.
- `priorityRank` (from 1) is the Mac's place in the owner's saved order, on each peer and, for this
  Mac, on `localMac`. Ranks are joined by full device id. Every read replaces them.
- `companyRestricted: true` is the only thing that reads as Company only. A Mac with neither a
  liveness nor a status reads as Status unknown, not Offline.
- `complete: true` says `peers` is every Mac the platform just confirmed. Desktop must leave it out
  after a failed or partial read, and answer `revision: 0` when it could not read at all.
- Each pairing made here is recorded (peer id, environment id, origin; no credential) in
  `localStorage` under `atum:peer-pairings:v1`. Work removes that pairing's saved route, and the
  environment when it has no other route, once the Mac is missing from a `complete` list, is company
  only, has another environment id, has moved to a new address, or its own server says the session
  was revoked and Desktop does not offer it again. A failed removal is retried on the next read.
  Outages, sleep and manual pairings are left alone.
- Cached projects do not make a sleeping,
  offline, outdated or connecting peer selectable. Connected environments keep their sessions.
- Each one-time credential is attempted once during its lifetime.
- Native pairing saves the peer as a normal environment. Its bearer credential lives in the
  `t3code:connection-runtime` IndexedDB store, which Desktop's credential clear already wipes.

### Why not the `desktopBridge` shim from the brief

The brief proposed installing a minimal `window.desktopBridge` with only
`getLocalEnvironmentBootstraps` when the Work webview has none. The Work webview exposes only
`window.atumWork` (atum-desktop `apps/desktop/electron/work/sidecar/preload.ts`), and about 128 web
call sites treat `window.desktopBridge` being present as "running in T3 Desktop" and then call
other bridge methods (`localApi` settings and folder picker, `clientMetadata.getClientPlatform`,
SSH, updates, notifications). A partial bridge would make those throw. Native onboarding
(`ConnectionOnboarding.registerPairing`, the same path as Settings > Add environment) reaches the
same result with no shim and no upstream file changed.

## UI

- Work mode: `apps/web/src/atum/WorkMachinePicker.tsx`, mounted in `ChatView.tsx` as a context
  row under the composer. Hidden for a single Mac with no peers. Macs in the owner's saved order come
  first, this Mac among them, then the project's other machines ("This Mac" first) and the owner's
  other Macs. A new order never changes the machine a thread is on. Rows are selectable on a draft and locked (lock glyph, other rows disabled) once the
  thread has started. The owner's other Macs that cannot take work show as disabled rows. Beside
  each name: its rank, whether the Mac is on, then what holds it up. With no other Mac signed in, the menu shows the sign-in hint.
- Code mode keeps T3's own `BranchToolbar` machine selector. `PeerMachineStatus` sits in its
  trailing slot and appears only when one of the owner's Macs is sleeping, offline, needs an
  update or is still connecting.

### Locked copy (Neon, 2026-12-17; statuses and rank, 2026-12-22)

| Key                     | EN                                                        | VI                                                                   | 2026-12-22 lock                   |
| ----------------------- | --------------------------------------------------------- | -------------------------------------------------------------------- | --------------------------------- |
| runOn (aria/menu label) | Run on                                                    | Chạy trên                                                            |                                   |
| chooseMachine (tooltip) | Choose which machine to work on                           | Chọn máy để làm việc                                                 |                                   |
| signInHint              | Sign in to Atum on another Mac to run Work or Code there. | Đăng nhập Atum trên máy Mac khác để chạy Work hoặc Code trên máy đó. |                                   |
| thisMac                 | This Mac                                                  | Máy Mac này                                                          | `priority.this_mac`               |
| rank                    | #{rank}                                                   | #{rank}                                                              | `priority.rank_label`             |
| online                  | Online                                                    | Trực tuyến                                                           | `priority.online`                 |
| asleep                  | Asleep                                                    | Đang ngủ                                                             | `priority.asleep`                 |
| offline                 | Offline                                                   | Ngoại tuyến                                                          | `priority.offline`                |
| statusUnknown           | Status unknown                                            | Chưa rõ trạng thái                                                   | `priority.status_unknown`         |
| companyOnly             | Company only                                              | Chỉ dùng cho công ty                                                 | `priority.company_only`           |
| pairing                 | Pairing…                                                  | Đang ghép nối…                                                       | `control.pairing`                 |
| reconnecting            | Reconnecting…                                             | Đang kết nối lại…                                                    | `control.reconnecting`            |
| updateRequired          | Update required                                           | Cần cập nhật                                                         | `control.update_required`         |
| unavailable             | Unavailable                                               | Không khả dụng                                                       | `control.temporarily_unavailable` |

Other app languages show English until locked. `workMachinePickerCopy.ts` holds the strings and
`workMachinePicker.logic.test.ts` pins them.

## Known follow-ups

- A visible "Refresh" button needs a locked string; until then the picker refreshes when it opens
  (plus the 15 s poll and window focus).
- A peer that wakes from sleep with an expired session pairs again and leaves the old session to
  expire (30 days). It keeps its own binding and is checked like any other.
- A peer Mac only offers a project that also exists there (T3's logical project grouping); Work
  scratch drafts are offered on every Mac with a scratch workspace.
