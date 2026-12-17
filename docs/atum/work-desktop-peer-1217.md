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
                                                  4. 200 { ok: true, callerDeviceServiceId }
                                                  5. server mints a one-time pairing credential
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
- Connector: the same loopback connector the phone door asks,
  `ATUM_WORK_TOOLS_CONNECTOR_URL ?? ATUM_WORK_CONNECTOR_URL` (must be `http://127.0.0.1:<port>`),
  with the connector token Desktop already passes through `ATUM_WORK_CONNECTOR_FD`
  (`apps/server/src/mcp/toolkits/atum/config.ts`). `ATUM_WORK_CONNECTOR_TOKEN` is never read from
  the environment; the config module removes it at startup. Missing URL or token: `503`.
- Request: `Content-Type: application/json`, body `{ "assertion": string }`, at most 8 KiB, the
  assertion 1 to 8192 characters. Anything else: `400` (`invalid_request` or `body_too_large`).
- Verify call: `POST <connector origin>/desktop-peer/verify`,
  `Authorization: Bearer <connector token>`, body `{ assertion, environmentId }`, 5 s timeout.
  - `200 { ok: true, callerDeviceServiceId }` approves. `callerDeviceServiceId` must match
    `^[A-Za-z0-9._:@-]{1,256}$`.
  - `403` answers `403`. Any other status, or `ok !== true`: `401`. Unreachable or timeout: `503`.
- On approval the server mints a pairing link through `EnvironmentAuth.createPairingLink`:
  standard client scopes, 2 minute TTL, subject `atum-work-desktop-peer`, label
  `Atum Desktop peer <callerDeviceServiceId>`. `POST /oauth/token` accepts it once, like any
  one-time pairing code, and issues a 30-day bearer session (a DPoP exchange gets the native 1 hour
  token). The session shows in the target's connected clients and can be revoked there.
- Response: `200 { bootstrapToken, environmentId, expiresAtMs }`. Every answer carries
  `Cache-Control: no-store` and `X-Content-Type-Options: nosniff`.
- Remote reach: the route does not depend on a loopback caller, so it works through the managed
  tunnel. `/.well-known/t3/environment`, `/oauth/token`, `/api/auth/*` and bearer HTTP/WS routes
  are already served over the tunnel and answered with the packaged wildcard (non-credentialed)
  CORS; nothing new was opened. Company mode keeps its own isolation and never mounts this route.

## Webview: `window.atumWork.getPeerEnvironments()`

Code: `apps/web/src/atum/peerEnvironments.logic.ts` (pure), `peerEnvironments.ts` (store and the
`AtumPeerEnvironmentSync` root mount in `routes/__root.tsx`, Atum Work builds only).

The host returns (sync or Promise) an array of:

```ts
{
  id: string;                 // stable peer id (Desktop device service id)
  label: string;              // e.g. "NM’s Mac mini"
  reachable: boolean;
  status?: "sleeping" | "offline" | "needs_update" | "connecting"; // why it is not ready
  environmentId?: string | null;   // from the exchange response, when known
  httpBaseUrl?: string | null;     // the peer's https tunnel origin
  wsBaseUrl?: string | null;       // accepted, unused: native pairing derives it
  bootstrapToken?: string;         // the exchange's one-time credential
  machine?: "laptop" | "desktop" | "mac-mini" | "mac-studio" | "server" | "cloud" | "linux";
}
```

- Ready means `reachable && https httpBaseUrl && bootstrapToken`. Plain `http` is accepted only on
  loopback hosts (local testing). Malformed rows are dropped.
- Polled at mount, every 15 s, on window focus, and when a machine picker opens.
- Each credential is offered to native pairing once. A peer whose environment is already
  connected is left alone, so a fresh credential every poll does not mint new sessions. Desktop
  should still reuse one credential per peer until it expires.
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
  row under the composer. Hidden for a single Mac with no peers. Lists the project's machines
  ("This Mac" first), selectable on a draft and locked (lock glyph, other rows disabled) once the
  thread has started. The owner's other Macs that cannot take work show as disabled rows with
  their status. With no other Mac signed in, the menu shows the sign-in hint.
- Code mode keeps T3's own `BranchToolbar` machine selector. `PeerMachineStatus` sits in its
  trailing slot and appears only when one of the owner's Macs is sleeping, offline, needs an
  update or is still connecting.

### Locked copy (Neon, 2026-12-17)

| Key                     | EN                                                        | VI                                                                   |
| ----------------------- | --------------------------------------------------------- | -------------------------------------------------------------------- |
| runOn (aria/menu label) | Run on                                                    | Chạy trên                                                            |
| chooseMachine (tooltip) | Choose which machine to work on                           | Chọn máy để làm việc                                                 |
| thisMac                 | This Mac                                                  | Máy Mac này                                                          |
| sleeping                | Sleeping                                                  | Đang ngủ                                                             |
| offline                 | Offline                                                   | Ngoại tuyến                                                          |
| needsUpdate             | Needs update                                              | Cần cập nhật                                                         |
| connecting              | Connecting…                                               | Đang kết nối…                                                        |
| signInHint              | Sign in to Atum on another Mac to run Work or Code there. | Đăng nhập Atum trên máy Mac khác để chạy Work hoặc Code trên máy đó. |

Other app languages show English until locked. `workMachinePickerCopy.ts` holds the strings and
`workMachinePicker.logic.test.ts` pins them.

## Known follow-ups

- A visible "Refresh" button needs a locked string; until then the picker refreshes when it opens
  (plus the 15 s poll and window focus).
- The exchange route has no rate limit of its own; every call costs one loopback verify. Add one if
  tunnel abuse shows up.
- A peer that wakes from sleep with an expired session pairs again and leaves the old session to
  expire (30 days). Desktop can revoke stale peer sessions by subject `atum-work-desktop-peer`.
- A peer Mac only offers a project that also exists there (T3's logical project grouping); Work
  scratch drafts are offered on every Mac with a scratch workspace.
