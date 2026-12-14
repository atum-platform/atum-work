import { describe, expect, it } from "vite-plus/test";

import {
  buildWorkDesignEditDocument,
  isWorkDesignHtmlPath,
  OPEN_DESIGN_EDIT_BRIDGE_SCRIPT,
  stampWorkDesignSource,
  WORK_DESIGN_PREVIEW_CSP,
  workDesignEditCsp,
  workDesignEditGrantPayload,
} from "./workDesignEdit.ts";

const PAGE = `<!doctype html>
<html lang="en">
<head><meta charset="utf-8"><title>T</title></head>
<body>
<main><h1 data-od-source-path="authored">Hi</h1><img src="a.png"/><table><tr><td>x</td></tr></table></main>
<template><p>inert</p></template>
</body>
</html>`;

describe("Work design file-edit document (plan 6.3 G-2, G-4, G-5)", () => {
  it("stamps start tags by body path, first, leaving every other byte as it was", () => {
    const stamped = stampWorkDesignSource(PAGE);
    expect(stamped.stamps).toEqual([
      "path-0",
      "path-0-0",
      "path-0-1",
      "path-0-2",
      "path-0-2-0-0",
      "path-0-2-0-0-0",
      "path-1",
    ]);
    // The stamp is the first attribute, so an authored one of the same name loses.
    expect(stamped.html).toContain(
      '<h1 data-od-source-path="path-0-0" data-od-source-path="authored">Hi</h1>',
    );
    expect(stamped.html).toContain('<img data-od-source-path="path-0-1" src="a.png"/>');
    // The implicit <tbody> has no start tag and no stamp; template content stays unstamped.
    expect(stamped.html).toContain(
      '<template data-od-source-path="path-1"><p>inert</p></template>',
    );
    expect(stamped.html.replace(/ data-od-source-path="path-[0-9-]+"/gu, "")).toBe(PAGE);
    expect(stampWorkDesignSource(PAGE)).toEqual(stamped);
    expect(PAGE.slice(stamped.injectAt - 6, stamped.injectAt)).toBe("<head>");
  });

  it("injects the relay, style and bridge with the nonce, and nothing else gets one", () => {
    const nonce = "AbCdEfGhIjKlMnOpQrSt";
    const html = buildWorkDesignEditDocument({ source: PAGE, sourceSha256: "a".repeat(64), nonce });
    expect(html.split(`nonce="${nonce}"`)).toHaveLength(3);
    expect(html).toContain(
      OPEN_DESIGN_EDIT_BRIDGE_SCRIPT.slice("<script data-od-edit-bridge>".length),
    );
    expect(html.indexOf("data-od-sandbox-shim")).toBeLessThan(html.indexOf("data-od-edit-bridge "));
    expect(html).toContain(`var sha = "${"a".repeat(64)}"`);
    expect(() =>
      buildWorkDesignEditDocument({ source: PAGE, sourceSha256: "x", nonce: "short" }),
    ).toThrow();
    // A fragment gets the scripts first, where the parser puts them in <head>.
    expect(
      buildWorkDesignEditDocument({ source: "<h1>Hi</h1>", sourceSha256: "b", nonce }).startsWith(
        `<script data-od-sandbox-shim nonce="${nonce}">`,
      ),
    ).toBe(true);
  });

  it("keeps edit subresources local and leaves the preview policy alone", () => {
    expect(workDesignEditCsp("n0nce")).toBe(
      "sandbox allow-scripts; script-src 'nonce-n0nce'; object-src 'none'; base-uri 'none'; default-src 'none'; form-action 'none'; style-src 'self' 'unsafe-inline'; img-src 'self' data:; font-src 'self' data:; media-src 'self' data:",
    );
    expect(WORK_DESIGN_PREVIEW_CSP).toBe(
      "sandbox allow-scripts allow-forms allow-popups allow-downloads",
    );
    expect(workDesignEditGrantPayload("tok", "a b.html")).toBe("atum-file-edit:tok:a b.html");
    expect(["a.html", "b.HTM", "c.svg", "d.html.svg"].map(isWorkDesignHtmlPath)).toEqual([
      true,
      true,
      false,
      false,
    ]);
  });
});
