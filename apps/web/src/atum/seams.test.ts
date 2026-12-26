import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import {
  composerExtras,
  filePreviewRenderer,
  fileTabTitle,
  filterPanelSurfaces,
  isEditableWorkDocx,
  isEditableWorkXlsx,
  missingFileRenderer,
  panelSurfaceFilter,
  sidebarRowFilter,
  threadViewStateSync,
  timelineRowRenderer,
} from "./seams";
import { isWorkDocsStudioEnabled } from "./studios/workStudioFlag";
import { isWorkSheetsStudioEnabled } from "./studios/workStudioFlag";
import { isWorkSlidesStudioEnabled } from "./studios/workStudioFlag";
import { isWorkDesignStudioEnabled } from "./design-studio/workDesignStudioFlag";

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

describe("Work studio kill switches", () => {
  it.each([
    [
      "work.docsStudio.betterOffice",
      "VITE_WORK_DOCS_STUDIO_BETTER_OFFICE",
      isWorkDocsStudioEnabled,
    ],
    [
      "work.sheetsStudio.betterOffice",
      "VITE_WORK_SHEETS_STUDIO_BETTER_OFFICE",
      isWorkSheetsStudioEnabled,
    ],
    [
      "work.slidesStudio.betterOffice",
      "VITE_WORK_SLIDES_STUDIO_BETTER_OFFICE",
      isWorkSlidesStudioEnabled,
    ],
    ["work.designStudio.htmlEdit", "VITE_WORK_DESIGN_STUDIO_HTML_EDIT", isWorkDesignStudioEnabled],
  ] as const)("%s allows either opt-out to win", (key, env, enabled) => {
    let stored: string | null = null;
    vi.stubGlobal("localStorage", { getItem: (name: string) => (name === key ? stored : null) });
    try {
      vi.stubEnv(env, undefined);
      expect(enabled()).toBe(true);
      for (const off of ["0", "FaLsE"]) {
        stored = off;
        vi.stubEnv(env, "1");
        expect(enabled()).toBe(false);
        stored = "true";
        vi.stubEnv(env, off);
        expect(enabled()).toBe(false);
      }
      vi.stubEnv(env, "1");
      expect(enabled()).toBe(true);
    } finally {
      vi.unstubAllGlobals();
      vi.unstubAllEnvs();
    }
  });
});

describe("atum seams (S-1) Code-mode identity defaults", () => {
  it("returns null from filePreviewRenderer in Code mode and renders editor in Work mode for .docx", () => {
    expect(filePreviewRenderer(sampleDocxInput, "code")).toBeNull();
    expect(
      filePreviewRenderer({ ...sampleDocxInput, relativePath: "Deck.ppt" }, "work"),
    ).toBeNull();
    expect(filePreviewRenderer({ ...sampleDocxInput, canEdit: false }, "work")).toBeNull();
    expect(filePreviewRenderer(sampleDocxInput, "work")).toMatchObject({
      props: { children: { props: { threadRef: sampleRef } } },
    });
    expect(isEditableWorkDocx("Memo.DOCX")).toBe(true);
    expect(isEditableWorkDocx("Memo.md")).toBe(false);
  });

  it("opens .xlsx in the Sheets studio only in Work mode with the flag on, never .csv or .tsv", () => {
    const workbook = { ...sampleDocxInput, relativePath: "Q4 Budget.xlsx" };
    expect(filePreviewRenderer(workbook, "code")).toBeNull();
    expect(filePreviewRenderer({ ...workbook, canEdit: false }, "work")).toBeNull();
    expect(filePreviewRenderer({ ...workbook, relativePath: "data.csv" }, "work")).toBeNull();
    expect(filePreviewRenderer({ ...workbook, relativePath: "data.tsv" }, "work")).toBeNull();
    expect(filePreviewRenderer(workbook, "work")).toMatchObject({
      props: { children: { props: { threadRef: sampleRef, relativePath: "Q4 Budget.xlsx" } } },
    });
    expect(isEditableWorkXlsx("Budget.XLSX")).toBe(true);
    expect(isEditableWorkXlsx("Budget.csv")).toBe(false);
  });

  it("lazily renders WorkSlidesStudio inside Suspense for .pptx in Work mode and returns null in Code mode", () => {
    const deck = { ...sampleDocxInput, relativePath: "Deck.pptx", targetSlide: 2 };
    expect(filePreviewRenderer(deck, "code")).toBeNull();
    expect(filePreviewRenderer({ ...deck, canEdit: false }, "work")).toBeNull();
    expect(filePreviewRenderer(deck, "work")).toMatchObject({
      props: {
        children: { props: { threadRef: sampleRef, relativePath: "Deck.pptx", targetSlide: 2 } },
      },
    });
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

  it("keeps threadViewStateSync, fileTabTitle, and missingFileRenderer as identity no-ops in Code mode and active in Work mode", () => {
    expect(threadViewStateSync(sampleRef, "code")).toBeNull();
    expect(threadViewStateSync(null, "work")).toBeNull();
    const handle = threadViewStateSync(sampleRef, "work");
    expect(handle).not.toBeNull();
    expect(handle?.mode).toBe("work");
    expect(typeof handle?.attach).toBe("function");

    expect(
      fileTabTitle(
        {
          threadRef: sampleRef,
          relativePath: "decks/Deck.pptx",
          documentTitle: "Q4 Investor Pitch",
        },
        "code",
      ),
    ).toBeNull();
    expect(
      fileTabTitle(
        {
          threadRef: sampleRef,
          relativePath: "decks/Deck.pptx",
          documentTitle: "Q4 Investor Pitch",
        },
        "work",
      ),
    ).toEqual({
      title: "Q4 Investor Pitch",
      tooltip: "Deck.pptx",
    });

    const missingInput = {
      relativePath: "decks/Deck.pptx",
      onFindInDrive: vi.fn(),
      onClose: vi.fn(),
    };
    expect(missingFileRenderer(missingInput, "code")).toBeNull();
    expect(missingFileRenderer(missingInput, "work")).not.toBeNull();
  });
});
