import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import { useClosedViewStore } from "../closedViewStore";
import {
  hostRightPanel,
  migratePersistedRightPanelState,
  RIGHT_PANEL_STORAGE_VERSION,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "../rightPanelStore";
import {
  applyWorkPanelOpenRequest,
  migratePersistedPresentationSlideState,
  PRESENTATION_SLIDE_MAX_ENTRIES,
  PRESENTATION_SLIDE_STORAGE_KEY,
  presentationSlideKey,
  readActivePanelContext,
  resetAppliedWorkPanelRequestsForTests,
  selectPresentationSlide,
  usePresentationSlideStore,
} from "./workPanel";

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
});
