import * as Upstream from "./t3McpToolPresentation.ts";
import { canonicalWorkToolName, workToolName } from "./workToolNames.ts";

export * from "./t3McpToolPresentation.ts";

const ATUM_MCP_SERVER_ALIASES = new Set([
  "atum-work",
  "atum_work",
  "atum-work-direct",
  "atum_work_direct",
]);

function normalizeLabel(value: string): string {
  return value.replace(/\s+(?:complete|completed)\s*$/i, "").trim();
}

function resolveAtumWorkToolId(value: string): string | null {
  const upstream = Upstream.resolveT3McpToolId(value);
  if (upstream !== null) return upstream;

  const label = normalizeLabel(value);
  const mcpMatch = /^mcp__(?<server>.+?)__(?<tool>.+)$/i.exec(label);
  if (mcpMatch?.groups) {
    const { server, tool } = mcpMatch.groups;
    if (
      server !== undefined &&
      tool !== undefined &&
      (ATUM_MCP_SERVER_ALIASES.has(server.toLowerCase()) || Upstream.isT3McpServerName(server))
    ) {
      const canonical = canonicalWorkToolName(tool);
      return Upstream.T3_MCP_TOOL_NAMES.has(canonical) ? canonical : null;
    }
    return null;
  }

  const namespaceMatch =
    /^@?(?<server>t3[-_]code(?:[-_]direct)?|t3code|atum[-_]work(?:[-_]direct)?)(?:[.:/]|\s*·\s*)(?<tool>.+)$/i.exec(
      label,
    );
  if (namespaceMatch?.groups) {
    const name = namespaceMatch.groups.tool;
    if (name === undefined) return null;
    const canonical = canonicalWorkToolName(name);
    return Upstream.T3_MCP_TOOL_NAMES.has(canonical) ? canonical : null;
  }

  const prefixed = /^(?:mcp[-_]{1,2})?(?:t3[-_ ]?code|atum[-_ ]?work)(?:__|[-_.:/ ])(?<tool>.+)$/i.exec(
    label,
  );
  const candidate = canonicalWorkToolName(prefixed?.groups?.tool ?? label);
  if (Upstream.T3_MCP_TOOL_NAMES.has(candidate)) return candidate;

  if (!/^(?:t3-code|atum-work)-/i.test(label)) return null;
  let winner: string | null = null;
  let length = 0;
  for (const tool of Upstream.T3_MCP_TOOL_NAMES) {
    for (const name of [tool, workToolName(tool)]) {
      if (name.length > length && label.endsWith(`_${name}`)) {
        winner = tool;
        length = name.length;
      }
    }
  }
  return winner;
}

export function isT3McpServerName(server: string): boolean {
  return ATUM_MCP_SERVER_ALIASES.has(server.toLowerCase()) || Upstream.isT3McpServerName(server);
}

export function resolveT3McpToolId(toolName: string | null | undefined): string | null {
  if (toolName == null) return null;
  return resolveAtumWorkToolId(toolName);
}

export function resolveT3McpToolDefinition(
  toolName: string | null | undefined,
  input?: unknown,
): Upstream.T3McpToolDefinition | null {
  const canonical = resolveT3McpToolId(toolName);
  return Upstream.resolveT3McpToolDefinition(canonical ?? toolName, input);
}

export function resolveT3McpSummaryAction(
  toolName: string | null | undefined,
  input?: unknown,
): Upstream.T3McpToolSummaryAction | null {
  const canonical = resolveT3McpToolId(toolName);
  return Upstream.resolveT3McpSummaryAction(canonical ?? toolName, input);
}

export function resolveT3McpToolPresentation(
  toolName: string | null | undefined,
  input?: unknown,
): Upstream.T3McpToolPresentation | null {
  const canonical = resolveT3McpToolId(toolName);
  return Upstream.resolveT3McpToolPresentation(canonical ?? toolName, input);
}
