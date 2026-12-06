import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { EnvironmentId, RunId, ThreadId } from "@t3tools/contracts";
import { Atom, AtomRegistry } from "effect/reactivity";
import { describe, expect, it, vi } from "vite-plus/test";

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
        <div className="relative h-64 w-96">
          <WorkPet openThreadRef={null} />
        </div>,
      );
      expect(screen.container.querySelector("[data-pet-stage-root]")).toBeNull();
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
        <div className="relative h-64 w-96">
          <WorkPet openThreadRef={null} />
        </div>,
      );
      await flushHost();
      expect(getPet).toHaveBeenCalledTimes(1);
      expect(screen.container.querySelector("[data-pet-stage-root]")).toBeNull();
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
      <div style={{ position: "relative", width: 640, height: 300 }}>
        <WorkPet openThreadRef={null} />
      </div>,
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
      <div style={{ position: "relative", width: 640, height: 300 }}>
        <WorkPet openThreadRef={null} />
      </div>,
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
      <div style={{ position: "relative", width: 640, height: 300 }}>
        <WorkPet openThreadRef={null} />
      </div>,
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
    expect(screen.container.querySelector("[data-pet-stage-root]")).not.toBeNull();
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
        <div style={{ position: "relative", width: 640, height: 300 }}>
          <WorkPet openThreadRef={null} />
        </div>
      </RegistryContext.Provider>,
      { container },
    );
    await flushHost();

    const navigateSpy = vi.spyOn(screen.router!, "navigate").mockResolvedValue(undefined as never);
    const stageRoot = screen.container.querySelector<HTMLElement>("[data-pet-stage-root]");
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
        <div style={{ position: "relative", width: 640, height: 300 }}>
          <WorkPet openThreadRef={scopeThreadRef(ENV, ThreadId.make("t-open-fail"))} />
        </div>
      </RegistryContext.Provider>,
      { container },
    );
    await flushHost();

    const stageRoot = screen.container.querySelector<HTMLElement>("[data-pet-stage-root]");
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
        <div style={{ position: "relative", width: 640, height: 300 }}>
          <WorkPet openThreadRef={null} />
        </div>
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
        <div style={{ position: "relative", width: 640, height: 300 }} />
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
        <div style={{ position: "relative", width: 640, height: 300 }}>
          <WorkPet openThreadRef={null} />
        </div>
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
      <div style={{ position: "relative", width: 640, height: 300 }}>
        <WorkPet openThreadRef={null} />
      </div>,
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
    expect(screen.container.querySelector("[data-pet-stage-root]")).toBeNull();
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
        <div style={{ position: "relative", width: 640, height: 300 }}>
          <WorkPet openThreadRef={null} />
        </div>,
        { container },
      );
      await flushHost();

      const stageRoot = screen.container.querySelector<HTMLElement>("[data-pet-stage-root]");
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
