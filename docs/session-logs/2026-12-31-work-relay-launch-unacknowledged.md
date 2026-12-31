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

- `mcpInvocationHelpers.ts` carries an Effect scope for each admitted relay request.
- `workThreadLaunchMcpHandler.ts`: when a launch commits a new run, the handler
  registers one finalizer for that run (`ThreadManagementService.interruptThread`).
  A resumed launch adds nothing.
- `atumMcpHttpServer.ts` closes the scope once. Only a successful response with
  Work's acceptance header disarms the stops. They run on a withheld reply
  (`403` or `503`) or interruption. The original refusal is preserved.

Only the runs committed by that request are named; no caller input selects them.
Ordinary and other native-consent launches carry no relay scope and behave as before.

The assembly review reproduced a disconnect during the last projection read in
`ThreadLaunchService.launch`. The HTTP fiber could drain an empty list and then
interrupt the RPC fiber before it registered the run. At `925bcee2` the new
regression recorded zero interrupt requests. The scoped launch now keeps
registration inside the same interruption mask as the commit. Effect runs a
finalizer added to an already closed scope immediately, so either ordering
issues one stop. A running provider can already have received the message.
The interrupt requests cancellation and cannot retract that message.

## Verification

Node 26.14.0, existing dependencies, synthetic consent connector and scripted
provider only.

- Use the workspace-local `vp` from `node_modules/.bin`. The global 1.4.0 CLI
  loaded a different Vitest and failed test collection.
- From `apps/server`, `vp test run src/mcp/McpHttpServer.nativeConsent.test.ts`
  exercises five runs through the real transport, receipt store and orchestrator.
  Before starting the effect worker, the fixture verifies that refusal on a
  replay spares the acknowledged launch, while a new revoked launch, an
  unresponsive connector and a disconnect during the consent check all leave
  interrupted runs. The fifth launch holds its final projection read until the
  provider starts and the client disconnects. It verifies a single persisted
  interrupt request and delivery to the scripted provider for that thread.
- Before the assembly review, reverting the original fix in the four-run fixture failed on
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
