import { FilePasswordPrompt } from "./FilePasswordPrompt";
import { useStableCallback } from "~/hooks/useStableCallback";
import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { useMessages, msg, T, useGT } from "gt-react";
import { useEffectEvent, lazy, Suspense, useEffect, useRef, useState } from "react";

import {
  FileSurfaceFailure,
  FileSurfaceLoading,
  FileSurfaceNotice,
  FILE_SURFACE_SUBHEADER_CLASS,
} from "./fileSurfaceChrome";
import {
  officePreviewDownloadLimit,
  type OfficeFileSource,
  type OfficeWorkerResult,
} from "./officePreviewProtocol";
import { readBoundedDocument } from "./readBoundedDocument";
import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";
import { previewErrorText, previewFailureText } from "./previewFailureMessages";
import { extractDocumentTitleFromOoxmlBytes, TITLE_ARCHIVE_MAX_BYTES } from "~/atum/documentTitle";
import type { WorkFileRevealTarget } from "~/atum/workPanel";
const WordDocument = lazy(() => import("./office/WordDocument"));
const Spreadsheet = lazy(() => import("./office/Spreadsheet"));
const Presentation = lazy(() => import("./office/Presentation"));
export default function OfficeViewer(
  props: OfficeFileSource & {
    readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;
    readonly revealTarget?: WorkFileRevealTarget | undefined;
    readonly revealRequestId?: number | undefined;
    readonly initialSlide?: number | undefined;
    readonly initialPage?: number | undefined;
    readonly initialSheet?: string | undefined;
    readonly onSheetChange?: ((sheetName: string) => void) | undefined;
    readonly onDocumentTitle?: ((title: string) => void) | undefined;
    readonly onSlideChange?: (slide: {
      readonly slideIndex: number;
      readonly slideCount: number;
    }) => void;
    readonly onSlideFeedback?: (slide: {
      readonly slideIndex: number;
      readonly slideCount: number;
    }) => void;
  },
) {
  const m = useMessages();
  const readMessages = useEffectEvent(() => m);
  const gt = useGT();
  const [incorrectPassword, setIncorrectPassword] = useState<boolean | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [downloadTooLarge, setDownloadTooLarge] = useState<PreviewFailure | null>(null);
  const [prepared, setPrepared] = useState<Extract<OfficeWorkerResult, { bytes: ArrayBuffer }>>();
  const submitPassword = useRef<((password: string) => void) | null>(null);
  const [details, setDetails] = useState("");
  const fail = useStableCallback((cause: unknown) =>
    setError(previewErrorText(cause, m(msg("Could not render this Office document.")), m)),
  );
  const reportDocumentTitle = useStableCallback((title: string) => {
    props.onDocumentTitle?.(title);
  });
  const hasDocumentTitleListener = props.onDocumentTitle !== undefined;
  const documentName = props.name;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Open XML fetch, preparation worker, and timeout for this source and release them on cleanup.
  useEffect(() => {
    const controller = new AbortController();
    const worker = new Worker(new URL("./officePreview.worker.ts", import.meta.url), {
      type: "module",
    });
    const failure = (cause: unknown) => {
      if (!controller.signal.aborted) fail(cause);
      controller.abort();
      worker.terminate();
    };
    const startTimeout = () =>
      setTimeout(
        () =>
          failure(
            new Error(
              readMessages()(
                msg("This document took too long to preview. Open it in another app."),
              ),
            ),
          ),
        30_000,
      );
    let timer = props.allowLargeFile ? undefined : startTimeout();
    submitPassword.current = (password) => {
      timer = startTimeout();
      worker.postMessage({ type: "unlock", password }, []);
    };
    worker.addEventListener("error", () =>
      failure(new Error(readMessages()(msg("Could not load the Office viewer.")))),
    );
    worker.addEventListener("messageerror", () =>
      failure(new Error(readMessages()(msg("Could not read the Office viewer response.")))),
    );
    worker.addEventListener("message", (event: MessageEvent<OfficeWorkerResult>) => {
      if (controller.signal.aborted) return;
      clearTimeout(timer);
      if (event.data.type === "password") setIncorrectPassword(event.data.incorrect);
      else if (event.data.type === "error")
        failure(new Error(previewFailureText(event.data, readMessages())));
      else if ("bytes" in event.data) {
        setPrepared(event.data);
        worker.terminate();
      }
    });
    void readBoundedDocument(
      props.src,
      controller.signal,
      props.allowLargeFile ? Infinity : officePreviewDownloadLimit(props.kind),
      { sizeBytes: props.sizeBytes },
    )
      .then((bytes) => {
        if (!controller.signal.aborted) {
          if (hasDocumentTitleListener && bytes.byteLength <= TITLE_ARCHIVE_MAX_BYTES) {
            const copyForTitle = bytes.slice(0);
            void extractDocumentTitleFromOoxmlBytes(documentName, copyForTitle).then((title) => {
              if (!controller.signal.aborted && title !== null) {
                reportDocumentTitle(title);
              }
            });
          }
          if (timer === undefined) timer = startTimeout();
          worker.postMessage({ type: "open", kind: props.kind, bytes }, [bytes]);
        }
      })
      .catch((cause: unknown) => {
        if (controller.signal.aborted) return;
        setDownloadTooLarge(previewDownloadFailure(cause));
        failure(cause);
      });
    return () => {
      submitPassword.current = null;
      controller.abort();
      worker.terminate();
      clearTimeout(timer);
    };
  }, [
    props.src,
    props.kind,
    props.sizeBytes,
    props.allowLargeFile,
    fail,
    hasDocumentTitleListener,
    documentName,
    reportDocumentTitle,
  ]);
  if (error && downloadTooLarge)
    return (
      <FileSurfaceFailure
        message={error}
        downloadSize={{ src: props.src, sizeBytes: downloadTooLarge?.sizeBytes }}
        onLoadAnyway={props.allowLargeFile ? undefined : props.onLoadAnyway}
      />
    );
  if (error)
    return (
      <div
        role="alert"
        className="flex min-h-0 flex-1 flex-col items-center justify-center gap-1 px-6 text-center"
      >
        <p className="text-sm font-medium">
          <T>No preview for this file</T>
        </p>
        <p className="max-w-sm text-xs leading-relaxed text-muted-foreground">
          {gt`${{ error }} Save it or open it in another app.`}
        </p>
      </div>
    );
  if (incorrectPassword !== null)
    return (
      <FilePasswordPrompt
        incorrect={incorrectPassword}
        onSubmit={(password) => {
          setIncorrectPassword(null);
          submitPassword.current?.(password);
        }}
      />
    );
  if (!prepared) return <FileSurfaceLoading />;
  const paged = props.kind !== "xlsx";
  return (
    <div className="relative flex min-h-0 flex-1 flex-col">
      {details && !paged ? (
        <div className={FILE_SURFACE_SUBHEADER_CLASS}>
          <span className="text-xs text-muted-foreground" aria-live="polite">
            {details}
          </span>
        </div>
      ) : null}
      {details && paged ? (
        // Pages float their count over the document, like a reader, instead of adding a header row.
        <span
          className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border/60 bg-background/90 px-2.5 py-1 text-2xs text-muted-foreground shadow-xs"
          aria-live="polite"
        >
          {details} · {gt`Fit to width`}
        </span>
      ) : null}
      {prepared.truncated ? (
        <FileSurfaceNotice>
          <T>Preview limited. Save it or open it in another app to read the full document.</T>
        </FileSurfaceNotice>
      ) : null}
      <Suspense fallback={<FileSurfaceLoading />}>
        {prepared.view ? (
          <Spreadsheet
            bytes={prepared.bytes}
            view={prepared.view}
            onDetails={setDetails}
            onError={fail}
            initialSheet={props.initialSheet}
            targetSheet={props.revealTarget?.sheet}
            highlight={props.revealTarget?.highlight}
            navigationRequestId={props.revealRequestId}
            {...(props.onSheetChange === undefined ? {} : { onSheetChange: props.onSheetChange })}
          />
        ) : props.kind === "docx" ? (
          <WordDocument
            bytes={prepared.bytes}
            onDetails={setDetails}
            onError={fail}
            initialPage={props.initialPage}
            targetPage={props.revealTarget?.page}
            highlight={props.revealTarget?.highlight}
            navigationRequestId={props.revealRequestId}
          />
        ) : (
          <Presentation
            bytes={prepared.bytes}
            onDetails={setDetails}
            onError={fail}
            initialSlide={props.initialSlide}
            targetSlide={props.revealTarget?.slide}
            highlight={props.revealTarget?.highlight}
            navigationRequestId={props.revealRequestId}
            {...(props.onSlideChange === undefined ? {} : { onSlideChange: props.onSlideChange })}
            {...(props.onSlideFeedback === undefined
              ? {}
              : { onSlideFeedback: props.onSlideFeedback })}
          />
        )}
      </Suspense>
    </div>
  );
}
