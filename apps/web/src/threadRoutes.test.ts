import {
  createMemoryHistory,
  createRootRoute,
  createRoute,
  createRouter,
} from "@tanstack/react-router";
import { describe, expect, it } from "vite-plus/test";
import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EMPTY_ENVIRONMENT_THREAD_STATE } from "@t3tools/client-runtime/state/threads";
import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { linkedThreadRouteParams } from "./linkedThreadSurface";
import { makeThreadProjectionFixture } from "./test-fixtures";

import {
  isSettledThreadShell,
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveActiveThreadRouteRef,
  resolveColdOpenBootstrapThreadId,
  resolveThreadRouteRenderState,
  resolveThreadRouteTarget,
} from "./threadRoutes";

describe("threadRoutes", () => {
  it("matches only the thread's own route pathname", () => {
    const ref = scopeThreadRef("env-1" as never, ThreadId.make("thread-1"));

    expect(isThreadRoutePathname("/env-1/thread-1", ref)).toBe(true);
    expect(isThreadRoutePathname("/env-1/thread-1/", ref)).toBe(true);
    expect(isThreadRoutePathname("/new", ref)).toBe(false);
    expect(isThreadRoutePathname("/env-1/thread-2", ref)).toBe(false);
    expect(isThreadRoutePathname("/env-2/thread-1", ref)).toBe(false);
    expect(isThreadRoutePathname("/draft/thread-1", ref)).toBe(false);
    expect(isThreadRoutePathname("/env-1/thread-1/extra", ref)).toBe(false);

    const encodedRef = scopeThreadRef("env space" as never, ThreadId.make("mcp:example/part"));
    expect(isThreadRoutePathname("/env%20space/mcp%3Aexample%2Fpart", encodedRef)).toBe(true);
    expect(isThreadRoutePathname("/env%20space/mcp%3Aexample%2Fpart/", encodedRef)).toBe(true);
    expect(isThreadRoutePathname("/env%20space/mcp%3Aexample/part", encodedRef)).toBe(false);
    expect(isThreadRoutePathname("/env%20space/mcp%253Aexample%2Fpart", encodedRef)).toBe(false);
    expect(isThreadRoutePathname("/env%20space/mcp%ZZexample", encodedRef)).toBe(false);
    expect(isThreadRoutePathname("/env%20space/mcp%3Aexample%2Fpart/extra", encodedRef)).toBe(
      false,
    );
    expect(
      isThreadRoutePathname(
        "/env-1/mcp%253Aexample",
        scopeThreadRef("env-1" as never, ThreadId.make("mcp%3Aexample")),
      ),
    ).toBe(true);
  });

  it("matches encoded MCP thread IDs from router navigation", async () => {
    const root = createRootRoute();
    const thread = createRoute({ getParentRoute: () => root, path: "$environmentId/$threadId" });
    const newThread = createRoute({ getParentRoute: () => root, path: "new" });
    const router = createRouter({
      routeTree: root.addChildren([thread, newThread]),
      history: createMemoryHistory({ initialEntries: ["/new"] }),
    });
    await router.load();
    const ref = scopeThreadRef("local" as never, ThreadId.make("mcp:example"));
    await router.navigate({
      to: "/$environmentId/$threadId",
      params: { environmentId: ref.environmentId, threadId: ref.threadId },
    });
    expect(router.state.location.pathname).toBe("/local/mcp%3Aexample");
    expect(router.state.matches.at(-1)?.params).toEqual(ref);
    expect(isThreadRoutePathname(router.state.location.pathname, ref)).toBe(true);
    await router.navigate({ to: "/new" });
    expect(isThreadRoutePathname(router.state.location.pathname, ref)).toBe(false);
  });

  it("does not take a linked environment's thread route for a thread this client can open", () => {
    // The layout reads every match's params untyped, as here.
    const params: Record<string, string> = linkedThreadRouteParams({
      viaEnvironmentId: "env-1" as never,
      environmentId: "env-2" as never,
      threadId: ThreadId.make("thread-there"),
    });

    expect(resolveThreadRouteTarget(params)).toBeNull();
  });

  it("resolves the backing thread while a draft route is being promoted", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        environmentId: "env-1" as never,
        threadId: ThreadId.make("draft-thread"),
        promotedTo: scopeThreadRef("env-2" as never, ThreadId.make("server-thread")),
      }),
    ).toEqual({
      environmentId: "env-2",
      threadId: "server-thread",
    });
    expect(
      resolveActiveThreadRouteRef(
        target,
        null,
        scopeThreadRef("env-2" as never, ThreadId.make("server-thread")),
      ),
    ).toEqual({ environmentId: "env-2", threadId: "server-thread" });
  });

  it("does not treat a draft's reserved thread ref as an active sidebar thread", () => {
    const target = resolveThreadRouteTarget({ draftId: "draft-1" });

    expect(
      resolveActiveThreadRouteRef(target, {
        environmentId: "env-1" as never,
        threadId: ThreadId.make("draft-thread"),
        promotedTo: null,
      }),
    ).toBeNull();
  });

  it.each([
    { status: "cached", source: "server thread" },
    { status: "cached", source: "draft" },
  ] as const)(
    "keeps available $source visible while the shell is $status",
    ({ status, source }) => {
      expect(
        resolveThreadRouteRenderState({
          bootstrapComplete: isThreadRouteSnapshotAuthoritative(status),
          serverThreadExists: source === "server thread",
          serverThreadDeleted: false,
          unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
          draftThreadExists: source === "draft",
        }),
      ).toBe("ready");
    },
  );

  it("distinguishes bootstrap loading from a missing thread", () => {
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: false,
        serverThreadExists: false,
        serverThreadDeleted: false,
        unlistedThreadDetail: { ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "deleted" },
        draftThreadExists: false,
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: true,
        serverThreadExists: false,
        serverThreadDeleted: false,
        unlistedThreadDetail: { ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "deleted" },
        draftThreadExists: false,
      }),
    ).toBe("missing");
  });

  it("opens an unlisted server thread once its detail arrives, without waiting for the shell", () => {
    const route = {
      bootstrapComplete: isThreadRouteSnapshotAuthoritative("live"),
      serverThreadExists: false,
      serverThreadDeleted: false,
      draftThreadExists: false,
    };

    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "synchronizing",
        },
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "synchronizing",
          error: Option.some("Connection interrupted"),
        },
      }),
    ).toBe("loading");
    expect(
      resolveThreadRouteRenderState({
        ...route,
        unlistedThreadDetail: {
          ...EMPTY_ENVIRONMENT_THREAD_STATE,
          status: "live",
          data: Option.some(makeThreadProjectionFixture()),
        },
      }),
    ).toBe("ready");
  });

  it.each(["missing", "deleted", "archived"] as const)(
    "redirects an unlisted thread only after detail confirms it is %s",
    (outcome) => {
      const route = {
        bootstrapComplete: isThreadRouteSnapshotAuthoritative("live"),
        serverThreadExists: false,
        serverThreadDeleted: false,
        draftThreadExists: false,
      };
      expect(
        resolveThreadRouteRenderState({
          ...route,
          unlistedThreadDetail: {
            ...EMPTY_ENVIRONMENT_THREAD_STATE,
            status: "synchronizing",
          },
        }),
      ).toBe("loading");

      const projection = makeThreadProjectionFixture();
      const removedAt = DateTime.makeUnsafe("2026-01-02T00:00:00Z");
      expect(
        resolveThreadRouteRenderState({
          ...route,
          unlistedThreadDetail:
            outcome === "missing"
              ? { ...EMPTY_ENVIRONMENT_THREAD_STATE, status: "deleted" }
              : {
                  ...EMPTY_ENVIRONMENT_THREAD_STATE,
                  status: "live",
                  data: Option.some({
                    ...projection,
                    thread: {
                      ...projection.thread,
                      deletedAt: outcome === "deleted" ? removedAt : null,
                      archivedAt: outcome === "archived" ? removedAt : null,
                    },
                  }),
                },
        }),
      ).toBe("missing");
    },
  );

  it("waits for the live shell before redirecting a deleted thread", () => {
    expect(
      resolveThreadRouteRenderState({
        bootstrapComplete: isThreadRouteSnapshotAuthoritative("cached"),
        serverThreadExists: true,
        serverThreadDeleted: true,
        unlistedThreadDetail: EMPTY_ENVIRONMENT_THREAD_STATE,
        draftThreadExists: false,
      }),
    ).toBe("loading");
  });

  it("avoids auto-landing on a settled bootstrap thread when active threads or drafts are available", () => {
    const environmentId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-work");
    const settledId = ThreadId.make("thread-settled-10d");
    const olderActiveId = ThreadId.make("thread-active-older");
    const newerActiveId = ThreadId.make("thread-active-newer");
    const makeThread = (overrides: {
      id: ThreadId;
      updatedAt: string;
      settledAt?: string | null;
      settledOverride?: "settled" | "active" | null;
    }) => ({
      id: overrides.id,
      environmentId,
      projectId,
      updatedAt: overrides.updatedAt,
      settledAt: overrides.settledAt ?? null,
      settledOverride: overrides.settledOverride ?? null,
      archivedAt: null,
      deletedAt: null,
      lineage: { relationshipToParent: null, sideChat: false },
    });

    const settled = makeThread({
      id: settledId,
      updatedAt: "2026-11-28T10:00:00.000Z",
      settledAt: "2026-11-28T10:00:00.000Z",
      settledOverride: "settled",
    });
    const olderActive = makeThread({ id: olderActiveId, updatedAt: "2026-12-07T10:00:00.000Z" });
    const newerActive = makeThread({ id: newerActiveId, updatedAt: "2026-12-08T10:00:00.000Z" });

    expect(isSettledThreadShell(settled)).toBe(true);
    expect(isSettledThreadShell(newerActive)).toBe(false);

    // Unsettled bootstrap target stays selected.
    expect(
      resolveColdOpenBootstrapThreadId({
        environmentId,
        projectId,
        bootstrapThreadId: olderActiveId,
        bootstrapThread: olderActive,
        threads: [settled, olderActive, newerActive],
      }),
    ).toBe(olderActiveId);

    // Settled bootstrap target falls back to the most recent active thread.
    expect(
      resolveColdOpenBootstrapThreadId({
        environmentId,
        projectId,
        bootstrapThreadId: settledId,
        bootstrapThread: settled,
        threads: [settled, olderActive, newerActive],
      }),
    ).toBe(newerActiveId);

    // When all project threads are settled, returns null so the index route opens a clean draft.
    expect(
      resolveColdOpenBootstrapThreadId({
        environmentId,
        projectId,
        bootstrapThreadId: settledId,
        bootstrapThread: settled,
        threads: [settled],
      }),
    ).toBeNull();
  });
});
