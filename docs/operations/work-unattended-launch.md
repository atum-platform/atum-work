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

A relay caller (`x-atum-work-binding`) learns the thread from the launch
reply. If consent ends before that reply (`403`), cannot be confirmed
(`503`), or the caller disconnects first, Work requests a stop for just
the run that request started. A failed replay never stops an earlier run.

When Desktop pins the policy owner at startup, Work also watches each
fresh relay launch under signed consent. A newer signed generation or a
single signed disabled row for the launch grant triggers a stop. On
expiry, missing or duplicate rows, or unreadable consent, Work checks
again. Without signed consent Work cannot distinguish a withdrawal from
an outage. Only signed relay launches get a watcher.

The watcher exits when the run ends or the server stops. It does not
resume after a restart. If a stop fails and the original run is still
active, it tries the same command once more. An accepted interrupt does
not confirm provider shutdown. A queued or restarted run stays untouched.

A relay can replay, read, wait on or interrupt only its own original
launch under the same grant and revision. Interrupt requires the exact
thread, run and original request ID with the suffix `:stop`. Work rejects
`stop: true` and a missing `runId`. The watcher and relay use the same
interrupt ID to deduplicate requests. If a fresh signed launch cannot
read back its own receipt, Work fails the call and requests an interrupt
for the committed run. It never guesses a target.

Signed servers with launch receipts and the run projection store advertise
`x-atum-work-original: v1` on the relay's `initialize` response. The run
must belong to the launch message. A restart continuation or later answer
cannot stand in for it. The request can supply the same header with
base64url JSON `[turnId, threadId, runId]`. Only a confirmed match returns
`verified`. Other admitted initializations return `v1`. Unsigned servers
omit the header.

Verify with `vp test run src/mcp/McpHttpServer.nativeConsent.test.ts`
in `apps/server`. The fixture checks signed withdrawal, receipt failure,
parallel interrupts, sibling isolation and a later run on the same thread.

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

Only the `/mcp` endpoint advertises these programmatic properties
(`hidden`, `unattended`, `unattendedAgentTools`, `mcpServers`,
`cloudBrowserRelay`, the `t3_thread_send` and `t3_thread_wait` fast-path
fields) and the `work-learning-v1` marker in the `t3_thread_launch`
description. The Work agent view at `/mcp/agent` omits them from `tools/list`.
`AtumAdvertiseProgrammaticMcpFields` in
`apps/server/src/atum/mcpToolkitOverlay.ts` controls this.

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
  (never reusing the shared interactive app-server) inside an **ephemeral
  per-run `0o700` `CODEX_HOME`** (`unattended-codex-home` under the per-instance
  `codex-unattended-tmp` directory, removed when the session closes and swept on
  driver startup).
- The ephemeral `CODEX_HOME` preserves both file-backed and OS-keyring-backed
  sign-ins without inheriting user configuration:
  - File-backed profiles link only `auth.json` (and `auth.lock`,
    `auth.json.lock` when present).
  - Keyring-backed profiles (no `auth.json` on disk, or top-level
    `cli_auth_credentials_store = "keyring"` / `"auto"`) look up the canonical
    source `CODEX_HOME`'s native `"Codex Auth"` keyring entry
    (`cli|<sha256(canonicalPath)[0..16]>`) and materialize it as a scoped
    `0o600` `auth.json` inside the `0o700` ephemeral `unattended-codex-home`.
    On session close (before removing the temp directory), if Codex rotated the
    OAuth refresh token in temp `auth.json`, Work performs a compare-and-swap
    write-back to `"Codex Auth"` (updating only when the keyring still holds
    the initial payload or an older `last_refresh` timestamp so concurrent
    sessions are never clobbered). Keyring read/write-back covers macOS/Linux
    keychain backends; file-backed `auth.json` remains the supported path where
    OS keyring access is unavailable (e.g., Windows DPAPI-only setups).
  - Writes a clean `0o600` `config.toml` pinning
    `cli_auth_credentials_store = "file"`, excluding user `config.toml`, global
    `AGENTS.md`, skills, hooks, plugins, and inherited MCP servers.
- Omits user `launchArgs` and applies trailing hardened `-c` overrides (for
  managed Codex instances, preserves only the generated token-sharing auth
  provider flags before the trailing unattended overrides).
- Sets the fail-closed config default `approval_policy="never"`, `sandbox_mode="read-only"`,
  `web_search="disabled"`, `tools.update_plan.enabled=false`, and disables
  local/extension features (`shell_tool`, `unified_exec`, `view_image`,
  `sleep_tool`, `multi_agent`, `multi_agent_v2`, `apps`, `connectors`,
  `plugins`, `hooks`, `codex_hooks`, `memories`, `browser_use`, `computer_use`,
  `image_generation`, `skill_search`, `skip_host_skill_discovery=true`,
  `sandbox_workspace_write.network_access=false`).
- On `thread/start` and `thread/resume`, runs `config/read` **fail-closed**:
  any RPC/decode error or any unexpected inherited `mcp_servers` entry aborts
  thread launch instead of falling back or merging. Omits T3 and host MCP
  servers, and exposes only the verified `atum-agent-tools` relay server (with
  explicit `enabled: true` and `required: true`) when
  `unattendedAgentTools: true` is attached.
- On `thread/start`, `thread/resume`, and `turn/start`, sends an explicit
  `approvalPolicy`, which overrides the config default:
  - Tool-free runs: `"never"`.
  - Tool-attached runs (`unattendedAgentTools: true`):
    `{ granular: { mcp_elicitations: true, request_permissions: false, rules: false, sandbox_approval: false, skill_approval: false } }`.
    Codex asks before every MCP tool that does not declare `readOnlyHint`
    (the S2 `atum-agent-tools` relay advertises `destructiveHint` /
    `openWorldHint`), and `"never"` rejects those calls inside Codex with
    `MCP tool call requires approval, but approval policy is never` before the
    client sees them. The granular policy surfaces only MCP elicitations;
    command, sandbox, permission, rule, and skill prompts stay auto-rejected by
    Codex itself.
- On `turn/start`, also forces `approvalsReviewer: "user"`,
  `sandboxPolicy: { type: "readOnly", networkAccess: false }` (blocking
  writes, including model-registered `apply_patch`, under the OS read-only
  sandbox), `collaborationMode.mode: "default"`, and omits all
  `additionalContext` (`t3Context`, `workspaceContext`, `appContext`).
- Accepts an `mcpServer/elicitation/request` only when all of these hold:
  - it names an explicit `turnId` that is an active turn on this session's
    thread (no thread-only fallback);
  - `serverName` is one of that thread's verified `unattendedAgentTools`
    servers;
  - it has Codex's approval shape: `mode: "form"`,
    `_meta.codex_approval_kind: "mcp_tool_call"`, and a `requestedSchema` of
    exactly `{ type: "object" }` with no properties and no required keys;
  - it matches a started, not yet approved `mcpToolCall` item on that turn by
    server, tool (`_meta.tool_name`), and exact arguments (`_meta.tool_params`).

  The answer is a literal `{ action: "accept", content: {} }` without
  `_meta.persist`, and it consumes the started call, so each call is approved at
  most once and nothing is remembered for the session or across runs.

- An allowed server can forward its own `elicitation/create` with a copied
  `_meta`, and Codex delivers it byte-identical to its own approval. Read-only
  tools run without an approval, so their started slot stays open while they
  run. The primary boundary is therefore Work's loopback proxy
  (`apps/server/src/mcp/ThreadMcpServers.ts`), which already fronts every
  `unattendedAgentTools` relay. On those routes it:
  - asks the relay for `accept-encoding: identity` and answers `502` to any
    other `content-encoding`;
  - removes `params.capabilities.elicitation` from `initialize` (single or
    batch);
  - decodes every JSON body and SSE stream as strict UTF-8 (a leading BOM is
    stripped, as the client strips it; invalid UTF-8 fails closed) and parses
    SSE per WHATWG (`\r\n`, `\n`, or lone `\r`, across chunk boundaries;
    32 MiB cap) on POST and GET;
  - fails closed (`502`, or a cut stream once SSE has started) on any
    server-to-client request other than `ping`, including `elicitation/*` and
    `sampling/*`, and on malformed JSON-RPC;
  - forwards only what it parsed, never upstream bytes: JSON bodies as
    `JSON.stringify` of the parsed value, and SSE events as canonical
    `event:` / `id:` / `retry:` / single `data:` lines. Comment and keepalive
    frames are dropped, data-less events keep only their `id`, empty
    `202`/`204` replies pass, and any other body is dropped.
- The adapter check is defense in depth. Codex emits `item/started` for a call
  before asking to approve it and sends `tools/call` only after approval, so a
  copy sent while an approved call runs is cancelled. Notifications are handled
  inline in wire order, so `item/started` is always recorded before the approval
  request is dispatched. A call with empty arguments starts with
  `arguments: null` and its approval omits `tool_params`; the two match.
- Auto-declines/cancels every other approval, permission, elicitation
  (including URL and form prompts sent by the allowed server itself, and any
  server outside the allowlist), and user-input server request without waiting
  for user interaction.
- Verified on `codex-cli 0.173.0-alpha.4.1` with a loopback mock Responses API
  and a loopback HTTP MCP server whose tool advertises
  `destructiveHint: true, openWorldHint: true, readOnlyHint: false`: `"never"`
  reproduces the rejection; the granular policy plus the allowlist check runs
  the allowed tool, cancels other servers, server-sent forms, and a
  server-sent copy of Codex's approval `_meta` and form, and a shell
  write under the read-only sandbox fails with `Operation not permitted` and no
  approval prompt.

### Antigravity (`antigravity`)

- Requires Antigravity **`>= 1.5.8`**, enforced both at `t3_thread_launch`
  preflight when the provider version is known and fail-closed on the live ACP
  `initialize` response (`agentInfo.version`) before `session/new`. Older
  runtimes (`< 1.5.8`) omit MCP server identity in ACP permission prompts and
  ignore `mcp(...)` permission rules for eager MCP tools and subagent browser
  tools.
- Spawns a dedicated `antigravity acp` process with an **ephemeral per-run
  `0o700` `GEMINI_HOME`** (`unattended-gemini-home` inside the per-run temp
  directory) that links only auth token files (`antigravity-oauth-token`,
  `acp_token.json`, `installation_id`) so OAuth authentication remains intact,
  writes an empty `config/mcp_config.json` (`{"mcpServers":{}}`), and omits all
  user `AGENTS.md`, `GEMINI.md`, and skills.
- Installs a native **`PreToolUse` hook** in `config/hooks.json`
  (`env ELECTRON_RUN_AS_NODE=1 '<node>' '<config/unattended-pre-tool-hook.mjs>'`
  on POSIX, ensuring Electron runtimes run as Node even when ACP wrappers strip
  `ELECTRON_RUN_AS_NODE`) that runs inside the Antigravity runtime **before**
  `session/request_permission` and **before** tool execution:
  - Tool-free runs: unconditionally emits `{"decision":"deny"}` for every tool
    call.
  - Tool-attached runs (`unattendedAgentTools: true`): emits
    `{"decision":"ask"}` only for calls matching the exact verified MCP server
    (`call_mcp_tool` with `ServerName` in the allowlist and non-empty
    `ToolName`, or eager `mcp_<exact-server>_<tool>`), and emits
    `{"decision":"deny"}` for every local tool (`read_file`, `write_file`,
    `edit_file`, `run_command`, `search_web`, `invoke_subagent`,
    `run_workflow`, etc.), unverified MCP server, or malformed payload.
- Rebuilds `antigravity-acp/settings.json` (`0o600`) cleanly from auth config
  only (never copying user settings or allow rules) as defense-in-depth:
  - `agentMode: ""`, `toolPermission: "strict"`,
    `allowNonWorkspaceAccess: false`, `disableSlashCommands: true`.
  - Tool-free runs: `permissions: { allow: [], ask: [], deny: ["read_file(*)",
    "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)", "mcp(*)"] }`.
  - Tool-attached runs (`unattendedAgentTools: true`):
    `permissions: { allow: [], ask: ["mcp(*)"], deny: ["read_file(*)",
    "write_file(*)", "command(*)", "read_url(*)", "execute_url(*)"] }`.
  - Empirically verified on `antigravity 1.5.26`: `permissions.deny` is gated
    behind server-side `permissionsV2` and does not block local tools when
    `permissionsV2=false`, while `toolPermission: "strict"` forces file/command
    tools (`read_file`, `write_file`, `edit_file`, `run_command`,
    `run_workflow`) through ACP `session/request_permission` (and `search_web`
    / `invoke_subagent` do not send `session/request_permission`). The native
    `PreToolUse` hook closes both gaps natively before ACP is even reached.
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
  questions, T3 MCP calls, and unverified MCP servers; allows only calls with
  verified structured server identity (`_meta` / `rawInput.ServerName` +
  `ToolName`) or exact-server eager MCP title (`Run mcp_<exact-server>_<tool>?`,
  without loose normalized title matching), strictly selecting `allow_once`
  only (failing closed to `cancelled` if `allow_once` is not offered).
- Omits `appContext`, workspace instructions, and PR linking instructions,
  sending only the plain prompt and a concise unattended system-prompt append.

## Local Verification

Local Claude verification used the pinned Claude Agent SDK 0.3.321 and Claude
Code 2.1.321 against a loopback Anthropic API fixture (zero paid model calls).
Codex and Antigravity isolation boundaries are verified by:

- Unit and protocol adapter tests covering dedicated session enforcement,
  ephemeral `CODEX_HOME` and `GEMINI_HOME` profile isolation and cleanup,
  fail-closed Codex `config/read`, hardened CLI/config overrides, native
  Antigravity `permissions.deny` settings, Antigravity `>= 1.5.8` version
  gating, strict structured MCP identity + `allow_once`-only enforcement, and
  non-interactive auto-refusal of unexpected approval, filesystem, elicitation,
  and user-input requests.
- Zero-cost loopback & read-only CLI probes (zero paid model calls) verifying:
  - Real `codex app-server` (`0.173.0-alpha.4.1`) against an ephemeral
    `unattended-codex-home` returns empty `mcp_servers: {}` and zero leaked
    source `config.toml`/`AGENTS.md`.
  - Real `antigravity acp` (`1.5.26`) against a loopback Gemini API + loopback
    `atum-agent-tools` HTTP MCP server confirms the `PreToolUse` hook natively
    blocks `read_file`, `run_command`, `search_web`, and `invoke_subagent`
    before `session/request_permission` (zero workspace leaks even if an ACP
    client approved), while routing `call_mcp_tool` for `atum-agent-tools` to
    ACP `session/request_permission` and completing the relay call cleanly.
