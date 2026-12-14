/**
 * Host side of Work's HTML design editor (plan 6.3 G-5, G-6): the thin adapter around the
 * unmodified OpenDesign patcher. Allow-list, static target, stamp strip, post-patch audit, and a
 * settlement-shaped page written back in the same shape.
 */
import type { WorkUserEditSummary } from "@t3tools/contracts";

import {
  applyManualEditPatch,
  isManualEditFullHtmlDocument,
  readManualEditFields,
  readManualEditOuterHtml,
} from "./vendor/open-design/source-patches";
import {
  MANUAL_EDIT_STYLE_PROPS,
  type ManualEditPatch,
  type ManualEditStyles,
} from "./vendor/open-design/types";

export const DESIGN_SOURCE_PATH_ATTR = "data-od-source-path";
const RUNTIME_ID_ATTR = "data-od-runtime-id";
/** A stamp the server put on the response: `path-0-1-2`. */
export const DESIGN_TARGET_ID = /^path-\d{1,4}(?:-\d{1,4}){0,63}$/u;
export const DESIGN_PATCH_MAX_BYTES = 16 * 1024;
const DESIGN_TEXT_MAX = 10_000;
const DESIGN_VALUE_MAX = 256;
const DESIGN_ATTRIBUTE_VALUE_MAX = 512;
export const DESIGN_SELECTION_EXCERPT_BYTES = 1024;
/** Attributes the inspector may set. Never `on*`, `src`, `href`, `style` or `data-od-*`. */
export const DESIGN_SAFE_ATTRIBUTES: ReadonlySet<string> = new Set([
  "alt",
  "title",
  "aria-label",
  "lang",
  "dir",
]);
const DESIGN_STYLE_PROPS: ReadonlySet<string> = new Set(MANUAL_EDIT_STYLE_PROPS);
/** Styles that move or size an element; the rest are formatting (plan 5.2). */
const DESIGN_LAYOUT_PROPS: ReadonlySet<string> = new Set([
  "transform",
  "width",
  "height",
  "minHeight",
]);
const IMAGE_EXTENSION = /\.(?:png|jpe?g|gif|webp|avif|svg)$/iu;
const SCHEME = /^[a-z][a-z0-9+.-]*:/iu;
const CONTROL = /[\u0000-\u001f\u007f\s]/u;

export type DesignPatchRefusal =
  /** Not on the allow-list, malformed, or too large. */
  | "refused"
  /** The target exists only at run time (G-6 (2)). */
  | "runtime"
  /** The patched page failed the post-patch audit (G-6 (3)); the file is left untouched. */
  | "unsafe";

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function boundedString(value: unknown, max: number): value is string {
  return typeof value === "string" && value.length <= max;
}

/** An image the page's own grant serves: relative, inside the page's folder, an image type. */
export function isSameGrantImageSource(src: string, pageUrl: string): boolean {
  const value = src.trim();
  if (value.length === 0 || value.length > 1024 || CONTROL.test(value)) return false;
  if (SCHEME.test(value) || value.startsWith("/") || value.startsWith("\\")) return false;
  if (/[?#]/u.test(value) || !IMAGE_EXTENSION.test(value)) return false;
  if (!URL.canParse(pageUrl)) return false;
  const page = new URL(pageUrl);
  const resolved = new URL(value, page);
  const base = page.pathname.slice(0, page.pathname.lastIndexOf("/") + 1);
  return resolved.origin === page.origin && resolved.pathname.startsWith(base);
}

/** `http`, `https`, `mailto` or a relative address; never `javascript:` or another scheme. */
export function isAllowedLinkHref(href: string): boolean {
  const value = href.trim();
  if (value.length === 0 || value.length > 2048 || CONTROL.test(value)) return false;
  if (value.startsWith("//")) return false;
  if (!SCHEME.test(value)) return true;
  if (!URL.canParse(value)) return false;
  return ["http:", "https:", "mailto:"].includes(new URL(value).protocol);
}

/** G-5: turns an untrusted request into an allow-listed patch, or refuses it. */
export function validateDesignPatch(
  value: unknown,
  pageUrl: string,
): { readonly ok: true; readonly patch: ManualEditPatch } | { readonly ok: false } {
  if (!isRecord(value) || typeof value.kind !== "string") return { ok: false };
  if (new TextEncoder().encode(JSON.stringify(value)).byteLength > DESIGN_PATCH_MAX_BYTES)
    return { ok: false };
  const id = value.id;
  if (typeof id !== "string" || !DESIGN_TARGET_ID.test(id)) return { ok: false };
  switch (value.kind) {
    case "set-text":
      return boundedString(value.value, DESIGN_TEXT_MAX)
        ? { ok: true, patch: { id, kind: "set-text", value: value.value } }
        : { ok: false };
    case "set-style": {
      if (!isRecord(value.styles)) return { ok: false };
      const entries = Object.entries(value.styles);
      if (entries.length === 0) return { ok: false };
      const styles: Partial<ManualEditStyles> = {};
      for (const [name, style] of entries) {
        if (!DESIGN_STYLE_PROPS.has(name) || !boundedString(style, DESIGN_VALUE_MAX)) {
          return { ok: false };
        }
        // No addresses, escapes or declarations smuggled into a value.
        if (/url\s*\(|expression\s*\(|[\\;{}<>]|@import/iu.test(style)) return { ok: false };
        styles[name as keyof ManualEditStyles] = style;
      }
      return { ok: true, patch: { id, kind: "set-style", styles } };
    }
    case "set-image":
      return typeof value.src === "string" &&
        isSameGrantImageSource(value.src, pageUrl) &&
        boundedString(value.alt, DESIGN_ATTRIBUTE_VALUE_MAX)
        ? { ok: true, patch: { id, kind: "set-image", src: value.src.trim(), alt: value.alt } }
        : { ok: false };
    case "set-link":
      return typeof value.href === "string" &&
        isAllowedLinkHref(value.href) &&
        boundedString(value.text, DESIGN_TEXT_MAX)
        ? { ok: true, patch: { id, kind: "set-link", text: value.text, href: value.href.trim() } }
        : { ok: false };
    case "set-attributes": {
      if (!isRecord(value.attributes)) return { ok: false };
      const entries = Object.entries(value.attributes);
      if (entries.length === 0) return { ok: false };
      const attributes: Record<string, string> = {};
      for (const [name, attribute] of entries) {
        if (!DESIGN_SAFE_ATTRIBUTES.has(name)) return { ok: false };
        if (!boundedString(attribute, DESIGN_ATTRIBUTE_VALUE_MAX)) return { ok: false };
        attributes[name] = attribute;
      }
      return { ok: true, patch: { id, kind: "set-attributes", attributes } };
    }
    // set-full-source, set-outer-html, remove-element, set-token and anything else.
    default:
      return { ok: false };
  }
}

export function parseDesignSource(source: string): Document {
  return new DOMParser().parseFromString(source, "text/html");
}

/** The stamp for an element: its element-child path from `<body>`, as the server computes it. */
export function designStampFor(element: Element): string | null {
  const parts: number[] = [];
  let node: Element | null = element;
  const body = element.ownerDocument.body;
  while (node !== null && node !== body) {
    const parent: Element | null = node.parentElement;
    if (parent === null) return null;
    parts.unshift(Array.prototype.indexOf.call(parent.children, node));
    node = parent;
  }
  return node === body && parts.length > 0 ? `path-${parts.join("-")}` : null;
}

/** Applies the stamps in memory, to resolve a target the way the frame named it. */
export function stampDesignDocument(document: Document): void {
  for (const element of Array.from(document.body?.querySelectorAll("*") ?? [])) {
    const stamp = designStampFor(element);
    if (stamp !== null) element.setAttribute(DESIGN_SOURCE_PATH_ATTR, stamp);
  }
}

/** The vendored patcher's own serialization (`source-patches.ts` serializeSource). */
function serializeLikePatcher(document: Document, originalSource: string): string {
  if (!isManualEditFullHtmlDocument(originalSource)) return document.body.innerHTML;
  return `<!doctype html>\n${document.documentElement.outerHTML}`;
}

/** Desktop's settlement reads the page as XML after a lowercase `<!doctype html>` (G-7, fixture S). */
export function isSettlementShapedSource(source: string): boolean {
  if (source.slice(0, 15).toLowerCase() !== "<!doctype html>") return false;
  const parsed = new DOMParser().parseFromString(source.slice(15), "application/xml");
  return parsed.getElementsByTagName("parsererror").length === 0;
}

const VOID_ELEMENTS: ReadonlySet<string> = new Set([
  "area",
  "base",
  "br",
  "col",
  "embed",
  "hr",
  "img",
  "input",
  "link",
  "meta",
  "source",
  "track",
  "wbr",
]);

const escapeText = (value: string) =>
  value.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
const escapeAttribute = (value: string) => escapeText(value).replaceAll('"', "&quot;");

/**
 * HTML that is also well-formed XML: void elements self-close, text is escaped, raw-text elements
 * keep their text. Null when a raw-text element holds `<` or `&`, which XML cannot carry raw.
 */
export function serializeSettlementShaped(document: Document, doctype: string): string | null {
  let failed = false;
  const visit = (node: Node): string => {
    if (node.nodeType === Node.TEXT_NODE) {
      const parent = node.parentElement?.localName;
      const text = node.nodeValue ?? "";
      if (parent === "style" || parent === "script") {
        if (/[<&]/u.test(text)) failed = true;
        return text;
      }
      return escapeText(text);
    }
    if (node.nodeType === Node.COMMENT_NODE) return `<!--${node.nodeValue ?? ""}-->`;
    if (node.nodeType !== Node.ELEMENT_NODE) return "";
    const element = node as Element;
    const name = element.localName;
    const attributes = Array.from(element.attributes)
      .map((attribute) => ` ${attribute.name}="${escapeAttribute(attribute.value)}"`)
      .join("");
    const children =
      element instanceof HTMLTemplateElement
        ? Array.from(element.content.childNodes)
        : Array.from(element.childNodes);
    if (VOID_ELEMENTS.has(name) && children.length === 0) return `<${name}${attributes} />`;
    return `<${name}${attributes}>${children.map(visit).join("")}</${name}>`;
  };
  const html = visit(document.documentElement);
  return failed ? null : `${doctype}\n${html}`;
}

interface DesignAudit {
  readonly scripts: number;
  readonly scriptMarkup: ReadonlyArray<string>;
  readonly runtimeOverrides: boolean;
  readonly handlers: ReadonlyArray<string>;
  readonly externalUrls: ReadonlyArray<string>;
  readonly stamps: number;
  readonly dataOd: number;
}

const URL_ATTRIBUTES = [
  "src",
  "href",
  "xlink:href",
  "srcset",
  "poster",
  "action",
  "formaction",
  "data",
];

function externalUrlsIn(text: string): string[] {
  const urls: string[] = [];
  for (const match of text.matchAll(
    /url\(\s*(['"]?)([^'")]+)\1\s*\)|@import\s+(['"])([^'"]+)\3/giu,
  )) {
    const value = (match[2] ?? match[4] ?? "").trim();
    if (value) urls.push(value);
  }
  return urls;
}

const isExternalUrl = (value: string) => SCHEME.test(value.trim()) || value.trim().startsWith("//");

/** G-6 (3): what a patch must never add. */
export function auditDesignSource(source: string): DesignAudit {
  const document = parseDesignSource(source);
  const handlers: string[] = [];
  const urls: string[] = [];
  const scriptMarkup: string[] = [];
  let runtimeOverrides = false;
  let stamps = 0;
  let dataOd = 0;
  const elements = Array.from(document.querySelectorAll("*"));
  for (const element of elements) {
    if (element instanceof HTMLTemplateElement) {
      for (const child of element.content.querySelectorAll("*")) elements.push(child);
    }
    if (element.localName === "script") scriptMarkup.push(element.outerHTML);
    if (
      element.id === "od-manual-edit-runtime-overrides" ||
      element.id === "od-manual-edit-runtime-apply" ||
      element.matches("style[data-od-manual-edit-runtime-overrides]")
    )
      runtimeOverrides = true;
    for (const attribute of Array.from(element.attributes)) {
      const name = attribute.name.toLowerCase();
      if (name.startsWith("on")) handlers.push(`${name}=${attribute.value}`);
      if (name === DESIGN_SOURCE_PATH_ATTR || name === RUNTIME_ID_ATTR) stamps += 1;
      if (name.startsWith("data-od-")) dataOd += 1;
      if (URL_ATTRIBUTES.includes(name)) {
        for (const candidate of name === "srcset"
          ? attribute.value.split(",")
          : [attribute.value]) {
          const value = candidate.trim().split(/\s+/u)[0] ?? "";
          if (value) urls.push(value);
        }
      }
      if (name === "style") urls.push(...externalUrlsIn(attribute.value));
    }
    if (element.localName === "style") urls.push(...externalUrlsIn(element.textContent ?? ""));
  }
  return {
    scripts: scriptMarkup.length,
    scriptMarkup,
    runtimeOverrides,
    handlers,
    externalUrls: urls.filter(isExternalUrl),
    stamps,
    dataOd,
  };
}

/** Values in `after` beyond their count in `before` (a multiset difference). */
function added(before: ReadonlyArray<string>, after: ReadonlyArray<string>): string[] {
  const remaining = new Map<string, number>();
  for (const value of before) remaining.set(value, (remaining.get(value) ?? 0) + 1);
  const extra: string[] = [];
  for (const value of after) {
    const left = remaining.get(value) ?? 0;
    if (left > 0) remaining.set(value, left - 1);
    else extra.push(value);
  }
  return extra;
}

export function verifyDesignPatchResult(
  before: string,
  after: string,
  allowedUrls: ReadonlyArray<string> = [],
): boolean {
  const old = auditDesignSource(before);
  const next = auditDesignSource(after);
  return (
    !next.runtimeOverrides &&
    next.scripts === old.scripts &&
    next.scriptMarkup.every((script, index) => script === old.scriptMarkup[index]) &&
    next.stamps === 0 &&
    next.dataOd === 0 &&
    added(old.handlers, next.handlers).length === 0 &&
    added([...old.externalUrls, ...allowedUrls], next.externalUrls).length === 0
  );
}

export interface DesignPatchApplied {
  readonly ok: true;
  readonly source: string;
  /** False for a no-op: the bytes on disk stay exactly as they are. */
  readonly changed: boolean;
  /** The target's fields before the patch (text, href, src). */
  readonly before: { readonly text?: string; readonly href?: string; readonly src?: string };
}

/**
 * G-5/G-6: stamps in memory, resolves the target statically, runs the vendored patcher, strips
 * the stamps and audits the result. The returned source never carries a `data-od-*` stamp.
 */
export function applyDesignPatch(
  source: string,
  patch: ManualEditPatch,
): DesignPatchApplied | { readonly ok: false; readonly reason: DesignPatchRefusal } {
  if (
    !("id" in patch) ||
    !DESIGN_TARGET_ID.test(patch.id) ||
    patch.kind === "set-outer-html" ||
    patch.kind === "remove-element"
  )
    return { ok: false, reason: "refused" };
  // The patcher serializes a fragment as `body.innerHTML`, which would drop its head content.
  if (!isManualEditFullHtmlDocument(source)) return { ok: false, reason: "refused" };
  const document = parseDesignSource(source);
  // An authored id that collides with a stamp would let the patcher pick a different element.
  if (
    document.querySelector(`[data-od-id="${patch.id}"], [${RUNTIME_ID_ATTR}="${patch.id}"]`) !==
    null
  ) {
    return { ok: false, reason: "refused" };
  }
  stampDesignDocument(document);
  const stamped = serializeLikePatcher(document, source);
  if (readManualEditOuterHtml(stamped, patch.id) === "") return { ok: false, reason: "runtime" };
  const before = readManualEditFields(stamped, patch.id);
  const result = applyManualEditPatch(stamped, patch);
  if (!result.ok) return { ok: false, reason: "refused" };
  const patched = parseDesignSource(result.source);
  for (const element of Array.from(
    patched.querySelectorAll(`[${DESIGN_SOURCE_PATH_ATTR}], [${RUNTIME_ID_ATTR}]`),
  )) {
    element.removeAttribute(DESIGN_SOURCE_PATH_ATTR);
    element.removeAttribute(RUNTIME_ID_ATTR);
  }
  const settlement = isSettlementShapedSource(source)
    ? serializeSettlementShaped(patched, source.slice(0, 15))
    : null;
  const next = settlement ?? serializeLikePatcher(patched, source);
  const allowedUrls = patch.kind === "set-link" ? [patch.href] : [];
  if (!verifyDesignPatchResult(source, next, allowedUrls)) return { ok: false, reason: "unsafe" };
  return {
    ok: true,
    source: next,
    changed: next !== source,
    before: {
      ...(before.text === undefined ? {} : { text: before.text }),
      ...(before.href === undefined ? {} : { href: before.href }),
      ...(before.src === undefined ? {} : { src: before.src }),
    },
  };
}

function truncateUtf8(value: string, maxBytes: number): string {
  const encoder = new TextEncoder();
  if (encoder.encode(value).byteLength <= maxBytes) return value;
  const { read } = encoder.encodeInto(value, new Uint8Array(maxBytes - 3));
  return `${value.slice(0, read)}…`;
}

/** The panel report's selection (plan 5.2): element id, tag and a 1 KiB `outerHtml` excerpt. */
export function designSelectionLabel(target: {
  readonly id: string;
  readonly tagName: string;
  readonly outerHtml: string;
}): string {
  const excerpt = truncateUtf8(
    target.outerHtml.replace(/\s+/gu, " ").trim(),
    DESIGN_SELECTION_EXCERPT_BYTES,
  );
  return `<${target.tagName}> ${target.id}: ${excerpt}`;
}

const clip = (value: string) => (value.length > 200 ? `${value.slice(0, 199)}…` : value);
const kebab = (value: string) => value.replace(/[A-Z]/gu, (match) => `-${match.toLowerCase()}`);

/** Typed journal entries (plan 5.2) for one manual edit: `text`, `format` or `layout`. */
export function designJournalSummaries(input: {
  readonly path: string;
  readonly patch: ManualEditPatch;
  readonly target: string;
  readonly before: DesignPatchApplied["before"];
}): WorkUserEditSummary[] {
  const { patch, path, target, before } = input;
  const textEntry = (from: string, to: string): WorkUserEditSummary => ({
    kind: "text",
    path,
    anchor: target,
    diff: `- ${clip(from)}\n+ ${clip(to)}`,
  });
  switch (patch.kind) {
    case "set-text":
      return [textEntry(before.text ?? "", patch.value)];
    case "set-style": {
      const names = Object.keys(patch.styles);
      if (names.length > 0 && names.every((name) => DESIGN_LAYOUT_PROPS.has(name))) {
        return [
          {
            kind: "layout",
            target,
            action: names.includes("transform") ? "move" : "resize",
          },
        ];
      }
      return [{ kind: "format", target, properties: names.map(kebab) }];
    }
    case "set-image":
      return [{ kind: "format", target, properties: ["src", "alt"] }];
    case "set-link": {
      const entries: WorkUserEditSummary[] = [];
      if ((before.text ?? "") !== patch.text)
        entries.push(textEntry(before.text ?? "", patch.text));
      if ((before.href ?? "") !== patch.href)
        entries.push({ kind: "format", target, properties: ["href"] });
      return entries;
    }
    case "set-attributes":
      return [{ kind: "format", target, properties: Object.keys(patch.attributes) }];
    default:
      return [];
  }
}

/** HTML deck slides (`.slide`, `[data-slide]`), with their stamps, for the slide rail. */
export function designDeckSlides(source: string): ReadonlyArray<string> {
  const document = parseDesignSource(source);
  const slides = Array.from(document.querySelectorAll(".slide[data-slide], .slide, [data-slide]"));
  const unique = slides.filter((slide, index) => slides.indexOf(slide) === index);
  const outermost = unique.filter(
    (slide) => !unique.some((other) => other !== slide && other.contains(slide)),
  );
  if (outermost.length < 2) return [];
  return outermost.map(designStampFor).filter((stamp): stamp is string => stamp !== null);
}

/** Pages with linked images, stylesheets or links edit in Work but never settle as HTML (G-7). */
export function designUsesLinkedAssets(source: string): boolean {
  const document = parseDesignSource(source);
  if (document.querySelector("img, link, script[src], a[href], [src], [href], [srcset]")) {
    return true;
  }
  return /url\s*\(|@import/iu.test(source);
}
