// Atum Work graft (§3.1 "Local preview screen and tunnel"): replaces
// `features/browser/LocalPreviewRouteScreen`, `features/browser/TunnelWebView` and
// `state/previewTunnel`. The `t3-preview-tunnel` native module (its SOCKS listener) is excluded
// from autolinking, so nothing here may reach it. Every surface shows the locked notice instead.
import { useNavigation } from "@react-navigation/native";
import { View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { Button } from "../../components/ui/Button";
import { ATUM_GRAFT_LOCKED_COPY } from "./lockedCopy";

export type { TunnelNavigation, TunnelWebViewRef } from "../../features/browser/TunnelWebView";

function PreviewOnMacNotice(props: { readonly onClose?: () => void }) {
  return (
    <View className="flex-1 items-center justify-center gap-3 bg-background px-8">
      <Text className="text-center text-lg font-semibold text-foreground">
        {ATUM_GRAFT_LOCKED_COPY.previewOnMacTitle}
      </Text>
      <Text className="text-center text-sm text-foreground-muted">
        {ATUM_GRAFT_LOCKED_COPY.previewOnMacBody}
      </Text>
      {props.onClose ? (
        <Button label={ATUM_GRAFT_LOCKED_COPY.dismiss} tone="secondary" onPress={props.onClose} />
      ) : null}
    </View>
  );
}

export function LocalPreviewRouteScreen(_props: { readonly route?: unknown }) {
  const navigation = useNavigation();
  return <PreviewOnMacNotice onClose={() => navigation.goBack()} />;
}

export function LocalPreviewScreen(props: {
  readonly environmentId: string;
  readonly url: string;
  readonly onClose: () => void;
  readonly onMaximize?: (url: string) => void;
}) {
  return <PreviewOnMacNotice onClose={props.onClose} />;
}

export function TunnelWebView(_props: unknown) {
  return <PreviewOnMacNotice />;
}

export async function readPreviewTunnelUrl(..._args: ReadonlyArray<unknown>): Promise<null> {
  return null;
}
