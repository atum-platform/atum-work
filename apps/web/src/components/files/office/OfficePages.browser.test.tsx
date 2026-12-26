import { useEffect, useRef } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../../test/render";
import { OfficePages } from "../../../atum/overrides/patchedOfficePages";

describe("OfficePages clamped scroll restore (P1 #3)", () => {
  it("keeps restored slide 7 when scrollTo clamps to the bottom in a tall narrow pane, then tracks user scroll", async () => {
    const pages = Array.from({ length: 10 }, () => ({ width: 960, height: 540 }));
    const onPageChange = vi.fn();
    const onError = vi.fn();
    const paint = vi.fn(async () => undefined);

    function TallNarrowPresentation() {
      const scrollRef = useRef<((index: number, y?: number) => void) | null>(null);
      useEffect(() => {
        scrollRef.current?.(6);
      }, []);
      return (
        <div className="flex flex-col" style={{ width: 300, height: 900 }}>
          <OfficePages
            pages={pages}
            paint={paint}
            kind="slide"
            initialPage={6}
            scrollRef={scrollRef}
            onPageChange={onPageChange}
            onError={onError}
          />
        </div>
      );
    }

    await using screen = await render(<TallNarrowPresentation />);
    const scroller = screen.container.querySelector<HTMLDivElement>("[data-office-pages]");
    expect(scroller).not.toBeNull();

    // Wait for ResizeObserver layout, clamped restore scroll, and full page mounting.
    await vi.waitFor(() => {
      expect(screen.container.querySelectorAll('[role="group"]').length).toBe(10);
      expect(scroller!.scrollTop).toBeGreaterThan(0);
    });

    // Programmatic clamped scroll MUST NOT overwrite restored slide 7 with slide 10 (index 9).
    expect(onPageChange).not.toHaveBeenCalled();

    // Subsequent genuine user scroll MUST still report page changes normally.
    scroller!.scrollTop = 0;
    scroller!.dispatchEvent(new Event("scroll"));
    await vi.waitFor(() => {
      expect(onPageChange).toHaveBeenCalledWith(0);
    });
  });
});
