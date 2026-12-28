# Work 0.1.59 Wave 8 review and fixes

Reviewed the five slices from 3acc4ab3acfdd83d39a722a096cf9605a88c9c0c through
2adbead998cb4b8869a6ebc1d54e336713ace066 against v0.1.17. The coordinator owns
publication. This is one local checkpoint on feat/work-wave8-0159.

## Runtime decisions

- Import JSONC Work keys before stock settings can rewrite them. Persist atomically before
  publishing state. A later boot uses the separate Work file. Leave failures visible so a
  failed import cannot silently replace saved preferences with defaults. Prevent stale reads
  and mode changes from overwriting other project preferences. Round-trip the Work shortcut
  through override extraction without changing shortcut precedence.
- Keep Claude SDK process and stream ownership upstream. Require strict registration before
  returning a relay session and refresh managed servers on the live query. Launch unattended
  Codex with isolated home and exact arguments, refuse extra permission grants, and map MCP
  notifications and shared-session thread identities at the client boundary.
- Use the same installation gate at session admission and during turns. Release leases after
  process shutdown, including interrupted release. Keep isolated sessions out of ordinary MCP
  credential issuance. Preserve the inline handoff when resuming on a different provider.
- Restore the pre-open SQLite checks, native workers and V2 migration boundary. Decode stored
  thread JSON with the persistence codec. Use Work projections throughout the runtime, invalidate
  hidden IDs on batched writes and exclude deleted rows. Keep panel cleanup socket-scoped.
- Detect moved directories behind new ancestor symlinks even if leaf and parent inodes survive.
  Protect runtime assets, skill trees and license notices in generic archive pruning.

## Verification and limits

Local Node 24.21 with workspace Vite+. Repaired missing cloned dependencies in ignored module
directories using workspace links and lockfile-verified packages. No package manifest changed.
Used installed Chrome with a temporary Playwright launch path because its pinned headless
shell was absent. Before the checkpoint the fork check reported 12 modifications, zero deletions,
560 matched anchors and identical pinned upstream files. Script tests, archive tests, CI lint,
typecheck, stock and fork code parity (294 each) and five browser parity tests passed separately.
Focused runs covered migration bytes, consent, budgets, provider leases, hidden threads,
company mode, title generation, provider fallback and portable handoff. Use isolated files for
the replay and consent suites because shared module mocks affect their results.

The broader lint sweep reports additional diagnostics outside the CI paths, including rules
keyed to the original MCP registration file. The stock SQLite performance tests require
StatementSync.stat from the pinned Node 26.14 toolchain. The Git branch-case assertion also
fails on this case-insensitive volume. Recheck those on the normal Linux lane. No remote CI,
deployment or paid provider calls were initiated.
