# Work provider identity, 31 December 2026

The release map sets the name and originator for the packaged Codex client
and the dynamic managed sign-in hint. The signed-out app-server fixture
checks the packaged child independently of the existing fresh-home test.
See [identity and release limits](../operations/work-codex-identity.md).

Local checks with Node 26.14.0 ran from the repository root.

```sh
node --test --test-concurrency=1 scripts/atum-work/{brand,service-overlay,fork-surface,fork-check,code-mode-gate}.test.mjs
node scripts/atum-work/brand-map.mjs
node scripts/atum-work/fork-check.mjs --brand-map atum-work/brand.json
node scripts/atum-work/fork-surface.mjs --check
node scripts/atum-work/brand.mjs --check atum-work/brand.json
node scripts/atum-work/verify-web-anchors.mjs
vp exec effect-tsgo vp lint --report-unused-disable-directives scripts/atum-work/{brand,brand.test,build,fork-check,smoke,codex-handshake-fake}.mjs
```

20 tests passed. Regeneration was byte-identical. 560 web anchors passed in
84 files and the modified upstream file count stayed at 12. The focused
Effect lint passed.

Run the provider checks from `apps/server` with empty test homes.

```sh
./node_modules/.bin/vp test run --maxWorkers=2 src/provider/{CodexCliAuth,CodexChatGptAuth,CodexProvider,Drivers/CodexDriver}.test.ts src/orchestration-v2/Adapters/CodexAdapter.test.ts src/textGeneration/CodexTextGeneration.test.ts src/atum/personalDocumentHost.test.ts
```

All 282 tests passed. The positive-credit regression covers a plan that
changes between approval and dispatch. It must stop before model use.

## macOS arm64 archive check

Follow the [build and smoke commands](../../scripts/atum-work/README.md)
in a disposable checkout with the v0.1.17 test version. The archive built
from d5e01882a1 with Node 26.14.0 weighed 172,933,756 bytes. Its local SHA-256
was `a6a727f67e6733c787ae73eb2dbf192286dbd67de3a74aa4235095111fd51a90`.

The signed-out peer initially replied before saving its observations.
Inserting a 550 ms pause after the reply reproduced a lost receipt even
after the peer observed `account/read`. Work can close that process as
soon as it has its answer. The test now saves the receipt atomically first.
This change is only to the test fixture outside the archive.

The unchanged smoke runner and corrected peer passed with the original
timeouts. Startup reported the connection, providers and painted threads.
The fresh home paired locally and kept Connect off. The isolated second
home recorded the packaged client identity and version. Some earlier
runs on the busy build host also timed out waiting for initial navigation.

This was a local archive exercise. It did not install a service or contact
a model. Hosted service lifecycle verification and any product pin remain
separate.

### Browser verification on the hosted runner

The document history scenario in the twelve-file Chromium group reached
its 15 second limit on the third editor layout. The file and history
assertions had already succeeded. Replaying the group on a busy Mac
showed time spent waiting for editor layout and pointer actions. Splitting
the scenario or starting the editor import earlier still produced a stall.

Run just this browser group one file at a time. Keep its twelve inputs,
all assertions, the test deadline and other groups intact. To reproduce,
run the browser command containing EventRouter from the Work workflow
under apps/web with Chromium installed. Two serial local runs passed
64/64 in 95.62 and 86.94 seconds. The history test took 7.073 and 6.336
seconds. The local cold build allowed 240 seconds for browser connection
during dependency optimization. Hosted startup settings are unchanged.
