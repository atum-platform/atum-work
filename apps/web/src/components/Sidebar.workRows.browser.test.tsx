import "~/index.css";
import {
  DEFAULT_CLIENT_SETTINGS,
  EnvironmentId,
  ProjectId,
  ThreadId,
  type ScopedThreadRef,
} from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";

import { render } from "../../test/render";
import { makeThreadFixture } from "../test-fixtures";
import { useHandleNewThread } from "../hooks/useHandleNewThread";
import { useNowMinute } from "../hooks/useNowMinute";
import { __setClientSettingsForTests, getClientSettings } from "../hooks/useSettings";
import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { useProjects, useQuietThreadShells } from "../state/entities";
import type { Project } from "../types";
import Sidebar from "./Sidebar";
import { SidebarProvider } from "./ui/sidebar";

const surface = vi.hoisted(() => ({ mode: "work" as "work" | "code" }));

vi.mock(import("~/atum/surfaceMode"), async (importOriginal) => ({
  ...(await importOriginal()),
  isAtumWorkBuild: true,
  useActiveAtumSurfaceMode: () => surface.mode,
}));
vi.mock("../state/entities", { spy: true });
vi.mock("../hooks/useHandleNewThread", { spy: true });
vi.mock("../hooks/useNowMinute", { spy: true });
vi.mock("../hooks/useThreadRouteTarget", { spy: true });
vi.mock("./sidebar/SidebarChrome", () => ({
  SidebarChromeHeader: () => null,
  SidebarChromeFooter: () => null,
}));

const environmentId = EnvironmentId.make("local");
const project: Project = {
  id: ProjectId.make("brand-launch"),
  environmentId,
  title: "Brand launch",
  workspaceRoot: "/projects/brand-launch",
  repositoryIdentity: null,
  defaultModelSelection: null,
  createdAt: "2026-01-01T00:00:00.000Z",
  updatedAt: "2026-01-01T00:00:00.000Z",
  scripts: [],
};

describe("Work-mode sidebar rows", () => {
  it.each(["work", "code"] as const)(
    "keeps T3's card in %s mode and shows issue badges only in Code mode",
    async (mode) => {
      surface.mode = mode;
      using stack = new DisposableStack();
      const previousSettings = getClientSettings();
      stack.defer(() => __setClientSettingsForTests(previousSettings));
      __setClientSettingsForTests({ ...DEFAULT_CLIENT_SETTINGS, boringSidebarEnabled: false });
      const thread = {
        ...makeThreadFixture({
          environmentId,
          id: ThreadId.make("thread-launch"),
          projectId: project.id,
          title: "Spring catalogue plan",
        }),
        issues: [
          {
            tracker: "github",
            host: "github.com",
            scope: "acme/site",
            key: "12",
            displayKey: "#12",
            title: "Catalogue copy",
            projectId: project.id,
            url: "https://github.com/acme/site/issues/12",
            source: "manual",
            linkedAt: "2026-01-01T00:00:00.000Z",
          },
        ],
      } as never;
      const routeThreadRef: ScopedThreadRef = { environmentId, threadId: ThreadId.make("other") };
      vi.mocked(useNowMinute).mockReturnValue("2026-01-01T00:00");
      vi.mocked(useProjects).mockReturnValue([project]);
      vi.mocked(useQuietThreadShells).mockReturnValue([thread]);
      vi.mocked(useThreadRouteTarget).mockReturnValue({
        kind: "server",
        threadRef: routeThreadRef,
      });
      vi.mocked(useHandleNewThread).mockReturnValue({
        activeDraftThread: null,
        activeThread: null,
        defaultProjectRef: { environmentId, projectId: project.id },
        defaultProjectFallbackReady: true,
        handleNewThread: vi.fn().mockResolvedValue(null),
        routeDraftId: null,
        routeThreadRef: null,
      });

      await using screen = await render(
        <SidebarProvider>
          <Sidebar routeReveal={{ observedKey: null, pendingKey: null }} />
        </SidebarProvider>,
      );

      const row = screen.getByTestId("sidebar-row-card");
      await expect.element(row).toBeVisible();
      await expect.element(row.getByText("Spring catalogue plan")).toBeVisible();
      // T3's card names the thread's project above its title in both modes.
      await expect.element(row.getByText("Brand launch")).toBeVisible();
      const issueBadge = row.getByRole("button", { name: /^Issue #12/ });
      if (mode === "work") {
        await expect.element(issueBadge).not.toBeInTheDocument();
      } else {
        await expect.element(issueBadge).toBeVisible();
      }
    },
  );
});
