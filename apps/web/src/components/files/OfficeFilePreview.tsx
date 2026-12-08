import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { lazy, Suspense } from "react";
import type { WorkFileRevealTarget } from "~/rightPanelStore";

import { FileSurfaceLoading } from "./fileSurfaceChrome";

const OfficeViewer = lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
  readonly revealTarget?: WorkFileRevealTarget | undefined;
  readonly revealRequestId?: number | undefined;
  readonly initialSlide?: number | undefined;
  readonly onSlideChange?: (slide: {
    readonly slideIndex: number;
    readonly slideCount: number;
  }) => void;
  readonly onSlideFeedback?: (slide: {
    readonly slideIndex: number;
    readonly slideCount: number;
  }) => void;
}) {
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer key={JSON.stringify([props.src, props.kind, props.sizeBytes])} {...props} />
    </Suspense>
  );
}
