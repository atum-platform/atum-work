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
7. On logout, revocation or identity change, fence access immediately, close clients, discard secrets, revoke sessions and run `"$T3" service uninstall --base-dir "$T3CODE_HOME"` for the old profile. Require the job and plist gone and lock released before accepting another account. A failed stop is a blocking error. Keep userdata. Every managed child startup, including rollback, invalidates sessions, unused pairing links and trusted Connect devices before serving. Re-pair on owner change. Desktop owns account authorization and this logout sequence.
8. For upgrade, stage the newer signed bundle using its pins, then invoke authorized native `server.updateServer({targetVersion})` on the existing client. Check updateId in `runtime/service-state.json`, wait for a terminal status and confirm the active version and owner. On failure reattach only to the verified restored version. Never overwrite pending state or select a new version via repair.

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

## Packaged acceptance on a disposable Mac only

Use a logged-in isolated GUI test user on an offline Apple silicon Mac with Node 26.14.0 and this checkout's dependencies. Provide two independently reviewed Work-enabled bundles with increasing stable versions and their trusted final tree hashes. No installed application is needed. The digest helper hashes sorted regular file paths, executable bits, sizes and bytes, excluding only root installer markers. At release time calculate it after signing, separately from the archive SHA-256.

```sh
node --input-type=module -e 'import {runtimeDigest} from "./apps/server/src/atum/workService.ts"; console.log(runtimeDigest(process.argv[1]))' "$APP/Contents/Resources/work-runtime"
```

With the six inputs supplied by the release operator, run from the repository root.

```sh
ATUM_PROOF_LAUNCHD=disposable-mac \
ATUM_PROOF_V1_APP="${APP1:?}" ATUM_PROOF_V1_VERSION="${VERSION1:?}" ATUM_PROOF_V1_SHA256="${TREE1:?}" \
ATUM_PROOF_V2_APP="${APP2:?}" ATUM_PROOF_V2_VERSION="${VERSION2:?}" ATUM_PROOF_V2_SHA256="${TREE2:?}" \
node apps/server/scripts/verify-work-service.mjs
```

This explicitly enabled mode loads a randomly named job from a temporary HOME into the test GUI domain. It checks native install, attach, repair via restart-pending, targeted launchctl crash recovery, uninstall/reinstall, failure after handoff by removing execute permission on the disposable V2 copy, restore, successful V2 commit and final uninstall. It never changes either bundle. If cleanup fails, preserve the fixture and inspect its exact job and ownership before retrying. OS login persistence, actual Desktop close/quit, account switching, logout and a live scheduled action remain separate integration tests. Do not promote based on source proof alone.
