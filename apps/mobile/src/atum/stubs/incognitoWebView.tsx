// Graft WebView (§3.4): always incognito, uncached, no shared cookies, so Atum's default
// WKWebsiteDataStore is never written. URLs outside the caller's originWhitelist go to Atum's
// LinkPolicy instead of the library's Linking fallback (`../webViewLinkGuard.ts`).
import type { ComponentType, Ref } from "react";
import { WebView as UpstreamWebViewClass, type WebViewProps } from "react-native-webview";

import {
  ATUM_WEBVIEW_PASS_ALL_ORIGINS,
  createAtumShouldStartLoadWithRequest,
  routeWebViewLink,
  passesOriginWhitelist,
} from "../webViewLinkGuard";

export type {
  FileDownload,
  WebViewMessageEvent,
  WebViewNavigation,
  WebViewProps,
} from "react-native-webview";

/** Props that always win over the caller's (`incognito` implies a non-persistent data store). */
export const ATUM_GRAFT_WEBVIEW_PRIVACY = Object.freeze({
  incognito: true,
  cacheEnabled: false,
  sharedCookiesEnabled: false,
} as const);

// The declared class is generic over extra props (`WebView<P = undefined>`), which makes its JSX
// props `never` here; the runtime component is the same forwardRef component either way.
const UpstreamWebView = UpstreamWebViewClass as unknown as ComponentType<
  WebViewProps & { readonly ref?: Ref<UpstreamWebViewClass> }
>;

export function WebView(props: WebViewProps & { readonly ref?: Ref<UpstreamWebViewClass> }) {
  const { originWhitelist, onShouldStartLoadWithRequest } = props;
  // Re-created per render, like the library's own handler; see webViewLinkGuard.ts.
  const source = props.source;
  const sourceUrl = source && "uri" in source ? source.uri : source?.baseUrl;
  // Some native paths can begin an initial load before the first navigation callback.
  if (
    sourceUrl &&
    !passesOriginWhitelist(originWhitelist ?? ATUM_WEBVIEW_PASS_ALL_ORIGINS, sourceUrl)
  )
    return null;
  const guard = createAtumShouldStartLoadWithRequest(
    originWhitelist,
    onShouldStartLoadWithRequest,
    undefined,
    sourceUrl ?? "about:blank",
  );
  return (
    <UpstreamWebView
      {...props}
      {...ATUM_GRAFT_WEBVIEW_PRIVACY}
      nativeConfig={{}}
      allowFileAccess={false}
      allowFileAccessFromFileURLs={false}
      allowUniversalAccessFromFileURLs={false}
      thirdPartyCookiesEnabled={false}
      onOpenWindow={(event) => routeWebViewLink(event.nativeEvent.targetUrl)}
      originWhitelist={[...ATUM_WEBVIEW_PASS_ALL_ORIGINS]}
      onShouldStartLoadWithRequest={guard}
    />
  );
}

export default WebView;
