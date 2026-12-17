# Work & Code machine picker, atum-work half, 2026-12-18

REQ-WORK-CODE-MACHINE-PICKER-01 (`atum.work-desktop-peer/1`). Branch
`feat/work-desktop-peer-machine-picker-1217` off `origin/feat/work-runtime-0.1.16` (`e3dcb5ced`).
Contract and decisions: `docs/atum/work-desktop-peer-1217.md`.

## What changed

- Server: `POST /api/atum/desktop-peer/exchange` (`apps/server/src/atum/desktopPeer/`), mounted
  from `server.ts` only with `ATUM_WORK_DESKTOP_PEER_ENABLED=1`, outside company mode and managed
  policy. Verifies the caller's assertion with Desktop's loopback connector
  (`/desktop-peer/verify`) and mints a 2-minute one-time pairing credential through
  `EnvironmentAuth.createPairingLink`, which `/oauth/token` accepts natively.
- Web: `peerEnvironments` polls `window.atumWork.getPeerEnvironments()` and pairs ready peers
  through T3's native `ConnectionOnboarding.registerPairing`. `WorkMachinePicker` adds a "Run on"
  context row to the Work composer; `PeerMachineStatus` names unavailable Macs in Code mode.
  Locked EN and VI copy in `workMachinePickerCopy.ts`.
- Wiring stays inside the existing fork surface: `server.ts`, `ChatView.tsx`, `routes/__root.tsx`.

## Decision: native pairing instead of a `desktopBridge` shim

The brief's shim would add a partial `window.desktopBridge` to a webview that has none. About 128
call sites read its presence as "T3 Desktop" and call methods the shim would lack. Native
onboarding registers the peer the same way Settings > Add environment does, with no shim and no
upstream file touched.

## Verification (MacBook Air, no `pnpm install`, mini untouched)

- `node scripts/atum-work/fork-check.mjs`: modified 387/387 (see commit for the final line).
- `vp fmt --check` on every changed file: clean (vite-plus from the global install, linked into an
  ignored `node_modules/` for the run and removed afterwards).
- Logic tests executed with Node type stripping and a small `vite-plus/test` stand-in:
  `apps/web/src/atum/peerEnvironments.logic.test.ts` and `workMachinePicker.logic.test.ts`
  17/17; `apps/server/src/atum/desktopPeer/desktopPeer.test.ts` 11/11 route, connector and
  protocol tests against effect 4.1.5's real `HttpRouter.toWebHandler`.
- Not run locally (no workspace `node_modules` on this Mac): `vp lint`, typecheck, the
  `EnvironmentAuth` round-trip test (mint, `/oauth/token` exchange, single use), and
  `WorkMachinePicker.browser.test.tsx`. They run in CI.

## Next

- Desktop half (atum-desktop-pub): assertion minting, `/desktop-peer/verify`, the exchange call
  over the target's tunnel, `getPeerEnvironments`, and `ATUM_WORK_DESKTOP_PEER_ENABLED=1` on the
  managed server launch.
- Neon to lock a "Refresh" string if a visible refresh button is wanted.
