// Tier 1 wrapper for `native/NativeColumnContent` (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01). Under the
// host's `PhoneRootHeader`, the root list sees that header as part of its top safe area. T3's lists
// already start below the safe area and scroll beneath it, so they do the same under the host's veil.
import { HeaderHeightContext } from "@react-navigation/elements";
import { type ComponentProps, type ReactNode, use } from "react";
import { SafeAreaInsetsContext } from "react-native-safe-area-context";

import { NativeColumnContent as UpstreamColumnContent } from "../../native/NativeColumnContent.ios";
import { NativeColumnLayoutMetricsContext } from "../../native/native-layout-metrics";
import { useAtumRootCard } from "./rootCard";

function HostHeaderSafeArea(props: { readonly inset: number; readonly children: ReactNode }) {
  const insets = use(SafeAreaInsetsContext);
  const metrics = use(NativeColumnLayoutMetricsContext);
  const headerHeight = use(HeaderHeightContext);
  const { inset } = props;
  return (
    <SafeAreaInsetsContext value={insets && { ...insets, top: insets.top + inset }}>
      <NativeColumnLayoutMetricsContext
        value={
          metrics && {
            ...metrics,
            safeArea: { ...metrics.safeArea, top: metrics.safeArea.top + inset },
          }
        }
      >
        <HeaderHeightContext value={headerHeight === undefined ? undefined : headerHeight + inset}>
          {props.children}
        </HeaderHeightContext>
      </NativeColumnLayoutMetricsContext>
    </SafeAreaInsetsContext>
  );
}

export function NativeColumnContent(props: ComponentProps<typeof UpstreamColumnContent>) {
  const { hostHeaderInset } = useAtumRootCard(props.column);
  // Always the same tree, so a changing inset never remounts the screen inside.
  return (
    <UpstreamColumnContent {...props}>
      <HostHeaderSafeArea inset={hostHeaderInset ?? 0}>{props.children}</HostHeaderSafeArea>
    </UpstreamColumnContent>
  );
}
