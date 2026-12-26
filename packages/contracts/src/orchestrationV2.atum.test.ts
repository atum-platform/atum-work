import { describe, expect, it } from "vite-plus/test";
import * as Schema from "effect/Schema";

import {
  ActivePanelContext,
  OrchestrationV2Command,
  WorkDeliverableFormat,
} from "./orchestrationV2.ts";

describe("Work deliverable and active panel contracts", () => {
  it("accepts all WorkDeliverableFormat values including pptx and xlsx", () => {
    const decodeFormat = Schema.decodeUnknownSync(WorkDeliverableFormat);
    for (const format of ["docx", "pptx", "xlsx", "html", "svg"] as const) {
      expect(decodeFormat(format)).toBe(format);
    }
    expect(() => decodeFormat("pdf")).toThrow();
  });

  it("keeps activePanelContext optional on message.dispatch and validates slide tracking", () => {
    const decodeCommand = Schema.decodeUnknownSync(OrchestrationV2Command);
    const decodePanel = Schema.decodeUnknownSync(ActivePanelContext);
    const base = {
      type: "message.dispatch",
      commandId: "cmd-1",
      threadId: "thread-1",
      messageId: "msg-1",
      text: "Update slide 3",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    } as const;

    const withoutPanel = decodeCommand(base);
    expect(withoutPanel.type === "message.dispatch" && withoutPanel.activePanelContext).toBe(
      undefined,
    );

    const panel = decodePanel({
      isOpen: true,
      activeSurfaceId: "file:decks/q4.pptx",
      activeFile: { relativePath: "decks/q4.pptx", slideIndex: 3, slideCount: 12 },
      openFilePaths: ["decks/q4.pptx", "notes.md"],
    });
    const withPanel = decodeCommand({ ...base, activePanelContext: panel });
    expect(
      withPanel.type === "message.dispatch" ? withPanel.activePanelContext : undefined,
    ).toEqual(panel);
  });
});
