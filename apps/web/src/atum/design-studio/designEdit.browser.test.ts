/**
 * The design adapter's security invariants (plan 6.3 G-5, G-6) and fixture S's settlement round
 * trip (G-7), in Chromium: the adapter needs a real DOMParser, as the host does.
 */
import { stampWorkDesignSource } from "@t3tools/shared/workDesignEdit";
import { describe, expect, it } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";

import fixtureR from "../../../test/fixtures/design/fixture-r.html?raw";
import fixtureS from "../../../test/fixtures/design/fixture-s.html?raw";
import {
  applyDesignPatch,
  auditDesignSource,
  designDeckSlides,
  designJournalSummaries,
  designSelectionLabel,
  designUsesLinkedAssets,
  isAllowedLinkHref,
  isSameGrantImageSource,
  isSettlementShapedSource,
  parseDesignSource,
  stampDesignDocument,
  validateDesignPatch,
  verifyDesignPatchResult,
} from "./designEdit.logic";
import { applyManualEditPatch } from "./vendor/open-design/source-patches";
import type { ManualEditPatch } from "./vendor/open-design/types";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    desktopDesignGate: (base64: string, format: "html" | "svg") => Promise<string>;
  }
}

const PAGE = "http://127.0.0.1:3000/api/assets/token123/Spring%20Market.html?workspace-revision=r1";
const base64 = (text: string) => {
  const bytes = new TextEncoder().encode(text);
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
};

function apply(source: string, patch: ManualEditPatch): string {
  const result = applyDesignPatch(source, patch);
  if (!result.ok) throw new Error(`refused: ${result.reason}`);
  return result.source;
}

describe("design adapter: G-5 allow-list", () => {
  it("refuses whole-document and outer-HTML replacements and other non-allow-listed kinds", () => {
    for (const patch of [
      { kind: "set-full-source", source: "<script>alert(1)</script>" },
      { id: "path-0-0", kind: "set-outer-html", html: "<h1 onclick='x()'>Hi</h1>" },
      { id: "path-0-0", kind: "remove-element" },
      { kind: "set-token", token: "--brand", value: "red" },
      { id: "path-0-0", kind: "set-attributes", attributes: { onclick: "alert(1)" } },
      { id: "path-0-0", kind: "set-attributes", attributes: { "data-od-id": "x" } },
      { id: "path-0-0", kind: "set-attributes", attributes: { src: "https://evil.example/x.png" } },
      { id: "#hero", kind: "set-text", value: "x" },
      { id: "path-0-0", kind: "set-text", value: "x".repeat(20_000) },
      { id: "path-0-0", kind: "set-text", value: "春".repeat(6_000) },
      { id: "path-0-0", kind: "set-style", styles: { backgroundImage: "url(https://x)" } },
      { id: "path-0-0", kind: "set-style", styles: { color: "red; background: url(x)" } },
      { id: "path-0-0", kind: "set-style", styles: { position: "fixed" } },
      { id: "path-0-2", kind: "set-image", src: "https://cdn.example/a.png", alt: "" },
      { id: "path-0-2", kind: "set-image", src: "../secret.png", alt: "" },
      { id: "path-0-2", kind: "set-image", src: "/etc/a.png", alt: "" },
      { id: "path-0-2", kind: "set-image", src: "data:image/png;base64,AAAA", alt: "" },
      { id: "path-0-2", kind: "set-image", src: "img/notes.txt", alt: "" },
      { id: "path-0-3", kind: "set-link", text: "x", href: "javascript:alert(1)" },
      { id: "path-0-3", kind: "set-link", text: "x", href: "//evil.example" },
      { id: "path-0-3", kind: "set-link", text: "x", href: "file:///etc/passwd" },
    ]) {
      expect(validateDesignPatch(patch, PAGE).ok, JSON.stringify(patch).slice(0, 80)).toBe(false);
    }
    // Even unvalidated, the adapter refuses a patch without a stamped target.
    expect(applyDesignPatch(fixtureS, { kind: "set-full-source", source: "<p>x</p>" })).toEqual({
      ok: false,
      reason: "refused",
    });
  });

  it("accepts text, style, safe attributes, same-grant images and http/https/mailto/relative links", () => {
    for (const patch of [
      { id: "path-0-0", kind: "set-text", value: "Summer Market" },
      { id: "path-0-0", kind: "set-style", styles: { color: "#c0392b", padding: "8px 12px" } },
      { id: "path-0-2", kind: "set-image", src: "img/stall-2.png", alt: "Stall" },
      { id: "path-0-3-0", kind: "set-link", text: "Details", href: "https://example.com/a" },
      { id: "path-0-3-0", kind: "set-link", text: "Details", href: "mailto:hi@example.com" },
      { id: "path-0-3-0", kind: "set-link", text: "Details", href: "#schedule" },
      { id: "path-0-3-0", kind: "set-link", text: "Details", href: "more.html" },
      { id: "path-0-2", kind: "set-attributes", attributes: { alt: "Stall", title: "Stall" } },
    ]) {
      expect(validateDesignPatch(patch, PAGE).ok, patch.kind).toBe(true);
    }
    expect(isSameGrantImageSource("img/a.webp", PAGE)).toBe(true);
    expect(isSameGrantImageSource("img/../../a.png", PAGE)).toBe(false);
    expect(isAllowedLinkHref("http://example.com")).toBe(true);
    expect(isAllowedLinkHref("vbscript:x")).toBe(false);
  });
});

describe("design adapter: G-5 stamps, binding and stripping", () => {
  it("stamps in memory exactly as the server stamps the response", () => {
    for (const fixture of [fixtureR, fixtureS]) {
      const server = stampWorkDesignSource(fixture);
      const served = parseDesignSource(server.html);
      const host = parseDesignSource(fixture);
      stampDesignDocument(host);
      for (const stamp of server.stamps) {
        const fromServer = served.querySelector(`[data-od-source-path="${stamp}"]`);
        const fromHost = host.querySelector(`[data-od-source-path="${stamp}"]`);
        expect(fromServer?.outerHTML.replace(/ data-od-source-path="[^"]*"/gu, "")).toBe(
          fromHost?.outerHTML.replace(/ data-od-source-path="[^"]*"/gu, ""),
        );
      }
      expect(server.stamps.length).toBeGreaterThan(3);
    }
  });

  it("strips every stamp before the bytes are written", () => {
    const edited = apply(fixtureR, { id: "path-0-0", kind: "set-text", value: "Summer Market" });
    expect(edited).not.toMatch(/data-od-/u);
    expect(edited).toContain("<h1>Summer Market</h1>");
    expect(auditDesignSource(edited).stamps).toBe(0);
  });

  it("refuses an id that an authored attribute could redirect", () => {
    const tricky = fixtureS.replace("<h2>", '<h2 data-od-id="path-0-0">');
    expect(applyDesignPatch(tricky, { id: "path-0-0", kind: "set-text", value: "x" })).toEqual({
      ok: false,
      reason: "refused",
    });
  });
});

describe("design adapter: G-6 static-only patcher", () => {
  it("refuses a target that does not resolve statically, instead of a runtime override", () => {
    // OpenDesign would answer this with a runtime override script; the adapter never lets it.
    const brandKit = fixtureS.replace(
      "</body>",
      '<script id="od-brand-payload" type="application/json">{"brand":{}}</script></body>',
    );
    const vendored = applyManualEditPatch(brandKit, {
      id: "runtime-hero",
      kind: "set-text",
      value: "x",
    });
    expect(vendored.ok).toBe(true);
    expect(vendored.source).toContain("od-manual-edit-runtime-apply");
    expect(applyDesignPatch(brandKit, { id: "path-9-9", kind: "set-text", value: "x" })).toEqual({
      ok: false,
      reason: "runtime",
    });
  });

  it("discards a result with runtime overrides, more scripts, new handlers or new addresses", () => {
    const before = fixtureS;
    const insert = (markup: string) => before.replace("</main>", `${markup}</main>`);
    expect(verifyDesignPatchResult(before, before)).toBe(true);
    expect(
      verifyDesignPatchResult(
        before,
        insert('<script id="od-manual-edit-runtime-apply"></script>'),
      ),
    ).toBe(false);
    expect(
      verifyDesignPatchResult(
        before,
        insert("<style data-od-manual-edit-runtime-overrides></style>"),
      ),
    ).toBe(false);
    expect(verifyDesignPatchResult(before, insert("<script>1</script>"))).toBe(false);
    expect(verifyDesignPatchResult(before, insert('<p onclick="x()">x</p>'))).toBe(false);
    expect(
      verifyDesignPatchResult(
        before,
        insert('<p style="background:url(https://x.example/a.png)">x</p>'),
      ),
    ).toBe(false);
    expect(verifyDesignPatchResult(before, insert('<img src="https://x.example/a.png">'))).toBe(
      false,
    );
    expect(verifyDesignPatchResult(before, insert('<p data-od-source-path="path-0">x</p>'))).toBe(
      false,
    );
    // The one address a link edit asked for is the intended change.
    expect(
      verifyDesignPatchResult(before, insert('<a href="https://example.com/a">x</a>'), [
        "https://example.com/a",
      ]),
    ).toBe(true);
  });

  it("keeps existing scripts and handlers but never adds one", () => {
    const edited = apply(fixtureR, {
      id: "path-0-1",
      kind: "set-style",
      styles: { color: "#333" },
    });
    const before = auditDesignSource(fixtureR);
    const after = auditDesignSource(edited);
    expect(after.scripts).toBe(before.scripts);
    expect(after.handlers).toEqual(before.handlers);
    expect(after.externalUrls).toEqual(before.externalUrls);
  });
});

describe("fixture S: settlement format survives editing (G-7)", () => {
  it("starts in Desktop's format, and stays there after headline, colour and spacing edits", async () => {
    expect(isSettlementShapedSource(fixtureS)).toBe(true);
    expect(await commands.desktopDesignGate(base64(fixtureS), "html")).toBe("ready 1200x1600");
    let edited = apply(fixtureS, { id: "path-0-0", kind: "set-text", value: "Summer Launch" });
    edited = apply(edited, { id: "path-0-0", kind: "set-style", styles: { color: "#c0392b" } });
    edited = apply(edited, { id: "path-0-1", kind: "set-style", styles: { padding: "8px 12px" } });
    expect(edited).toContain('<h1 style="color: rgb(192, 57, 43);">Summer Launch</h1>');
    expect(edited).toContain('<meta charset="utf-8" />');
    expect(edited).not.toMatch(/data-od-/u);
    expect(isSettlementShapedSource(edited)).toBe(true);
    // Desktop's own gate, unmodified, reports the edited page ready.
    expect(await commands.desktopDesignGate(base64(edited), "html")).toBe("ready 1200x1600");

    // A second, no-op edit changes no byte (normalisation is one-time).
    const again = applyDesignPatch(edited, {
      id: "path-0-0",
      kind: "set-style",
      styles: { color: "rgb(192, 57, 43)" },
    });
    expect(again).toMatchObject({ ok: true, changed: false, source: edited });
    const sameText = applyDesignPatch(edited, {
      id: "path-0-0",
      kind: "set-text",
      value: "Summer Launch",
    });
    expect(sameText).toMatchObject({ ok: true, changed: false, source: edited });
  });

  it("fixture R edits fine but never settles: the gate reports it invalid", async () => {
    const edited = apply(fixtureR, {
      id: "path-0-2",
      kind: "set-image",
      src: "img/stall-2.png",
      alt: "Stall",
    });
    expect(designUsesLinkedAssets(edited)).toBe(true);
    expect(await commands.desktopDesignGate(base64(edited), "html")).toBe("invalid");
    expect(await commands.desktopDesignGate(base64(fixtureR), "html")).toBe("invalid");
  });
});

describe("design adapter: journal, selection and deck structure", () => {
  it("types edits as text, format and layout entries", () => {
    const path = "Spring Market.html";
    expect(
      designJournalSummaries({
        path,
        patch: { id: "path-0-0", kind: "set-text", value: "Summer" },
        target: "h1",
        before: { text: "Spring" },
      }),
    ).toEqual([{ kind: "text", path, anchor: "h1", diff: "- Spring\n+ Summer" }]);
    expect(
      designJournalSummaries({
        path,
        patch: { id: "path-0-0", kind: "set-style", styles: { backgroundColor: "red" } },
        target: "h1",
        before: {},
      }),
    ).toEqual([{ kind: "format", target: "h1", properties: ["background-color"] }]);
    expect(
      designJournalSummaries({
        path,
        patch: { id: "path-0-0", kind: "set-style", styles: { transform: "translate(4px, 2px)" } },
        target: "h1",
        before: {},
      }),
    ).toEqual([{ kind: "layout", target: "h1", action: "move" }]);
  });

  it("reports a bounded selection: element id plus at most 1 KiB of outerHTML", () => {
    const label = designSelectionLabel({
      id: "path-0-1",
      tagName: "p",
      outerHtml: `<p>${"é".repeat(4000)}</p>`,
    });
    expect(label.startsWith("<p> path-0-1: <p>éé")).toBe(true);
    expect(new TextEncoder().encode(label).byteLength).toBeLessThanOrEqual(1024 + 32);
  });

  it("finds an HTML deck's slides for the rail", () => {
    const deck = `<!doctype html><html><head><meta charset="utf-8"></head><body><main>${[1, 2, 3]
      .map((n) => `<section class="slide" data-slide="${n}"><h2>S${n}</h2></section>`)
      .join("")}</main></body></html>`;
    expect(designDeckSlides(deck)).toEqual(["path-0-0", "path-0-1", "path-0-2"]);
    expect(designDeckSlides(fixtureS)).toEqual([]);
  });
});
