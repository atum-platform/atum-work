/**
 * Work's Sheets studio for `.xlsx` (plan 6.2), mounted through the S-1 seam while the flag is on.
 */
import { lazy, type ReactNode } from "react";

import type { WorkSheetsEditorProps } from "./WorkBetterOfficeSheetsEditor";
import { WorkOfficeStudioShell, workOfficeStudioFileKey } from "./WorkOfficeStudioShell";
import { hasWorkSheetsStudioRefused, recordWorkSheetsStudioFallback } from "./workStudioFlag";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeSheetsEditor"));

export interface WorkSheetsStudioProps extends Omit<WorkSheetsEditorProps, "onRefused"> {
  readonly loadingFallback?: ReactNode;
}

export const workSheetsStudioFileKey = workOfficeStudioFileKey;

export default function WorkSheetsStudio(props: WorkSheetsStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  return (
    <WorkOfficeStudioShell
      kind="sheets"
      fileKey={workSheetsStudioFileKey(props)}
      relativePath={props.relativePath}
      hasRefused={hasWorkSheetsStudioRefused}
      recordFallback={recordWorkSheetsStudioFallback}
      fallback={props.fallback}
      loadingFallback={loadingFallback}
      renderEditor={(onRefused) => <LazyStudioEditor {...editorProps} onRefused={onRefused} />}
    />
  );
}
