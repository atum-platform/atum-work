import { scopeThreadRef, scopedThreadKey } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AtomRegistry } from "effect/reactivity";
import { afterEach, beforeEach, describe, expect, it, vi } from "vite-plus/test";

import {
  RIGHT_PANEL_STORAGE_KEY,
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./overrides/patchedRightPanelStore";
import {
  PRESENTATION_SLIDE_MAX_ENTRIES,
  PRESENTATION_SLIDE_STORAGE_KEY,
  presentationSlideKey,
  selectPresentationSlide,
  usePresentationSlideStore,
} from "./workPanel";
import {
  WORK_VIEW_STATE_IMPORT_PENDING_KEY,
  WORK_VIEW_STATE_MAX_CANDIDATE_BYTES,
  importWorkViewState,
  isLoopbackWorkOrigin,
  runWorkViewStateImport,
  startWorkViewStateImport,
  type WorkViewStateImportPayload,
} from "./viewStateImport";

const envId = EnvironmentId.make("env-home-a");
const otherEnvId = EnvironmentId.make("env-other-b");

const thread1 = scopeThreadRef(envId, ThreadId.make("thread-1"));
const thread2 = scopeThreadRef(envId, ThreadId.make("thread-2"));
const thread3 = scopeThreadRef(envId, ThreadId.make("thread-3"));
const thread4 = scopeThreadRef(envId, ThreadId.make("thread-4"));
const otherEnvThread = scopeThreadRef(otherEnvId, ThreadId.make("thread-foreign"));

function persistedPanelJson(
  byThreadKey: Record<string, unknown>,
  threadPanelVisibilityByThreadKey: Record<string, unknown> = {},
): string {
  return JSON.stringify({
    version: 16,
    state: {
      byThreadKey,
      threadPanelVisibilityByThreadKey,
    },
  });
}

function persistedSlidesJson(byFileKey: Record<string, unknown>): string {
  return JSON.stringify({
    version: 1,
    state: { byFileKey },
  });
}

function fileTab(relativePath: string, extra: Record<string, unknown> = {}) {
  return {
    id: `file:${relativePath}`,
    kind: "file",
    relativePath,
    revealLine: null,
    revealRequestId: 1,
    ...extra,
  };
}

describe("viewStateImport (W1a Step 4)", () => {
  beforeEach(() => {
    useRightPanelStore.setState({
      byThreadKey: {},
      pendingMaximizeThreadKey: null,
      threadPanelVisibilityByThreadKey: {},
      userActionRevisionByThreadKey: {},
      closeRevisionByThreadKey: {},
    });
    usePresentationSlideStore.setState({ byFileKey: {} });
    if (typeof window !== "undefined") {
      window.localStorage.removeItem(RIGHT_PANEL_STORAGE_KEY);
      window.localStorage.removeItem(PRESENTATION_SLIDE_STORAGE_KEY);
      window.localStorage.removeItem(WORK_VIEW_STATE_IMPORT_PENDING_KEY);
    }
  });

  afterEach(() => {
    vi.restoreAllMocks();
  });

  it("validates loopback Work origins matching Desktop's view-state contract", () => {
    expect(isLoopbackWorkOrigin("http://127.0.0.1:54300")).toBe(true);
    expect(isLoopbackWorkOrigin("http://127.0.0.1:1")).toBe(true);
    expect(isLoopbackWorkOrigin("http://127.0.0.1:65535")).toBe(true);
    expect(isLoopbackWorkOrigin("http://127.0.0.1:0")).toBe(false);
    expect(isLoopbackWorkOrigin("http://127.0.0.1:65536")).toBe(false);
    expect(isLoopbackWorkOrigin("https://127.0.0.1:54300")).toBe(false);
    expect(isLoopbackWorkOrigin("http://localhost:54300")).toBe(false);
    expect(isLoopbackWorkOrigin("http://127.0.0.1:54300/")).toBe(false);
  });

  it("recovers per-thread tabs and slides newest-origin-first without overwriting current-origin threads", async () => {
    // Seed thread1 on the current origin — it MUST NOT be overwritten by any older origin.
    useRightPanelStore.getState().openFile(thread1, "current/live-doc.pptx");
    usePresentationSlideStore
      .getState()
      .setPresentationSlide(thread1, "current/live-doc.pptx", 9, 12);

    const key1 = scopedThreadKey(thread1);
    const key2 = scopedThreadKey(thread2);
    const key3 = scopedThreadKey(thread3);
    const key4 = scopedThreadKey(thread4);
    const foreignKey = scopedThreadKey(otherEnvThread);

    const payload: WorkViewStateImportPayload = {
      version: 1,
      candidates: [
        // Newest orphaned origin: knows thread1 (ignored — current wins) and thread2 (adopted!).
        {
          origin: "http://127.0.0.1:56420",
          lastModifiedMs: 4000,
          rightPanelState: persistedPanelJson({
            [key1]: {
              isOpen: true,
              activeSurfaceId: "file:stale.pptx",
              surfaces: [fileTab("stale.pptx")],
            },
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/q4.pptx",
              // Stale revealTarget must be stripped by migratePersistedRightPanelState (RC6).
              surfaces: [
                fileTab("decks/q4.pptx", { revealTarget: { slide: 2 } }),
                fileTab("notes.md"),
              ],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread1, "current/live-doc.pptx")]: {
              slideIndex: 1,
              slideCount: 12,
            },
            [presentationSlideKey(thread2, "decks/q4.pptx")]: { slideIndex: 7, slideCount: 14 },
          }),
        },
        // Mid origin: also knows thread2 (must NOT overwrite newer 56420!) and thread3 (adopted!).
        {
          origin: "http://127.0.0.1:54300",
          lastModifiedMs: 3000,
          rightPanelState: persistedPanelJson({
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/old-q4.pptx",
              surfaces: [fileTab("decks/old-q4.pptx")],
            },
            [key3]: {
              isOpen: true,
              activeSurfaceId: "file:decks/board.html",
              surfaces: [fileTab("decks/board.html")],
            },
            // Foreign server environment must be dropped.
            [foreignKey]: {
              isOpen: true,
              activeSurfaceId: "file:secret.pptx",
              surfaces: [fileTab("secret.pptx")],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread2, "decks/q4.pptx")]: { slideIndex: 3, slideCount: 14 },
            [presentationSlideKey(thread2, "decks/old-q4.pptx")]: { slideIndex: 2, slideCount: 5 },
            [presentationSlideKey(thread3, "decks/board.html")]: { slideIndex: 4, slideCount: 8 },
            [presentationSlideKey(otherEnvThread, "secret.pptx")]: { slideIndex: 2, slideCount: 6 },
          }),
        },
        // Oldest origin: knows thread4 only (adopted!).
        {
          origin: "http://127.0.0.1:50237",
          lastModifiedMs: 1000,
          rightPanelState: persistedPanelJson({
            [key4]: {
              isOpen: true,
              activeSurfaceId: "file:plan.md",
              surfaces: [fileTab("plan.md")],
            },
          }),
        },
      ],
    };

    const callOrder: string[] = [];
    const getViewStateImport = vi.fn(async () => {
      callOrder.push("get");
      return payload;
    });
    const confirmViewStateImport = vi.fn(async (origins: ReadonlyArray<string>) => {
      callOrder.push("confirm");
      // Stores must already hold the recovered state before confirmation runs.
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread2)
          .activeSurfaceId,
      ).toBe("file:decks/q4.pptx");
      expect(
        selectPresentationSlide(
          usePresentationSlideStore.getState().byFileKey,
          thread2,
          "decks/q4.pptx",
        ),
      ).toEqual({ slideIndex: 7, slideCount: 14 });
      return origins.length === 3;
    });

    const first = await runWorkViewStateImport({
      environmentId: envId,
      bridge: { getViewStateImport, confirmViewStateImport },
    });

    expect(callOrder).toEqual(["get", "confirm"]);
    expect(first?.importedOrigins).toEqual([
      "http://127.0.0.1:56420",
      "http://127.0.0.1:54300",
      "http://127.0.0.1:50237",
    ]);
    expect(confirmViewStateImport).toHaveBeenCalledWith([
      "http://127.0.0.1:56420",
      "http://127.0.0.1:54300",
      "http://127.0.0.1:50237",
    ]);

    // Thread 1 (current origin) is untouched.
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread1)
        .activeSurfaceId,
    ).toBe("file:current/live-doc.pptx");
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread1,
        "current/live-doc.pptx",
      ),
    ).toEqual({ slideIndex: 9, slideCount: 12 });

    // Thread 2 came from newest origin 56420, with revealTarget stripped (RC6).
    const thread2State = selectThreadRightPanelState(
      useRightPanelStore.getState().byThreadKey,
      thread2,
    );
    expect(thread2State.surfaces.map((s) => s.id)).toEqual(["file:decks/q4.pptx", "file:notes.md"]);
    const q4Surface = thread2State.surfaces[0];
    expect(q4Surface?.kind === "file" ? q4Surface.revealTarget : undefined).toBeUndefined();
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/q4.pptx",
      ),
    ).toEqual({ slideIndex: 7, slideCount: 14 });
    // Older origin's stale deck slide for thread2 was NOT imported because newer 56420 supplied thread2 slides.
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/old-q4.pptx",
      ),
    ).toBeUndefined();

    // Thread 3 and Thread 4 were recovered from 54300 and 50237.
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread3)
        .activeSurfaceId,
    ).toBe("file:decks/board.html");
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread3,
        "decks/board.html",
      ),
    ).toEqual({ slideIndex: 4, slideCount: 8 });
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread4)
        .activeSurfaceId,
    ).toBe("file:plan.md");

    // Foreign environment was dropped completely.
    expect(useRightPanelStore.getState().byThreadKey[foreignKey]).toBeUndefined();
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        otherEnvThread,
        "secret.pptx",
      ),
    ).toBeUndefined();

    // Strictly idempotent: running a second time (e.g. crash before marker write) changes nothing.
    const snapshotPanel = structuredClone(useRightPanelStore.getState().byThreadKey);
    const snapshotSlides = structuredClone(usePresentationSlideStore.getState().byFileKey);
    const second = importWorkViewState({ environmentId: envId, payload });
    expect(second.adoptedThreadKeys).toEqual([]);
    expect(second.adoptedSlideKeys).toEqual([]);
    expect(useRightPanelStore.getState().byThreadKey).toEqual(snapshotPanel);
    expect(usePresentationSlideStore.getState().byFileKey).toEqual(snapshotSlides);
  });

  it("skips malformed, oversized, non-loopback, and invalid slide candidates while importing valid ones", () => {
    const key2 = scopedThreadKey(thread2);
    const key3 = scopedThreadKey(thread3);
    const oversized = " ".repeat(WORK_VIEW_STATE_MAX_CANDIDATE_BYTES + 16);

    const result = importWorkViewState({
      environmentId: envId,
      payload: {
        version: 1,
        candidates: [
          {
            origin: "https://evil.example:54300",
            lastModifiedMs: 5000,
            rightPanelState: persistedPanelJson({
              [key2]: {
                isOpen: true,
                activeSurfaceId: "file:evil.md",
                surfaces: [fileTab("evil.md")],
              },
            }),
          },
          {
            origin: "http://127.0.0.1:54301",
            lastModifiedMs: 4000,
            rightPanelState: "{not valid json",
            presentationSlideState: "[1,2,3]",
          },
          {
            origin: "http://127.0.0.1:54302",
            lastModifiedMs: 3000,
            rightPanelState: oversized,
            presentationSlideState: persistedSlidesJson({
              [presentationSlideKey(thread2, "bad-zero.pptx")]: { slideIndex: 0, slideCount: 5 },
              [presentationSlideKey(thread2, "bad-overflow.pptx")]: {
                slideIndex: 9,
                slideCount: 5,
              },
              [presentationSlideKey(thread2, "bad-float.pptx")]: { slideIndex: 1.5, slideCount: 5 },
              "not-a-scoped-key": { slideIndex: 1, slideCount: 5 },
              [presentationSlideKey(thread2, "good.pptx")]: { slideIndex: 5, slideCount: 10 },
            }),
          },
          {
            origin: "http://127.0.0.1:54303",
            lastModifiedMs: 2000,
            rightPanelState: persistedPanelJson({
              [key3]: {
                isOpen: true,
                activeSurfaceId: "file:good.pptx",
                surfaces: [fileTab("good.pptx")],
              },
            }),
          },
        ],
      },
    });

    expect(result.importedOrigins).toEqual(["http://127.0.0.1:54302", "http://127.0.0.1:54303"]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread3)
        .activeSurfaceId,
    ).toBe("file:good.pptx");
    expect(usePresentationSlideStore.getState().byFileKey).toEqual({
      [presentationSlideKey(thread2, "good.pptx")]: { slideIndex: 5, slideCount: 10 },
    });
  });

  it("treats each thread atomically across both stores: current-origin slide blocks old tabs and never mixes origins (P1 #4)", () => {
    const key1 = scopedThreadKey(thread1);
    const key2 = scopedThreadKey(thread2);

    // Thread 1 has ONLY a current-origin slide (no current-origin panel entry): MUST NOT pull old tabs!
    usePresentationSlideStore.getState().setPresentationSlide(thread1, "decks/live.pptx", 6, 10);

    // Thread 2 is fresh: newest origin A has tabs (no slides), older origin B has tabs + slides.
    // Origin A wins thread 2 atomically — origin B MUST NOT inject stale slides into thread 2!
    const payload: WorkViewStateImportPayload = {
      version: 1,
      candidates: [
        {
          origin: "http://127.0.0.1:56420",
          lastModifiedMs: 4000,
          rightPanelState: persistedPanelJson({
            [key1]: {
              isOpen: true,
              activeSurfaceId: "file:stale-from-old-origin.pptx",
              surfaces: [fileTab("stale-from-old-origin.pptx")],
            },
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/new-deck.pptx",
              surfaces: [fileTab("decks/new-deck.pptx")],
            },
          }),
        },
        {
          origin: "http://127.0.0.1:54300",
          lastModifiedMs: 2000,
          rightPanelState: persistedPanelJson({
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/old-deck.pptx",
              surfaces: [fileTab("decks/old-deck.pptx")],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread2, "decks/old-deck.pptx")]: {
              slideIndex: 4,
              slideCount: 9,
            },
            [presentationSlideKey(thread2, "decks/new-deck.pptx")]: {
              slideIndex: 2,
              slideCount: 9,
            },
          }),
        },
      ],
    };

    importWorkViewState({ environmentId: envId, payload });

    // Thread 1 did NOT pull old tabs and kept its current-origin slide.
    expect(useRightPanelStore.getState().byThreadKey[key1]).toBeUndefined();
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread1,
        "decks/live.pptx",
      ),
    ).toEqual({ slideIndex: 6, slideCount: 10 });

    // Thread 2 took tabs from origin A only and did NOT mix slides from older origin B.
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread2)
        .activeSurfaceId,
    ).toBe("file:decks/new-deck.pptx");
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/old-deck.pptx",
      ),
    ).toBeUndefined();
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/new-deck.pptx",
      ),
    ).toBeUndefined();
  });

  it("recovers cleanly on retry after an interrupted two-store write (rollback and hard-crash resume, P1 #4)", async () => {
    const key2 = scopedThreadKey(thread2);
    const payload: WorkViewStateImportPayload = {
      version: 1,
      candidates: [
        {
          origin: "http://127.0.0.1:56420",
          lastModifiedMs: 4000,
          rightPanelState: persistedPanelJson({
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/q4.pptx",
              surfaces: [fileTab("decks/q4.pptx")],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread2, "decks/q4.pptx")]: { slideIndex: 7, slideCount: 12 },
          }),
        },
      ],
    };

    // Sub-case A: second store write throws -> first store rolls back, confirm is NOT called, retry succeeds.
    const confirmViewStateImport = vi.fn(async () => true);
    const setStateSpy = vi.spyOn(useRightPanelStore, "setState").mockImplementationOnce(() => {
      throw new Error("Simulated write failure");
    });
    await expect(
      runWorkViewStateImport({
        environmentId: envId,
        bridge: { getViewStateImport: async () => payload, confirmViewStateImport },
      }),
    ).rejects.toThrow("Simulated write failure");
    setStateSpy.mockRestore();

    expect(confirmViewStateImport).not.toHaveBeenCalled();
    expect(usePresentationSlideStore.getState().byFileKey).toEqual({});
    expect(useRightPanelStore.getState().byThreadKey).toEqual({});

    // Retry after rollback succeeds atomically and confirms.
    const retried = await runWorkViewStateImport({
      environmentId: envId,
      bridge: { getViewStateImport: async () => payload, confirmViewStateImport },
    });
    expect(retried?.adoptedThreadKeys).toEqual([key2]);
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/q4.pptx",
      ),
    ).toEqual({ slideIndex: 7, slideCount: 12 });
    expect(confirmViewStateImport).toHaveBeenCalledWith(["http://127.0.0.1:56420"]);

    // Sub-case B: hard crash after slides persisted + pending marker written, before panel write.
    useRightPanelStore.setState({ byThreadKey: {}, threadPanelVisibilityByThreadKey: {} });
    usePresentationSlideStore.getState().setPresentationSlide(thread2, "decks/q4.pptx", 7, 12);
    if (typeof window !== "undefined") {
      window.localStorage.setItem(
        WORK_VIEW_STATE_IMPORT_PENDING_KEY,
        JSON.stringify({ version: 1, threadKeys: [key2] }),
      );
      const resumed = importWorkViewState({ environmentId: envId, payload });
      expect(resumed.adoptedThreadKeys).toEqual([key2]);
      expect(
        selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread2)
          .activeSurfaceId,
      ).toBe("file:decks/q4.pptx");
      expect(window.localStorage.getItem(WORK_VIEW_STATE_IMPORT_PENDING_KEY)).toBeNull();
    }
  });

  it("does not let a malformed thread row or invalid file surface in origin A block older valid origin B (P1 #5)", () => {
    const key2 = scopedThreadKey(thread2);
    const key3 = scopedThreadKey(thread3);

    const payload: WorkViewStateImportPayload = {
      version: 1,
      candidates: [
        // Newest origin A has malformed thread2 (null) and thread3 (file surface missing id & relativePath).
        {
          origin: "http://127.0.0.1:56420",
          lastModifiedMs: 5000,
          rightPanelState: persistedPanelJson({
            [key2]: null,
            [key3]: {
              isOpen: true,
              activeSurfaceId: "file:broken.pptx",
              surfaces: [
                { kind: "file", revealLine: null, revealRequestId: 0 },
                {
                  id: "file:missing-path.pptx",
                  kind: "file",
                  revealLine: null,
                  revealRequestId: 0,
                },
                {
                  id: 123,
                  kind: "file",
                  relativePath: "non-string-id.pptx",
                  revealLine: null,
                  revealRequestId: 0,
                },
              ],
            },
          }),
        },
        // Older valid origin B must still recover BOTH thread2 and thread3 cleanly!
        {
          origin: "http://127.0.0.1:54300",
          lastModifiedMs: 3000,
          rightPanelState: persistedPanelJson({
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/recovered-2.pptx",
              surfaces: [fileTab("decks/recovered-2.pptx")],
            },
            [key3]: {
              isOpen: true,
              activeSurfaceId: "file:decks/recovered-3.pptx",
              surfaces: [fileTab("decks/recovered-3.pptx")],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread2, "decks/recovered-2.pptx")]: {
              slideIndex: 5,
              slideCount: 8,
            },
            [presentationSlideKey(thread3, "decks/recovered-3.pptx")]: {
              slideIndex: 3,
              slideCount: 6,
            },
          }),
        },
      ],
    };

    const result = importWorkViewState({ environmentId: envId, payload });
    // Malformed origin A must not be confirmed; valid origin B is confirmed.
    expect(result.importedOrigins).toEqual(["http://127.0.0.1:54300"]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread2)
        .activeSurfaceId,
    ).toBe("file:decks/recovered-2.pptx");
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread3)
        .activeSurfaceId,
    ).toBe("file:decks/recovered-3.pptx");
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/recovered-2.pptx",
      ),
    ).toEqual({ slideIndex: 5, slideCount: 8 });
  });

  it("drops a current-origin v16 row whose only file tab has relativePath: null on hydration so recovery restores valid tab + slide 7 while preserving intentionally empty surfaces: [] (P1 #5)", async () => {
    const key1 = scopedThreadKey(thread1);
    const key2 = scopedThreadKey(thread2);

    // Seed current-origin v16 right-panel storage:
    // - thread1 has a single invalid file tab (relativePath: null) -> must be dropped on hydration.
    // - thread2 was intentionally saved with surfaces: [] -> must be preserved and NOT overwritten.
    const { storage, name } = useRightPanelStore.persist.getOptions();
    useRightPanelStore.setState(useRightPanelStore.getInitialState());
    await storage!.setItem(name!, {
      version: 16,
      state: {
        byThreadKey: {
          [key1]: {
            isOpen: true,
            activeSurfaceId: "file:decks/q4.pptx",
            surfaces: [
              {
                id: "file:decks/q4.pptx",
                kind: "file",
                relativePath: null,
                revealLine: null,
                revealRequestId: 1,
              },
            ],
          },
          [key2]: {
            isOpen: false,
            activeSurfaceId: null,
            surfaces: [],
          },
        },
        threadPanelVisibilityByThreadKey: {},
      },
    } as never);
    await useRightPanelStore.persist.rehydrate();

    // Hydration dropped thread1's invalid row and preserved thread2's intentionally empty row.
    expect(useRightPanelStore.getState().byThreadKey[key1]).toBeUndefined();
    expect(useRightPanelStore.getState().byThreadKey[key2]).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });

    // Recovery now restores thread1's valid tab + slide 7 from the older origin, while keeping thread2 empty.
    const payload: WorkViewStateImportPayload = {
      version: 1,
      candidates: [
        {
          origin: "http://127.0.0.1:54300",
          lastModifiedMs: 3000,
          rightPanelState: persistedPanelJson({
            [key1]: {
              isOpen: true,
              activeSurfaceId: "file:decks/q4.pptx",
              surfaces: [fileTab("decks/q4.pptx")],
            },
            [key2]: {
              isOpen: true,
              activeSurfaceId: "file:decks/old-closed.pptx",
              surfaces: [fileTab("decks/old-closed.pptx")],
            },
          }),
          presentationSlideState: persistedSlidesJson({
            [presentationSlideKey(thread1, "decks/q4.pptx")]: { slideIndex: 7, slideCount: 12 },
            [presentationSlideKey(thread2, "decks/old-closed.pptx")]: {
              slideIndex: 4,
              slideCount: 10,
            },
          }),
        },
      ],
    };

    const result = importWorkViewState({ environmentId: envId, payload });
    expect(result.adoptedThreadKeys).toEqual([key1]);
    expect(
      selectThreadRightPanelState(useRightPanelStore.getState().byThreadKey, thread1)
        .activeSurfaceId,
    ).toBe("file:decks/q4.pptx");
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread1,
        "decks/q4.pptx",
      ),
    ).toEqual({ slideIndex: 7, slideCount: 12 });
    // Intentionally empty thread2 stays untouched.
    expect(useRightPanelStore.getState().byThreadKey[key2]).toEqual({
      isOpen: false,
      activeSurfaceId: null,
      surfaces: [],
    });
    expect(
      selectPresentationSlide(
        usePresentationSlideStore.getState().byFileKey,
        thread2,
        "decks/old-closed.pptx",
      ),
    ).toBeUndefined();
  });

  it("caps merged slide entries at 200 and never evicts current-origin slides", () => {
    // Seed 5 slides on current origin.
    for (let i = 1; i <= 5; i += 1) {
      usePresentationSlideStore
        .getState()
        .setPresentationSlide(thread1, `current/deck-${i}.pptx`, i, 10);
    }
    // Candidate has 200 slides on thread2.
    const candidateSlides: Record<string, { slideIndex: number; slideCount: number }> = {};
    for (let i = 1; i <= 200; i += 1) {
      candidateSlides[presentationSlideKey(thread2, `imported/deck-${i}.pptx`)] = {
        slideIndex: 2,
        slideCount: 10,
      };
    }

    importWorkViewState({
      environmentId: envId,
      payload: {
        version: 1,
        candidates: [
          {
            origin: "http://127.0.0.1:55555",
            lastModifiedMs: 1000,
            presentationSlideState: persistedSlidesJson(candidateSlides),
          },
        ],
      },
    });

    const merged = usePresentationSlideStore.getState().byFileKey;
    expect(Object.keys(merged).length).toBe(PRESENTATION_SLIDE_MAX_ENTRIES);
    for (let i = 1; i <= 5; i += 1) {
      expect(merged[presentationSlideKey(thread1, `current/deck-${i}.pptx`)]).toEqual({
        slideIndex: i,
        slideCount: 10,
      });
    }
  });

  it("is a safe no-op without window.atumWork.getViewStateImport and skips confirm when empty", async () => {
    expect(await runWorkViewStateImport({ environmentId: envId, bridge: {} })).toBeNull();
    expect(await runWorkViewStateImport({ environmentId: envId, bridge: undefined })).toBeNull();

    const confirmViewStateImport = vi.fn(async () => true);
    const emptyResult = await runWorkViewStateImport({
      environmentId: envId,
      bridge: {
        getViewStateImport: async () => ({ version: 1, candidates: [] }),
        confirmViewStateImport,
      },
    });
    expect(emptyResult).toEqual({
      importedOrigins: [],
      adoptedThreadKeys: [],
      adoptedSlideKeys: [],
    });
    expect(confirmViewStateImport).not.toHaveBeenCalled();

    const registry = AtomRegistry.make();
    const dispose = startWorkViewStateImport(registry, {});
    dispose();
  });
});
