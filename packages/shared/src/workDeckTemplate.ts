export const ATUM_DECK_SLIDE_MESSAGE_TYPE = "atum-deck-slide" as const;
export const ATUM_DECK_GOTO_MESSAGE_TYPE = "atum-deck-goto" as const;
export const ATUM_DECK_MAX_SLIDES = 500;

export const WORK_HTML_DECK_CONVENTIONS = {
  rootAttribute: "data-atum-deck",
  slideClass: "slide",
  slideAttribute: "data-slide",
  aspectRatio: "16 / 9",
  containerType: "size",
  fitLayerClass: "f-fit",
  fitLayerAttribute: "data-fit-layer",
  primaryMessageClasses: ["s-mega", "s-title", "s-lede"] as const,
  funnelLabelClasses: ["funnel-label", "pill-label"] as const,
  pageSize: "16in 9in",
  slideMessageType: ATUM_DECK_SLIDE_MESSAGE_TYPE,
  gotoMessageType: ATUM_DECK_GOTO_MESSAGE_TYPE,
  maxSlides: ATUM_DECK_MAX_SLIDES,
} as const;

export interface AtumDeckSlideReport {
  readonly slideIndex: number;
  readonly slideCount: number;
}

export function readAtumDeckSlideMessage(data: unknown): AtumDeckSlideReport | undefined {
  if (data === null || typeof data !== "object") return undefined;
  const record = data as Record<string, unknown>;
  if (record.type !== ATUM_DECK_SLIDE_MESSAGE_TYPE) return undefined;
  const slideIndex = record.slideIndex;
  const slideCount = record.slideCount;
  if (
    typeof slideIndex !== "number" ||
    typeof slideCount !== "number" ||
    !Number.isFinite(slideIndex) ||
    !Number.isFinite(slideCount) ||
    !Number.isInteger(slideIndex) ||
    !Number.isInteger(slideCount)
  ) {
    return undefined;
  }
  if (
    slideIndex < 1 ||
    slideCount < 1 ||
    slideIndex > slideCount ||
    slideCount > ATUM_DECK_MAX_SLIDES
  ) {
    return undefined;
  }
  return { slideIndex, slideCount };
}

export function atumDeckGotoMessage(slideIndex: number): {
  readonly type: typeof ATUM_DECK_GOTO_MESSAGE_TYPE;
  readonly slideIndex: number;
} {
  return {
    type: ATUM_DECK_GOTO_MESSAGE_TYPE,
    slideIndex: Math.min(ATUM_DECK_MAX_SLIDES, Math.max(1, Math.trunc(slideIndex))),
  };
}

export interface WorkHtmlDeckSlideInput {
  readonly kicker?: string;
  readonly title: string;
  readonly subtitle?: string;
  readonly bullets?: ReadonlyArray<string>;
  readonly footer?: string;
}

export interface WorkHtmlDeckScaffoldOptions {
  readonly title?: string;
  readonly subtitle?: string;
  readonly slides?: ReadonlyArray<WorkHtmlDeckSlideInput>;
  readonly theme?: "light" | "dark";
}

function escapeHtmlText(value: string): string {
  return value
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;")
    .replaceAll("'", "&#39;");
}

const DEFAULT_DECK_TITLE = "Presentation Deck";
const DEFAULT_DECK_SUBTITLE = "Structured 16:9 narrative summary";

const DEFAULT_SLIDES: ReadonlyArray<WorkHtmlDeckSlideInput> = [
  {
    kicker: "Overview",
    title: DEFAULT_DECK_TITLE,
    subtitle: DEFAULT_DECK_SUBTITLE,
  },
  {
    kicker: "Key Takeaways",
    title: "Core findings and next steps",
    subtitle: "Keep headlines concise with fluid typography and breathing room.",
    bullets: [
      "Lead with one clear decision or takeaway per slide.",
      "Pair concise evidence with clean visual hierarchy.",
      "Confirm every slide fits its 16:9 container without clipping.",
    ],
  },
];

const DECK_RUNTIME_SCRIPT = `(function(){
  var slides = Array.prototype.slice.call(document.querySelectorAll(".slide[data-slide], .slide, [data-slide]"));
  var total = slides.length;
  var current = 1;
  var lastReported = 0;
  var observer = null;
  var suppressObserverUntil = 0;
  var programmaticScrollY = null;
  var programmaticSmooth = false;
  var settleTimer = 0;

  function visibleSlideIndex() {
    if (total === 0) return 1;
    var vh = window.innerHeight || document.documentElement.clientHeight || 0;
    var scrollY = window.scrollY || window.pageYOffset || 0;
    if (scrollY <= 2) return 1;
    var bestIdx = current;
    var bestRatio = 0;
    for (var i = 0; i < slides.length; i += 1) {
      var rect = slides[i].getBoundingClientRect();
      if (rect.height <= 0) continue;
      var visibleTop = Math.max(0, rect.top);
      var visibleBottom = Math.min(vh, rect.bottom);
      var visibleH = Math.max(0, visibleBottom - visibleTop);
      var ratio = visibleH / rect.height;
      if (ratio >= 0.55) return i + 1;
      if (ratio > bestRatio) {
        bestRatio = ratio;
        bestIdx = i + 1;
      }
    }
    return bestIdx;
  }

  function reconcileScroll() {
    var scrollY = window.scrollY || window.pageYOffset || 0;
    if (programmaticScrollY !== null && Math.abs(scrollY - programmaticScrollY) <= 8) {
      return;
    }
    programmaticScrollY = null;
    var next = visibleSlideIndex();
    if (next !== current) {
      current = next;
      reportSlide(false);
    }
  }

  function fitSlide(slide) {
    var layer = slide.querySelector(".f-fit, [data-fit-layer]");
    if (!layer) return;
    layer.style.transform = "";
    layer.style.width = "";
    layer.style.height = "";
    var availW = slide.clientWidth;
    var availH = slide.clientHeight;
    if (availW <= 0 || availH <= 0) return;
    var contentW = layer.scrollWidth;
    var contentH = layer.scrollHeight;
    var scaleX = contentW > availW ? availW / contentW : 1;
    var scaleY = contentH > availH ? availH / contentH : 1;
    var scale = Math.min(1, scaleX, scaleY);
    if (scale < 0.999) {
      layer.style.transformOrigin = "top left";
      layer.style.transform = "scale(" + scale.toFixed(4) + ")";
      layer.style.width = (100 / scale).toFixed(3) + "%";
    }
  }

  function fitAll() {
    for (var i = 0; i < slides.length; i += 1) {
      fitSlide(slides[i]);
    }
  }

  function reportSlide(force) {
    if (total === 0) return;
    if (!force && lastReported === current) return;
    lastReported = current;
    for (var i = 0; i < slides.length; i += 1) {
      if (i + 1 === current) slides[i].setAttribute("data-active", "true");
      else slides[i].removeAttribute("data-active");
    }
    if (window.parent && window.parent !== window) {
      window.parent.postMessage({ type: "${ATUM_DECK_SLIDE_MESSAGE_TYPE}", slideIndex: current, slideCount: total }, "*");
    }
  }

  function gotoSlide(index, scrollBehavior) {
    if (total === 0) return;
    var next = Math.min(total, Math.max(1, Math.trunc(index)));
    current = next;
    programmaticSmooth = scrollBehavior === "smooth";
    suppressObserverUntil = Date.now() + 250;
    clearTimeout(settleTimer);
    if (observer && typeof observer.takeRecords === "function") observer.takeRecords();
    var target = slides[next - 1];
    if (target && typeof target.scrollIntoView === "function") {
      target.scrollIntoView({ behavior: scrollBehavior || "auto", block: "start" });
    }
    programmaticScrollY = programmaticSmooth ? null : (window.scrollY || window.pageYOffset || 0);
    settleTimer = setTimeout(function() {
      suppressObserverUntil = 0;
      programmaticSmooth = false;
      reconcileScroll();
    }, 260);
    reportSlide(true);
  }

  window.addEventListener("scroll", function() {
    var scrollY = window.scrollY || window.pageYOffset || 0;
    if (programmaticScrollY !== null && !programmaticSmooth && Math.abs(scrollY - programmaticScrollY) > 8) {
      programmaticScrollY = null;
      suppressObserverUntil = 0;
      clearTimeout(settleTimer);
      reconcileScroll();
      return;
    }
    if (programmaticScrollY === null && Date.now() >= suppressObserverUntil) {
      reconcileScroll();
    }
  }, { passive: true });

  window.addEventListener("keydown", function(event) {
    if (event.defaultPrevented || event.metaKey || event.ctrlKey || event.altKey) return;
    var tag = event.target && event.target.tagName ? event.target.tagName.toLowerCase() : "";
    if (tag === "input" || tag === "textarea" || tag === "select") return;
    if (event.key === "ArrowRight" || event.key === "PageDown") {
      event.preventDefault();
      gotoSlide(current + 1, "smooth");
    } else if (event.key === "ArrowLeft" || event.key === "PageUp") {
      event.preventDefault();
      gotoSlide(current - 1, "smooth");
    }
  });

  window.addEventListener("message", function(event) {
    if (event.source !== window.parent) return;
    var data = event.data;
    if (!data || typeof data !== "object") return;
    if (data.type === "${ATUM_DECK_GOTO_MESSAGE_TYPE}") {
      if (typeof data.slideIndex !== "number" || !Number.isFinite(data.slideIndex)) return;
      gotoSlide(data.slideIndex, "auto");
      return;
    }
    if (data.type === "atum-work-highlight") {
      var target = null;
      if (typeof data.elementId === "string" && data.elementId.length > 0) {
        target = document.getElementById(data.elementId);
      }
      if (!target && typeof data.selector === "string" && data.selector.length > 0) {
        try { target = document.querySelector(data.selector); } catch (e) { target = null; }
      }
      if (!target && typeof data.text === "string" && data.text.trim().length > 0) {
        var needle = data.text.trim().toLowerCase();
        var nodes = document.querySelectorAll("h1,h2,h3,h4,p,li,span,div");
        for (var k = 0; k < nodes.length; k += 1) {
          if ((nodes[k].textContent || "").toLowerCase().indexOf(needle) !== -1) {
            target = nodes[k];
            break;
          }
        }
      }
      if (target && typeof target.scrollIntoView === "function") {
        target.scrollIntoView({ behavior: "smooth", block: "center" });
        var prevOutline = target.style.outline;
        target.setAttribute("data-work-highlight-flash", "true");
        target.style.outline = "3px solid #3b82f6";
        setTimeout(function() {
          target.removeAttribute("data-work-highlight-flash");
          target.style.outline = prevOutline;
        }, 1800);
      }
    }
  });

  if (typeof IntersectionObserver === "function" && total > 1) {
    observer = new IntersectionObserver(function() {
      var scrollY = window.scrollY || window.pageYOffset || 0;
      if (programmaticScrollY !== null && Math.abs(scrollY - programmaticScrollY) <= 8) return;
      if (Date.now() < suppressObserverUntil) {
        if (!programmaticSmooth && programmaticScrollY !== null && Math.abs(scrollY - programmaticScrollY) > 8) {
          programmaticScrollY = null;
          suppressObserverUntil = 0;
          clearTimeout(settleTimer);
          reconcileScroll();
        }
        return;
      }
      reconcileScroll();
    }, { threshold: [0.55] });
    for (var i = 0; i < slides.length; i += 1) observer.observe(slides[i]);
  }

  if (typeof ResizeObserver === "function") {
    var ro = new ResizeObserver(function() { fitAll(); });
    for (var j = 0; j < slides.length; j += 1) ro.observe(slides[j]);
  }
  window.addEventListener("resize", fitAll);
  fitAll();
  reportSlide(true);
})();`;

export function buildWorkHtmlDeckScaffold(options: WorkHtmlDeckScaffoldOptions = {}): string {
  const deckTitle = options.title?.trim() || DEFAULT_DECK_TITLE;
  const deckSubtitle = options.subtitle?.trim();
  const theme: "light" | "dark" = options.theme === "dark" ? "dark" : "light";
  const rawSlides =
    options.slides && options.slides.length > 0
      ? options.slides.slice(0, ATUM_DECK_MAX_SLIDES)
      : [
          {
            ...DEFAULT_SLIDES[0]!,
            title: deckTitle,
            subtitle: deckSubtitle ?? DEFAULT_DECK_SUBTITLE,
          },
          DEFAULT_SLIDES[1]!,
        ];

  const slideCount = rawSlides.length;
  const renderedSlides = rawSlides
    .map((slide, index) => {
      const slideNumber = index + 1;
      const isHero = index === 0;
      const headingTag = isHero ? "h1" : "h2";
      const headingClass = isHero ? "s-mega" : "s-title";
      const kickerHtml = slide.kicker?.trim()
        ? `<p class="s-kicker">${escapeHtmlText(slide.kicker.trim())}</p>`
        : "";
      const subtitleHtml = slide.subtitle?.trim()
        ? `<p class="s-lede">${escapeHtmlText(slide.subtitle.trim())}</p>`
        : "";
      const bullets = (slide.bullets ?? []).map((item) => item.trim()).filter(Boolean);
      const bulletsHtml =
        bullets.length > 0
          ? `<ul class="s-list">${bullets.map((item) => `<li>${escapeHtmlText(item)}</li>`).join("")}</ul>`
          : "";
      const footerLabel = slide.footer?.trim()
        ? escapeHtmlText(slide.footer.trim())
        : `${escapeHtmlText(deckTitle)}`;

      return [
        `    <section class="slide" data-slide="${slideNumber}" aria-label="Slide ${slideNumber} of ${slideCount}">`,
        `      <div class="f-fit" data-fit-layer>`,
        `        <div class="slide-body">`,
        kickerHtml ? `          ${kickerHtml}` : "",
        `          <${headingTag} class="${headingClass}">${escapeHtmlText(slide.title.trim() || `Slide ${slideNumber}`)}</${headingTag}>`,
        subtitleHtml ? `          ${subtitleHtml}` : "",
        bulletsHtml ? `          ${bulletsHtml}` : "",
        `        </div>`,
        `        <footer class="slide-footer">`,
        `          <span>${footerLabel}</span>`,
        `          <span>${slideNumber} / ${slideCount}</span>`,
        `        </footer>`,
        `      </div>`,
        `    </section>`,
      ]
        .filter((line) => line.length > 0)
        .join("\n");
    })
    .join("\n");

  const themeTokens =
    theme === "dark"
      ? [
          "      --deck-canvas: #0b0f17;",
          "      --deck-surface: #111827;",
          "      --deck-fg: #f8fafc;",
          "      --deck-muted: #94a3b8;",
          "      --deck-accent: #38bdf8;",
          "      --deck-border: rgba(148, 163, 184, 0.24);",
        ].join("\n")
      : [
          "      --deck-canvas: #eef1f5;",
          "      --deck-surface: #ffffff;",
          "      --deck-fg: #0f172a;",
          "      --deck-muted: #475569;",
          "      --deck-accent: #0f766e;",
          "      --deck-border: rgba(15, 23, 42, 0.12);",
        ].join("\n");

  return [
    "<!doctype html>",
    `<html lang="en" data-atum-deck data-theme="${theme}">`,
    "<head>",
    '  <meta charset="utf-8" />',
    '  <meta name="viewport" content="width=device-width, initial-scale=1" />',
    `  <title>${escapeHtmlText(deckTitle)}</title>`,
    "  <style>",
    "    :root {",
    themeTokens,
    '      --deck-font-sans: -apple-system, BlinkMacSystemFont, "Segoe UI", Roboto, Helvetica, Arial, sans-serif;',
    "      --deck-font-mono: ui-monospace, SFMono-Regular, Menlo, Monaco, Consolas, monospace;",
    "    }",
    "    *, *::before, *::after { box-sizing: border-box; }",
    "    html, body {",
    "      margin: 0;",
    "      padding: 0;",
    "      background: var(--deck-canvas);",
    "      color: var(--deck-fg);",
    "      font-family: var(--deck-font-sans);",
    "      -webkit-font-smoothing: antialiased;",
    "    }",
    "    .deck {",
    "      display: flex;",
    "      flex-direction: column;",
    "      align-items: center;",
    "      gap: 24px;",
    "      padding: 24px;",
    "    }",
    "    .slide {",
    "      position: relative;",
    "      width: min(100%, 1280px);",
    "      aspect-ratio: 16 / 9;",
    "      container-type: size;",
    "      background: var(--deck-surface);",
    "      border: 1px solid var(--deck-border);",
    "      border-radius: 12px;",
    "      overflow: hidden;",
    "      box-shadow: 0 12px 32px rgba(15, 23, 42, 0.10);",
    "    }",
    "    .f-fit {",
    "      display: flex;",
    "      flex-direction: column;",
    "      justify-content: space-between;",
    "      width: 100%;",
    "      height: 100%;",
    "      padding: clamp(20px, 5cqi, 64px);",
    "      gap: clamp(12px, 2.5cqh, 28px);",
    "    }",
    "    .slide-body {",
    "      display: flex;",
    "      flex-direction: column;",
    "      gap: clamp(10px, 2.2cqh, 24px);",
    "    }",
    "    .s-kicker {",
    "      margin: 0;",
    "      font-size: clamp(11px, 1.3cqi, 16px);",
    "      font-weight: 600;",
    "      letter-spacing: 0.08em;",
    "      text-transform: uppercase;",
    "      color: var(--deck-accent);",
    "    }",
    "    .s-mega {",
    "      margin: 0;",
    "      font-size: clamp(28px, 5.2cqi, 72px);",
    "      font-weight: 700;",
    "      line-height: 1.08;",
    "      letter-spacing: -0.025em;",
    "      color: var(--deck-fg);",
    "    }",
    "    .s-title {",
    "      margin: 0;",
    "      font-size: clamp(22px, 3.6cqi, 52px);",
    "      font-weight: 700;",
    "      line-height: 1.14;",
    "      letter-spacing: -0.02em;",
    "      color: var(--deck-fg);",
    "    }",
    "    .s-lede {",
    "      margin: 0;",
    "      max-width: 62ch;",
    "      font-size: clamp(14px, 2cqi, 26px);",
    "      line-height: 1.45;",
    "      color: var(--deck-muted);",
    "    }",
    "    .s-list {",
    "      margin: 0;",
    "      padding-left: 1.25em;",
    "      display: flex;",
    "      flex-direction: column;",
    "      gap: clamp(6px, 1.4cqh, 16px);",
    "      font-size: clamp(13px, 1.7cqi, 22px);",
    "      line-height: 1.45;",
    "    }",
    "    .slide-footer {",
    "      display: flex;",
    "      justify-content: space-between;",
    "      align-items: center;",
    "      padding-top: clamp(8px, 1.5cqh, 16px);",
    "      border-top: 1px solid var(--deck-border);",
    "      font-size: clamp(10px, 1.15cqi, 14px);",
    "      color: var(--deck-muted);",
    "    }",
    "    @page {",
    `      size: ${WORK_HTML_DECK_CONVENTIONS.pageSize};`,
    "      margin: 0;",
    "    }",
    "    @media print {",
    "      html, body { background: var(--deck-surface); }",
    "      .deck { gap: 0; padding: 0; }",
    "      .slide {",
    "        width: 16in;",
    "        height: 9in;",
    "        border: 0;",
    "        border-radius: 0;",
    "        box-shadow: none;",
    "        break-after: page;",
    "        page-break-after: always;",
    "      }",
    "    }",
    "  </style>",
    "</head>",
    "<body>",
    '  <main class="deck">',
    renderedSlides,
    "  </main>",
    "  <script>",
    DECK_RUNTIME_SCRIPT,
    "  </script>",
    "</body>",
    "</html>",
  ].join("\n");
}
