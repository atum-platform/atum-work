import { assert, it } from "@effect/vitest";
import { ProjectId, ThreadId } from "@t3tools/contracts";

import * as ServerStartupHelpers from "./atum/serverStartupHelpers.ts";

it("selectBootstrapThread prefers the most recent unsettled thread and avoids stranding on settled threads", () => {
  const projectId = ProjectId.make("project-work");
  const otherProjectId = ProjectId.make("project-other");
  const rootLineage = (id: ThreadId) => ({
    relationshipToParent: null,
    parentThreadId: null,
    rootThreadId: id,
    sideChat: false,
  });
  const entry = (overrides: {
    id: string;
    projectId?: ProjectId;
    settledAt?: string | null;
    settledOverride?: "settled" | "active" | null;
  }) => {
    const id = ThreadId.make(overrides.id);
    return {
      id,
      projectId: overrides.projectId ?? projectId,
      lineage: rootLineage(id),
      settledAt: overrides.settledAt ?? null,
      settledOverride: overrides.settledOverride ?? null,
    };
  };

  // listActiveShellIndex() is ordered updated_at ASC (oldest first).
  const oldSettled = entry({
    id: "thread-settled-10d",
    settledAt: "2026-11-28T10:00:00Z",
    settledOverride: "settled",
  });
  const olderActive = entry({ id: "thread-active-1" });
  const newerActive = entry({ id: "thread-active-2" });
  const otherProjectActive = entry({ id: "thread-other", projectId: otherProjectId });

  assert.deepStrictEqual(
    ServerStartupHelpers.selectBootstrapThread(
      [oldSettled, olderActive, newerActive, otherProjectActive],
      projectId,
    ),
    {
      hasProjectThreads: true,
      thread: newerActive,
    },
  );

  // When every thread in the project is settled, do not strand on a settled thread (and report
  // hasProjectThreads=true so startup does not spawn a spurious server thread).
  assert.deepStrictEqual(
    ServerStartupHelpers.selectBootstrapThread([oldSettled, otherProjectActive], projectId),
    {
      hasProjectThreads: true,
      thread: undefined,
    },
  );

  assert.deepStrictEqual(
    ServerStartupHelpers.selectBootstrapThread([otherProjectActive], projectId),
    {
      hasProjectThreads: false,
      thread: undefined,
    },
  );
});
