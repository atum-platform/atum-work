// oxlint-disable t3code/no-mock-soup-in-tests -- Existing browser test stubs viewer dependencies to verify Work navigation.
import { useEffect } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type ProjectReadFileResult } from "@t3tools/contracts";
import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render } from "../../../test/render";
import { WORK_DOCS_STUDIO_FLAG } from "~/atum/studios/workStudioFlag";
import { useComposerDraftStore } from "~/composerDraftStore";
import { getWorkspaceFocusRequestVersion, requestWorkspaceFocus } from "~/lib/workspaceFocus";
import { buildSlideReviewComment } from "~/atum/workSlideReviewComment";
import {
  applyWorkPanelOpenRequest,
  readActivePanelContext,
  usePresentationSlideStore,
} from "~/atum/workPanel";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "~/atum/overrides/patchedRightPanelStore";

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
    | {
        readonly _tag: "Success";
        readonly url: string;
        readonly fileRevision?: string;
        readonly expiresAt?: number;
        readonly waiting?: boolean;
      },
  docxMounts: 0,
  docxUnmounts: 0,
  docxRenders: [] as Array<{
    readonly refreshRevision: number | undefined;
    readonly targetPage: number | undefined;
    readonly navigationRequestId: number | undefined;
  }>,
  slideScrollCalls: [] as number[],
  sheetShowCalls: [] as number[],
  presentationSlideCount: 4,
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
            hidden: { rows: [], columns: [] },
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
          hidden: { rows: [], columns: [] },
        };
      }
      if (method === "frame") {
        return null;
      }
      if (method === "open") {
        return Array.from({ length: mocks.presentationSlideCount }, () => ({
          width: 960,
          height: 540,
        }));
      }
      return { kind: "cancelled" };
    },
    failed: () => false,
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

vi.mock(import("~/atum/studios/WorkDocsStudio"), () => ({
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
    return <div data-testid="mock-work-docs-studio" />;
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

import { FilePreviewPanel } from "../../atum/overrides/patchedFilePreview";
import { Presentation, Spreadsheet } from "../../atum/overrides/patchedOffice";
import "~/atum/studios/WorkDocsStudio";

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

  it("keeps a deleted Work file in the panel until Close is chosen", async () => {
    const ref = scopeThreadRef(envId, ThreadId.make("thread-w1b-missing"));
    useRightPanelStore.getState().openFile(ref, "notes/memo.md");
    mocks.surfaceMode = "work";
    mocks.fileReadError = { failure: "operation_failed", operation: "realpath-target" };
    try {
      await using screen = await render(
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath="notes/memo.md"
          threadRef={ref}
          composerDraftTarget={ref}
          keybindings={[] as never}
          availableEditors={[]}
          openInShortcutEnabled={false}
          folderTrail={undefined}
          revealLine={null}
          revealRequestId={0}
          refreshRevision={0}
          onOpenFile={vi.fn()}
          onNavigateFolder={vi.fn()}
          onPendingChange={vi.fn()}
          selectedFilePending={false}
          workspaceMutationId={null}
        />,
      );
      await expect.element(screen.getByText("This file was moved or deleted")).toBeVisible();
      await expect.element(screen.getByRole("button", { name: "Find in Drive" })).toBeVisible();
      expect(readActivePanelContext(ref)?.activeFile?.relativePath).toBe("notes/memo.md");
      await screen.getByRole("button", { name: "Close", exact: true }).click();
      expect(readActivePanelContext(ref)?.activeFile).toBeUndefined();
    } finally {
      mocks.surfaceMode = "code";
      mocks.fileReadError = null;
    }
  });

  it("keeps WorkDocsStudio mounted across refresh and forwards page and refreshRevision props", async () => {
    localStorage.setItem(WORK_DOCS_STUDIO_FLAG, "true");
    using _flag = { [Symbol.dispose]: () => localStorage.removeItem(WORK_DOCS_STUDIO_FLAG) };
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
      await vi.waitFor(
        () => {
          expect(mocks.docxMounts).toBe(1);
          expect(mocks.docxRenders.at(-1)).toMatchObject({
            refreshRevision: 0,
            targetPage: 2,
          });
        },
        { timeout: 5_000 },
      );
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

  it("inserts a contextual slide reference and requests composer focus from Presentation quick-feedback button", async () => {
    const threadId = ThreadId.make("thread-slide-feedback");
    const ref = scopeThreadRef(envId, threadId);
    const relativePath = "decks/q4.pptx";
    const bytes = new ArrayBuffer(8);
    const onDetails = vi.fn();
    const onError = vi.fn();
    const onSlideFeedbackSpy = vi.fn();

    applyWorkPanelOpenRequest(ref, {
      requestId: "slide-fb-1",
      threadId,
      relativePath,
      slide: 3,
    });

    const screen = await render(
      <Presentation
        bytes={bytes}
        onDetails={onDetails}
        onError={onError}
        targetSlide={3}
        navigationRequestId={1}
        onSlideChange={(slide) => {
          usePresentationSlideStore
            .getState()
            .setPresentationSlide(ref, relativePath, slide.slideIndex, slide.slideCount);
        }}
        onSlideFeedback={(slide) => {
          onSlideFeedbackSpy(slide);
          usePresentationSlideStore
            .getState()
            .setPresentationSlide(ref, relativePath, slide.slideIndex, slide.slideCount);
          useComposerDraftStore.getState().addReviewComment(
            ref,
            buildSlideReviewComment({
              id: `slide-feedback:${relativePath}:${slide.slideIndex}`,
              filePath: relativePath,
              slideIndex: slide.slideIndex,
              slideCount: slide.slideCount,
            }),
          );
          requestWorkspaceFocus({ area: "composer" });
        }}
      />,
    );

    try {
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Slide 3 of 4");
      });
      const focusVersionBefore = getWorkspaceFocusRequestVersion();
      const button = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Ask about slide 3"]',
      );
      expect(button).not.toBeNull();
      await act(async () => {
        button!.click();
      });

      expect(onSlideFeedbackSpy).toHaveBeenCalledWith({ slideIndex: 3, slideCount: 4 });
      expect(getWorkspaceFocusRequestVersion()).toBeGreaterThan(focusVersionBefore);
      const draft = useComposerDraftStore.getState().getComposerDraft(ref);
      expect(draft?.reviewComments).toEqual([
        expect.objectContaining({
          filePath: relativePath,
          rangeLabel: "Slide 3",
          sectionTitle: "Slide feedback",
        }),
      ]);
      expect(draft?.prompt).toContain("[q4.pptx Slide 3](t3-context://v1/review-comment/");
      expect(readActivePanelContext(ref)?.activeFile).toMatchObject({
        relativePath,
        slideIndex: 3,
        slideCount: 4,
      });
    } finally {
      await screen.unmount();
    }
  });

  it("syncs HTML deck slide state to ActivePanelContext and navigates via atum-deck-goto on open and updates", async () => {
    mocks.surfaceMode = "work";
    const html = buildWorkHtmlDeckScaffold({
      title: "Q4 HTML Deck",
      slides: [{ title: "Slide One" }, { title: "Slide Two" }, { title: "Slide Three" }],
    });
    const blobUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    mocks.assetUrlState = {
      _tag: "Success",
      url: blobUrl,
      expiresAt: 4_102_444_800_000,
      waiting: false,
    };

    const threadId = ThreadId.make("thread-html-deck-sync");
    const ref = scopeThreadRef(envId, threadId);
    const relativePath = "decks/q4-deck.html";

    function ConnectedHtmlDeckPreview() {
      const surface = useRightPanelStore((state) => {
        const panel = selectThreadRightPanelState(state.byThreadKey, ref);
        return panel.surfaces.find((entry) => entry.id === `file:${relativePath}`);
      });
      return (
        <div className="flex h-96 w-128 flex-col">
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
        </div>
      );
    }

    applyWorkPanelOpenRequest(ref, {
      requestId: "html-deck-open-1",
      threadId,
      relativePath,
      slide: 2,
    });

    const screen = await render(<ConnectedHtmlDeckPreview />);
    try {
      await vi.waitFor(() => {
        expect(readActivePanelContext(ref)?.activeFile).toMatchObject({
          relativePath,
          slideIndex: 2,
          slideCount: 3,
        });
      });

      // Navigate while already open -> sends atum-deck-goto(3) and receives atum-deck-slide(3, 3).
      await act(async () => {
        applyWorkPanelOpenRequest(ref, {
          requestId: "html-deck-open-2",
          threadId,
          relativePath,
          slide: 3,
        });
      });

      await vi.waitFor(() => {
        expect(readActivePanelContext(ref)?.activeFile).toMatchObject({
          relativePath,
          slideIndex: 3,
          slideCount: 3,
        });
      });

      // Spoofed postMessage from another source (not the iframe) must be ignored.
      const delivered = new Promise<void>((resolve) =>
        window.addEventListener("message", () => resolve(), { once: true }),
      );
      window.postMessage({ type: "atum-deck-slide", slideIndex: 1, slideCount: 3 }, "*");
      await delivered;
      expect(readActivePanelContext(ref)?.activeFile?.slideIndex).toBe(3);
    } finally {
      mocks.surfaceMode = "code";
      mocks.assetUrlState = { _tag: "Loading" };
      URL.revokeObjectURL(blobUrl);
      await screen.unmount();
    }
  });

  it("restores saved slide 7 in Presentation BEFORE first report (never emitting slide 1) and lets pending reveal win", async () => {
    expect(usePresentationSlideStore.persist.hasHydrated()).toBe(true);
    mocks.slideScrollCalls.length = 0;
    mocks.presentationSlideCount = 10;

    const threadId = ThreadId.make("thread-pptx-hydrate-order");
    const ref = scopeThreadRef(envId, threadId);
    const relativePath = "decks/saved-q4.pptx";
    usePresentationSlideStore.getState().setPresentationSlide(ref, relativePath, 7, 10);

    const bytes = new ArrayBuffer(8);
    const onDetails = vi.fn();
    const onError = vi.fn();
    const onSlideChange = vi.fn();

    const savedSlide =
      usePresentationSlideStore.getState().byFileKey[`${envId}:${threadId}:${relativePath}`]
        ?.slideIndex;
    expect(savedSlide).toBe(7);

    const screen = await render(
      <Presentation
        bytes={bytes}
        onDetails={onDetails}
        onError={onError}
        initialSlide={savedSlide}
        onSlideChange={(slide) => {
          onSlideChange(slide);
          usePresentationSlideStore
            .getState()
            .setPresentationSlide(ref, relativePath, slide.slideIndex, slide.slideCount);
        }}
      />,
    );
    try {
      await vi.waitFor(() => {
        expect(screen.container.textContent).toContain("Slide 7 of 10");
      });
      // First and only report MUST be slide 7; slide 1 is never emitted.
      expect(onSlideChange.mock.calls.map(([slide]) => slide)).toEqual([
        { slideIndex: 7, slideCount: 10 },
      ]);
      expect(mocks.slideScrollCalls).toContain(6);
    } finally {
      await screen.unmount();
    }

    // A pending reveal target that arrives with the open MUST win over saved slide 7 (and still never emit slide 1).
    mocks.slideScrollCalls.length = 0;
    const revealOnSlideChange = vi.fn();
    const revealScreen = await render(
      <Presentation
        bytes={bytes}
        onDetails={onDetails}
        onError={onError}
        initialSlide={7}
        targetSlide={3}
        navigationRequestId={1}
        onSlideChange={revealOnSlideChange}
      />,
    );
    try {
      await vi.waitFor(() => {
        expect(revealScreen.container.textContent).toContain("Slide 3 of 10");
      });
      expect(revealOnSlideChange.mock.calls.map(([slide]) => slide)).toEqual([
        { slideIndex: 3, slideCount: 10 },
      ]);
      expect(mocks.slideScrollCalls).toContain(2);
    } finally {
      mocks.presentationSlideCount = 4;
      await revealScreen.unmount();
    }
  });

  it("restores saved slide 7 in an HTML deck via FilePreviewPanel without ever emitting slide 1", async () => {
    expect(usePresentationSlideStore.persist.hasHydrated()).toBe(true);
    mocks.surfaceMode = "work";
    const html = buildWorkHtmlDeckScaffold({
      title: "Saved HTML Deck",
      slides: Array.from({ length: 10 }, (_, idx) => ({ title: `Slide ${idx + 1}` })),
    });
    const blobUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    mocks.assetUrlState = {
      _tag: "Success",
      url: blobUrl,
      expiresAt: 4_102_444_800_000,
      waiting: false,
    };

    const threadId = ThreadId.make("thread-html-hydrate-order");
    const ref = scopeThreadRef(envId, threadId);
    const relativePath = "decks/saved-html-deck.html";
    useRightPanelStore.getState().openFile(ref, relativePath);
    usePresentationSlideStore.getState().setPresentationSlide(ref, relativePath, 7, 10);

    const reportedSlides: number[] = [];
    const origSetSlide = usePresentationSlideStore.getState().setPresentationSlide;
    const setSlideSpy = vi
      .spyOn(usePresentationSlideStore.getState(), "setPresentationSlide")
      .mockImplementation((targetRef, path, slideIndex, slideCount) => {
        if (path === relativePath) reportedSlides.push(slideIndex);
        return origSetSlide(targetRef, path, slideIndex, slideCount);
      });

    const screen = await render(
      <div className="flex h-96 w-128 flex-col">
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath={relativePath}
          threadRef={ref}
          composerDraftTarget={ref}
          keybindings={[] as never}
          availableEditors={[]}
          openInShortcutEnabled={false}
          revealLine={null}
          revealRequestId={0}
          revealTarget={undefined}
          refreshRevision={0}
          onOpenFile={vi.fn()}
          onNavigateFolder={vi.fn()}
          folderTrail={undefined}
          onPendingChange={vi.fn()}
          selectedFilePending={false}
          workspaceMutationId={null}
        />
      </div>,
    );
    try {
      await vi.waitFor(() => {
        expect(reportedSlides).toContain(7);
      });
      expect(reportedSlides).not.toContain(1);
      expect(readActivePanelContext(ref)?.activeFile).toMatchObject({
        relativePath,
        slideIndex: 7,
        slideCount: 10,
      });
    } finally {
      setSlideSpy.mockRestore();
      mocks.surfaceMode = "code";
      mocks.assetUrlState = { _tag: "Loading" };
      URL.revokeObjectURL(blobUrl);
      await screen.unmount();
    }
  });
});
