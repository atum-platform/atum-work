export type DeckLayoutSeverity = "error" | "warning";

export type DeckLayoutIssueCode =
  | "no-slides"
  | "frame-not-size-container"
  | "fit-runtime-missing"
  | "fit-layer-missing"
  | "headline-truncation"
  | "funnel-label-clipped";

export interface DeckLayoutIssue {
  readonly code: DeckLayoutIssueCode;
  readonly severity: DeckLayoutSeverity;
  readonly message: string;
  readonly slideIndex?: number;
}

export interface DeckLayoutReport {
  readonly isDeck: boolean;
  readonly slideCount: number;
  readonly issues: ReadonlyArray<DeckLayoutIssue>;
}

type Specificity = readonly [number, number, number];

interface CssDeclaration {
  readonly value: string;
  readonly important: boolean;
}

interface ParsedElement {
  readonly tag: string;
  readonly id: string | undefined;
  readonly classes: ReadonlySet<string>;
  readonly attrs: ReadonlyMap<string, string>;
  readonly inlineStyle: ReadonlyMap<string, CssDeclaration>;
  readonly parent: ParsedElement | undefined;
  readonly depth: number;
  readonly siblingIndex: number;
  readonly children: ParsedElement[];
}

interface ParsedHtmlDocument {
  readonly elements: ReadonlyArray<ParsedElement>;
  readonly styles: ReadonlyArray<string>;
  readonly scripts: ReadonlyArray<string>;
}

interface ParsedCssRule {
  readonly selectors: ReadonlyArray<ParsedComplexSelector>;
  readonly declarations: ReadonlyMap<string, CssDeclaration>;
  readonly order: number;
}

type StructuralPseudoKind = "root" | "first-child" | "last-child" | "only-child";

type PseudoMatcher =
  | { readonly kind: StructuralPseudoKind }
  | {
      readonly kind: "functional";
      readonly name: "not" | "is" | "where";
      readonly args: ReadonlyArray<ParsedComplexSelector>;
    };

interface CompoundMatcher {
  readonly tag?: string;
  readonly id?: string;
  readonly classes: ReadonlyArray<string>;
  readonly attrs: ReadonlyArray<{
    readonly name: string;
    readonly op?: "=" | "~=" | "*=" | "^=" | "$=";
    readonly value?: string;
  }>;
  readonly pseudos: ReadonlyArray<PseudoMatcher>;
  readonly specificity: Specificity;
  readonly hasDynamicPseudo: boolean;
  readonly supported: boolean;
}

interface SelectorPart {
  readonly compound: CompoundMatcher;
  readonly combinatorToNext?: " " | ">";
}

interface ParsedComplexSelector {
  readonly parts: ReadonlyArray<SelectorPart>;
  readonly specificity: Specificity;
  readonly hasDynamicPseudo: boolean;
}

const MAX_HTML_ELEMENTS = 20_000;
const MAX_DOM_CLOSE_SCAN = 256;
const MAX_ANCESTOR_HOPS = 256;
const MAX_STYLE_BLOCKS = 128;
const MAX_SCRIPT_BLOCKS = 128;
const MAX_CSS_RULES = 4_000;
const MAX_CSS_AT_DEPTH = 16;
const MAX_SELECTOR_PARTS = 32;
const MAX_PSEUDO_NESTING_DEPTH = 4;

const VOID_HTML_TAGS: ReadonlySet<string> = new Set([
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
  "param",
  "source",
  "track",
  "wbr",
]);

const AT_RULE_DESCEND: ReadonlySet<string> = new Set([
  "media",
  "supports",
  "layer",
  "container",
  "document",
]);

const PRIMARY_MESSAGE_CLASSES: ReadonlySet<string> = new Set(["s-mega", "s-title", "s-lede"]);
const DECK_SLOT_CLASSES: ReadonlySet<string> = new Set([
  "s-mega",
  "s-title",
  "s-lede",
  "s-kicker",
  "slide-body",
  "slide-footer",
  "f-fit",
]);
const FUNNEL_LABEL_CLASSES: ReadonlySet<string> = new Set(["funnel-label", "pill-label"]);
const CLAMP_CLASS_PATTERN = /^(?:line-)?clamp-[1-9]\d*$/u;
const DECK_MARKER_PREFILTER = /data-atum-deck|data-slide|deck-frame|\bslide\b/iu;
const NON_CLAMP_VALUES: ReadonlySet<string> = new Set([
  "",
  "none",
  "unset",
  "initial",
  "revert",
  "revert-layer",
  "0",
]);

const DYNAMIC_PSEUDOS: ReadonlySet<string> = new Set([
  "hover",
  "focus",
  "focus-visible",
  "focus-within",
  "active",
  "visited",
  "target",
  "before",
  "after",
  "placeholder",
  "selection",
  "first-line",
  "first-letter",
]);

const STRUCTURAL_PSEUDOS: ReadonlySet<string> = new Set([
  "root",
  "first-child",
  "last-child",
  "only-child",
]);

function isAsciiWhitespace(code: number): boolean {
  return code === 32 || code === 9 || code === 10 || code === 13 || code === 12;
}

function isTagNameChar(code: number): boolean {
  return (
    (code >= 65 && code <= 90) ||
    (code >= 97 && code <= 122) ||
    (code >= 48 && code <= 57) ||
    code === 45 ||
    code === 58 ||
    code === 95
  );
}

function isAsciiAlpha(code: number): boolean {
  return (code >= 65 && code <= 90) || (code >= 97 && code <= 122);
}

function compareSpecificity(a: Specificity, b: Specificity): number {
  if (a[0] !== b[0]) return a[0] - b[0];
  if (a[1] !== b[1]) return a[1] - b[1];
  return a[2] - b[2];
}

function addSpecificity(a: Specificity, b: Specificity): Specificity {
  return [a[0] + b[0], a[1] + b[1], a[2] + b[2]];
}

function maxSpecificity(list: ReadonlyArray<Specificity>): Specificity {
  let best: Specificity = [0, 0, 0];
  for (const item of list) {
    if (compareSpecificity(item, best) > 0) {
      best = item;
    }
  }
  return best;
}

function stripCssComments(css: string): string {
  let out = "";
  let i = 0;
  const len = css.length;
  let quote = 0;
  while (i < len) {
    const ch = css.charCodeAt(i);
    if (quote !== 0) {
      out += css[i];
      if (ch === 92 && i + 1 < len) {
        out += css[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = 0;
      i += 1;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
      out += css[i];
      i += 1;
      continue;
    }
    if (ch === 47 && i + 1 < len && css.charCodeAt(i + 1) === 42) {
      const end = css.indexOf("*/", i + 2);
      if (end === -1) break;
      out += " ";
      i = end + 2;
      continue;
    }
    out += css[i];
    i += 1;
  }
  return out;
}

function stripJsComments(script: string): string {
  let out = "";
  let i = 0;
  const len = script.length;
  let quote = 0;
  while (i < len) {
    const ch = script.charCodeAt(i);
    if (quote !== 0) {
      out += script[i];
      if (ch === 92 && i + 1 < len) {
        out += script[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = 0;
      i += 1;
      continue;
    }
    if (ch === 34 || ch === 39 || ch === 96) {
      quote = ch;
      out += script[i];
      i += 1;
      continue;
    }
    if (ch === 47 && i + 1 < len) {
      const next = script.charCodeAt(i + 1);
      if (next === 47) {
        const nl = script.indexOf("\n", i + 2);
        if (nl === -1) break;
        out += "\n";
        i = nl + 1;
        continue;
      }
      if (next === 42) {
        const end = script.indexOf("*/", i + 2);
        if (end === -1) break;
        out += " ";
        i = end + 2;
        continue;
      }
    }
    out += script[i];
    i += 1;
  }
  return out;
}

function parseCssDeclarations(raw: string): Map<string, CssDeclaration> {
  const cleaned = stripCssComments(raw);
  const declarations = new Map<string, CssDeclaration>();
  let start = 0;
  let depthParen = 0;
  let quote = 0;
  const len = cleaned.length;

  const commit = (segment: string) => {
    const colon = segment.indexOf(":");
    if (colon <= 0) return;
    const prop = segment.slice(0, colon).trim().toLowerCase();
    if (prop.length === 0) return;
    let value = segment.slice(colon + 1).trim();
    let important = false;
    if (/!\s*important$/iu.test(value)) {
      important = true;
      value = value.replace(/!\s*important$/iu, "").trim();
    }
    const normalized = value.toLowerCase();
    const prev = declarations.get(prop);
    if (prev === undefined || !prev.important || important) {
      declarations.set(prop, { value: normalized, important });
    }
  };

  for (let i = 0; i < len; i += 1) {
    const ch = cleaned.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 92) {
        i += 1;
      } else if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 40) {
      depthParen += 1;
    } else if (ch === 41 && depthParen > 0) {
      depthParen -= 1;
    } else if (ch === 59 && depthParen === 0) {
      commit(cleaned.slice(start, i));
      start = i + 1;
    }
  }
  if (start < len) {
    commit(cleaned.slice(start));
  }
  return declarations;
}

function splitTopLevel(input: string, delimiterCode: number): string[] {
  const parts: string[] = [];
  let start = 0;
  let paren = 0;
  let bracket = 0;
  let quote = 0;
  for (let i = 0; i < input.length; i += 1) {
    const ch = input.charCodeAt(i);
    if (quote !== 0) {
      if (ch === 92) {
        i += 1;
      } else if (ch === quote) {
        quote = 0;
      }
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
    } else if (ch === 40) {
      paren += 1;
    } else if (ch === 41 && paren > 0) {
      paren -= 1;
    } else if (ch === 91) {
      bracket += 1;
    } else if (ch === 93 && bracket > 0) {
      bracket -= 1;
    } else if (ch === delimiterCode && paren === 0 && bracket === 0) {
      const piece = input.slice(start, i).trim();
      if (piece.length > 0) parts.push(piece);
      start = i + 1;
    }
  }
  const tail = input.slice(start).trim();
  if (tail.length > 0) parts.push(tail);
  return parts;
}

function parseCssBlock(css: string, out: ParsedCssRule[], atDepth: number): void {
  if (atDepth > MAX_CSS_AT_DEPTH || out.length >= MAX_CSS_RULES) return;
  let i = 0;
  const len = css.length;
  while (i < len && out.length < MAX_CSS_RULES) {
    while (i < len && (isAsciiWhitespace(css.charCodeAt(i)) || css.charCodeAt(i) === 59)) {
      i += 1;
    }
    if (i >= len) break;

    const preludeStart = i;
    let quote = 0;
    let paren = 0;
    let bracket = 0;
    let foundBrace = false;

    while (i < len) {
      const ch = css.charCodeAt(i);
      if (quote !== 0) {
        if (ch === 92) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = 0;
        i += 1;
        continue;
      }
      if (ch === 34 || ch === 39) {
        quote = ch;
      } else if (ch === 40) {
        paren += 1;
      } else if (ch === 41 && paren > 0) {
        paren -= 1;
      } else if (ch === 91) {
        bracket += 1;
      } else if (ch === 93 && bracket > 0) {
        bracket -= 1;
      } else if (ch === 59 && paren === 0 && bracket === 0) {
        i += 1;
        break;
      } else if (ch === 123 && paren === 0 && bracket === 0) {
        foundBrace = true;
        break;
      }
      i += 1;
    }

    if (!foundBrace) continue;

    const prelude = css.slice(preludeStart, i).trim();
    const bodyStart = i + 1;
    let depth = 1;
    i = bodyStart;
    quote = 0;
    while (i < len && depth > 0) {
      const ch = css.charCodeAt(i);
      if (quote !== 0) {
        if (ch === 92) {
          i += 2;
          continue;
        }
        if (ch === quote) quote = 0;
        i += 1;
        continue;
      }
      if (ch === 34 || ch === 39) {
        quote = ch;
      } else if (ch === 123) {
        depth += 1;
      } else if (ch === 125) {
        depth -= 1;
      }
      i += 1;
    }
    const bodyEnd = depth === 0 ? i - 1 : len;
    const body = css.slice(bodyStart, bodyEnd);

    if (prelude.startsWith("@")) {
      const atName =
        prelude
          .slice(1)
          .split(/[\s({]/u, 1)[0]
          ?.toLowerCase() ?? "";
      if (AT_RULE_DESCEND.has(atName)) {
        // Skip @media print for screen layout rules so print-only overrides do not satisfy or break screen invariants.
        const isPrintOnly =
          atName === "media" && /^\s*@media\s+print\b/iu.test(prelude) && !prelude.includes(",");
        if (!isPrintOnly) {
          parseCssBlock(body, out, atDepth + 1);
        }
      }
      continue;
    }

    const rawSelectors = splitTopLevel(prelude, 44);
    if (rawSelectors.length === 0) continue;
    const declarations = parseCssDeclarations(body);
    if (declarations.size === 0) continue;
    const selectors: ParsedComplexSelector[] = [];
    for (const rawSelector of rawSelectors) {
      const parsedSelector = parseComplexSelector(rawSelector, 0);
      if (parsedSelector !== null) {
        selectors.push(parsedSelector);
      }
    }
    if (selectors.length > 0) {
      out.push({ selectors, declarations, order: out.length });
    }
  }
}

function parseStylesheets(styles: ReadonlyArray<string>): ReadonlyArray<ParsedCssRule> {
  const rules: ParsedCssRule[] = [];
  for (const style of styles) {
    if (rules.length >= MAX_CSS_RULES) break;
    parseCssBlock(stripCssComments(style), rules, 0);
  }
  return rules;
}

function findClosingRawTag(html: string, start: number, tagName: string): number {
  const tagLen = tagName.length;
  let pos = start;
  while (pos < html.length) {
    const idx = html.indexOf("</", pos);
    if (idx === -1) return -1;
    const tagStart = idx + 2;
    const after = tagStart + tagLen;
    if (after > html.length) return -1;
    let matched = true;
    for (let k = 0; k < tagLen; k += 1) {
      const code = html.charCodeAt(tagStart + k);
      const lowered = code >= 65 && code <= 90 ? code + 32 : code;
      if (lowered !== tagName.charCodeAt(k)) {
        matched = false;
        break;
      }
    }
    if (!matched) {
      pos = tagStart;
      continue;
    }
    if (after >= html.length) return idx;
    const nextCode = html.charCodeAt(after);
    if (nextCode === 62 || isAsciiWhitespace(nextCode) || nextCode === 47) {
      return idx;
    }
    pos = after;
  }
  return -1;
}

function parseHtmlDocument(html: string): ParsedHtmlDocument {
  const elements: ParsedElement[] = [];
  const styles: string[] = [];
  const scripts: string[] = [];
  const stack: ParsedElement[] = [];
  let topLevelCount = 0;

  let i = 0;
  const len = html.length;

  while (i < len) {
    const lt = html.indexOf("<", i);
    if (lt === -1) break;
    i = lt;

    if (html.startsWith("<!--", i)) {
      const end = html.indexOf("-->", i + 4);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (html.startsWith("<![CDATA[", i)) {
      const end = html.indexOf("]]>", i + 9);
      i = end === -1 ? len : end + 3;
      continue;
    }

    if (i + 1 < len && (html.charCodeAt(i + 1) === 33 || html.charCodeAt(i + 1) === 63)) {
      const end = html.indexOf(">", i + 2);
      i = end === -1 ? len : end + 1;
      continue;
    }

    // Closing tag
    if (i + 1 < len && html.charCodeAt(i + 1) === 47) {
      let cursor = i + 2;
      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) cursor += 1;
      const nameStart = cursor;
      while (cursor < len && isTagNameChar(html.charCodeAt(cursor))) cursor += 1;
      const closeName = html.slice(nameStart, cursor).toLowerCase();
      const gt = html.indexOf(">", cursor);
      i = gt === -1 ? len : gt + 1;
      if (closeName.length > 0) {
        const minIndex = Math.max(0, stack.length - MAX_DOM_CLOSE_SCAN);
        for (let s = stack.length - 1; s >= minIndex; s -= 1) {
          if (stack[s]!.tag === closeName) {
            stack.length = s;
            break;
          }
        }
      }
      continue;
    }

    // Opening tag
    if (i + 1 >= len || !isAsciiAlpha(html.charCodeAt(i + 1))) {
      i += 1;
      continue;
    }

    let cursor = i + 1;
    while (cursor < len && isTagNameChar(html.charCodeAt(cursor))) cursor += 1;
    const tag = html.slice(i + 1, cursor).toLowerCase();

    const attrs = new Map<string, string>();
    let selfClosing = false;

    while (cursor < len) {
      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) cursor += 1;
      if (cursor >= len) break;
      const ch = html.charCodeAt(cursor);
      if (ch === 62) {
        cursor += 1;
        break;
      }
      if (ch === 47) {
        selfClosing = true;
        cursor += 1;
        while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) cursor += 1;
        if (cursor < len && html.charCodeAt(cursor) === 62) {
          cursor += 1;
          break;
        }
        continue;
      }

      const attrStart = cursor;
      while (cursor < len) {
        const c = html.charCodeAt(cursor);
        if (isAsciiWhitespace(c) || c === 61 || c === 62 || c === 47) break;
        cursor += 1;
      }
      const attrName = html.slice(attrStart, cursor).toLowerCase();
      if (attrName.length === 0) {
        cursor += 1;
        continue;
      }

      while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) cursor += 1;
      let attrValue = "";
      if (cursor < len && html.charCodeAt(cursor) === 61) {
        cursor += 1;
        while (cursor < len && isAsciiWhitespace(html.charCodeAt(cursor))) cursor += 1;
        if (cursor < len) {
          const q = html.charCodeAt(cursor);
          if (q === 34 || q === 39) {
            cursor += 1;
            const valStart = cursor;
            const valEnd = html.indexOf(String.fromCharCode(q), cursor);
            if (valEnd === -1) {
              attrValue = html.slice(valStart);
              cursor = len;
            } else {
              attrValue = html.slice(valStart, valEnd);
              cursor = valEnd + 1;
            }
          } else {
            const valStart = cursor;
            while (cursor < len) {
              const c = html.charCodeAt(cursor);
              if (isAsciiWhitespace(c) || c === 62) break;
              cursor += 1;
            }
            attrValue = html.slice(valStart, cursor);
          }
        }
      }
      attrs.set(attrName, attrValue);
    }

    i = cursor;

    const isRawTextTag = (tag === "style" || tag === "script") && !selfClosing;
    if (isRawTextTag) {
      const closeIdx = findClosingRawTag(html, i, tag);
      const rawContent = closeIdx === -1 ? html.slice(i) : html.slice(i, closeIdx);
      if (tag === "style") {
        if (styles.length < MAX_STYLE_BLOCKS) styles.push(rawContent);
      } else if (scripts.length < MAX_SCRIPT_BLOCKS) {
        scripts.push(rawContent);
      }
      if (closeIdx === -1) {
        i = len;
      } else {
        const closeEnd = html.indexOf(">", closeIdx);
        i = closeEnd === -1 ? len : closeEnd + 1;
      }
    }

    if (elements.length >= MAX_HTML_ELEMENTS) {
      continue;
    }

    const classAttr = attrs.get("class") ?? "";
    const classes = new Set(
      classAttr
        .split(/\s+/u)
        .map((name) => name.trim())
        .filter((name) => name.length > 0),
    );
    const idValue = attrs.get("id")?.trim();
    const styleAttr = attrs.get("style");
    const parent = stack.at(-1);
    const siblingIndex = parent !== undefined ? parent.children.length : topLevelCount++;
    const element: ParsedElement = {
      tag,
      id: idValue && idValue.length > 0 ? idValue : undefined,
      classes,
      attrs,
      inlineStyle: styleAttr ? parseCssDeclarations(styleAttr) : new Map(),
      parent,
      depth: stack.length,
      siblingIndex,
      children: [],
    };
    if (parent !== undefined) {
      parent.children.push(element);
    }
    elements.push(element);

    if (!selfClosing && !isRawTextTag && !VOID_HTML_TAGS.has(tag)) {
      stack.push(element);
    }
  }

  return { elements, styles, scripts };
}

function unsupportedCompound(hasDynamicPseudo: boolean): CompoundMatcher {
  return {
    classes: [],
    attrs: [],
    pseudos: [],
    specificity: [0, 0, 0],
    hasDynamicPseudo,
    supported: false,
  };
}

function parseCompoundSelector(raw: string, pseudoDepth: number): CompoundMatcher {
  let i = 0;
  const len = raw.length;
  let tag: string | undefined;
  let id: string | undefined;
  const classes: string[] = [];
  const attrs: Array<{
    readonly name: string;
    readonly op?: "=" | "~=" | "*=" | "^=" | "$=";
    readonly value?: string;
  }> = [];
  const pseudos: PseudoMatcher[] = [];
  let hasDynamicPseudo = false;
  let specIds = 0;
  let specClassLike = 0;
  let specTags = 0;

  while (i < len) {
    const ch = raw.charCodeAt(i);
    if (ch === 42) {
      tag = "*";
      i += 1;
      continue;
    }
    if (ch === 46) {
      i += 1;
      const start = i;
      while (i < len && !".#[]:".includes(raw[i]!)) i += 1;
      const name = raw.slice(start, i);
      if (name.length === 0) return unsupportedCompound(hasDynamicPseudo);
      classes.push(name);
      specClassLike += 1;
      continue;
    }
    if (ch === 35) {
      i += 1;
      const start = i;
      while (i < len && !".#[]:".includes(raw[i]!)) i += 1;
      const parsedId = raw.slice(start, i);
      if (parsedId.length === 0) return unsupportedCompound(hasDynamicPseudo);
      id = parsedId;
      specIds += 1;
      continue;
    }
    if (ch === 91) {
      const end = raw.indexOf("]", i + 1);
      if (end === -1) return unsupportedCompound(hasDynamicPseudo);
      const inner = raw.slice(i + 1, end).trim();
      i = end + 1;
      const match =
        /^([a-zA-Z_][\w:-]*)(?:\s*([~*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/u.exec(inner);
      if (!match) return unsupportedCompound(hasDynamicPseudo);
      const attrName = match[1]!.toLowerCase();
      const op = match[2] as "=" | "~=" | "*=" | "^=" | "$=" | undefined;
      const value = match[3] ?? match[4] ?? match[5];
      attrs.push({
        name: attrName,
        ...(op === undefined ? {} : { op }),
        ...(value === undefined ? {} : { value }),
      });
      specClassLike += 1;
      continue;
    }
    if (ch === 58) {
      const isDoubleColon = i + 1 < len && raw.charCodeAt(i + 1) === 58;
      i += isDoubleColon ? 2 : 1;
      const start = i;
      while (i < len && !".#[]:(".includes(raw[i]!)) i += 1;
      const pseudoName = raw.slice(start, i).toLowerCase();
      if (pseudoName.length === 0) return unsupportedCompound(hasDynamicPseudo);

      let argText: string | undefined;
      if (i < len && raw.charCodeAt(i) === 40) {
        const argStart = i + 1;
        let depth = 1;
        let quote = 0;
        i += 1;
        while (i < len && depth > 0) {
          const c = raw.charCodeAt(i);
          if (quote !== 0) {
            if (c === 92) {
              i += 2;
              continue;
            }
            if (c === quote) quote = 0;
            i += 1;
            continue;
          }
          if (c === 34 || c === 39) {
            quote = c;
          } else if (c === 40) {
            depth += 1;
          } else if (c === 41) {
            depth -= 1;
          }
          i += 1;
        }
        if (depth !== 0) return unsupportedCompound(hasDynamicPseudo);
        argText = raw.slice(argStart, i - 1);
      }

      if (isDoubleColon || DYNAMIC_PSEUDOS.has(pseudoName)) {
        hasDynamicPseudo = true;
        specTags += isDoubleColon ? 1 : 0;
        specClassLike += isDoubleColon ? 0 : 1;
        continue;
      }

      if (argText === undefined && STRUCTURAL_PSEUDOS.has(pseudoName)) {
        pseudos.push({ kind: pseudoName as StructuralPseudoKind });
        specClassLike += 1;
        continue;
      }

      if (
        argText !== undefined &&
        (pseudoName === "not" || pseudoName === "is" || pseudoName === "where") &&
        pseudoDepth < MAX_PSEUDO_NESTING_DEPTH
      ) {
        const rawArgs = splitTopLevel(argText, 44);
        if (rawArgs.length === 0) return unsupportedCompound(hasDynamicPseudo);
        const parsedArgs: ParsedComplexSelector[] = [];
        for (const rawArg of rawArgs) {
          const parsedArg = parseComplexSelector(rawArg, pseudoDepth + 1);
          if (parsedArg === null) return unsupportedCompound(hasDynamicPseudo);
          parsedArgs.push(parsedArg);
        }
        pseudos.push({ kind: "functional", name: pseudoName, args: parsedArgs });
        if (pseudoName !== "where") {
          const argSpec = maxSpecificity(parsedArgs.map((arg) => arg.specificity));
          specIds += argSpec[0];
          specClassLike += argSpec[1];
          specTags += argSpec[2];
        }
        continue;
      }

      // Fail closed on unmodeled pseudo-classes (e.g. :nth-child, :has, :checked) so we never match blindly.
      return unsupportedCompound(hasDynamicPseudo);
    }
    const start = i;
    while (i < len && !".#[]:".includes(raw[i]!)) i += 1;
    if (i === start) return unsupportedCompound(hasDynamicPseudo);
    tag = raw.slice(start, i).toLowerCase();
    specTags += 1;
  }

  return {
    ...(tag === undefined ? {} : { tag }),
    ...(id === undefined ? {} : { id }),
    classes,
    attrs,
    pseudos,
    specificity: [specIds, specClassLike, specTags],
    hasDynamicPseudo,
    supported: true,
  };
}

function matchesStructuralPseudo(element: ParsedElement, kind: StructuralPseudoKind): boolean {
  switch (kind) {
    case "root":
      return element.parent === undefined || element.tag === "html";
    case "first-child":
      return element.parent !== undefined ? element.siblingIndex === 0 : element.tag === "html";
    case "last-child":
      return (
        element.parent !== undefined && element.siblingIndex === element.parent.children.length - 1
      );
    case "only-child":
      return element.parent !== undefined && element.parent.children.length === 1;
  }
}

function matchesCompound(
  element: ParsedElement,
  compound: CompoundMatcher,
  allowDynamicPseudo: boolean,
): boolean {
  if (!compound.supported) return false;
  if (compound.tag !== undefined && compound.tag !== "*" && element.tag !== compound.tag) {
    return false;
  }
  if (compound.id !== undefined && element.id !== compound.id) {
    return false;
  }
  for (const cls of compound.classes) {
    if (!element.classes.has(cls)) return false;
  }
  for (const attr of compound.attrs) {
    if (!element.attrs.has(attr.name)) return false;
    if (attr.op !== undefined && attr.value !== undefined) {
      const actual = element.attrs.get(attr.name) ?? "";
      switch (attr.op) {
        case "=":
          if (actual !== attr.value) return false;
          break;
        case "~=":
          if (!actual.split(/\s+/u).includes(attr.value)) return false;
          break;
        case "*=":
          if (!actual.includes(attr.value)) return false;
          break;
        case "^=":
          if (!actual.startsWith(attr.value)) return false;
          break;
        case "$=":
          if (!actual.endsWith(attr.value)) return false;
          break;
      }
    }
  }
  for (const pseudo of compound.pseudos) {
    if (pseudo.kind !== "functional") {
      if (!matchesStructuralPseudo(element, pseudo.kind)) return false;
      continue;
    }
    const anyMatched = pseudo.args.some((arg) =>
      matchesParsedSelector(element, arg, allowDynamicPseudo),
    );
    if (pseudo.name === "not" && anyMatched) return false;
    if ((pseudo.name === "is" || pseudo.name === "where") && !anyMatched) return false;
  }
  return true;
}

function parseComplexSelector(selector: string, pseudoDepth: number): ParsedComplexSelector | null {
  const tokens: Array<string> = [];
  let i = 0;
  const len = selector.length;
  let current = "";
  let paren = 0;
  let bracket = 0;
  let quote = 0;

  const flush = () => {
    const trimmed = current.trim();
    if (trimmed.length > 0) tokens.push(trimmed);
    current = "";
  };

  while (i < len) {
    const ch = selector.charCodeAt(i);
    if (quote !== 0) {
      current += selector[i];
      if (ch === 92 && i + 1 < len) {
        current += selector[i + 1];
        i += 2;
        continue;
      }
      if (ch === quote) quote = 0;
      i += 1;
      continue;
    }
    if (ch === 34 || ch === 39) {
      quote = ch;
      current += selector[i];
      i += 1;
      continue;
    }
    if (ch === 40) {
      paren += 1;
      current += selector[i];
      i += 1;
      continue;
    }
    if (ch === 41 && paren > 0) {
      paren -= 1;
      current += selector[i];
      i += 1;
      continue;
    }
    if (ch === 91) {
      bracket += 1;
      current += selector[i];
      i += 1;
      continue;
    }
    if (ch === 93 && bracket > 0) {
      bracket -= 1;
      current += selector[i];
      i += 1;
      continue;
    }
    if (paren === 0 && bracket === 0) {
      if (ch === 62) {
        flush();
        tokens.push(">");
        i += 1;
        continue;
      }
      if (ch === 43 || ch === 126) {
        return null;
      }
      if (isAsciiWhitespace(ch)) {
        flush();
        while (i < len && isAsciiWhitespace(selector.charCodeAt(i))) i += 1;
        if (
          tokens.length > 0 &&
          tokens.at(-1) !== ">" &&
          i < len &&
          selector.charCodeAt(i) !== 62 &&
          selector.charCodeAt(i) !== 43 &&
          selector.charCodeAt(i) !== 126
        ) {
          tokens.push(" ");
        }
        continue;
      }
    }
    current += selector[i];
    i += 1;
  }
  flush();

  if (tokens.length === 0) return null;
  const parts: SelectorPart[] = [];
  let specificity: Specificity = [0, 0, 0];
  let hasDynamicPseudo = false;

  for (let t = 0; t < tokens.length; t += 1) {
    if (parts.length >= MAX_SELECTOR_PARTS) return null;
    const token = tokens[t]!;
    if (token === ">" || token === " ") return null;
    const compound = parseCompoundSelector(token, pseudoDepth);
    if (!compound.supported) return null;
    specificity = addSpecificity(specificity, compound.specificity);
    if (compound.hasDynamicPseudo) hasDynamicPseudo = true;
    const next = tokens[t + 1];
    if (next === ">" || next === " ") {
      parts.push({ compound, combinatorToNext: next });
      t += 1;
    } else {
      parts.push({ compound });
    }
  }
  if (parts.length === 0 || parts.at(-1)!.combinatorToNext !== undefined) return null;

  return { parts, specificity, hasDynamicPseudo };
}

function matchesParsedSelector(
  element: ParsedElement,
  selector: ParsedComplexSelector,
  allowDynamicPseudo: boolean,
): boolean {
  if (!allowDynamicPseudo && selector.hasDynamicPseudo) {
    return false;
  }
  const { parts } = selector;
  if (parts.length === 0) return false;

  // Iteratively match trailing child (`>`) chain anchored at `element`, then greedily match earlier chains at lowest qualifying ancestors.
  let idx = parts.length - 1;
  let anchor: ParsedElement | undefined = element;
  if (!matchesCompound(anchor, parts[idx]!.compound, allowDynamicPseudo)) return false;

  while (idx > 0 && parts[idx - 1]!.combinatorToNext === ">") {
    idx -= 1;
    anchor = anchor.parent;
    if (
      anchor === undefined ||
      !matchesCompound(anchor, parts[idx]!.compound, allowDynamicPseudo)
    ) {
      return false;
    }
  }

  while (idx > 0) {
    const chainEnd = idx - 1;
    let chainStart = chainEnd;
    while (chainStart > 0 && parts[chainStart - 1]!.combinatorToNext === ">") {
      chainStart -= 1;
    }
    let matchedTop: ParsedElement | undefined;
    let hops = 0;
    for (
      let candidate = anchor.parent;
      candidate !== undefined && hops < MAX_ANCESTOR_HOPS;
      candidate = candidate.parent, hops += 1
    ) {
      let probe: ParsedElement | undefined = candidate;
      let ok = true;
      for (let k = chainEnd; k >= chainStart; k -= 1) {
        if (
          probe === undefined ||
          !matchesCompound(probe, parts[k]!.compound, allowDynamicPseudo)
        ) {
          ok = false;
          break;
        }
        if (k > chainStart) probe = probe.parent;
      }
      if (ok) {
        matchedTop = probe;
        break;
      }
    }
    if (matchedTop === undefined) return false;
    anchor = matchedTop;
    idx = chainStart;
  }

  return true;
}

interface CascadeCandidate {
  readonly value: string;
  readonly important: boolean;
  readonly isInline: boolean;
  readonly specificity: Specificity;
  readonly order: number;
}

function compareCascadeCandidate(next: CascadeCandidate, current: CascadeCandidate): number {
  if (next.important !== current.important) return next.important ? 1 : -1;
  if (next.isInline !== current.isInline) return next.isInline ? 1 : -1;
  const specDiff = compareSpecificity(next.specificity, current.specificity);
  if (specDiff !== 0) return specDiff;
  return next.order - current.order;
}

function computeEffectiveStyles(
  element: ParsedElement,
  rules: ReadonlyArray<ParsedCssRule>,
  allowDynamicPseudo: boolean,
): Map<string, string> {
  const winners = new Map<string, CascadeCandidate>();
  const applyCandidate = (prop: string, candidate: CascadeCandidate) => {
    const existing = winners.get(prop);
    if (existing === undefined || compareCascadeCandidate(candidate, existing) >= 0) {
      winners.set(prop, candidate);
    }
  };

  for (const rule of rules) {
    let bestSpec: Specificity | undefined;
    for (const selector of rule.selectors) {
      if (matchesParsedSelector(element, selector, allowDynamicPseudo)) {
        if (bestSpec === undefined || compareSpecificity(selector.specificity, bestSpec) > 0) {
          bestSpec = selector.specificity;
        }
      }
    }
    if (bestSpec === undefined) continue;
    for (const [prop, decl] of rule.declarations) {
      applyCandidate(prop, {
        value: decl.value,
        important: decl.important,
        isInline: false,
        specificity: bestSpec,
        order: rule.order,
      });
    }
  }

  for (const [prop, decl] of element.inlineStyle) {
    applyCandidate(prop, {
      value: decl.value,
      important: decl.important,
      isInline: true,
      specificity: [0, 0, 0],
      order: Number.MAX_SAFE_INTEGER,
    });
  }

  const out = new Map<string, string>();
  for (const [prop, winner] of winners) {
    out.set(prop, winner.value);
  }
  return out;
}

function isSizeContainerStyle(styles: ReadonlyMap<string, string>): boolean {
  const containerType = styles.get("container-type");
  if (containerType !== undefined) {
    const tokens = containerType.split(/\s+/u);
    if (tokens.includes("size")) return true;
  }
  const containerShorthand = styles.get("container");
  if (containerShorthand !== undefined) {
    const slash = containerShorthand.indexOf("/");
    if (slash !== -1) {
      const typeTokens = containerShorthand
        .slice(slash + 1)
        .trim()
        .split(/\s+/u);
      if (typeTokens.includes("size")) return true;
    }
  }
  return false;
}

function hasClampClass(element: ParsedElement): boolean {
  for (const cls of element.classes) {
    if (CLAMP_CLASS_PATTERN.test(cls)) return true;
  }
  return false;
}

function hasLineClampStyle(styles: ReadonlyMap<string, string>): boolean {
  for (const prop of ["-webkit-line-clamp", "line-clamp"] as const) {
    const value = styles.get(prop);
    if (value !== undefined && !NON_CLAMP_VALUES.has(value)) {
      return true;
    }
  }
  return false;
}

function hasOverflowHidden(styles: ReadonlyMap<string, string>): boolean {
  const overflowX = styles.get("overflow-x");
  if (overflowX === "hidden" || overflowX === "clip") return true;
  const overflow = styles.get("overflow");
  if (overflow !== undefined) {
    const first = overflow.split(/\s+/u)[0];
    if (first === "hidden" || first === "clip") return true;
  }
  return false;
}

function hasMatchingAncestor(
  element: ParsedElement,
  predicate: (anc: ParsedElement) => boolean,
): boolean {
  let hops = 0;
  for (
    let cur = element.parent;
    cur !== undefined && hops < MAX_ANCESTOR_HOPS;
    cur = cur.parent, hops += 1
  ) {
    if (predicate(cur)) return true;
  }
  return false;
}

function hasFitLayerDescendant(element: ParsedElement): boolean {
  const stack: ParsedElement[] = [...element.children];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    if (cur.classes.has("f-fit") || cur.attrs.has("data-fit-layer")) {
      return true;
    }
    for (const child of cur.children) {
      stack.push(child);
    }
  }
  return false;
}

function hasDeckSlotDescendant(element: ParsedElement): boolean {
  const stack: ParsedElement[] = [...element.children];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    for (const cls of cur.classes) {
      if (DECK_SLOT_CLASSES.has(cls)) return true;
    }
    if (cur.attrs.has("data-fit-layer")) return true;
    for (const child of cur.children) {
      stack.push(child);
    }
  }
  return false;
}

function hasFitRuntimeScript(scripts: ReadonlyArray<string>): boolean {
  for (const rawScript of scripts) {
    const script = stripJsComments(rawScript);
    const referencesFitTarget =
      /f-fit|data-fit-layer|fit-layer|fitLayer/u.test(script) ||
      (/\bscale\b/u.test(script) && /\.slide|data-slide/u.test(script));
    if (!referencesFitTarget) continue;
    const measuresLayout =
      /\b(?:scrollHeight|clientHeight|scrollWidth|clientWidth|offsetHeight|offsetWidth|getBoundingClientRect)\b/u.test(
        script,
      );
    const appliesScaleOrResize =
      /\b(?:scale|transform|fontSize|zoom|ResizeObserver|setProperty)\b/u.test(script);
    if (measuresLayout && appliesScaleOrResize) {
      return true;
    }
  }
  return false;
}

function isPrimarySlideMarker(element: ParsedElement): boolean {
  return element.classes.has("slide") || element.attrs.has("data-slide");
}

function isDeckFrameMarker(element: ParsedElement): boolean {
  return element.classes.has("deck-frame");
}

function detectHtmlDeckDocument(
  parsed: ParsedHtmlDocument,
  getRules: () => ReadonlyArray<ParsedCssRule>,
): boolean {
  let hasDeckContainer = false;
  const slideElements: ParsedElement[] = [];

  for (const element of parsed.elements) {
    if (element.attrs.has("data-atum-deck") || element.attrs.has("data-slide")) {
      return true;
    }
    if (isDeckFrameMarker(element)) {
      return true;
    }
    if (element.classes.has("deck")) {
      hasDeckContainer = true;
    }
    if (element.classes.has("slide")) {
      slideElements.push(element);
    }
  }

  if (slideElements.length === 0) {
    return false;
  }

  if (hasDeckContainer) {
    return true;
  }

  for (const slide of slideElements) {
    if (
      slide.classes.has("f-fit") ||
      slide.attrs.has("data-fit-layer") ||
      hasDeckSlotDescendant(slide) ||
      slide.inlineStyle.has("container-type")
    ) {
      return true;
    }
  }

  const rules = getRules();
  for (const slide of slideElements) {
    const styles = computeEffectiveStyles(slide, rules, false);
    if (styles.has("container-type")) {
      return true;
    }
  }

  return false;
}

function collectSlideFrames(elements: ReadonlyArray<ParsedElement>): ReadonlyArray<ParsedElement> {
  const primarySlides = elements.filter(
    (element) =>
      isPrimarySlideMarker(element) &&
      !hasMatchingAncestor(element, (anc) => isPrimarySlideMarker(anc)),
  );
  if (primarySlides.length > 0) {
    return primarySlides;
  }
  return elements.filter(
    (element) =>
      isDeckFrameMarker(element) && !hasMatchingAncestor(element, (anc) => isDeckFrameMarker(anc)),
  );
}

function collectSubtreeElementsPreorder(root: ParsedElement): ParsedElement[] {
  const out: ParsedElement[] = [];
  const stack: ParsedElement[] = [root];
  while (stack.length > 0) {
    const cur = stack.pop()!;
    out.push(cur);
    for (let c = cur.children.length - 1; c >= 0; c -= 1) {
      stack.push(cur.children[c]!);
    }
  }
  return out;
}

function analyseParsedDeck(
  parsed: ParsedHtmlDocument,
  isDeck: boolean,
  rules: ReadonlyArray<ParsedCssRule>,
): DeckLayoutReport {
  const slides = collectSlideFrames(parsed.elements);
  const slideCount = slides.length;
  const issues: DeckLayoutIssue[] = [];

  if (slideCount === 0) {
    issues.push({
      code: "no-slides",
      severity: "error",
      message: "HTML deck contains no slide frames (.slide, [data-slide], or .deck-frame).",
    });
    return { isDeck, slideCount: 0, issues };
  }

  let hasAnyFitLayer = false;

  for (const [index, slide] of slides.entries()) {
    const slideIndex = index + 1;

    // 2. Slide frame must establish size containment (container-type: size).
    const slideStyles = computeEffectiveStyles(slide, rules, false);
    let isSizeContainer = isSizeContainerStyle(slideStyles);
    if (!isSizeContainer) {
      const directFrameChild = slide.children.find((child) => isDeckFrameMarker(child));
      if (directFrameChild !== undefined) {
        isSizeContainer = isSizeContainerStyle(
          computeEffectiveStyles(directFrameChild, rules, false),
        );
      }
    }
    if (!isSizeContainer) {
      issues.push({
        code: "frame-not-size-container",
        severity: "error",
        slideIndex,
        message: `Slide ${slideIndex} frame lacks \`container-type: size\`.`,
      });
    }

    // 3. Every slide must contain an inner .f-fit / [data-fit-layer] wrapper descendant.
    if (hasFitLayerDescendant(slide)) {
      hasAnyFitLayer = true;
    } else {
      issues.push({
        code: "fit-layer-missing",
        severity: "error",
        slideIndex,
        message: `Slide ${slideIndex} is missing an inner \`.f-fit\` or \`[data-fit-layer]\` shrink-to-fit wrapper.`,
      });
    }

    // 5 & 6. Inspect slide elements iteratively for headline truncation and clipped funnel/pill labels.
    const slideElements = collectSubtreeElementsPreorder(slide);

    let slideHeadlineReported = false;
    let slideFunnelReported = false;

    for (const element of slideElements) {
      const isPrimaryMessage =
        element.tag === "h1" ||
        element.tag === "h2" ||
        Array.from(element.classes).some((cls) => PRIMARY_MESSAGE_CLASSES.has(cls));

      if (isPrimaryMessage && !slideHeadlineReported) {
        const elementStyles = computeEffectiveStyles(element, rules, false);
        if (hasClampClass(element) || hasLineClampStyle(elementStyles)) {
          slideHeadlineReported = true;
          issues.push({
            code: "headline-truncation",
            severity: "error",
            slideIndex,
            message: `Slide ${slideIndex} applies destructive line clamping to a primary headline slot (${element.tag}).`,
          });
        }
      }

      const isFunnelLabel =
        element.attrs.has("data-funnel-label") ||
        Array.from(element.classes).some((cls) => FUNNEL_LABEL_CLASSES.has(cls));

      if (isFunnelLabel && !slideFunnelReported) {
        const elementStyles = computeEffectiveStyles(element, rules, false);
        const overflowClipped =
          hasOverflowHidden(elementStyles) &&
          (elementStyles.get("white-space") === "nowrap" ||
            elementStyles.get("text-overflow") === "ellipsis");
        if (overflowClipped || hasClampClass(element) || hasLineClampStyle(elementStyles)) {
          slideFunnelReported = true;
          issues.push({
            code: "funnel-label-clipped",
            severity: "error",
            slideIndex,
            message: `Slide ${slideIndex} clips a funnel or pill label with overflow/ellipsis or line-clamping.`,
          });
        }
      }
    }
  }

  // 4. Shrink-to-fit runtime warning when .f-fit / [data-fit-layer] exists without runtime script.
  if (hasAnyFitLayer && !hasFitRuntimeScript(parsed.scripts)) {
    issues.push({
      code: "fit-runtime-missing",
      severity: "warning",
      message:
        "Slide deck defines `.f-fit` / `[data-fit-layer]` wrappers without a shrink-to-fit resize/scale runtime script.",
    });
  }

  return { isDeck, slideCount, issues };
}

export function isHtmlDeckDocument(html: string): boolean {
  if (!DECK_MARKER_PREFILTER.test(html)) {
    return false;
  }
  const parsed = parseHtmlDocument(html);
  let cachedRules: ReadonlyArray<ParsedCssRule> | undefined;
  return detectHtmlDeckDocument(parsed, () => {
    cachedRules ??= parseStylesheets(parsed.styles);
    return cachedRules;
  });
}

export function analyseHtmlDeliverableIfDeck(html: string): DeckLayoutReport | undefined {
  if (!DECK_MARKER_PREFILTER.test(html)) {
    return undefined;
  }
  const parsed = parseHtmlDocument(html);
  let cachedRules: ReadonlyArray<ParsedCssRule> | undefined;
  const getRules = () => {
    cachedRules ??= parseStylesheets(parsed.styles);
    return cachedRules;
  };
  if (!detectHtmlDeckDocument(parsed, getRules)) {
    return undefined;
  }
  return analyseParsedDeck(parsed, true, getRules());
}

export function analyseDeckLayout(html: string): DeckLayoutReport {
  const parsed = parseHtmlDocument(html);
  let cachedRules: ReadonlyArray<ParsedCssRule> | undefined;
  const getRules = () => {
    cachedRules ??= parseStylesheets(parsed.styles);
    return cachedRules;
  };
  const isDeck = detectHtmlDeckDocument(parsed, getRules);
  return analyseParsedDeck(parsed, isDeck, getRules());
}
