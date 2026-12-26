/**
 * Shared shell and UI chrome for Work's BetterOffice studios (Docs, Sheets, Slides).
 * Handles once-per-file refusal routing, error boundary fallback, isolated worker root
 * hosting, save status, live-undo hint banner, and confirmation dialogs.
 */
import type {
  AssetResource,
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelHighlightTarget,
} from "@t3tools/contracts";
import { CheckIcon, InfoIcon, XIcon } from "lucide-react";
import {
  Suspense,
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  type ComponentProps,
  type ReactNode,
} from "react";
import { createRoot, type Root } from "react-dom/client";

import { RenderErrorBoundary } from "~/components/RenderErrorBoundary";
import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import {
  Dialog,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogPopup,
  DialogTitle,
} from "~/components/ui/dialog";
import { Spinner } from "~/components/ui/spinner";

import { WorkConflictResolver } from "../WorkConflictResolver";
import { useWorkCoworkW3Copy, type WorkCoworkW3Copy } from "../workCoworkW3Copy";

export type WorkOfficeStudioKind = "docs" | "sheets" | "slides";

export interface WorkOfficeStudioBaseProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves when the file changes on disk, including after our own saves. */
  readonly revision: string | null;
  /** Increments when an explicit refresh is requested (e.g. work_open_file refresh: true). */
  readonly refreshRevision?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  /** The read-only viewer, shown when the editor cannot open this file. */
  readonly fallback: ReactNode;
}

export function workOfficeStudioFileKey(
  props: Pick<WorkOfficeStudioBaseProps, "threadRef" | "cwd" | "relativePath">,
): string {
  return props.threadRef === undefined
    ? `${props.cwd}\u0000${props.relativePath}`
    : `${props.threadRef.environmentId}:${props.threadRef.threadId}\u0000${props.relativePath}`;
}

export function createFlashOverlayStore<T>() {
  let flash: T | null = null;
  const listeners = new Set<() => void>();
  const origin = { current: null as HTMLDivElement | null };
  return {
    origin,
    setOrigin: (element: HTMLDivElement | null) => {
      origin.current = element;
    },
    get: () => flash,
    set(next: T | null) {
      flash = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export type FlashOverlayStore<T> = ReturnType<typeof createFlashOverlayStore<T>>;

export function wrapStudioCommandStore<
  TStore extends {
    getDescriptor: (...args: never[]) => unknown;
    getState: (...args: never[]) => unknown;
    subscribe: (...args: never[]) => unknown;
    execute: (...args: never[]) => unknown;
  },
>(store: TStore, execute: (id: string, args: unknown) => unknown): TStore {
  return {
    getDescriptor: store.getDescriptor.bind(store),
    getState: store.getState.bind(store),
    subscribe: store.subscribe.bind(store),
    execute,
  } as unknown as TStore;
}

export function StudioProposalBar(props: {
  readonly kind: "sheets" | "slides";
  readonly title: string;
  readonly details: ReactNode;
  readonly extraActions?: ReactNode;
  readonly acceptLabel: string;
  readonly rejectLabel: string;
  readonly acceptDisabled: boolean;
  readonly rejectDisabled: boolean;
  readonly onAccept: () => void;
  readonly onReject: () => void;
}) {
  const barAttr = { [`data-work-${props.kind}-proposal-bar`]: "" };
  const acceptAttr = { [`data-work-${props.kind}-accept`]: "" };
  const rejectAttr = { [`data-work-${props.kind}-reject`]: "" };
  return (
    <div
      role="region"
      aria-label={props.title}
      className="flex shrink-0 flex-wrap items-center gap-2 border-b border-info/20 bg-info/6 px-3 py-1.5 text-xs"
      {...barAttr}
    >
      <span className="font-medium">{props.title}</span>
      {props.details}
      <div className="ms-auto flex items-center gap-1">
        {props.extraActions}
        <Button
          size="xs"
          variant="outline"
          disabled={props.acceptDisabled}
          onClick={props.onAccept}
          {...acceptAttr}
        >
          <CheckIcon />
          {props.acceptLabel}
        </Button>
        <Button
          size="xs"
          variant="outline"
          disabled={props.rejectDisabled}
          onClick={props.onReject}
          {...rejectAttr}
        >
          <XIcon />
          {props.rejectLabel}
        </Button>
      </div>
    </div>
  );
}

function ReadOnlyFallback(props: {
  readonly kind: WorkOfficeStudioKind;
  readonly fileName: string;
  readonly children: ReactNode;
}) {
  const copy = useWorkCoworkW3Copy();
  const marker = { [`data-work-${props.kind}-read-only-fallback`]: "" };
  return (
    <div className="flex min-h-0 flex-1 flex-col" {...marker}>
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

export function WorkOfficeStudioShell(props: {
  readonly kind: WorkOfficeStudioKind;
  readonly fileKey: string;
  readonly relativePath: string;
  readonly hasRefused: (fileKey: string) => boolean;
  readonly recordFallback: (fileKey: string) => void;
  readonly fallback: ReactNode;
  readonly loadingFallback?: ReactNode;
  readonly renderEditor: (onRefused: () => void) => ReactNode;
}) {
  const [route, setRoute] = useState<"studio" | "viewer">(() =>
    props.hasRefused(props.fileKey) ? "viewer" : "studio",
  );
  const fileName = props.relativePath.slice(props.relativePath.lastIndexOf("/") + 1);

  if (route === "studio") {
    const onRefused = () => {
      props.recordFallback(props.fileKey);
      setRoute("viewer");
    };
    return (
      <RenderErrorBoundary fallback={<StudioFailure onRefused={onRefused} />}>
        <Suspense fallback={props.loadingFallback ?? null}>
          {props.renderEditor(onRefused)}
        </Suspense>
      </RenderErrorBoundary>
    );
  }
  return (
    <ReadOnlyFallback kind={props.kind} fileName={fileName}>
      {props.fallback}
    </ReadOnlyFallback>
  );
}

export function StudioWorkerHost({
  rootRef,
  children,
  onError,
}: {
  readonly rootRef: { current: Root | null };
  readonly children: ReactNode;
  readonly onError: () => void;
}) {
  const host = useRef<HTMLDivElement>(null);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- The file sync owner releases this worker root after its final async flush.
  useLayoutEffect(() => {
    if (!host.current) return;
    if (rootRef.current === null)
      rootRef.current = createRoot(host.current, { onUncaughtError: onError });
    rootRef.current.render(children);
  });
  return <div ref={host} className="flex min-h-0 flex-1 flex-col" />;
}

export function StudioLoading(props: {
  readonly kind: WorkOfficeStudioKind;
  readonly label: string;
}) {
  const marker = { [`data-work-${props.kind}-studio-loading`]: "" };
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground"
      {...marker}
    >
      <Spinner className="size-3.5" />
      <span>{props.label}</span>
    </div>
  );
}

export type StudioSaveStatusValue = "saved" | "saving" | "unsaved" | "failed";

export function StudioSaveStatus(props: {
  readonly kind: WorkOfficeStudioKind;
  readonly status: StudioSaveStatusValue;
  readonly onRetry: () => void;
  readonly copy: WorkCoworkW3Copy;
}) {
  const { copy } = props;
  if (props.status === "failed") {
    return (
      <span className="flex items-center gap-1.5 text-xs text-warning-foreground" role="alert">
        {copy("work.cowork.w3.common.statusSaveFailed")}
        <Button size="xs" variant="outline" onClick={props.onRetry}>
          {copy("work.cowork.w3.common.retrySaveAction")}
        </Button>
      </span>
    );
  }
  const label =
    props.status === "saving"
      ? copy("work.cowork.w3.common.statusSaving")
      : props.status === "unsaved"
        ? copy("work.cowork.w3.common.statusUnsaved")
        : copy("work.cowork.w3.common.statusSaved");
  const marker = { [`data-work-${props.kind}-save-status`]: props.status };
  return (
    <span role="status" className="text-xs text-muted-foreground tabular-nums" {...marker}>
      {label}
    </span>
  );
}

export function StudioLiveUndoHint(props: {
  readonly kind: WorkOfficeStudioKind;
  readonly undoChord: string;
  readonly copy: WorkCoworkW3Copy;
}) {
  const marker = { [`data-work-${props.kind}-live-undo-hint`]: "" };
  return (
    <div
      role="status"
      className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
      {...marker}
    >
      <InfoIcon className="size-3.5" />
      {props.copy("work.cowork.w3.common.liveUndoHint", props.undoChord)}
    </div>
  );
}

type ConflictResolverEditor = ComponentProps<typeof WorkConflictResolver>["editor"];

export function StudioConflictBanner(props: {
  readonly open: boolean;
  readonly conflictSha256: string | undefined;
  readonly relativePath: string;
  readonly fileName: string;
  readonly byAssistant: boolean;
  readonly conflictDisk: ConflictResolverEditor["conflictDisk"];
  readonly keepMine: ConflictResolverEditor["keepMine"];
  readonly reloadFromDisk: ConflictResolverEditor["reloadFromDisk"];
  readonly serialize: ConflictResolverEditor["serialize"];
}) {
  if (!props.open) return null;
  return (
    <WorkConflictResolver
      key={props.conflictSha256}
      relativePath={props.relativePath}
      fileName={props.fileName}
      byAssistant={props.byAssistant}
      editor={{
        conflictDisk: props.conflictDisk,
        keepMine: props.keepMine,
        reloadFromDisk: props.reloadFromDisk,
        serialize: props.serialize,
      }}
    />
  );
}

export function StudioConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly body?: string | undefined;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly confirmDisabled?: boolean;
  readonly confirmVariant?: "default" | "destructive";
  readonly popupDataAttr: Record<string, string>;
  readonly confirmDataAttr?: Record<string, string>;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onCancel()}>
      <DialogPopup showCloseButton={false} {...props.popupDataAttr}>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            if (!props.confirmDisabled) props.onConfirm();
          }}
        >
          <DialogHeader>
            <DialogTitle>{props.title}</DialogTitle>
            {props.body === undefined ? null : <DialogDescription>{props.body}</DialogDescription>}
            {props.children}
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={props.onCancel}>
              {props.cancelLabel}
            </Button>
            <Button
              type="submit"
              {...(props.confirmVariant === undefined ? {} : { variant: props.confirmVariant })}
              disabled={props.confirmDisabled}
              {...props.confirmDataAttr}
            >
              {props.confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}
