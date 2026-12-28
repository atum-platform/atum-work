import type { AgentFeedbackMode, ProviderInteractionMode } from "@t3tools/contracts";

import { workInstructionText } from "./workToolNames.ts";

export interface WorkRuntimeWorkspaceFolder {
  readonly name: string;
  readonly path: string;
  readonly isGitRepository: boolean;
}

export interface WorkRuntimePolicySubset {
  readonly cwd: string | null;
  readonly workspace?:
    | {
        readonly folders: ReadonlyArray<WorkRuntimeWorkspaceFolder>;
        readonly extraRoots?: ReadonlyArray<string>;
      }
    | undefined;
  readonly isGitRepository?: boolean | undefined;
}

export type WorkMcpToolExposureMode = "full" | "deferred" | "deferred-proxy";

const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

export interface ProviderAdapterAppContextEntry {
  readonly key: string;
  readonly text: string;
  /** ISO time the note was last set, so a resent note reads as earlier state, not news. */
  readonly updatedAt?: string;
}

export type ProviderAdapterV2AppContextEntry = ProviderAdapterAppContextEntry;

export function formatAppContextEntry(entry: ProviderAdapterAppContextEntry): string {
  return `<external_${entry.key}>${entry.text}</external_${entry.key}>`;
}

export function prependAppContext(
  text: string,
  appContext: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined,
  options?: { readonly rawText?: string },
): string {
  if (appContext === undefined || appContext.length === 0) return text;
  if ((options?.rawText ?? text).trimStart().startsWith("/")) return text;
  const formatted = appContext.map(formatAppContextEntry).join("\n");
  return text.length > 0 ? `${formatted}\n\n${text}` : formatted;
}

const runtimePolicyIsGitMap = new WeakMap<object, boolean>();

export function tagAtumRuntimePolicyGitRepository<T extends object>(
  policy: T,
  isGitRepository: boolean,
): T {
  runtimePolicyIsGitMap.set(policy, isGitRepository);
  return policy;
}

export function readAtumIsGitRepository(
  runtimePolicy:
    | {
        readonly workspace?:
          | { readonly folders: ReadonlyArray<{ readonly isGitRepository: boolean }> }
          | undefined;
        readonly isGitRepository?: boolean | undefined;
      }
    | null
    | undefined,
): boolean | undefined {
  if (!runtimePolicy) return undefined;
  const tagged = runtimePolicyIsGitMap.get(runtimePolicy);
  if (tagged !== undefined) return tagged;
  if (runtimePolicy.isGitRepository !== undefined) return runtimePolicy.isGitRepository;
  const folders = runtimePolicy.workspace?.folders;
  if (folders !== undefined && folders.length > 0) {
    return folders.some((folder) => folder.isGitRepository);
  }
  return undefined;
}

/** True when running in Atum Work against a workspace that is not a Git repository. */
export function isNonGitWorkWorkspace(
  workPresentation: boolean | undefined,
  runtimePolicy?:
    | {
        readonly workspace?:
          | { readonly folders: ReadonlyArray<{ readonly isGitRepository: boolean }> }
          | undefined;
        readonly isGitRepository?: boolean | undefined;
      }
    | undefined,
): boolean {
  if (!workPresentation) return false;
  const isGit = readAtumIsGitRepository(runtimePolicy);
  return isGit === false;
}

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

function folderLabel(name: string): string {
  const label = Array.from(
    name.replaceAll(LINE_BREAKING, " ").replaceAll(/[<>`]/g, " ").replaceAll(/\s+/g, " ").trim(),
  );
  if (label.length === 0) return "folder";
  return label.length > FOLDER_NAME_MAX_LENGTH
    ? `${label.slice(0, FOLDER_NAME_MAX_LENGTH - 1).join("")}…`
    : label.join("");
}

const folderPath = (value: string) =>
  value.replaceAll(LINE_BREAKING, "?").replaceAll("<", "‹").replaceAll(">", "›");

export function buildAtumWorkspaceInstructions(
  runtimePolicy: Pick<WorkRuntimePolicySubset, "cwd" | "workspace">,
  options?: { readonly workPresentation?: boolean | undefined },
): string {
  const workspace = runtimePolicy.workspace;
  if (workspace === undefined || workspace.folders.length === 0) return "";
  const hasGitFolder = workspace.folders.some((folder) => folder.isGitRepository);
  const summaryLine =
    options?.workPresentation === true && !hasGitFolder
      ? "This workspace spans several folders."
      : "This project spans several folders. Each Git repository has its own history and branches: run Git commands inside the repository you change, and commit each one separately.";
  const head = [
    "<workspace_folders>",
    summaryLine,
    ...(runtimePolicy.cwd === null
      ? []
      : [`- Your working directory: ${folderPath(runtimePolicy.cwd)}`]),
  ];
  const tail = ["</workspace_folders>"];
  const entries = workspace.folders.map(
    (folder) =>
      `- ${folderLabel(folder.name)} (${folder.isGitRepository ? "Git repository" : "folder"}): ${folderPath(folder.path)}`,
  );
  let budget = WORKSPACE_INSTRUCTIONS_MAX_BYTES - byteLength([...head, ...tail].join("\n")) - 32;
  const shown: Array<string> = [];
  for (const entry of entries) {
    budget -= byteLength(entry) + 1;
    if (budget < 0) break;
    shown.push(entry);
  }
  const hidden = entries.length - shown.length;
  return [...head, ...shown, ...(hidden > 0 ? [`- Not listed: ${hidden} more`] : []), ...tail].join(
    "\n",
  );
}

export function buildAtumRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly workPresentation?: boolean | undefined;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly agentInstructions?: string | undefined;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  readonly pullRequestLinking?: boolean;
  readonly runtimePolicy?: WorkRuntimePolicySubset | undefined;
}): string {
  const harness = toSingleLine(runtime.harness);
  const model = toSingleLine(runtime.model ?? "");
  const modelName = toSingleLine(runtime.modelName ?? "");
  const effort = toSingleLine(runtime.reasoningEffort ?? "");
  const modelLabel =
    modelName && modelName !== model ? `${modelName} (model slug: ${model})` : model;
  const modelInfo = model && model !== "auto" && model !== "default" ? `, as ${modelLabel}` : "";
  const effortInfo = effort ? ` with ${effort} reasoning effort` : "";
  const runtimeInfo = runtime.workPresentation
    ? `<runtime_info>You are running in Atum Work through the ${harness} harness${modelInfo}${effortInfo}. Atum Work is an AI workspace for documents, presentations, spreadsheets, designs, research, and code, with a right-hand side panel that previews live files (.pptx, .docx, .xlsx, .html, .svg, Markdown, images, and media) and a Work summary and lineage card showing multi-model orchestration. Embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [report.docx](/abs/path/report.docx), so the user can open it directly in Atum Work's right-hand side panel.</runtime_info>`
    : `<runtime_info>In case you're asked: you are running in T3 Code through the ${harness} harness${modelInfo}${effortInfo}. No need to mention this otherwise. You can embed images, video, and audio using Markdown image syntax with absolute file paths. Link every other file you cite or produce by its absolute path, as in [http.ts:42](/abs/path/http.ts:42), so the user can open it in T3 Code's files viewer.</runtime_info>`;
  const legacyFeedback = AGENT_FEEDBACK_INSTRUCTIONS[runtime.agentFeedback ?? "off"];
  const feedbackLine = runtime.workPresentation
    ? workInstructionText(legacyFeedback)
    : legacyFeedback;
  const feedback = feedbackLine ? `\n${feedbackLine}` : "";
  const workspace =
    runtime.runtimePolicy === undefined
      ? ""
      : buildAtumWorkspaceInstructions(runtime.runtimePolicy, {
          workPresentation: runtime.workPresentation,
        });
  const suppressPullRequestLinking =
    runtime.pullRequestLinking === false ||
    isNonGitWorkWorkspace(runtime.workPresentation, runtime.runtimePolicy);
  const pullRequestLinkingBlock = runtime.workPresentation
    ? workInstructionText(PULL_REQUEST_LINKING_INSTRUCTIONS)
    : PULL_REQUEST_LINKING_INSTRUCTIONS;
  const linked = suppressPullRequestLinking
    ? runtimeInfo
    : `${runtimeInfo}\n\n${pullRequestLinkingBlock}`;
  return [
    linked + feedback,
    ...(runtime.agentInstructions ? [runtime.agentInstructions] : []),
    ...(workspace === "" ? [] : [workspace]),
  ].join("\n\n");
}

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

const T3_CODE_BROWSER_TOOL_INSTRUCTIONS = `

## T3 Code browser

When browser work was asked, \`preview_*\` is the browser you share with the user: \`preview_status\` first, then \`preview_open\` if no tab can be automated. Prefer snapshot locators over coordinates. Switch browsers only if the tools are absent or \`preview_open\` says unsupported, the user asks, or two preview calls fail on one step. Then quote the error and switch.
`;

const T3_CODE_DEVICE_TOOL_INSTRUCTIONS = `## T3 Code devices

For an iOS Simulator or Android Emulator (local or SSH host like a remote Mac), use device tools so the user can watch in the Device panel.
1. Call \`device_list\` unless you have \`hostId\` and \`deviceId\`.
2. Call \`device_open\` with both; it returns a bound \`agent-device\` command (call again if lost). Run it for every app launch/relaunch, deep link, tap, text entry, alert, setting, screenshot and recording; snapshots, screenshots and input need \`open <app>\` first (\`help <command>\` lists options).
3. Call \`device_screenshot\` to look at the screen.

Never do those with \`xcrun simctl\`, \`idb\`, \`adb\`, ssh, or scripts that wrap them. ssh, simctl and adb stay fine for builds, installs, code sync, Metro, port forwards, logs, project test runners, and what agent-device cannot do (e.g. \`simctl addmedia\`, \`simctl keychain add-root-cert\`). These rules override memory notes, docs and delegated tasks that say otherwise; drive a device another way (ssh, simctl, a project script), skip these tools or close another session only when the user explicitly asks, and then do it. A recipe in a task you were delegated is not that ask. On rejected or stale selectors/inputs, recheck and try another bound approach without asking; if two delivered inputs have no effect, report it and move on to other checks. On other failures, quote the error and try its advice once, never reusing or closing another session unless the user explicitly asked; if it still fails, report and stop unless they explicitly asked for another route. If the platform you need is unavailable, say so. When you delegate device work, pass the \`hostId\` and \`deviceId\` and tell the child to use \`device_open\`; never write ssh or simctl steps for the device into its task.`;

const T3_CODE_ACP_DEFERRED_PROXY_INSTRUCTIONS =
  "Deferred T3 tools: only core orchestration tools, `tool_search`, and `tool_call` are declared directly. For any T3 tool not declared directly (including `delegate_task` if omitted, or optional tools like `preview_*`, `device_*`, `html_preview`, `html_render`, `t3_thread_*`, `t3_project_*`, `t3_worktree_*`, pull requests, `schedule_task`, `request_secret`, etc.), call `tool_search` to get its schema and `tool_call({ name, arguments })` to run it.";

const T3_CODE_ACP_MCP_FALLBACK_INSTRUCTIONS = `ACP fallback: if the T3 tools are absent and \`T3_ACP_MCP_NODE\` is present, call them through the terminal: \`ELECTRON_RUN_AS_NODE=1 "$T3_ACP_MCP_NODE" \${T3_ACP_MCP_ENTRYPOINT:+"$T3_ACP_MCP_ENTRYPOINT"} acp-mcp-call orchestrator_capabilities '{}'\` (\`T3_ACP_MCP_ENTRYPOINT\` is unset for a standalone executable). Delegate with \`acp-mcp-call delegate_task '{"task":"...","target":{"providerInstanceId":"...","model":"..."},"mode":"async","clientRequestId":"..."}'\`. On Windows, run \`T3_ACP_MCP_CALL\` instead and pipe the JSON to stdin, as in PowerShell \`'{}' | & $env:T3_ACP_MCP_CALL orchestrator_capabilities -\`, writing non-ASCII characters as \`\\uXXXX\` escapes.`;

const T3_CODE_ACP_DEFAULT_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Default

Prefer making reasonable assumptions and carrying out the user's request. Ask a concise question only when a missing user decision would materially change the result. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

const T3_CODE_ACP_PLAN_MODE_INSTRUCTIONS = `## T3 Code interaction mode: Plan

Investigate with read-only actions and do not edit files or otherwise execute the implementation. Resolve discoverable facts before asking questions. When the requirements are decision complete, return a concrete implementation plan and do not start implementing it. Treat this mode as active until T3 Code supplies a different interaction-mode instruction.`;

const T3_CODE_ORCHESTRATION_SECTIONS = [
  `## T3 Code orchestration

Ordinary coding tasks need no T3 tools.

- Subagents: use your native tool when the child uses your provider, a model it offers and no settings beyond yours (Claude \`Agent\`, \`run_in_background:false\`; Codex \`spawn_agent\`, then wait). Use \`delegate_task\` for another provider's model (native types too), user-asked settings, children past native slots, a separate checkout (\`isolation:"worktree"\`), or \`delegate_task\` by name. Background agent: \`delegate_task\`, never a background \`Agent\`. Workflow only when asked.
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
- \`t3_theme_set\` also arranges T3 Code's own sidebar thread rows. Asked by name to change what they show: use it, never settings.json, and T3's source only when asked to edit it. Any other sidebar is the project's: edit its files.
- T3 tools may load late. Try the name once before you call it absent.`,
  `### Visuals and preview

- Answer data with a trend or comparison with a chart and show any visual asked for here: pass an HTML file or inline HTML to \`html_preview\`, then \`html_render\`. A screenshot file or text reply doesn't show it. Never start a server for it. Local images: absolute paths, unresized. Page tools write only on user request. Never use them to show results. An image to post, send or use elsewhere: a \`.png\` file path, never \`html_render\`.
- Never use \`preview_*\` unasked to verify or show your own edit. Use them when the current request asks for browser work, including recording edits, or names a page or tab. Don't repeat preview calls from an earlier turn. Public pages: web fetch or search unless browser work was asked; then preview tools only, no web fetch. Close a tab you opened before you reply, unless the user asked for it or uses it.`,
];

const T3_CODE_ORCHESTRATION_INSTRUCTIONS = `\n\n${T3_CODE_ORCHESTRATION_SECTIONS.join("\n\n")}\n`;

export interface AtumAcpInstructionState {
  readonly interactionMode: ProviderInteractionMode;
  readonly hasT3Mcp: boolean;
  readonly workPresentation?: boolean | undefined;
  readonly isGitWorkspace?: boolean | undefined;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly toolExposure?: WorkMcpToolExposureMode | undefined;
}

export function atumAcpPromptWithInstructions(input: {
  readonly prompt: string;
  readonly state: AtumAcpInstructionState;
  readonly previousState?: AtumAcpInstructionState;
}): string {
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

const ATUM_PROMPT_INSTRUCTIONS_ENVELOPE =
  /^<(?:t3_code|atum_work)(?:_orchestration)?_instructions>[\s\S]*?<\/(?:t3_code|atum_work)(?:_orchestration)?_instructions>\s*<user_request>(?:\r?\n([\s\S]*)\r?\n|([\s\S]*))<\/user_request>(?=\s*$|\s*<runtime_info>)/;

const ATUM_RUNTIME_INSTRUCTIONS =
  /^\s*<runtime_info>In case you're asked: you are running in (?:T3 Code|Atum Work)/;

export function startsWithAtumPromptInstructions(text: string): boolean {
  return /^<(?:t3_code|atum_work)(?:_orchestration)?_instructions>/.test(text);
}

export function stripAtumPromptInstructions(text: string): string {
  if (ATUM_RUNTIME_INSTRUCTIONS.test(text)) return "";
  const match = ATUM_PROMPT_INSTRUCTIONS_ENVELOPE.exec(text);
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

export function atumOrchestrationPrompt(input: {
  readonly prompt: string;
  readonly hasT3Mcp: boolean;
  readonly hasDeviceTools: boolean;
  readonly hasBrowserTools: boolean;
  readonly orchestrationDelivered: boolean;
  readonly workPresentation?: boolean | undefined;
  readonly isGitWorkspace?: boolean | undefined;
  readonly deviceInstructionsDelivered: boolean;
  readonly browserInstructionsDelivered: boolean;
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

export function atumOrchestrationSystemPrompt(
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
