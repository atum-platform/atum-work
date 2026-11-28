# Atum Work train, November 28, 2026

Base: `6b2428b30` (`origin/feat/work-runtime-0.1.16`).

| Merge order | PR  | Scope                            | Input tip   |
| ----------- | --- | -------------------------------- | ----------- |
| 1           | #14 | Provider autoswitch              | `c427cbe07` |
| 2           | #15 | Autoswitch controls and settings | `491268bec` |
| 3           | #16 | Unattended Claude launch         | `05ea9e76a` |
| 4           | #19 | Cowork learning, slice 3         | `ab12b0be8` |
| 5           | #20 | Cowork design, slice 6           | `43cb5372e` |
| 6           | #21 | Free provider plans              | `3dcd656fe` |
| 7           | #23 | Agent browser relay policy       | `c87215c17` |

## Integration decisions

- #14, #15, and #16 merged cleanly.
- #19 shared the launch tool, handler, test harness and budget fixture with #16. Kept the scheduled-owner grant and replay checks for unattended Claude, plus the separate native direct-message grant and thread/message replay checks for learning. Retained the grant type and both sets of handler tests. The launch description keeps the learning key and the merge used the base ceiling for the initial measurement.
- #20 merged the desktop bridge interface by keeping both the optional preview asset for deliverable opens and the learning submission method.
- #21 added an OpenRouter quota message at the same location as the learning messages in ten locale files. Kept both sets of keys and checked each resolved file for valid JSON and duplicate keys.
- #23 added a cloud-browser relay policy beside learning and unattended launch. Kept both MCP attachment tests, all three launch replay checks, and both policy fields through the command, projection, launch service and provider session. Unattended Claude and cloud browser relay each skip host MCP credential preparation. The existing learning owner binding and the cloud relay attachment requirement both apply on their respective paths.
- #20 enabled the design deliverable path for a process with desktop IPC. The finalization fixtures now supply the run lookup because the test runner also uses IPC.

## Agent context budget

The merged tool catalog initially used 61,789 UTF-8 JSON bytes. Shorter thread launch and workspace descriptions saved 69 bytes while retaining the launch, retry, link, and base-selection rules. The exact fixture is now 61,720 bytes, four below the base ceiling of 61,724. Claude and Codex instruction sizes remain 6,245 and 7,639 bytes. The Work catalog also passed its brand and size assertions.

## Local verification

- Brand-map generation and validation, provider identity, three brand tests, and all three agent-context tests passed.
- All eight touched app and workspace packages passed typechecking.
- Focused server suites passed 1,734 tests across MCP, relay, provider adapters and sessions, project, deliverables, and orchestration.
- Web unit suites passed 137 tests. Chromium passed 53 of 54 tests in the batch. The existing ChatView right-panel shortcut timed out in the batch and passed by itself.
- ACP Registry, OpenCode, provider-core, and shared suites passed 232 tests. The ACP Registry version fixture needed a 15-second allowance after its original five-second timeout. The OpenRouter isolation fixture passed separately.
- Both native admission fixtures passed in Node’s test runner with the synthetic Mac binding `ATUM_WORK_MAC_ID=mac`. They use `node:test`, so Vitest does not collect them.
- The broader Vitest server sweep passed 3,263 tests and skipped three. Its six assertion failures were in unchanged suites. The agent-session scanner, Scratch symlink and one Claude skills case passed with a canonical macOS temporary path. Three fixtures still failed on this host: Claude skills case-sensitive directories, Antigravity SIGABRT classification, and POSIX setup’s expected syntax-error exit code.
- Paid model evals were outside the local verification scope.
