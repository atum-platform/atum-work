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
  params, and every started `mcpToolCall` item (server, tool, arguments) until it is approved or
  completes. `matchUnattendedMcpToolApproval` accepts an unattended `mcpServer/elicitation/request`
  only when it has an explicit `turnId` for an active turn on this session's thread, its
  `serverName` is in that thread's allowlist, it has Codex's approval shape (`mode: "form"`,
  `_meta.codex_approval_kind: "mcp_tool_call"`, `requestedSchema` exactly `{type:"object"}` with
  no properties or required keys), and it matches a started, unapproved call by server,
  `_meta.tool_name`, and exact `_meta.tool_params`. The answer is a literal
  `{ action: "accept", content: {} }` that consumes the call. Everything else is cancelled;
  command, file, permission, legacy and user-input requests still auto-decline.

Review round 1 (Sol, HOLD on `d35dd561c3`) and fixes:

- P1, relay spoofing: an allowed server can forward `elicitation/create` with a copied `_meta`,
  and Codex 0.173 delivers it byte-identical to its own approval (the probe showed the JSON-RPC
  `id` is only a sequence number, and there is no call ID). Codex emits `item/started` before
  its approval and sends `tools/call` only after it, so the fix makes each started call
  approvable once. The client handles notifications inline in wire order and forks requests, so
  `item/started` is recorded before the approval is dispatched. A relay could only win a slot by
  guessing a different, concurrently started call's exact tool and arguments; the winning answer
  is then an empty accept to the relay's own form, and Codex's real approval for that call is
  cancelled (fails closed). Work does not proxy the relay transport, and no Codex config switch
  to drop server elicitations was found, so the check lives in the adapter.
- P1, form validation: no longer uses `toMcpElicitationResponse`, which fills defaults before
  checking `required`. The schema must be exactly Codex's empty form and the reply is literal.
- P2: unattended prompts require an explicit `turnId`; the thread-only fallback is gone.

Review round 2 (Sol, HOLD on `e9113a0564`) and fixes:

- P1, open slots on read-only calls: read-only tools run without a Codex approval, so their
  started slot stayed open while the relay handled the call. The relay connection already runs
  through Work's loopback proxy (`ThreadMcpServers.ts`), so unattended routes now inspect traffic
  there. They request identity encoding (other encodings get `502`), strip
  `capabilities.elicitation` from `initialize`, and fail closed on any server-to-client request
  except `ping`, or on malformed JSON-RPC, in JSON bodies and in POST or GET SSE events. The
  adapter slot check stays as defense in depth.
- P1, empty arguments: with `arguments: ""` Codex starts the item with `arguments: null` and its
  approval omits `tool_params`; the matcher now treats `null` and a missing value as equal (`{}`
  and non-empty objects stay distinct).

Review round 3 (Sol, HOLD on `e9a2818f49`) and fix:

- P1, SSE framing: the splitter kept a leading UTF-8 BOM, so `\uFEFFdata:` skipped inspection
  while the client strips the BOM and parses it, and mixed line endings could merge events. The
  proxy now decodes strict UTF-8 with `TextDecoder` (BOM stripped, invalid bytes fail closed),
  parses SSE per WHATWG with `\r\n` / `\n` / `\r` across chunk boundaries, and forwards only
  canonical re-serialized events and JSON bodies, never upstream bytes, so a framing the client
  reads differently cannot carry a request past the check. `eventsource-parser` is only a
  transitive dependency here, so a small decoder lives in `ThreadMcpServers.ts` instead of a new
  dependency. Re-run on the real binary through the proxy: a relay sending BOM-prefixed JSON and
  BOM + mixed-line-ending + keepalive SSE still completes read-only and approved destructive
  calls, and a BOM-prefixed spoofed `elicitation/create` never reaches Codex.

Real-binary proof through `ThreadMcpServers` (temporary vitest probe, removed): a mock relay
serving read-only `list_notes`, which injects a spoofed `elicitation/create`
(`codex_approval_kind: "mcp_tool_call"`, empty form) during `tools/call`.

| Path                                         | Result                                                                                                                                      |
| -------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------- |
| Codex direct to relay (control)              | Codex advertises `elicitation: {form, url}`; the spoof reaches the client as `mcpServer/elicitation/request` identical to a native approval |
| Through the proxy, `list_notes` + spoof      | relay sees `initialize` capabilities `{}`; the spoof is cut at the proxy; the client gets no server request; the call fails visibly         |
| Through the proxy, clean read-only call      | completes; SSE progress notification and result pass through                                                                                |
| Through the proxy, destructive call          | Codex's native approval reaches the client, is accepted, and the call completes                                                             |
| Zero-argument tool, `arguments: ""` / `"{}"` | item `null` + no `tool_params` / `{}` + `{}`; both accepted once                                                                            |

Skipped alternative: Codex's MCP `approval_mode` config (the key is present in the 0.173 binary)
could pre-approve tools without a prompt. That puts the approval in config instead of deciding each
call, and removes the adapter's per-request allowlist check. The granular policy is already proven
in Full access, so the fix reuses it.

Loopback proof on installed `codex-cli 0.173.0-alpha.4.1` (mock Responses API and HTTP MCP server
on `127.0.0.1`, tool annotated `destructiveHint: true, openWorldHint: true, readOnlyHint: false`,
the full unattended `-c` set, scratch probe removed afterwards):

| Scenario                                                                                                  | Result                                                                                                                                                                            |
| --------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `"never"` (old)                                                                                           | tool call `failed`: `MCP tool call requires approval, but approval policy is never`; no server request; MCP server got no call                                                    |
| granular + allowlisted `atum-agent-tools`                                                                 | elicitation `{mode:"form", _meta.codex_approval_kind:"mcp_tool_call", persist:["session","always"]}` accepted once; MCP server got `tools/call`; item `completed` with `PROBE_OK` |
| granular + `other-server` (not allowlisted)                                                               | elicitation cancelled; `user cancelled MCP tool call`; MCP server got no call                                                                                                     |
| granular + server-sent password form from the allowed server                                              | Codex's approval accepted, server's own form (`_meta: null`) cancelled; server received `{action:"cancel"}`                                                                       |
| granular + server-sent copy of Codex's approval (same `_meta`, tool, empty form) during the approved call | before R1 fix: accepted; after: Codex's approval accepted, the copy cancelled; server received `{action:"cancel"}`                                                                |
| granular + nested arguments                                                                               | `_meta.tool_params` equals the `item/started` arguments exactly; accepted                                                                                                         |
| granular + shell tool forced on, `touch /tmp/...`                                                         | `Operation not permitted` under the read-only sandbox; no approval request; file not created                                                                                      |

Explicit `approvalPolicy` on `thread/start` / `turn/start` overrides both the CLI
`-c approval_policy="never"` and the thread `config.approval_policy` (thread/start echoed the
granular policy). The advertised tool list was identical under `"never"` and granular.

Tests: `CodexAdapterV2.test.ts` unattended isolation suite covers the tool-free and tool-attached
thread/turn policies; acceptance only after `item/started` and only once; cancellation for a copy
with no started call, a repeat while the call runs, a completed call, other servers, a foreign
thread, omitted or mismatched turn IDs, a different tool or arguments, a server-sent form, URL
prompts, malformed `_meta`, and schemas with properties, defaults, or required keys.

Proxy tests: `ThreadMcpServers.test.ts` covers stripping `capabilities.elicitation` (single and
batch), identity encoding, unchanged pass-through of responses, notifications, `ping`, and `202`,
and fail-closed handling of `elicitation/create`, batches containing one, `sampling/createMessage`,
non-object and malformed JSON, `gzip`, and split, CRLF, multi-line, and malformed SSE events on
POST and GET; plus a BOM before a spoof (cut) and before a response (passed canonically), invalid
UTF-8, a BOM-prefixed JSON body, `\r\n` / `\n` / `\r` split across chunks between events (both
delivered unmerged, including a split inside one event), keepalive-only streams, and a spoof
after mixed endings (cut, earlier event delivered).

Docs: `docs/operations/work-unattended-launch.md` Codex section.

Next step: coordinator review, PR, and a Work release so the mini picks it up; then rerun Axe's
scheduled routine and confirm the agent-tool calls complete.
