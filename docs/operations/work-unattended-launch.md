# Unattended Claude launches from S2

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

Use the selected Claude provider's advertised instance ID. Work creates a
hidden thread and starts its first run with the evidence in `message`. Supply
a plain-text prompt without a leading slash command. Omit attachments, MCP
servers, provider output schema and automatic title generation. The normal
launch receipt includes `threadId` and `runId` for read and wait.
A retry must reuse the original request ID, unattended flag and model
selection, including model options. After dispatch
may have been accepted, S2 retains ownership of settlement and the deadline.

Codex and Antigravity return `invalid_request` before thread creation.
Work also enforces this provider boundary when opening or reusing a runtime.

- The pinned Codex app-server registers `apply_patch` from model metadata even
  with its shell tool disabled. This route needs an enforceable relay-only tool
  profile. [Codex tool registration](https://github.com/openai/codex/blob/rust-v0.166.0/codex-rs/core/src/tools/spec_plan.rs#L1426)
- Antigravity's ACP permission handler cannot mediate operations the CLI
  already allows, such as workspace reads. [Antigravity CLI permissions](https://antigravity.google/docs/cli-permissions)

For a scheduled Hermes turn with live tools, check that the launch schema also
advertises `unattendedAgentTools` and `mcpServers`. Send
`unattendedAgentTools: true` on an unattended hidden scratch launch with exactly
one `atum-agent-tools` attachment. Use the existing secret transport and an
allowlisted relay origin with the path `/a/<enrolled-agent>/mcp`. Work verifies
the scheduled grant and the attached agent before it starts the thread.

Work stamps the restriction on the thread. Tool-free Claude starts with `dontAsk`,
native permission prompts disabled, an empty tool catalog, strict MCP, and no
inherited settings, hooks, or workspace instructions. The tool-attached variant
keeps native tools empty and preapproves only the attached agent server. It
disables hooks, settings sources, and automatic memory, and uses strict MCP to
exclude other servers. Both variants start Claude Code in safe mode. For the
attached variant, Work registers the verified server over stdin before sending
the first prompt. Work refuses startup
when it detects managed Claude policy because managed hooks can override
session settings. Use a test Mac on an unmanaged Claude plan for the canary.

Local verification used the pinned Claude Agent SDK 0.3.321 and Claude Code
2.1.321 against a loopback Anthropic API fixture. The SDK reported `dontAsk`
with zero tools and MCP servers, none of the hook or MCP sentinels ran, and the
request excluded the workspace instructions. When the fixture returned
unexpected Bash, Read, AskUserQuestion and MCP tool calls, Claude rejected
all four with zero prompts or sentinel effects. The fixture used a dummy API
key and made zero paid model calls. A subsequent loopback probe against the
same SDK saw precisely the attached tool, executed it once, and returned its
result to Claude. Safe mode exposed zero tools in the same probe. OAuth on
the installed test Mac and S2 dispatch still need verification before activation.
