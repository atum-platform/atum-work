import { useEffect } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ProjectReadFileResult } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import {
  applyWorkPanelOpenRequest,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/rightPanelStore";

const mocks = vi.hoisted(() => ({
  refreshProjectFile: vi.fn(),
  fileData: {
    relativePath: "notes/memo.md",
    contents: "# Draft v1\n",
    byteLength: 11,
    truncated: false,
  } as ProjectReadFileResult,
  fileReadError: null as ProjectReadFileResult extends never ? never : unknown,
  surfaceMode: "code" as "code" | "work",
  serverConfig: null as {
    readonly environment: { readonly capabilities: { readonly binaryFileWrites: boolean } };
  } | null,
  assetUrlState: { _tag: "Loading" } as
    | { readonly _tag: "Loading" }
    | { readonly _tag: "Success"; readonly url: string; readonly fileRevision?: string },
  docxMounts: 0,
  docxUnmounts: 0,
  docxRenders: [] as Array<{
    readonly refreshRevision: number | undefined;
    readonly targetPage: number | undefined;
    readonly navigationRequestId: number | undefined;
  }>,
  slideScrollCalls: [] as number[],
  sheetShowCalls: [] as number[],
}));

vi.mock(import("./office/worker-rpc"), async (original) => ({
  ...(await original()),
  createWorkerClient: () => ({
    call: async (method: string, payload?: unknown) => {
      if (method === "open" && payload && typeof payload === "object" && "view" in payload) {
        return {
          tabs: [
            { index: 0, name: "Summary" },
            { index: 1, name: "Q4 Forecast" },
          ],
          layout: {
            info: {
              activeSheet: 0,
              sheetNames: ["Summary", "Q4 Forecast"],
              frozenRows: 0,
              frozenCols: 0,
              contentWidth: 400,
              contentHeight: 300,
              initialScrollX: 0,
              initialScrollY: 0,
            },
            chartWidth: 0,
            chartHeight: 0,
            merges: [],
          },
        };
      }
      if (method === "show" && payload && typeof payload === "object" && "sheet" in payload) {
        const sheet = Number((payload as { sheet: number }).sheet);
        mocks.sheetShowCalls.push(sheet);
        return {
          info: {
            activeSheet: sheet,
            sheetNames: ["Summary", "Q4 Forecast"],
            frozenRows: 0,
            frozenCols: 0,
            contentWidth: 400,
            contentHeight: 300,
            initialScrollX: 0,
            initialScrollY: 0,
          },
          chartWidth: 0,
          chartHeight: 0,
          merges: [],
        };
      }
      if (method === "frame") {
        return null;
      }
      if (method === "open") {
        return [
          { width: 960, height: 540 },
          { width: 960, height: 540 },
          { width: 960, height: 540 },
          { width: 960, height: 540 },
        ];
      }
      return { kind: "cancelled" };
    },
    close: () => undefined,
  }),
}));

vi.mock(import("./office/OfficePages"), () => ({
  OfficePages: (({
    scrollRef,
  }: {
    scrollRef: { current: ((index: number, y?: number) => void) | null };
  }) => {
    scrollRef.current = (index: number) => {
      mocks.slideScrollCalls.push(index);
    };
    return <div data-testid="office-pages" />;
  }) as never,
}));

vi.mock(import("./projectFilesQueryState"), async (original) => ({
  ...(await original()),
  useProjectFileQuery: (() => ({
    data: mocks.fileReadError ? null : mocks.fileData,
    error: mocks.fileReadError ? "binary" : null,
    readError: mocks.fileReadError,
    isNotFile: false,
    isLoading: false,
    refresh: mocks.refreshProjectFile,
  })) as never,
}));

vi.mock(import("~/atum/surfaceMode"), async (original) => ({
  ...(await original()),
  useActiveAtumSurfaceMode: () => mocks.surfaceMode,
}));

vi.mock(import("./WorkDocxEditor"), () => ({
  default: (props: {
    readonly refreshRevision?: number | undefined;
    readonly targetPage?: number | undefined;
    readonly navigationRequestId?: number | undefined;
  }) => {
    mocks.docxRenders.push({
      refreshRevision: props.refreshRevision,
      targetPage: props.targetPage,
      navigationRequestId: props.navigationRequestId,
    });
    useEffect(() => {
      mocks.docxMounts += 1;
      return () => {
        mocks.docxUnmounts += 1;
      };
    }, []);
    return <div data-testid="mock-work-docx-editor" />;
  },
}));

vi.mock(import("~/state/session"), async (original) => ({
  ...(await original()),
  readEnvironmentScope: () => true,
  useEnvironmentScope: () => true,
}));
vi.mock(import("~/state/filesystem"), async (original) => ({
  ...(await original()),
  useFilesystemReadAccess: () => ({ canReadFiles: true, isPending: false, error: null }),
}));
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  const { Atom } = await import("effect/reactivity");
  return {
    ...actual,
    serverEnvironment: {
      ...actual.serverEnvironment,
      configValueAtom: (() => Atom.make(mocks.serverConfig)) as never,
    },
  };
});
vi.mock(import("~/remoteOpen"), async (original) => ({
  ...(await original()),
  useRemoteOpenState: () => ({ mode: "local-exec" }) as never,
  useRemoteOpenResolution: () => ({ state: { mode: "local-exec" }, isResolved: true }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "dark" }) as never,
}));
vi.mock(import("~/browser/previewRuntime"), async (original) => ({
  ...(await original()),
  usePreviewAvailable: () => false,
}));
vi.mock(import("~/state/environments"), async (original) => ({
  ...(await original()),
  useEnvironmentHttpBaseUrl: () => "http://environment.test",
  usePrimaryEnvironmentId: () => EnvironmentId.make("env-nav-test"),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => vi.fn(async () => null),
  useAssetUrlState: () => mocks.assetUrlState as never,
}));
vi.mock(import("./ReadOnlySourcePreview"), () => ({
  default: ({ text }: { text: string }) => <pre data-testid="source-preview">{text}</pre>,
}));

import FilePreviewPanel from "./FilePreviewPanel";
import Presentation from "./office/Presentation";
import Spreadsheet from "./office/Spreadsheet";

const envId = EnvironmentId.make("env-nav-test");

describe("Work viewer navigation and refresh on already-open files", () => {
  it("jumps Presentation to target slide (clamped) when applyWorkPanelOpenRequest fires on an already-open deck", async () => {
    mocks.slideScrollCalls.length = 0;
    const threadId = ThreadId.make("thread-nav-pptx");
    const ref = scopeThreadRef(envId, threadId);
    const bytes = new ArrayBuffer(8);
    const onDetails = vi.fn();
    const onError = vi.fn();
    const onSlideChange = vi.fn();

    function ConnectedPresentation() {
      const surface = useRightPanelStore((state) => {
        const panel = selectThreadRightPanelState(state.byThreadKey, ref);
        return panel.surfaces.find((entry) => entry.id === "file:decks/q4.pptx");
      });
      return (
        <Presentation
          bytes={bytes}
          onDetails={onDetails}
          onError={onError}
          onSlideChange={onSlideChange}
          targetSlide={surface?.kind === "file" ? surface.revealTarget?.slide : undefined}
          navigationRequestId={surface?.kind === "file" ? surface.revealRequestId : 0}
        />
      );
    }

    applyWorkPanelOpenRequest(ref, {
      requestId: "pptx-nav-1",
      threadId,
      relativePath: "decks/q4.pptx",
      slide: 1,
    });

    const screen = await render(<ConnectedPresentation />);
    try {
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Slide 1 of 4");
      });

      // Already open: jump to slide 3 without remounting.
      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "pptx-nav-2",
          threadId,
          relativePath: "decks/q4.pptx",
          slide: 3,
        });
      });
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Slide 3 of 4");
      });
      expect(mocks.slideScrollCalls).toContain(2);
      expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 3, slideCount: 4 });

      // Out-of-bounds slide clamps to slides.length (4).
      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "pptx-nav-3",
          threadId,
          relativePath: "decks/q4.pptx",
          slide: 99,
        });
      });
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Slide 4 of 4");
      });
      expect(mocks.slideScrollCalls).toContain(3);
      expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 4, slideCount: 4 });
    } finally {
      await screen.unmount();
    }
  });

  it("switches Spreadsheet sheet tab when applyWorkPanelOpenRequest fires with sheet on an already-open workbook", async () => {
    mocks.sheetShowCalls.length = 0;
    const threadId = ThreadId.make("thread-nav-xlsx");
    const ref = scopeThreadRef(envId, threadId);
    const bytes = new ArrayBuffer(8);
    const onDetails = vi.fn();
    const onError = vi.fn();

    function ConnectedSpreadsheet() {
      const surface = useRightPanelStore((state) => {
        const panel = selectThreadRightPanelState(state.byThreadKey, ref);
        return panel.surfaces.find((entry) => entry.id === "file:models/budget.xlsx");
      });
      return (
        <Spreadsheet
          bytes={bytes}
          view={{ kind: "xlsx", maxRows: 100, maxCols: 20 } as never}
          onDetails={onDetails}
          onError={onError}
          targetSheet={surface?.kind === "file" ? surface.revealTarget?.sheet : undefined}
          navigationRequestId={surface?.kind === "file" ? surface.revealRequestId : 0}
        />
      );
    }

    applyWorkPanelOpenRequest(ref, {
      requestId: "xlsx-nav-1",
      threadId,
      relativePath: "models/budget.xlsx",
      sheet: "Summary",
    });

    const screen = await render(<ConnectedSpreadsheet />);
    try {
      await vi.waitFor(() => {
        const tabs = Array.from(screen.container.querySelectorAll('[role="tab"]'));
        expect(tabs).toHaveLength(2);
        expect(tabs[0]?.getAttribute("aria-selected")).toBe("true");
      });

      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "xlsx-nav-2",
          threadId,
          relativePath: "models/budget.xlsx",
          sheet: "Q4 Forecast",
        });
      });
      await vi.waitFor(() => {
        const tabs = Array.from(screen.container.querySelectorAll('[role="tab"]'));
        expect(tabs[1]?.getAttribute("aria-selected")).toBe("true");
      });
      expect(mocks.sheetShowCalls).toContain(1);
    } finally {
      await screen.unmount();
    }
  });

  it("triggers a real file reload in FilePreviewPanel when applyWorkPanelOpenRequest sets refresh: true on an already-open file", async () => {
    mocks.refreshProjectFile.mockClear();
    const threadId = ThreadId.make("thread-nav-refresh");
    const ref = scopeThreadRef(envId, threadId);

    function ConnectedFilePreview() {
      const surface = useRightPanelStore((state) => {
        const panel = selectThreadRightPanelState(state.byThreadKey, ref);
        return panel.surfaces.find((entry) => entry.id === "file:notes/memo.md");
      });
      return (
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath={surface?.kind === "file" ? surface.relativePath : null}
          threadRef={ref}
          composerDraftTarget={ref}
          keybindings={[] as never}
          availableEditors={[]}
          openInShortcutEnabled={false}
          revealLine={surface?.kind === "file" ? surface.revealLine : null}
          revealRequestId={surface?.kind === "file" ? surface.revealRequestId : 0}
          revealTarget={surface?.kind === "file" ? surface.revealTarget : undefined}
          refreshRevision={surface?.kind === "file" ? (surface.refreshRevision ?? 0) : 0}
          onOpenFile={vi.fn()}
          onNavigateFolder={vi.fn()}
          folderTrail={undefined}
          onPendingChange={vi.fn()}
          selectedFilePending={false}
          workspaceMutationId={null}
        />
      );
    }

    applyWorkPanelOpenRequest(ref, {
      requestId: "refresh-nav-1",
      threadId,
      relativePath: "notes/memo.md",
    });

    const screen = await render(<ConnectedFilePreview />);
    try {
      expect(mocks.refreshProjectFile).not.toHaveBeenCalled();

      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "refresh-nav-2",
          threadId,
          relativePath: "notes/memo.md",
          refresh: true,
        });
      });

      await vi.waitFor(() => {
        expect(mocks.refreshProjectFile).toHaveBeenCalledTimes(1);
      });
    } finally {
      await screen.unmount();
    }
  });

  it("keeps writable DOCX WorkDocxEditor mounted across refresh and forwards page and refreshRevision props", async () => {
    mocks.surfaceMode = "work";
    mocks.serverConfig = {
      environment: { capabilities: { binaryFileWrites: true } },
    };
    mocks.assetUrlState = {
      _tag: "Success",
      url: "blob:docx",
      fileRevision: "rev-1",
    };
    mocks.fileReadError = { failure: "binary_file", relativePath: "reports/q4.docx" };
    mocks.docxMounts = 0;
    mocks.docxUnmounts = 0;
    mocks.docxRenders.length = 0;

    const threadId = ThreadId.make("thread-nav-writable-docx");
    const ref = scopeThreadRef(envId, threadId);

    function ConnectedDocxPreview() {
      const surface = useRightPanelStore((state) => {
        const panel = selectThreadRightPanelState(state.byThreadKey, ref);
        return panel.surfaces.find((entry) => entry.id === "file:reports/q4.docx");
      });
      return (
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath={surface?.kind === "file" ? surface.relativePath : null}
          threadRef={ref}
          composerDraftTarget={ref}
          keybindings={[] as never}
          availableEditors={[]}
          openInShortcutEnabled={false}
          revealLine={surface?.kind === "file" ? surface.revealLine : null}
          revealRequestId={surface?.kind === "file" ? surface.revealRequestId : 0}
          revealTarget={surface?.kind === "file" ? surface.revealTarget : undefined}
          refreshRevision={surface?.kind === "file" ? (surface.refreshRevision ?? 0) : 0}
          onOpenFile={vi.fn()}
          onNavigateFolder={vi.fn()}
          folderTrail={undefined}
          onPendingChange={vi.fn()}
          selectedFilePending={false}
          workspaceMutationId={null}
        />
      );
    }

    applyWorkPanelOpenRequest(ref, {
      requestId: "docx-nav-1",
      threadId,
      relativePath: "reports/q4.docx",
      page: 2,
    });

    const screen = await render(<ConnectedDocxPreview />);
    try {
      await vi.waitFor(() => {
        expect(mocks.docxMounts).toBe(1);
        expect(mocks.docxRenders.at(-1)).toMatchObject({
          refreshRevision: 0,
          targetPage: 2,
        });
      });
      const firstRequestId = mocks.docxRenders.at(-1)!.navigationRequestId!;

      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "docx-nav-2",
          threadId,
          relativePath: "reports/q4.docx",
          refresh: true,
        });
      });
      await vi.waitFor(() => {
        expect(mocks.docxRenders.at(-1)?.refreshRevision).toBe(1);
      });
      expect(mocks.docxRenders.at(-1)?.targetPage).toBeUndefined();
      expect(mocks.docxRenders.at(-1)!.navigationRequestId!).toBeGreaterThan(firstRequestId);
      expect(mocks.docxMounts).toBe(1);
      expect(mocks.docxUnmounts).toBe(0);

      const secondRequestId = mocks.docxRenders.at(-1)!.navigationRequestId!;
      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "docx-nav-3",
          threadId,
          relativePath: "reports/q4.docx",
          page: 3,
          refresh: true,
        });
      });
      await vi.waitFor(() => {
        expect(mocks.docxRenders.at(-1)).toMatchObject({
          refreshRevision: 2,
          targetPage: 3,
        });
      });
      expect(mocks.docxRenders.at(-1)!.navigationRequestId!).toBeGreaterThan(secondRequestId);
      expect(mocks.docxMounts).toBe(1);
      expect(mocks.docxUnmounts).toBe(0);
    } finally {
      mocks.surfaceMode = "code";
      mocks.serverConfig = null;
      mocks.assetUrlState = { _tag: "Loading" };
      mocks.fileReadError = null;
      await screen.unmount();
    }
  });
});
