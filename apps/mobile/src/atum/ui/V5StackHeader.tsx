// Tier 1 wrapper for `native/V5StackHeader` (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01). Where the host
// draws its own `PhoneRootHeader`, T3's root bar, search field and compose button stay out. Every
// pushed screen, sheet and Settings page keeps T3's native header and Back button untouched.
import { StackActions } from "@react-navigation/native";
import { useGT } from "gt-react-native";
import type { ComponentProps } from "react";

import { rootNavigationRef } from "../../lib/rootNavigation";
import { V5StackHeader as UpstreamStackHeader } from "../../native/V5StackHeader.ios";
import { useAtumRootCard } from "./rootCard";
import { withoutRootHeader, withSettingsBack } from "./rootHeader.logic";

function leaveSettings(split: boolean) {
  if (!rootNavigationRef.isReady() || !rootNavigationRef.canGoBack()) return;
  if (!split) return rootNavigationRef.goBack();
  // In a split, opening Settings also opens a detail. A single pop leaves the
  // Settings list selected, and there is no workspace dock to get back to Home.
  rootNavigationRef.dispatch({
    ...StackActions.popToTop(),
    target: rootNavigationRef.getRootState()?.key,
  });
}

export function V5StackHeader(props: ComponentProps<typeof UpstreamStackHeader>) {
  const gt = useGT();
  const { card, hostHeaderInset, split } = useAtumRootCard(props.column);
  const options =
    hostHeaderInset !== null
      ? withoutRootHeader(props.options)
      : card === "settings"
        ? withSettingsBack(props.options, { label: gt`Back`, onPress: () => leaveSettings(split) })
        : props.options;
  return <UpstreamStackHeader {...props} options={options} />;
}
