/**
 * Work's Docs studio for `.docx` (plan 6.1), mounted through the S-1 seam while the flag is on.
 */
import { lazy, type ReactNode } from "react";

import type { WorkDocxEditorProps } from "./WorkBetterOfficeDocsEditor";
import { WorkOfficeStudioShell, workOfficeStudioFileKey } from "./WorkOfficeStudioShell";
import { hasWorkDocsStudioRefused, recordWorkDocsStudioFallback } from "./workStudioFlag";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeDocsEditor"));

export interface WorkDocsStudioProps extends WorkDocxEditorProps {
  readonly loadingFallback?: ReactNode;
}

export const workDocsStudioFileKey = workOfficeStudioFileKey;

export default function WorkDocsStudio(props: WorkDocsStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  return (
    <WorkOfficeStudioShell
      kind="docs"
      fileKey={workDocsStudioFileKey(props)}
      relativePath={props.relativePath}
      hasRefused={hasWorkDocsStudioRefused}
      recordFallback={recordWorkDocsStudioFallback}
      fallback={props.fallback}
      loadingFallback={loadingFallback}
      renderEditor={(onRefused) => <LazyStudioEditor {...editorProps} onRefused={onRefused} />}
    />
  );
}
