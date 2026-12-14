/**
 * Work's `file-edit` response (plan 6.3 G-2 to G-5): the file's exact bytes plus first-attribute
 * `data-od-source-path` stamps (body element paths, the scheme the vendored patcher resolves) and
 * the nonce-carrying relay and OpenDesign bridge. The file on disk is never changed by serving.
 */
import { parse, type DefaultTreeAdapterTypes } from "parse5";

import {
  OPEN_DESIGN_EDIT_BRIDGE_SCRIPT,
  OPEN_DESIGN_EDIT_BRIDGE_STYLE,
} from "./workDesignBridge.generated.ts";

export {
  OPEN_DESIGN_BRIDGE_SOURCE_SHA256,
  OPEN_DESIGN_EDIT_BRIDGE_SCRIPT,
  OPEN_DESIGN_EDIT_BRIDGE_STYLE,
} from "./workDesignBridge.generated.ts";

/** The query parameter and value that ask the asset route for the edit rendering. */
export const WORK_DESIGN_RENDER_PARAM = "atum-render";
export const WORK_DESIGN_FILE_EDIT_INTENT = "file-edit";
/** The signature that binds `file-edit` to one asset token and entry path. */
export const WORK_DESIGN_GRANT_PARAM = "atum-edit-grant";
/** Larger pages stay preview-only. */
export const WORK_DESIGN_EDIT_MAX_BYTES = 2 * 1024 * 1024;
export const WORK_DESIGN_SOURCE_PATH_ATTR = "data-od-source-path";
/** Host to frame: scroll a stamped element into view (the deck slide rail). */
export const WORK_DESIGN_REVEAL_MESSAGE = "atum-design-reveal";
/** The unchanged `file-preview` policy for HTML (apps/server/src/http.ts). */
export const WORK_DESIGN_PREVIEW_CSP =
  "sandbox allow-scripts allow-forms allow-popups allow-downloads";

/** Only the injected scripts carry the nonce, so the page's own scripts never run in edit mode. */
export function workDesignEditCsp(nonce: string): string {
  return [
    "sandbox allow-scripts",
    `script-src 'nonce-${nonce}'`,
    "object-src 'none'",
    "base-uri 'none'",
    "default-src 'none'",
    "form-action 'none'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data:",
    "font-src 'self' data:",
    "media-src 'self' data:",
  ].join("; ");
}

/** `.html` and `.htm` only; `.svg` stays view-only (G-8). */
export function isWorkDesignHtmlPath(path: string): boolean {
  return /\.html?$/iu.test(path);
}

/** What the asset signer signs to grant `file-edit` for one token and entry path. */
export function workDesignEditGrantPayload(token: string, relativePath: string): string {
  return `atum-file-edit:${token}:${relativePath}`;
}

export function workDesignStampValue(path: ReadonlyArray<number>): string {
  return `path-${path.join("-")}`;
}

type Parse5Node = DefaultTreeAdapterTypes.Node;
type Parse5Element = DefaultTreeAdapterTypes.Element;

function isElement(node: Parse5Node): node is Parse5Element {
  return "tagName" in node;
}

function childElements(node: Parse5Node): Parse5Element[] {
  return "childNodes" in node ? node.childNodes.filter(isElement) : [];
}

export interface WorkDesignStampedSource {
  readonly html: string;
  /** Stamp value for each stamped element, in document order. */
  readonly stamps: ReadonlyArray<string>;
  /** Where injected head content goes: after `<head>`, else `<html>`, else the doctype. */
  readonly injectAt: number;
}

/** Inserts the stamps into the source text; every other byte stays as it was. */
export function stampWorkDesignSource(source: string): WorkDesignStampedSource {
  const document = parse(source, { sourceCodeLocationInfo: true });
  const htmlElement = childElements(document).find((node) => node.tagName === "html");
  const head = htmlElement && childElements(htmlElement).find((node) => node.tagName === "head");
  const body = htmlElement && childElements(htmlElement).find((node) => node.tagName === "body");
  const insertions: Array<{ readonly offset: number; readonly text: string; stamp: string }> = [];
  const visit = (parent: Parse5Element, prefix: ReadonlyArray<number>) => {
    childElements(parent).forEach((child, index) => {
      const path = [...prefix, index];
      const start = child.sourceCodeLocation?.startTag;
      if (start) {
        const name = /^<([^\s/>]+)/u.exec(source.slice(start.startOffset, start.endOffset));
        if (name?.[1]) {
          const stamp = workDesignStampValue(path);
          insertions.push({
            offset: start.startOffset + 1 + name[1].length,
            text: ` ${WORK_DESIGN_SOURCE_PATH_ATTR}="${stamp}"`,
            stamp,
          });
        }
      }
      visit(child, path);
    });
  };
  if (body) visit(body, []);
  // An element the parser recreated (misnested formatting) shares its original's start tag; it
  // gets no stamp rather than a second, conflicting one.
  const byOffset = new Map<number, number>();
  for (const insertion of insertions) {
    byOffset.set(insertion.offset, (byOffset.get(insertion.offset) ?? 0) + 1);
  }
  const unique = insertions.filter((insertion) => byOffset.get(insertion.offset) === 1);
  const doctype = document.childNodes.find((node) => node.nodeName === "#documentType");
  const injectAt =
    head?.sourceCodeLocation?.startTag?.endOffset ??
    htmlElement?.sourceCodeLocation?.startTag?.endOffset ??
    doctype?.sourceCodeLocation?.endOffset ??
    0;
  let html = source;
  for (const insertion of [...unique].sort((left, right) => right.offset - left.offset)) {
    html = html.slice(0, insertion.offset) + insertion.text + html.slice(insertion.offset);
  }
  const shift = unique
    .filter((insertion) => insertion.offset <= injectAt)
    .reduce((total, insertion) => total + insertion.text.length, 0);
  return { html, stamps: unique.map((insertion) => insertion.stamp), injectAt: injectAt + shift };
}

/**
 * The bridge posts to `window.parent`. This relay, which runs first, replaces that with one that
 * adds the revision the frame shows (`sourceSha256`) to every message, and lets the host scroll a
 * stamped element into view. Only messages from the real parent are read.
 */
export function workDesignRelayScript(sourceSha256: string, nonce: string): string {
  const sha = JSON.stringify(sourceSha256);
  return `<script data-od-sandbox-shim nonce="${nonce}">(function(){
  var sha = ${sha};
  var host = window.parent;
  var relay = { postMessage: function(message){
    try {
      host.postMessage(message && typeof message === "object" ? Object.assign({}, message, { sourceSha256: sha }) : message, "*");
    } catch (e) {}
  } };
  try { Object.defineProperty(window, "parent", { configurable: true, enumerable: true, get: function(){ return relay; } }); } catch (e) {}
  window.addEventListener("message", function(ev){
    if (ev.source !== host || !ev.data || ev.data.type !== ${JSON.stringify(WORK_DESIGN_REVEAL_MESSAGE)}) return;
    var id = String(ev.data.id || "");
    if (!/^path-[0-9]+(?:-[0-9]+)*$/.test(id)) return;
    var el = document.querySelector("[${WORK_DESIGN_SOURCE_PATH_ATTR}=\\"" + id + "\\"]");
    if (el && el.scrollIntoView) el.scrollIntoView({ block: "center" });
  });
})();</script>`;
}

/** The `file-edit` response body: stamped source with the relay, bridge style and bridge. */
export function buildWorkDesignEditDocument(input: {
  readonly source: string;
  readonly sourceSha256: string;
  readonly nonce: string;
}): string {
  if (!/^[A-Za-z0-9+/=_-]{16,}$/u.test(input.nonce)) throw new Error("Invalid nonce");
  const stamped = stampWorkDesignSource(input.source);
  const bridge = OPEN_DESIGN_EDIT_BRIDGE_SCRIPT.replace(
    /^<script data-od-edit-bridge>/u,
    `<script data-od-edit-bridge nonce="${input.nonce}">`,
  );
  const injected =
    workDesignRelayScript(input.sourceSha256, input.nonce) + OPEN_DESIGN_EDIT_BRIDGE_STYLE + bridge;
  return stamped.html.slice(0, stamped.injectAt) + injected + stamped.html.slice(stamped.injectAt);
}
