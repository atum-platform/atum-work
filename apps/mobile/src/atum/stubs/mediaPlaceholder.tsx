// Graft stand-in for MediaVideoPlayer, AudioFilePreview and VideoPreviewModal (§3.6): no player
// is mounted inside Work, so nothing sets the audio session. Shows "Open on your Mac" instead.
import { useEffect } from "react";
import { Alert, View } from "react-native";

import { AppText as Text } from "../../components/ui/AppText";
import { ATUM_GRAFT_LOCKED_COPY } from "./lockedCopy";

function OpenOnMacPlaceholder(props: { readonly name?: string }) {
  return (
    <View
      accessibilityRole="text"
      accessibilityLabel={
        props.name
          ? `${props.name}. ${ATUM_GRAFT_LOCKED_COPY.openOnMac}`
          : ATUM_GRAFT_LOCKED_COPY.openOnMac
      }
      className="aspect-video w-full items-center justify-center rounded-xl bg-card px-4"
    >
      {props.name ? (
        <Text className="text-center text-sm font-medium text-foreground" numberOfLines={1}>
          {props.name}
        </Text>
      ) : null}
      <Text className="text-center text-sm text-foreground-muted">
        {ATUM_GRAFT_LOCKED_COPY.openOnMac}
      </Text>
    </View>
  );
}

export function MediaVideoPlayer(props: { readonly name?: string }) {
  return <OpenOnMacPlaceholder name={props.name} />;
}

export function AudioFilePreview(_props: { readonly uri: string; readonly onRetry: () => void }) {
  return <OpenOnMacPlaceholder />;
}

/** The fullscreen AVKit presenter: tells the person to open the video on their Mac, then closes. */
export function VideoPreviewModal(props: {
  readonly source: unknown;
  readonly onRequestClose: () => void;
  readonly onAttachFile?: unknown;
}) {
  const open = props.source !== null;
  const { onRequestClose } = props;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- shows an imperative native Alert while the modal is requested
  useEffect(() => {
    if (!open) return;
    Alert.alert(ATUM_GRAFT_LOCKED_COPY.openOnMac, undefined, [
      { text: ATUM_GRAFT_LOCKED_COPY.dismiss, style: "cancel", onPress: onRequestClose },
    ]);
  }, [open, onRequestClose]);
  return null;
}

export function cachedVideoThumbnail() {
  return null;
}
export async function loadVideoThumbnail() {
  return null;
}
