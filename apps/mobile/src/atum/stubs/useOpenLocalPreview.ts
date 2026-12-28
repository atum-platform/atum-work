// Atum Work graft (§3.1 "Loopback link in a message"): a localhost link in a thread never opens
// a page inside Atum. The returned function shows the locked "Previews open on your Mac" notice;
// the URL is not opened, stored or sent anywhere.
import { Alert } from "react-native";

import { ATUM_GRAFT_LOCKED_COPY } from "./lockedCopy";

export function showPreviewOnMacNotice(): void {
  Alert.alert(ATUM_GRAFT_LOCKED_COPY.previewOnMacTitle, ATUM_GRAFT_LOCKED_COPY.previewOnMacBody, [
    { text: ATUM_GRAFT_LOCKED_COPY.dismiss, style: "cancel" },
  ]);
}

// oxlint-disable-next-line t3code/no-hookless-use-function -- Inert graft stand-in for the aliased hook; the name is the module's API.
export function useOpenLocalPreview() {
  return (_source: { readonly environmentId: string; readonly threadId: string }, _url: string) => {
    showPreviewOnMacNotice();
  };
}
