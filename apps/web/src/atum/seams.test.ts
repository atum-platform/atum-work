import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  composerExtras,
  filePreviewRenderer,
  filterPanelSurfaces,
  isEditableWorkDocx,
  panelSurfaceFilter,
  sidebarRowFilter,
  threadViewStateSync,
  timelineRowRenderer,
} from "./seams";

const sampleRef = scopeThreadRef(EnvironmentId.make("env-1"), ThreadId.make("thread-1"));

const sampleDocxInput = {
  environmentId: EnvironmentId.make("env-1"),
  resource: {
    _tag: "workspace-file" as const,
    threadId: ThreadId.make("thread-1"),
    path: "/tmp/Memo.docx",
  },
  cwd: "/tmp",
  relativePath: "Memo.docx",
  revision: "rev-1",
  fallback: null,
};

describe("atum seams (S-1) Code-mode identity defaults", () => {
  it("returns null from filePreviewRenderer in Code mode and renders editor in Work mode for .docx", () => {
    expect(filePreviewRenderer(sampleDocxInput, "code")).toBeNull();
    expect(
      filePreviewRenderer({ ...sampleDocxInput, relativePath: "Deck.pptx" }, "work"),
    ).toBeNull();
    expect(filePreviewRenderer({ ...sampleDocxInput, canEdit: false }, "work")).toBeNull();
    expect(filePreviewRenderer(sampleDocxInput, "work")).not.toBeNull();
    expect(isEditableWorkDocx("Memo.DOCX")).toBe(true);
    expect(isEditableWorkDocx("Memo.md")).toBe(false);
  });

  it("keeps every right-panel surface visible in Code mode and hides code-only surfaces in Work mode", () => {
    const surfaces = [
      { kind: "diff" as const },
      { kind: "terminal" as const },
      { kind: "pull-request" as const },
      { kind: "pull-requests" as const },
      { kind: "issue" as const },
      { kind: "files" as const },
      { kind: "file" as const },
      { kind: "preview" as const },
      { kind: "device" as const },
    ];
    for (const surface of surfaces) {
      expect(panelSurfaceFilter(surface, "code")).toBe(true);
    }
    expect(filterPanelSurfaces(surfaces, "code")).toBe(surfaces);

    const workVisible = filterPanelSurfaces(surfaces, "work").map((surface) => surface.kind);
    expect(workVisible).toEqual(["files", "file", "preview", "device"]);
  });

  it("returns null for composerExtras and sidebarRowFilter in Code mode", () => {
    expect(composerExtras("code")).toBeNull();
    expect(composerExtras("work")).toEqual({
      mode: "work",
      workLanguage: true,
      hideDeveloperControls: true,
      showFolderPickerChip: true,
    });

    expect(sidebarRowFilter("code")).toBeNull();
    expect(sidebarRowFilter("work")).toEqual({
      mode: "work",
      hideCodeBadges: true,
      hideHiddenThreads: true,
      workLanguage: true,
    });
  });

  it("returns null from timelineRowRenderer in Code mode and applies Work overrides in Work mode", () => {
    const changedFilesRow = {
      kind: "changed-files" as const,
      runId: RunId.make("run-1"),
      files: [{ path: "Memo.docx", kind: "modified", additions: 1, deletions: 0 }],
      totalCount: 1,
      hasGroups: false,
      onOpen: vi.fn(),
    };
    expect(timelineRowRenderer(changedFilesRow, "code")).toBeNull();
    expect(timelineRowRenderer(changedFilesRow, "work")).not.toBeNull();
    expect(timelineRowRenderer({ ...changedFilesRow, hasGroups: true }, "work")).toBeNull();

    const workToggleRow = {
      kind: "work-toggle-label" as const,
      summary: "Edited files",
      hiddenCount: 3,
      formatLabel: (summary: string, count: number) => `${summary} · ${count} steps`,
    };
    expect(timelineRowRenderer(workToggleRow, "code")).toBeNull();
    expect(timelineRowRenderer(workToggleRow, "work")).toBe("Edited files · 3 steps");
    expect(timelineRowRenderer({ ...workToggleRow, hiddenCount: 1 }, "work")).toBeNull();

    const approvalRow = {
      kind: "work-approval" as const,
      approval: "work-approval-node",
    };
    expect(timelineRowRenderer(approvalRow, "code")).toBeNull();
    expect(timelineRowRenderer(approvalRow, "work")).toBe("work-approval-node");
  });

  it("keeps threadViewStateSync as an identity no-op slot before W1b", () => {
    expect(threadViewStateSync(sampleRef, "code")).toBeNull();
    expect(threadViewStateSync(sampleRef, "work")).toBeNull();
    expect(threadViewStateSync(null)).toBeNull();
  });
});
