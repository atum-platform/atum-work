// Tier 1 wrapper for `features/layout/WorkspaceEmptyDetail` (REQ-MOBILE-WORK-AUTO-CONNECT-UX-01):
// the empty column beside the thread list. With no Mac connected there is no thread to select or
// start and no environment to add by hand, so it shows the account's Macs, like `AtumHomeScreen.tsx`.
import type { ComponentProps } from "react";
import { View } from "react-native";
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { ScreenContent } from "../../components/ui/ScreenContent";
import { WorkspaceEmptyDetail as UpstreamWorkspaceEmptyDetail } from "../../features/layout/WorkspaceEmptyDetail";
import { useWorkspaceTabControls } from "../../features/layout/workspace/WorkspaceTabsContext";
import { useNativeColumnLayoutMetrics } from "../../native/native-layout-metrics";
import { useWorkspaceConnectionState } from "../../state/workspace";
import { AtumMacsContent } from "../routes/AtumMacsRoute";

export function WorkspaceEmptyDetail(props: ComponentProps<typeof UpstreamWorkspaceEmptyDetail>) {
  // T3 passes no connection flag here, only `onAddConnection` on Android, so read its own state.
  const { hasReadyEnvironment, isLoadingConnections, networkStatus } =
    useWorkspaceConnectionState();
  const insets = useSafeAreaInsets();
  const safeArea = useNativeColumnLayoutMetrics()?.safeArea ?? insets;
  const tabBarClearance = useWorkspaceTabControls()?.bottomClearance ?? 0;
  // Settings, pull requests and issues keep T3's own hint; none of those offers "Add environment".
  const besideThreads = props.tab === undefined || props.tab === "threads";
  if (hasReadyEnvironment || !(besideThreads || props.onAddConnection))
    return <UpstreamWorkspaceEmptyDetail {...props} />;
  return (
    <ScreenContent surface="screen">
      <View className="flex-1 bg-screen">
        <AtumMacsContent
          insets={{ ...safeArea, bottom: Math.max(safeArea.bottom, tabBarClearance) }}
          phoneOffline={networkStatus === "offline"}
          loadingConnections={isLoadingConnections}
        />
      </View>
    </ScreenContent>
  );
}
