import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import { describe, expect, it } from "vite-plus/test";
import {
  analyseDeckLayout,
  analyseHtmlDeliverableIfDeck,
  isHtmlDeckDocument,
} from "./deckLayoutQa.ts";

const FIT_RUNTIME = `<script>
  for (const el of document.querySelectorAll(".f-fit")) {
    const scale = Math.min(1, el.clientHeight / Math.max(1, el.scrollHeight));
    el.style.transform = "scale(" + scale + ")";
  }
</script>`;

describe("deckLayoutQa", () => {
  it("passes buildWorkHtmlDeckScaffold with zero errors and zero warnings across default, multi-slide, and dark themes", () => {
    const defaultDeck = buildWorkHtmlDeckScaffold();
    expect(isHtmlDeckDocument(defaultDeck)).toBe(true);
    expect(analyseDeckLayout(defaultDeck)).toEqual({
      isDeck: true,
      slideCount: 2,
      issues: [],
    });

    const darkDeck = buildWorkHtmlDeckScaffold({
      title: "Board Update",
      theme: "dark",
      slides: [
        { title: "Overview", subtitle: "Q4 performance" },
        { title: "Pipeline", bullets: ["Enterprise", "Mid-market"] },
        { title: "Plan", subtitle: "H1 roadmap" },
      ],
    });
    expect(isHtmlDeckDocument(darkDeck)).toBe(true);
    expect(analyseDeckLayout(darkDeck)).toEqual({
      isDeck: true,
      slideCount: 3,
      issues: [],
    });
  });

  it("distinguishes HTML decks from ordinary non-deck pages including generic slide/deck classes and ignores HTML comments", () => {
    expect(
      isHtmlDeckDocument(
        "<!doctype html><html><body><main class='report'><h1>Annual Flyer</h1><div class='slider'>Not a slide</div></main></body></html>",
      ),
    ).toBe(false);
    expect(
      isHtmlDeckDocument(
        "<!doctype html><html><body><!-- <section class='slide'><div class='f-fit'></div></section> --><article><h1>One-pager</h1></article></body></html>",
      ),
    ).toBe(false);
    expect(
      isHtmlDeckDocument(
        `<!doctype html><html><body><figure class="slide"><img src="item.jpg" alt="Product" /><figcaption>Product Item</figcaption></figure></body></html>`,
      ),
    ).toBe(false);
    expect(
      isHtmlDeckDocument(
        `<!doctype html><html><body><section class="deck"><div class="card">KPI Summary</div></section></body></html>`,
      ),
    ).toBe(false);

    expect(isHtmlDeckDocument("<html data-atum-deck><body></body></html>")).toBe(true);
    expect(
      isHtmlDeckDocument(
        '<html><body><main class="deck"><section class="slide"><h1>Q4</h1></section></main></body></html>',
      ),
    ).toBe(true);
    expect(
      isHtmlDeckDocument(
        '<html><body><section class="slide"><div class="f-fit"><h1>Q4</h1></div></section></body></html>',
      ),
    ).toBe(true);
    expect(
      isHtmlDeckDocument(
        '<html><body><section class="slide"><h1 class="s-mega">Headline</h1></section></body></html>',
      ),
    ).toBe(true);
    expect(isHtmlDeckDocument('<html><body><div class="deck-frame"></div></body></html>')).toBe(
      true,
    );
    expect(isHtmlDeckDocument("<html><body><section data-slide='1'></section></body></html>")).toBe(
      true,
    );
  });

  it("reports no-slides error when called on empty deck or plain HTML", () => {
    const emptyDeck = analyseDeckLayout(
      "<html data-atum-deck><body><main class='deck'></main></body></html>",
    );
    expect(emptyDeck.isDeck).toBe(true);
    expect(emptyDeck.slideCount).toBe(0);
    expect(emptyDeck.issues).toEqual([
      expect.objectContaining({ code: "no-slides", severity: "error" }),
    ]);

    const plain = analyseDeckLayout("<html><body><h1>Report</h1></body></html>");
    expect(plain.isDeck).toBe(false);
    expect(plain.slideCount).toBe(0);
    expect(plain.issues).toEqual([
      expect.objectContaining({ code: "no-slides", severity: "error" }),
    ]);
  });

  it("enforces container-type: size on slide frames and ignores CSS comments and inline-size", () => {
    const missingContainer = `<!doctype html><html data-atum-deck><head><style>
      /* .slide { container-type: size; } */
      .slide { aspect-ratio: 16 / 9; container-type: inline-size; }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h1 class="s-mega">Title</h1></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(missingContainer);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: "frame-not-size-container",
        severity: "error",
        slideIndex: 1,
      }),
    ]);

    const inlineContainer = `<!doctype html><html data-atum-deck><body>
      <section data-slide="1" style="container-type: size"><div data-fit-layer><h1>Ok</h1></div></section>
      <section data-slide="2" style="container: frame / size"><div data-fit-layer><h2>Also ok</h2></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    expect(analyseDeckLayout(inlineContainer).issues).toEqual([]);
  });

  it("reports fit-layer-missing when any slide lacks .f-fit or [data-fit-layer]", () => {
    const html = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h1>Slide 1</h1></div></section>
      <section class="slide"><!-- <div class="f-fit"></div> --><h2>Slide 2</h2></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(html);
    expect(report.slideCount).toBe(2);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: "fit-layer-missing",
        severity: "error",
        slideIndex: 2,
      }),
    ]);
  });

  it("emits warning-only fit-runtime-missing for script-free static decks and ignores commented-out scripts", () => {
    const staticDeck = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h1 class="s-mega">Static Deck</h1></div></section>
    </body></html>`;
    const staticReport = analyseDeckLayout(staticDeck);
    expect(staticReport.issues).toEqual([
      expect.objectContaining({
        code: "fit-runtime-missing",
        severity: "warning",
      }),
    ]);

    const commentedScriptDeck = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h1>Commented</h1></div></section>
      <script>
        /* .f-fit scrollHeight clientHeight transform scale(0.8) */
        // .f-fit scrollWidth clientWidth ResizeObserver
        console.log("no fit runtime");
      </script>
    </body></html>`;
    expect(analyseDeckLayout(commentedScriptDeck).issues).toEqual([
      expect.objectContaining({
        code: "fit-runtime-missing",
        severity: "warning",
      }),
    ]);
  });

  it("detects headline-truncation via clamp classes, inline styles, and CSS rules without flagging fluid clamp() typography", () => {
    const truncatedByClass = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
      .s-mega { font-size: clamp(28px, 5cqi, 64px); }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h1 class="s-mega clamp-2">Hero</h1></div></section>
      <section class="slide"><div class="f-fit"><p class="s-lede" style="-webkit-line-clamp: 3">Lede</p></div></section>
      <section class="slide"><div class="f-fit"><h2 class="s-title">Clean fluid headline</h2></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const classReport = analyseDeckLayout(truncatedByClass);
    expect(classReport.issues).toEqual([
      expect.objectContaining({ code: "headline-truncation", severity: "error", slideIndex: 1 }),
      expect.objectContaining({ code: "headline-truncation", severity: "error", slideIndex: 2 }),
    ]);

    const truncatedByCss = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
      .slide .s-title { display: -webkit-box; -webkit-line-clamp: 2; overflow: hidden; }
    </style></head><body>
      <section class="slide"><div class="f-fit"><h2 class="s-title">Clamped by CSS</h2></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    expect(analyseDeckLayout(truncatedByCss).issues).toEqual([
      expect.objectContaining({ code: "headline-truncation", severity: "error", slideIndex: 1 }),
    ]);
  });

  it("detects funnel-label-clipped for overflow+nowrap/ellipsis and clamp rules while allowing wrapping funnel labels", () => {
    const html = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
      .funnel-label { overflow: hidden; white-space: nowrap; }
      .pill-label.ok { overflow: visible; white-space: normal; }
    </style></head><body>
      <section class="slide"><div class="f-fit">
        <span class="funnel-label">Qualified Pipeline</span>
      </div></section>
      <section class="slide"><div class="f-fit">
        <span class="pill-label" style="overflow: hidden; text-overflow: ellipsis">Closed Won</span>
      </div></section>
      <section class="slide"><div class="f-fit">
        <span data-funnel-label class="clamp-1">Discovery</span>
      </div></section>
      <section class="slide"><div class="f-fit">
        <span class="pill-label ok">Clean wrapping label</span>
      </div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    expect(analyseDeckLayout(html).issues).toEqual([
      expect.objectContaining({ code: "funnel-label-clipped", severity: "error", slideIndex: 1 }),
      expect.objectContaining({ code: "funnel-label-clipped", severity: "error", slideIndex: 2 }),
      expect.objectContaining({ code: "funnel-label-clipped", severity: "error", slideIndex: 3 }),
    ]);
  });

  it("respects CSS specificity, !important, :not/:is/:where, and fails closed on unknown pseudo-classes", () => {
    const html = `<!doctype html><html data-atum-deck><head><style>
      #intro { container-type: size; }
      section { container-type: normal; }
      .forced { container-type: size !important; }
      h1:not(.unclamped) { -webkit-line-clamp: 2; }
      h1:where(.never-match) { -webkit-line-clamp: 3; }
      .slide :is(h2).clamped { line-clamp: 2; }
      h2:nth-child(2) { -webkit-line-clamp: 2; }
    </style></head><body>
      <section id="intro" class="slide"><div class="f-fit"><h1 class="s-mega unclamped">Safe</h1></div></section>
      <section class="slide forced" style="container-type: normal"><div class="f-fit"><h1 class="s-mega">Clamped</h1></div></section>
      <section class="slide" style="container-type: size"><div class="f-fit"><h2 class="s-title">Intro</h2><h2 class="s-title">Second Child</h2></div></section>
      <section class="slide" style="container-type: size"><div class="f-fit"><h2 class="s-title clamped">Clamped IS</h2></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(html);
    expect(report.slideCount).toBe(4);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: "headline-truncation",
        severity: "error",
        slideIndex: 2,
      }),
      expect.objectContaining({
        code: "headline-truncation",
        severity: "error",
        slideIndex: 4,
      }),
    ]);
  });

  it("requires .f-fit to be an inner descendant wrapper rather than on the slide frame itself", () => {
    const html = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
    </style></head><body>
      <section class="slide f-fit"><h1>Self-fit frame</h1></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(html);
    expect(report.isDeck).toBe(true);
    expect(report.slideCount).toBe(1);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: "fit-layer-missing",
        severity: "error",
        slideIndex: 1,
      }),
    ]);
  });

  it("handles deeply nested DOM and chained descendant selectors safely within bounded linear work", () => {
    const open = "<div>".repeat(600);
    const close = "</div>".repeat(600);
    const html = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
      div div div div div h1 { color: inherit; }
    </style></head><body>
      ${open}<section class="slide"><div class="f-fit"><h1 class="s-mega">Deep</h1></div></section>${close}
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(html);
    expect(report).toEqual({ isDeck: true, slideCount: 1, issues: [] });
  });

  it("preserves UTF-16 tag offsets across Unicode case-expanding characters like Turkish dotted İ", () => {
    const turkishDeck = buildWorkHtmlDeckScaffold({
      title: "İstanbul Board Review",
      slides: [
        { title: "İstanbul Expansion", subtitle: "Marmara enterprise rollout" },
        { title: "İzmir Operations", subtitle: "EMEA corridor scale-up" },
      ],
    });
    expect(isHtmlDeckDocument(turkishDeck)).toBe(true);
    expect(analyseDeckLayout(turkishDeck)).toEqual({
      isDeck: true,
      slideCount: 2,
      issues: [],
    });
    expect(analyseHtmlDeliverableIfDeck(turkishDeck)).toEqual({
      isDeck: true,
      slideCount: 2,
      issues: [],
    });
  });

  it("includes script and style elements in sibling ordering for :first-child, :last-child, and :only-child", () => {
    const html = `<!doctype html><html data-atum-deck><head><style>
      .slide { container-type: size; }
      .fit-trailing h1:last-child { -webkit-line-clamp: 2; }
      .fit-trailing h1:only-child { -webkit-line-clamp: 2; }
      .fit-leading h1:first-child { -webkit-line-clamp: 2; }
      .fit-solo h1:only-child { -webkit-line-clamp: 2; }
    </style></head><body>
      <section class="slide"><div class="f-fit fit-trailing"><h1>Headline</h1><script>void 0;</script></div></section>
      <section class="slide"><div class="f-fit fit-leading"><style>.noop {}</style><h1>Headline</h1></div></section>
      <section class="slide"><div class="f-fit fit-solo"><h1>Only</h1></div></section>
      ${FIT_RUNTIME}
    </body></html>`;
    const report = analyseDeckLayout(html);
    expect(report.slideCount).toBe(3);
    expect(report.issues).toEqual([
      expect.objectContaining({
        code: "headline-truncation",
        severity: "error",
        slideIndex: 3,
      }),
    ]);
  });
});
