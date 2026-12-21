/**
 * Work's Slides studio for `.pptx` (plan 6.3), mounted through the S-1 seam while the flag is on.
 */
import { lazy, type ReactNode } from "react";

import type { WorkSlidesEditorProps } from "./WorkBetterOfficeSlidesEditor";
import { WorkOfficeStudioShell, workOfficeStudioFileKey } from "./WorkOfficeStudioShell";
import { hasWorkSlidesStudioRefused, recordWorkSlidesStudioFallback } from "./workStudioFlag";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeSlidesEditor"));

export interface WorkSlidesStudioProps extends Omit<WorkSlidesEditorProps, "onRefused"> {
  readonly loadingFallback?: ReactNode;
}

export const workSlidesStudioFileKey = workOfficeStudioFileKey;

export default function WorkSlidesStudio(props: WorkSlidesStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  return (
    <WorkOfficeStudioShell
      kind="slides"
      fileKey={workSlidesStudioFileKey(props)}
      relativePath={props.relativePath}
      hasRefused={hasWorkSlidesStudioRefused}
      recordFallback={recordWorkSlidesStudioFallback}
      fallback={props.fallback}
      loadingFallback={loadingFallback}
      renderEditor={(onRefused) => <LazyStudioEditor {...editorProps} onRefused={onRefused} />}
    />
  );
}
