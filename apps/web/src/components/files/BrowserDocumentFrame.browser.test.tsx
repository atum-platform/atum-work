import {
  FILE_PREVIEW_SCROLL_SCRIPT,
  injectHtmlRenderBootstrap,
  readFilePreviewScroll,
} from "@t3tools/shared/htmlRender";
import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import { describe, expect, it, vi } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

import "~/index.css";
import { render } from "../../../test/render";

import { BrowserDocumentFrame, HtmlRenderDocument } from "./BrowserDocumentFrame";

const sizeChanged = (height: number) => ({
  jsonrpc: "2.0",
  method: "ui/notifications/size-changed",
  params: { height },
});

describe("HtmlRenderDocument", () => {
  it("reports the page's first height and ignores messages from other windows", async () => {
    using pageUrl = (() => {
      const page = `<script>parent.postMessage(${JSON.stringify(sizeChanged(321))}, "*");</script>`;
      const url = URL.createObjectURL(new Blob([page], { type: "text/html" }));
      return { url, [Symbol.dispose]: () => URL.revokeObjectURL(url) };
    })();
    const onContentHeight = vi.fn();
    await using _screen = await render(
      <HtmlRenderDocument src={pageUrl.url} title="Report" onContentHeight={onContentHeight} />,
    );

    await vi.waitFor(() => expect(onContentHeight).toHaveBeenCalledWith(321));

    // Listeners run in registration order, so once this one sees the message the frame's has too.
    const delivered = new Promise<void>((resolve) =>
      window.addEventListener("message", () => resolve(), { once: true }),
    );
    window.postMessage(sizeChanged(999), "*");
    await delivered;
    expect(onContentHeight).toHaveBeenCalledTimes(1);
  });

  it("opens a clicked image with the other images of its block in the viewer", async () => {
    const swatch = (color: string) =>
      `data:image/svg+xml,${encodeURIComponent(
        `<svg xmlns="http://www.w3.org/2000/svg" width="80" height="50"><rect width="80" height="50" fill="${color}"/></svg>`,
      )}`;
    const html = injectHtmlRenderBootstrap(
      `<!doctype html><html><body><div>${["Red", "Green", "Blue"]
        .map((name) => `<img alt="${name}" src="${swatch(name.toLowerCase())}">`)
        .join("")}</div></body></html>`,
    );
    const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    await using screen = await render(<HtmlRenderDocument src={src} title="Swatches" />);

    await page.frameLocator(screen.getByTitle("Swatches")).getByAltText("Green").click();

    const viewer = page.getByRole("dialog", { name: "Expanded image preview" });
    await expect.element(viewer.getByAltText("Green")).toBeVisible();
    await expect.element(viewer.getByRole("button", { name: "Next media" })).toBeVisible();
    await expect.element(viewer.getByRole("button", { name: "Previous media" })).toBeVisible();
  });
});

it("keeps the chat in place when a label far from its hidden radio is clicked", async () => {
  const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
    .r > input { position: absolute; opacity: 0; pointer-events: none; }
    .fill { height: 1400px; }
  </style></head><body><div class="r">
    <input type="radio" name="opt" id="opt-a" checked>
    <input type="radio" name="opt" id="opt-b">
    <label for="opt-a">Top A</label><label for="opt-b">Top B</label>
    <div class="fill"></div>
    <label for="opt-a">A</label><label for="opt-b">B</label>
  </div><script>
    document.getElementById("opt-b").addEventListener("change", function() {
      parent.postMessage({ type: "radio-changed", id: "opt-b" }, "*");
    });
  </script></body></html>`);
  const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
  const scroller = document.createElement("div");
  scroller.style.cssText = "height: 400px; overflow: auto; width: 728px;";
  const changed = vi.fn();
  const messages = new AbortController();
  using _messages = { [Symbol.dispose]: () => messages.abort() };
  window.addEventListener(
    "message",
    (event) => {
      if (event.data?.type === "radio-changed") changed(event.data.id);
    },
    { signal: messages.signal },
  );
  const contentHeight = vi.fn((height: number) => {
    scroller.style.setProperty("--content-height", `${height}px`);
  });
  await using screen = await render(
    <>
      <style>{`iframe[title="Toggle"] {
        display: block; width: 100%; height: var(--content-height, 120px); border: 0;
      }`}</style>
      <div style={{ height: 600 }} />
      <HtmlRenderDocument src={src} title="Toggle" onContentHeight={contentHeight} />
      <div style={{ height: 100 }} />
    </>,
    { container: scroller },
  );

  const frame = screen.getByTitle("Toggle").element() as HTMLIFrameElement;
  await vi.waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(1400));
  scroller.scrollTop = scroller.scrollHeight;
  const scrollTop = scroller.scrollTop;

  await page.frameLocator(screen.getByTitle("Toggle")).getByText("B", { exact: true }).click();

  await vi.waitFor(() => expect(changed).toHaveBeenCalledWith("opt-b"));
  expect(scroller.scrollTop).toBe(scrollTop);
});

const scrollIntoViewPage = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
  .fill { height: 1400px; }
  .panel { height: 200px; overflow: auto; }
  .card { height: 100px; overflow: hidden; }
  .gap { height: 600px; }
  .card .gap { height: 300px; }
</style></head><body>
  <nav id="top">Index</nav>
  <div class="fill"></div>
  <div class="panel" id="panel"><div class="gap"></div>
    <div class="card" id="card"><div class="gap"></div><p id="deep">Deep</p></div>
  </div>
<script>
  addEventListener("message", function(event) {
    if (event.data?.type !== "scroll-into-view") return;
    document.getElementById(event.data.id).scrollIntoView({ block: "nearest" });
    parent.postMessage({
      type: "scrolled",
      id: event.data.id,
      card: document.getElementById("card").scrollTop,
      panel: document.getElementById("panel").scrollTop,
      page: document.scrollingElement.scrollTop,
    }, "*");
  });
</script></body></html>`);

// Inline chat frames are fitted and contained; the expanded view keeps native scrolling, since
// its dialog scroller is how the page's own navigation reaches a section.
it.each([
  { name: "a fitted inline frame", containScroll: true, fitted: true },
  { name: "a fitted expanded frame", containScroll: false, fitted: true },
  { name: "a capped inline frame", containScroll: true, fitted: false },
])(
  "scrolls only what it should when a page script scrolls into view in $name",
  async (frameCase) => {
    const src = URL.createObjectURL(new Blob([scrollIntoViewPage], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const scroller = document.createElement("div");
    scroller.style.cssText = "height: 400px; overflow: auto; width: 728px;";
    const scrolled = vi.fn();
    const messages = new AbortController();
    using _messages = { [Symbol.dispose]: () => messages.abort() };
    window.addEventListener(
      "message",
      (event) => {
        if (event.data?.type === "scrolled") scrolled(event.data);
      },
      { signal: messages.signal },
    );
    const contentHeight = vi.fn((height: number) => {
      if (frameCase.fitted) scroller.style.setProperty("--content-height", `${height}px`);
    });
    await using screen = await render(
      <>
        <style>{`iframe[title="Index"] {
        display: block; width: 100%; height: var(--content-height, 300px); border: 0;
      }`}</style>
        <div style={{ height: 600 }} />
        <HtmlRenderDocument
          src={src}
          title="Index"
          containScroll={frameCase.containScroll}
          onContentHeight={contentHeight}
        />
        <div style={{ height: 100 }} />
      </>,
      { container: scroller },
    );

    const frame = screen.getByTitle("Index").element() as HTMLIFrameElement;
    await vi.waitFor(() => expect(contentHeight).toHaveBeenCalled());
    if (frameCase.fitted) {
      await vi.waitFor(() => expect(frame.getBoundingClientRect().height).toBeGreaterThan(1400));
    }
    scroller.scrollTop = scroller.scrollHeight;
    const scrollTop = scroller.scrollTop;

    frame.contentWindow?.postMessage({ type: "scroll-into-view", id: "deep" }, "*");
    await vi.waitFor(() =>
      expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ id: "deep" })),
    );
    const deep = scrolled.mock.lastCall?.[0];
    // Every scroller inside the page moves, as the browser would: the clipped card, its panel,
    // and in a capped frame the page itself.
    expect(deep.card).toBeGreaterThan(0);
    expect(deep.panel).toBeGreaterThan(0);
    if (!frameCase.fitted) expect(deep.page).toBeGreaterThan(0);
    expect(scroller.scrollTop).toBe(scrollTop);

    frame.contentWindow?.postMessage({ type: "scroll-into-view", id: "top" }, "*");
    await vi.waitFor(() =>
      expect(scrolled).toHaveBeenCalledWith(expect.objectContaining({ id: "top" })),
    );
    if (frameCase.containScroll) expect(scroller.scrollTop).toBe(scrollTop);
    else expect(scroller.scrollTop).toBeLessThan(scrollTop);
  },
);

it("keeps the first and last selected card rings inside the fitted renderer frame", async () => {
  const html = injectHtmlRenderBootstrap(`<!doctype html><html><head><style>
    main { display: grid; gap: 12px; }
    button { box-sizing: border-box; width: 100%; height: 72px; border: 0; }
    button[aria-pressed="true"] { outline: 3px solid blue; outline-offset: 2px; }
  </style></head><body><main>
    <button id="first" aria-pressed="false">Meadow</button>
    <button id="middle" aria-pressed="false">Harbor</button>
    <button id="last" aria-pressed="false">Orchid</button>
  </main><script>
    document.querySelectorAll("button").forEach(function(button) {
      button.addEventListener("click", function() {
        document.querySelectorAll("button").forEach(function(card) {
          card.setAttribute("aria-pressed", String(card === button));
        });
      });
    });
    window.addEventListener("message", function(event) {
      if (event.source !== window.parent || event.data.type !== "select-card") return;
      var button = document.getElementById(event.data.id);
      button.click();
      var rect = button.getBoundingClientRect();
      var style = getComputedStyle(button);
      var ring = parseFloat(style.outlineWidth) + parseFloat(style.outlineOffset);
      window.parent.postMessage({
        type: "selected-card-bounds",
        id: button.id,
        selected: button.getAttribute("aria-pressed") === "true",
        ring: ring,
        left: rect.left - ring,
        right: rect.right + ring,
        top: rect.top - ring,
        bottom: rect.bottom + ring,
        pageHeight: document.documentElement.getBoundingClientRect().height,
        viewportHeight: window.innerHeight,
        viewportWidth: window.innerWidth,
        scrollWidth: document.documentElement.scrollWidth
      }, "*");
    });
  </script></body></html>`);
  const src = URL.createObjectURL(new Blob([html], { type: "text/html" }));
  using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
  const container = document.createElement("div");
  container.style.width = "728px";
  const reports = new Map<
    string,
    {
      selected: boolean;
      ring: number;
      left: number;
      right: number;
      top: number;
      bottom: number;
      pageHeight: number;
      viewportHeight: number;
      viewportWidth: number;
      scrollWidth: number;
    }
  >();
  const messages = new AbortController();
  using _messages = { [Symbol.dispose]: () => messages.abort() };
  window.addEventListener(
    "message",
    (event) => {
      const frame = container.querySelector("iframe");
      if (event.source === frame?.contentWindow && event.data?.type === "selected-card-bounds") {
        reports.set(event.data.id, event.data);
      }
    },
    { signal: messages.signal },
  );
  const contentHeight = vi.fn((height: number) => {
    container.style.setProperty("--content-height", `${height}px`);
  });
  await using screen = await render(
    <>
      <style>{`iframe[title="Edge cards"] {
        display: block; width: 100%; height: var(--content-height, 120px); border: 0;
      }`}</style>
      <HtmlRenderDocument src={src} title="Edge cards" onContentHeight={contentHeight} />
    </>,
    { container },
  );

  await vi.waitFor(() => expect(contentHeight).toHaveBeenCalled());
  const frame = screen.getByTitle("Edge cards").element() as HTMLIFrameElement;
  await vi.waitFor(() => {
    expect(frame.getBoundingClientRect().height).toBe(contentHeight.mock.lastCall?.[0]);
  });

  for (const id of ["first", "last"]) {
    frame.contentWindow?.postMessage({ type: "select-card", id }, "*");
    await vi.waitFor(() => expect(reports.get(id)?.selected).toBe(true));
    const bounds = reports.get(id)!;
    expect(bounds.ring).toBe(5);
    expect(bounds.viewportWidth).toBe(728);
    expect(bounds.pageHeight).toBe(contentHeight.mock.lastCall?.[0]);
    expect(bounds.viewportHeight).toBe(bounds.pageHeight);
    expect(bounds.left).toBeGreaterThanOrEqual(0);
    expect(bounds.top).toBeGreaterThanOrEqual(0);
    expect(bounds.right).toBeLessThanOrEqual(bounds.viewportWidth);
    expect(bounds.bottom).toBeLessThanOrEqual(bounds.viewportHeight);
    expect(bounds.scrollWidth).toBeLessThanOrEqual(bounds.viewportWidth);
  }
});

describe("BrowserDocumentFrame", () => {
  it("keeps a page on screen until its next revision has loaded", async () => {
    using pages = (() => {
      const urls = ["first", "second", "third"].map((name) =>
        URL.createObjectURL(new Blob([`<p>${name}</p>`], { type: "text/html" })),
      );
      return { urls, [Symbol.dispose]: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
    })();
    const [first, second, third] = pages.urls as [string, string, string];
    const frame = (revision: string, src: string) => (
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Report"
          pdf={false}
          documentKey={`report:${revision}`}
          documentId="report"
        />
      </div>
    );
    await using screen = await render(frame("1", first));
    const srcs = () => Array.from(screen.container.querySelectorAll("iframe"), (f) => f.src);
    const onScreen = () => {
      const box = screen.container.getBoundingClientRect();
      const hit = document.elementFromPoint(box.left + box.width / 2, box.top + 10);
      return hit instanceof HTMLIFrameElement ? hit.src : null;
    };
    await vi.waitFor(() => expect(onScreen()).toBe(first));

    // The incoming frame cannot have loaded when it is inserted, so the current page must cover it.
    const atInsertion = new Promise<string | null>((resolve) => {
      const observer = new MutationObserver(() => {
        if (!srcs().includes(second)) return;
        observer.disconnect();
        resolve(onScreen());
      });
      observer.observe(screen.container, { childList: true, subtree: true });
    });
    await screen.rerender(frame("2", second));
    expect(await atInsertion).toBe(first);
    await vi.waitFor(() => expect(srcs()).toEqual([second]));
    expect(onScreen()).toBe(second);

    await screen.rerender(frame("3", third));
    await screen.rerender(frame("2", second));
    expect(srcs(), "returning to the shown revision kept the pending frame").toEqual([second]);
    await screen.rerender(frame("3", third));
    await vi.waitFor(() => expect(onScreen()).toBe(third));
  });

  it("opens the next revision where the reader left the page", async () => {
    // The first page scrolls itself, as a reader would; the second is served without scrolling.
    const tall = '<div style="height:5000px">report</div>';
    using pages = (() => {
      const urls = [
        `${tall}<script>addEventListener("load",()=>scrollTo(0,1200))</script>`,
        tall,
      ].map((body) =>
        URL.createObjectURL(new Blob([body + FILE_PREVIEW_SCROLL_SCRIPT], { type: "text/html" })),
      );
      return { urls, [Symbol.dispose]: () => urls.forEach((url) => URL.revokeObjectURL(url)) };
    })();
    const [first, second] = pages.urls as [string, string];
    const reports: Array<{ source: MessageEventSource | null; y: number }> = [];
    const onMessage = (event: MessageEvent) => {
      const scroll = readFilePreviewScroll(event.data);
      if (scroll !== undefined) reports.push({ source: event.source, y: scroll.y });
    };
    window.addEventListener("message", onMessage);
    using _listener = { [Symbol.dispose]: () => window.removeEventListener("message", onMessage) };
    const frame = (revision: string, src: string) => (
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Report"
          pdf={false}
          documentKey={`report:${revision}`}
          documentId="report"
        />
      </div>
    );
    await using screen = await render(frame("1", first));
    const iframes = () => Array.from(screen.container.querySelectorAll("iframe"));
    await vi.waitFor(() => expect(reports.map((report) => report.y)).toContain(1200));

    await screen.rerender(frame("2", second));
    await vi.waitFor(() => expect(iframes().map((element) => element.src)).toEqual([second]));
    const shown = iframes()[0]!.contentWindow;
    expect(
      reports.filter((report) => report.source === shown).map((report) => report.y),
      "the next revision was uncovered before it took the reader's position",
    ).toContain(1200);
  });

  it("syncs atum-deck-slide reports from the iframe only and delivers atum-deck-goto on load and updates", async () => {
    const deckHtml = buildWorkHtmlDeckScaffold({
      title: "Browser Frame Deck",
      slides: [{ title: "One" }, { title: "Two" }, { title: "Three" }],
    });
    const src = URL.createObjectURL(new Blob([deckHtml], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onSlideChange = vi.fn();

    const frame = (targetSlide: number | undefined, navigationRequestId: number) => (
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Deck"
          pdf={false}
          documentKey="deck:1"
          documentId="deck"
          targetSlide={targetSlide}
          navigationRequestId={navigationRequestId}
          onSlideChange={onSlideChange}
        />
      </div>
    );

    await using screen = await render(frame(2, 1));
    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 2, slideCount: 3 });
    });

    // Reject spoofed messages from another window and invalid payloads.
    const delivered = new Promise<void>((resolve) =>
      window.addEventListener("message", () => resolve(), { once: true }),
    );
    window.postMessage({ type: "atum-deck-slide", slideIndex: 1, slideCount: 3 }, "*");
    await delivered;
    expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 2, slideCount: 3 });

    // Deliver a new goto request while already loaded.
    await screen.rerender(frame(3, 2));
    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 3, slideCount: 3 });
    });
  });

  it("restores initialSlide on first HTML deck load without ever emitting slide 1, and lets targetSlide win", async () => {
    const deckHtml = buildWorkHtmlDeckScaffold({
      title: "Ten Slide Deck",
      slides: Array.from({ length: 10 }, (_, idx) => ({ title: `Slide ${idx + 1}` })),
    });
    const src = URL.createObjectURL(new Blob([deckHtml], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };

    const onSlideChange = vi.fn();
    await using restored = await render(
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Deck"
          pdf={false}
          documentKey="deck-restore:1"
          documentId="deck-restore"
          initialSlide={7}
          onSlideChange={onSlideChange}
        />
      </div>,
    );
    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenCalledWith({ slideIndex: 7, slideCount: 10 });
    });
    expect(onSlideChange.mock.calls.map(([slide]) => slide.slideIndex)).toEqual([7]);

    // A pending reveal target wins over initialSlide and still never emits slide 1.
    const onRevealSlideChange = vi.fn();
    await using revealed = await render(
      <div className="flex h-75 w-100 flex-col">
        <BrowserDocumentFrame
          src={src}
          title="Deck"
          pdf={false}
          documentKey="deck-reveal:1"
          documentId="deck-reveal"
          initialSlide={7}
          targetSlide={3}
          navigationRequestId={1}
          onSlideChange={onRevealSlideChange}
        />
      </div>,
    );
    await vi.waitFor(() => {
      expect(onRevealSlideChange).toHaveBeenCalledWith({ slideIndex: 3, slideCount: 10 });
    });
    expect(onRevealSlideChange.mock.calls.map(([slide]) => slide.slideIndex)).toEqual([3]);
    void restored;
    void revealed;
  });

  it("stabilizes an unmodified base HTML deck at 320x600 without bouncing from 7 to 1 or 5 (P1 #2a)", async () => {
    // Reproduces an unmodified pre-W1a HTML deck (block: "nearest", unguarded IntersectionObserver).
    const slidesHtml = Array.from(
      { length: 10 },
      (_, i) =>
        `<section class="slide" data-slide="${i + 1}" style="width:100%;aspect-ratio:16/9;background:#fff;border:1px solid #ccc;">Slide ${i + 1}</section>`,
    ).join("\n");
    const legacyDeckHtml = `<!doctype html><html><body style="margin:0"><main style="display:flex;flex-direction:column;gap:24px;padding:24px;">${slidesHtml}</main><script>(function(){
      var slides = Array.prototype.slice.call(document.querySelectorAll(".slide"));
      var total = slides.length, current = 1, lastReported = 0;
      function reportSlide(force){
        if (!force && lastReported === current) return;
        lastReported = current;
        for (var i = 0; i < slides.length; i += 1) {
          if (i + 1 === current) slides[i].setAttribute("data-active", "true");
          else slides[i].removeAttribute("data-active");
        }
        window.parent.postMessage({ type: "atum-deck-slide", slideIndex: current, slideCount: total }, "*");
      }
      function gotoSlide(index){
        current = Math.min(total, Math.max(1, Math.trunc(index)));
        slides[current - 1].scrollIntoView({ behavior: "auto", block: "nearest" });
        reportSlide(true);
      }
      window.addEventListener("message", function(event){
        if (event.source !== window.parent) return;
        if (event.data && event.data.type === "atum-deck-goto") gotoSlide(event.data.slideIndex);
      });
      var observer = new IntersectionObserver(function(entries){
        var bestIdx = current, bestRatio = 0;
        for (var i = 0; i < entries.length; i += 1) {
          if (entries[i].isIntersecting && entries[i].intersectionRatio > bestRatio) {
            var idx = slides.indexOf(entries[i].target);
            if (idx >= 0) { bestRatio = entries[i].intersectionRatio; bestIdx = idx + 1; }
          }
        }
        if (bestRatio > 0 && bestIdx !== current) { current = bestIdx; reportSlide(false); }
        window.parent.postMessage({ type: "test-legacy-observer", active: current }, "*");
      }, { threshold: [0.55] });
      for (var i = 0; i < slides.length; i += 1) observer.observe(slides[i]);
      reportSlide(true);
    })();</script></body></html>`;

    const rawDeckMessages: number[] = [];
    let observerCallbacks = 0;
    const onRawMessage = (event: MessageEvent) => {
      if (event.data?.type === "atum-deck-slide") rawDeckMessages.push(event.data.slideIndex);
      if (event.data?.type === "test-legacy-observer") observerCallbacks += 1;
    };
    window.addEventListener("message", onRawMessage);
    using _listener = {
      [Symbol.dispose]: () => window.removeEventListener("message", onRawMessage),
    };

    const src = URL.createObjectURL(new Blob([legacyDeckHtml], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onSlideChange = vi.fn();

    await using screen = await render(
      <div className="flex flex-col" style={{ width: 320, height: 600 }}>
        <BrowserDocumentFrame
          src={src}
          title="Legacy Deck"
          pdf={false}
          documentKey="legacy-deck:1"
          documentId="legacy-deck"
          initialSlide={7}
          onSlideChange={onSlideChange}
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenCalledWith({ slideIndex: 7, slideCount: 10 });
      expect(observerCallbacks).toBeGreaterThanOrEqual(1);
      expect(rawDeckMessages.at(-1)).toBe(7);
    });
    expect(onSlideChange.mock.calls.map(([slide]) => slide.slideIndex)).toEqual([7]);
    void screen;
  });

  it("reports genuine user scroll to slide 8 immediately after restoring slide 7 at 320x600 (P1 #2b)", async () => {
    const baseDeckHtml = buildWorkHtmlDeckScaffold({
      title: "Scroll Reconcile Deck",
      slides: Array.from({ length: 10 }, (_, idx) => ({ title: `Slide ${idx + 1}` })),
    });
    const deckHtml = baseDeckHtml.replace(
      "</body>",
      `<script>window.addEventListener("message",function(e){if(e.data&&e.data.type==="test-scroll-slide"){var el=document.querySelector('[data-slide="'+e.data.slide+'"]');if(el)el.scrollIntoView({behavior:"auto",block:"start"});}});</script></body>`,
    );
    const src = URL.createObjectURL(new Blob([deckHtml], { type: "text/html" }));
    using _url = { [Symbol.dispose]: () => URL.revokeObjectURL(src) };
    const onSlideChange = vi.fn();

    await using screen = await render(
      <div className="flex flex-col" style={{ width: 320, height: 600 }}>
        <BrowserDocumentFrame
          src={src}
          title="Deck"
          pdf={false}
          documentKey="scroll-reconcile:1"
          documentId="scroll-reconcile"
          initialSlide={7}
          onSlideChange={onSlideChange}
        />
      </div>,
    );

    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenCalledWith({ slideIndex: 7, slideCount: 10 });
    });

    // Immediately scroll to slide 8 inside the sandboxed iframe while the post-goto window is active.
    const iframe = screen.container.querySelector("iframe");
    expect(iframe?.contentWindow).not.toBeNull();
    iframe!.contentWindow!.postMessage({ type: "test-scroll-slide", slide: 8 }, "*");

    await vi.waitFor(() => {
      expect(onSlideChange).toHaveBeenLastCalledWith({ slideIndex: 8, slideCount: 10 });
    });
    expect(onSlideChange.mock.calls.map(([slide]) => slide.slideIndex)).toEqual([7, 8]);
  });
});
