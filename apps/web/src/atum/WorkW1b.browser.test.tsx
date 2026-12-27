import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import { RightPanelTabs, type RightPanelTabsProps } from "~/atum/overrides/patchedExports";
import { SharedTooltipProvider } from "~/components/ui/shared-tooltip";
import type { RightPanelSurface } from "./overrides/patchedRightPanelStore";
import { render } from "../../test/render";
import { WorkMissingFileState } from "./WorkMissingFileState";
import { missingFileRenderer } from "./seams";
import { useWorkFileViewStore } from "./workPanel";

const envId = EnvironmentId.make("env-w1b-browser");
const threadRef = scopeThreadRef(envId, ThreadId.make("thread-w1b-browser"));

function buildRightPanelTabsProps(
  overrides: Partial<RightPanelTabsProps> = {},
): RightPanelTabsProps {
  const noop = () => {};
  const fileSurface: RightPanelSurface = {
    id: "file:decks/Deck.pptx",
    kind: "file",
    relativePath: "decks/Deck.pptx",
    revealLine: null,
    revealRequestId: 0,
  };
  return {
    mode: "inline",
    keybindings: [],
    getShortcutContext: () => ({
      terminalFocus: false,
      terminalOpen: false,
      previewFocus: false,
      previewOpen: true,
      isWeb: true,
      isDesktop: false,
    }),
    surfaces: [fileSurface],
    environmentId: envId,
    threadRef,
    surfaceMode: "work",
    activeSurfaceId: fileSurface.id,
    pendingSurfaceIds: new Set(),
    previewSessions: {},
    desktopByTabId: {},
    terminalLabelsById: new Map(),
    onActivate: noop,
    onCloseSurface: noop,
    onCloseSelectedSurfaces: noop,
    onCloseOtherSurfaces: noop,
    onCloseSurfacesToRight: noop,
    onCloseAllSurfaces: noop,
    onCopyFilePath: noop,
    onAddBrowser: noop,
    onAddBrowserInProfile: noop,
    onAddTerminal: noop,
    onAddDiff: noop,
    onAddFiles: noop,
    onAddPullRequest: noop,
    onAddPullRequests: noop,
    onAddDevice: noop,
    browserAvailable: true,
    terminalAvailable: true,
    diffAvailable: true,
    filesAvailable: true,
    pullRequestAvailable: true,
    pullRequestsAvailable: true,
    deviceAvailable: true,
    children: <div data-testid="tab-body">Content</div>,
    ...overrides,
  };
}

describe("W1b browser behavior: missing-file tab state & document tab titles", () => {
  it("renders honest missing-file state with Find in Drive and Close actions in Work mode, and returns null in Code mode", async () => {
    useWorkFileViewStore.setState({ byFileKey: {}, hydratedThreads: {} });
    const onFindInDrive = vi.fn();
    const onClose = vi.fn();

    // Code mode stays stock (seam returns null).
    expect(
      missingFileRenderer(
        { relativePath: "decks/Q4 Investor Pitch.pptx", onFindInDrive, onClose },
        "code",
      ),
    ).toBeNull();

    await using screen = await render(
      <WorkMissingFileState
        relativePath="decks/Q4 Investor Pitch.pptx"
        onFindInDrive={onFindInDrive}
        onClose={onClose}
      />,
    );

    await expect.element(screen.getByText("This file was moved or deleted")).toBeVisible();
    await expect.element(screen.getByText("decks/Q4 Investor Pitch.pptx")).toBeVisible();

    await userEvent.click(screen.getByRole("button", { name: "Find in Drive" }));
    expect(onFindInDrive).toHaveBeenCalledTimes(1);

    await userEvent.click(screen.getByRole("button", { name: "Close" }));
    expect(onClose).toHaveBeenCalledTimes(1);
  });

  it("shows extracted document title on Work file tabs with filename tooltip, while Code mode keeps stock filename", async () => {
    useWorkFileViewStore.setState({ byFileKey: {}, hydratedThreads: {} });
    useWorkFileViewStore
      .getState()
      .setDocumentTitle(threadRef, "decks/Deck.pptx", "Q4 Investor Pitch");

    // Work mode displays the document title instead of raw Deck.pptx.
    {
      await using workScreen = await render(
        <SharedTooltipProvider>
          <RightPanelTabs {...buildRightPanelTabsProps({ surfaceMode: "work" })} />
        </SharedTooltipProvider>,
      );
      await expect.element(workScreen.getByText("Q4 Investor Pitch")).toBeVisible();
      await expect.element(workScreen.getByText("Deck.pptx")).not.toBeInTheDocument();

      // Hovering reveals the filename in the shared tooltip portal.
      await userEvent.hover(workScreen.getByText("Q4 Investor Pitch"));
      await expect.element(page.getByText("Deck.pptx")).toBeVisible();
    }

    // Code mode ignores documentTitle and renders stock basename Deck.pptx.
    await using codeScreen = await render(
      <SharedTooltipProvider>
        <RightPanelTabs {...buildRightPanelTabsProps({ surfaceMode: "code" })} />
      </SharedTooltipProvider>,
    );
    await expect.element(codeScreen.getByText("Deck.pptx")).toBeVisible();
    await expect.element(codeScreen.getByText("Q4 Investor Pitch")).not.toBeInTheDocument();
  });
});
