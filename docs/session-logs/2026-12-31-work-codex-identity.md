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
Effect lint passed. Archive validation is pending at this checkpoint. No
provider connection, installation or subscription request.
