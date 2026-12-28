import { mSource, msg } from "gt-i18n";
import type { M } from "gt-i18n";

import { resolveT3McpToolId } from "./atumT3McpToolPresentation.ts";
import * as UpstreamToolActivityCopy from "./toolActivityCopy.ts";

export * from "./toolActivityCopy.ts";

export function dynamicToolTitle(
  toolName: string | null | undefined,
  input: Record<string, unknown>,
  retainedTitle?: string | null,
  resolve: M = mSource,
): string | undefined {
  if (
    toolName &&
    /^(?:mcp__|@)?(?:t3[-_]?code|atum[-_]work)(?:[-_]|[.:/])/i.test(toolName) &&
    resolveT3McpToolId(toolName) === null
  ) {
    return resolve(msg("Work tool"));
  }
  return UpstreamToolActivityCopy.dynamicToolTitle(toolName, input, retainedTitle, resolve);
}
