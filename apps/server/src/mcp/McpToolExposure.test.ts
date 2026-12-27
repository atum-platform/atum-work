import { it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import { describe, expect } from "vite-plus/test";

import { makeWorkToolExposure } from "./WorkToolExposure.ts";

describe("McpToolExposure", () => {
  it.effect("keeps Code-mode direct tools minimal without Work authoring tools", () =>
    Effect.gen(function* () {
      let announced = 0;
      const exposure = makeWorkToolExposure(
        () => [
          { name: "work_panel_state", description: "Read panel state.", inputSchema: {} },
          { name: "html_preview", description: "Preview HTML.", inputSchema: {} },
          { name: "ask_my_agent", description: "Ask an agent.", inputSchema: {} },
          { name: "schedule_task", description: "Schedule work.", inputSchema: {} },
        ],
        () =>
          Effect.sync(() => {
            announced += 1;
          }),
        false,
      );
      expect(exposure.isListed("s1", "delegate_task")).toBe(true);
      expect(exposure.isListed("s1", "tool_search")).toBe(true);
      expect(exposure.isListed("s1", "work_panel_state")).toBe(false);
      expect(exposure.isListed("s1", "work_live_edit")).toBe(false);
      expect(exposure.isListed("s1", "html_preview")).toBe(false);
      expect(exposure.isListed("s1", "html_render")).toBe(false);
      expect(exposure.isListed("s1", "ask_my_agent")).toBe(false);

      const found = yield* exposure.search("s1", "schedule");
      expect(found.map((tool) => tool.name)).toEqual(["schedule_task"]);
      expect(announced).toBe(1);
      expect(exposure.isListed("s1", "schedule_task")).toBe(true);
      expect(exposure.isListed("s2", "schedule_task")).toBe(false);
    }),
  );

  it("lists Work direct tools up front in Work presentation when deferred", () => {
    const exposure = makeWorkToolExposure(
      () => [],
      () => Effect.void,
      true,
    );
    for (const name of [
      "orchestrator_capabilities",
      "delegate_task",
      "task_status",
      "tool_search",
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
    ]) {
      expect(exposure.isListed("w1", name), name).toBe(true);
    }
    expect(exposure.isListed("w1", "schedule_task")).toBe(false);
    expect(exposure.isListed("w1", "pull_request_list")).toBe(false);
  });
});
