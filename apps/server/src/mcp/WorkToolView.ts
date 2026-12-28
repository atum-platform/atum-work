import {
  canonicalWorkToolName,
  workInstructionText,
  workToolName,
} from "@t3tools/shared/workToolNames";
import { McpSchema } from "effect/ai";
import * as Context from "effect/Context";

import type { AtumMcpInvocationScope } from "../atum/mcpInvocationHelpers.ts";

export const WORK_AGENT_MCP_PATH = "/mcp/agent";

export class WorkToolView extends Context.Reference<boolean>("atum/work/WorkToolView", {
  defaultValue: () => false,
}) {}

const NON_GIT_WORK_HIDDEN_TOOLS: ReadonlySet<string> = new Set([
  "list_thread_pull_requests",
  "watch_pull_request",
  "unwatch_pull_request",
  "write_pull_request_guides",
  "read_pull_request_guide",
  "list_issues",
  "read_issue",
  "create_issue",
  "comment_on_issue",
  "set_issue_state",
  "link_issue",
  "unlink_issue",
  "list_thread_issues",
]);

export function isWorkDeviceTool(toolName: string): boolean {
  return canonicalWorkToolName(toolName).startsWith("device_");
}

export function isNonGitWorkHiddenTool(toolName: string): boolean {
  const canonical = canonicalWorkToolName(toolName);
  const visible = workToolName(canonical);
  return (
    canonical.startsWith("pull_request_") ||
    canonical.startsWith("ci_") ||
    canonical.startsWith("link_pull_request") ||
    canonical.startsWith("unlink_pull_request") ||
    visible.startsWith("worktree_") ||
    NON_GIT_WORK_HIDDEN_TOOLS.has(canonical)
  );
}

/**
 * Whether `toolName` (canonical or Work-projected) is visible on the Work MCP endpoint.
 * Explicit `toolAllowList` grants take precedence (including explicit `device_*` allow-list entries).
 * Otherwise, `device_*` tools stay hidden in Work mode, and git/PR/worktree/issue tools stay hidden
 * when the Work thread's workspace is not a Git repository.
 */
export function isWorkToolVisible(
  toolName: string,
  scope: Pick<AtumMcpInvocationScope, "toolAllowList" | "isGitWorkspace"> | undefined,
): boolean {
  const canonical = canonicalWorkToolName(toolName);
  if (scope?.toolAllowList !== undefined) {
    return scope.toolAllowList.has(canonical);
  }
  if (isWorkDeviceTool(canonical)) {
    return false;
  }
  if (scope?.isGitWorkspace === false && isNonGitWorkHiddenTool(canonical)) {
    return false;
  }
  return true;
}

// JSON Schema strings in enums, examples, property names and defaults are data contracts.
function projectSchema<T>(value: T): T {
  if (Array.isArray(value)) return value.map(projectSchema) as unknown as T;
  if (value === null || typeof value !== "object") return value;
  return Object.fromEntries(
    Object.entries(value).map(([key, child]) => {
      if ((key === "title" || key === "description") && typeof child === "string") {
        return [key, workInstructionText(child)];
      }
      if (key === "default" || key === "examples" || key === "enum" || key === "const") {
        return [key, child];
      }
      return [key, projectSchema(child)];
    }),
  ) as T;
}

export function projectWorkTool(tool: McpSchema.Tool): McpSchema.Tool {
  return new McpSchema.Tool({
    ...tool,
    name: workToolName(tool.name),
    ...(tool.description === undefined
      ? {}
      : { description: workInstructionText(tool.description) }),
    ...(tool.title === undefined ? {} : { title: workInstructionText(tool.title) }),
    ...(tool.annotations?.title === undefined
      ? {}
      : {
          annotations: { ...tool.annotations, title: workInstructionText(tool.annotations.title) },
        }),
    inputSchema: projectSchema(tool.inputSchema),
    ...(tool.outputSchema === undefined ? {} : { outputSchema: projectSchema(tool.outputSchema) }),
  });
}
