import { useEffect } from "react";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, RunId, ThreadId, type ProjectReadFileResult } from "@t3tools/contracts";
import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import { describe, expect, it, vi } from "vite-plus/test";
import { act, render } from "../../test/render";
import { DraftId, useComposerDraftStore } from "~/composerDraftStore";
import { getWorkspaceFocusRequestVersion } from "~/lib/workspaceFocus";
import { useRightPanelStore } from "~/rightPanelStore";
import {
  composerExtras,
  filePreviewRenderer,
  filterPanelSurfaces,
  panelSurfaceFilter,
  sidebarRowFilter,
  threadViewStateSync,
  timelineRowRenderer,
} from "./seams";
import { setWorkDocsStudioFlagForTests } from "./studios/workDocsStudioFlag";
import { setWorkSheetsStudioFlagForTests } from "./studios/workSheetsStudioFlag";
import { setWorkSlidesStudioFlagForTests } from "./studios/workSlidesStudioFlag";
import { setWorkDesignStudioFlagForTests } from "./design-studio/workDesignStudioFlag";
import {
  readActivePanelContext,
  usePresentationSlideStore,
  type WorkFileRevealTarget,
} from "./workPanel";

const mocks = vi.hoisted(() => ({
  refreshProjectFile: vi.fn(),
  previewResource: vi.fn(),
  fileData: {
    relativePath: "notes/memo.md",
    contents: "# Draft v1\n",
    byteLength: 11,
    truncated: false,
  } as ProjectReadFileResult,
  fileReadError: null as unknown,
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
  docsStudioMounts: 0,
  sheetsStudioMounts: 0,
  slidesStudioMounts: 0,
  designStudioMounts: 0,
  slideScrollCalls: [] as number[],
  presentationSlideCount: 4,
}));

const stableRefreshAssetUrl = vi.fn(async () =>
  mocks.assetUrlState._tag === "Success" ? mocks.assetUrlState.url : null,
);

vi.mock(import("../components/files/office/worker-rpc"), async (original) => ({
  ...(await original()),
  createWorkerClient: () => ({
    call: async (method: string) => {
      if (method === "frame") return null;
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

vi.mock(import("../components/files/office/OfficePages"), () => ({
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

vi.mock(import("../components/files/OfficeFilePreview"), async () => {
  const { default: Presentation } = await import("../components/files/office/Presentation");
  return {
    OfficeFilePreview: (props: {
      readonly kind: string;
      readonly revealTarget?: WorkFileRevealTarget | undefined;
      readonly revealRequestId?: number | undefined;
      readonly initialSlide?: number | undefined;
      readonly onSlideChange?: (slide: {
        readonly slideIndex: number;
        readonly slideCount: number;
      }) => void;
      readonly onSlideFeedback?: (slide: {
        readonly slideIndex: number;
        readonly slideCount: number;
      }) => void;
    }) => {
      if (props.kind === "pptx") {
        return (
          <Presentation
            bytes={new ArrayBuffer(8)}
            onDetails={() => undefined}
            onError={() => undefined}
            initialSlide={props.initialSlide}
            targetSlide={props.revealTarget?.slide}
            navigationRequestId={props.revealRequestId}
            {...(props.onSlideChange === undefined ? {} : { onSlideChange: props.onSlideChange })}
            {...(props.onSlideFeedback === undefined
              ? {}
              : { onSlideFeedback: props.onSlideFeedback })}
          />
        );
      }
      return <div data-testid={`mock-readonly-office-${props.kind}`} />;
    },
  };
});

vi.mock(import("../components/files/projectFilesQueryState"), async (original) => ({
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

vi.mock(import("../components/files/WorkDocxEditor"), () => ({
  default: () => {
    useEffect(() => {
      mocks.docxMounts += 1;
    }, []);
    return <div data-testid="mock-work-docx-editor" />;
  },
}));

vi.mock(import("./studios/WorkDocsStudio"), () => ({
  default: () => {
    useEffect(() => {
      mocks.docsStudioMounts += 1;
    }, []);
    return <div data-testid="mock-work-docs-studio" />;
  },
}));

vi.mock(import("./studios/WorkSheetsStudio"), () => ({
  default: () => {
    useEffect(() => {
      mocks.sheetsStudioMounts += 1;
    }, []);
    return <div data-testid="mock-work-sheets-studio" />;
  },
}));

vi.mock(import("./studios/WorkSlidesStudio"), () => ({
  default: () => {
    useEffect(() => {
      mocks.slidesStudioMounts += 1;
    }, []);
    return <div data-testid="mock-work-slides-studio" />;
  },
}));

vi.mock(import("./design-studio/WorkDesignStudio"), () => ({
  default: () => {
    useEffect(() => {
      mocks.designStudioMounts += 1;
    }, []);
    return <div data-testid="mock-work-design-studio" />;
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
  usePrimaryEnvironmentId: () => EnvironmentId.make("env-code-parity"),
}));
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => stableRefreshAssetUrl,
  useAssetUrlState: (_environmentId, resource) => {
    mocks.previewResource(resource);
    return mocks.assetUrlState as never;
  },
}));
vi.mock(import("../components/files/ReadOnlySourcePreview"), () => ({
  default: ({ text }: { text: string }) => <pre data-testid="source-preview">{text}</pre>,
}));

import FilePreviewPanel from "../components/files/FilePreviewPanel";

const envId = EnvironmentId.make("env-code-parity");

describe.runIf(import.meta.env.VITE_ATUM_WORK_BUILD === "1")(
  "S-4 Code-mode parity in Atum Work build",
  () => {
    it("keeps all 6 S-1 seams at Code-mode identity defaults under VITE_ATUM_WORK_BUILD=1", () => {
      expect(import.meta.env.VITE_ATUM_WORK_BUILD).toBe("1");
      const ref = scopeThreadRef(envId, ThreadId.make("thread-seams-code"));
      expect(
        filePreviewRenderer(
          {
            environmentId: envId,
            resource: {
              _tag: "workspace-file",
              threadId: ref.threadId,
              path: "/workspace/Memo.docx",
            },
            cwd: "/workspace",
            relativePath: "Memo.docx",
            revision: "rev-1",
            fallback: null,
          },
          "code",
        ),
      ).toBeNull();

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
      expect(composerExtras("code")).toBeNull();
      expect(sidebarRowFilter("code")).toBeNull();
      expect(
        timelineRowRenderer(
          {
            kind: "changed-files",
            runId: RunId.make("run-1"),
            files: [{ path: "Memo.docx", kind: "modified", additions: 1, deletions: 0 }],
            totalCount: 1,
            hasGroups: false,
            onOpen: vi.fn(),
          },
          "code",
        ),
      ).toBeNull();
      expect(
        timelineRowRenderer(
          {
            kind: "work-toggle-label",
            summary: "Edited files",
            hiddenCount: 3,
            formatLabel: (summary, count) => `${summary} · ${count}`,
          },
          "code",
        ),
      ).toBeNull();
      expect(timelineRowRenderer({ kind: "work-approval", approval: "node" }, "code")).toBeNull();
      expect(threadViewStateSync(ref, "code")).toBeNull();
    });

    it("keeps WorkspaceDocumentPreview free of Work slide restoration, persistence, Ask about slide, and DOCX editor in Code mode", async () => {
      mocks.surfaceMode = "code";
      mocks.serverConfig = {
        environment: { capabilities: { binaryFileWrites: true } },
      };
      mocks.slideScrollCalls.length = 0;
      mocks.presentationSlideCount = 4;
      mocks.docxMounts = 0;
      // A writable .pptx stays on upstream's read-only presentation viewer in Code mode, even
      // with the Work Slides studio switched on: zero studio mounts.
      setWorkSlidesStudioFlagForTests(true);
      mocks.slidesStudioMounts = 0;

      const threadId = ThreadId.make("thread-code-mode-pptx");
      const ref = scopeThreadRef(envId, threadId);
      const relativePath = "decks/code-parity.pptx";
      // Pre-seed a saved slide to prove Code mode does NOT restore it.
      usePresentationSlideStore.getState().setPresentationSlide(ref, relativePath, 3, 4);
      const setSlideSpy = vi.spyOn(usePresentationSlideStore.getState(), "setPresentationSlide");
      setSlideSpy.mockClear();

      mocks.assetUrlState = {
        _tag: "Success",
        url: "blob:code-parity-pptx",
        fileRevision: "rev-1",
      };
      mocks.fileReadError = { failure: "binary_file", relativePath };

      const screen = await render(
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
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(screen.container.textContent).toContain("Slide 1 of 4");
        });
        // No restoration to slide 3, no persistence write, and no "Ask about slide" button.
        expect(screen.container.textContent).not.toContain("Slide 3 of 4");
        expect(mocks.slideScrollCalls).not.toContain(2);
        expect(setSlideSpy).not.toHaveBeenCalled();
        expect(screen.container.querySelector('button[aria-label^="Ask about slide"]')).toBeNull();
        expect(
          screen.container.querySelector('[data-testid="mock-work-slides-studio"]'),
        ).toBeNull();
        expect(mocks.slidesStudioMounts).toBe(0);
      } finally {
        setWorkSlidesStudioFlagForTests(undefined);
        setSlideSpy.mockRestore();
        await screen.unmount();
      }

      // Verify writable .docx also stays on read-only fallback in Code mode (filePreviewRenderer
      // returns null), even with the Work Docs studio switched on.
      setWorkDocsStudioFlagForTests(true);
      mocks.docsStudioMounts = 0;
      const docxPath = "reports/code-parity.docx";
      mocks.fileReadError = { failure: "binary_file", relativePath: docxPath };
      mocks.assetUrlState = {
        _tag: "Success",
        url: "blob:code-parity-docx",
        fileRevision: "rev-1",
      };
      const docxScreen = await render(
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath={docxPath}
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
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(
            docxScreen.container.querySelector('[data-testid="mock-readonly-office-docx"]'),
          ).not.toBeNull();
        });
        expect(
          docxScreen.container.querySelector('[data-testid="mock-work-docx-editor"]'),
        ).toBeNull();
        expect(mocks.docxMounts).toBe(0);
        expect(
          docxScreen.container.querySelector('[data-testid="mock-work-docs-studio"]'),
        ).toBeNull();
        expect(mocks.docsStudioMounts).toBe(0);
      } finally {
        setWorkDocsStudioFlagForTests(undefined);
        mocks.assetUrlState = { _tag: "Loading" };
        mocks.fileReadError = null;
        await docxScreen.unmount();
      }

      // A writable .xlsx stays on upstream's read-only spreadsheet viewer in Code mode, even with
      // the Work Sheets studio switched on: zero studio mounts.
      setWorkSheetsStudioFlagForTests(true);
      mocks.sheetsStudioMounts = 0;
      const xlsxPath = "reports/code-parity.xlsx";
      mocks.fileReadError = { failure: "binary_file", relativePath: xlsxPath };
      mocks.assetUrlState = {
        _tag: "Success",
        url: "blob:code-parity-xlsx",
        fileRevision: "rev-1",
      };
      const xlsxScreen = await render(
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath={xlsxPath}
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
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(
            xlsxScreen.container.querySelector('[data-testid="mock-readonly-office-xlsx"]'),
          ).not.toBeNull();
        });
        expect(
          xlsxScreen.container.querySelector('[data-testid="mock-work-sheets-studio"]'),
        ).toBeNull();
        expect(mocks.sheetsStudioMounts).toBe(0);
      } finally {
        setWorkSheetsStudioFlagForTests(undefined);
        mocks.serverConfig = null;
        mocks.assetUrlState = { _tag: "Loading" };
        mocks.fileReadError = null;
        await xlsxScreen.unmount();
      }
    });

    it("keeps an .html page on upstream's preview in Code mode with the Work design studio on", async () => {
      // Plan 6.3 G-7: the design studio mounts only in Work mode; Code mode is untouched.
      mocks.serverConfig = { environment: { capabilities: { binaryFileWrites: true } } };
      const html = "<!doctype html><html><body><h1>Code parity page</h1></body></html>";
      mocks.fileData = {
        relativePath: "site/code-parity.html",
        contents: html,
        byteLength: html.length,
        truncated: false,
      } as ProjectReadFileResult;
      mocks.fileReadError = null;
      mocks.assetUrlState = {
        _tag: "Success",
        url: URL.createObjectURL(new Blob([html], { type: "text/html" })),
        expiresAt: 4_102_444_800_000,
        waiting: false,
      };
      setWorkDesignStudioFlagForTests(true);
      const threadId = ThreadId.make("thread-code-mode-design");
      const ref = scopeThreadRef(envId, threadId);
      const panel = () => (
        <FilePreviewPanel
          environmentId={envId}
          cwd="/workspace"
          projectName="demo"
          relativePath="site/code-parity.html"
          threadRef={ref}
          composerDraftTarget={DraftId.make("draft-design")}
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
      );
      try {
        for (const mode of ["code", "work"] as const) {
          mocks.surfaceMode = mode;
          mocks.designStudioMounts = 0;
          mocks.previewResource.mockClear();
          const screen = await render(panel());
          try {
            if (mode === "code") {
              await vi.waitFor(() => {
                expect(screen.container.querySelector("iframe")).not.toBeNull();
              });
              expect(
                screen.container.querySelector('[data-testid="mock-work-design-studio"]'),
              ).toBeNull();
              expect(mocks.designStudioMounts).toBe(0);
            } else {
              // The same panel in Work mode does reach the studio through the seam.
              await vi.waitFor(() => expect(mocks.designStudioMounts).toBe(1));
            }
            expect(mocks.previewResource).toHaveBeenCalledWith({
              _tag: "draft-workspace-file",
              cwd: "/workspace",
              path: mode === "work" ? "site/code-parity.html" : "/workspace/site/code-parity.html",
            });
          } finally {
            await screen.unmount();
          }
        }
      } finally {
        setWorkDesignStudioFlagForTests(undefined);
        mocks.surfaceMode = "code";
        mocks.assetUrlState = { _tag: "Loading" };
      }
    });

    it("keeps WorkspaceBrowserPreview HTML decks free of Work slide restoration and persistence in Code mode", async () => {
      mocks.surfaceMode = "code";
      const html = buildWorkHtmlDeckScaffold({
        title: "Code Mode HTML Deck",
        slides: [{ title: "Slide One" }, { title: "Slide Two" }, { title: "Slide Three" }],
      });
      const blobUrl = URL.createObjectURL(new Blob([html], { type: "text/html" }));
      mocks.assetUrlState = {
        _tag: "Success",
        url: blobUrl,
        expiresAt: 4_102_444_800_000,
        waiting: false,
      };
      mocks.fileReadError = null;

      const threadId = ThreadId.make("thread-code-mode-html-deck");
      const ref = scopeThreadRef(envId, threadId);
      const relativePath = "decks/code-mode-deck.html";
      useRightPanelStore.getState().openFile(ref, relativePath);
      usePresentationSlideStore.getState().setPresentationSlide(ref, relativePath, 3, 3);
      const setSlideSpy = vi.spyOn(usePresentationSlideStore.getState(), "setPresentationSlide");
      setSlideSpy.mockClear();

      const deckSlideMessages: Array<{ readonly slideIndex: number; readonly slideCount: number }> =
        [];
      const onMessage = (event: MessageEvent) => {
        if (event.data && typeof event.data === "object" && event.data.type === "atum-deck-slide") {
          deckSlideMessages.push({
            slideIndex: Number(event.data.slideIndex),
            slideCount: Number(event.data.slideCount),
          });
        }
      };
      window.addEventListener("message", onMessage);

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
          expect(screen.container.querySelector("iframe")).not.toBeNull();
          expect(deckSlideMessages.length).toBeGreaterThan(0);
        });
        // Deck starts at slide 1 (saved slide 3 is NOT restored in Code mode) and is NOT persisted.
        expect(deckSlideMessages[0]).toEqual({ slideIndex: 1, slideCount: 3 });
        expect(setSlideSpy).not.toHaveBeenCalled();
      } finally {
        window.removeEventListener("message", onMessage);
        setSlideSpy.mockRestore();
        mocks.assetUrlState = { _tag: "Loading" };
        URL.revokeObjectURL(blobUrl);
        await screen.unmount();
      }
    });

    it("preserves slide restoration and Ask about slide in the Work viewer with Slides disabled", async () => {
      setWorkSlidesStudioFlagForTests(false);
      using _flag = { [Symbol.dispose]: () => setWorkSlidesStudioFlagForTests(undefined) };
      mocks.surfaceMode = "work";
      mocks.slideScrollCalls.length = 0;
      mocks.presentationSlideCount = 4;

      const threadId = ThreadId.make("thread-work-mode-pptx");
      const ref = scopeThreadRef(envId, threadId);
      const relativePath = "decks/work-parity.pptx";
      useRightPanelStore.getState().openFile(ref, relativePath);
      usePresentationSlideStore.getState().setPresentationSlide(ref, relativePath, 3, 4);

      const reportedSlides: number[] = [];
      const origSetSlide = usePresentationSlideStore.getState().setPresentationSlide;
      const setSlideSpy = vi
        .spyOn(usePresentationSlideStore.getState(), "setPresentationSlide")
        .mockImplementation((targetRef, path, slideIndex, slideCount) => {
          if (path === relativePath) reportedSlides.push(slideIndex);
          return origSetSlide(targetRef, path, slideIndex, slideCount);
        });

      mocks.assetUrlState = {
        _tag: "Success",
        url: "blob:work-parity-pptx",
        fileRevision: "rev-1",
      };
      mocks.fileReadError = { failure: "binary_file", relativePath };

      const screen = await render(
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
        />,
      );
      try {
        await vi.waitFor(() => {
          expect(screen.container.textContent).toContain("Slide 3 of 4");
        });
        expect(reportedSlides).toContain(3);
        expect(reportedSlides).not.toContain(1);
        expect(mocks.slideScrollCalls).toContain(2);

        const focusVersionBefore = getWorkspaceFocusRequestVersion();
        const askButton = screen.container.querySelector<HTMLButtonElement>(
          'button[aria-label="Ask about slide 3"]',
        );
        expect(askButton).not.toBeNull();
        await act(async () => {
          askButton!.click();
        });

        expect(getWorkspaceFocusRequestVersion()).toBeGreaterThan(focusVersionBefore);
        const draft = useComposerDraftStore.getState().getComposerDraft(ref);
        expect(draft?.reviewComments).toEqual([
          expect.objectContaining({
            filePath: relativePath,
            rangeLabel: "Slide 3",
            sectionTitle: "Slide feedback",
          }),
        ]);
        expect(readActivePanelContext(ref)?.activeFile).toMatchObject({
          relativePath,
          slideIndex: 3,
          slideCount: 4,
        });
      } finally {
        setSlideSpy.mockRestore();
        mocks.surfaceMode = "code";
        mocks.assetUrlState = { _tag: "Loading" };
        mocks.fileReadError = null;
        await screen.unmount();
      }
    });
  },
);
