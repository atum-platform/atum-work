# Atum Work standalone runtime

The fork merges upstream stable tags so the release commit and the Work branch both remain
ancestors. The current base is T3 Code `v0.1.17` (`7d83e0cad934e53da313b1e4e410695d9706669d`).
The archive workflow supplies this tag to `build.mjs` independently of the Work runtime version.
Electron is pinned to `44.12.2` in the desktop package and the workspace lockfile.

The sync adopts upstream model-search weighting, project pickers, browser tool capabilities
and thread groups. The Work project chip and filter icon extend the upstream pickers. Work
keeps its managed provider isolation, relay wait and error handling, and desktop peer exchange.
Docs, Sheets, Slides and Design studios remain opt-in. Preserve the `0.5.0` font overrides
when validating BetterOffice pruning in the staged CLI archive.

The Work archive passes `--atum-work-slim`. Its Voice settings still use the server for
local transcription and MP3 encoding, so keep `transcribe-cpp` and `@breezystack/lamejs`.
Without ONNX or Speech Rule Engine, transcript cleanup uses word lists and formulas use
TeX. Only run the ONNX binding cleanup when the staged manifest includes the package.
Playwright installs skills from Markdown, so limit Markdown removal to known package docs.
Run `cd scripts && vp test run atum-work/slimArchive.test.ts` for a small staging check
with a substitute installer. The macOS archive smoke test still verifies installed binaries.

The preview panel reads binary write support directly from the selected environment's config.
The enabled-environment catalog can be empty while a draft already has its own config. Verify
the HTML editor in Work and the unchanged preview in Code with the browser parity gate.

For Atum Connect, the relay stack, Hyperdrive and metrics share one database selection. External
Postgres is the default. Only an explicit `RELAY_DATABASE_PROVIDER=planetscale` selects PlanetScale.
External and trial origins use the five-connection limit in the Atum Connect runbook. Trial mode
skips analytics sampling and returns 404 for mobile telemetry. The relay trial and loopback tests
cover provider selection and identity exchange without provisioning resources.

## Verify fork hygiene before or after an upstream merge

```sh
git fetch --no-tags https://github.com/pingdotgg/t3code refs/tags/v0.1.17:refs/tags/v0.1.17
node scripts/atum-work/fork-check.mjs --brand-map atum-work/brand.json
node scripts/atum-work/fork-surface.mjs --check
node scripts/atum-work/code-mode-gate.mjs
node scripts/atum-work/license-gate.mjs
```

Upstream `v0.1.16` removed the per-package `typecheck` tasks. Type errors and the Effect rules now
run through Oxlint, which only the `effect-tsgo` build provides, so a bare `vp lint` fails on the
unknown `effecttsgo` plugin. The verification workflow runs:

```sh
vp exec effect-tsgo vp check --no-fmt --no-lint apps/server apps/web scripts   # types only
vp exec effect-tsgo vp lint --report-unused-disable-directives <named files>
```

Suppress an Effect rule with `// oxlint-disable effecttsgo/<rule> -- reason`; the older
`@effect-diagnostics` comments fail `t3code/require-suppression-reason`. Linting whole packages
still reports fork-owned files that predate upstream's newer rules (mostly
`t3code/no-mock-soup-in-tests`), so the workflow lints its named files only.

Every upstream sync can add Lucide icons the Work build has no glyph for; the build then stops at
startup with `unmapped Lucide icon <Name>`. Add each one to `apps/web/src/atum/atum-icon-map.json`
using a glyph the Atum Kit ships, then run `node apps/web/scripts/build-atum-icons.mjs` and
`vp fmt apps/web/src/atum/lucide-phosphor.tsx`. The `v0.1.16` sync mapped `CheckCheck`, `CloudOff`,
`FingerprintPattern` (key), `SquareArrowDownLeft` (arrows-in) and `Ungroup` (link-break); the last
three are nearest-fit stand-ins until the Kit carries closer glyphs.

`fork-check.mjs` replaces the old linear-rebase `replay.sh` for our merge-based upstream cadence:
it verifies the pinned upstream tag (`v0.1.17` in `scripts/atum-work/fork-surface.json`) is an
ancestor of `HEAD`, enforces the `fork-surface.mjs` modified-upstream-file ratchet, checks provider
identity anchors and `git diff --check`, and optionally prints an informational merge-tree conflict
count when `--next-tag <ref>` is passed.

`code-mode-gate.mjs` verifies that every extension point in `apps/web/src/atum/seams.ts` returns
its identity default in Code mode and that unmodified upstream Code-mode suites match stock
behavior under `VITE_ATUM_WORK_BUILD=1` (with any reviewed brand/theme visual-only differences
documented in `scripts/atum-work/code-mode-gate.allowlist.json`).

`license-gate.mjs` lists the production dependencies of `@t3tools/web` and the server (`t3`) and
refuses AGPL, GPL (not LGPL), SSPL, BUSL, NOASSERTION and unknown licences. A dual licence with a
refused option passes only through an election recorded in the script (JSZip: MIT, see `NOTICE`);
reviewed upstream packages with proprietary terms are listed with their reason.
Vendored source (no npm package) is gated through its `provenance.json`: an allowed licence, named
in `NOTICE`, and carried by the web licence manifest. Atum's notices are appended to upstream's in
the fork-owned `third-party-licenses.atum.config.json` (the web build reads it; upstream's
`third-party-licenses.config.json` stays untouched). Regenerate it after an upstream sync with
`node scripts/atum-work/license-gate.mjs --write-config`; the gate fails while it is stale.

## Generate and build

Place the release map at `atum-work/brand.json` for the verification workflow.
The map has three fields:

- `strings` contains objects with `file` relative to `apps/web`, literal `from` and `to`
  strings, and an exact `count`. Replacements run in map order.
- `assets` contains objects with `file` relative to `apps/web`, a `source` relative
  to the map, and the exact `upstreamSha256` of the file being replaced.
- `icons` maps all six upstream web icon output filenames to replacement paths
  relative to the map. Upstream copies development icons during server assembly,
  so the Work build installs these overrides after that step.

`atum-work/brand.json` is generated. Edit `atum-work/brand.rules.json` (explicit entries, then
tokens that match only after a non-identifier character) and run
`node scripts/atum-work/brand-map.mjs`; after a pin bump, rerun it and review the count diff.
Tokens run over `apps/web`, `packages/shared` and `packages/client-runtime`. `packages/contracts`
takes explicit message-text entries only. Three archive-only replacements set the
[Work Codex identity](../../docs/operations/work-codex-identity.md). Source builds keep
their original identity. The map also
limits the web locales to English (Vietnamese arrives with Q5), because rebranded English source
no longer matches the upstream catalogs' hashes.

Validate the map with `node scripts/atum-work/brand.mjs --check atum-work/brand.json`.
Before a release, typecheck web, shared, client-runtime, contracts and server with the map applied.

## Theme

`atum-work/theme/atum.json` is Atum's palette in T3's theme format, colours only, copied byte for byte from
the Kit: `node scripts/atum-work/theme.mjs <atum-desktop>/packages/atum-kit/dist/atum-t3-theme.json`. The
provenance file beside it records the source and its hash. Desktop main publishes the same file as Work's
environment theme (`theme set <path>/atum.json` with the scoped `T3CODE_HOME`), and the Atum web build bundles
this copy as its fallback, painted whenever no theme resolves (`apps/web/src/atum/atumPalette.ts`), so Work
never shows stock T3's colours. Layout changes go in components under the Atum build flag, not in theme CSS
(`docs/work-layout-consistency-1127.md`).

## OpenDesign edit mode (HTML design studio)

`apps/web/src/atum/design-studio/vendor/open-design/{bridge,source-patches,types}.ts` and its
`LICENSE` are OpenDesign's `apps/web/src/edit-mode` at `open-design-v0.27.3`
(`2fadcd53cdd628e4e5f771f31a7298c15a288658`, Apache-2.0), byte for byte. Never edit them: every Atum
rule lives in `design-studio/designEdit.logic.ts` and the server's `assets/WorkDesignEdit.ts`. The
server injects the bridge from `packages/shared/src/workDesignBridge.generated.ts`, generated from
the vendored builders:

```sh
node scripts/atum-work/open-design-kit.mjs --check          # CI: digests, pin, generated bridge current
node scripts/atum-work/open-design-kit.mjs --write-bridge   # after a re-vendor
node scripts/atum-work/open-design-kit.mjs --sync <open-design checkout>   # re-vendor at the pin
```

## Shell sheet

`apps/web/src/atum/shell-kit/atum-shell.{css,json}` is the Kit's shell sheet: the panel materials, vibrancy tints,
icon button, row and panel-foot rules Chats and Work share, plus the T3 bridge scoped to `:root[data-atum-mode]`.
Never edit it; re-vendor it from a merged atum-desktop commit and commit the new provenance:

```sh
node scripts/atum-work/shell-kit.mjs --sync <atum-desktop> <commit>
node scripts/atum-work/shell-kit.mjs --check   # CI: digests, sizes and the Kit's own manifest
node scripts/atum-work/shell-kit.mjs --check-bundle apps/web/dist   # after a standalone (non-Atum) web build
```

Only the Atum build loads it (`apps/web/src/atum/shellKit.ts`, dynamically imported from `main.tsx`), together with
Work's own Atum-only rules in `apps/web/src/atum/workShell.css`. The host's material reaches the guest as
`window.atumWork.shell` and sets `html[data-atum-vibrancy]` (`apps/web/src/atum/shellMaterial.ts`).

In a dedicated checkout on macOS arm64, install the locked web, server and scripts
dependencies using Vite+. Use the Node version specified in the root manifest,
the LICENSE from that verified official Node distribution, and a Rust toolchain.

```sh
node scripts/atum-work/build.mjs v0.1.17 atum-work/brand.json /path/to/Node/LICENSE /path/to/output
node apps/web/node_modules/playwright/cli.js install --only-shell chromium
node scripts/atum-work/smoke.mjs /path/to/output/atum-work-0.1.17-darwin-arm64.tar.gz "Atum Work"
```

The output uses upstream’s single executable and relocatable layout. It includes
the web client and its web/server dependency notices, the actual staged npm
packages, the resource monitor’s macOS dependency notices, the upstream MIT
license, and the embedded Node license. The pinned objc2 source revisions share the same notice and expose MIT as an
option. Their packages omit those files, so the build carries the [original notice](https://github.com/madsmtm/objc2/blob/7b1abfd750a2cacaea71d6a56ecfb83cb7de560b/LICENSE.md)
and the [upstream MIT text](https://api.github.com/repos/madsmtm/objc2/git/blobs/ce8c4c17fd88f6cf5f3720c08fa685434e3cbcbb).
The build rejects a new objc2 source revision until its notice is reviewed.

The build emits a SHA-256 sidecar.
The build uses ad-hoc signing; the embedding desktop app owns distribution signing.

## Desktop contracts

Start the bundled binary directly in loopback web mode with `--no-browser`, from
a dedicated empty working directory and a scoped home. Consume the one-time
`pairingUrl:` stdout line before log forwarding. Keep Connect unconfigured and
pass a controlled environment. The shipped web build skips automatic Welcome
onboarding, the server defaults analytics off, and storage cleanup keeps the
upstream default.

Desktop main owns update and rollback. The upstream launcher runs the child in
`serve` mode with stdout and stderr directed to its log and can restart the
restored pin immediately. Main preserves the upstream prepared/committed trial
boundary and finishes auth reset before launching on a restored home.

Provision the managed ACP provider with instance ID `atum-managed`, and set
`textGenerationModelSelection` to it. Work uses the platform's
`atum-display-2026-11-27.json` as display metadata for this OpenRouter-backed provider.
ACP supplies the eligible rows and the existing route IDs. The metadata orders the shortlist and
marks the remaining admitted models for T3's native **Show more** group. Keep the ACP IDs when
refreshing the catalog because saved threads and model preferences reference them. Before pinning a
release, verify the shortlist and expanded rows with the paired ACP producer.

Upstream's default title model is the `codex` instance, and
the server runs a `codex` CLI it finds (for example `/opt/homebrew/bin/codex`) even with that
instance disabled and PATH narrowed, which would send titles to the person's ChatGPT plan. The sandboxed
owner view's preload exposes `window.atumWork.readModelAccess()`, a zero-argument
read through desktop main to the managed-model proxy. Return `allowed`, `empty`,
or `unavailable`. Main owns the caller's account and origin validation and bounds
the IPC call. No proxy credentials or URLs cross into the view. A refused or failed
check keeps the draft and skips dispatch. The proxy's own metering decision also
covers races after the read.

## Work question connector

Build Work runtime 0.1.12 on the upstream `v0.1.11` base using the optional
fifth packer argument `v0.1.12`. The upstream tag still gates source ancestry.

The supervisor passes the connector credential on an inherited pipe, which the
server drains and closes at startup. Desktop checks the live native invocation
before each answer release. Provider choice and informational provenance do
not affect answer eligibility. T3 reads its native managed policy sources.
