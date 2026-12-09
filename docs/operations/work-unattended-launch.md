# Unattended launches from S2

Use the existing Work MCP `t3_thread_launch` tool with `unattended: true`.
Before forwarding evidence, look for `t3_thread_launch.inputSchema.properties.unattended`
in the selected Work build's `tools/list` response. A build without the field
cannot accept an unattended launch. The caller must have an authenticated
Work native forward grant with audience `owner_schedule`.

```json
{
  "scratch": true,
  "hidden": true,
  "title": "Scheduled sweep",
  "modelSelection": { "instanceId": "claudeAgent", "model": "<advertised model ID>" },
  "message": "<draft request and bounded evidence>",
  "clientRequestId": "<stable request ID for this occurrence>",
  "unattended": true
}
```

Use the selected provider's advertised instance ID (`claudeAgent`, `codex`, or
`antigravity`). Work creates a hidden thread and starts its first run with the
evidence in `message`. Supply a plain-text prompt without a leading slash
command. Omit attachments, MCP servers (unless `unattendedAgentTools: true`),
provider output schema, and automatic title generation. The normal launch
receipt includes `threadId` and `runId` for read and wait.
A retry must reuse the original request ID, unattended flag, and model
selection, including model options. After dispatch may have been accepted, S2
retains ownership of settlement and the deadline.

Unverified providers (all drivers other than `claudeAgent`, `codex`, and
`antigravity`) return `invalid_request` before thread creation. Work also
enforces this provider boundary and dedicated-session isolation when opening or
reusing a runtime in `ProviderSessionManager`.

For a scheduled Hermes turn with live tools, check that the launch schema also
advertises `unattendedAgentTools` and `mcpServers`. Send
`unattendedAgentTools: true` on an unattended hidden scratch launch with exactly
one `atum-agent-tools` attachment. Use the existing secret transport and an
allowlisted relay origin with the path `/a/<enrolled-agent>/mcp`. Work verifies
the scheduled grant and the attached agent before it starts the thread.

## Verified Provider Isolation Boundaries

Work stamps `unattended: true` on the thread, allocates a dedicated per-thread
provider session (never sharing or reusing an interactive session), skips T3
MCP session provisioning, and isolates each supported provider as follows:

### Claude (`claudeAgent`)

- Starts with `dontAsk`, native permission prompts disabled, an empty native
  tool catalog (`tools: []`), strict MCP (`strictMcpConfig: true`), and no
  inherited settings (`settingSources: []`), hooks (`disableAllHooks: true`),
  workspace instructions, or `appContext`.
- Tool-free variant sets `disallowedTools: ["*"]` and exposes zero MCP servers.
- Tool-attached variant (`unattendedAgentTools: true`) exposes only the
  verified `atum-agent-tools` server, preapproves only
  `mcp__atum-agent-tools__*`, disables `autoMemoryEnabled`, and registers the
  bound server over stdin before releasing the first prompt in safe mode.
- Refuses startup when managed Claude policy or `remote-settings.json` is
  detected because managed hooks can override session settings.

### Codex (`codex`)

- Spawns a **dedicated** `codex app-server` process per unattended thread
  (never reusing the shared interactive app-server), omitting user
  `launchArgs` and applying trailing hardened `-c` overrides while preserving
  `CODEX_HOME` for OAuth/API authentication.
- Forces `approval_policy="never"`, `sandbox_mode="read-only"`,
  `web_search="disabled"`, `tools.update_plan.enabled=false`, and disables
  local/extension features (`shell_tool`, `unified_exec`, `view_image`,
  `sleep_tool`, `multi_agent`, `multi_agent_v2`, `apps`, `connectors`,
  `plugins`, `hooks`, `codex_hooks`, `memories`, `browser_use`, `computer_use`,
  `image_generation`, `skill_search`, `skip_host_skill_discovery=true`,
  `sandbox_workspace_write.network_access=false`).
- On `thread/start` and `thread/resume`, reads all configured MCP servers from
  `config/read` and explicitly disables every user/workspace server
  (`enabled: false`, including dotted server names), omits T3 and host MCP
  servers, and exposes only the verified `atum-agent-tools` relay server (with
  `required: true`) when `unattendedAgentTools: true` is attached.
- On `turn/start`, forces `approvalPolicy: "never"`, `approvalsReviewer: "user"`,
  `sandboxPolicy: { type: "readOnly", networkAccess: false }` (blocking
  writes, including model-registered `apply_patch`, under the OS read-only
  sandbox), `collaborationMode.mode: "default"`, and omits all
  `additionalContext` (`t3Context`, `workspaceContext`, `appContext`).
- Auto-declines/cancels all unexpected approval, permission, elicitation, and
  user-input server requests without waiting for user interaction.

### Antigravity (`antigravity`)

- Spawns a dedicated `antigravity acp` process with an **ephemeral per-run
  `0o700` `GEMINI_HOME`** (`unattended-gemini-home` inside the per-run temp
  directory) that copies `settings.json`, links only auth token files
  (`antigravity-oauth-token`, `acp_token.json`, `installation_id`) so OAuth
  authentication remains intact, writes empty `config/hooks.json` (`{}`) and
  `config/mcp_config.json` (`{"mcpServers":{}}`), and omits all user
  `AGENTS.md`, `GEMINI.md`, and skills.
- Forces ACP session mode to `"default"` (locked against `yolo`, `auto_edit`,
  `auto`, and model-selection mode overrides), sets `clientFileReads: false`
  and `terminal: false` in `clientCapabilities`, and wires rejecting handlers
  for all client filesystem (`fs/read_text_file`, `fs/write_text_file`),
  terminal (`terminal/*`), and elicitation requests.
- Exposes zero MCP servers when tool-free, or only the verified
  `atum-agent-tools` relay server when `unattendedAgentTools: true` is
  attached, omitting T3, host, and non-unattended relay servers.
- In the ACP permission handler, never prompts the user: denies all native
  tools, shell commands, filesystem edits/reads/locations, `interaction_*`
  questions, T3 MCP calls, and unverified MCP servers; allows only calls
  explicitly targeting the verified `unattendedAgentTools` server (using
  `allow_once` preference).
- Omits `appContext`, workspace instructions, and PR linking instructions,
  sending only the plain prompt and a concise unattended system-prompt append.
- Note on CLI-native read boundary: Antigravity runs in the thread's empty
  scratch folder under an isolated ephemeral `GEMINI_HOME`; operations that the
  CLI requests permission for are strictly mediated by the ACP permission
  handler above, and client-side `fs/*` / `terminal/*` capabilities are
  disabled and rejected.

## Local Verification

Local Claude verification used the pinned Claude Agent SDK 0.3.321 and Claude
Code 2.1.321 against a loopback Anthropic API fixture (zero paid model calls).
Codex and Antigravity isolation boundaries are verified by unit and protocol
adapter tests covering dedicated session enforcement, hardened CLI/config
overrides, MCP allowlisting/disabling, read-only sandbox & default-mode
enforcement, ephemeral `GEMINI_HOME` profile isolation, and non-interactive
auto-refusal of unexpected approval, filesystem, elicitation, and user-input
requests.
