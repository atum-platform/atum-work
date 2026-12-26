import { RunId, type OrchestrationV2ProjectedTurnItem } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import type { TimelineEntry } from "../../session-logic";
import { deriveMessagesTimelineRows } from "./MessagesTimeline.logic";

describe("MessagesTimeline.logic (Atum)", () => {
  it("matches atum-work.delegate_task calls to their delegated subagent rows", () => {
    const runId = RunId.make("atum-resource-run");
    const child: TimelineEntry = {
      id: "a",
      kind: "event",
      createdAt: "2026-09-08T10:00:02Z",
      projectedItem: {
        item: {
          id: "a",
          type: "subagent",
          runId,
          origin: "app_owned",
          subagentId: "a",
          prompt: "a",
          childThreadId: null,
        },
      } as OrchestrationV2ProjectedTurnItem,
    };
    const delegation: TimelineEntry = {
      id: "delegate-a",
      kind: "work",
      createdAt: "2026-09-08T10:00:02Z",
      entry: {
        id: "delegate-a",
        runId,
        createdAt: "2026-09-08T10:00:02Z",
        label: "Delegated a child task",
        tone: "tool",
        itemType: "dynamic_tool",
        toolLifecycleStatus: "completed",
        projectedItem: {
          item: {
            id: "delegate-a",
            runId,
            type: "dynamic_tool",
            status: "completed",
            toolName: "atum-work.delegate_task",
            input: { task: "a", role: "general" },
            output: { taskId: "a" },
          },
        } as OrchestrationV2ProjectedTurnItem,
      },
    };

    const rows = deriveMessagesTimelineRows({
      isWorking: false,
      runningRunId: null,
      turnDiffSummaries: [],
      supportsConversationRollback: false,
      timelineEntries: [child, delegation],
      expandedRunIds: new Set([runId]),
      expandedWorkGroupIds: new Set([`agents:${runId}`]),
    });
    expect(rows.find((row) => row.id === "a")).toBeDefined();
    const visibleTools = rows.flatMap((row) =>
      row.kind === "work" || row.kind === "work-live"
        ? row.groupedEntries.map((entry) => entry.id)
        : [],
    );
    expect(visibleTools).not.toContain("delegate-a");
  });
});
