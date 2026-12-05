import { describe, expect, it } from "vite-plus/test";
import { assertWorkBrandText } from "./workBrandCheck.ts";
import {
  ATUM_DECK_GOTO_MESSAGE_TYPE,
  ATUM_DECK_MAX_SLIDES,
  ATUM_DECK_SLIDE_MESSAGE_TYPE,
  WORK_HTML_DECK_CONVENTIONS,
  atumDeckGotoMessage,
  buildWorkHtmlDeckScaffold,
  readAtumDeckSlideMessage,
} from "./workDeckTemplate.ts";

describe("workDeckTemplate", () => {
  it("builds a self-contained 16:9 HTML deck scaffold with conventions and print rules", () => {
    const html = buildWorkHtmlDeckScaffold({
      title: "Q4 Operating Review",
      subtitle: "Revenue, margin, and execution highlights",
      theme: "dark",
      slides: [
        {
          kicker: "Executive Summary",
          title: "Q4 Operating Review",
          subtitle: "Revenue grew 38% YoY with positive operating leverage.",
        },
        {
          kicker: "Growth",
          title: "Enterprise expansion led net retention",
          bullets: ["124% NRR across enterprise accounts", "19 new multi-year deployments"],
          footer: "Confidential — Board Draft",
        },
      ],
    });

    expect(html).toContain(`data-atum-deck`);
    expect(html).toContain(`data-theme="dark"`);
    expect(html).toContain(`aspect-ratio: ${WORK_HTML_DECK_CONVENTIONS.aspectRatio}`);
    expect(html).toContain(`container-type: ${WORK_HTML_DECK_CONVENTIONS.containerType}`);
    expect(html).toContain(`@page`);
    expect(html).toContain(`size: ${WORK_HTML_DECK_CONVENTIONS.pageSize}`);
    expect(html).toContain(`class="f-fit"`);
    expect(html).toContain(`class="s-mega"`);
    expect(html).toContain(`class="s-title"`);
    expect(html).toContain(`class="s-lede"`);
    expect(html).toContain(ATUM_DECK_SLIDE_MESSAGE_TYPE);
    expect(html).toContain(ATUM_DECK_GOTO_MESSAGE_TYPE);
    expect(html).not.toContain("-webkit-line-clamp");
    expect(html).not.toMatch(/class="[^"]*clamp-\d/u);
    assertWorkBrandText("workDeckTemplate", html);
  });

  it("escapes all interpolated text fields to prevent HTML or script injection", () => {
    const payload = `</title><script>alert("xss")</script>&'`;
    const html = buildWorkHtmlDeckScaffold({
      title: payload,
      subtitle: `<img src=x onerror="evil()">`,
      slides: [
        {
          kicker: `<b>Kicker</b>`,
          title: payload,
          subtitle: `<svg onload=1>`,
          bullets: [`<script>steal()</script>`],
          footer: `<a href="javascript:void(0)">Link</a>`,
        },
      ],
    });

    expect(html).not.toContain(`alert("xss")`);
    expect(html).not.toContain(`<img src=x`);
    expect(html).not.toContain(`<svg onload=1>`);
    expect(html).not.toContain(`<script>steal()</script>`);
    expect(html).not.toContain(`<a href="javascript:void(0)">`);
    expect(html).toContain(
      `&lt;/title&gt;&lt;script&gt;alert(&quot;xss&quot;)&lt;/script&gt;&amp;&#39;`,
    );

    const untypedThemeHtml = buildWorkHtmlDeckScaffold({
      theme: `dark" onload="alert(1)` as unknown as "light" | "dark",
    });
    expect(untypedThemeHtml).toContain(`data-theme="light"`);
    expect(untypedThemeHtml).not.toContain(`onload=`);
  });

  it("validates incoming atum-deck-slide messages and clamps goto requests", () => {
    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: 3,
        slideCount: 10,
      }),
    ).toEqual({ slideIndex: 3, slideCount: 10 });

    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: 0,
        slideCount: 5,
      }),
    ).toBeUndefined();
    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: 6,
        slideCount: 5,
      }),
    ).toBeUndefined();
    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: 1,
        slideCount: ATUM_DECK_MAX_SLIDES + 1,
      }),
    ).toBeUndefined();
    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: 1.5,
        slideCount: 5,
      }),
    ).toBeUndefined();
    expect(
      readAtumDeckSlideMessage({
        type: ATUM_DECK_SLIDE_MESSAGE_TYPE,
        slideIndex: Number.NaN,
        slideCount: 5,
      }),
    ).toBeUndefined();
    expect(
      readAtumDeckSlideMessage({ type: "other", slideIndex: 1, slideCount: 2 }),
    ).toBeUndefined();
    expect(readAtumDeckSlideMessage(null)).toBeUndefined();

    expect(atumDeckGotoMessage(0)).toEqual({ type: ATUM_DECK_GOTO_MESSAGE_TYPE, slideIndex: 1 });
    expect(atumDeckGotoMessage(3.9)).toEqual({ type: ATUM_DECK_GOTO_MESSAGE_TYPE, slideIndex: 3 });
    expect(atumDeckGotoMessage(999)).toEqual({
      type: ATUM_DECK_GOTO_MESSAGE_TYPE,
      slideIndex: ATUM_DECK_MAX_SLIDES,
    });
  });
});
