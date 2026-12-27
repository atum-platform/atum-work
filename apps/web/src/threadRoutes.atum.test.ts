import { EnvironmentId, ProjectId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  isSettledThreadShell,
  resolveColdOpenBootstrapThreadId,
  stepColdOpenAutoLandedTarget,
} from "./atum/coldOpenBootstrap";

describe("threadRoutes (Atum cold-open)", () => {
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
      relationshipToParent?: "fork" | "subagent" | null;
    }) => ({
      id: overrides.id,
      environmentId,
      projectId,
      updatedAt: overrides.updatedAt,
      settledAt: overrides.settledAt ?? null,
      settledOverride: overrides.settledOverride ?? null,
      archivedAt: null,
      deletedAt: null,
      lineage: {
        relationshipToParent: overrides.relationshipToParent ?? null,
        parentThreadId: overrides.relationshipToParent ? settledId : null,
        rootThreadId: overrides.relationshipToParent ? settledId : overrides.id,
        sideChat: false,
      },
    });

    const settled = makeThread({
      id: settledId,
      updatedAt: "2026-11-28T10:00:00.000Z",
      settledAt: "2026-11-28T10:00:00.000Z",
      settledOverride: "settled",
    });
    const olderActive = makeThread({ id: olderActiveId, updatedAt: "2026-12-07T10:00:00.000Z" });
    const newerActive = makeThread({ id: newerActiveId, updatedAt: "2026-12-08T10:00:00.000Z" });
    const activeFork = makeThread({
      id: ThreadId.make("thread-active-fork"),
      updatedAt: "2026-12-08T11:00:00.000Z",
      relationshipToParent: "fork",
    });
    const activeSubagent = makeThread({
      id: ThreadId.make("thread-active-subagent"),
      updatedAt: "2026-12-08T12:00:00.000Z",
      relationshipToParent: "subagent",
    });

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

    // Settled bootstrap target falls back to the most recent active listed thread (including forks, excluding subagents).
    expect(
      resolveColdOpenBootstrapThreadId({
        environmentId,
        projectId,
        bootstrapThreadId: settledId,
        bootstrapThread: settled,
        threads: [settled, olderActive, newerActive, activeFork, activeSubagent],
      }),
    ).toBe(activeFork.id);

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

  it("disarms startup auto-landed tracking on first live shell hydration or navigation, never on a cached shell", () => {
    const environmentId = EnvironmentId.make("env-local");
    const projectId = ProjectId.make("proj-work");
    const threadId = ThreadId.make("thread-startup");
    const target = { environmentId, projectId, threadId };
    const threadPath = `/${environmentId}/${threadId}`;
    const otherPath = `/${environmentId}/thread-other`;

    // Still loading shell while on startup target: stays armed, does not redirect.
    expect(
      stepColdOpenAutoLandedTarget({
        target,
        pathname: threadPath,
        shellIsAuthoritative: false,
        shell: null,
      }),
    ).toEqual({
      nextTarget: target,
      settledTargetToRedirect: null,
    });

    // Cached (non-authoritative) IndexedDB active row must NOT disarm startup tracking before live data arrives.
    const afterCachedActive = stepColdOpenAutoLandedTarget({
      target,
      pathname: threadPath,
      shellIsAuthoritative: false,
      shell: { settledAt: null, settledOverride: null },
    });
    expect(afterCachedActive).toEqual({
      nextTarget: target,
      settledTargetToRedirect: null,
    });

    // Once the live shell arrives reporting that thread settled, it redirects once and clears.
    expect(
      stepColdOpenAutoLandedTarget({
        target: afterCachedActive.nextTarget,
        pathname: threadPath,
        shellIsAuthoritative: true,
        shell: { settledAt: "2026-11-28T10:00:00.000Z", settledOverride: "settled" },
      }),
    ).toEqual({
      nextTarget: null,
      settledTargetToRedirect: target,
    });

    // First live (authoritative) shell hydrates as active -> clears target permanently.
    const afterActiveHydration = stepColdOpenAutoLandedTarget({
      target,
      pathname: threadPath,
      shellIsAuthoritative: true,
      shell: { settledAt: null, settledOverride: null },
    });
    expect(afterActiveHydration).toEqual({
      nextTarget: null,
      settledTargetToRedirect: null,
    });

    // Later, the user leaves, the thread settles, and the user explicitly reopens it:
    // because target was cleared, it must never redirect away.
    expect(
      stepColdOpenAutoLandedTarget({
        target: afterActiveHydration.nextTarget,
        pathname: threadPath,
        shellIsAuthoritative: true,
        shell: { settledAt: "2026-12-08T12:00:00.000Z", settledOverride: "settled" },
      }),
    ).toEqual({
      nextTarget: null,
      settledTargetToRedirect: null,
    });

    // Navigating away while shell is still cached/loading also clears target immediately.
    const afterLeaving = stepColdOpenAutoLandedTarget({
      target,
      pathname: otherPath,
      shellIsAuthoritative: false,
      shell: { settledAt: null, settledOverride: null },
    });
    expect(afterLeaving).toEqual({
      nextTarget: null,
      settledTargetToRedirect: null,
    });
    expect(
      stepColdOpenAutoLandedTarget({
        target: afterLeaving.nextTarget,
        pathname: threadPath,
        shellIsAuthoritative: true,
        shell: { settledAt: "2026-12-08T12:00:00.000Z", settledOverride: "settled" },
      }),
    ).toEqual({
      nextTarget: null,
      settledTargetToRedirect: null,
    });
  });
});
