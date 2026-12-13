/**
 * Work's Docs studio for `.docx` (plan 6.1), mounted through the S-1 seam while the flag is on.
 * A file its editor refuses opens in the backup Word editor (EigenPal) with a calm notice, never
 * the viewer; only a file neither editor opens falls back to the read-only viewer.
 */
import { InfoIcon, XIcon } from "lucide-react";
import { lazy, Suspense, useEffect, useState, type ReactNode } from "react";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import type { WorkDocxEditorProps } from "~/components/files/WorkDocxEditor";

import { useWorkCoworkW3Copy } from "../workCoworkW3Copy";
import { hasWorkDocsStudioRefused, recordWorkDocsStudioFallback } from "./workDocsStudioFlag";

const LazyStudioEditor = lazy(() => import("./WorkBetterOfficeDocsEditor"));
const LazyBackupEditor = lazy(() => import("../../components/files/WorkDocxEditor"));

export interface WorkDocsStudioProps extends WorkDocxEditorProps {
  readonly loadingFallback?: ReactNode;
}

export function workDocsStudioFileKey(
  props: Pick<WorkDocxEditorProps, "threadRef" | "cwd" | "relativePath">,
): string {
  return props.threadRef === undefined
    ? `${props.cwd}\u0000${props.relativePath}`
    : `${props.threadRef.environmentId}:${props.threadRef.threadId}\u0000${props.relativePath}`;
}

function BackupEditorNotice(props: { readonly onDismiss: () => void }) {
  const copy = useWorkCoworkW3Copy();
  return (
    <div
      role="status"
      className="flex shrink-0 items-start gap-2 border-b border-border/60 bg-muted/40 px-3 py-2 text-xs"
      data-work-docs-backup-notice=""
    >
      <InfoIcon className="mt-0.5 size-3.5 shrink-0 text-muted-foreground" />
      <div className="flex min-w-0 flex-1 flex-col gap-0.5">
        <span className="flex items-center gap-1.5 font-medium">
          {copy("work.cowork.w3.docs.backupEditorNoticeTitle")}
          <Badge variant="outline" size="sm">
            {copy("work.cowork.w3.docs.backupEditorBadge")}
          </Badge>
        </span>
        <span className="text-muted-foreground">
          {copy("work.cowork.w3.docs.backupEditorNoticeBody")}
        </span>
        <span className="text-muted-foreground">
          {copy("work.cowork.w3.docs.backupEditorTrackedChangesNote")}
        </span>
      </div>
      <Button
        size="icon-xs"
        variant="ghost"
        aria-label={copy("work.cowork.w3.common.dismissAction")}
        onClick={props.onDismiss}
      >
        <XIcon />
      </Button>
    </div>
  );
}

/** Shown above the read-only viewer when neither editor could open the file. */
function ReadOnlyFallback(props: { readonly fileName: string; readonly children: ReactNode }) {
  const copy = useWorkCoworkW3Copy();
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-docs-read-only-fallback="">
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
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Route chunk and render failures through the same once-per-file fallback as worker failures.
  useEffect(onRefused, [onRefused]);
  return null;
}

export default function WorkDocsStudio(props: WorkDocsStudioProps) {
  const { loadingFallback, ...editorProps } = props;
  const fileKey = workDocsStudioFileKey(props);
  const [route, setRoute] = useState<"studio" | "backup">(() =>
    hasWorkDocsStudioRefused(fileKey) ? "backup" : "studio",
  );
  const [noticeDismissed, setNoticeDismissed] = useState(false);
  const fileName = props.relativePath.slice(props.relativePath.lastIndexOf("/") + 1);

  if (route === "studio") {
    const onRefused = () => {
      recordWorkDocsStudioFallback(fileKey);
      setRoute("backup");
    };
    return (
      <RenderErrorBoundary fallback={<StudioFailure onRefused={onRefused} />}>
        <Suspense fallback={loadingFallback ?? null}>
          <LazyStudioEditor {...editorProps} onRefused={onRefused} />
        </Suspense>
      </RenderErrorBoundary>
    );
  }
  const viewer = <ReadOnlyFallback fileName={fileName}>{props.fallback}</ReadOnlyFallback>;
  return (
    <div className="flex min-h-0 flex-1 flex-col" data-work-docs-backup-editor="">
      {noticeDismissed ? null : <BackupEditorNotice onDismiss={() => setNoticeDismissed(true)} />}
      <RenderErrorBoundary fallback={viewer}>
        <Suspense fallback={loadingFallback ?? null}>
          <LazyBackupEditor {...editorProps} fallback={viewer} />
        </Suspense>
      </RenderErrorBoundary>
    </div>
  );
}
