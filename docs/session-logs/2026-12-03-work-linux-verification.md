# Work pull request verification on Linux

GitHub failed to assign the hosted macOS arm64 verify job in all five attempts of run 46695889602. Job 143750873794 had no runner and GitHub annotated it with the hosted runner acquisition and macOS arm64 capacity errors.

The same verify check now runs brand validation, scoped typecheck and lint, Chromium browser tests with Linux system dependencies, and unit tests on ubuntu-latest. The Antigravity provider tests run alongside the other server unit tests. The native Rust resource monitor, embedded darwin-arm64 Node runtime, archive and runtime smoke test are covered by the existing Atum Work archive workflow on release-branch source pushes or manual dispatch. A green Linux verify check gates merging. A successful macOS arm64 build and smoke test still gates publishing the archive.

Land this workflow into feat/work-runtime-0.1.16. Merge that base into the Antigravity PR branch, then require verify on the updated head. The workflow-only merge does not match the archive push path filters.
