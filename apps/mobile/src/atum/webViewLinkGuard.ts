/**
 * react-native-webview opens URLs outside `originWhitelist` with React Native's Linking, bypassing
 * Atum's LinkPolicy. The graft WebView passes `["*"]` and applies the caller's whitelist here.
 */
import { tryOpenExternalUrl } from "./openExternalUrl";

/** react-native-webview's default `originWhitelist`. */
export const WEBVIEW_DEFAULT_ORIGIN_WHITELIST: ReadonlyArray<string> = ["http://*", "https://*"];

/** The library always passes `["*"]` through, which makes its own Linking branch unreachable. */
export const ATUM_WEBVIEW_PASS_ALL_ORIGINS: ReadonlyArray<string> = ["*"];

function escapeRegExp(value: string): string {
  return value.replace(/[|\\{}()[\]^$+*?.]/g, "\\$&").replace(/-/g, "\\x2d");
}

/** Never treat a hostname prefix, credential, or a non-web scheme as an allowed origin. */
function webOrigin(url: string): string | null {
  if (!/^https?:\/\//i.test(url) || /[\s\\]/.test(url)) return null;
  try {
    const parsed = new URL(url);
    return parsed.username || parsed.password ? null : parsed.origin;
  } catch {
    return null;
  }
}

export function passesOriginWhitelist(
  originWhitelist: ReadonlyArray<string>,
  url: string,
): boolean {
  if (url === "about:blank") return true;
  const origin = webOrigin(url);
  return (
    origin !== null &&
    originWhitelist.some((entry) =>
      new RegExp("^" + escapeRegExp(entry).replace(/\\\*/g, ".*") + "$", "i").test(origin),
    )
  );
}

export interface ShouldStartLoadRequest {
  readonly url: string;
  readonly isTopFrame?: boolean;
}

export function routeWebViewLink(
  url: string,
  openExternal: (url: string) => unknown = (link) => tryOpenExternalUrl(link, "external-link"),
) {
  // Local documents and executable payloads must never cross the bridge.
  if (/^[a-z][\w+.-]*:/i.test(url) && !/^(?:javascript|data|file|blob|about):/i.test(url))
    void openExternal(url);
}

export function createAtumShouldStartLoadWithRequest<Request extends ShouldStartLoadRequest>(
  originWhitelist: ReadonlyArray<string> | undefined,
  onShouldStartLoadWithRequest: ((request: Request) => boolean) | undefined,
  openExternal?: (url: string) => unknown,
  sourceUrl?: string,
): (request: Request) => boolean {
  const whitelist = originWhitelist ?? WEBVIEW_DEFAULT_ORIGIN_WHITELIST;
  // Pin every hop to the original source, including redirects and caller-supplied "*".
  const origin = sourceUrl === undefined ? undefined : webOrigin(sourceUrl);
  return (request) => {
    const { url } = request;
    if (
      !passesOriginWhitelist(whitelist, url) ||
      (url !== "about:blank" && origin !== undefined && webOrigin(url) !== origin)
    ) {
      if (request.isTopFrame !== false) routeWebViewLink(url, openExternal);
      return false;
    }
    // Preserve stricter in-document decisions, including callers that open a link themselves.
    return onShouldStartLoadWithRequest ? onShouldStartLoadWithRequest(request) : true;
  };
}
