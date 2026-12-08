import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { readPetWindowWorld } from "#atum-pet-kit";
import stylesheet from "~/index.css?inline";
import { act, fakeTimers, render, stubGlobal } from "../../test/render";
import { AtumAttentionReport } from "./AttentionReport";
import { WorkPet } from "./WorkPet";
import type { WorkPetHostState } from "./workPet.logic";

const ENV = EnvironmentId.make("env-1");

const testState = vi.hoisted(() => ({
  threadsAtom: null as unknown as Atom.Writable<ReadonlyArray<EnvironmentThreadShell>>,
  liveEnvsAtom: null as unknown as Atom.Writable<ReadonlySet<string>>,
}));

vi.mock("../state/threads", async () => {
  const { Atom } = await import("effect/reactivity");
  testState.threadsAtom = Atom.make<ReadonlyArray<EnvironmentThreadShell>>([]);
  return {
    environmentThreadShells: {
      quietThreadShellsAtom: testState.threadsAtom,
    },
  };
});

vi.mock("../state/shell", async () => {
  const { Atom } = await import("effect/reactivity");
  testState.liveEnvsAtom = Atom.make<ReadonlySet<string>>(new Set([EnvironmentId.make("env-1")]));
  return {
    liveShellEnvironmentIdsAtom: testState.liveEnvsAtom,
  };
});

const TINY_PNG_BASE64 =
  "iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAQAAAC1HAwCAAAAC0lEQVR42mP8/x8AAwMCAO+aD5sAAAAASUVORK5CYII=";

function makeReadyPet(overrides: Partial<WorkPetHostState> = {}): WorkPetHostState {
  return {
    enabled: true,
    revision: 3,
    roaming: true,
    canEdit: true,
    sprite: {
      enabled: true,
      slug: "gigi",
      displayName: "Gigi",
      mime: "image/png",
      spritesheetBase64: TINY_PNG_BASE64,
      frameW: 192,
      frameH: 208,
      framesPerState: 1,
      stateRows: ["idle", "waving", "running", "failed", "waiting", "jumping", "lounging", "sleep"],
    },
    ...overrides,
  };
}

function makeThread(id: string, overrides: Record<string, unknown> = {}): EnvironmentThreadShell {
  return {
    environmentId: ENV,
    id: ThreadId.make(id),
    archivedAt: null,
    deletedAt: null,
    lineage: { kind: "root" },
    settledOverride: null,
    hasPendingApprovals: false,
    hasPendingUserInput: false,
    pendingSubagentRequest: null,
    source: { pendingRuntimeRequest: null },
    runtime: { status: "idle", activeRunId: null },
    lastVisitedAt: "2026-12-06T11:00:00.000Z",
    updatedAt: "2026-12-06T11:50:00.000Z",
    latestRun: null,
    ...overrides,
  } as unknown as EnvironmentThreadShell;
}

/**
 * Mirrors ChatView's Work layout: the whole workspace split is the pet's stage root, and the
 * composer card near its bottom is a `data-pet-perch="composer"` with WorkPet's anchor beside it.
 */
const STAGE_WIDTH = 640;
const STAGE_HEIGHT = 300;
const COMPOSER_INSET_X = 120;
const COMPOSER_BOTTOM = 16;
const COMPOSER_HEIGHT = 80;

function WorkStage({
  children,
  composerContent,
}: {
  readonly children?: ReactNode;
  readonly composerContent?: ReactNode;
}) {
  return (
    <div
      data-pet-stage-root="work"
      style={{ position: "relative", width: STAGE_WIDTH, height: STAGE_HEIGHT, overflow: "hidden" }}
    >
      <div
        style={{
          position: "absolute",
          left: COMPOSER_INSET_X,
          right: COMPOSER_INSET_X,
          bottom: COMPOSER_BOTTOM,
        }}
      >
        <div style={{ position: "relative" }}>
          {children}
          <div
            data-pet-perch="composer"
            style={{
              height: COMPOSER_HEIGHT,
              display: "flex",
              flexDirection: "column",
              justifyContent: "flex-end",
            }}
          >
            {composerContent}
          </div>
        </div>
      </div>
    </div>
  );
}

async function flushHost(): Promise<void> {
  await act(async () => {
    await Promise.resolve();
    await Promise.resolve();
  });
}

function makeRegistry() {
  localStorage.clear();
  return AtomRegistry.make();
}

describe("WorkPet", () => {
  it("is completely inert without window.atumWork.getPet: renders nothing, attaches zero listeners, makes zero fetches", async () => {
    const winAdd = vi.spyOn(window, "addEventListener");
    const docAdd = vi.spyOn(document, "addEventListener");
    const fetchSpy = vi.spyOn(globalThis, "fetch");
    using _bridge = stubGlobal("atumWork", undefined);

    try {
      await using screen = await render(
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>,
      );
      expect(screen.container.querySelector("[data-work-pet]")).toBeNull();
      expect(screen.container.querySelector("canvas")).toBeNull();
      expect(fetchSpy).not.toHaveBeenCalled();
      expect(
        winAdd.mock.calls.filter(([event]) => event === "pointerdown" || event === "keydown"),
      ).toHaveLength(0);
      expect(docAdd.mock.calls.filter(([event]) => event === "visibilitychange")).toHaveLength(0);
    } finally {
      winAdd.mockRestore();
      docAdd.mockRestore();
      fetchSpy.mockRestore();
    }
  });

  it("renders nothing when getPet rejects, returns null, reports hidden, or returns malformed stateRows (P1-4)", async () => {
    for (const impl of [
      () => Promise.reject(new Error("host offline")),
      () => Promise.resolve(null),
      () => Promise.resolve({ enabled: false, revision: 2 }),
      () =>
        Promise.resolve({
          enabled: true,
          revision: 3,
          sprite: {
            enabled: true,
            slug: "gigi",
            spritesheetBase64: TINY_PNG_BASE64,
            stateRows: { idle: 0 } as unknown as string[],
          },
        }),
    ]) {
      const getPet = vi.fn(impl);
      using _bridge = stubGlobal("atumWork", { getPet });

      await using screen = await render(
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>,
      );
      await flushHost();
      expect(getPet).toHaveBeenCalledTimes(1);
      expect(screen.container.querySelector("[data-work-pet]")).toBeNull();
      expect(screen.container.querySelector("canvas")).toBeNull();
    }
  });

  it("renders menu with Wave, Sit, Lounge, Hide, Change pet, optional Pop out — and no Chat item", async () => {
    const openPetStore = vi.fn();
    const openPetOverlay = vi.fn();
    const getPet = vi.fn(async () => makeReadyPet());
    const writePet = vi.fn(async () => ({ enabled: false, revision: 4 }));
    using _bridge = stubGlobal("atumWork", { getPet, writePet, openPetStore, openPetOverlay });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    await using screen = await render(
      <WorkStage>
        <WorkPet openThreadRef={null} />
      </WorkStage>,
      { container },
    );
    await flushHost();

    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    expect(hitBox).not.toBeNull();

    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });

    const menuItems = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].map((btn) => btn.textContent?.trim());
    expect(menuItems).toEqual(["Wave", "Sit", "Lounge", "Hide", "Change pet…", "Pop out"]);
    expect(menuItems.some((label) => /chat/iu.test(label ?? ""))).toBe(false);

    const changeBtn = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((btn) => btn.textContent?.trim() === "Change pet…");
    await act(() => changeBtn?.click());
    expect(openPetStore).toHaveBeenCalledTimes(1);
  });

  it("hides Pop out when host does not expose openPetOverlay", async () => {
    const getPet = vi.fn(async () => makeReadyPet());
    using _bridge = stubGlobal("atumWork", { getPet, writePet: vi.fn() });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    await using screen = await render(
      <WorkStage>
        <WorkPet openThreadRef={null} />
      </WorkStage>,
      { container },
    );
    await flushHost();

    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });

    const menuItems = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].map((btn) => btn.textContent?.trim());
    expect(menuItems).toEqual(["Wave", "Sit", "Lounge", "Hide"]);
  });

  it("handles Hide 409 conflict by re-reading via getPet without replaying writePet", async () => {
    const getPet = vi
      .fn<() => Promise<WorkPetHostState | null>>()
      .mockResolvedValueOnce(makeReadyPet({ revision: 3 }))
      .mockResolvedValueOnce(makeReadyPet({ revision: 5 }));
    const writePet = vi.fn(async () => {
      throw Object.assign(new Error("HTTP 409 stale revision"), { status: 409 });
    });
    using _bridge = stubGlobal("atumWork", { getPet, writePet });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    await using screen = await render(
      <WorkStage>
        <WorkPet openThreadRef={null} />
      </WorkStage>,
      { container },
    );
    await flushHost();

    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });
    const hideBtn = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((btn) => btn.textContent?.trim() === "Hide");
    await act(() => hideBtn?.click());
    await flushHost();

    expect(writePet).toHaveBeenCalledTimes(1);
    expect(writePet).toHaveBeenCalledWith({ enabled: false, expectedRevision: 3 });
    expect(getPet).toHaveBeenCalledTimes(2);
    expect(screen.container.querySelector("[data-work-pet]")).not.toBeNull();
  });

  it("shows Your turn bubble for a waiting thread and navigates on click", async () => {
    const waitingThread = makeThread("thread-ask", { hasPendingApprovals: true });
    const getPet = vi.fn(async () => makeReadyPet());
    using _bridge = stubGlobal("atumWork", { getPet });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    const { RegistryContext } = await import("@effect/atom-react");
    const registry = makeRegistry();
    registry.set(testState.threadsAtom, [waitingThread]);

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>
      </RegistryContext.Provider>,
      { container },
    );
    await flushHost();

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);
    const stageRoot = screen.container.querySelector<HTMLElement>("[data-work-pet]");
    expect(stageRoot?.dataset.workPetSignal).toBe("waiting");

    const bubble = screen.container.querySelector<HTMLButtonElement>(
      '[data-work-pet-bubble="yourTurn"]',
    );
    expect(bubble?.textContent?.trim()).toBe("Your turn");

    await act(() => bubble?.click());
    expect(navigateSpy).toHaveBeenCalledWith({
      to: "/$environmentId/$threadId",
      params: { environmentId: ENV, threadId: ThreadId.make("thread-ask") },
    });

    // Clicking the waiting pet hit-box itself also opens the waiting thread.
    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    await act(() => {
      hitBox?.dispatchEvent(
        new PointerEvent("pointerdown", {
          bubbles: true,
          button: 0,
          clientX: 100,
          clientY: 100,
          pointerId: 1,
        }),
      );
      hitBox?.dispatchEvent(
        new PointerEvent("pointerup", {
          bubbles: true,
          button: 0,
          clientX: 100,
          clientY: 100,
          pointerId: 1,
        }),
      );
    });
    expect(navigateSpy).toHaveBeenCalledTimes(2);
    navigateSpy.mockRestore();
  });

  it("P1-1: expires a newer background failure cleanly at 30 s after an older open-thread failure expires", async () => {
    const baseMs = Date.parse("2026-12-06T12:00:00.000Z");
    using _clock = fakeTimers({ now: baseMs });

    const openFailed = makeThread("t-open-fail", {
      latestRun: {
        runId: RunId.make("r-open"),
        status: "failed",
        completedAt: new Date(baseMs - 25_000).toISOString(),
      },
    });
    const bgFailed = makeThread("t-bg-fail", {
      latestRun: {
        runId: RunId.make("r-bg"),
        status: "failed",
        completedAt: new Date(baseMs - 5_000).toISOString(),
      },
    });

    const getPet = vi.fn(async () => makeReadyPet());
    using _bridge = stubGlobal("atumWork", { getPet });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    const { RegistryContext } = await import("@effect/atom-react");
    const registry = makeRegistry();
    registry.set(testState.threadsAtom, [bgFailed, openFailed]);

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkStage>
          <WorkPet openThreadRef={scopeThreadRef(ENV, ThreadId.make("t-open-fail"))} />
        </WorkStage>
      </RegistryContext.Provider>,
      { container },
    );
    await flushHost();

    const stageRoot = screen.container.querySelector<HTMLElement>("[data-work-pet]");
    expect(stageRoot?.dataset.workPetSignal).toBe("failed");

    // 5 s later: open-thread failure expires, background failure still has 20 s remaining.
    await act(() => vi.advanceTimersByTimeAsync(5_000));
    expect(stageRoot?.dataset.workPetSignal).toBe("failed");

    // 20 s later (25 s total): background failure hits its 30 s cutoff and returns to idle.
    await act(() => vi.advanceTimersByTimeAsync(20_000));
    expect(stageRoot?.dataset.workPetSignal).toBe("idle");
  });

  it("P1-2: cold hydration does not false-wave and remounting across drafts preserves the 3-completion jump streak", async () => {
    const getPet = vi.fn(async () => makeReadyPet());
    const bridge = { getPet };
    using _bridge = stubGlobal("atumWork", bridge);

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    const { RegistryContext } = await import("@effect/atom-react");
    const registry = makeRegistry();
    // Cold start: no live environments yet.
    registry.set(testState.liveEnvsAtom, new Set<string>());
    registry.set(testState.threadsAtom, []);

    const ui = (
      <RegistryContext.Provider value={registry}>
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>
      </RegistryContext.Provider>
    );

    await using screen = await render(ui, { container });
    await flushHost();
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const pose = () =>
      screen.container.querySelector<HTMLElement>("[data-pet-pose]")?.dataset.petPose;

    // Delayed hydration arrives with an existing unread completion -> NO false wave.
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-old", {
          latestRun: {
            runId: RunId.make("r-old"),
            status: "completed",
            completedAt: "2026-12-06T11:55:00.000Z",
          },
        }),
      ]);
      registry.set(testState.liveEnvsAtom, new Set<string>([ENV]));
    });
    expect(pose()).not.toBe("wave");

    // 1st live completion -> wave.
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-old", {
          latestRun: {
            runId: RunId.make("r-old"),
            status: "completed",
            completedAt: "2026-12-06T11:55:00.000Z",
          },
        }),
        makeThread("t-1", {
          latestRun: {
            runId: RunId.make("r-1"),
            status: "completed",
            completedAt: "2026-12-06T12:01:00.000Z",
          },
        }),
      ]);
    });
    expect(pose()).toBe("wave");

    // Remount WorkPet (simulating ThreadRouteView draft switch) with the same host bridge.
    await screen.rerender(
      <RegistryContext.Provider value={registry}>
        <WorkStage />
      </RegistryContext.Provider>,
    );
    await screen.rerender(ui);
    await flushHost();
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    // Existing unread runs must NOT re-wave on remount.
    expect(pose()).not.toBe("wave");

    // 2nd completion -> wave, 3rd consecutive completion -> jump (streak survived remount!).
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-2", {
          latestRun: {
            runId: RunId.make("r-2"),
            status: "completed",
            completedAt: "2026-12-06T12:02:00.000Z",
          },
        }),
      ]);
    });
    expect(pose()).toBe("wave");

    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-2", {
          latestRun: {
            runId: RunId.make("r-2"),
            status: "completed",
            completedAt: "2026-12-06T12:02:00.000Z",
          },
        }),
        makeThread("t-3", {
          latestRun: {
            runId: RunId.make("r-3"),
            status: "completed",
            completedAt: "2026-12-06T12:03:00.000Z",
          },
        }),
      ]);
    });
    expect(pose()).toBe("jump");
  });

  it("P1-3: disables menu gestures while busy, queues completion wave during working, and plays both once idle", async () => {
    const getPet = vi.fn(async () => makeReadyPet());
    const writePet = vi.fn(async () => ({ enabled: false, revision: 4 }));
    using _bridge = stubGlobal("atumWork", { getPet, writePet });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    const { RegistryContext } = await import("@effect/atom-react");
    const registry = makeRegistry();
    registry.set(testState.threadsAtom, [
      makeThread("t-busy", { runtime: { status: "running", activeRunId: RunId.make("r-busy") } }),
    ]);

    await using screen = await render(
      <RegistryContext.Provider value={registry}>
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>
      </RegistryContext.Provider>,
      { container },
    );
    await flushHost();
    await act(() => {
      window.dispatchEvent(new Event("focus"));
    });

    const pose = () =>
      screen.container.querySelector<HTMLElement>("[data-pet-pose]")?.dataset.petPose;
    expect(pose()).toBe("run");

    // While busy, Wave/Sit/Lounge are honestly disabled (never silently dropped); Hide stays enabled.
    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });
    const busyButtons = [...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]')];
    expect(busyButtons.find((b) => b.textContent?.trim() === "Wave")?.disabled).toBe(true);
    expect(busyButtons.find((b) => b.textContent?.trim() === "Sit")?.disabled).toBe(true);
    expect(busyButtons.find((b) => b.textContent?.trim() === "Lounge")?.disabled).toBe(true);
    expect(busyButtons.find((b) => b.textContent?.trim() === "Hide")?.disabled).toBe(false);
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });

    // Another thread completes while t-busy is still running -> queued until idle.
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-busy", { runtime: { status: "running", activeRunId: RunId.make("r-busy") } }),
        makeThread("t-done", {
          latestRun: {
            runId: RunId.make("r-done"),
            status: "completed",
            completedAt: "2026-12-06T12:04:00.000Z",
          },
        }),
      ]);
    });
    expect(pose()).toBe("run");

    // t-busy finishes -> Work returns to idle and the queued wave actually plays!
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-busy", { runtime: { status: "idle", activeRunId: null } }),
        makeThread("t-done", {
          latestRun: {
            runId: RunId.make("r-done"),
            status: "completed",
            completedAt: "2026-12-06T12:04:00.000Z",
          },
        }),
      ]);
    });
    expect(pose()).toBe("wave");

    // While idle, manual menu Lounge is enabled and immediately transitions pose to lounging.
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });
    const loungeBtn = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((b) => b.textContent?.trim() === "Lounge");
    expect(loungeBtn?.disabled).toBe(false);
    await act(() => loungeBtn?.click());
    expect(pose()).toBe("lounging");

    // R2 P1-3: If Work returns to idle while the pet menu is open, hold the queued celebration until the menu closes.
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-busy-2", {
          runtime: { status: "running", activeRunId: RunId.make("r-busy-2") },
        }),
      ]);
    });
    expect(pose()).toBe("run");

    // Open menu while busy, then complete while menu stays open.
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });
    await act(() => {
      registry.set(testState.threadsAtom, [
        makeThread("t-busy-2", {
          runtime: { status: "idle", activeRunId: null },
          latestRun: {
            runId: RunId.make("r-done-menu"),
            status: "completed",
            completedAt: "2026-12-06T12:05:00.000Z",
          },
        }),
      ]);
    });
    // Closing the menu drains the held wave and plays it instead of dropping it while frozen.
    await act(() => {
      window.dispatchEvent(new KeyboardEvent("keydown", { key: "Escape" }));
    });
    expect(pose()).toBe("wave");
  });

  it("hides the pet when writePet succeeds and resolves bundled spritesheets when spritesheetBase64 is omitted", async () => {
    let hidden = false;
    const getPet = vi.fn(async (): Promise<WorkPetHostState> =>
      hidden
        ? { enabled: false, revision: 4 }
        : {
            enabled: true,
            revision: 3,
            roaming: true,
            sprite: { enabled: true, slug: "gigi" },
          },
    );
    const writePet = vi.fn(async (patch: { enabled: boolean; expectedRevision?: number }) => {
      hidden = !patch.enabled;
      return { enabled: patch.enabled, revision: 4 };
    });
    using _bridge = stubGlobal("atumWork", { getPet, writePet });

    const container = document.createElement("div");
    container.style.position = "relative";
    container.style.width = "640px";
    container.style.height = "300px";

    await using screen = await render(
      <WorkStage>
        <WorkPet openThreadRef={null} />
      </WorkStage>,
      { container },
    );

    // Wait for bundled webp fetch -> base64 resolution.
    await vi.waitFor(() => {
      expect(screen.container.querySelector("canvas")).not.toBeNull();
    });

    const hitBox = screen.container.querySelector<HTMLElement>("[data-pet-hit-box]");
    await act(() => {
      hitBox?.dispatchEvent(
        new MouseEvent("contextmenu", {
          bubbles: true,
          cancelable: true,
          clientX: 120,
          clientY: 120,
        }),
      );
    });
    const hideBtn = [
      ...document.body.querySelectorAll<HTMLButtonElement>('[role="menuitem"]'),
    ].find((btn) => btn.textContent?.trim() === "Hide");
    await act(() => hideBtn?.click());
    await flushHost();

    expect(writePet).toHaveBeenCalledWith({ enabled: false, expectedRevision: 3 });
    expect(screen.container.querySelector("[data-work-pet]")).toBeNull();
  });

  it("freezes under prefers-reduced-motion, suspends on blur, and re-reads on visibilitychange", async () => {
    const listeners = new Set<() => void>();
    const mediaQuery = {
      matches: true,
      media: "(prefers-reduced-motion: reduce)",
      addEventListener: (_: string, fn: () => void) => listeners.add(fn),
      removeEventListener: (_: string, fn: () => void) => listeners.delete(fn),
    };
    const matchMediaSpy = vi
      .spyOn(window, "matchMedia")
      .mockReturnValue(mediaQuery as unknown as MediaQueryList);
    const getPet = vi.fn(async () => makeReadyPet());
    using _bridge = stubGlobal("atumWork", { getPet });

    try {
      const container = document.createElement("div");
      container.style.position = "relative";
      container.style.width = "640px";
      container.style.height = "300px";

      await using screen = await render(
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>,
        { container },
      );
      await flushHost();

      const stageRoot = screen.container.querySelector<HTMLElement>("[data-work-pet]");
      expect(stageRoot?.dataset.workPetStill).toBe("true");

      // Turn reduced motion off and verify blur suspends animation while focus resumes it.
      await act(() => {
        mediaQuery.matches = false;
        for (const fn of listeners) fn();
        window.dispatchEvent(new Event("focus"));
      });
      expect(stageRoot?.dataset.workPetStill).toBe("false");

      await act(() => {
        window.dispatchEvent(new Event("blur"));
      });
      expect(stageRoot?.dataset.workPetStill).toBe("true");

      await act(() => {
        document.dispatchEvent(new Event("visibilitychange"));
      });
      await flushHost();
      expect(getPet).toHaveBeenCalledTimes(2);
    } finally {
      matchMediaSpy.mockRestore();
    }
  });

  describe("native stage (REQ-WORK-PET-NATIVE-STAGE-01)", () => {
    /** The real Tailwind sheet: the kit's stage layers are `absolute inset-0` utilities. */
    function appStylesheet() {
      const style = document.createElement("style");
      style.textContent = stylesheet;
      document.head.append(style);
      return { [Symbol.dispose]: () => style.remove() };
    }

    /** Freeze roaming (reduced motion) so only the test's drags move her. */
    function stillMotion() {
      const spy = vi.spyOn(window, "matchMedia").mockReturnValue({
        matches: true,
        media: "(prefers-reduced-motion: reduce)",
        addEventListener: () => {},
        removeEventListener: () => {},
      } as unknown as MediaQueryList);
      return { [Symbol.dispose]: () => spy.mockRestore() };
    }

    function stageParts(container: HTMLElement) {
      const root = container.querySelector<HTMLElement>('[data-pet-stage-root="work"]')!;
      const lane = root.querySelector<HTMLElement>("[data-pet-stage-window]")!;
      const body = lane.querySelector<HTMLElement>("[data-pet-pose]")!;
      const hitBox = lane.querySelector<HTMLElement>("[data-pet-hit-box]")!;
      return { root, lane, body, hitBox };
    }

    /** Picks her up by the middle of her hit box and lets go with her feet at a stage-local point. */
    async function dragPetTo(container: HTMLElement, local: { x: number; footY: number }) {
      const { root, body, hitBox } = stageParts(container);
      const rootBox = root.getBoundingClientRect();
      const bodyBox = body.getBoundingClientRect();
      const hit = hitBox.getBoundingClientRect();
      const grab = { x: hit.left + hit.width / 2, y: hit.top + hit.height / 2 };
      const bodyFoot = Number.parseFloat(body.style.height);
      const to = {
        x: rootBox.left + local.x + (grab.x - bodyBox.left),
        y: rootBox.top + local.footY - bodyFoot + (grab.y - bodyBox.top),
      };
      const pointer = (type: string, at: { x: number; y: number }) =>
        hitBox.dispatchEvent(
          new PointerEvent(type, {
            bubbles: true,
            cancelable: true,
            button: 0,
            clientX: at.x,
            clientY: at.y,
            pointerId: 1,
          }),
        );
      await act(() => {
        pointer("pointerdown", grab);
        pointer("pointermove", { x: (grab.x + to.x) / 2, y: (grab.y + to.y) / 2 });
        pointer("pointermove", to);
        pointer("pointerup", to);
      });
    }

    it("portals onto the full Work workspace root and discovers both its floor and the composer perch", async () => {
      localStorage.clear();
      using _sheet = appStylesheet();
      using _still = stillMotion();
      const getPet = vi.fn(async () => makeReadyPet());
      using _bridge = stubGlobal("atumWork", { getPet });

      await using screen = await render(
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>,
      );
      await flushHost();

      const { root, lane, body } = stageParts(screen.container);
      // Her window layer is the root's own child, sized to the whole workspace: no 224px strip.
      expect(lane.parentElement).toBe(root);
      expect(lane.getBoundingClientRect().height).toBe(STAGE_HEIGHT);
      expect(lane.getBoundingClientRect().width).toBe(STAGE_WIDTH);
      // The anchor beside the composer is zero-height and owns no stage of its own.
      const anchor = screen.container.querySelector<HTMLElement>("[data-work-pet]")!;
      expect(anchor.getBoundingClientRect().height).toBe(0);
      expect(anchor.hasAttribute("data-pet-stage-root")).toBe(false);

      const size = {
        width: Number.parseFloat(body.style.width),
        height: Number.parseFloat(body.style.height),
      };
      const world = readPetWindowWorld(lane, body, size);
      expect(world.width).toBe(STAGE_WIDTH);
      // The floor is the workspace's bottom edge, below the composer.
      expect(world.floorY).toBe(STAGE_HEIGHT);
      const composerTop = STAGE_HEIGHT - COMPOSER_BOTTOM - COMPOSER_HEIGHT;
      expect(world.floorY).toBeGreaterThan(composerTop);
      // The floor runs the full width, beside and in front of the composer.
      expect(world.free.some((span) => span.left <= 0)).toBe(true);
      expect(world.free.some((span) => span.right >= STAGE_WIDTH - size.width)).toBe(true);
      // The composer card's top edge is a perch.
      const perch = world.perches.find((candidate) => candidate.id.startsWith("composer:"));
      expect(perch).toBeDefined();
      expect(perch?.y).toBe(composerTop);
      expect(perch?.left).toBe(COMPOSER_INSET_X);
    });

    it("drags off the composer perch and stays where she is dropped on the window floor", async () => {
      localStorage.clear();
      using _sheet = appStylesheet();
      using _clock = fakeTimers({ now: Date.parse("2026-12-08T09:00:00.000Z") });
      using _still = stillMotion();
      const getPet = vi.fn(async () => makeReadyPet());
      using _bridge = stubGlobal("atumWork", { getPet });

      await using screen = await render(
        <WorkStage>
          <WorkPet openThreadRef={null} />
        </WorkStage>,
      );
      await flushHost();
      const { root, body } = stageParts(screen.container);
      const composerTop = STAGE_HEIGHT - COMPOSER_BOTTOM - COMPOSER_HEIGHT;
      const footOf = () => {
        const rootBox = root.getBoundingClientRect();
        const bodyBox = body.getBoundingClientRect();
        return {
          x: Math.round(bodyBox.left - rootBox.left),
          foot: Math.round(bodyBox.top - rootBox.top + Number.parseFloat(body.style.height)),
        };
      };

      // Onto the composer's top edge.
      await dragPetTo(screen.container, { x: 260, footY: composerTop });
      expect(body.dataset.petSurface).toMatch(/^composer:/u);
      expect(footOf()).toEqual({ x: 260, foot: composerTop });

      // Off the composer, down and to its left: the floor at the workspace's bottom edge.
      await dragPetTo(screen.container, { x: 12, footY: STAGE_HEIGHT - 4 });
      expect(body.dataset.petSurface).toBe("floor");
      expect(footOf()).toEqual({ x: 12, foot: STAGE_HEIGHT });

      // Below the composer on the right: still the floor, never snapped back above the composer.
      await dragPetTo(screen.container, { x: 540, footY: STAGE_HEIGHT });
      expect(body.dataset.petSurface).toBe("floor");
      expect(footOf().foot).toBe(STAGE_HEIGHT);
      const dropped = footOf();

      // The post-drop beat settles in place: she stays on the floor where she was let go.
      await act(() => vi.advanceTimersByTimeAsync(1_500));
      expect(body.dataset.petSurface).toBe("floor");
      expect(footOf()).toEqual(dropped);
    });

    it("never lands over composer footer Send controls so a real pointer click reaches Send after a drop", async () => {
      await page.viewport(800, 500);
      localStorage.clear();
      using _sheet = appStylesheet();
      using _still = stillMotion();
      const getPet = vi.fn(async () => makeReadyPet());
      const onSend = vi.fn();
      using _bridge = stubGlobal("atumWork", { getPet });

      await using screen = await render(
        <WorkStage
          composerContent={
            <div
              data-chat-composer-footer="true"
              data-pet-avoid=""
              style={{
                display: "flex",
                justifyContent: "flex-end",
                alignItems: "center",
                padding: "0 8px 8px",
                height: 36,
              }}
            >
              <button
                aria-label="Send"
                onClick={onSend}
                style={{ width: 32, height: 32 }}
                type="button"
              >
                Send
              </button>
            </div>
          }
        >
          <WorkPet openThreadRef={null} />
        </WorkStage>,
      );
      await flushHost();

      const { root, hitBox } = stageParts(screen.container);
      const sendButton = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Send"]',
      )!;
      const rootBox = root.getBoundingClientRect();
      const sendBox = sendButton.getBoundingClientRect();
      const sendCenterX = sendBox.left + sendBox.width / 2;
      const sendCenterY = sendBox.top + sendBox.height / 2;

      // Drop the pet onto the floor directly beneath Send; reduced motion freezes her wherever she lands.
      await dragPetTo(screen.container, {
        x: Math.round(sendCenterX - rootBox.left - 32),
        footY: STAGE_HEIGHT,
      });

      // The hit box must not intercept Send; real pointer hit-testing and clicking must reach Send.
      expect(document.elementFromPoint(sendCenterX, sendCenterY)).toBe(sendButton);
      expect(hitBox.contains(document.elementFromPoint(sendCenterX, sendCenterY))).toBe(false);
      await userEvent.click(sendButton);
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    it("moves onto the composer perch when dropped over a collapsed compact composer Send row", async () => {
      await page.viewport(620, 600);
      localStorage.clear();
      using _sheet = appStylesheet();
      using _still = stillMotion();
      const getPet = vi.fn(async () => makeReadyPet({ scale: 1 }));
      const onSend = vi.fn();
      using _bridge = stubGlobal("atumWork", { getPet });

      await using screen = await render(
        <div
          data-pet-stage-root="work"
          style={{ position: "relative", width: 580, height: 320, overflow: "hidden" }}
        >
          <div style={{ position: "absolute", left: 16, right: 16, bottom: 12 }}>
            <div style={{ position: "relative" }}>
              <WorkPet openThreadRef={null} />
              <div data-pet-perch="composer" style={{ height: 48 }}>
                <div
                  data-pet-avoid=""
                  style={{
                    display: "flex",
                    alignItems: "center",
                    justifyContent: "space-between",
                    padding: "8px 12px",
                    height: 48,
                  }}
                >
                  <button
                    data-chat-composer-transition-prompt="true"
                    style={{ flex: 1, textAlign: "left" }}
                    type="button"
                  >
                    Draft message
                  </button>
                  <button
                    aria-label="Send message"
                    data-chat-composer-transition-actions="true"
                    onClick={onSend}
                    style={{ width: 32, height: 32 }}
                    type="button"
                  >
                    Send
                  </button>
                </div>
              </div>
            </div>
          </div>
        </div>,
      );
      await flushHost();

      const { root, body, hitBox } = stageParts(screen.container);
      const sendButton = screen.container.querySelector<HTMLButtonElement>(
        'button[aria-label="Send message"]',
      )!;
      const rootBox = root.getBoundingClientRect();
      const sendBox = sendButton.getBoundingClientRect();
      const sendCenterX = sendBox.left + sendBox.width / 2;
      const sendCenterY = sendBox.top + sendBox.height / 2;

      await dragPetTo(screen.container, {
        x: Math.round(sendCenterX - rootBox.left - 48),
        footY: 320,
      });

      expect(body.dataset.petSurface).toMatch(/^composer:/u);
      expect(document.elementFromPoint(sendCenterX, sendCenterY)).toBe(sendButton);
      expect(hitBox.contains(document.elementFromPoint(sendCenterX, sendCenterY))).toBe(false);
      await userEvent.click(sendButton);
      expect(onSend).toHaveBeenCalledTimes(1);
    });

    it("renders the Your turn bubble in stage-root coordinates as her own layer and tracks her", async () => {
      localStorage.clear();
      using _sheet = appStylesheet();
      using _still = stillMotion();
      const getPet = vi.fn(async () => makeReadyPet());
      using _bridge = stubGlobal("atumWork", { getPet });
      const { RegistryContext } = await import("@effect/atom-react");
      const registry = makeRegistry();
      registry.set(testState.threadsAtom, [
        makeThread("thread-ask", { hasPendingApprovals: true }),
      ]);

      await using screen = await render(
        <RegistryContext.Provider value={registry}>
          <WorkStage>
            <WorkPet openThreadRef={null} />
          </WorkStage>
        </RegistryContext.Provider>,
      );
      await flushHost();

      const { root, hitBox } = stageParts(screen.container);
      const bubble = () =>
        screen.container.querySelector<HTMLButtonElement>('[data-work-pet-bubble="yourTurn"]')!;
      const layer = bubble().closest<HTMLElement>("[data-work-pet-bubble-layer]")!;
      expect(layer.parentElement).toBe(root);
      expect(layer.hasAttribute("data-pet-own")).toBe(true);
      expect(layer.getBoundingClientRect().height).toBe(STAGE_HEIGHT);

      const expectAbovePet = () => {
        const rootBox = root.getBoundingClientRect();
        const hit = hitBox.getBoundingClientRect();
        const box = bubble().getBoundingClientRect();
        // Inside the stage root.
        expect(box.left).toBeGreaterThanOrEqual(rootBox.left);
        expect(box.right).toBeLessThanOrEqual(rootBox.right);
        expect(box.top).toBeGreaterThanOrEqual(rootBox.top);
        // Over her head, centred on her unless the stage edge clamps it.
        expect(box.bottom).toBeLessThanOrEqual(hit.top);
        const clamped = box.left - rootBox.left <= 5 || rootBox.right - box.right <= 5;
        if (!clamped) {
          expect(Math.abs((box.left + box.right) / 2 - (hit.left + hit.right) / 2)).toBeLessThan(
            1.5,
          );
        }
        return box;
      };

      const composerTop = STAGE_HEIGHT - COMPOSER_BOTTOM - COMPOSER_HEIGHT;
      await dragPetTo(screen.container, { x: 260, footY: composerTop });
      const onComposer = expectAbovePet();

      await dragPetTo(screen.container, { x: 480, footY: STAGE_HEIGHT });
      const onFloor = expectAbovePet();
      expect(onFloor.top).toBeGreaterThan(onComposer.top);
      expect(onFloor.left).toBeGreaterThan(onComposer.left);
    });
  });

  it("AtumAttentionReport reports working count alongside waiting and finished", async () => {
    const reportAttention = vi.fn(async () => {});
    using _bridge = stubGlobal("atumWork", { reportAttention });
    const { RegistryContext } = await import("@effect/atom-react");
    const registry = makeRegistry();
    registry.set(testState.threadsAtom, [
      makeThread("t-wait", { hasPendingApprovals: true }),
      makeThread("t-run", { runtime: { status: "running", activeRunId: RunId.make("r-1") } }),
      makeThread("t-done", {
        latestRun: { status: "completed", completedAt: "2026-12-06T12:00:00.000Z" },
      }),
    ]);

    await using _screen = await render(
      <RegistryContext.Provider value={registry}>
        <AtumAttentionReport />
      </RegistryContext.Provider>,
      { router: false },
    );

    expect(reportAttention).toHaveBeenLastCalledWith({ waiting: 1, finished: 1, working: 1 });
  });
});
