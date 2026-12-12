# Work model and effort admission

The Work 0.1.41 server source at a939e2719 is identical under apps/server
to the target runtime branch at 2b804213cf. A cached explicit launch could
admit a removed reasoning level, then reach a provider session. The previous
atomic send rejected known bad values as a generic invalid request, accepted
missing descriptors, and did not check the thread's saved choice on an
ordinary continued send.

## Decision

Reuse exact-slug and alias resolution and the provider option validator in
provider/advertisedSelection.ts. Explicit reasoningEffort, effort and
thinking_level require positive descriptor evidence. Return model_unavailable
on a lost selection so the relay can recognize selection failure. Do not
substitute a model or select a default. Retain legacy handling of optional
metadata for general interactive callers without an effort pin.

The project toolkit checks the explicit choice before launch intake. Atomic
sends check the supplied choice and continued relay sends check the stored
choice. Existing workspace overrides and launch receipt replay remain in
place. At dispatch the worker reads the latest published registry for hidden
MCP scratch and visible Work learning turns, except delegated tasks. It
applies the current workspace model list when present. Missing models and
efforts settle the attempt before session open or reuse. This is a new read
of the registry at dispatch, with no forced provider or skills scan. It
cannot detect a provider change that has not reached the registry.

## Verification and limits

- Reproduced stale high with only low available through the original launch
  toolkit and the packaged source's SQLite launch harness. No live provider.
- The complete project toolkit now refuses stale and missing metadata before
  launch for Codex, Claude and Antigravity. Atomic and ordinary send tests
  verify zero extra dispatches. A visible interactive control still starts.
- The independent SQLite probe used the existing ThreadLaunchService tests
  and a fake adapter with the effect worker enabled. Both Codex and Claude
  reached startTurn once with high when supported. After removal there were
  zero attempts and the run failed. Both removed-model controls stopped.
  These six probes used synthetic snapshots. No claim about live SDK behavior,
  billing or Python routing across machines.
- Used a disposable Node 24 server-only dependency tree, with local loopback
  for test HTTP listeners and no remote provider traffic. Server effect-tsgo
  tsrs --noEmit and focused Vite+ formatting and lint passed. The parent
  checkout's check:changed cannot resolve vite-plus because its earlier
  shared install was removed.
- No change to the client, wire shape, provider settings, signed artifacts
  or release pins. Platform owns the separate Python routing confirmation.

Final combined run passed 319 tests across the project handlers,
RelayFastPath, OrchestratorMcpService, ThreadLaunchService and
ProviderTurnStartService suites. The first sandbox denied loopback listeners.
Allowing local test sockets resolved those failures.

## Targeted review correction

The first guard forced health and workspace probes on delegated tasks.
A transient skills failure could stop unrelated work. Replaced those probes
with a dispatch-time registry read and limited the check to the relay paths.
Added delegation, interactive, visible MCP and pinned-model controls.
Test layers now provide the registry explicitly.

All 692 tests passed in the ten-file run covering the three MCP suites,
ThreadLaunchService, ProviderTurnStartService, runtimeLayer,
DelegatedCompletionDelivery, ProjectSettingsUpgrade, ClaudeAutomaticDelivery
and SteeringCompletion. Server typecheck and touched-file lint passed.
The repeated six-case SQLite proof used the relay's hidden thread shape.
All four fake-provider result records, including both failed turn events,
matched the initial capture exactly. The proof used no live providers.
