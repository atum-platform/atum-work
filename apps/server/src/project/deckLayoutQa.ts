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

interface ParsedElement {
  readonly tag: string;
  readonly id: string | undefined;
  readonly classes: ReadonlySet<string>;
  readonly attrs: ReadonlyMap<string, string>;
  readonly inlineStyle: ReadonlyMap<string, string>;
  readonly ancestors: ReadonlyArray<ParsedElement>;
  readonly children: ParsedElement[];
}

interface ParsedCssRule {
  readonly selectors: ReadonlyArray<string>;
  readonly declarations: ReadonlyMap<string, string>;
}

interface ParsedHtmlDocument {
  readonly elements: ReadonlyArray<ParsedElement>;
  readonly styles: ReadonlyArray<string>;
  readonly scripts: ReadonlyArray<string>;
}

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

const DECK_ROOT_CLASSES: ReadonlySet<string> = new Set(["deck", "deck-frame", "slide"]);
const PRIMARY_MESSAGE_CLASSES: ReadonlySet<string> = new Set(["s-mega", "s-title", "s-lede"]);
const FUNNEL_LABEL_CLASSES: ReadonlySet<string> = new Set(["funnel-label", "pill-label"]);
const CLAMP_CLASS_PATTERN = /^(?:line-)?clamp-[1-9]\d*$/u;
const NON_CLAMP_VALUES: ReadonlySet<string> = new Set([
  "",
  "none",
  "unset",
  "initial",
  "revert",
  "revert-layer",
  "0",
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

function parseCssDeclarations(raw: string): Map<string, string> {
  const cleaned = stripCssComments(raw);
  const declarations = new Map<string, string>();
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
    if (value.toLowerCase().endsWith("!important")) {
      value = value.slice(0, -10).trim();
    }
    declarations.set(prop, value.toLowerCase());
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

function parseCssBlock(css: string, out: ParsedCssRule[]): void {
  let i = 0;
  const len = css.length;
  while (i < len) {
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
          parseCssBlock(body, out);
        }
      }
      continue;
    }

    const selectors = splitTopLevel(prelude, 44);
    if (selectors.length === 0) continue;
    const declarations = parseCssDeclarations(body);
    if (declarations.size > 0) {
      out.push({ selectors, declarations });
    }
  }
}

function parseStylesheets(styles: ReadonlyArray<string>): ReadonlyArray<ParsedCssRule> {
  const rules: ParsedCssRule[] = [];
  for (const style of styles) {
    parseCssBlock(stripCssComments(style), rules);
  }
  return rules;
}

function findClosingRawTag(html: string, start: number, tagName: string): number {
  const lower = html.toLowerCase();
  const needle = `</${tagName}`;
  let pos = start;
  while (pos < lower.length) {
    const idx = lower.indexOf(needle, pos);
    if (idx === -1) return -1;
    const after = idx + needle.length;
    if (after >= lower.length) return idx;
    const nextCode = lower.charCodeAt(after);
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
        for (let s = stack.length - 1; s >= 0; s -= 1) {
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

    if ((tag === "style" || tag === "script") && !selfClosing) {
      const closeIdx = findClosingRawTag(html, i, tag);
      const rawContent = closeIdx === -1 ? html.slice(i) : html.slice(i, closeIdx);
      if (tag === "style") {
        styles.push(rawContent);
      } else {
        scripts.push(rawContent);
      }
      if (closeIdx === -1) {
        i = len;
      } else {
        const closeEnd = html.indexOf(">", closeIdx);
        i = closeEnd === -1 ? len : closeEnd + 1;
      }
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
    const element: ParsedElement = {
      tag,
      id: idValue && idValue.length > 0 ? idValue : undefined,
      classes,
      attrs,
      inlineStyle: styleAttr ? parseCssDeclarations(styleAttr) : new Map(),
      ancestors: [...stack],
      children: [],
    };
    const parent = stack.at(-1);
    if (parent !== undefined) {
      parent.children.push(element);
    }
    elements.push(element);

    if (!selfClosing && !VOID_HTML_TAGS.has(tag)) {
      stack.push(element);
    }
  }

  return { elements, styles, scripts };
}

interface CompoundMatcher {
  readonly tag?: string;
  readonly id?: string;
  readonly classes: ReadonlyArray<string>;
  readonly attrs: ReadonlyArray<{
    readonly name: string;
    readonly op?: "=" | "~=" | "*=" | "^=" | "$=";
    readonly value?: string;
  }>;
  readonly hasDynamicPseudo: boolean;
  readonly supported: boolean;
}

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
]);

function parseCompoundSelector(raw: string): CompoundMatcher {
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
  let hasDynamicPseudo = false;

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
      if (name.length === 0) return { classes, attrs, hasDynamicPseudo, supported: false };
      classes.push(name);
      continue;
    }
    if (ch === 35) {
      i += 1;
      const start = i;
      while (i < len && !".#[]:".includes(raw[i]!)) i += 1;
      id = raw.slice(start, i);
      continue;
    }
    if (ch === 91) {
      const end = raw.indexOf("]", i + 1);
      if (end === -1) return { classes, attrs, hasDynamicPseudo, supported: false };
      const inner = raw.slice(i + 1, end).trim();
      i = end + 1;
      const match =
        /^([a-zA-Z_][\w:-]*)(?:\s*([~*^$]?=)\s*(?:"([^"]*)"|'([^']*)'|([^\s\]]+)))?$/u.exec(inner);
      if (!match) return { classes, attrs, hasDynamicPseudo, supported: false };
      const attrName = match[1]!.toLowerCase();
      const op = match[2] as "=" | "~=" | "*=" | "^=" | "$=" | undefined;
      const value = match[3] ?? match[4] ?? match[5];
      attrs.push({
        name: attrName,
        ...(op === undefined ? {} : { op }),
        ...(value === undefined ? {} : { value }),
      });
      continue;
    }
    if (ch === 58) {
      i += 1;
      if (i < len && raw.charCodeAt(i) === 58) {
        hasDynamicPseudo = true;
        i += 1;
      }
      const start = i;
      while (i < len && !".#[]:(".includes(raw[i]!)) i += 1;
      const pseudoName = raw.slice(start, i).toLowerCase();
      if (DYNAMIC_PSEUDOS.has(pseudoName)) {
        hasDynamicPseudo = true;
      }
      if (i < len && raw.charCodeAt(i) === 40) {
        let depth = 1;
        i += 1;
        while (i < len && depth > 0) {
          if (raw.charCodeAt(i) === 40) depth += 1;
          else if (raw.charCodeAt(i) === 41) depth -= 1;
          i += 1;
        }
      }
      continue;
    }
    const start = i;
    while (i < len && !".#[]:".includes(raw[i]!)) i += 1;
    if (i === start) return { classes, attrs, hasDynamicPseudo, supported: false };
    tag = raw.slice(start, i).toLowerCase();
  }

  return {
    ...(tag === undefined ? {} : { tag }),
    ...(id === undefined ? {} : { id }),
    classes,
    attrs,
    hasDynamicPseudo,
    supported: true,
  };
}

function matchesCompound(element: ParsedElement, compound: CompoundMatcher): boolean {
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
  return true;
}

interface SelectorPart {
  readonly compound: CompoundMatcher;
  readonly combinatorToNext?: " " | ">";
}

function parseComplexSelector(selector: string): ReadonlyArray<SelectorPart> | null {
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
  for (let t = 0; t < tokens.length; t += 1) {
    const token = tokens[t]!;
    if (token === ">" || token === " ") return null;
    const compound = parseCompoundSelector(token);
    if (!compound.supported) return null;
    const next = tokens[t + 1];
    if (next === ">" || next === " ") {
      parts.push({ compound, combinatorToNext: next });
      t += 1;
    } else {
      parts.push({ compound });
    }
  }
  return parts;
}

function matchesSelector(
  element: ParsedElement,
  selector: string,
  allowDynamicPseudo: boolean,
): boolean {
  const parts = parseComplexSelector(selector);
  if (parts === null || parts.length === 0) return false;
  if (!allowDynamicPseudo && parts.some((part) => part.compound.hasDynamicPseudo)) {
    return false;
  }

  const last = parts.at(-1)!;
  if (!matchesCompound(element, last.compound)) return false;
  if (parts.length === 1) return true;

  const matchAncestors = (partIndex: number, ancestorIndex: number): boolean => {
    if (partIndex < 0) return true;
    const part = parts[partIndex]!;
    const combinator = part.combinatorToNext;
    if (combinator === ">") {
      if (ancestorIndex < 0) return false;
      const parent = element.ancestors[ancestorIndex]!;
      return (
        matchesCompound(parent, part.compound) && matchAncestors(partIndex - 1, ancestorIndex - 1)
      );
    }
    for (let idx = ancestorIndex; idx >= 0; idx -= 1) {
      if (matchesCompound(element.ancestors[idx]!, part.compound)) {
        if (matchAncestors(partIndex - 1, idx - 1)) return true;
      }
    }
    return false;
  };

  return matchAncestors(parts.length - 2, element.ancestors.length - 1);
}

function computeEffectiveStyles(
  element: ParsedElement,
  rules: ReadonlyArray<ParsedCssRule>,
  allowDynamicPseudo: boolean,
): Map<string, string> {
  const styles = new Map<string, string>();
  for (const rule of rules) {
    if (rule.selectors.some((selector) => matchesSelector(element, selector, allowDynamicPseudo))) {
      for (const [prop, value] of rule.declarations) {
        styles.set(prop, value);
      }
    }
  }
  for (const [prop, value] of element.inlineStyle) {
    styles.set(prop, value);
  }
  return styles;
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

function hasFitLayerDescendant(element: ParsedElement): boolean {
  for (const child of element.children) {
    if (child.classes.has("f-fit") || child.attrs.has("data-fit-layer")) {
      return true;
    }
    if (hasFitLayerDescendant(child)) return true;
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

function isDeckElement(element: ParsedElement): boolean {
  if (element.attrs.has("data-atum-deck") || element.attrs.has("data-slide")) {
    return true;
  }
  for (const cls of element.classes) {
    if (DECK_ROOT_CLASSES.has(cls)) return true;
  }
  return false;
}

function collectSlideFrames(elements: ReadonlyArray<ParsedElement>): ReadonlyArray<ParsedElement> {
  const primarySlides = elements.filter(
    (element) =>
      isPrimarySlideMarker(element) && !element.ancestors.some((anc) => isPrimarySlideMarker(anc)),
  );
  if (primarySlides.length > 0) {
    return primarySlides;
  }
  return elements.filter(
    (element) =>
      isDeckFrameMarker(element) && !element.ancestors.some((anc) => isDeckFrameMarker(anc)),
  );
}

function collectDescendants(root: ParsedElement, out: ParsedElement[]): void {
  for (const child of root.children) {
    out.push(child);
    collectDescendants(child, out);
  }
}

export function isHtmlDeckDocument(html: string): boolean {
  const parsed = parseHtmlDocument(html);
  return parsed.elements.some(isDeckElement);
}

export function analyseDeckLayout(html: string): DeckLayoutReport {
  const parsed = parseHtmlDocument(html);
  const isDeck = parsed.elements.some(isDeckElement);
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

  const rules = parseStylesheets(parsed.styles);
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

    // 3. Every slide must contain an inner .f-fit / [data-fit-layer] wrapper.
    const hasFitLayer =
      slide.classes.has("f-fit") ||
      slide.attrs.has("data-fit-layer") ||
      hasFitLayerDescendant(slide);
    if (hasFitLayer) {
      hasAnyFitLayer = true;
    } else {
      issues.push({
        code: "fit-layer-missing",
        severity: "error",
        slideIndex,
        message: `Slide ${slideIndex} is missing an inner \`.f-fit\` or \`[data-fit-layer]\` shrink-to-fit wrapper.`,
      });
    }

    // 5 & 6. Inspect slide descendants for headline truncation and clipped funnel/pill labels.
    const slideElements: ParsedElement[] = [slide];
    collectDescendants(slide, slideElements);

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
