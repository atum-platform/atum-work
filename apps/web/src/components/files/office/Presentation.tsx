/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */
import { useMessages, msg, T, useGT, plural, part } from "gt-react";
import { useEffectEvent, useEffect, useRef, useState } from "react";
import { ChevronLeftIcon, ChevronRightIcon, MessageSquarePlusIcon } from "lucide-react";
import {
  FileSurfaceAction,
  FileSurfaceLoading,
  FILE_SURFACE_SUBHEADER_CLASS,
  selectRenderedContentOnSelectAll,
} from "../fileSurfaceChrome";
import { OfficePages, type PaintPage } from "./OfficePages";
import { createWorkerClient } from "./worker-rpc";
import type { SlideMethods, SlideSummary } from "./slide-protocol";
import { rasterize } from "./vector-pictures";
import type { WorkPanelHighlightTarget } from "@t3tools/contracts";
import { flashWorkHighlightElement } from "~/atum/workHighlight";
import { useStableCallback } from "~/hooks/useStableCallback";

type Opened = { slides: readonly SlideSummary[]; paint: PaintPage };
export default function Presentation(props: {
  bytes: ArrayBuffer;
  onDetails: (text: string) => void;
  onError: (cause: unknown) => void;
  onSlideChange?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;
  onSlideFeedback?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;
  initialSlide?: number | undefined;
  targetSlide?: number | undefined;
  highlight?: WorkPanelHighlightTarget | undefined;
  navigationRequestId?: number | undefined;
}) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const {
    onError,
    bytes: source,
    onDetails,
    onSlideChange,
    onSlideFeedback,
    initialSlide,
    targetSlide,
    highlight,
    navigationRequestId,
  } = props;
  const gt = useGT();
  const [opened, setOpened] = useState<Opened>();
  const [page, setPage] = useState(0);
  const [failed, setFailed] = useState<Record<number, boolean>>({});
  const scroll = useRef<((index: number, y?: number) => void) | null>(null);
  const containerRef = useRef<HTMLDivElement | null>(null);
  const lastAppliedHighlightRef = useRef<string | null>(null);
  const lastAppliedNavigationRef = useRef<string | null>(null);
  const pendingInitialScrollRef = useRef<number | null>(null);
  const resolveInitialSlide = useEffectEvent((slideCount: number) => {
    const hasTargetSlide = targetSlide !== undefined && Number.isFinite(targetSlide);
    const hasInitialSlide = initialSlide !== undefined && Number.isFinite(initialSlide);
    const resolvedSlide = hasTargetSlide
      ? Math.min(Math.max(1, Math.trunc(targetSlide)), slideCount)
      : hasInitialSlide
        ? Math.min(Math.max(1, Math.trunc(initialSlide)), slideCount)
        : 1;
    if (hasTargetSlide) {
      lastAppliedNavigationRef.current = `${navigationRequestId ?? 0}:${targetSlide}`;
    }
    return resolvedSlide;
  });
  const reportSlideChange = useStableCallback(
    (slide: { readonly slideIndex: number; readonly slideCount: number }) => {
      onSlideChange?.(slide);
    },
  );
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open and paint slides through a worker whose requests and lifetime belong to this presentation.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./presentation.worker.ts", import.meta.url), {
      type: "module",
    });
    const engine = createWorkerClient<SlideMethods>(worker);
    const fail = (cause: unknown) => {
      if (!controller.signal.aborted) onError(cause);
    };
    worker.addEventListener("error", fail);
    worker.addEventListener("messageerror", fail);
    const paint = async (
      index: number,
      canvas: HTMLCanvasElement,
      scale: number,
      signal: AbortSignal,
      again = false,
    ): Promise<void> => {
      const result = await engine.call(
        "paint",
        { index, density: (window.devicePixelRatio || 1) * scale },
        { key: `slide:${index}`, signal },
      );
      if (signal.aborted || result.kind === "cancelled") {
        if (result.kind === "painted") result.bitmap.close();
        return;
      }
      setFailed((previous) => ({ ...previous, [index]: result.kind === "failed" }));
      if (result.kind === "failed") return;
      const context = canvas.getContext("bitmaprenderer");
      if (!context) {
        result.bitmap.close();
        throw new Error(readMessages()(msg("This browser cannot draw slides.")));
      }
      canvas.width = result.bitmap.width;
      canvas.height = result.bitmap.height;
      context.transferFromImageBitmap(result.bitmap);
      if (again || !result.vectors.length) return;
      const bitmaps = await Promise.all(result.vectors.map(rasterize));
      if (signal.aborted) {
        bitmaps.forEach((value) => value.bitmap?.close());
        return;
      }
      await engine.call("vectors", bitmaps, {
        transfer: bitmaps.flatMap((value) => (value.bitmap ? [value.bitmap] : [])),
        signal,
      });
      if (!signal.aborted) await paint(index, canvas, scale, signal, true);
    };
    const bytes = source.slice(0);
    void engine
      .call("open", { bytes }, { transfer: [bytes], signal: controller.signal })
      .then((slides) => {
        if (slides.length === 0 || slides.length > 500)
          throw new Error(
            readMessages()(msg("Preview limited to presentations with 1 to 500 slides.")),
          );
        const resolvedSlide = resolveInitialSlide(slides.length);
        const initialPageIndex = resolvedSlide - 1;
        pendingInitialScrollRef.current = initialPageIndex > 0 ? initialPageIndex : null;
        setOpened({ slides, paint });
        setPage(initialPageIndex);
        reportSlideChange({ slideIndex: resolvedSlide, slideCount: slides.length });
        onDetails(
          readMessages()(
            msg`${plural(
              { count: slides.length },
              {
                one: part`${{ count: slides.length }} slide`,
                other: part`${{ count: slides.length }} slides`,
              },
            )}`,
          ),
        );
      })
      .catch(fail);
    return () => {
      controller.abort();
      engine.close();
    };
  }, [source, onDetails, onError, reportSlideChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the restored or initially requested slide once OfficePages mounts.
  useEffect(() => {
    if (!opened || pendingInitialScrollRef.current === null) return;
    const targetIndex = pendingInitialScrollRef.current;
    pendingInitialScrollRef.current = null;
    scroll.current?.(targetIndex);
  }, [opened]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Jump to requested slide whenever a navigation request arrives (including while already open).
  useEffect(() => {
    if (!opened || targetSlide === undefined || !Number.isFinite(targetSlide)) return;
    const navKey = `${navigationRequestId ?? 0}:${targetSlide}`;
    if (lastAppliedNavigationRef.current === navKey) return;
    lastAppliedNavigationRef.current = navKey;
    const clampedIndex = Math.min(Math.max(1, Math.trunc(targetSlide)), opened.slides.length) - 1;
    setPage(clampedIndex);
    reportSlideChange({ slideIndex: clampedIndex + 1, slideCount: opened.slides.length });
    scroll.current?.(clampedIndex);
  }, [opened, targetSlide, navigationRequestId, reportSlideChange]);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Flash highlighted slide target when work_open_file supplies highlight.
  useEffect(() => {
    if (!opened || !highlight) return;
    const key = `${navigationRequestId ?? 0}:${JSON.stringify(highlight)}`;
    if (lastAppliedHighlightRef.current === key) return;
    lastAppliedHighlightRef.current = key;
    let cancelled = false;
    if (highlight.kind === "slideShape" && highlight.slide !== undefined) {
      const clampedIndex =
        Math.min(Math.max(1, Math.trunc(highlight.slide)), opened.slides.length) - 1;
      queueMicrotask(() => {
        if (cancelled) return;
        setPage(clampedIndex);
        reportSlideChange({ slideIndex: clampedIndex + 1, slideCount: opened.slides.length });
        scroll.current?.(clampedIndex);
      });
    }
    const container = containerRef.current;
    const cleanupFlash = container
      ? flashWorkHighlightElement(container, { scroll: false })
      : undefined;
    return () => {
      cancelled = true;
      cleanupFlash?.();
    };
  }, [opened, highlight, navigationRequestId, reportSlideChange]);
  if (!opened) return <FileSurfaceLoading />;
  const handlePageChange = (index: number) => {
    setPage(index);
    reportSlideChange({ slideIndex: index + 1, slideCount: opened.slides.length });
  };
  const select = (index: number) => {
    handlePageChange(index);
    scroll.current?.(index);
  };
  return (
    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">
      <div className={FILE_SURFACE_SUBHEADER_CLASS}>
        <FileSurfaceAction
          label={gt`Previous slide`}
          disabled={page === 0}
          onPress={() => select(page - 1)}
        >
          <ChevronLeftIcon className="size-3.5" />
        </FileSurfaceAction>
        <span className="flex-1 text-center text-xs tabular-nums" aria-live="polite">
          {gt`Slide ${{ page: String(page + 1) }} of ${{ count: String(opened.slides.length) }}`}
        </span>
        <FileSurfaceAction
          label={gt`Next slide`}
          disabled={page + 1 === opened.slides.length}
          onPress={() => select(page + 1)}
        >
          <ChevronRightIcon className="size-3.5" />
        </FileSurfaceAction>
        {onSlideFeedback ? (
          <FileSurfaceAction
            label={gt`Ask about slide ${{ page: String(page + 1) }}`}
            onPress={() => {
              const slide = { slideIndex: page + 1, slideCount: opened.slides.length };
              reportSlideChange(slide);
              onSlideFeedback(slide);
            }}
          >
            <MessageSquarePlusIcon className="size-3.5" />
          </FileSurfaceAction>
        ) : null}
      </div>
      <div
        tabIndex={-1}
        className="flex min-h-0 flex-1 flex-col outline-none"
        onKeyDown={selectRenderedContentOnSelectAll}
      >
        <OfficePages
          pages={opened.slides}
          paint={opened.paint}
          kind="slide"
          initialPage={page}
          scrollRef={scroll}
          onPageChange={handlePageChange}
          onError={onError}
          overlay={(index) => (
            <>
              {opened.slides[index]?.hidden ? (
                <div className="pointer-events-none absolute inset-0 bg-white/50" />
              ) : null}
              {failed[index] ? (
                <p
                  role="status"
                  className="absolute inset-0 flex items-center justify-center bg-background/80 p-4 text-xs text-foreground"
                >
                  <T>This slide could not be drawn.</T>
                </p>
              ) : null}
            </>
          )}
          footer={(index) => {
            const slide = opened.slides[index];
            return slide?.notes || slide?.hidden ? (
              <div className="space-y-1 text-xs text-muted-foreground">
                {slide.hidden ? (
                  <p>
                    <T>Hidden slide</T>
                  </p>
                ) : null}
                {slide.notes ? (
                  <p
                    role="note"
                    aria-label={gt`Speaker notes`}
                    className="select-text whitespace-pre-wrap break-words"
                  >
                    {slide.notes}
                  </p>
                ) : null}
              </div>
            ) : null;
          }}
        />
      </div>
    </div>
  );
}
