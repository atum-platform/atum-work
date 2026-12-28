/**
 * The host chrome as React context, provided by `chromeFrame.ts` around the grafted app. The
 * overlay wrappers in `ui/` read it, so without the frame every hook reports "no native header".
 */
import { createContext, use, useSyncExternalStore } from "react";

import { type AtumHostChrome, type AtumHostChromeState, rootHeaderInset } from "./chrome";

export const AtumHostChromeContext = createContext<AtumHostChrome | null>(null);

const noSubscription = () => () => undefined;

/** A primitive picked from the chrome state, or `fallback` outside the graft frame. */
function useChromeValue<A extends string | number | boolean | null>(
  select: (state: AtumHostChromeState) => A,
  fallback: A,
): A {
  const chrome = use(AtumHostChromeContext);
  return useSyncExternalStore(chrome?.subscribe ?? noSubscription, () =>
    chrome === null ? fallback : select(chrome.getSnapshot()),
  );
}

export function useAtumHostChrome(): AtumHostChrome | null {
  return use(AtumHostChromeContext);
}

/** Points the native root header adds to the root's top safe area; null when T3 draws its own. */
export function useAtumRootHeaderInset(): number | null {
  return useChromeValue(rootHeaderInset, null);
}

export function useAtumNativeRootHeader(): boolean {
  return useChromeValue((state) => state.nativeRootHeader, false);
}

/** No screen, sheet or modal is above T3's root. */
export function useAtumAtRoot(): boolean {
  return useChromeValue((state) => state.depth === 0, true);
}
