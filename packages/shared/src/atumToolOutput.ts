import { resolveT3McpToolId } from "./atumT3McpToolPresentation.ts";
import * as Upstream from "./toolOutput.ts";

export * from "./toolOutput.ts";

const canonicalizeToolName = (toolName: string | null | undefined): string | null | undefined =>
  toolName == null ? toolName : (resolveT3McpToolId(toolName) ?? toolName);

export function compactDynamicToolOutput(
  value: unknown,
  toolName?: string | null | undefined,
): ReturnType<typeof Upstream.compactDynamicToolOutput> {
  return Upstream.compactDynamicToolOutput(value, canonicalizeToolName(toolName));
}

export function htmlRenderFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReturnType<typeof Upstream.htmlRenderFromToolItem> {
  return Upstream.htmlRenderFromToolItem({
    ...item,
    toolName: canonicalizeToolName(item.toolName),
  });
}

export function sentMessageFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReturnType<typeof Upstream.sentMessageFromToolItem> {
  return Upstream.sentMessageFromToolItem({
    ...item,
    toolName: canonicalizeToolName(item.toolName),
  });
}

export function previewRecordingIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReturnType<typeof Upstream.previewRecordingIdFromToolItem> {
  return Upstream.previewRecordingIdFromToolItem({
    ...item,
    toolName: canonicalizeToolName(item.toolName),
  });
}

export function compactT3McpToolOutput(
  toolName: string | null | undefined,
  value: unknown,
): ReturnType<typeof Upstream.compactT3McpToolOutput> {
  return Upstream.compactT3McpToolOutput(canonicalizeToolName(toolName), value);
}

export function homeWidgetIdFromToolItem(item: {
  readonly toolName: string | null | undefined;
  readonly output?: unknown;
}): ReturnType<typeof Upstream.homeWidgetIdFromToolItem> {
  return Upstream.homeWidgetIdFromToolItem({
    ...item,
    toolName: canonicalizeToolName(item.toolName),
  });
}
