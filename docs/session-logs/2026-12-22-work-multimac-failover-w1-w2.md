# Work slices W1 and W2 of REQ-MULTIMAC-T3-FAILOVER-01

Branch `feat/work-multimac-failover-w1` on 2cf4b7d3fde5 (t3code v0.1.17). Local commit only. Nothing was pushed or deployed.

## W1: faster failover past a silent LAN route

Backport of pingdotgg/t3code#62693 (03c098d659) to `packages/client-runtime/src/connection/driver.ts` and its routing benchmark. Once a farther direct route has answered, a nearby route that is still silent gets 100 ms instead of the full head start. Drop the backport when the fork syncs to an upstream tag that has it.

## W2: peer sessions bound to the verified caller

The contract is in `docs/atum/work-desktop-peer-1217.md`. Decisions:

- The binding rows live beside the native auth rows and share their transactions. There is no second session store.
- Work asks its own Desktop before every use and keeps no positive answer. Only a named reason ends a session. An outage refuses the use and leaves the session.
- The narrower peer scopes still allow orchestration commands, so the refusals for links, handoffs, guest shares and scheduled tasks are by method and command in `RpcAuthorization.ts`.
- An agent acts with the server's authority, not the peer's. Threads a peer has driven are therefore remembered, and their agents cannot reach linked environments, even after the peer is gone.
- Desktop's in-progress D0 branch sends removals to `/atum-work/desktop-peer/revoke`. Work accepts that notice. The per-use check does not depend on it.
- The webview removes only pairings it recorded, and only on positive evidence.

## Needed from Desktop (D0)

- `complete: true` on the peer snapshot after a full, confirmed directory read. Without it a removed Mac's saved environment goes away only once that Mac itself answers that the session was revoked.
- `revision: 0` for a failed read, also when the priority order is known. The D0 working tree hashes the order into the revision of an empty failed snapshot.

An older Desktop has no `/desktop-peer/check`, so this Work refuses every peer until both are updated.

## Verification

Focused suites cover the grant, session and renewal binding, replay after a restart, the upgrade cleanup, real sockets and streams cut on removal, phones at epoch 0, MCP grants left alone, and the merged picker order. The machine picker browser tests ran on installed Chrome through a temporary config, because Playwright's own Chromium is not on this Mac. The coordinator handoff has the results for the final commit.

`fork-surface.json` goes from 360 to 362 modified upstream files. Both are the W1 backport.

## Unified merge gate

The target checks output at most four times a second per session. Each
waiting batch receives its own online check. An authenticated removal that
arrives during the check wins. The other action gates stay independent.
Desktop now supplies the directory facts requested above. The phone reference
is the verified assertion ID, never a MAS credential.

Unattended Claude accepts only an absent remote settings file or the JSON
empty object. It refuses unreadable paths and every other byte shape. Two
upstream Stop hook tests now include this fork's completed final answer.

With Node 26.14.0 and the workspace vp, the ClaudeAdapter, desktopPeer,
SessionStore, EnvironmentAuth, RpcAuthorization and AtumMigrations tests
passed (373). The routing benchmark passed, as did 31 web unit and five
WorkMachinePicker browser cases using installed Chrome. The changed-file
effect-tsgo vp check passed on 34 files. No live connections were used.
