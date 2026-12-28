/**
 * Which face of T3's root screen a native header or column belongs to (P3 native chrome). On iPhone
 * the root card is the `Home` route: it shows the selected tab's list, or T3's Settings list while
 * the `Settings` route is open above it (`native/workspace-stack-projection.ts`).
 */
import { NavigationRouteContext } from "@react-navigation/native";
import { use } from "react";

import { usePaneRole } from "../../components/ui/Pane";
import { useAdaptiveWorkspaceLayout } from "../../features/layout/adaptive-workspace-context";
import { useWorkspaceTabControls } from "../../features/layout/workspace/WorkspaceTabsContext";
import { useAtumAtRoot, useAtumRootHeaderInset } from "../chromeContext";
import { type AtumRootCard, hostOwnsRootHeader, rootCardOf } from "./rootHeader.logic";

export interface AtumRootCardState {
  readonly card: AtumRootCard;
  /** The native header's inset where the host draws this card's header; null everywhere else. */
  readonly hostHeaderInset: number | null;
  /** The list has its own column beside a detail column (never on iPhone's compact width). */
  readonly split: boolean;
}

export function useAtumRootCard(column: string | undefined): AtumRootCardState {
  const routeName = use(NavigationRouteContext)?.name;
  const pane = usePaneRole();
  const settingsOpen = useWorkspaceTabControls()?.settingsOpen ?? false;
  const split = useAdaptiveWorkspaceLayout().layout.usesSplitView;
  const atRoot = useAtumAtRoot();
  const inset = useAtumRootHeaderInset();
  const card = rootCardOf({ routeName, column, pane, settingsOpen });
  return {
    card,
    split,
    hostHeaderInset: hostOwnsRootHeader({ card, split, atRoot }) ? inset : null,
  };
}
