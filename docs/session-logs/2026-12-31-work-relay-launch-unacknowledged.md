# Scoped relay launches whose reply never leaves (2026-12-31)

Local source checkpoint on `fix/scoped-relay-withdrawal`, based on
`feat/work-runtime-0.1.16`. Not pushed, not released.

## Problem

A scoped relay caller (bound by `x-atum-work-binding`, audience `owner_schedule`)
learns the thread it launched only from the `t3_thread_launch` reply, and never
retries a launch. The MCP auth middleware checks native consent again after the
handler and, on failure, replaces the reply with `403` or `503`. By then the launch
had committed: the hidden unattended run kept going, sent its message to the
provider, and nothing could name it to stop it. The caller's own interrupt was
refused as well.

## Change

- `mcpInvocationHelpers.ts`: the request scope of a scoped relay carries
  `relayLaunchStops`.
- `workThreadLaunchMcpHandler.ts`: when a launch commits a new run, the handler
  adds one stop for that run (`ThreadManagementService.interruptThread`). A
  resumed launch adds nothing.
- `atumMcpHttpServer.ts`: the stops run when the post-consent check withholds the
  reply (`403` and `503`) and when the request is interrupted before it replies.
  The refusal itself is unchanged.

Only the runs committed by that request are named; no caller input selects them.
Ordinary and other native-consent launches carry no list and behave as before.

## Verification

Node 26.14.0, existing dependencies, synthetic consent connector and scripted
provider only.

- `vp test run src/mcp/McpHttpServer.nativeConsent.test.ts` passes. The added
  section launches four relay runs through the real transport, launch handler and
  orchestrator: acknowledged (keeps running and is the only one to reach the
  provider), consent revoked before the reply, connector unresponsive before the
  reply, and caller gone while the reply waits. The last three end `interrupted`.
- With the source change reverted the same test fails on
  `expected [ 'running', 'preparing' ] to deeply equal [ 'interrupted', 'interrupted' ]`.
  Without the interruption handling the abandoned launch is never stopped and the
  test does not finish.
- `vp test run` on `McpHttpServer.nativeConsent`, `RelayFastPath`,
  `McpHttpServer.atum` and `toolkits/project/handlers`: 33 passed.
- `effect-tsgo vp check` on the changed files: format, lint and types clean.

## Known gaps

- Consent that ends later, during an acknowledged run, still does not stop it.
  Work reads consent only when a request arrives. The thread binding written at
  launch is keyed by a digest of the thread id, so it cannot list the threads of a
  grant, and an unattended relay thread makes no tool call that would consult it.
  The Desktop peer revocation notice (`desktopPeer/protocol.ts`) is the nearest
  existing push signal, but it names peer bindings and ends sessions, not runs.
- A reply that was produced and then lost in transit looks delivered to Work.
- The stopped hidden thread is kept, not deleted.
