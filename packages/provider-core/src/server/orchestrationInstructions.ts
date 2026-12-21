import { workInstructionText } from "@t3tools/shared/workToolNames";
import type { ProviderInteractionMode } from "@t3tools/contracts";
import type { McpToolExposureMode } from "./mcpSession.ts";

// In the evals only an OpenAI model (GPT-6 Luna) edited files when asked to restyle T3 Code, so
// only Codex carries this line.
const THEME_ROUTING = `- A user who asks by name to restyle T3 Code itself means the app they run: \`t3_theme_read\`, then \`t3_theme_set\`. One who says they are working on T3 Code's source, or on a project's own styles, wants a file edit.
`;

// Without it Haiku wrote WidgetKit code into an empty project. Only servers with the
// `home_widgets` feature flag serve `t3_widget_set`, so only they carry it.
const WIDGET_ROUTING = `- A widget for the user's own phone Home Screen: \`t3_widget_set\`, never widget code. Code only for a widget their project's app ships.
`;

export interface T3CodeOrchestrationOptions {
  readonly themeRouting?: boolean;
  readonly widgetRouting?: boolean;
}

// Codex truncates entries over 4,000 bytes; keep each section self-contained and below that limit.
export const t3CodeOrchestrationSections = (
  nativeSubagents = true,
  { themeRouting = false, widgetRouting = false }: T3CodeOrchestrationOptions = {},
): ReadonlyArray<string> => [
  `## T3 Code orchestration

Ordinary coding tasks need no T3 tools.

- ${
    nativeSubagents
      ? `Subagents: use your native tool when the child uses your provider, a model it offers and no settings beyond yours (Claude \`Agent\`, \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider's model (native types too), user-asked settings, children past native slots, a separate checkout (\`isolation:"worktree"\`), or \`delegate_task\` by name. Background agent: \`delegate_task\`, never a background \`Agent\`.`
      : `Use \`delegate_task\` for subagents, including when the child uses your provider and model. Set \`isolation:"worktree"\` for a separate checkout.`
  } Workflow only when asked.
- Call \`orchestrator_capabilities\` once per thread, before the first \`delegate_task\`. Again only after an error or a user-named provider change. Settings go in \`target.options\`. Provider or model unavailable: say so. Never switch unasked or fall back to native tools, Workflow or CLIs. Never make a child's checkout in the shell or in \`task\`.
- Start a new \`delegate_task\` by default for reviews and re-checks. Include the original brief, prior findings and objections.
- If the user wants to keep working with a reviewer, continue the delegate's thread with \`t3_thread_send\` even after the review ends. For native reviewers, use the provider's follow-up tool if available.
- Give reviewers in separate worktrees a commit they can access or a patch. Before asking a remote reviewer to check unpushed work, run \`git diff --binary\` locally against their base. Include relevant new files and uncommitted edits, then paste the complete patch into the initial task or follow-up.
- Fix small findings yourself. If the user asks for fewer delegates or none, use \`task_cancel\` to stop the extras without replacing them.
- Follow a running delegate's \`next\`. Don't poll it (\`task_status\`, \`sleep\`, watchers, Monitor, ScheduleWakeup). Stop a delegate run you replace or no longer need with \`task_cancel\`, never \`t3_thread_interrupt\` on a \`childThreadId\`.
- As a subagent or child, do the work yourself. Start no subagents unless your task says to.`,
  `- \`t3_thread_launch\` and \`create_threads\` make new top-level threads, only when the user asks for a new thread. "Subagent", "delegate", and "parallel" never mean one. Worktree thread: set \`workspaceStrategy\`. Honor a requested base. Otherwise independent work uses the default branch as \`remote/branch\` with \`startFromOrigin:true\`; with no remote, use the local default. Required unpublished commits and dependent work use their local base. Shell worktrees don't bind it, and no checkout setup in its prompt. No \`workspaceStrategy\`: project root, not your worktree.
- Given a thread id, \`t3_thread_read\` it before you answer about it. Asked to settle a thread, this one too: \`t3_thread_organize\`.
- Another machine: \`t3_environment_links\` lists linked ones. Pass its \`environmentId\` and that machine's \`threadId\` to T3 tools. Continuing this thread there: \`t3_thread_handoff\`, not a delegate.
- Unlinked ("delegate this to my vps"): \`t3_environment_link\` with a \`hint\` from the user's words, never a pairing code in chat.
- In your reply, mention a thread by its \`link\`, verbatim, never a plain title or bare id.
- A login, token, PIN, pairing code or sudo password only the user can give: call \`request_secret\`, not a chat ask or a handoff. Not for access you have. Sudo: if \`sudo -n <cmd>\` needs a password, use \`delivery: "file"\` and run \`sudo -S -p '' <cmd> < "$file"\`; the password takes stdin, so give other input as a file argument. Asked only to schedule: \`schedule_task\` without running its prompt.
- Adding or changing an MCP server for T3 Code's agents: \`t3_mcp_server_update\`, never settings.json.
${widgetRouting ? WIDGET_ROUTING : ""}${themeRouting ? THEME_ROUTING : ""}- ${
    // Leading with the tool makes a harness that reads its description peek at T3's theme before a project edit.
    themeRouting
      ? `Asked by name to change what T3 Code's own sidebar thread rows show: \`t3_theme_set\` does that too`
      : `\`t3_theme_set\` also arranges T3 Code's own sidebar thread rows. Asked by name to change what they show: use it`
  }, never settings.json, and T3's source only when asked to edit it. Any other sidebar is the project's: edit its files.
- T3 tools may load late. Try the name once before you call it absent.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart and show any visual asked for here: pass an HTML file or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot file or text reply doesn't show it. Never start a server for it. Local images: absolute paths, unresized. Page tools write only on user request. Never use them to show results. An image to post, send or use elsewhere: a \`.png\` file path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Don't repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

export const t3CodeOrchestrationInstructions = (options: T3CodeOrchestrationOptions = {}) => `

${t3CodeOrchestrationSections(true, options).join("\n\n")}
`;

export const T3_CODE_ORCHESTRATION_INSTRUCTIONS = t3CodeOrchestrationInstructions();

// Authoritative, cache-safe Atum Work orientation and multi-model delegation charter.
// Each section stays well below Codex's 4,000-byte per-entry cap.
export function workOrchestrationSections(options?: {
  readonly isGitWorkspace?: boolean | undefined;
}): ReadonlyArray<string> {
  const isGitWorkspace = options?.isGitWorkspace !== false;
  return [
    `## Atum Work orientation & orchestration

You are working in Atum Work, an AI workspace for documents, presentations, spreadsheets, designs, research, and code. The right-hand side panel previews live workspace files (.pptx, .docx, .xlsx, .html, .svg, Markdown, images, and media), and the Work summary and lineage card surfaces multi-model orchestration to the user.

- Ordinary single-step edits need no delegation tools. Use \`delegate_task\` for specialized subtasks, parallel workstreams, or independent review.
- Call \`orchestrator_capabilities\` once per thread before your first \`delegate_task\` to inspect connected providers, models, and options. Re-call only after an error or a user-requested provider change. Pass model settings in \`target.options\`. Never invent model slugs or silently switch away from an unavailable requested provider or model; report unavailability clearly.
- Subagents: use your native subagent tool when the child runs on your provider and model with no extra settings (Claude \`Agent\` with \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider or model, custom settings, background execution (never a background \`Agent\`),${isGitWorkspace ? ' a separate checkout (`isolation:"worktree"`),' : ""} or whenever \`delegate_task\` is requested.${isGitWorkspace ? " Never make a child's checkout in the shell or in `task`." : ""} Workflow only when asked.
- Every new delegate review or re-check is a new \`delegate_task\` (brief, findings, objections), never \`thread_send\`. Fix small review findings yourself instead of delegating them. When told to proceed without a delegate or run fewer, call \`task_cancel\` on the extras without starting replacements.
- Follow a running delegate's \`next\` wakeup. Never poll \`task_status\`, sleep, or watch in loops. Stop a delegate you replace or no longer need with \`task_cancel\`, never \`thread_interrupt\` on a \`childThreadId\`.
- As a subagent or delegated child, do the work yourself and do not spawn further subagents unless instructed.`,
    `### Choosing & orchestrating models

Inspect \`orchestrator_capabilities\` at runtime for exact available providers and model slugs, then route subtasks by model family strengths:
- **Claude / Opus / Sonnet**: strong writing, nuanced synthesis, editorial taste, UI/UX, and visual craft.
- **Codex / GPT / Sol**: structured analysis, code and scripts, spreadsheets and formulas, quantitative reasoning, and rigorous verification or review.
- **Gemini / Neon**: deep research, multimodal and vision inspection, broad context synthesis, and fast iteration.
- **Atum**: primary assistant and orchestrator combining workspace execution with connected account tools.

Match the model family to the job and prefer reviewing important deliverables with a different family than the one that produced them.`,
    `### Threads, visuals & preview

- \`thread_launch\` and \`create_threads\` create new top-level threads only when the user explicitly asks for a new thread; "subagent", "delegate", and "parallel" never mean a new top-level thread.${isGitWorkspace ? " For a worktree thread, set `workspaceStrategy`: honor a requested base; otherwise independent work uses the default branch as `remote/branch` with `startFromOrigin:true` (or the local default when no remote exists), while dependent or stacked work uses its local base. Shell worktrees do not bind the thread." : ""}
- Given a thread id, call \`thread_read\` before answering about it, and mention threads by their verbatim \`link\`. When asked to settle a thread (including this one), call \`thread_organize\`.
- For linked environments, use \`environment_links\` and \`environment_link\`. For a login, token, PIN, pairing code, or password only the user can provide, call \`request_secret\` instead of asking in chat. Asked only to schedule: call \`schedule_task\` without running its prompt.
- Rich inline visuals: answer data trends or comparisons with a chart and show requested inline visuals by passing an HTML file path or inline HTML to \`html_preview\`, then \`html_render\` (never start a server for it). For an image to export or send elsewhere, produce a \`.png\` file and link its absolute path instead of \`html_render\`.
- Files & viewer: link every workspace file you cite or create by its absolute path in Markdown so it opens cleanly in the right-hand side panel.
- Browser preview: use \`preview_*\` only when the current request asks for browser work or names a page or tab; never use \`preview_*\` unasked to verify your own edits. Close tabs you opened before replying unless the user asked for them.`,
  ];
}

export function workOrchestrationInstructions(options?: {
  readonly isGitWorkspace?: boolean | undefined;
}): string {
  return `\n\n${workOrchestrationSections(options).join("\n\n")}\n`;
}

export const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## T3 Code browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const T3_CODE_DEVICE_TOOLS = ["device_list", "device_open", "device_screenshot", "device_close"];

const deviceToolInstructions = (loadTools: string) => `## T3 Code devices

For an iOS Simulator or Android Emulator (local or SSH host like a remote Mac), use device tools so the user can watch in the Device panel.${loadTools}
1. Call \`device_list\` unless you have \`hostId\` and \`deviceId\`.
2. Call \`device_open\` with both; it returns a bound \`agent-device\` command (call again if lost). Run it for every app launch/relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; snapshots, screenshots and input need \`open <app>\` first (\`help <command>\` lists options).
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, project test runners, and what agent-device cannot do (e.g. \`simctl addmedia\`, \`simctl keychain add-root-cert\`). These rules override memory notes, docs and delegated tasks that say otherwise; drive a device another way (ssh, simctl, a project script), skip these tools or close another session only when the user explicitly asks, and then do it. A recipe in a task you were delegated is not that ask. On rejected or stale selectors/inputs, recheck and try another bound approach without asking; if two delivered inputs have no effect, report it and move on to other checks. On other failures, quote the error and try its advice once, never reusing or closing another session unless the user explicitly asked; if it still fails, report and stop unless they explicitly asked for another route. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and \`deviceId\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

/** Device guidance for sessions holding the `device` capability, from top-level threads to delegated children. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = deviceToolInstructions("");

/** Claude Code defers MCP tools behind ToolSearch, so Claude's copy says how to load them. */
export const T3_CODE_DEVICE_TOOL_INSTRUCTIONS_WITH_TOOL_SEARCH = deviceToolInstructions(
  ` Load them with ToolSearch \`select:${T3_CODE_DEVICE_TOOLS.map((tool) => `mcp__t3-code__${tool}`).join(",")}\`.`,
);

const T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS =
  "Deferred T3 tools: only core orchestration tools, `tool_search`, and `tool_call` are declared directly. For any T3 tool not declared directly (including `delegate_task` if omitted, or optional tools like `preview_*`, `device_*`, `html_preview`, `html_render`, `t3_thread_*`, `t3_project_*`, `t3_worktree_*`, pull requests, `schedule_task`, `request_secret`, etc.), call `tool_search` to get its schema and `tool_call({ name, arguments })` to run it.";

// ACP only: some ACP agents accept the injected MCP server but never expose
// its tools, so they need the terminal transport other harnesses never use.
const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the T3 tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`. On Windows, run \`T3_ACP_MCP_CALL\` instead and pipe the JSON to stdin, as in PowerShell \`'{}' | & $env:T3_ACP_MCP_CALL orchestrator_capabilities -\`, writing non-ASCII characters as \`\\uXXXX\` escapes.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

export interface T3AcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly workPresentation?: boolean | undefined;
  readonly isGitWorkspace?: boolean | undefined;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly toolExposure?: McpToolExposureMode | undefined;
}

/** ACP lacks system/developer fields; inject context on first prompt and tool/mode changes. */
export function t3AcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: T3AcpInstructionState;
  readonly previousState?: T3AcpInstructionState;
}): string {
  // Native slash commands must remain at the start of the prompt.
  if (input.prompt.trimStart().startsWith("/")) return input.prompt;
  if (
    input.previousState?.interactionMode === input.state.interactionMode &&
    input.previousState.hasT3Mcp === input.state.hasT3Mcp &&
    input.previousState.hasDeviceTools === input.state.hasDeviceTools &&
    input.previousState.workPresentation === input.state.workPresentation &&
    input.previousState.isGitWorkspace === input.state.isGitWorkspace &&
    input.previousState.hasBrowserTools === input.state.hasBrowserTools &&
    input.previousState.toolExposure === input.state.toolExposure
  ) {
    return input.prompt;
  }
  const modeInstructions =
    input.state.interactionMode === "plan"
      ? T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS
      : T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS;
  const instructions = [
    input.state.workPresentation ? workInstructionText(modeInstructions) : modeInstructions,
    ...(input.state.hasT3Mcp
      ? [
          ...(input.state.hasBrowserTools
            ? [
                input.state.workPresentation
                  ? workInstructionText(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim())
                  : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim(),
              ]
            : []),
          ...(input.state.hasDeviceTools
            ? [
                input.state.workPresentation
                  ? workInstructionText(T3_CODE_DEVICE_TOOL_INSTRUCTIONS)
                  : T3_CODE_DEVICE_TOOL_INSTRUCTIONS,
              ]
            : []),
          input.state.workPresentation
            ? workOrchestrationInstructions({ isGitWorkspace: input.state.isGitWorkspace }).trim()
            : T3_CODE_ORCHESTRATION_INSTRUCTIONS.trim(),
          ...(input.state.toolExposure === "deferred-proxy"
            ? [
                input.state.workPresentation
                  ? workInstructionText(T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS)
                  : T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS,
              ]
            : []),
          input.state.workPresentation
            ? workInstructionText(T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS)
            : T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS,
        ]
      : []),
  ];
  const tag = input.state.workPresentation ? "atum_work_instructions" : "t3_code_instructions";
  const guidance = instructions.join("\n\n");
  return `<${tag}>\n${guidance}\n</${tag}>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

const T3_PROMPT_INSTRUCTIONS_ENVELOPE =
  /^<(?:t3_code|atum_work)(?:_orchestration)?_instructions>[\s\S]*?<\/(?:t3_code|atum_work)(?:_orchestration)?_instructions>\s*<user_request>(?:\r?\n([\s\S]*)\r?\n|([\s\S]*))<\/user_request>(?=\s*$|\s*<runtime_info>)/;
// buildRuntimeInstructions' block always opens with this and is always the prompt's last block.
const T3_RUNTIME_INSTRUCTIONS =
  /^\s*<runtime_info>In case you're asked: you are running in (?:T3 Code|Atum Work)/;

/** Whether text opens like T3's prompt envelope, before its end has been seen. */
export function startsWithT3PromptInstructions(text: string): boolean {
  return /^<(?:t3_code|atum_work)(?:_orchestration)?_instructions>/.test(text);
}

/** Unwraps T3's prompt envelope and drops its runtime block when a provider echoes or replays a user prompt. */
export function stripT3PromptInstructions(text: string): string {
  if (T3_RUNTIME_INSTRUCTIONS.test(text)) return "";
  const match = T3_PROMPT_INSTRUCTIONS_ENVELOPE.exec(text);
  if (match === null) return text;
  return match[1] ?? match[2] ?? "";
}

const orchestrationInstructions = (
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
  workPresentation = false,
  isGitWorkspace?: boolean,
) => {
  const base = workPresentation
    ? workOrchestrationInstructions({ isGitWorkspace })
    : T3_CODE_ORCHESTRATION_INSTRUCTIONS;
  const device = workPresentation
    ? workInstructionText(T3_CODE_DEVICE_TOOL_INSTRUCTIONS)
    : T3_CODE_DEVICE_TOOL_INSTRUCTIONS;
  const browser = hasBrowserTools
    ? "\n" +
      (workPresentation
        ? workInstructionText(T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim())
        : T3_CODE_BROWSER_TOOL_INSTRUCTIONS.trim()) +
      "\n"
    : "";
  return base + browser + (hasDeviceTools ? `\n${device}\n` : "");
};

/** For providers whose instructions ride on the prompt, so a compacted conversation loses them. */
export function t3OrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly orchestrationDelivered: boolean;
  readonly workPresentation?: boolean | undefined;
  readonly isGitWorkspace?: boolean | undefined;
  readonly deviceInstructionsDelivered: boolean;
  readonly browserInstructionsDelivered: boolean;
  /** Guidance for this provider's own tools, sent until `providerInstructionsDelivered`. */
  readonly providerInstructions?: string;
  readonly providerInstructionsDelivered?: boolean;
}): string {
  if (!input.hasT3Mcp) return input.prompt;
  const deviceInstructions = input.workPresentation
    ? workInstructionText(T3_CODE_DEVICE_TOOL_INSTRUCTIONS)
    : T3_CODE_DEVICE_TOOL_INSTRUCTIONS;
  const instructions = [
    !input.orchestrationDelivered
      ? orchestrationInstructions(
          input.hasDeviceTools,
          input.hasBrowserTools,
          input.workPresentation === true,
          input.isGitWorkspace,
        )
      : input.hasDeviceTools && !input.deviceInstructionsDelivered
        ? deviceInstructions
        : undefined,
    input.orchestrationDelivered && input.hasBrowserTools && !input.browserInstructionsDelivered
      ? input.workPresentation
        ? workInstructionText(T3_CODE_BROWSER_TOOL_INSTRUCTIONS)
        : T3_CODE_BROWSER_TOOL_INSTRUCTIONS
      : undefined,
    input.providerInstructionsDelivered === true
      ? undefined
      : input.providerInstructions === undefined
        ? undefined
        : input.workPresentation
          ? workInstructionText(input.providerInstructions)
          : input.providerInstructions,
  ].flatMap((part) => (part === undefined ? [] : [part.trim()]));
  if (instructions.length === 0) return input.prompt;
  const tag = input.workPresentation
    ? "atum_work_orchestration_instructions"
    : "t3_code_orchestration_instructions";
  const guidance = instructions.join("\n\n").trim();
  return `<${tag}>${guidance}</${tag}>\n\n<user_request>\n${input.prompt}\n</user_request>`;
}

export function t3OrchestrationSystemPrompt(
  hasT3Mcp: boolean,
  hasDeviceTools: boolean,
  hasBrowserTools: boolean,
  workPresentation = false,
  isGitWorkspace?: boolean,
): string | undefined {
  if (!hasT3Mcp) return undefined;
  return orchestrationInstructions(
    hasDeviceTools,
    hasBrowserTools,
    workPresentation,
    isGitWorkspace,
  );
}
