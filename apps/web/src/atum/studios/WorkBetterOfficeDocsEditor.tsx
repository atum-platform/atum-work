/**
 * Docs studio editor: BetterOffice's Word editor (Apache-2.0, unmodified) wired to ArtifactFileSync
 * (5.4), selection-settle and typed journal entries (5.2), and bound live edits (5.5). An error the
 * engine cannot recover from hands the file to the read-only viewer through `onRefused`.
 */
import "@betteroffice/docx-react/styles.css";
import {
  DocxCommandProvider,
  DocxEditor,
  EditorToolbar,
  ToolbarCommand,
  ToolbarGroup,
  ToolbarSeparator,
  defineDocxPlugin,
  type DocxCommandStore,
  type DocxEditorRef,
  type DocxPluginEvent,
} from "@betteroffice/docx-react";
import { configureFontCdn } from "@betteroffice/fonts";
import type {
  AssetResource,
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelBrokerLiveEditRequest,
  WorkPanelHighlightTarget,
} from "@t3tools/contracts";
import {
  isAtomCommandInterrupted,
  squashAtomCommandFailure,
} from "@t3tools/client-runtime/state/runtime";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  InfoIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PenLineIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from "react";

import { createRoot, type Root } from "react-dom/client";

import { useAssetUrlRefresh } from "~/assets/assetUrls";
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import {
  ArtifactFileSync,
  bytesToBase64,
  sha256Hex,
  type ArtifactFileSyncState,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
} from "~/components/files/artifactFileSync";
import { wordFonts } from "~/components/files/office/fonts";
import { OFFICE_PREVIEW_MAX_BYTES } from "~/components/files/officePreviewProtocol";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { cn, isMacPlatform } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { extractDocumentTitleFromOoxmlBytes } from "../documentTitle";
import { WorkConflictResolver } from "../WorkConflictResolver";
import { useWorkCoworkW3Copy, shortcutChord, type WorkCoworkW3Copy } from "../workCoworkW3Copy";
import {
  getWorkEditorMountKey,
  queueWorkUserEdits,
  selectWorkFileViewState,
  useWorkFileViewStore,
} from "../workPanel";
import { attachWorkEditor } from "../workPanelTransport";
import {
  registerWorkEditorReload,
  reportWorkEditorReloaded,
  useWorkHistoryTransport,
} from "../workVersionHistory";
import { displayFileName, replacementKind } from "../workVersionHistory.logic";
import {
  DOCS_FORMAT_COMMAND_PROPERTIES,
  docsJournalEntries,
  docsOpaqueEntry,
  type DocsFormatChange,
  type DocsParagraphSnapshot,
} from "./docsJournal.logic";
import { answerDocsLiveEdit, type DocsStudioMode } from "./docsLiveEdits";

// No font request may leave the machine: every face comes from the bundled packs (plan 6.4, BO-3).
// `fonts.ts` sets this too; repeating it here keeps the guarantee local to the editor's chunk,
// which evaluates before the editor first mounts.
configureFontCdn({ baseUrl: false });
const MEASUREMENT_FONTS = wordFonts();

/** Author recorded on the assistant's suggestions (tracked changes in the saved file). */
export const DOCS_ASSISTANT_AUTHOR = "Atum Assistant";
const SELECTION_TEXT_CHARS = 200;
const LIVE_UNDO_HINT_MS = 6_000;

const MODE_TO_VIEW = { editing: "edit", suggesting: "suggest", viewing: "view" } as const;
const VIEW_TO_MODE = { edit: "editing", suggest: "suggesting", view: "viewing" } as const;

export interface WorkDocxEditorProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves when the file changes on disk, including after our own saves. */
  readonly revision: string | null;
  /** Increments when an explicit refresh is requested (e.g. work_open_file refresh: true). */
  readonly refreshRevision?: number | undefined;
  readonly initialPage?: number | undefined;
  readonly targetPage?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  /** The read-only viewer, shown when the editor cannot open this file. */
  readonly fallback: ReactNode;
}

export interface WorkBetterOfficeDocsEditorProps extends WorkDocxEditorProps {
  /** The editor could not open or keep this file; the studio falls back to the read-only viewer. */
  readonly onRefused: (reason: string) => void;
}

// Switching tabs detaches the DOM before an async worker can finish saving. Keep just the
// native editor alive for that flush. A fast reopen waits for it, including conflict recovery.
interface DocsDraft {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly liveRequestIds: ReadonlyArray<string>;
  readonly journal: ReturnType<typeof docsJournalEntries>;
}
const closingFiles = new Map<string, Promise<DocsDraft | null>>();

function WorkerHost({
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
    rootRef.current ??= createRoot(host.current, { onUncaughtError: onError });
    rootRef.current.render(children);
  });
  return <div ref={host} className="flex min-h-0 flex-1 flex-col" />;
}

interface ReviewState {
  readonly pending: ReadonlyArray<{ readonly id: string; readonly paraId: string }>;
  readonly resolvedNotice: boolean;
}

function isStaleWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "failure" in error &&
    (error as { readonly failure?: unknown }).failure === "stale_file"
  );
}

/** The selection label the panel reports and a live edit's `selection` binds to. */
export function docsSelectionLabel(paraId: string, text: string): string {
  const excerpt = text.replace(/\s+/g, " ").trim().slice(0, SELECTION_TEXT_CHARS);
  return `paragraph ${paraId}: ${excerpt}`;
}

async function readSnapshot(api: DocxEditorRef): Promise<DocsParagraphSnapshot[]> {
  const result = await api.readParagraphs({ view: "accepted" });
  if (!result.ok) return [];
  return result.paragraphs.map((paragraph) => ({
    paraId: paragraph.paraId,
    text: paragraph.text,
    ...(paragraph.styleId === undefined ? {} : { styleId: paragraph.styleId }),
  }));
}

function StudioLoading(props: { readonly label: string }) {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground"
      data-work-docs-studio-loading=""
    >
      <Spinner className="size-3.5" />
      <span>{props.label}</span>
    </div>
  );
}

function ModeSwitcher(props: {
  readonly mode: DocsStudioMode;
  readonly onChange: (mode: DocsStudioMode) => void;
  readonly copy: WorkCoworkW3Copy;
}) {
  const { copy } = props;
  const modes = [
    {
      mode: "editing" as const,
      label: copy("work.cowork.w3.docs.modeEditing"),
      hint: copy("work.cowork.w3.docs.modeEditingHint"),
      icon: <PencilIcon />,
    },
    {
      mode: "suggesting" as const,
      label: copy("work.cowork.w3.docs.modeSuggesting"),
      hint: copy("work.cowork.w3.docs.modeSuggestingHint"),
      icon: <PenLineIcon />,
    },
    {
      mode: "viewing" as const,
      label: copy("work.cowork.w3.docs.modeViewing"),
      hint: copy("work.cowork.w3.docs.modeViewingHint"),
      icon: <EyeIcon />,
    },
  ];
  return (
    <div
      role="radiogroup"
      aria-label={copy("work.cowork.w3.docs.modeLabel")}
      className="flex items-center gap-0.5 rounded-md border border-border/70 bg-muted/40 p-0.5"
      data-work-docs-mode-switcher=""
    >
      {modes.map((entry) => (
        <Tooltip key={entry.mode}>
          <TooltipTrigger
            render={
              <button
                type="button"
                role="radio"
                aria-checked={props.mode === entry.mode}
                aria-description={entry.hint}
                data-mode={entry.mode}
                onClick={() => props.onChange(entry.mode)}
                className={cn(
                  "inline-flex h-6 items-center gap-1 rounded-sm px-2 text-xs text-muted-foreground transition-colors [&_svg]:size-3.5",
                  props.mode === entry.mode
                    ? "bg-background text-foreground shadow-xs"
                    : "hover:text-foreground",
                )}
              />
            }
          >
            {entry.icon}
            <span>{entry.label}</span>
          </TooltipTrigger>
          <TooltipPopup>{entry.hint}</TooltipPopup>
        </Tooltip>
      ))}
    </div>
  );
}

function SaveStatus(props: {
  readonly status: "saved" | "saving" | "unsaved" | "failed";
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
  return (
    <span
      role="status"
      className="text-xs text-muted-foreground tabular-nums"
      data-work-docs-save-status={props.status}
    >
      {label}
    </span>
  );
}

/** Formatting toolbar composed from the engine's command parts, in Atum's chrome. */
function StudioToolbar(props: {
  readonly commands: DocxCommandStore | null;
  readonly dark: boolean;
}) {
  return (
    <DocxCommandProvider commands={props.commands}>
      <EditorToolbar
        colorMode={props.dark ? "dark" : "light"}
        className="shrink-0 border-b border-border/60 bg-background"
      >
        <EditorToolbar.Toolbar>
          <ToolbarGroup>
            <ToolbarCommand id="undo" />
            <ToolbarCommand id="redo" />
          </ToolbarGroup>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ToolbarCommand id="paragraphStyle" />
            <ToolbarCommand id="fontFamily" />
            <ToolbarCommand id="fontSize" />
          </ToolbarGroup>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ToolbarCommand id="bold" />
            <ToolbarCommand id="italic" />
            <ToolbarCommand id="underline" />
            <ToolbarCommand id="strikethrough" />
            <ToolbarCommand id="textColor" />
            <ToolbarCommand id="highlightColor" />
          </ToolbarGroup>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ToolbarCommand id="alignment" />
            <ToolbarCommand id="bulletList" />
            <ToolbarCommand id="numberedList" />
            <ToolbarCommand id="outdent" />
            <ToolbarCommand id="indent" />
          </ToolbarGroup>
          <ToolbarSeparator />
          <ToolbarGroup>
            <ToolbarCommand id="insertLink" />
            <ToolbarCommand id="insertImage" />
            <ToolbarCommand id="insertTable" />
          </ToolbarGroup>
        </EditorToolbar.Toolbar>
      </EditorToolbar>
    </DocxCommandProvider>
  );
}

function trackCommands(
  store: DocxCommandStore,
  onExecute: (commandId: string) => void,
): DocxCommandStore {
  return {
    getDescriptor: store.getDescriptor.bind(store),
    getState: store.getState.bind(store),
    subscribe: store.subscribe.bind(store),
    execute: ((id: string, args: unknown) => {
      onExecute(id);
      return store.execute(id as never, args as never);
    }) as unknown as DocxCommandStore["execute"],
  };
}

function ConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly body: string;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onCancel()}>
      <DialogPopup showCloseButton={false} data-work-docs-confirm="">
        <DialogHeader>
          <DialogTitle>{props.title}</DialogTitle>
          <DialogDescription>{props.body}</DialogDescription>
        </DialogHeader>
        <DialogFooter>
          <Button variant="outline" onClick={props.onCancel}>
            {props.cancelLabel}
          </Button>
          <Button onClick={props.onConfirm}>{props.confirmLabel}</Button>
        </DialogFooter>
      </DialogPopup>
    </Dialog>
  );
}

export default function WorkBetterOfficeDocsEditor(props: WorkBetterOfficeDocsEditorProps) {
  const copy = useWorkCoworkW3Copy();
  const { resolvedTheme } = useTheme();
  const refreshUrl = useAssetUrlRefresh(props.environmentId, props.resource);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const historyTransport = useWorkHistoryTransport();
  const latest = useRef({ refreshUrl, writeFile, props, historyTransport });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's callbacks to the long-lived file sync ports.
  useEffect(() => {
    latest.current = { refreshUrl, writeFile, props, historyTransport };
  });

  const workerRoot = useRef<Root | null>(null);
  const [draftKey] = useState(() =>
    props.threadRef
      ? getWorkEditorMountKey(props.threadRef, props.relativePath)
      : JSON.stringify([props.environmentId, props.cwd, props.relativePath]),
  );
  const [initial, setInitial] = useState<
    | { readonly status: "loading" }
    | {
        readonly status: "ready";
        readonly bytes: Uint8Array;
        readonly sha256: string;
        readonly draft?: DocsDraft;
      }
    | { readonly status: "failed" }
  >({ status: "loading" });
  const [api, setApi] = useState<DocxEditorRef | null>(null);
  const [mode, setMode] = useState<DocsStudioMode>(() => {
    const stored = selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      props.threadRef,
      props.relativePath,
    )?.mode;
    return stored === undefined ? "editing" : VIEW_TO_MODE[stored];
  });
  const [syncState, setSyncState] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflictSha256, setConflictSha256] = useState<string>();
  const [conflictByAssistant, setConflictByAssistant] = useState(false);
  const [review, setReview] = useState<ReviewState>({ pending: [], resolvedNotice: false });
  const [reviewIndex, setReviewIndex] = useState(0);
  const [confirm, setConfirm] = useState<"accept" | "reject" | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [liveUndoHint, setLiveUndoHint] = useState(false);
  // Toolbar parts run commands through this store, so formatting lands in the journal.
  const [trackedCommands, setTrackedCommands] = useState<DocxCommandStore | null>(null);

  const apiRef = useRef<DocxEditorRef | null>(null);
  const syncRef = useRef<ArtifactFileSync | null>(null);
  const modeRef = useRef(mode);
  const registrationRef = useRef<ReturnType<typeof attachWorkEditor> | null>(null);
  const reloadRegistrationRef = useRef<(() => void) | null>(null);
  const selectionRef = useRef<{ readonly label: string; readonly paraId: string } | null>(null);
  // Journal bookkeeping: the paragraphs as last saved, formatting applied since, and whether the
  // person changed anything since (live edits are the assistant's, not the person's).
  const baselineRef = useRef<DocsParagraphSnapshot[] | null>(null);
  const manualDirtyRef = useRef(false);
  const formatChangesRef = useRef<DocsFormatChange[]>([]);
  const carriedEntriesRef = useRef<ReturnType<typeof docsJournalEntries>>([]);
  const pendingJournalRef = useRef<{
    readonly snapshot: DocsParagraphSnapshot[];
    readonly format: DocsFormatChange[];
    readonly carried: ReturnType<typeof docsJournalEntries>;
  } | null>(null);
  // Document versions the studio itself produced (loads and live edits); not the person's edits.
  const ownVersionsRef = useRef(new Set<string>());
  const liveDepthRef = useRef(0);
  const reloadingRef = useRef(false);
  const versionsDuringLiveRef = useRef<string[]>([]);
  const refusedRef = useRef(false);
  const liveUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refuse = (reason: string) => {
    if (refusedRef.current) return;
    refusedRef.current = true;
    latest.current.props.onRefused(reason);
  };

  const readDisk = async (): Promise<Uint8Array> => {
    const url = await latest.current.refreshUrl();
    if (!url) throw new Error("The file is unavailable.");
    const response = await fetch(url, { cache: "no-store" });
    if (!response.ok) throw new Error("The file could not be loaded.");
    const bytes = new Uint8Array(await response.arrayBuffer());
    if (bytes.byteLength > OFFICE_PREVIEW_MAX_BYTES) throw new Error("The file is too large.");
    return bytes;
  };

  const markManualEdit = () => {
    manualDirtyRef.current = true;
    syncRef.current?.edited();
    setDirty(true);
    const current = latest.current.props;
    if (current.threadRef !== undefined) {
      useWorkFileViewStore
        .getState()
        .updateFileView(current.threadRef, current.relativePath, { dirty: true });
    }
    registrationRef.current?.refresh();
  };

  const recordFormat = useStableCallback((commandId: string) => {
    const property = DOCS_FORMAT_COMMAND_PROPERTIES[commandId];
    if (property === undefined) return;
    formatChangesRef.current.push({
      target: selectionRef.current?.paraId ?? latest.current.props.relativePath,
      property,
    });
  });

  const queueJournal = (entries: ReturnType<typeof docsJournalEntries>) => {
    const ref = latest.current.props.threadRef;
    if (ref !== undefined && entries.length > 0) queueWorkUserEdits(ref, entries);
  };

  const write = async (request: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    setSaving(true);
    const journal = pendingJournalRef.current;
    pendingJournalRef.current = null;
    let outcome: ArtifactWriteOutcome;
    try {
      const result = await run({
        environmentId: current.environmentId,
        input: {
          cwd: current.cwd,
          relativePath: current.relativePath,
          contents: bytesToBase64(request.bytes),
          encoding: "base64",
          expectedSha256: request.baseSha256,
          requestId: request.requestId,
          ...(current.threadRef === undefined ? {} : { threadId: current.threadRef.threadId }),
          ...(request.liveRequestIds.length > 0
            ? { liveRequestIds: [...request.liveRequestIds] }
            : {}),
        },
      });
      if (result._tag === "Success") {
        outcome =
          result.value.alreadyCommitted && result.value.resultSha256 !== undefined
            ? {
                status: "already_committed",
                resultSha256: result.value.resultSha256,
                currentSha256: result.value.currentSha256 ?? null,
              }
            : {
                status: "saved",
                ...(result.value.resultSha256 === undefined
                  ? {}
                  : { resultSha256: result.value.resultSha256 }),
              };
      } else if (isAtomCommandInterrupted(result)) {
        outcome = { status: "failed" };
      } else {
        outcome = isStaleWrite(squashAtomCommandFailure(result))
          ? { status: "stale" }
          : { status: "failed" };
      }
    } catch {
      outcome = { status: "failed" };
    } finally {
      setSaving(false);
    }
    if (journal !== null) {
      if (outcome.status === "saved" || outcome.status === "already_committed") {
        // The saved manual edit, as typed journal entries (plan 5.2).
        const entries = docsJournalEntries({
          path: current.relativePath,
          before: baselineRef.current ?? [],
          after: journal.snapshot,
          formatChanges: journal.format,
        });
        const all = [...journal.carried, ...entries];
        queueJournal(all.length > 0 ? all : [docsOpaqueEntry(current.relativePath)]);
        baselineRef.current = journal.snapshot;
      } else {
        // Not saved: describe it with the next save instead.
        formatChangesRef.current.unshift(...journal.format);
        carriedEntriesRef.current.unshift(...journal.carried);
        manualDirtyRef.current = true;
      }
    }
    return outcome;
  };

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Loads the file's bytes once per mount; later disk changes go through the sync controller.
  useEffect(() => {
    let cancelled = false;
    const closing = closingFiles.get(draftKey);
    void Promise.resolve(closing)
      .then(async (draft) => {
        if (cancelled) return;
        const bytes = draft?.bytes ?? (await readDisk());
        const sha256 = draft?.sha256 ?? (await sha256Hex(bytes));
        if (cancelled) return;
        setInitial({ status: "ready", bytes, sha256, ...(draft ? { draft } : {}) });
        const current = latest.current.props;
        if (current.threadRef !== undefined) {
          useWorkFileViewStore.getState().updateFileView(current.threadRef, current.relativePath, {
            mode: MODE_TO_VIEW[modeRef.current],
            baseSha256: sha256,
          });
          void extractDocumentTitleFromOoxmlBytes(current.relativePath, bytes).then((title) => {
            if (!cancelled && title !== null && current.threadRef !== undefined) {
              useWorkFileViewStore
                .getState()
                .setDocumentTitle(current.threadRef, current.relativePath, title);
            }
          });
        }
      })
      .catch(() => {
        if (!cancelled) setInitial({ status: "failed" });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The panel remounts the editor for another file.
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A file the studio cannot read goes to the backup editor, which shows the viewer if it cannot read it either.
  useEffect(() => {
    if (initial.status === "failed") refuse("load");
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refuse reads the latest props.
  }, [initial.status]);

  const reportSelection = async () => {
    const editor = apiRef.current;
    const current = latest.current.props;
    if (editor === null) return;
    const info = await editor.readSelectionInfo();
    if (info === null || info.paraId === null) {
      selectionRef.current = null;
      return;
    }
    const text = info.selectedText.length > 0 ? info.selectedText : info.paragraphText;
    const label = docsSelectionLabel(info.paraId, text);
    selectionRef.current = { label, paraId: info.paraId };
    if (current.threadRef !== undefined) {
      useWorkFileViewStore
        .getState()
        .updateFileView(current.threadRef, current.relativePath, { selection: label });
    }
  };

  const liveEdit = useStableCallback((event: WorkPanelBrokerLiveEditRequest) =>
    answerDocsLiveEdit(
      {
        api: () => (reloadingRef.current ? null : apiRef.current),
        sync: () => syncRef.current,
        relativePath: () => latest.current.props.relativePath,
        mode: () => modeRef.current,
        selection: () => selectionRef.current?.label,
        author: DOCS_ASSISTANT_AUTHOR,
        asLiveMutation: async (mutation) => {
          const editor = apiRef.current;
          if (event.selection !== undefined) await reportSelection();
          if (editor !== null && manualDirtyRef.current && baselineRef.current !== null) {
            // The person's unsaved edits so far stay theirs in the journal.
            const before = await readSnapshot(editor).catch(() => null);
            carriedEntriesRef.current.push(
              ...(before === null
                ? [docsOpaqueEntry(latest.current.props.relativePath)]
                : docsJournalEntries({
                    path: latest.current.props.relativePath,
                    before: baselineRef.current,
                    after: before,
                    formatChanges: formatChangesRef.current.splice(0),
                  })),
            );
            baselineRef.current = before;
            manualDirtyRef.current = false;
          }
          liveDepthRef.current += 1;
          versionsDuringLiveRef.current = [];
          let resultVersion: string | undefined;
          try {
            const result = await mutation();
            const value = result as { version?: unknown; snapshot?: { version?: unknown } };
            resultVersion =
              typeof value.version === "string"
                ? value.version
                : typeof value.snapshot?.version === "string"
                  ? value.snapshot.version
                  : undefined;
            if (
              resultVersion !== undefined &&
              !versionsDuringLiveRef.current.includes(resultVersion)
            ) {
              const recent = ownVersionsRef.current;
              recent.add(resultVersion);
              if (recent.size > 64) recent.delete(recent.values().next().value!);
            }
            return result;
          } finally {
            liveDepthRef.current -= 1;
            const seen = versionsDuringLiveRef.current;
            versionsDuringLiveRef.current = [];
            if (seen.some((version) => version !== resultVersion)) markManualEdit();
            if (editor !== null) {
              baselineRef.current = await readSnapshot(editor).catch(() => baselineRef.current);
            }
          }
        },
        onApplied: ({ undoable }) => {
          // executeLiveRequest has now advanced the version and recorded the live id.
          const sync = syncRef.current;
          if (!sync) return;
          setDirty(sync.dirty);
          registrationRef.current?.refresh();
          const current = latest.current.props;
          if (current.threadRef)
            useWorkFileViewStore
              .getState()
              .updateFileView(current.threadRef, current.relativePath, { dirty: sync.dirty });
          if (!undoable) return;
          setLiveUndoHint(true);
          if (liveUndoTimerRef.current !== null) clearTimeout(liveUndoTimerRef.current);
          liveUndoTimerRef.current = setTimeout(() => setLiveUndoHint(false), LIVE_UNDO_HINT_MS);
        },
      },
      event,
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the file sync controller and broker registration for the loaded document, and saves pending edits when the panel closes.
  useEffect(() => {
    if (initial.status !== "ready") return;
    let registration: ReturnType<typeof attachWorkEditor> | undefined;
    // Restore can arrive while the worker is still opening an external replacement.
    // Overlapping loads reject the first promise and incorrectly mark the file refused.
    let reload = Promise.resolve();
    const sync = new ArtifactFileSync(
      {
        serialize: async () => {
          const editor = apiRef.current;
          if (editor === null) return null;
          const buffer = await editor.save();
          if (buffer === null) return null;
          if (manualDirtyRef.current || carriedEntriesRef.current.length > 0) {
            pendingJournalRef.current = {
              snapshot: await readSnapshot(editor),
              format: formatChangesRef.current.splice(0),
              carried: carriedEntriesRef.current.splice(0),
            };
            manualDirtyRef.current = false;
          }
          return new Uint8Array(buffer);
        },
        load: (bytes) => {
          const editor = apiRef.current;
          if (editor === null) return;
          reloadingRef.current = true;
          selectionRef.current = null;
          liveDepthRef.current += 1;
          const pending = reload
            .then(async () => {
              await editor.loadDocumentBuffer(bytes);
              baselineRef.current = await readSnapshot(apiRef.current ?? editor);
              manualDirtyRef.current = false;
              formatChangesRef.current = [];
              carriedEntriesRef.current = [];
            })
            .catch(() => {
              if (reload === pending) refuse("reload");
            })
            .finally(() => {
              liveDepthRef.current -= 1;
              if (reload !== pending) return;
              reloadingRef.current = false;
              versionsDuringLiveRef.current = [];
              setDirty(syncRef.current?.dirty ?? false);
            });
          reload = pending;
        },
        write,
        readDisk,
        onStateChange: (next) => {
          setSyncState(next);
          setDirty(sync.dirty);
          setConflictSha256(sync.conflictDisk?.sha256);
          const current = latest.current.props;
          if (current.threadRef !== undefined) {
            useWorkFileViewStore
              .getState()
              .updateFileView(current.threadRef, current.relativePath, {
                dirty: sync.dirty,
                baseSha256: sync.baseSha256,
              });
          }
          registration?.refresh();
        },
        onAdopt: (event) => {
          const current = latest.current.props;
          if (event.cause === "disk" && current.threadRef !== undefined) {
            reportWorkEditorReloaded(current.threadRef, current.relativePath, event);
          }
        },
      },
      initial.sha256,
    );
    syncRef.current = sync;
    const current = latest.current.props;
    if (current.threadRef !== undefined) {
      const editor = {
        get dirty() {
          return sync.dirty;
        },
        get editorInstanceId() {
          return sync.editorInstanceId;
        },
        get editorVersion() {
          return sync.editorVersion;
        },
        flush: () => sync.flush(),
        lookupLiveRequest: (requestId: string) => sync.lookupLiveRequest(requestId),
        liveEdit,
      };
      registration = attachWorkEditor(current.threadRef, current.relativePath, editor);
      registrationRef.current = registration;
      reloadRegistrationRef.current = registerWorkEditorReload(
        current.threadRef,
        current.relativePath,
        sync,
      );
    }
    return () => {
      reloadRegistrationRef.current?.();
      reloadRegistrationRef.current = null;
      registration?.dispose();
      if (registrationRef.current === registration) registrationRef.current = null;
      const root = workerRoot.current;
      workerRoot.current = null;
      const editor = apiRef.current;
      const close = async (): Promise<DocsDraft | null> => {
        if (!editor) return initial.draft ?? null;
        await reload;
        await editor.flushPendingInput().catch(() => undefined);
        const result = await sync.flushForClose();
        if (result.status === "clean") return null;
        // A stale write must still present the same three-way choice on reopen.
        const buffer = await editor.save();
        if (!buffer) return null;
        const journal = [...carriedEntriesRef.current];
        if (manualDirtyRef.current) {
          const entries = docsJournalEntries({
            path: latest.current.props.relativePath,
            before: baselineRef.current ?? [],
            after: await readSnapshot(editor),
            formatChanges: formatChangesRef.current,
          });
          journal.push(
            ...(entries.length ? entries : [docsOpaqueEntry(latest.current.props.relativePath)]),
          );
        }
        return {
          bytes: new Uint8Array(buffer),
          sha256: sync.baseSha256,
          liveRequestIds: sync.pendingLiveRequestIds,
          journal,
        };
      };
      const closing = close()
        .catch(() => initial.draft ?? null)
        .finally(() => {
          syncRef.current = null;
          sync.dispose();
          root?.unmount();
        });
      closingFiles.set(draftKey, closing);
      void closing.then((draft) => {
        if (!draft && closingFiles.get(draftKey) === closing) closingFiles.delete(draftKey);
      });
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The ports read the latest props through refs.
  }, [initial]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Re-binds the broker and restore registrations in place when an atomic starter rename changes relativePath without reloading bytes.
  useEffect(() => {
    registrationRef.current?.rebind(props.relativePath);
    const sync = syncRef.current;
    if (sync === null || props.threadRef === undefined || reloadRegistrationRef.current === null) {
      return;
    }
    reloadRegistrationRef.current();
    reloadRegistrationRef.current = registerWorkEditorReload(
      props.threadRef,
      props.relativePath,
      sync,
    );
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- threadRef is fixed for the editor's mount.
  }, [props.relativePath]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Asks version history whether the newer file came from the assistant, to word the conflict choices.
  useEffect(() => {
    const sync = syncRef.current;
    const { props: current, historyTransport: transport } = latest.current;
    if (!syncState.conflict || sync === null || current.threadRef === undefined) {
      setConflictByAssistant(false);
      return;
    }
    let cancelled = false;
    setConflictByAssistant(false);
    const loadedSha256 = sync.baseSha256;
    void transport
      .list({
        environmentId: current.environmentId,
        threadId: current.threadRef.threadId,
        cwd: current.cwd,
        relativePath: props.relativePath,
      })
      .then((listing) => {
        if (!cancelled) {
          setConflictByAssistant(
            conflictSha256 === listing.currentSha256 &&
              replacementKind(loadedSha256, listing.currentSha256, listing.entries) === "assistant",
          );
        }
      })
      .catch(() => undefined);
    return () => {
      cancelled = true;
    };
  }, [syncState.conflict, conflictSha256, props.relativePath]);

  const seenRevision = useRef(props.revision);
  const seenRefreshRevision = useRef(props.refreshRevision);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A new file revision or explicit refresh asks the controller to compare the disk with what the editor holds.
  useEffect(() => {
    if (initial.status !== "ready") return;
    const sync = syncRef.current;
    if (!sync) return;
    if (
      seenRevision.current === props.revision &&
      seenRefreshRevision.current === props.refreshRevision
    ) {
      return;
    }
    seenRevision.current = props.revision;
    seenRefreshRevision.current = props.refreshRevision;
    void sync.diskChanged();
  }, [initial.status, props.revision, props.refreshRevision]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to the requested or restored page once the document has painted.
  useEffect(() => {
    if (api === null) return;
    const page = props.targetPage ?? props.initialPage;
    if (page === undefined || !Number.isFinite(page)) return;
    api.scrollToPage(Math.max(1, Math.trunc(page)));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A repeated work_open_file request for the same target navigates again.
  }, [api, props.targetPage, props.initialPage, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to and flashes the paragraph a work_open_file highlight names.
  useEffect(() => {
    const target = props.highlight;
    if (api === null || target === undefined || target.kind !== "text") return;
    let cancelled = false;
    void (async () => {
      const paraId =
        target.paragraphId ??
        (target.text === undefined
          ? undefined
          : (await api.findParagraphs(target.text, { limit: 1 }))[0]?.paraId);
      if (!cancelled && paraId !== undefined) {
        await api.scrollToParagraph(paraId, { highlight: { durationMs: 1_600 } });
      }
    })().catch(() => undefined);
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A repeated work_open_file request for the same target navigates again.
  }, [api, props.highlight, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the live-undo hint timer when the editor unmounts.
  useEffect(
    () => () => {
      if (liveUndoTimerRef.current !== null) clearTimeout(liveUndoTimerRef.current);
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the file view's mode in step so the tab reopens in the same mode.
  useLayoutEffect(() => {
    modeRef.current = mode;
    const current = latest.current.props;
    if (current.threadRef === undefined) return;
    useWorkFileViewStore
      .getState()
      .updateFileView(current.threadRef, current.relativePath, { mode: MODE_TO_VIEW[mode] });
  }, [mode]);

  const refreshReview = useStableCallback(async () => {
    const editor = apiRef.current;
    if (editor === null) return;
    const snapshot = await editor.getProposals();
    const pending = snapshot.proposals
      .filter((proposal) => proposal.state === "proposed")
      .map((proposal) => ({ id: proposal.id, paraId: proposal.paragraph.paraId }));
    setReview((previous) => ({
      pending,
      resolvedNotice:
        pending.length === 0 && (previous.pending.length > 0 || previous.resolvedNotice),
    }));
    setReviewIndex((index) => Math.min(index, Math.max(0, pending.length - 1)));
    setCommentCount(editor.getComments().length);
  });

  const onPluginEvent = useStableCallback((event: DocxPluginEvent) => {
    switch (event.type) {
      case "selection-settle":
        void reportSelection().catch(() => undefined);
        return;
      case "document-change":
        if (liveDepthRef.current > 0) {
          versionsDuringLiveRef.current.push(event.version);
        } else if (ownVersionsRef.current.has(event.version)) {
          ownVersionsRef.current.delete(event.version);
        } else {
          markManualEdit();
        }
        void refreshReview().catch(() => undefined);
        return;
      case "proposal-change":
        void refreshReview().catch(() => undefined);
        return;
      default:
        return;
    }
  });
  // One plugin instance for the editor's life: a new definition would restart it.
  const [plugins] = useState(() => [
    defineDocxPlugin<null>({
      id: "atum-work-awareness",
      createState: () => null,
      onEvent: (_context, event) => onPluginEvent(event),
    }),
  ]);

  const decide = async (ids: ReadonlyArray<string>, state: "accepted" | "rejected") => {
    const editor = apiRef.current;
    if (editor === null || ids.length === 0) return;
    const snapshot = await editor.getProposals();
    const decided = await editor.setProposalStates({
      expectVersion: snapshot.version,
      expectPreviewVersion: snapshot.previewVersion,
      changes: ids.map((id) => ({ id, state })),
    });
    if (decided.ok) {
      // Settles each decision into the document, as its preview showed it.
      await editor.withdrawProposals({
        expectVersion: decided.snapshot.version,
        expectPreviewVersion: decided.snapshot.previewVersion,
        ids: [...ids],
      });
    }
    await refreshReview();
  };

  const goToSuggestion = (index: number) => {
    const count = review.pending.length;
    if (count === 0) return;
    const next = ((index % count) + count) % count;
    setReviewIndex(next);
    const target = review.pending[next];
    if (target !== undefined) void apiRef.current?.scrollToParagraph(target.paraId);
  };

  const postComment = async () => {
    const editor = apiRef.current;
    const text = commentDraft?.trim();
    if (editor === null || !text) return;
    const info = await editor.readSelectionInfo();
    const paraId = info?.paraId ?? selectionRef.current?.paraId;
    if (paraId == null) return;
    const id = await editor.insertComment({
      paraId,
      text,
      author: "",
      ...(info !== null && info.selectedText.length > 0 ? { search: info.selectedText } : {}),
    });
    if (id !== null) {
      setCommentDraft(null);
      setCommentsOpen(true);
      setCommentCount(editor.getComments().length);
    }
  };

  const fileName = displayFileName(props.relativePath);
  if (initial.status !== "ready") {
    return <StudioLoading label={copy("work.cowork.w3.common.loadingNamedFile", fileName)} />;
  }

  const undoChord = shortcutChord("Z", isMacPlatform(navigator.platform) ? "Mac" : "other");
  const pendingCount = review.pending.length;
  const commentSummary =
    commentCount === 0
      ? copy("work.cowork.w3.docs.noCommentsEmpty")
      : commentCount === 1
        ? copy("work.cowork.w3.docs.commentsSingle")
        : copy("work.cowork.w3.docs.commentsCount", commentCount);
  const saveStatus = syncState.saveFailed
    ? "failed"
    : saving
      ? "saving"
      : dirty
        ? "unsaved"
        : "saved";
  let conflictOrNotice: ReactNode = null;
  if (syncState.conflict) {
    conflictOrNotice = (
      <WorkConflictResolver
        key={conflictSha256}
        relativePath={props.relativePath}
        fileName={fileName}
        byAssistant={conflictByAssistant}
        editor={{
          conflictDisk: () => syncRef.current?.conflictDisk ?? null,
          keepMine: () =>
            syncRef.current?.keepMine() ?? Promise.resolve({ status: "failed" as const }),
          reloadFromDisk: () => syncRef.current?.reloadFromDisk() ?? Promise.resolve(),
          serialize: async () => {
            const buffer = await apiRef.current?.save();
            return buffer ? new Uint8Array(buffer) : null;
          },
        }}
      />
    );
  }

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-work-docs-studio=""
      data-work-relative-path={props.relativePath}
      data-mode={mode}
      onKeyDownCapture={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey) return;
        const key = event.key.toLowerCase();
        if (key === "b") recordFormat("bold");
        else if (key === "i") recordFormat("italic");
        else if (key === "u") recordFormat("underline");
      }}
      onScrollCapture={() => {
        const editor = apiRef.current;
        if (!props.threadRef || editor === null) return;
        const page = editor.getCurrentPage();
        if (page > 0) {
          useWorkFileViewStore
            .getState()
            .updateFileView(props.threadRef, props.relativePath, { page });
        }
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-background px-3 py-1.5">
        <ModeSwitcher mode={mode} onChange={setMode} copy={copy} />
        <div className="ms-auto flex items-center gap-1.5">
          <SaveStatus
            status={saveStatus}
            onRetry={() => void syncRef.current?.flush()}
            copy={copy}
          />
          <Button
            size="xs"
            variant="ghost"
            disabled={mode === "viewing"}
            onClick={() => setCommentDraft((draft) => (draft === null ? "" : null))}
            data-work-docs-add-comment=""
          >
            <MessageSquarePlusIcon />
            {copy("work.cowork.w3.docs.addCommentAction")}
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant={commentsOpen ? "secondary" : "ghost"}
                  aria-pressed={commentsOpen}
                  aria-description={commentSummary}
                  onClick={() => setCommentsOpen((open) => !open)}
                  data-work-docs-comments-toggle=""
                />
              }
            >
              <MessageSquareIcon />
              {copy("work.cowork.w3.docs.commentsToggle")}
              {commentCount > 0 ? (
                <Badge variant="secondary" size="sm">
                  {commentCount}
                </Badge>
              ) : null}
            </TooltipTrigger>
            <TooltipPopup>{commentSummary}</TooltipPopup>
          </Tooltip>
        </div>
      </div>
      <StudioToolbar
        commands={mode === "viewing" ? null : trackedCommands}
        dark={resolvedTheme === "dark"}
      />
      {conflictOrNotice}
      {commentDraft !== null ? (
        <form
          className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/30 px-3 py-1.5"
          onSubmit={(event) => {
            event.preventDefault();
            void postComment();
          }}
          data-work-docs-comment-composer=""
        >
          <input
            autoFocus
            value={commentDraft}
            onChange={(event) => setCommentDraft(event.target.value)}
            placeholder={copy("work.cowork.w3.docs.commentPlaceholder")}
            aria-label={copy("work.cowork.w3.docs.addCommentAction")}
            className="h-7 min-w-0 flex-1 rounded-md border border-input bg-background px-2 text-xs outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
          <Button size="xs" type="submit" disabled={commentDraft.trim().length === 0}>
            {copy("work.cowork.w3.docs.postCommentAction")}
          </Button>
          <Button size="xs" variant="ghost" type="button" onClick={() => setCommentDraft(null)}>
            {copy("work.cowork.w3.common.cancelAction")}
          </Button>
        </form>
      ) : null}
      {pendingCount > 0 || review.resolvedNotice ? (
        <div
          role="region"
          aria-label={copy("work.cowork.w3.docs.reviewBarLabel")}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-info/20 bg-info/6 px-3 py-1.5 text-xs"
          data-work-docs-review-bar=""
        >
          <span className="font-medium">{copy("work.cowork.w3.docs.reviewBarLabel")}</span>
          {pendingCount > 0 ? (
            <>
              <Badge variant="info" data-work-docs-pending-count={pendingCount}>
                {pendingCount === 1
                  ? copy("work.cowork.w3.docs.pendingSuggestionsSingle")
                  : copy("work.cowork.w3.docs.pendingSuggestionsCount", pendingCount)}
              </Badge>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={copy("work.cowork.w3.docs.previousSuggestionAction")}
                onClick={() => goToSuggestion(reviewIndex - 1)}
              >
                <ChevronUpIcon />
              </Button>
              <Button
                size="icon-xs"
                variant="ghost"
                aria-label={copy("work.cowork.w3.docs.nextSuggestionAction")}
                onClick={() => goToSuggestion(reviewIndex + 1)}
              >
                <ChevronDownIcon />
              </Button>
              <div className="ms-auto flex items-center gap-1">
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const target = review.pending[reviewIndex];
                    if (target) void decide([target.id], "accepted");
                  }}
                  data-work-docs-accept=""
                >
                  <CheckIcon />
                  {copy("work.cowork.w3.docs.acceptAction")}
                </Button>
                <Button
                  size="xs"
                  variant="outline"
                  onClick={() => {
                    const target = review.pending[reviewIndex];
                    if (target) void decide([target.id], "rejected");
                  }}
                  data-work-docs-reject=""
                >
                  <XIcon />
                  {copy("work.cowork.w3.docs.rejectAction")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setConfirm("accept")}>
                  {copy("work.cowork.w3.docs.acceptAllAction")}
                </Button>
                <Button size="xs" variant="ghost" onClick={() => setConfirm("reject")}>
                  {copy("work.cowork.w3.docs.rejectAllAction")}
                </Button>
              </div>
            </>
          ) : (
            <span className="text-muted-foreground" role="status">
              {copy("work.cowork.w3.docs.allSuggestionsResolved")}
            </span>
          )}
        </div>
      ) : null}
      {liveUndoHint ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
          data-work-docs-live-undo-hint=""
        >
          <InfoIcon className="size-3.5" />
          {copy("work.cowork.w3.common.liveUndoHint", undoChord)}
        </div>
      ) : null}
      <WorkerHost rootRef={workerRoot} onError={() => refuse("render")}>
        <DocxEditor
          className="min-h-0 flex-1"
          documentBuffer={initial.bytes}
          fileName={fileName}
          mode={mode}
          onModeChange={setMode}
          colorMode={resolvedTheme === "dark" ? "dark" : "light"}
          toolbar={null}
          showFileOpen={false}
          showHelpMenu={false}
          downloadOnSave={false}
          onSaveRequest={() => {
            void syncRef.current?.flush();
            return false;
          }}
          measurementFontProvider={MEASUREMENT_FONTS}
          allowHostProposals
          showHostProposalsInSidebar
          commentsSidebarOpen={commentsOpen}
          onCommentsSidebarOpenChange={setCommentsOpen}
          plugins={plugins}
          onReady={(ready) => {
            if (apiRef.current === null && initial.draft && syncRef.current) {
              closingFiles.delete(draftKey);
              carriedEntriesRef.current = initial.draft.journal;
              syncRef.current.resumeDraft(initial.draft.liveRequestIds);
              setDirty(true);
              registrationRef.current?.refresh();
              void syncRef.current.diskChanged();
            }
            apiRef.current = ready;
            setApi(ready);
            setTrackedCommands(trackCommands(ready.commands, recordFormat));
            void readSnapshot(ready)
              .then((snapshot) => {
                baselineRef.current ??= snapshot;
              })
              .catch(() => undefined);
            void refreshReview().catch(() => undefined);
          }}
          onError={(_error, info) => {
            // Recoverable reports are the engine replacing its own worker; anything else refuses.
            if (info?.recoverable === true) return;
            const sync = syncRef.current;
            if (sync === null || !sync.dirty) {
              refuse("engine");
              return;
            }
            void sync
              .flush()
              .catch(() => undefined)
              .then((result) => {
                if (result?.status === "clean") refuse("engine");
              });
          }}
        />
      </WorkerHost>
      <ConfirmDialog
        open={confirm !== null}
        title={
          confirm === "reject"
            ? copy("work.cowork.w3.docs.rejectAllConfirmTitle")
            : copy("work.cowork.w3.docs.acceptAllConfirmTitle")
        }
        body={
          confirm === "reject"
            ? copy("work.cowork.w3.docs.rejectAllConfirmBody", pendingCount)
            : copy("work.cowork.w3.docs.acceptAllConfirmBody", pendingCount)
        }
        confirmLabel={
          confirm === "reject"
            ? copy("work.cowork.w3.docs.rejectAllAction")
            : copy("work.cowork.w3.docs.acceptAllAction")
        }
        cancelLabel={copy("work.cowork.w3.common.cancelAction")}
        onCancel={() => setConfirm(null)}
        onConfirm={() => {
          const decision = confirm === "reject" ? "rejected" : "accepted";
          setConfirm(null);
          void decide(
            review.pending.map((entry) => entry.id),
            decision,
          );
        }}
      />
    </div>
  );
}
