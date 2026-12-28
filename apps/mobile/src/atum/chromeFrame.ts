import { createElement, type ReactNode, useLayoutEffect, useSyncExternalStore } from "react";
import { Keyboard, View } from "react-native";

import { type AtumHostChrome, installAtumChromeObservers, rootBottomInset } from "./chrome";
import { AtumHostChromeContext } from "./chromeContext";

/**
 * Wraps the grafted app. At the root the padded container ends above the host tab bar, so T3's
 * own safe-area provider sees no bottom inset there; pushed screens get the full height. The
 * native root header's inset is not padding: the root list scrolls beneath that header, so
 * `ui/NativeColumnContent.tsx` adds it to the root screen's top safe area instead.
 */
export function AtumHostChromeFrame(props: {
  readonly chrome: AtumHostChrome;
  readonly children?: ReactNode;
}) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listeners belong to the mounted navigation container
  useLayoutEffect(() => {
    const { rootNavigationRef } =
      require("../lib/rootNavigation") as typeof import("../lib/rootNavigation");
    return installAtumChromeObservers(props.chrome, {
      navigation: {
        addListener: (event, callback) => rootNavigationRef.addListener(event, callback),
        isReady: () => rootNavigationRef.isReady(),
        getRootState: () =>
          rootNavigationRef.isReady() ? rootNavigationRef.getRootState() : undefined,
      },
      keyboard: Keyboard,
    });
  }, [props.chrome]);
  const state = useSyncExternalStore(props.chrome.subscribe, props.chrome.getSnapshot);
  return createElement(
    View,
    { style: { flex: 1, paddingBottom: rootBottomInset(state) }, collapsable: false },
    createElement(AtumHostChromeContext, { value: props.chrome }, props.children),
  );
}
