import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type ThreadWorkspaceState,
  type WorkPanelReportInput,
  type WorkPanelReportResult,
} from "@t3tools/contracts";
import JSZip from "jszip";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useClosedViewStore } from "../closedViewStore";
import {
  hostRightPanel,
  migratePersistedRightPanelState,
  RIGHT_PANEL_STORAGE_VERSION,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./overrides/patchedRightPanelStore";
import { extractDocumentTitleFromOoxmlBytes, extractDocumentTitleFromText } from "./documentTitle";
import {
  applyWorkPanelOpenRequest,
  applyWorkPanelRenamed,
  createThreadViewStateSyncController,
  extractWorkPanelViewState,
  getWorkEditorMountKey,
  isWorkPanelHydrated,
  migratePersistedPresentationSlideState,
  PRESENTATION_SLIDE_MAX_ENTRIES,
  PRESENTATION_SLIDE_STORAGE_KEY,
  presentationSlideKey,
  readActivePanelContext,
  resetAppliedWorkPanelRequestsForTests,
  selectPresentationSlide,
  selectWorkFileViewState,
  usePresentationSlideStore,
  useWorkFileViewStore,
  type ThreadViewStateServerSnapshot,
  type ThreadViewStateSyncTransport,
} from "./workPanel";
import {
  buildWorkHtmlHighlightMessage,
  formatWorkHighlightLabel,
  parseA1CellRange,
} from "./workHighlight";

const refA = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-A"));
const refB = scopeThreadRef("env-1" as EnvironmentId, ThreadId.make("thread-B"));

async function reloadRightPanelStore(): Promise<void> {
  const { storage, name } = useRightPanelStore.persist.getOptions();
  const persisted = await storage!.getItem(name!);
  useRightPanelStore.setState(useRightPanelStore.getInitialState());
  if (persisted !== null) {
    await storage!.setItem(name!, persisted);
  }
  await useRightPanelStore.persist.rehydrate();
}

beforeEach(() => {
  resetAppliedWorkPanelRequestsForTests();
  useClosedViewStore.setState({ entries: [] });
  usePresentationSlideStore.setState({ byFileKey: {} });
  useWorkFileViewStore.setState({ byFileKey: {}, hydratedThreads: {} });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
});

describe("workPanel (S-2)", () => {
  it("reads active right-panel file context with non-persisted live slide tracking", () => {
    const store = useRightPanelStore.getState();
    const slideStore = usePresentationSlideStore.getState();
    expect(readActivePanelContext(refA)).toBeUndefined();

    store.openFile(refA, "decks/investor-pitch.pptx");
    store.openFile(refA, "budget.xlsx");
    store.activateSurface(refA, "file:decks/investor-pitch.pptx");

    const { storage } = useRightPanelStore.persist.getOptions();
    const setItemSpy = vi.spyOn(storage!, "setItem");
    const slideListener = vi.fn();
    const rightPanelListener = vi.fn();
    const unsubSlide = usePresentationSlideStore.subscribe(slideListener);
    const unsubRightPanel = useRightPanelStore.subscribe(rightPanelListener);
    try {
      slideStore.setPresentationSlide(refA, "decks/investor-pitch.pptx", 4, 15);
      slideStore.setPresentationSlide(refA, "decks/investor-pitch.pptx", 4, 15);
      expect(slideListener).toHaveBeenCalledTimes(1);
      expect(rightPanelListener).not.toHaveBeenCalled();
      expect(setItemSpy).not.toHaveBeenCalled();
    } finally {
      unsubSlide();
      unsubRightPanel();
      setItemSpy.mockRestore();
    }

    expect(readActivePanelContext(refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:decks/investor-pitch.pptx",
      activeFile: {
        relativePath: "decks/investor-pitch.pptx",
        slideIndex: 4,
        slideCount: 15,
      },
      openFilePaths: ["decks/investor-pitch.pptx", "budget.xlsx"],
    });

    const unhost = hostRightPanel(refB, refA);
    expect(readActivePanelContext(refB)).toEqual(readActivePanelContext(refA));
    unhost();

    slideStore.clearPresentationSlide(refA, "decks/investor-pitch.pptx");
    expect(readActivePanelContext(refA)?.activeFile).toEqual({
      relativePath: "decks/investor-pitch.pptx",
    });

    slideStore.setPresentationSlide(refA, "decks/investor-pitch.pptx", 7, 15);
    store.removeThread(refA);
    expect(readActivePanelContext(refA)).toBeUndefined();
    expect(usePresentationSlideStore.getState().byFileKey).toEqual({});
  });

  it("applies server->client Work panel open requests with slide, page, sheet, line, refresh, and deduplication", () => {
    const first = applyWorkPanelOpenRequest(refA, {
      requestId: "req-1",
      threadId: refA.threadId,
      relativePath: "decks/q4-review.pptx",
      slide: 3,
      refresh: true,
    });
    expect(first).toBe(true);
    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-1",
        threadId: refA.threadId,
        relativePath: "decks/q4-review.pptx",
        slide: 5,
      }),
    ).toBe(false);

    const stateAfterFirst = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    );
    expect(stateAfterFirst.isOpen).toBe(true);
    expect(stateAfterFirst.activeSurfaceId).toBe("file:decks/q4-review.pptx");
    const slideSurface = stateAfterFirst.surfaces.find((s) => s.id === "file:decks/q4-review.pptx");
    expect(slideSurface).toMatchObject({
      kind: "file",
      relativePath: "decks/q4-review.pptx",
      revealRequestId: 1,
      revealTarget: { slide: 3 },
      refreshRevision: 1,
    });
    expect(readActivePanelContext(refA)).toEqual({
      isOpen: true,
      activeSurfaceId: "file:decks/q4-review.pptx",
      activeFile: {
        relativePath: "decks/q4-review.pptx",
        slideIndex: 3,
        slideCount: 3,
      },
      openFilePaths: ["decks/q4-review.pptx"],
    });

    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-1b",
        threadId: refA.threadId,
        relativePath: "decks/q4-review.pptx",
        slide: 2,
      }),
    ).toBe(true);
    const updatedSlideSurface = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:decks/q4-review.pptx");
    expect(updatedSlideSurface).toMatchObject({
      revealRequestId: 2,
      revealTarget: { slide: 2 },
      refreshRevision: 1,
    });

    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-2",
        threadId: refA.threadId,
        relativePath: "models/budget.xlsx",
        sheet: "Q4 Forecast",
      }),
    ).toBe(true);
    expect(readActivePanelContext(refA)?.activeFile).toEqual({
      relativePath: "models/budget.xlsx",
      sheetName: "Q4 Forecast",
    });

    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-3",
        threadId: refA.threadId,
        relativePath: "notes/memo.md",
        line: 42,
        page: 2,
      }),
    ).toBe(true);
    const notesSurface = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:notes/memo.md");
    expect(notesSurface).toMatchObject({
      kind: "file",
      relativePath: "notes/memo.md",
      revealLine: 42,
      revealRequestId: 1,
      revealTarget: { page: 2 },
    });

    const revisionBefore = useRightPanelStore.getState().getUserActionRevision(refA);
    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-4",
        threadId: refA.threadId,
        relativePath: "notes/memo.md",
        refresh: true,
      }),
    ).toBe(true);
    const refreshedSurface = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:notes/memo.md");
    expect(refreshedSurface).toMatchObject({
      revealRequestId: 2,
      revealLine: null,
      refreshRevision: 1,
    });
    expect(useRightPanelStore.getState().getUserActionRevision(refA)).toBe(revisionBefore);
  });

  it("persists presentation slide state under t3code:presentation-slide-state:v1 with synchronous hydration and LRU 200 cap", async () => {
    expect(usePresentationSlideStore.persist.getOptions().name).toBe(
      PRESENTATION_SLIDE_STORAGE_KEY,
    );
    expect(PRESENTATION_SLIDE_STORAGE_KEY).toBe("t3code:presentation-slide-state:v1");
    expect(usePresentationSlideStore.persist.hasHydrated()).toBe(true);

    const slideStore = usePresentationSlideStore.getState();
    slideStore.setPresentationSlide(refA, "decks/investor-pitch.pptx", 7, 15);

    const { storage, name } = usePresentationSlideStore.persist.getOptions();
    const persisted = await storage!.getItem(name!);
    expect(persisted).not.toBeNull();
    usePresentationSlideStore.setState(usePresentationSlideStore.getInitialState());
    await storage!.setItem(name!, persisted!);
    await usePresentationSlideStore.persist.rehydrate();

    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        refA,
        "decks/investor-pitch.pptx",
      ),
    ).toEqual({ slideIndex: 7, slideCount: 15 });

    usePresentationSlideStore.setState({ byFileKey: {} });
    for (let i = 1; i <= 200; i += 1) {
      slideStore.setPresentationSlide(refA, `decks/deck-${i}.pptx`, 2, 10);
    }
    slideStore.setPresentationSlide(refA, "decks/deck-1.pptx", 5, 10);
    for (let i = 201; i <= 205; i += 1) {
      slideStore.setPresentationSlide(refA, `decks/deck-${i}.pptx`, 3, 10);
    }
    const keys = Object.keys(usePresentationSlideStore.getState().byFileKey);
    expect(keys.length).toBe(PRESENTATION_SLIDE_MAX_ENTRIES);
    expect(
      usePresentationSlideStore.getState().byFileKey[
        presentationSlideKey(refA, "decks/deck-1.pptx")
      ],
    ).toEqual({
      slideIndex: 5,
      slideCount: 10,
    });
    expect(
      usePresentationSlideStore.getState().byFileKey[
        presentationSlideKey(refA, "decks/deck-2.pptx")
      ],
    ).toBeUndefined();
    expect(
      usePresentationSlideStore.getState().byFileKey[
        presentationSlideKey(refA, "decks/deck-6.pptx")
      ],
    ).toBeUndefined();
    expect(
      usePresentationSlideStore.getState().byFileKey[
        presentationSlideKey(refA, "decks/deck-7.pptx")
      ],
    ).toEqual({
      slideIndex: 2,
      slideCount: 10,
    });
  });

  it("validates and caps persisted presentation slide state on migration", () => {
    const raw: Record<string, unknown> = {
      "malformed-key": { slideIndex: 1, slideCount: 5 },
      [presentationSlideKey(refA, "zero.pptx")]: { slideIndex: 0, slideCount: 5 },
      [presentationSlideKey(refA, "overflow.pptx")]: { slideIndex: 8, slideCount: 5 },
      [presentationSlideKey(refA, "float.pptx")]: { slideIndex: 1.5, slideCount: 5 },
      [presentationSlideKey(refA, "valid.pptx")]: { slideIndex: 4, slideCount: 12 },
    };
    const migrated = migratePersistedPresentationSlideState({ byFileKey: raw });
    expect(migrated.byFileKey).toEqual({
      [presentationSlideKey(refA, "valid.pptx")]: { slideIndex: 4, slideCount: 12 },
    });
  });

  it("strips revealTarget from persisted file tabs on reload and migration (RC6)", async () => {
    applyWorkPanelOpenRequest(refA, {
      requestId: "rc6-req-1",
      threadId: refA.threadId,
      relativePath: "decks/q4-review.pptx",
      slide: 3,
    });
    const beforeReload = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:decks/q4-review.pptx");
    expect(beforeReload?.kind === "file" ? beforeReload.revealTarget : undefined).toEqual({
      slide: 3,
    });

    await reloadRightPanelStore();

    const afterReload = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:decks/q4-review.pptx");
    expect(afterReload?.kind).toBe("file");
    expect(afterReload?.kind === "file" ? afterReload.revealTarget : undefined).toBeUndefined();
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        refA,
        "decks/q4-review.pptx",
      ),
    ).toEqual({ slideIndex: 3, slideCount: 3 });
  });

  it("migrates existing v16 persisted records on hydration to strip stale revealTarget so saved slide 7 wins", async () => {
    expect(RIGHT_PANEL_STORAGE_VERSION).toBe(17);

    usePresentationSlideStore.getState().setPresentationSlide(refA, "decks/q4-review.pptx", 7, 12);
    const { storage, name } = useRightPanelStore.persist.getOptions();
    const rawV16 = {
      version: 16,
      state: {
        byThreadKey: {
          "env-1:thread-A": {
            isOpen: true,
            activeSurfaceId: "file:decks/q4-review.pptx",
            surfaces: [
              {
                id: "file:decks/q4-review.pptx",
                kind: "file",
                relativePath: "decks/q4-review.pptx",
                revealLine: null,
                revealRequestId: 1,
                revealTarget: { slide: 2 },
              },
            ],
          },
        },
        threadPanelVisibilityByThreadKey: {},
      },
    };
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    await storage!.setItem(name!, rawV16 as never);
    await useRightPanelStore.persist.rehydrate();

    const surface = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      refA,
    ).surfaces.find((s) => s.id === "file:decks/q4-review.pptx");
    expect(surface?.kind).toBe("file");
    expect(surface?.kind === "file" ? surface.revealTarget : undefined).toBeUndefined();
    expect(readActivePanelContext(refA)?.activeFile).toEqual({
      relativePath: "decks/q4-review.pptx",
      slideIndex: 7,
      slideCount: 12,
    });
  });

  it("drops malformed thread rows and file surfaces missing string id or relativePath on migration", () => {
    const migrated = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:corrupt-null": null,
        "env-1:corrupt-primitive": "bad",
        "env-1:corrupt-array": [],
        "env-1:corrupt-no-surfaces": { isOpen: true },
        "env-1:thread-A": {
          isOpen: true,
          activeSurfaceId: "file:valid.pptx",
          surfaces: [
            { kind: "file", relativePath: "no-id.pptx", revealLine: null, revealRequestId: 0 },
            { id: "file:no-path.pptx", kind: "file", revealLine: null, revealRequestId: 0 },
            {
              id: "bad-prefix:x.pptx",
              kind: "file",
              relativePath: "x.pptx",
              revealLine: null,
              revealRequestId: 0,
            },
            {
              id: "file:valid.pptx",
              kind: "file",
              relativePath: "valid.pptx",
              revealLine: null,
              revealRequestId: 1,
            },
          ],
        },
      },
    });
    expect(Object.keys(migrated.byThreadKey)).toEqual(["env-1:thread-A"]);
    expect(migrated.byThreadKey["env-1:thread-A"]?.surfaces.map((s) => s.id)).toEqual([
      "file:valid.pptx",
    ]);

    const emptyVsInvalid = migratePersistedRightPanelState({
      byThreadKey: {
        "env-1:only-invalid": {
          isOpen: true,
          activeSurfaceId: "file:broken.pptx",
          surfaces: [
            {
              id: "file:broken.pptx",
              kind: "file",
              relativePath: null,
              revealLine: null,
              revealRequestId: 1,
            },
          ],
        },
        "env-1:intentionally-empty": {
          isOpen: false,
          activeSurfaceId: null,
          surfaces: [],
        },
      },
    });
    expect(Object.keys(emptyVsInvalid.byThreadKey)).toEqual(["env-1:intentionally-empty"]);
    expect(emptyVsInvalid.byThreadKey["env-1:intentionally-empty"]).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
  });

  it("hydrates from newer server state without emitting a premature slide-1 report", async () => {
    vi.useFakeTimers();
    try {
      let emitServer: ((snapshot: ThreadViewStateServerSnapshot) => void) | null = null;
      const reported: WorkPanelReportInput[] = [];
      const transport: ThreadViewStateSyncTransport = {
        subscribeServerState: (_ref, listener) => {
          emitServer = listener;
          return () => {
            emitServer = null;
          };
        },
        report: async (_envId, input): Promise<WorkPanelReportResult> => {
          reported.push(input);
          return { revision: input.baseRevision + 1 };
        },
      };

      const controller = createThreadViewStateSyncController(refA, transport, {
        windowId: "win-hydrate",
        debounceMs: 500,
      });

      // Before hydration completes, thread is marked unhydrated and any slide-1 noise is NOT reported.
      expect(controller.isHydrated()).toBe(false);
      expect(isWorkPanelHydrated(refA)).toBe(false);
      usePresentationSlideStore.getState().setPresentationSlide(refA, "decks/pitch.pptx", 1, 12);
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reported).toHaveLength(0);

      // Server snapshot arrives at revision 3 with slide 7 saved.
      const serverState: ThreadWorkspaceState = {
        version: 1,
        revision: 3,
        panel: {
          isOpen: true,
          maximized: false,
          widthPx: 620,
          activeSurfaceId: "file:decks/pitch.pptx",
          surfaces: [
            {
              id: "file:decks/pitch.pptx",
              kind: "file",
              relativePath: "decks/pitch.pptx",
              documentTitle: "Q4 Investor Pitch",
            },
          ],
        },
        files: {
          "decks/pitch.pptx": {
            slide: 7,
            slideCount: 12,
            zoom: 1.2,
            documentTitle: "Q4 Investor Pitch",
          },
        },
        userEdits: [],
        journalAckedSeq: 0,
      };
      emitServer!({ workPanelState: serverState, streamLive: true });

      expect(controller.isHydrated()).toBe(true);
      expect(isWorkPanelHydrated(refA)).toBe(true);
      expect(controller.getLastRevision()).toBe(3);
      expect(
        selectPresentationSlide(
          usePresentationSlideStore.getState().byFileKey,
          refA,
          "decks/pitch.pptx",
        ),
      ).toEqual({ slideIndex: 7, slideCount: 12 });
      expect(
        selectWorkFileViewState(
          useWorkFileViewStore.getState().byFileKey,
          refA,
          "decks/pitch.pptx",
        ),
      ).toMatchObject({ slide: 7, slideCount: 12, zoom: 1.2, documentTitle: "Q4 Investor Pitch" });
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)
          .activeSurfaceId,
      ).toBe("file:decks/pitch.pptx");

      // Hydration itself must NOT echo a loopback report.
      await vi.advanceTimersByTimeAsync(1_000);
      expect(reported).toHaveLength(0);

      // Subsequent user slide navigation IS debounced by 500 ms and sent with baseRevision=3.
      usePresentationSlideStore.getState().setPresentationSlide(refA, "decks/pitch.pptx", 9, 12);
      await vi.advanceTimersByTimeAsync(499);
      expect(reported).toHaveLength(0);
      await vi.advanceTimersByTimeAsync(2);
      expect(reported).toHaveLength(1);
      expect(reported[0]).toMatchObject({
        threadId: refA.threadId,
        windowId: "win-hydrate",
        baseRevision: 3,
        patch: {
          files: {
            "decks/pitch.pptx": {
              slide: 9,
            },
          },
        },
      });
      expect(controller.getLastRevision()).toBe(4);
      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("rebases local changes and retries cleanly on stale CAS mismatch and flushes immediately on pagehide", async () => {
    vi.useFakeTimers();
    try {
      let emitServer: ((snapshot: ThreadViewStateServerSnapshot) => void) | null = null;
      const reported: WorkPanelReportInput[] = [];
      let callCount = 0;

      const transport: ThreadViewStateSyncTransport = {
        subscribeServerState: (_ref, listener) => {
          emitServer = listener;
          return () => {
            emitServer = null;
          };
        },
        report: async (_envId, input): Promise<WorkPanelReportResult> => {
          reported.push(input);
          callCount += 1;
          if (callCount === 1) {
            // Simulate concurrent update from Window B advancing server to revision 2.
            return {
              stale: true,
              revision: 2,
              state: {
                version: 1,
                revision: 2,
                panel: {
                  isOpen: true,
                  maximized: false,
                  activeSurfaceId: "file:models/budget.xlsx",
                  surfaces: [
                    { id: "file:decks/pitch.pptx", kind: "file", relativePath: "decks/pitch.pptx" },
                    {
                      id: "file:models/budget.xlsx",
                      kind: "file",
                      relativePath: "models/budget.xlsx",
                    },
                  ],
                },
                files: {
                  "decks/pitch.pptx": { slide: 2, slideCount: 10 },
                  "models/budget.xlsx": { sheet: "Forecast" },
                },
                userEdits: [],
                journalAckedSeq: 0,
              },
            };
          }
          return { revision: input.baseRevision + 1 };
        },
      };

      const controller = createThreadViewStateSyncController(refA, transport, {
        windowId: "win-A",
        debounceMs: 500,
      });

      // Hydrate at revision 1 with pitch.pptx open.
      emitServer!({
        workPanelState: {
          version: 1,
          revision: 1,
          panel: {
            isOpen: true,
            maximized: false,
            activeSurfaceId: "file:decks/pitch.pptx",
            surfaces: [
              { id: "file:decks/pitch.pptx", kind: "file", relativePath: "decks/pitch.pptx" },
            ],
          },
          files: { "decks/pitch.pptx": { slide: 2, slideCount: 10 } },
          userEdits: [],
          journalAckedSeq: 0,
        },
        streamLive: true,
      });

      // Window A opens notes.md and moves pitch.pptx to slide 6.
      useRightPanelStore.getState().openFile(refA, "notes.md");
      usePresentationSlideStore.getState().setPresentationSlide(refA, "decks/pitch.pptx", 6, 10);

      // Flush immediately via pagehide (before 500 ms debounce fires!).
      if (typeof window !== "undefined") {
        window.dispatchEvent(new Event("pagehide"));
        await Promise.resolve();
        await Promise.resolve();
      } else {
        await controller.flush();
      }

      // First attempt hit stale CAS (baseRevision=1, seq=1); controller rebased and retried (baseRevision=2, seq=2).
      expect(reported).toHaveLength(2);
      expect(reported[0]?.baseRevision).toBe(1);
      expect(reported[0]?.seq).toBeGreaterThan(0);
      expect(reported[1]?.baseRevision).toBe(2);
      expect(reported[1]?.seq).toBe(reported[0]!.seq + 1);
      // Both Window B's budget.xlsx AND Window A's notes.md survive the rebase!
      const rebasedIds = reported[1]?.patch.panel?.surfaces.map((s) => s.id) ?? [];
      expect(rebasedIds).toContain("file:decks/pitch.pptx");
      expect(rebasedIds).toContain("file:models/budget.xlsx");
      expect(rebasedIds).toContain("file:notes.md");
      expect(reported[1]?.patch.files?.["decks/pitch.pptx"]?.slide).toBe(6);
      expect(controller.getLastRevision()).toBe(3);

      // Live update from another window preserves Window A's own activeSurfaceId and selection.
      useWorkFileViewStore
        .getState()
        .updateFileView(refA, "notes.md", { selection: "Paragraph 2" });
      emitServer!({
        workPanelState: {
          version: 1,
          revision: 4,
          panel: {
            isOpen: true,
            maximized: false,
            activeSurfaceId: "file:models/budget.xlsx",
            surfaces: [
              { id: "file:decks/pitch.pptx", kind: "file", relativePath: "decks/pitch.pptx" },
              { id: "file:models/budget.xlsx", kind: "file", relativePath: "models/budget.xlsx" },
              { id: "file:notes.md", kind: "file", relativePath: "notes.md" },
            ],
          },
          files: {
            "decks/pitch.pptx": { slide: 8, slideCount: 10 },
            "models/budget.xlsx": { sheet: "Summary" },
            "notes.md": { page: 1 },
          },
          userEdits: [],
          journalAckedSeq: 0,
        },
        streamLive: true,
      });
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)
          .activeSurfaceId,
      ).toBe("file:notes.md");
      expect(
        selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, refA, "notes.md")
          ?.selection,
      ).toBe("Paragraph 2");
      expect(
        selectPresentationSlide(
          usePresentationSlideStore.getState().byFileKey,
          refA,
          "decks/pitch.pptx",
        ),
      ).toEqual({ slideIndex: 8, slideCount: 10 });

      controller.dispose();
    } finally {
      vi.useRealTimers();
    }
  });

  it("seeds W1a files, flushes on detach, and never reuses a sequence on the same socket", async () => {
    useRightPanelStore.getState().openFile(refA, "deck.pptx");
    useRightPanelStore.getState().setMaximized(refA, true);
    usePresentationSlideStore.getState().setPresentationSlide(refA, "deck.pptx", 7, 12);
    const reports: WorkPanelReportInput[] = [];
    const transport: ThreadViewStateSyncTransport = {
      subscribeServerState: (_ref, listener) => {
        listener({ streamLive: true });
        return () => {};
      },
      report: async (_, input) => {
        reports.push(input);
        return { revision: 1 };
      },
    };
    const first = createThreadViewStateSyncController(refA, transport);
    await first.flush();
    expect(reports[0]?.patch.panel?.maximized).toBe(true);
    expect(reports[0]?.patch.files?.["deck.pptx"]?.slide).toBe(7);
    first.dispose();
    const next = createThreadViewStateSyncController(refA, transport);
    usePresentationSlideStore.getState().setPresentationSlide(refA, "deck.pptx", 9, 12);
    next.dispose();
    expect(reports[1]?.seq).toBeGreaterThan(reports[0]!.seq);
    expect(reports[1]?.patch.files?.["deck.pptx"]?.slide).toBe(9);
  });

  it("rebases pending edits across broadcasts, stale responses and newer in-flight changes", async () => {
    const initial: ThreadWorkspaceState = {
      version: 1,
      revision: 1,
      panel: {
        isOpen: true,
        maximized: false,
        activeSurfaceId: "file:deck.pptx",
        surfaces: [
          { kind: "file", id: "file:deck.pptx", relativePath: "deck.pptx" },
          { kind: "file", id: "file:closed.md", relativePath: "closed.md" },
        ],
      },
      files: { "deck.pptx": { slide: 7, slideCount: 10, zoom: 1 } },
      userEdits: [],
      journalAckedSeq: 0,
    };
    const remote = {
      ...initial,
      revision: 2,
      panel: { ...initial.panel, maximized: true, surfaces: initial.panel.surfaces.slice(0, 1) },
      files: { "deck.pptx": { slide: 8, slideCount: 10, zoom: 1 } },
    };
    let emit!: (value: ThreadViewStateServerSnapshot) => void;
    const reports: WorkPanelReportInput[] = [];
    const pending = Promise.withResolvers<WorkPanelReportResult>();
    const controller = createThreadViewStateSyncController(refA, {
      subscribeServerState: (_, listener) => {
        emit = listener;
        listener({ streamLive: true, workPanelState: initial });
        return () => {};
      },
      report: async (_, input) => {
        reports.push(input);
        return reports.length === 1 ? pending.promise : { revision: input.baseRevision + 1 };
      },
    });
    useRightPanelStore.getState().openFile(refA, "notes.md");
    useWorkFileViewStore.getState().updateFileView(refA, "deck.pptx", { zoom: 2 });
    emit({ streamLive: true, workPanelState: remote });
    const flushing = controller.flush();
    expect(reports[0]?.patch.files?.["deck.pptx"]).toEqual({ zoom: 2 });
    expect(reports[0]?.patch.panel?.surfaces.map((item) => item.id)).toEqual([
      "file:deck.pptx",
      "file:notes.md",
    ]);
    expect(reports[0]?.patch.panel?.maximized).toBe(true);
    useWorkFileViewStore.getState().updateFileView(refA, "deck.pptx", { zoom: 3 });
    emit({
      streamLive: true,
      workPanelState: {
        ...remote,
        revision: 4,
        files: { "deck.pptx": { slide: 9, slideCount: 10, zoom: 1 } },
      },
    });
    pending.resolve({ stale: true, revision: 3, state: { ...remote, revision: 3 } });
    await flushing;
    expect(reports[1]?.baseRevision).toBe(4);
    expect(reports[1]?.patch.files?.["deck.pptx"]).toEqual({ zoom: 3 });
    expect(
      selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, refA, "deck.pptx"),
    ).toMatchObject({ zoom: 3, slide: 9 });
    const openDeck = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA)
      .surfaces[0];
    expect(openDeck).toMatchObject({ kind: "file", revealTarget: { slide: 9 } });
    expect(controller.getLastRevision()).toBe(5);
    controller.dispose();
  });

  it("reuses the envelope on lost replies and bounds retries under repeated contention", async () => {
    const reports: WorkPanelReportInput[] = [];
    const controller = createThreadViewStateSyncController(refA, {
      subscribeServerState: (_, listener) => {
        listener({ streamLive: true });
        return () => {};
      },
      report: async (_, input) => {
        reports.push(input);
        if (reports.length === 1) return null;
        const revision = input.baseRevision + 1;
        return {
          stale: true,
          revision,
          state: {
            version: 1,
            revision,
            panel: { isOpen: false, maximized: false, activeSurfaceId: null, surfaces: [] },
            files: {},
            userEdits: [],
            journalAckedSeq: 0,
          },
        };
      },
    });
    useRightPanelStore.getState().openFile(refA, "notes.md");
    await controller.flush();
    expect(reports).toHaveLength(5);
    expect(reports[1]).toEqual(reports[0]);
    controller.dispose();
  });

  it("drains in-flight changes after detach without overwriting a reopened tab", async () => {
    const pending = Promise.withResolvers<WorkPanelReportResult>();
    const reports: WorkPanelReportInput[] = [];
    const controller = createThreadViewStateSyncController(refA, {
      subscribeServerState: (_, listener) => {
        listener({ streamLive: true });
        return () => {};
      },
      report: async (_, input) => {
        reports.push(input);
        return reports.length === 1 ? pending.promise : { revision: input.baseRevision + 1 };
      },
    });
    useRightPanelStore.getState().openFile(refA, "deck.pptx");
    const saving = controller.flush();
    usePresentationSlideStore.getState().setPresentationSlide(refA, "deck.pptx", 7, 10);
    controller.dispose();
    useRightPanelStore.getState().openFile(refA, "reopened.md");
    pending.resolve({
      stale: true,
      revision: 1,
      state: {
        version: 1,
        revision: 1,
        panel: { isOpen: false, maximized: false, activeSurfaceId: null, surfaces: [] },
        files: {},
        userEdits: [],
        journalAckedSeq: 0,
      },
    });
    await saving;
    expect(reports[1]?.patch.panel?.surfaces.map((surface) => surface.id)).toEqual([
      "file:deck.pptx",
    ]);
    expect(reports[1]?.patch.files?.["deck.pptx"]?.slide).toBe(7);
    expect(readActivePanelContext(refA)?.activeSurfaceId).toBe("file:reopened.md");
    expect(readActivePanelContext(refA)?.windowId).toBeUndefined();
  });

  it("strips Code-only surfaces (diff, terminal, pull-request, issue) from Work panel snapshots", () => {
    useRightPanelStore.getState().open(refA, "diff");
    useRightPanelStore.getState().openFile(refA, "Memo.docx");
    const extracted = extractWorkPanelViewState(refA);
    expect(extracted.surfaces.map((s) => s.kind)).toEqual(["file"]);
    expect(extracted.activeSurfaceId).toBe("file:Memo.docx");
  });

  it("extracts document titles from HTML, Markdown, SVG, and OOXML bytes on the client", async () => {
    expect(extractDocumentTitleFromText("notes.md", "# Q4 Operating Plan\nBody")).toBe(
      "Q4 Operating Plan",
    );
    expect(
      extractDocumentTitleFromText(
        "deck.html",
        "<html><head><title>Launch Deck</title></head></html>",
      ),
    ).toBe("Launch Deck");
    expect(
      extractDocumentTitleFromText("diagram.svg", "<svg><title>System Map</title></svg>"),
    ).toBe("System Map");

    expect(extractDocumentTitleFromText("deck.html", "<title>Plan&#99999999;</title>")).toBe(
      "Plan",
    );
    expect(await extractDocumentTitleFromOoxmlBytes("bad.docx", new Uint8Array(5))).toBeNull();
    const huge = new JSZip();
    huge.file("docProps/core.xml", "<dc:title>Too big</dc:title>" + "x".repeat(2 * 1024 * 1024));
    expect(
      await extractDocumentTitleFromOoxmlBytes(
        "large.docx",
        await huge.generateAsync({ type: "uint8array", compression: "DEFLATE" }),
      ),
    ).toBeNull();

    const zip = new JSZip();
    zip.file(
      "docProps/core.xml",
      `<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>Q4 Board Deck</dc:title></cp:coreProperties>`,
    );
    const bytes = await zip.generateAsync({ type: "uint8array" });
    expect(await extractDocumentTitleFromOoxmlBytes("Deck.pptx", bytes)).toBe("Q4 Board Deck");
  });

  it("keeps an active file explorer mounted during a background open", () => {
    useRightPanelStore.getState().open(refA, "files");
    applyWorkPanelOpenRequest(refA, {
      requestId: "background-from-files",
      threadId: refA.threadId,
      relativePath: "Budget.xlsx",
      activate: false,
    });
    const panel = extractWorkPanelViewState(refA);
    expect(panel.activeSurfaceId).toBe("files");
    expect(panel.surfaces.map((surface) => surface.id)).toEqual(["files", "file:Budget.xlsx"]);
  });

  it("rebinds before a rename revision hydrates the panel and moves pending edits with it", async () => {
    const from = "Untitled.docx";
    const to = "Project Brief.docx";
    const state = (path: string, revision: number): ThreadWorkspaceState => ({
      version: 1,
      revision,
      files: {},
      userEdits: [],
      journalAckedSeq: 0,
      panel: {
        isOpen: true,
        maximized: false,
        activeSurfaceId: `file:${path}`,
        surfaces: [{ kind: "file", id: `file:${path}`, relativePath: path }],
      },
    });
    let emit!: (snapshot: ThreadViewStateServerSnapshot) => void;
    const reports: WorkPanelReportInput[] = [];
    const controller = createThreadViewStateSyncController(refA, {
      subscribeServerState: (_, listener) => {
        emit = listener;
        listener({ streamLive: true, workPanelState: state(from, 1) });
        return () => {};
      },
      report: async (_, input) => {
        reports.push(input);
        return { revision: input.baseRevision + 1 };
      },
    });
    const key = getWorkEditorMountKey(refA, from);
    useWorkFileViewStore.getState().updateFileView(refA, from, { dirty: true });
    const renamed = { from, to, threadId: refA.threadId, revision: 2 };
    emit({ streamLive: true, workPanelState: { ...state(to, 2), renamed } });
    expect(getWorkEditorMountKey(refA, to)).toBe(key);
    expect(getWorkEditorMountKey(refA, from)).not.toBe(key);
    expect(applyWorkPanelRenamed(refA, renamed)).toBe(false);
    await controller.flush();
    expect(reports[0]?.patch.files).toEqual({ [to]: { dirty: true } });
    controller.dispose();
  });

  it("opens tabs in the background when activate: false and preserves highlight targets (W2b)", () => {
    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-w2b-active",
        threadId: refA.threadId,
        relativePath: "Q4 Brief.docx",
      }),
    ).toBe(true);
    expect(
      applyWorkPanelOpenRequest(refA, {
        requestId: "req-w2b-bg",
        threadId: refA.threadId,
        relativePath: "Q4 Forecast.xlsx",
        activate: false,
        highlight: { kind: "cellRange", range: "Revenue!B2:D5" },
      }),
    ).toBe(true);

    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.activeSurfaceId).toBe("file:Q4 Brief.docx");
    expect(panel.surfaces.map((s) => s.id)).toEqual([
      "file:Q4 Brief.docx",
      "file:Q4 Forecast.xlsx",
    ]);
    const bgSurface = panel.surfaces.find((s) => s.id === "file:Q4 Forecast.xlsx");
    expect(bgSurface).toMatchObject({
      kind: "file",
      relativePath: "Q4 Forecast.xlsx",
      revealTarget: {
        sheet: "Revenue",
        highlight: { kind: "cellRange", range: "Revenue!B2:D5" },
      },
    });
    expect(parseA1CellRange("Revenue!$B$2:$D$5")).toEqual({
      sheet: "Revenue",
      start: { row: 1, col: 1 },
      end: { row: 4, col: 3 },
    });
    expect(
      buildWorkHtmlHighlightMessage({ kind: "htmlElement", selector: "#kpi-card", text: "ARR" }),
    ).toEqual({
      type: "atum-work-highlight",
      selector: "#kpi-card",
      text: "ARR",
    });
    expect(formatWorkHighlightLabel({ kind: "slideShape", slide: 2, shapeId: "title-1" })).toBe(
      "Slide 2 · title-1",
    );
  });

  it("re-binds tab, view state, slide position, and React mount key atomically on work-panel-renamed (W2b)", () => {
    useRightPanelStore.getState().openFile(refA, "Deck.pptx");
    usePresentationSlideStore.getState().setPresentationSlide(refA, "Deck.pptx", 4, 9);
    useWorkFileViewStore.getState().updateFileView(refA, "Deck.pptx", {
      dirty: true,
      baseSha256: "a".repeat(64),
      selection: "Slide 4",
    });
    const mountKeyBefore = getWorkEditorMountKey(refA, "Deck.pptx");

    expect(
      applyWorkPanelRenamed(refA, {
        threadId: refA.threadId,
        from: "Deck.pptx",
        to: "Q4 Investor Pitch.pptx",
        revision: 3,
      }),
    ).toBe(true);
    // Deduplicates repeated delivery of the same rename event.
    expect(
      applyWorkPanelRenamed(refA, {
        threadId: refA.threadId,
        from: "Deck.pptx",
        to: "Q4 Investor Pitch.pptx",
        revision: 3,
      }),
    ).toBe(false);

    const mountKeyAfter = getWorkEditorMountKey(refA, "Q4 Investor Pitch.pptx");
    expect(mountKeyAfter).toBe(mountKeyBefore);

    const panel = selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, refA);
    expect(panel.activeSurfaceId).toBe("file:Q4 Investor Pitch.pptx");
    expect(panel.surfaces.map((s) => s.id)).toEqual(["file:Q4 Investor Pitch.pptx"]);
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        refA,
        "Q4 Investor Pitch.pptx",
      ),
    ).toEqual({ slideIndex: 4, slideCount: 9 });
    expect(
      selectWorkFileViewState(
        useWorkFileViewStore.getState().byFileKey,
        refA,
        "Q4 Investor Pitch.pptx",
      ),
    ).toMatchObject({
      dirty: true,
      baseSha256: "a".repeat(64),
      selection: "Slide 4",
    });
  });
});
