# Personal Work service on macOS

Source checkpoint for the Work archive on the v0.1.17 upstream pin. The installer is opt-in. Desktop integration, packaged acceptance and a real unattended document run are still open.

## Native implementation

- The release build extends its reversible brand plan in `scripts/atum-work/service-overlay.mjs`. Exact anchors in `binMain.ts`, `cloud/bootService.ts` and `serviceLauncher.ts` must match once. The build fails on drift. Plain source and unbranded CLI builds retain upstream service commands. **Never run those commands as the Work installer.**
- Native `bootService.ts` owns the plist, stable launcher copy, status, restart and uninstall. `serviceLauncher.ts` owns the selection lease, IPC, backup, trial and restore. Work replaces the stock label and download hook, checks the profile and runtime before spawning, and uses the native protocol 4 preflight including both migration histories. The dedicated update layer accepts only pre-staged stable versions and retains managed update restrictions. It does not fetch, auto-upgrade or prune.
- `serverOwnership.ts` owns the lock. The service uses the existing web listener on IPv4 loopback, with launcher IPC required. No desktop bootstrap secret, dev URL, LAN bind or Tailscale Serve. The existing company sidecar stays separate. Native MCP grant, relay binding, approval, unattended-driver and project guards still apply.

## Desktop Main contract

1. Resolve the authenticated account and personal profile first. Persist a distinct random 32-byte opaque identifier per account/profile in the trusted Desktop mapping. Encode it as 64 lowercase hex digits. Create `$HOME/Library/Application Support/Atum/WorkServices/<identifier>` as the current user with mode 0700. Use a canonical absolute HOME and this exact directory as both `T3CODE_HOME` and `--base-dir`. Reject links, foreign ownership, an ambiguous identity or a stale mapping. Never reuse a company, upstream or another account's directory. The label is `com.atum.work.service.` plus lowercase SHA-256 of the UTF-8 absolute base path without a trailing newline. The plist name and `T3_BOOT_SERVICE_UNIT` are the label plus `.plist`.
2. Independently verify the signed or release-pinned bundle **before execution**. Use only its absolute `Contents/Resources/work-runtime/t3` SEA. Supply `ATUM_WORK_RUNTIME_VERSION` (exact embedded stable version without v) and `ATUM_WORK_RUNTIME_SHA256` (reviewed final runtime tree digest). These are trusted host inputs. Neither the environment nor the writable local cache authenticates the publisher against a hostile same-UID process. Use a clean environment and system PATH. Do not put credentials in the plist or service.env.
3. Run `"$T3" __work-stage` then `"$T3" service install --base-dir "$T3CODE_HOME"`. Staging verifies the copy and preflights before publishing the version. Same-version repair repeats both commands. Corrupt staged bytes block reuse. Preserve userdata and investigate before replacing a damaged cache. Never use a download, an arbitrary executable, a downgrade flag or an alternate home to recover.
4. Confirm `"$T3" service status --base-dir "$T3CODE_HOME"`, the exact plist base and program, and `launchctl print "gui/$(id -u)/$LABEL"`. Verify the held `userdata/server-owner.sqlite` lock and `userdata/server-runtime.json` with fresh ownerId, live PID, expected serverVersion, serviceManaged true, integer port and exact origin `http://127.0.0.1:<port>`. Check ownership again after authentication and on reconnect. Refuse redirects, owner changes, stale state, foreign jobs and unverifiable ownership. Do not signal a PID from a state file or start a competing sidecar.
5. For Main only, capture stdout privately from the following command. Keep the token in memory and revoke the returned sessionId when done.

```sh
"$T3" auth session issue --base-dir "$T3CODE_HOME" --json --ttl 2m \
  --subject "$LABEL.main" --scope orchestration:read --scope access:read --scope relay:read
"$T3" auth session revoke "$SESSION_ID" --base-dir "$T3CODE_HOME"
```

Only direct, non-browser, unproxied bearer requests with the exact subject and scope set qualify for GET `/api/connect/link-state`, GET `/api/auth/sessions` and GET or POST `/api/connect/relay-binding`. A valid unlinked binding returns 409. The restricted subject cannot fetch a WebSocket ticket.

6. Pair the owner client separately with `"$T3" auth pairing create --base-dir "$T3CODE_HOME" --ttl 2m --json`. Exchange its one-use credential at `POST /oauth/token` using the environment-bootstrap token exchange. Use `POST /api/auth/websocket-ticket` and the current orchestration protocol. The exact form and scoped RPC example are in `apps/server/scripts/verify-work-service.mjs`. Keep tokens out of URLs, renderer storage and logs. Release the socket on window close or quit. Leave the service running.
7. On logout, revocation or identity change, fence access immediately, close clients, discard secrets, revoke sessions and run `"$T3" service uninstall --base-dir "$T3CODE_HOME"` for the old profile. Require the job and plist gone and lock released before accepting another account. A failed stop is a blocking error. Keep userdata. Every managed child startup, including rollback, invalidates sessions and unused pairing links before serving. An unchanged personal service can retain approved Connect proof keys. Require fresh approval on owner change. Desktop owns account authorization and this logout sequence.
8. For upgrade, stage the newer signed bundle using its pins, then invoke authorized native `server.updateServer({targetVersion})` on the existing client. Check updateId in `runtime/service-state.json`, wait for a terminal status and confirm the active version and owner. On failure reattach only to the verified restored version. Never overwrite pending state or select a new version via repair.

## Read-only task startup

The Work web client waits for the active environment to grant
`orchestration:operate` before starting panel synchronization, uploading
browser traces, or automatically probing providers and workspace skills.
A read-only session can still display the existing thread. Granting access
starts the deferred checks. Revocation stops the subscriptions. This is
client behavior. Server permissions stay unchanged and a read grant still
covers the environment. Use a separate profile to isolate a single task.

Check the Work build with `node scripts/atum-work/verify-web-anchors.mjs`
and the provider readiness suites under `apps/web/src/atum`. Verify that
a read-only view attempts no panel calls, automatic probes or trace uploads,
then grant operation access and recheck the same thread.

## Connect restart contract

The personal Work service always requires native Connect approval for an unknown proof key. A returning phone on the same verified profile requests a new proof-bound grant and exchanges it with its existing key. It cannot reuse a session, a pending request, an approved but unspent link or a Main bearer. Closing the UI leaves the service and its approvals intact. This does not change the company sidecar.

The native SQLite trust table remains authoritative. The service uses the existing payload signer and server secret store to authenticate the ordered proof thumbprints and approval times together with the profile path and the exact protocol 4 selection (contents, inode and change time). Only the verification tag lives in `runtime/launcher/.connect-trust`. A tag cannot add a device. Approval and removal rotate the signing secret outside the database snapshot under the native Connect lock. A failed tag write costs another approval. The launcher removes the tag before restoring a snapshot, including when resuming an interrupted restore. Uninstall removes it before stopping the job. An install, repair that replaces selection, upgrade, downgrade, rollback or change of profile requires fresh approval. A missing, unsafe or ambiguous selection cannot be recovered by picking a cached runtime.

Desktop still owns account verification, sign-out fencing and the mapping from accounts to profile directories. A service cannot infer a hosted logout while offline. A same-user process controlling the running service or restoring the entire machine including its secrets and filesystem metadata is outside this local check.

## Verification on 2026-12-30

Node 24 source proof with a disposable HOME, outbound network denied except loopback, keychain lookup denied and stock state inaccessible. No launchd registration. The in-memory archive overlay ran with a source shim. It verified restricted access, browser, proxy and wrong-profile denial, revocation, one-time pairing, a real scratch DOCX starter, a separate ACP v2 mock task finishing after RPC disconnect, restart with session and unused-grant reset, a failed candidate exiting 7, native rollback with history intact, stop and data retention. The fixture removes its own home. The full v2 mock emits the user-message acknowledgement required by the registry adapter. Its default reply alone left the run active.

```sh
node --test scripts/atum-work/service-overlay.test.mjs
/usr/bin/sandbox-exec -p '(version 1)(allow default)(deny network-outbound)(allow network-outbound (remote ip "localhost:*"))(deny file-read* file-write* (subpath "'"$HOME"'/.t3"))(deny mach-lookup (global-name "com.apple.securityd"))' "$(command -v node)" apps/server/scripts/verify-work-service.mjs
vp exec effect-tsgo vp check apps/server/src/atum/workService*.ts apps/server/src/server.ts apps/server/src/atum/environmentAuthWrapper.ts apps/server/scripts/verify-work-service.mjs scripts/atum-work/service-*.mjs scripts/atum-work/build.mjs
(cd apps/server && ./node_modules/.bin/vp test run --maxWorkers=1 src/cloud/bootService.test.ts src/cloud/servicePreflight.test.ts src/cloud/serviceSelectionLock.test.ts src/serviceLauncher.test.ts src/cli/service.test.ts src/startupAccess.test.ts src/project/ManagedProjectFolders.test.ts src/orchestration-v2/ThreadLaunchService.test.ts src/atum/wave6LifecycleInvariants.test.ts src/atum/wave7Hardening.test.ts src/atum/wave8Hardening.test.ts src/mcp/McpHttpServer.atum.test.ts src/mcp/OrchestratorMcpService.atum.test.ts src/cloud/CloudLink.atum.test.ts)
(cd apps/server && ./node_modules/.bin/vp test run --maxWorkers=1 src/orchestration-v2/RuntimePolicy.atum.test.ts src/orchestration-v2/ProviderSessionManager.atum.test.ts src/mcp/McpHttpServer.nativeConsent.test.ts src/mcp/ThreadMcpServers.test.ts src/mcp/RelayFastPath.test.ts src/project/workDeliverable.test.ts)
node scripts/atum-work/fork-surface.mjs --check
```

The two focused server groups passed 173 and 60 tests respectively, including native consent, provider isolation, receipts and deliverables. The registry mock is intentionally ineligible for unattended runs. A real personal scheduled document action needs a current owner_schedule grant, installation binding and a supported isolated driver. No provider or credential was used to simulate that authorization.

## Reconnect verification on 2026-12-31

The disposable Node test loads the release overlay through Node module hooks and the native auth layer over on-disk SQLite. It uses generated proof thumbprints at the auth boundary, without a phone, network relay or hosted account. The rollback fixture seeds the native restore marker and truncates a disposable database to simulate a process interruption. It runs the real launcher recovery, confirms the restored database contains the removed proof key and checks that reconnect still requires approval. A fake child exits under the test launcher's control. No system service is registered.

```sh
node --test --test-concurrency=1 scripts/atum-work/brand.test.mjs scripts/atum-work/service-overlay.test.mjs apps/server/scripts/work-service-trust.test.mjs
vp exec effect-tsgo vp check apps/server/src/atum/workService*.ts apps/server/src/server.ts apps/server/src/atum/environmentAuthWrapper.ts apps/server/scripts/verify-work-service.mjs apps/server/scripts/work-service-trust.test.mjs scripts/atum-work/service-*.mjs scripts/atum-work/build.mjs
(cd apps/server && ./node_modules/.bin/vp test run --maxWorkers=1 src/auth/EnvironmentAuth.test.ts src/atum/desktopPeer/desktopPeerBinding.test.ts src/atum/company/companyAuthAndProject.w1a.test.ts src/cloud/CloudLink.atum.test.ts src/serviceLauncher.test.ts)
```

All 19 Node tests and 93 tests in five focused server suites passed locally. The focused 12-file check passed formatting, lint and type checks. The sandboxed source proof above passed through failed-trial recovery and data retention during this change. The standard hosted verification job now includes the overlay and reconnect tests. Hosted execution and device-level acceptance are outstanding.

## Keeping the server responsive during an update

The running server checks the proposed local bundle before the launcher
accepts a trial. A synchronous read of the whole runtime can stall the RPC
connection through its heartbeat interval. Digest traversal now awaits
filesystem operations in the same sorted order, sharing a single 1 MiB buffer.
It checks the same files, executable bits, lengths and bytes. Installation,
preflight and child launch all await the result. A launcher that is stopping
during verification must leave the child stopped.

On an arm64 test Mac, a 25 ms timer measured the longest gap during one
verification of a 4,006-file bundle. On internal storage the gap went from
1,163 to 38 ms. On a busy external volume it went from 6,561 to 30 ms.
The latter read took 8,155 ms in total, up from 6,537 ms. These are individual
samples of the digest routine. They exclude copying and starting the service.
Both returned the same pinned digest. The service overlay test also checks
that another event loop turn can run before verification finishes.

Run `node --test scripts/atum-work/service-overlay.test.mjs apps/server/scripts/work-service-trust.test.mjs`
and the source proof above for integrity, ownership, session revocation and
failed-trial recovery. Run the packaged exercise below before distribution.

## Single-archive check in hosted CI

The [archive job](../../.github/workflows/atum-work-archive.yml) runs `smoke.mjs` with `--disposable-archive` on the hosted macOS arm64 runner. Version branch pushes keep the v0.1.17 smoke stamp. Dispatch with a reviewed stable version for a candidate build. The job checks the build checksum before and after smoke and uploads only the tested archive and checksum.

The [smoke script](../../scripts/atum-work/smoke.mjs) hashes the extracted tree before startup. After browser smoke and shutdown it moves that same tree into a temporary app layout. The [service proof](../../apps/server/scripts/verify-work-service.mjs) rechecks the digest, uses an owner-only temporary home and exercises the native installer with generated grants and a local ACP mock. A missing GUI domain fails the job. Require the status, same-version repair, targeted launcher SIGKILL and KeepAlive, explicit restart, revocation, history, uninstall/reinstall and final data retention checks to pass. The final uninstall must remove the plist and job and release the ownership lock.

Only this hosted mode omits the second-version trial. Its digest checks continuity within one build. Publisher verification, offline two-bundle rollback and upgrade, and persistence across a login still need separate acceptance. Keep the six-input proof below for release testing.

### Optional two-version launchd trial in hosted CI

Manual `workflow_dispatch` on [atum-work-archive.yml](../../.github/workflows/atum-work-archive.yml) accepts `upgrade_launchd: true` with strictly increasing stable versions (`version > pin`, for example `pin: v0.1.17` and `version: v0.1.60`). Normal branch pushes and default dispatches keep `upgrade_launchd: false` and the single-archive flow above.

When `upgrade_launchd` is enabled on the hosted macOS runner, the job validates `version > pin` with `compareExactServiceVersions` before building, runs candidate `smoke.mjs` without `--disposable-archive` (retaining archive, brand, addon, browser and Codex probe checks without duplicating a single-archive `launchd` pass), builds the older `pin` version from the same verified checkout into a disposable directory, verifies both archive checksums, signatures, `--version` outputs and `runtimeDigest` tree hashes, and runs `apps/server/scripts/verify-work-service.mjs` in native two-version `launchd` mode (`ATUM_PROOF_LAUNCHD=disposable-mac` with all six `ATUM_PROOF_V{1,2}_*` inputs and an isolated temporary `HOME`). The disposable `pin` build is removed on exit and only the candidate `version` archive and `SHA256SUMS` are uploaded with the same 5-day retention. Because both bundles come from one commit with ad-hoc signing, this exercises native `launchd` upgrade/rollback on macOS 15 but does not replace publisher signing/notarization, cross-revision migration testing or OS login persistence.

Local verification on Node 26.14.0 covered the four overlay tests, the two-script check, YAML and Bash syntax, and seven read-only guard cases covering local, self-hosted, conflicting and unknown modes. No launch agent was registered locally. GUI results must come from the archive job for the exact revision.

```sh
node --test --test-concurrency=1 scripts/atum-work/service-overlay.test.mjs
vp exec effect-tsgo vp check apps/server/scripts/verify-work-service.mjs scripts/atum-work/smoke.mjs
```

## Packaged acceptance on a disposable Mac only

Use a logged-in isolated GUI test user on an offline Apple silicon Mac with Node 26.14.0 and this checkout's dependencies. Provide two independently reviewed Work-enabled bundles with increasing stable versions and their trusted final tree hashes. No installed application is needed. The digest helper hashes sorted regular file paths, executable bits, sizes and bytes, excluding only root installer markers. At release time calculate it after signing, separately from the archive SHA-256.

```sh
node --input-type=module -e 'import {runtimeDigest} from "./apps/server/src/atum/workService.ts"; console.log(await runtimeDigest(process.argv[1]))' "$APP/Contents/Resources/work-runtime"
```

For a direct launcher check, supply the same six bundle inputs below, omit
`ATUM_PROOF_LAUNCHD` and run
`node apps/server/scripts/verify-work-service.mjs --packaged`.
This starts the real packaged launcher as a child in a temporary profile
without registering a login job. It checks a failed trial and a successful
upgrade, reports setup and restart times, and removes its profile on exit.
The fixture uses a local model double. A direct run cannot establish login,
repair or KeepAlive behavior.

For the full launchd acceptance run, supply the six release inputs from
the repository root.

```sh
ATUM_PROOF_LAUNCHD=disposable-mac \
ATUM_PROOF_V1_APP="${APP1:?}" ATUM_PROOF_V1_VERSION="${VERSION1:?}" ATUM_PROOF_V1_SHA256="${TREE1:?}" \
ATUM_PROOF_V2_APP="${APP2:?}" ATUM_PROOF_V2_VERSION="${VERSION2:?}" ATUM_PROOF_V2_SHA256="${TREE2:?}" \
node apps/server/scripts/verify-work-service.mjs
```

This explicitly enabled mode loads a randomly named job from a temporary HOME into the test GUI domain. It checks native install, attach, repair via restart-pending, targeted launchctl crash recovery, uninstall/reinstall, failure after handoff by removing execute permission on the disposable V2 copy, restore, successful V2 commit and final uninstall. It never changes either bundle. If cleanup fails, preserve the fixture and inspect its exact job and ownership before retrying. OS login persistence, actual Desktop close/quit, account switching, logout and a live scheduled action remain separate integration tests. Do not promote based on source proof alone.
