import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  ATUM_WEBVIEW_PASS_ALL_ORIGINS,
  createAtumShouldStartLoadWithRequest,
  passesOriginWhitelist,
} from "./webViewLinkGuard";

const here = NodePath.dirname(new URL(import.meta.url).pathname);

describe("WebView link guard", () => {
  it("matches complete web origins", () => {
    expect(passesOriginWhitelist(["https://*"], "https://example.com/a")).toBe(true);
    expect(passesOriginWhitelist(["https://*"], "about:blank")).toBe(true);
    expect(passesOriginWhitelist(["https://*"], "http://example.com")).toBe(false);
    expect(passesOriginWhitelist(["https://a.example"], "https://a.example.evil.test")).toBe(false);
    expect(passesOriginWhitelist(["https://a-b.example"], "https://a-b.example/x")).toBe(true);
    expect(passesOriginWhitelist(["*"], "itms-apps://x")).toBe(false);
  });

  it("hands URLs outside the caller's whitelist to Atum and refuses the load", () => {
    const opened: string[] = [];
    const guard = createAtumShouldStartLoadWithRequest(["https://*"], undefined, (url) =>
      opened.push(url),
    );
    expect(guard({ url: "https://example.com" })).toBe(true);
    expect(guard({ url: "tel:+100" })).toBe(false);
    expect(guard({ url: "itms-apps://apps.apple.com/x" })).toBe(false);
    expect(opened).toEqual(["tel:+100", "itms-apps://apps.apple.com/x"]);
  });

  it("uses the library default whitelist and defers allowed URLs to the caller", () => {
    const opened: string[] = [];
    const seen: string[] = [];
    const guard = createAtumShouldStartLoadWithRequest(
      undefined,
      (request: { url: string }) => {
        seen.push(request.url);
        return !request.url.includes("blocked");
      },
      (url) => opened.push(url),
    );
    expect(guard({ url: "http://example.com" })).toBe(true);
    expect(guard({ url: "https://example.com/blocked" })).toBe(false);
    expect(guard({ url: "mailto:x@example.com" })).toBe(false);
    expect(seen).toEqual(["http://example.com", "https://example.com/blocked"]);
    expect(opened).toEqual(["mailto:x@example.com"]);
  });

  it("pins redirects, denies active schemes and never launches links from subframes", () => {
    const opened: string[] = [];
    const guard = createAtumShouldStartLoadWithRequest(
      ["*"],
      () => true,
      (url) => opened.push(url),
      "https://safe.test/view",
    );
    expect(guard({ url: "https://safe.test/next" })).toBe(true);
    for (const url of [
      "javascript:alert(1)",
      "file:///tmp/a",
      "data:text/html,x",
      "blob:https://safe.test/x",
      "about:srcdoc",
      "about:blank.evil",
    ])
      expect(guard({ url })).toBe(false);
    expect(guard({ url: "https://elsewhere.test/", isTopFrame: false })).toBe(false);
    expect(guard({ url: "https://safe.test.evil/", isTopFrame: true })).toBe(false);
    expect(opened).toEqual(["https://safe.test.evil/"]);
  });

  it("is installed by the graft WebView with the pass-all whitelist", () => {
    expect(ATUM_WEBVIEW_PASS_ALL_ORIGINS).toEqual(["*"]);
    const wrapper = NodeFS.readFileSync(NodePath.join(here, "stubs/incognitoWebView.tsx"), "utf8");
    // Both props come after the caller's spread, so callers cannot re-enable the Linking fallback.
    const spread = wrapper.indexOf("{...props}");
    expect(spread).toBeGreaterThan(-1);
    expect(wrapper.indexOf("originWhitelist={[...ATUM_WEBVIEW_PASS_ALL_ORIGINS]}")).toBeGreaterThan(
      spread,
    );
    expect(wrapper.indexOf("onShouldStartLoadWithRequest={guard}")).toBeGreaterThan(spread);
  });
});
