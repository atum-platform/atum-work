import type { OrchestrationV2Run, OrchestrationV2TurnItem } from "@t3tools/contracts";

import { resolveT3McpToolId } from "./atumT3McpToolPresentation.ts";
import * as Upstream from "./orchestrationV2PendingBackgroundWork.ts";

export * from "./orchestrationV2PendingBackgroundWork.ts";

export function deriveBlockedOnThreadWait(input: {
  readonly activeRun: Pick<OrchestrationV2Run, "id" | "status"> | null;
  readonly turnItems: ReadonlyArray<OrchestrationV2TurnItem>;
}): boolean {
  if (input.activeRun?.status !== "running") return false;
  const normalizedItems = input.turnItems.map((item) => {
    if (item.type !== "dynamic_tool") return item;
    const canonical = resolveT3McpToolId(item.toolName);
    return canonical !== null && canonical !== item.toolName
      ? { ...item, toolName: canonical }
      : item;
  });
  return Upstream.deriveBlockedOnThreadWait({
    activeRun: input.activeRun,
    turnItems: normalizedItems,
  });
}
