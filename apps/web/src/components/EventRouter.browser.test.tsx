import {
  EnvironmentId,
  ProjectId,
  type ScopedThreadRef,
  type ServerLifecycleWelcomePayload,
  ThreadId,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { act, render } from "../../test/render";

type MockThreadShell = {
  readonly id: ThreadId;
  readonly environmentId: EnvironmentId;
  readonly projectId: ProjectId;
  readonly updatedAt: string;
  readonly settledAt: string | null;
  readonly settledOverride: "settled" | "active" | null;
  readonly archivedAt: null;
  readonly deletedAt: null;
  readonly lineage: {
    readonly relationshipToParent: null;
    readonly parentThreadId: null;
    readonly rootThreadId: ThreadId;
    readonly sideChat: false;
  };
};

const state = vi.hoisted(() => {
  const listeners = new Set<() => void>();
  let welcome: ServerLifecycleWelcomePayload | null = null;
  let shells: ReadonlyArray<MockThreadShell> = [];
  let shellStatus: "connecting" | "cached" | "live" | "stale" | null = "live";
  const notify = () => {
    for (const listener of listeners) listener();
  };
  return {
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => void listeners.delete(listener);
    },
    getWelcome: () => welcome,
    setWelcome: (next: ServerLifecycleWelcomePayload | null) => {
      welcome = next;
      notify();
    },
    getShells: () => shells,
    setShells: (next: ReadonlyArray<MockThreadShell>) => {
      shells = next;
      notify();
    },
    getShellStatus: () => shellStatus,
    setShellStatus: (next: "connecting" | "cached" | "live" | "stale" | null) => {
      shellStatus = next;
      notify();
    },
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Drive server welcome and shell hydration separately against the real router.
vi.mock(import("~/state/shell"), async (original) => {
  const actual = await original();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useEnvironmentShellStatus: (environmentId: EnvironmentId | null) => {
      const status = useSyncExternalStore(state.subscribe, state.getShellStatus);
      return environmentId === null ? null : (status as never);
    },
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Drive server welcome and shell hydration separately against the real router.
vi.mock(import("~/state/server"), async (original) => {
  const actual = await original();
  return {
    ...actual,
    primaryServerConfigAtom: (await import("effect/reactivity")).Atom.make(null) as never,
    primaryServerWelcomeAtom: "welcome" as never,
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Drive server welcome and shell hydration separately against the real router.
vi.mock(import("@effect/atom-react"), async (original) => {
  const actual = await original();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    useAtomValue: ((atom: unknown) => {
      if (atom === "welcome") {
        return useSyncExternalStore(state.subscribe, state.getWelcome);
      }
      return actual.useAtomValue(atom as never);
    }) as typeof actual.useAtomValue,
  };
});

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Drive server welcome and shell hydration separately against the real router.
vi.mock(import("~/state/entities"), async (original) => {
  const actual = await original();
  const { useSyncExternalStore } = await import("react");
  return {
    ...actual,
    readProject: () => null,
    readThreadShell: (ref: ScopedThreadRef) =>
      (state
        .getShells()
        .find((shell) => shell.environmentId === ref.environmentId && shell.id === ref.threadId) ??
        null) as never,
    readThreadShells: () => state.getShells() as never,
    useQuietThreadShell: (ref: ScopedThreadRef | null) => {
      const shells = useSyncExternalStore(state.subscribe, state.getShells);
      return (
        ref === null
          ? null
          : (shells.find(
              (shell) => shell.environmentId === ref.environmentId && shell.id === ref.threadId,
            ) ?? null)
      ) as never;
    },
  };
});

import { EventRouter } from "~/atum/overrides/patchedRoot";

function withEventRouterFixture(): Disposable {
  state.setWelcome(null);
  state.setShells([]);
  state.setShellStatus("live");
  return {
    [Symbol.dispose]() {
      state.setWelcome(null);
      state.setShells([]);
      state.setShellStatus("live");
    },
  };
}

function makeShell(input: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  id: ThreadId;
  updatedAt: string;
  settledAt?: string | null;
  settledOverride?: "settled" | "active" | null;
}): MockThreadShell {
  return {
    id: input.id,
    environmentId: input.environmentId,
    projectId: input.projectId,
    updatedAt: input.updatedAt,
    settledAt: input.settledAt ?? null,
    settledOverride: input.settledOverride ?? null,
    archivedAt: null,
    deletedAt: null,
    lineage: {
      relationshipToParent: null,
      parentThreadId: null,
      rootThreadId: input.id,
      sideChat: false,
    },
  };
}

function makeWelcome(input: {
  environmentId: EnvironmentId;
  projectId: ProjectId;
  threadId: ThreadId;
}): ServerLifecycleWelcomePayload {
  return {
    environment: {
      environmentId: input.environmentId,
      label: "Local",
      platform: { os: "darwin", arch: "arm64" },
      serverVersion: "0.1.35",
      capabilities: {
        terminal: true,
        attachmentUploads: true,
        modelCatalogRefresh: true,
      },
    },
    cwd: "/workspace",
    projectName: "work",
    bootstrapProjectId: input.projectId,
    bootstrapThreadId: input.threadId,
  } as unknown as ServerLifecycleWelcomePayload;
}

describe("EventRouter cold-open settled-thread guard", () => {
  it("does not override a later explicit reopen of a startup thread after it settles", async () => {
    using _fixture = withEventRouterFixture();
    const environmentId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-work");
    const startupId = ThreadId.make("thread-startup");
    const otherId = ThreadId.make("thread-other");

    await using screen = await render(<EventRouter skipInitialBootstrapNavigation={false} />, {
      router: "/",
    });
    const router = screen.router!;

    // 1. Cold open receives welcome before shell rows hydrate -> lands on startupId.
    act(() => {
      state.setWelcome(makeWelcome({ environmentId, projectId, threadId: startupId }));
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${startupId}`);
    });

    // 2. Shell hydrates with startupId active -> startup marker is consumed.
    const otherShell = makeShell({
      environmentId,
      projectId,
      id: otherId,
      updatedAt: "2026-12-08T11:00:00.000Z",
    });
    act(() => {
      state.setShells([
        makeShell({
          environmentId,
          projectId,
          id: startupId,
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
        otherShell,
      ]);
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${startupId}`);
    });

    // 3. User navigates to another thread, then startupId settles.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: otherId },
    });
    expect(router.state.location.pathname).toBe(`/${environmentId}/${otherId}`);

    act(() => {
      state.setShells([
        makeShell({
          environmentId,
          projectId,
          id: startupId,
          updatedAt: "2026-12-08T10:00:00.000Z",
          settledAt: "2026-12-08T12:00:00.000Z",
          settledOverride: "settled",
        }),
        otherShell,
      ]);
    });

    // 4. User explicitly reopens the now-settled thread -> must stay on it without redirecting.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: startupId },
    });
    expect(router.state.location.pathname).toBe(`/${environmentId}/${startupId}`);
  });

  it("redirects once if an older server's auto-landed bootstrap thread hydrates as settled, then allows explicit reopen", async () => {
    using _fixture = withEventRouterFixture();
    const environmentId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-work");
    const settledId = ThreadId.make("thread-settled-10d");
    const activeId = ThreadId.make("thread-active");

    await using screen = await render(<EventRouter skipInitialBootstrapNavigation={false} />, {
      router: "/",
    });
    const router = screen.router!;

    act(() => {
      state.setWelcome(makeWelcome({ environmentId, projectId, threadId: settledId }));
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${settledId}`);
    });

    // Shell hydrates showing settledId is already settled while activeId is active -> redirects once.
    act(() => {
      state.setShells([
        makeShell({
          environmentId,
          projectId,
          id: settledId,
          updatedAt: "2026-11-28T10:00:00.000Z",
          settledAt: "2026-11-28T10:00:00.000Z",
          settledOverride: "settled",
        }),
        makeShell({
          environmentId,
          projectId,
          id: activeId,
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
      ]);
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${activeId}`);
    });

    // Explicitly clicking the settled thread afterward stays on it.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: settledId },
    });
    expect(router.state.location.pathname).toBe(`/${environmentId}/${settledId}`);
  });

  it("keeps the startup redirect armed through a cached active shell until live shell arrives", async () => {
    using _fixture = withEventRouterFixture();
    state.setShellStatus("connecting");
    const environmentId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-work");
    const settledId = ThreadId.make("thread-cached-active");
    const activeId = ThreadId.make("thread-live-active");

    await using screen = await render(<EventRouter skipInitialBootstrapNavigation={false} />, {
      router: "/",
    });
    const router = screen.router!;

    // 1. Older server welcome lands before IndexedDB cache loads.
    act(() => {
      state.setWelcome(makeWelcome({ environmentId, projectId, threadId: settledId }));
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${settledId}`);
    });

    // 2. IndexedDB hydrates a stale cached active row -> must NOT disarm the startup guard.
    act(() => {
      state.setShellStatus("cached");
      state.setShells([
        makeShell({
          environmentId,
          projectId,
          id: settledId,
          updatedAt: "2026-11-28T10:00:00.000Z",
        }),
        makeShell({
          environmentId,
          projectId,
          id: activeId,
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
      ]);
    });
    expect(router.state.location.pathname).toBe(`/${environmentId}/${settledId}`);

    // 3. Live shell arrives reporting the thread settled -> redirects once to activeId.
    act(() => {
      state.setShellStatus("live");
      state.setShells([
        makeShell({
          environmentId,
          projectId,
          id: settledId,
          updatedAt: "2026-11-28T10:00:00.000Z",
          settledAt: "2026-11-28T10:00:00.000Z",
          settledOverride: "settled",
        }),
        makeShell({
          environmentId,
          projectId,
          id: activeId,
          updatedAt: "2026-12-08T10:00:00.000Z",
        }),
      ]);
    });
    await vi.waitFor(() => {
      expect(router.state.location.pathname).toBe(`/${environmentId}/${activeId}`);
    });

    // 4. Explicit reopen of the settled thread afterward stays on it.
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId, threadId: settledId },
    });
    expect(router.state.location.pathname).toBe(`/${environmentId}/${settledId}`);
  });
});
