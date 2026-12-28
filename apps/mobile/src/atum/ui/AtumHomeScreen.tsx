// Tier 1 wrapper for `features/home/HomeScreen` (REQ-MOBILE-WORK-AUTO-CONNECT-UX-01). With no Mac
// connected, T3's list says "No environments connected" and offers "Add environment". Atum pairs the
// account's Macs by itself, so the list's place shows that pairing, then the Macs and their Reconnect.
import { type ComponentProps, use } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { usePaneRole } from "../../components/ui/Pane";
import { ScreenContent } from "../../components/ui/ScreenContent";
import { HomeScreen as UpstreamHomeScreen } from "../../features/home/HomeScreen";
import { useWorkspaceTabControls } from "../../features/layout/workspace/WorkspaceTabsContext";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { NativePrimaryColumnContext } from "../../native/v5-workspace-context";
import { AtumMacsContent } from "../routes/AtumMacsRoute";
import { useWorkspaceListEmptyTopInset } from "./workspaceListInsets";

type HomeScreenProps = ComponentProps<typeof UpstreamHomeScreen>;

/** Laid out like T3's own empty list: its surface, below the header and clear of the tab bar. */
function HomeMacs({ catalogState }: Pick<HomeScreenProps, "catalogState">) {
  const sidebar = usePaneRole() === "sidebar";
  const primaryColumn = use(NativePrimaryColumnContext);
  const insets = useSafeAreaInsets();
  const safeArea = useNativeColumnLayoutMetrics()?.safeArea ?? insets;
  const top = useWorkspaceListEmptyTopInset();
  const tabBarClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  const drawer = sidebar && primaryColumn !== null;
  return (
    <View className={drawer ? "flex-1 bg-drawer" : "flex-1 bg-screen"}>
      <ScreenContent surface={drawer ? "drawer" : "screen"}>
        <AtumMacsContent
          insets={{
            top,
            bottom: Math.max(safeArea.bottom, tabBarClearance),
            left: safeArea.left,
            right: safeArea.right,
          }}
          phoneOffline={catalogState.networkStatus === "offline"}
          loadingConnections={catalogState.isLoadingConnections}
        />
      </ScreenContent>
    </View>
  );
}

export function HomeScreen(props: HomeScreenProps) {
  // T3 counts even disabled registrations in hasConnections. Keep real rows usable offline,
  // but an empty list needs Reconnect until an enabled Mac is actually connected.
  return props.catalogState.hasReadyEnvironment ||
    props.pendingTasks.length > 0 ||
    props.threads.some((thread) => thread.archivedAt === null) ? (
    <UpstreamHomeScreen {...props} />
  ) : (
    <HomeMacs catalogState={props.catalogState} />
  );
}
