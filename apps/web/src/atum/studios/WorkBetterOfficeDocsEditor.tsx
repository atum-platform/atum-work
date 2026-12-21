/**
 * Docs studio editor: BetterOffice's Word editor (Apache-2.0, unmodified) wired to
 * `useWorkStudioSession`, selection-settle and typed journal entries (5.2), and bound live edits
 * (5.5). An error the engine cannot recover from hands the file to the read-only viewer.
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
import type { WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronDownIcon,
  ChevronUpIcon,
  EyeIcon,
  MessageSquareIcon,
  MessageSquarePlusIcon,
  PenLineIcon,
  PencilIcon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { wordFonts } from "~/components/files/office/fonts";
import { useStableCallback } from "~/hooks/useStableCallback";
import { useTheme } from "~/hooks/useTheme";
import { cn, isMacPlatform } from "~/lib/utils";

import { extractDocumentTitleFromOoxmlBytes } from "../documentTitle";
import { useWorkCoworkW3Copy, shortcutChord, type WorkCoworkW3Copy } from "../workCoworkW3Copy";
import { selectWorkFileViewState, useWorkFileViewStore } from "../workPanel";
import {
  DOCS_FORMAT_COMMAND_PROPERTIES,
  docsJournalEntries,
  docsOpaqueEntry,
  type DocsFormatChange,
  type DocsParagraphSnapshot,
} from "./docsJournal.logic";
import { answerDocsLiveEdit, type DocsStudioMode } from "./docsLiveEdits";
import {
  StudioConfirmDialog,
  StudioConflictBanner,
  StudioLiveUndoHint,
  StudioLoading,
  StudioSaveStatus,
  StudioWorkerHost,
  type WorkOfficeStudioBaseProps,
} from "./WorkOfficeStudioShell";
import { useBindWorkStudioHandlers, useWorkStudioSession } from "./useWorkStudioSession";

// No font request may leave the machine: every face comes from the bundled packs (plan 6.4, BO-3).
configureFontCdn({ baseUrl: false });
const MEASUREMENT_FONTS = wordFonts();

/** Author recorded on the assistant's suggestions (tracked changes in the saved file). */
export const DOCS_ASSISTANT_AUTHOR = "Atum Assistant";
const SELECTION_TEXT_CHARS = 200;

const MODE_TO_VIEW = { editing: "edit", suggesting: "suggest", viewing: "view" } as const;
const VIEW_TO_MODE = { edit: "editing", suggest: "suggesting", view: "viewing" } as const;

export interface WorkDocxEditorProps extends WorkOfficeStudioBaseProps {
  readonly initialPage?: number | undefined;
  readonly targetPage?: number | undefined;
}

export interface WorkBetterOfficeDocsEditorProps extends WorkDocxEditorProps {
  /** The editor could not open or keep this file; the studio falls back to the read-only viewer. */
  readonly onRefused: (reason: string) => void;
}

type DocsJournalEntry = ReturnType<typeof docsJournalEntries>[number];

interface ReviewState {
  readonly pending: ReadonlyArray<{ readonly id: string; readonly paraId: string }>;
  readonly resolvedNotice: boolean;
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

export default function WorkBetterOfficeDocsEditor(props: WorkBetterOfficeDocsEditorProps) {
  const copy = useWorkCoworkW3Copy();
  const { resolvedTheme } = useTheme();
  const latestProps = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps latest props readable inside long-lived editor callbacks.
  useEffect(() => {
    latestProps.current = props;
  });

  const session = useWorkStudioSession<DocxEditorRef, DocsJournalEntry>({
    kind: "docs",
    props,
  });

  const [mode, setMode] = useState<DocsStudioMode>(() => {
    const stored = selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      props.threadRef,
      props.relativePath,
    )?.mode;
    return stored === undefined ? "editing" : VIEW_TO_MODE[stored];
  });
  const [review, setReview] = useState<ReviewState>({ pending: [], resolvedNotice: false });
  const [reviewIndex, setReviewIndex] = useState(0);
  const [confirm, setConfirm] = useState<"accept" | "reject" | null>(null);
  const [commentsOpen, setCommentsOpen] = useState(false);
  const [commentCount, setCommentCount] = useState(0);
  const [commentDraft, setCommentDraft] = useState<string | null>(null);
  const [trackedCommands, setTrackedCommands] = useState<DocxCommandStore | null>(null);

  const modeRef = useRef(mode);
  const selectionRef = useRef<{ readonly label: string; readonly paraId: string } | null>(null);
  const baselineRef = useRef<DocsParagraphSnapshot[] | null>(null);
  const formatChangesRef = useRef<DocsFormatChange[]>([]);
  const carriedEntriesRef = useRef<DocsJournalEntry[]>([]);
  const pendingJournalRef = useRef<{
    readonly snapshot: DocsParagraphSnapshot[];
    readonly format: DocsFormatChange[];
    readonly carried: DocsJournalEntry[];
  } | null>(null);

  const reportSelection = async () => {
    const editor = session.getApi();
    const current = latestProps.current;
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
        api: () => (session.isReloading() ? null : session.getApi()),
        sync: () => session.getSync(),
        relativePath: () => latestProps.current.relativePath,
        mode: () => modeRef.current,
        selection: () => selectionRef.current?.label,
        author: DOCS_ASSISTANT_AUTHOR,
        asLiveMutation: async (mutation) => {
          const editor = session.getApi();
          if (event.selection !== undefined) await reportSelection();
          if (editor !== null && session.isManualDirty() && baselineRef.current !== null) {
            const before = await readSnapshot(editor).catch(() => null);
            carriedEntriesRef.current.push(
              ...(before === null
                ? [docsOpaqueEntry(latestProps.current.relativePath)]
                : docsJournalEntries({
                    path: latestProps.current.relativePath,
                    before: baselineRef.current,
                    after: before,
                    formatChanges: formatChangesRef.current.splice(0),
                  })),
            );
            baselineRef.current = before;
            session.setManualDirty(false);
          }
          return await session.runLiveMutation(mutation, {
            extractVersion: (result) => {
              const value = result as { version?: unknown; snapshot?: { version?: unknown } };
              return typeof value.version === "string"
                ? value.version
                : typeof value.snapshot?.version === "string"
                  ? value.snapshot.version
                  : undefined;
            },
            afterMutation: async () => {
              if (editor !== null) {
                baselineRef.current = await readSnapshot(editor).catch(() => baselineRef.current);
              }
            },
          });
        },
        onApplied: session.handleLiveApplied,
      },
      event,
    ),
  );

  useBindWorkStudioHandlers(session, {
    onInitialLoaded: ({ bytes, isCancelled }) => {
      const current = latestProps.current;
      if (current.threadRef === undefined) return;
      useWorkFileViewStore.getState().updateFileView(current.threadRef, current.relativePath, {
        mode: MODE_TO_VIEW[modeRef.current],
      });
      void extractDocumentTitleFromOoxmlBytes(current.relativePath, bytes).then((title) => {
        if (!isCancelled() && title !== null && current.threadRef !== undefined) {
          useWorkFileViewStore
            .getState()
            .setDocumentTitle(current.threadRef, current.relativePath, title);
        }
      });
    },
    serialize: async () => {
      const editor = session.getApi();
      if (editor === null) return null;
      const buffer = await editor.save();
      if (buffer === null) return null;
      if (session.isManualDirty() || carriedEntriesRef.current.length > 0) {
        pendingJournalRef.current = {
          snapshot: await readSnapshot(editor),
          format: formatChangesRef.current.splice(0),
          carried: carriedEntriesRef.current.splice(0),
        };
        session.setManualDirty(false);
      }
      return new Uint8Array(buffer);
    },
    serializeForConflict: async () => {
      const buffer = await session.getApi()?.save();
      return buffer ? new Uint8Array(buffer) : null;
    },
    beforeWrite: () => {
      const journal = pendingJournalRef.current;
      pendingJournalRef.current = null;
      return journal;
    },
    afterWrite: (outcome, token) => {
      const journal = token as typeof pendingJournalRef.current;
      if (journal === null) return;
      const current = latestProps.current;
      if (outcome.status === "saved" || outcome.status === "already_committed") {
        const entries = docsJournalEntries({
          path: current.relativePath,
          before: baselineRef.current ?? [],
          after: journal.snapshot,
          formatChanges: journal.format,
        });
        const all = [...journal.carried, ...entries];
        session.queueJournal(all.length > 0 ? all : [docsOpaqueEntry(current.relativePath)]);
        baselineRef.current = journal.snapshot;
      } else {
        formatChangesRef.current.unshift(...journal.format);
        carriedEntriesRef.current.unshift(...journal.carried);
        session.setManualDirty(true);
      }
    },
    reloadMode: {
      kind: "async",
      canReload: () => session.getApi() !== null,
      onBeforeStart: () => {
        selectionRef.current = null;
      },
      apply: async (bytes) => {
        const editor = session.getApi();
        if (editor === null) return;
        await editor.loadDocumentBuffer(bytes);
        baselineRef.current = await readSnapshot(session.getApi() ?? editor);
        session.setManualDirty(false);
        formatChangesRef.current = [];
        carriedEntriesRef.current = [];
      },
    },
    liveEdit,
    waitBeforeCloseFlush: (editor) => editor.flushPendingInput().catch(() => undefined),
    buildCloseDraft: async (editor, sync) => {
      const buffer = await editor.save();
      if (!buffer) return null;
      const journal = [...carriedEntriesRef.current];
      if (session.isManualDirty()) {
        const entries = docsJournalEntries({
          path: latestProps.current.relativePath,
          before: baselineRef.current ?? [],
          after: await readSnapshot(editor),
          formatChanges: formatChangesRef.current,
        });
        journal.push(
          ...(entries.length ? entries : [docsOpaqueEntry(latestProps.current.relativePath)]),
        );
      }
      return {
        bytes: new Uint8Array(buffer),
        sha256: sync.baseSha256,
        liveRequestIds: sync.pendingLiveRequestIds,
        journal,
      };
    },
  });

  const recordFormat = useStableCallback((commandId: string) => {
    const property = DOCS_FORMAT_COMMAND_PROPERTIES[commandId];
    if (property === undefined) return;
    formatChangesRef.current.push({
      target: selectionRef.current?.paraId ?? latestProps.current.relativePath,
      property,
    });
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to the requested or restored page once the document has painted.
  useEffect(() => {
    if (session.api === null) return;
    const page = props.targetPage ?? props.initialPage;
    if (page === undefined || !Number.isFinite(page)) return;
    session.api.scrollToPage(Math.max(1, Math.trunc(page)));
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- A repeated work_open_file request for the same target navigates again.
  }, [session.api, props.targetPage, props.initialPage, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to and flashes the paragraph a work_open_file highlight names.
  useEffect(() => {
    const target = props.highlight;
    const api = session.api;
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
  }, [session.api, props.highlight, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the file view's mode in step so the tab reopens in the same mode.
  useLayoutEffect(() => {
    modeRef.current = mode;
    session.updateView({ mode: MODE_TO_VIEW[mode] });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- updateView reads latest props.
  }, [mode]);

  const refreshReview = useStableCallback(async () => {
    const editor = session.getApi();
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
        session.handleDocumentVersion(event.version);
        void refreshReview().catch(() => undefined);
        return;
      case "proposal-change":
        void refreshReview().catch(() => undefined);
        return;
      default:
        return;
    }
  });
  const [plugins] = useState(() => [
    defineDocxPlugin<null>({
      id: "atum-work-awareness",
      createState: () => null,
      onEvent: (_context, event) => onPluginEvent(event),
    }),
  ]);

  const decide = async (ids: ReadonlyArray<string>, state: "accepted" | "rejected") => {
    const editor = session.getApi();
    if (editor === null || ids.length === 0) return;
    const snapshot = await editor.getProposals();
    const decided = await editor.setProposalStates({
      expectVersion: snapshot.version,
      expectPreviewVersion: snapshot.previewVersion,
      changes: ids.map((id) => ({ id, state })),
    });
    if (decided.ok) {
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
    if (target !== undefined) void session.getApi()?.scrollToParagraph(target.paraId);
  };

  const postComment = async () => {
    const editor = session.getApi();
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

  if (session.initial.status !== "ready") {
    return (
      <StudioLoading
        kind="docs"
        label={copy("work.cowork.w3.common.loadingNamedFile", session.fileName)}
      />
    );
  }

  const undoChord = shortcutChord("Z", isMacPlatform(navigator.platform) ? "Mac" : "other");
  const pendingCount = review.pending.length;
  const commentSummary =
    commentCount === 0
      ? copy("work.cowork.w3.docs.noCommentsEmpty")
      : commentCount === 1
        ? copy("work.cowork.w3.docs.commentsSingle")
        : copy("work.cowork.w3.docs.commentsCount", commentCount);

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
        const editor = session.getApi();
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
          <StudioSaveStatus
            kind="docs"
            status={session.saveStatus}
            onRetry={session.flushSync}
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
      <StudioConflictBanner
        relativePath={props.relativePath}
        fileName={session.fileName}
        {...session.conflict}
      />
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
      {session.liveUndoHint ? (
        <StudioLiveUndoHint kind="docs" undoChord={undoChord} copy={copy} />
      ) : null}
      <StudioWorkerHost rootRef={session.workerRoot} onError={() => session.refuse("render")}>
        <DocxEditor
          className="min-h-0 flex-1"
          documentBuffer={session.initial.bytes}
          fileName={session.fileName}
          mode={mode}
          onModeChange={setMode}
          colorMode={resolvedTheme === "dark" ? "dark" : "light"}
          toolbar={null}
          showFileOpen={false}
          showHelpMenu={false}
          downloadOnSave={false}
          onSaveRequest={() => {
            session.flushSync();
            return false;
          }}
          measurementFontProvider={MEASUREMENT_FONTS}
          allowHostProposals
          showHostProposalsInSidebar
          commentsSidebarOpen={commentsOpen}
          onCommentsSidebarOpenChange={setCommentsOpen}
          plugins={plugins}
          onReady={(ready) => {
            if (session.getApi() === null && session.initial.status === "ready") {
              session.resumeDraftOnReady(session.initial.draft, (journal) => {
                carriedEntriesRef.current = [...journal];
              });
            }
            session.setReadyApi(ready);
            setTrackedCommands(trackCommands(ready.commands, recordFormat));
            void readSnapshot(ready)
              .then((snapshot) => {
                baselineRef.current ??= snapshot;
              })
              .catch(() => undefined);
            void refreshReview().catch(() => undefined);
          }}
          onError={(_error, info) => {
            if (info?.recoverable === true) return;
            session.handleEngineRecoveryError(true);
          }}
        />
      </StudioWorkerHost>
      <StudioConfirmDialog
        open={confirm !== null}
        popupDataAttr={{ "data-work-docs-confirm": "" }}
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
