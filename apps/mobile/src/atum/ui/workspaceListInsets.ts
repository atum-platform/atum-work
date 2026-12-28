// Tier 1 wrapper for `features/layout/workspace/workspace-list-insets`. T3 keeps an empty list's
// message 72 points below its glass bar and search field. The host's header holds the search field
// and is already in the safe area here (`NativeColumnContent.tsx`), so that allowance goes.
import { useSafeAreaInsets } from "react-native-safe-area-context";

import { useWorkspaceListEmptyTopInset as useUpstreamEmptyTopInset } from "../../features/layout/workspace/workspace-list-insets";
import { useAtumNativeRootHeader } from "../chromeContext";

export function useWorkspaceListEmptyTopInset(): number {
  const upstream = useUpstreamEmptyTopInset();
  const insets = useSafeAreaInsets();
  return useAtumNativeRootHeader() ? insets.top : upstream;
}
