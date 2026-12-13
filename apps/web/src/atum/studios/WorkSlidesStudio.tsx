/**
 * Work's Slides studio for `.pptx` (plan 6.3), mounted through the S-1 seam while the flag is on.
 * A deck the editor refuses (an engine error, a render crash, a chunk that fails to load) falls
 * back to upstream's read-only presentation viewer with a calm notice, counted once per file.
 */
import { InfoIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Badge } from "~/components/ui/badge";

import { useWorkCoworkW3Copy } from "../workCoworkW3Copy";
import { hasWorkSlidesStudioRefused, recordWorkSlidesStudioFallback } from "./workSlidesStudioFlag";
import type { WorkSlidesEditorProps } from "./WorkBetterOfficeSlidesEditor";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeSlidesEditor"));

export interface WorkSlidesStudioProps extends Omit<WorkSlidesEditorProps, "onRefused"> {
  readonly loadingFallback?: ReactNode;
}

export function workSlidesStudioFileKey(
  props: Pick<WorkSlidesStudioProps, "threadRef" | "cwd" | "relativePath">,
): string {
  return props.threadRef === undefined
    ? `${props.cwd}\u0000${props.relativePath}`
    : `${props.threadRef.environmentId}:${props.threadRef.threadId}\u0000${props.relativePath}`;
}

/** Shown above the read-only viewer when the studio could not open the deck. */
function ReadOnlyFallback(props: { readonly fileName: string; readonly children: ReactNode }) {
  const copy = useWorkCoworkW3Copy();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-slides-read-only-fallback="">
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

export default function WorkSlidesStudio(props: WorkSlidesStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  const fileKey = workSlidesStudioFileKey(props);
  const [route, setRoute] = useState<"studio" | "viewer">(() =>
    hasWorkSlidesStudioRefused(fileKey) ? "viewer" : "studio",
  );
  const fileName = props.relativePath.slice(props.relativePath.lastIndexOf("/") + 1);

  if (route === "studio") {
    const onRefused = () => {
      recordWorkSlidesStudioFallback(fileKey);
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
