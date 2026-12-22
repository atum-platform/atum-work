# CI: GitHub-hosted runners instead of Blacksmith

2026-12-22. This repository is public, so standard GitHub-hosted runners are
free. Every `blacksmith-*` label in `.github` now maps to:

| Blacksmith | GitHub-hosted |
| --- | --- |
| `*-ubuntu-2404` (2 to 32 vCPU) | `ubuntu-24.04` |
| `*-ubuntu-2404-arm` | `ubuntu-24.04-arm` |
| `*-macos-26` | `macos-26` |
| `*-macos-27` | `xcode-27` |
| `*-windows-2025` | `windows-2025` |

`ubuntu-24.04` is pinned because `ubuntu-latest` is now 26.04. The
`useblacksmith/stickydisk` steps are removed (Gradle and ccache build cold), and
steps that run without `setup-apt-mirrors` no longer edit the Blacksmith mirror
list.

Known risk: jobs that had 8 to 32 vCPUs now get far fewer, and their
`timeout-minutes` are unchanged. Raise a timeout when a job proves to need it.
Syncing from upstream `pingdotgg/t3code` can reintroduce Blacksmith labels.
`actionlint` does not know `xcode-27` yet; the label is listed in
`actions/runner-images`.
