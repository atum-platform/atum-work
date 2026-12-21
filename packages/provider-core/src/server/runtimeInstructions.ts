import { workInstructionText } from "@t3tools/shared/workToolNames";
import type { AgentFeedbackMode } from "@t3tools/contracts";

import type { ProviderAdapterRuntimePolicy } from "./ProviderAdapter.ts";

/** None while agent feedback is off, so users who never opt in pay no context for it. */
const AGENT_FEEDBACK_INSTRUCTIONS = {
  off: "",
  "on-request": "Use `t3_feedback` only when the user asks you to send T3 feedback.",
  auto: "`t3_feedback` reports are wanted and cheap. Send one, then continue, when a T3 tool or `t3` command fails or gives a wrong result, the user corrects how you use T3 Code, or a T3 capability you looked for is missing. Once per problem; also when the user asks. Only about T3 Code, never the user's code or other tools.",
} satisfies Record<AgentFeedbackMode, string>;

/** Session-invariant; harnesses with a native system-prompt append can carry it once per session. */
export const PULL_REQUEST_LINKING_INSTRUCTIONS = `<pull_request_linking>
Link each PR you create, take over, or push to: link_pull_request, or link_pull_requests for several, full URL, every stack layer, as your next call. Host tools don't link for you. If linking fails, say so. Skip PRs you only read or review and PRs named only as background. Call watch_pull_request when asked to monitor or babysit, or when work you were asked to do, such as a merge, still waits on checks or reviews, even after an earlier unwatch. Finish any needed branch update and push first, then watch and end your turn. Otherwise act now or hand back. Delegated children never watch, even if the brief says babysit. After PR work, a child's last line is: PR <full URL>, head <SHA>, checks and reviews <state>. Links and watches persist across pushes. For PR waits, no sleep, loops, gh --watch, Monitor or ScheduleWakeup. Before handback, call unwatch_pull_request on any PR you watch. When pull_request_* tools are listed, use them, ci_logs and ci_rerun for PRs and checks, not forge CLIs, unless the user asks. pull_request_create links for you.
If available, call link_issue for each issue you take on or file, even via CLI; skip issues you only read.
</pull_request_linking>`;

/** True when running in Atum Work against a workspace that is not a Git repository. */
export function isNonGitWorkWorkspace(
  workPresentation: boolean | undefined,
  runtimePolicy?:
    | {
        readonly workspace?: ProviderAdapterRuntimePolicy["workspace"] | undefined;
        readonly isGitRepository?: ProviderAdapterRuntimePolicy["isGitRepository"] | undefined;
      }
    | undefined,
): boolean {
  if (!workPresentation) return false;
  if (runtimePolicy?.isGitRepository !== undefined) return !runtimePolicy.isGitRepository;
  const folders = runtimePolicy?.workspace?.folders;
  if (folders !== undefined && folders.length > 0) {
    return !folders.some((folder) => folder.isGitRepository);
  }
  return false;
}

/** Omit model and effort when the harness manages them dynamically. */
export function buildRuntimeInstructions(runtime: {
  readonly harness: string;
  readonly workPresentation?: boolean | undefined;
  readonly agentFeedback?: AgentFeedbackMode;
  readonly agentInstructions?: string | undefined;
  readonly model?: string | undefined;
  readonly modelName?: string | undefined;
  readonly reasoningEffort?: string | undefined;
  /** False when the session's system prompt already carries the linking instructions. */
  readonly pullRequestLinking?: boolean;
  /** Adds the folder list of a multi-folder thread and detects Git workspaces. */
  readonly runtimePolicy?:
    | Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace" | "isGitRepository">
    | undefined;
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
      : buildWorkspaceInstructions(runtime.runtimePolicy, {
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

function toSingleLine(value: string): string {
  return value.replaceAll(/\s+/g, " ").trim();
}

// Codex truncates context entries over 4,000 bytes, and this block is sent as its own entry.
const WORKSPACE_INSTRUCTIONS_MAX_BYTES = 3_600;
const FOLDER_NAME_MAX_LENGTH = 64;
// Control characters and Unicode line separators would let a name or path add lines.
const LINE_BREAKING = /[\p{Cc}\p{Zl}\p{Zp}]/gu;
const textEncoder = new TextEncoder();

const byteLength = (value: string) => textEncoder.encode(value).length;

/** Names come from users and disk; keep each one a short label that cannot close the block. */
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

/** Lists a multi-folder thread's folders. Empty for single-folder threads, so their text is unchanged. */
export function buildWorkspaceInstructions(
  runtimePolicy: Pick<ProviderAdapterRuntimePolicy, "cwd" | "workspace">,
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
  // Reserve room for the line that counts folders left out.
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
