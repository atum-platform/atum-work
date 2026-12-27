# Atum Work 0.1.56 Wave 5 review

Compared 086c1e9d2077 through 5df79a9ecf03 with v0.1.17. The two original commits remain intact. The review keeps 95 upstream files modified, including only ChatView.tsx in the web source tree. The extra fork-only file is this note.

## Runtime corrections

- Reuse the startup company root, but resolve candidates on every decision. The five-second path cache could retain a prior directory resolution across a filesystem change. Only absent components may be appended to a real ancestor. Failed provider metadata lookups no longer admit an unverified entry to the company list.
- Settle completed Work deliverables after checkpoint capture using the matching scope's cwd and the specific run. The current thread or project path may have moved. Keep the upstream finalizer and its background refresh intact.
- Restore loopback peer normalization and keep the company door's original address selection. Require matching Work metadata on session resolution and revoke an issued session if native provisioning fails.
- Bound Darwin ps calls to two seconds, reject snapshots missing the observer, and signal recorded live identities once per phase. The macOS snapshot is still observational, without an atomic PID handle.
- Name unattended Codex roots by server PID and instance. The deferred sweep skips live owners using serverRuntimeState.isProcessAlive. Scoped finalizers still clean individual runs. A reused live PID can postpone cleanup to a later boot.
- Coalesce hold polls, keep concurrent desktop binds from being overwritten by an older empty read, and drain pending BetterOffice evictions when closing the pool.

## Verification and handoff

502 patch anchors across 81 modules matched once on stock, checkout and branded inputs. Compared both former canonical JSON helpers on 16 fixtures each. Focused company, auth, MCP, desktop restart, Codex, finalization, idle timer, design and cold-open tests ran with the available local tools. The router fixture now supplies a real config atom. The design test follows the drop sequence without assuming a fixed number of messages per frame, then verifies no write.

The workflow includes the missing split suites and relay package. This filtered checkout lacks Alchemy and relay dependencies. No dependency installation, remote operations, or deployment was performed. Use the exact-commit local verification report for handoff and run hosted checks before promotion.
