import type * as Effect from "effect/Effect";

import * as McpToolExposure from "./McpToolExposure.ts";

const DIRECT_TOOLS: ReadonlySet<string> = new Set([
  "orchestrator_capabilities",
  "delegate_task",
  "task_status",
  McpToolExposure.TOOL_SEARCH,
]);

/** Direct tools listed up front in Work presentation when deferred tool exposure is active. */
export const WORK_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  ...DIRECT_TOOLS,
  "work_panel_state",
  "work_open_file",
  "work_commit_file",
  "work_live_edit",
  "work_office_inspect",
  "work_office_render_preview",
  "work_deliverable_save",
  "html_preview",
  "html_render",
  "ask_my_agent",
]);

const WORK_PROXY_DIRECT_TOOLS: ReadonlySet<string> = new Set([
  ...WORK_DIRECT_TOOLS,
  McpToolExposure.TOOL_CALL,
]);

export const makeWorkToolExposure = (
  tools: () => ReadonlyArray<McpToolExposure.SearchableTool>,
  announceListChanged: () => Effect.Effect<void>,
  workPresentation = false,
): McpToolExposure.McpToolExposure["Service"] => {
  const base = McpToolExposure.make(tools, announceListChanged);
  if (!workPresentation) return base;
  return McpToolExposure.McpToolExposure.of({
    ...base,
    isListed: (providerSessionId, tool, mode = "deferred") =>
      mode === "deferred-proxy"
        ? WORK_PROXY_DIRECT_TOOLS.has(tool)
        : WORK_DIRECT_TOOLS.has(tool) || base.isListed(providerSessionId, tool, mode),
  });
};
