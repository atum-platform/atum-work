# Work service repair on macOS · 1 January 2027

[The disposable macOS archive run](https://github.com/atum-platform/atum-work/actions/runs/53020318450)
failed during repair and cleanup. The Work overlay inherited an optional
`launchctl bootout --wait` from v0.1.17. [Upstream reports that macOS 15
rejects the flag](https://github.com/pingdotgg/t3code/issues/11995). With that
response simulated, the previous overlay tried to load the same job again.

Work now calls plain `bootout` for its GUI job. Inside the existing step
deadline, wait for the label to disappear, confirm its GUI domain is still
available, then wait for the server to release its SQLite ownership lock.
A rejected unload while the job is still present stops repair or uninstall
before the plist is removed. An already absent job is safe to remove.
The fixture logs a fixed operation name, numeric status when available and
source locations. It keeps CLI arguments, output and RPC errors private.
The upstream source tree and fork ratchet are unchanged.

## Verification

Run on Node 26.14 with the fork's scoped dependencies and Chromium headless shell.

```sh
node --test --test-concurrency=1 scripts/atum-work/{fork-surface,fork-check,code-mode-gate,brand,service-overlay}.test.mjs apps/server/scripts/work-service-trust.test.mjs
node scripts/atum-work/brand.mjs --check atum-work/brand.json
node scripts/atum-work/fork-check.mjs --brand-map atum-work/brand.json
node scripts/atum-work/code-mode-gate.mjs
vp exec effect-tsgo vp check --no-fmt --no-lint apps/server apps/web scripts
```

31 tests passed. Brand and fork checks passed. Code-mode passed 11 identity
checks, 294 cases on each side and five browser tests. The first browser
attempt had no matching executable. After installing the pinned headless
shell into an isolated cache the full gate passed. Type checks passed
across 5,133 files. The Atum workflow lint selection and changed-file
lint passed. A local replay through the actual service overlay with a
simulated job manager reproduced the original failure, handled delayed
unload and preserved the plist when the job refused to stop.

`vp run check:changed origin/feat/work-runtime-0.1.16 --compact --concurrency 1`
passed formatting, GraphQL and tests. Its broader lint and Knip checks
remain red in the untouched OpenCode driver, mobile config (Expo absent
from this scoped install) and existing Lucide exports. No exemption was added.

The real launchd check still belongs to the disposable macOS archive job.
Keep the installed service and pinned release unchanged until it passes.
