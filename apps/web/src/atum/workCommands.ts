import { dispatchMenuAction } from "../shortcuts/dispatcher";
import { runCommand } from "./overrides/patchedDispatcher";
import { isCommandPaletteOpen, openCommandPalette } from "../commandPaletteBus";
import { dispatchSnapShotComposerFocus } from "../lib/desktopSnapShot";
import { canNavigateHistory, navigateHistory } from "../navigationHistory";
import { toggleAtumRightPanel } from "./rightPanel";
import { openRelayApproval } from "./relayApproval";
import { requestSettingsClose, type SettingsCloseAnswer } from "./hostSettings";
import { openHostSettingsPage, type HostSettingsPageOptions } from "./hostSettingsNavigation";
import type { AppRouter } from "../router";

/** The commands Atum's title band offers as buttons over the roster column. */
// Atum's plus menu maps T3's pencil: New thread, New thread in a worktree, Add project. The window's
// ← → step T3's own history first (history.back / history.forward), as they step Drive's folders.
export const ATUM_BAND_COMMANDS = [
  "sidebar.toggle",
  "chat.new",
  "chat.newWorktree",
  "project.add",
  "history.back",
  "history.forward",
  "rightPanel.toggle",
] as const;
export type AtumBandCommand = (typeof ATUM_BAND_COMMANDS)[number];

declare global {
  interface Window {
    atumWorkCommands?: {
      run(command: string): boolean;
      openRelayApproval?(threadId: string, runId: string): Promise<boolean>;
      /** Opens a Work settings page by name, in place; `machine: 'local'` targets this Mac. */
      openSettings?(page: string, options?: HostSettingsPageOptions): Promise<boolean>;
      /** Asks the mounted settings dialog to close by its own rules (host Back). */
      requestSettingsClose?(): SettingsCloseAnswer;
    };
  }
}

export function runAtumBandCommand(command: string): boolean {
  if (command === "history.back" || command === "history.forward") {
    const direction = command === "history.back" ? "back" : "forward";
    if (!canNavigateHistory(direction)) return false;
    navigateHistory(direction);
    return true;
  }
  if (command === "rightPanel.toggle") return toggleAtumRightPanel();
  if (command === "sidebar.toggle") {
    dispatchMenuAction(command);
    return true;
  }
  if (command === "project.add") {
    openCommandPalette({ open: "add-project" });
    return true;
  }
  const worktree = command === "chat.newWorktree";
  if ((command !== "chat.new" && !worktree) || !runCommand("chat.new")) return false;
  // On an empty draft T3 reuses it, so the press would show nothing: land the caret in its composer.
  // In a worktree: the composer's own workspace picker opens, where a new worktree is one choice.
  window.requestAnimationFrame(() => {
    if (isCommandPaletteOpen()) return;
    if (worktree) runCommand("composer.workspace");
    else dispatchSnapShotComposerFocus();
  });
  return true;
}

export function installAtumWorkCommands(router?: AppRouter): () => void {
  const bridge = {
    run: runAtumBandCommand,
    requestSettingsClose,
    ...(router
      ? {
          openRelayApproval: (threadId: string, runId: string) =>
            openRelayApproval(router, threadId, runId),
          openSettings: (page: string, options?: HostSettingsPageOptions) =>
            openHostSettingsPage(router, page, options),
        }
      : {}),
  };
  window.atumWorkCommands = bridge;
  return () => {
    if (window.atumWorkCommands === bridge) delete window.atumWorkCommands;
  };
}
