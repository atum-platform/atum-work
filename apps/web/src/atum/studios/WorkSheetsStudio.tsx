/**
 * Work's Sheets studio for `.xlsx` (plan 6.2), mounted through the S-1 seam while the flag is on.
 * A workbook the editor refuses (an engine error, a render crash, a chunk that fails to load)
 * falls back to the read-only spreadsheet viewer with a calm notice, counted once per file.
 */
import { InfoIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Badge } from "~/components/ui/badge";

import { useWorkCoworkW3Copy } from "../workCoworkW3Copy";
import { hasWorkSheetsStudioRefused, recordWorkSheetsStudioFallback } from "./workSheetsStudioFlag";
import type { WorkSheetsEditorProps } from "./WorkBetterOfficeSheetsEditor";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeSheetsEditor"));

export interface WorkSheetsStudioProps extends Omit<WorkSheetsEditorProps, "onRefused"> {
  readonly loadingFallback?: ReactNode;
}

export function workSheetsStudioFileKey(
  props: Pick<WorkSheetsStudioProps, "threadRef" | "cwd" | "relativePath">,
): string {
  return props.threadRef === undefined
    ? `${props.cwd}\u0000${props.relativePath}`
    : `${props.threadRef.environmentId}:${props.threadRef.threadId}\u0000${props.relativePath}`;
}

/** Shown above the read-only viewer when the studio could not open the workbook. */
function ReadOnlyFallback(props: { readonly fileName: string; readonly children: ReactNode }) {
  const copy = useWorkCoworkW3Copy();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-sheets-read-only-fallback="">
      <div
        role="status"
        className="flex shrink-0 items-start gap-2 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs"
      >
        <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
        <div className="flex min-w-0 flex-col gap-0.5">
          <span className="flex items-center gap-1.5 font-medium">
            {copy("work.cowork.w3.common.readOnlyFallbackTitle")}
            <Badge variant="outline" size="sm">
              {copy("work.cowork.w3.common.readOnlyBadge")}
            </Badge>
          </span>
          <span className="text-muted-foreground">
            {copy("work.cowork.w3.common.readOnlyFallbackNamedBody", props.fileName)}
          </span>
        </div>
      </div>
      {props.children}
    </div>
  );
}

function StudioFailure({ onRefused }: { readonly onRefused: () => void }) {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Route chunk and render failures through the same once-per-file fallback as engine failures.
  useEffect(onRefused, [onRefused]);
  return null;
}

export default function WorkSheetsStudio(props: WorkSheetsStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  const fileKey = workSheetsStudioFileKey(props);
  const [route, setRoute] = useState<"studio" | "viewer">(() =>
    hasWorkSheetsStudioRefused(fileKey) ? "viewer" : "studio",
  );
  const fileName = props.relativePath.slice(props.relativePath.lastIndexOf("/") + 1);

  if (route === "studio") {
    const onRefused = () => {
      recordWorkSheetsStudioFallback(fileKey);
      setRoute("viewer");
    };
    return (
      <RenderErrorBoundary fallback={<StudioFailure onRefused={onRefused} />}>
        <Suspense fallback={loadingFallback ?? null}>
          <LazyStudioEditor {...editorProps} onRefused={onRefused} />
        </Suspense>
      </RenderErrorBoundary>
    );
  }
  return <ReadOnlyFallback fileName={fileName}>{props.fallback}</ReadOnlyFallback>;
}
