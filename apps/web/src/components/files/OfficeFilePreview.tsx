import type { OfficePreviewKind } from "@t3tools/shared/filePreview";
import { lazy, Suspense, useState } from "react";
import type { WorkFileRevealTarget } from "~/atum/workPanel";

import { FileSurfaceLoading } from "./fileSurfaceChrome";

const OfficeViewer = lazy(() => import("./OfficeViewer"));

export function OfficeFilePreview(props: {
  readonly src: string;
  readonly name: string;
  readonly kind: OfficePreviewKind;
  readonly sizeBytes?: number;
  readonly isLocalFile?: boolean;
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
}) {
  const [loadAnyway, setLoadAnyway] = useState(false);
  const allowLargeFile = props.isLocalFile === true || loadAnyway;
  return (
    <Suspense fallback={<FileSurfaceLoading />}>
      <OfficeViewer
        key={JSON.stringify([props.src, props.kind, props.sizeBytes, allowLargeFile])}
        {...props}
        allowLargeFile={allowLargeFile}
        onLoadAnyway={() => setLoadAnyway(true)}
      />
    </Suspense>
  );
}
