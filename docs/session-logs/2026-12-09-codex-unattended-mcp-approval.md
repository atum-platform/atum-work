# REQ-MONITOR-SWEEP-STOPPED-01 (P0): unattended Codex rejects every agent-tool call

Branch `fix/p0-codex-unattended-mcp-approval`, base `621c6be46d`.

Live failure (`nms-mac-mini`, Work 0.1.37, 2026-12-09 16:09 ICT): Axe's scheduled Codex routine
connected to `atum-agent-tools`, then Codex `0.173.0-alpha.4.1` rejected every call
(`read_file`, `tool_search`, `terminal`) in about 1 ms with
`MCP tool call requires approval, but approval policy is never`.

Cause: Codex asks before every MCP tool that does not declare `readOnlyHint`, and the S2 relay
advertises `destructiveHint` / `openWorldHint`. Under `approvalPolicy: "never"` Codex rejects
the call itself, so `CodexAdapterV2` never sees the prompt.

What changed (`apps/server/src/orchestration-v2/Adapters/CodexAdapterV2.ts`):

- Tool-free unattended runs keep `approvalPolicy: "never"`.
- Tool-attached unattended runs (verified `unattendedAgentTools` servers) send
  `{ granular: { mcp_elicitations: true, request_permissions: false, rules: false, sandbox_approval: false, skill_approval: false } }`
  on `thread/start` / `thread/resume` / `thread/fork` and `turn/start`. This is the same native
  shape T3's Full access mode already uses. The read-only sandbox, `approvalsReviewer: "user"`,
  disabled web search, ephemeral `CODEX_HOME`, hardened `-c` overrides (including the
  `approval_policy="never"` config default) and the fail-closed inherited-MCP check are unchanged.
- The session records each thread's verified agent-tool server names when it builds the thread
  params. `mcpServer/elicitation/request` in an unattended session is accepted only when the
  prompt is Codex's tool-call approval (`mode: "form"`, `_meta.codex_approval_kind:
  "mcp_tool_call"`), it belongs to an active turn on this session's thread, and `serverName` is
  in that thread's allowlist. The answer is `toMcpElicitationResponse(payload, "accept")` with no
  `_meta.persist`, so it is single use. Everything else is cancelled; command, file, permission,
  legacy and user-input requests still auto-decline.

Skipped alternative: Codex's MCP `approval_mode` config (the key is present in the 0.173 binary)
could pre-approve tools without a prompt. That puts the approval in config instead of deciding each
call, and removes the adapter's per-request allowlist check. The granular policy is already proven
in Full access, so the fix reuses it.

Loopback proof on installed `codex-cli 0.173.0-alpha.4.1` (mock Responses API and HTTP MCP server
on `127.0.0.1`, tool annotated `destructiveHint: true, openWorldHint: true, readOnlyHint: false`,
the full unattended `-c` set, scratch probe removed afterwards):

| Scenario                                                     | Result                                                                                                                                                                            |
| ------------------------------------------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"never"` (old)                                              | tool call `failed`: `MCP tool call requires approval, but approval policy is never`; no server request; MCP server got no call                                                    |
| granular + allowlisted `atum-agent-tools`                    | elicitation `{mode:"form", _meta.codex_approval_kind:"mcp_tool_call", persist:["session","always"]}` accepted once; MCP server got `tools/call`; item `completed` with `PROBE_OK` |
| granular + `other-server` (not allowlisted)                  | elicitation cancelled; `user cancelled MCP tool call`; MCP server got no call                                                                                                     |
| granular + server-sent password form from the allowed server | Codex's approval accepted, server's own form (`_meta: null`) cancelled; server received `{action:"cancel"}`                                                                       |
| granular + shell tool forced on, `touch /tmp/...`            | `Operation not permitted` under the read-only sandbox; no approval request; file not created                                                                                      |

Explicit `approvalPolicy` on `thread/start` / `turn/start` overrides both the CLI
`-c approval_policy="never"` and the thread `config.approval_policy` (thread/start echoed the
granular policy). The advertised tool list was identical under `"never"` and granular.

Tests: `CodexAdapterV2.test.ts` unattended isolation suite covers the tool-free and tool-attached
thread/turn policies, single-use acceptance for the allowlisted server, and cancellation for other
servers, a foreign thread, a server-sent form, URL prompts, malformed `_meta`, and required fields.

Docs: `docs/operations/work-unattended-launch.md` Codex section.

Next step: coordinator review, PR, and a Work release so the mini picks it up; then rerun Axe's
scheduled routine and confirm the agent-tool calls complete.
