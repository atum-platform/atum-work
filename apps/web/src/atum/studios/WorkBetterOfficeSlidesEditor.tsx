/**
 * Slides studio editor: BetterOffice's presentation editor (Apache-2.0, unmodified) wired to
 * `useWorkStudioSession`, awareness and typed journal entries (5.2), and bound live edits (5.5).
 * An error the engine cannot recover from hands the file to the read-only viewer (`onRefused`).
 */
import { configureFontCdn } from "@betteroffice/fonts";
import {
  EditorToolbar,
  PptxCommandProvider,
  PptxEditor,
  ToolbarCommand,
  ToolbarGroup,
  ToolbarSeparator,
  definePptxPlugin,
  type PptxAsyncEditorAccess,
  type PptxAsyncEditorApi,
  type PptxCommandStore,
  type PptxPluginContext,
  type PptxPluginEvent,
  type PptxPluginGeometry,
  type PptxPluginSelection,
} from "@betteroffice/pptx-react";
import type { WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import {
  CheckIcon,
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  LockIcon,
  MessageSquareTextIcon,
  PlayIcon,
  PresentationIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";

import { useWorkCoworkLocale } from "../workCoworkW2bCopy";
import { formatWorkCoworkW3Copy, shortcutChord, type WorkCoworkW3Copy } from "../workCoworkW3Copy";
import {
  selectWorkFileViewState,
  usePresentationSlideStore,
  useWorkFileViewStore,
} from "../workPanel";
import { slidesEngineTranslations } from "./slidesI18n";
import {
  slidesJournalEntries,
  slidesOpaqueEntry,
  slidesOutline,
  slidesSelectionLabel,
  type SlidesOutline,
} from "./slidesJournal.logic";
import {
  answerSlidesLiveEdit,
  type SlidesLiveEditorApi,
  type SlidesSelectedTarget,
} from "./slidesLiveEdits";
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
import { isWorkSlidesCanvasEditingEnabled } from "./workStudioFlag";

// No font request may leave the machine: deck fonts come from the bundled packs only.
configureFontCdn({ baseUrl: false });

/** Who proposals are staged as (BetterOffice shows it on each proposal). */
export const SLIDES_ASSISTANT_ID = "Atum Assistant";
const HIGHLIGHT_MS = 1_600;
const OUTLINE_REFRESH_MS = 300;
const NO_FONTS: never[] = [];

export interface WorkSlidesEditorProps extends WorkOfficeStudioBaseProps {
  /** 1-based slide a `work_open_file` request shows. */
  readonly targetSlide?: number | undefined;
  /** The editor could not open or keep this file; the studio hands it to the viewer. */
  readonly onRefused: (reason: string) => void;
}

type SlidesJournalEntry = ReturnType<typeof slidesJournalEntries>[number];

function cursorKey(file: WorkSlidesEditorProps) {
  return (
    "work.slidesStudio.cursor:" +
    JSON.stringify([file.environmentId, file.threadRef?.threadId ?? file.cwd, file.relativePath])
  );
}

interface PendingProposal {
  readonly id: string;
  readonly requestId: string;
  readonly slide: number;
  readonly count: number;
}

interface TrackedSelection extends SlidesSelectedTarget {
  readonly label: string;
  readonly name?: string | undefined;
}

function createOverlayStore() {
  let flash: { readonly slideId: string; readonly shapeId: string } | null = null;
  const listeners = new Set<() => void>();
  return {
    get: () => flash,
    set(next: typeof flash) {
      flash = next;
      for (const listener of listeners) listener();
    },
    subscribe(listener: () => void) {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}
type OverlayStore = ReturnType<typeof createOverlayStore>;

function FlashOverlay(props: {
  readonly store: OverlayStore;
  readonly geometry: PptxPluginGeometry;
}) {
  const flash = useSyncExternalStore(props.store.subscribe, props.store.get, props.store.get);
  const rect =
    flash === null || flash.slideId !== props.geometry.layout.slideId
      ? null
      : props.geometry.getShapeRect(flash.shapeId);
  return rect === null ? null : (
    <div
      aria-hidden
      data-work-slides-highlight=""
      className="pointer-events-none absolute rounded-xs bg-info/15 ring-2 ring-info"
      style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
    />
  );
}

function createAwarenessPlugin(handlers: {
  readonly store: OverlayStore;
  readonly onContext: (context: PptxPluginContext<null>) => void;
  readonly onEvent: (context: PptxPluginContext<null>, event: PptxPluginEvent) => void;
}) {
  return definePptxPlugin<null>({
    id: "atum-work-awareness",
    createState: () => null,
    initialize: handlers.onContext,
    onEvent: handlers.onEvent,
    overlay: ({ geometry }) => <FlashOverlay store={handlers.store} geometry={geometry} />,
  });
}

export default function WorkBetterOfficeSlidesEditor(props: WorkSlidesEditorProps) {
  const locale = useWorkCoworkLocale();
  const copy: WorkCoworkW3Copy = (key, ...args) => formatWorkCoworkW3Copy(key, locale, ...args);
  const translations = slidesEngineTranslations(locale);
  const latestProps = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps latest props readable inside long-lived editor callbacks.
  useEffect(() => {
    latestProps.current = props;
  });

  const session = useWorkStudioSession<PptxAsyncEditorApi, SlidesJournalEntry>({
    kind: "slides",
    props,
    requireApiForRevisionCheck: true,
  });

  const [savedView] = useState(() =>
    selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      props.threadRef,
      props.relativePath,
    ),
  );
  const [deck, setDeck] = useState<Uint8Array | null>(null);
  const [readOnly, setReadOnly] = useState(() => savedView?.mode === "view");
  const [selection, setSelection] = useState<TrackedSelection | null>(null);
  const [slide, setSlide] = useState<{ readonly current: number; readonly count: number }>({
    current: savedView?.slide ?? 1,
    count: savedView?.slideCount ?? 1,
  });
  const [proposals, setProposals] = useState<ReadonlyArray<PendingProposal>>([]);
  const decidingRef = useRef<Promise<void> | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [commands, setCommands] = useState<PptxCommandStore | null>(null);
  const [notesHidden, setNotesHidden] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<number | null>(null);
  const [canvasEditing] = useState(isWorkSlidesCanvasEditingEnabled);
  const canvasPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const accessRef = useRef<PptxAsyncEditorAccess | null>(null);
  const readOnlyRef = useRef(readOnly);
  const contextRef = useRef<PptxPluginContext<null> | null>(null);
  const [overlay] = useState(createOverlayStore);
  const selectionRef = useRef<TrackedSelection | null>(null);
  const rawSelectionRef = useRef<PptxPluginSelection>(null);
  const restoredRef = useRef(false);
  const proposalsRef = useRef<ReadonlyArray<PendingProposal>>([]);
  const outlineRef = useRef<SlidesOutline>([]);
  const baselineRef = useRef<SlidesOutline | null>(null);
  const carriedEntriesRef = useRef<SlidesJournalEntry[]>([]);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const readOutline = async (editor: PptxAsyncEditorApi): Promise<SlidesOutline | null> => {
    const result = await editor.readContent();
    if (!result.ok || session.getApi() !== editor) return null;
    const outline = slidesOutline(result.slides);
    outlineRef.current = outline;
    return outline;
  };

  const describeSelection = (raw: PptxPluginSelection): TrackedSelection | null => {
    if (raw === null) return null;
    const shapeId = raw.target.kind === "slide" ? undefined : raw.target.shapeId;
    const shape =
      shapeId === undefined
        ? undefined
        : outlineRef.current
            .find((entry) => entry.slideId === raw.slideId)
            ?.shapes.find((entry) => entry.shapeId === shapeId);
    return {
      slideId: raw.slideId,
      slide: raw.slide,
      shapeId,
      name: shape?.name,
      label: slidesSelectionLabel(raw.slide, shape),
    };
  };

  const reportSlide = (current: number) => {
    const count = Math.max(outlineRef.current.length, 1);
    setSlide({ current, count });
    if (!restoredRef.current) return;
    session.updateView({ slide: Math.min(current, count), slideCount: count });
    const ref = latestProps.current.threadRef;
    if (ref !== undefined) {
      usePresentationSlideStore
        .getState()
        .setPresentationSlide(ref, latestProps.current.relativePath, current, count);
    }
  };

  const reportSelection = (raw: PptxPluginSelection) => {
    rawSelectionRef.current = raw;
    const tracked = describeSelection(raw);
    selectionRef.current = tracked;
    if (!restoredRef.current) return;
    setSelection(tracked);
    session.updateView({ selection: tracked?.label ?? "" });
    if (tracked !== null) reportSlide(tracked.slide);
    try {
      const key = cursorKey(latestProps.current);
      if (tracked?.shapeId === undefined) localStorage.removeItem(key);
      else
        localStorage.setItem(
          key,
          JSON.stringify({ slide: tracked.slide, shapeId: tracked.shapeId }),
        );
    } catch {
      // Restricted storage still permits in-window restoration.
    }
  };

  const scheduleOutlineRefresh = () => {
    if (outlineTimerRef.current !== null) clearTimeout(outlineTimerRef.current);
    outlineTimerRef.current = setTimeout(() => {
      const editor = session.getApi();
      if (editor === null || session.isReloading()) return;
      void readOutline(editor)
        .then((outline) => {
          if (outline === null) return;
          setSlide((previous) => ({ ...previous, count: Math.max(outline.length, 1) }));
          reportSelection(rawSelectionRef.current);
        })
        .catch(() => undefined);
    }, OUTLINE_REFRESH_MS);
  };

  const captureManualEdits = async (editor: PptxAsyncEditorApi) => {
    if (!session.isManualDirty()) return;
    session.setManualDirty(false);
    const outline = await readOutline(editor);
    const path = latestProps.current.relativePath;
    if (outline === null) {
      carriedEntriesRef.current.push(slidesOpaqueEntry(path));
      return;
    }
    const entries =
      baselineRef.current === null
        ? []
        : slidesJournalEntries({ path, before: baselineRef.current, after: outline });
    carriedEntriesRef.current.push(...(entries.length > 0 ? entries : [slidesOpaqueEntry(path)]));
    baselineRef.current = outline;
  };

  const asAssistantChange = async <T,>(mutation: () => Promise<T>): Promise<T> => {
    const editor = session.getApi();
    if (editor !== null) await captureManualEdits(editor);
    return await session.runLiveMutation(mutation, {
      afterMutation: async () => {
        if (editor !== null && session.getApi() === editor) {
          const after = await readOutline(editor).catch(() => null);
          if (after !== null) baselineRef.current = after;
        }
        scheduleOutlineRefresh();
      },
    });
  };

  const withContext = async <T,>(
    action: (context: PptxPluginContext<null>) => Promise<T>,
  ): Promise<T | null> => {
    const context = contextRef.current;
    if (context === null) return null;
    let answer: T | null = null;
    await context.run(async (fresh) => {
      contextRef.current = fresh;
      answer = await action(fresh);
    });
    return answer;
  };

  const navigate = async (target: {
    readonly slideId: string;
    readonly shapeId?: string | undefined;
    readonly highlight: boolean;
  }): Promise<boolean> => {
    const result = await withContext((context) =>
      target.shapeId === undefined
        ? context.navigation.goToSlide(
            { slideId: target.slideId },
            { expectVersion: context.snapshot.version },
          )
        : context.navigation.selectShape(
            { slideId: target.slideId, shapeId: target.shapeId },
            { expectVersion: context.snapshot.version },
          ),
    );
    if (result === null || !result.ok) return false;
    if (target.highlight && target.shapeId !== undefined) {
      overlay.set({ slideId: target.slideId, shapeId: target.shapeId });
      if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
      flashTimerRef.current = setTimeout(() => overlay.set(null), HIGHLIGHT_MS);
    }
    return true;
  };

  const goToNumber = (number: number) => {
    const target = outlineRef.current[number - 1];
    if (target === undefined) return Promise.resolve(false);
    return navigate({ slideId: target.slideId, highlight: false });
  };

  const restoreView = async () => {
    const current = latestProps.current;
    const saved = selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      current.threadRef,
      current.relativePath,
    );
    let cursor: { slide?: number; shapeId?: string } | null = null;
    const fromLabel = saved?.selection
      ? /\(([^()]+)\)(?::|$)/u.exec(saved.selection)?.[1]
      : undefined;
    if (fromLabel !== undefined) cursor = { shapeId: fromLabel };
    else {
      try {
        cursor = JSON.parse(localStorage.getItem(cursorKey(current)) ?? "null") as typeof cursor;
      } catch {
        cursor = null;
      }
    }
    const owner =
      cursor?.shapeId === undefined
        ? undefined
        : outlineRef.current.find((entry) =>
            entry.shapes.some((shape) => shape.shapeId === cursor.shapeId),
          );
    if (owner !== undefined && cursor?.shapeId !== undefined) {
      await navigate({ slideId: owner.slideId, shapeId: cursor.shapeId, highlight: false });
    } else if (saved?.slide !== undefined && saved.slide > 1) {
      await goToNumber(saved.slide);
    }
    restoredRef.current = true;
    reportSelection(contextRef.current?.snapshot.selection ?? rawSelectionRef.current);
    reportSlide(contextRef.current?.snapshot.layout?.slide ?? slide.current);
  };

  const navigationRequest = async () => {
    const { highlight, targetSlide } = latestProps.current;
    const outline = outlineRef.current;
    if (highlight?.kind === "slideShape") {
      const owner =
        highlight.slideId !== undefined
          ? outline.find((entry) => entry.slideId === highlight.slideId)
          : highlight.slide !== undefined
            ? outline[highlight.slide - 1]
            : highlight.shapeId !== undefined
              ? outline.find((entry) =>
                  entry.shapes.some((shape) => shape.shapeId === highlight.shapeId),
                )
              : undefined;
      const shape =
        highlight.shapeId ??
        (highlight.text === undefined
          ? undefined
          : owner?.shapes.find((entry) => entry.text.includes(highlight.text!))?.shapeId);
      if (owner !== undefined) {
        await navigate({ slideId: owner.slideId, shapeId: shape, highlight: true });
        return;
      }
    }
    if (targetSlide !== undefined) await goToNumber(targetSlide);
  };

  const liveEdit = useStableCallback((event: WorkPanelBrokerLiveEditRequest) => {
    const editor = session.getApi();
    const access = accessRef.current;
    const liveApi: SlidesLiveEditorApi | null =
      editor === null || session.isReloading() || session.isClosing() || decidingRef.current
        ? null
        : {
            version: () => editor.version(),
            readContent: (request) => editor.readContent(request),
            findText: (request) => editor.findText(request),
            validateEdits: (request) => editor.validateEdits(request),
            applyEdits: (request) => editor.applyEdits(request),
            propose:
              access === null
                ? undefined
                : async (agentId, note, edits) => {
                    const proposal = await access.propose(agentId, note, edits as never);
                    await editor.refreshProposals();
                    return proposal;
                  },
          };
    return answerSlidesLiveEdit(
      {
        api: () =>
          session.getApi() === editor &&
          !session.isClosing() &&
          !session.isReloading() &&
          !decidingRef.current
            ? liveApi
            : null,
        sync: () => session.getSync(),
        relativePath: () => latestProps.current.relativePath,
        readOnly: () => readOnlyRef.current,
        selection: () => selectionRef.current?.label,
        selectedTarget: () => selectionRef.current ?? undefined,
        navigate,
        assistantId: SLIDES_ASSISTANT_ID,
        asLiveMutation: asAssistantChange,
        onApplied: session.handleLiveApplied,
        onProposed: (proposal) => {
          proposalsRef.current = [
            ...proposalsRef.current.filter((entry) => entry.id !== proposal.id),
            proposal,
          ];
          setProposals(proposalsRef.current);
        },
      },
      event,
    );
  });

  useBindWorkStudioHandlers(session, {
    onInitialLoaded: ({ bytes }) => {
      setDeck(bytes.slice());
    },
    serialize: async () => {
      const recovered = session.getRecoveryBytes();
      if (recovered !== null) return recovered;
      const editor = session.getApi();
      if (editor === null || session.isReloading()) return null;
      const bytes = await editor.save();
      await captureManualEdits(editor);
      return new Uint8Array(bytes);
    },
    serializeForConflict: async () => {
      const bytes = await session.getApi()?.save();
      return bytes ? new Uint8Array(bytes) : null;
    },
    beforeWrite: () => carriedEntriesRef.current.splice(0),
    afterWrite: (outcome, token) => {
      const journal = token as SlidesJournalEntry[];
      if (outcome.status === "saved" || outcome.status === "already_committed") {
        session.queueJournal(journal);
      } else {
        carriedEntriesRef.current.unshift(...journal);
      }
    },
    reloadMode: {
      kind: "prop",
      onBeforeStart: () => {
        restoredRef.current = false;
        selectionRef.current = null;
        baselineRef.current = null;
        proposalsRef.current = [];
        setProposals([]);
      },
      onApplyBytes: (bytes) => setDeck(bytes),
    },
    liveEdit,
    flushFromBroker: async (sync) => {
      const ready = session.getApi();
      if (!ready || session.isReloading() || decidingRef.current || session.isLiveActive()) {
        return {
          status: "dirty" as const,
          diskSha256: sync.baseSha256,
          editorVersion: sync.editorVersion,
        };
      }
      await ready.version();
      if (ready !== session.getApi() || session.isReloading() || decidingRef.current) {
        return {
          status: "dirty" as const,
          diskSha256: sync.baseSha256,
          editorVersion: sync.editorVersion,
        };
      }
      return sync.flush();
    },
    waitBeforeCloseFlush: async (editor) => {
      await decidingRef.current;
      await editor.version().catch(() => undefined);
    },
    buildCloseDraft: async (editor, sync) => {
      const bytes = session.getRecoveryBytes() ?? (await editor.save());
      await captureManualEdits(editor).catch(() => undefined);
      return {
        bytes: new Uint8Array(bytes),
        sha256: sync.baseSha256,
        liveRequestIds: sync.pendingLiveRequestIds,
        journal: carriedEntriesRef.current.splice(0),
      };
    },
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Shows and flashes the slide or shape a work_open_file request names.
  useEffect(() => {
    if (session.api === null || !restoredRef.current) return;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- navigationRequest reads latest props; repeated requests navigate again.
    void navigationRequest().catch(() => undefined);
  }, [session.api, props.highlight, props.targetSlide, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears Slides-specific timers on unmount.
  useEffect(
    () => () => {
      for (const timer of [flashTimerRef, outlineTimerRef]) {
        if (timer.current !== null) clearTimeout(timer.current);
      }
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the file view's mode in step so the tab reopens read-only or editable.
  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
    session.updateView({ mode: readOnly ? "view" : "edit" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- updateView reads latest props.
  }, [readOnly]);

  const onDocumentChange = useStableCallback((version: string) => {
    session.handleDocumentVersion(version, {
      includeReloading: true,
      onNonLive: scheduleOutlineRefresh,
    });
  });

  const onPluginEvent = useStableCallback(
    (context: PptxPluginContext<null>, event: PptxPluginEvent) => {
      contextRef.current = context;
      switch (event.type) {
        case "selection-change":
          reportSelection(event.selection);
          return;
        case "layout-change":
          if (event.layout !== null) reportSlide(event.layout.slide);
          return;
        case "load": {
          const editor = session.getApi();
          if (editor === null) return;
          void readOutline(editor)
            .then(async (outline) => {
              if (outline === null) return;
              baselineRef.current ??= outline;
              setSlide((previous) => ({ ...previous, count: Math.max(outline.length, 1) }));
              if (!restoredRef.current) {
                await restoreView().catch(() => {
                  restoredRef.current = true;
                });
                await navigationRequest().catch(() => undefined);
              }
            })
            .catch(() => undefined);
          return;
        }
        default:
          return;
      }
    },
  );

  const onContext = useStableCallback((context: PptxPluginContext<null>) => {
    contextRef.current = context;
  });
  const [plugins] = useState(() => [
    createAwarenessPlugin({ store: overlay, onContext, onEvent: onPluginEvent }),
  ]);

  const decideProposal = async (
    { id, requestId }: PendingProposal,
    decision: "accept" | "reject",
  ) => {
    const editor = session.getApi();
    const sync = session.getSync();
    if (!editor || !sync || session.isReloading()) return;
    const command = decision === "accept" ? "proposalAccept" : "proposalReject";
    for (let attempt = 0; attempt < 20; attempt += 1) {
      if (editor.commands.getState(command, { proposalId: id }).enabled) break;
      await new Promise((resolve) => setTimeout(resolve, 50));
    }
    if (
      decision === "accept" &&
      sync.pendingLiveRequestIds.length >= 64 &&
      (await sync.flush()).status !== "clean"
    )
      return;
    await editor.version();
    const execute = () =>
      asAssistantChange(async () => {
        if (
          editor !== session.getApi() ||
          session.isReloading() ||
          (decision === "accept" && readOnlyRef.current)
        )
          throw new Error("Proposal target changed");
        const result = await editor.commands.execute(command, { proposalId: id });
        if (!result.ok || (decision === "accept" && result.status !== "executed"))
          throw new Error("Proposal not applied");
        return { version: await editor.version() };
      });
    if (decision === "accept") {
      await sync.executeLiveRequest(requestId, execute, "accept");
      session.markLiveDirty();
    } else await execute();
    proposalsRef.current = proposalsRef.current.filter((entry) => entry.id !== id);
    setProposals(proposalsRef.current);
    toastManager.add({
      type: "success",
      title:
        decision === "accept"
          ? copy("work.cowork.w3.slides.proposalAcceptedToast")
          : copy("work.cowork.w3.slides.proposalRejectedToast"),
    });
  };

  const decideProposals = (decision: "accept" | "reject", id?: string) => {
    if (decidingRef.current || session.isLiveActive()) return;
    setDeciding(true);
    decidingRef.current = (async () => {
      for (const proposal of proposalsRef.current) {
        if (id === undefined || id === proposal.id) await decideProposal(proposal, decision);
      }
    })()
      .catch(() => undefined)
      .finally(() => {
        decidingRef.current = null;
        setDeciding(false);
      });
  };

  const runCommand = (run: (store: PptxCommandStore) => Promise<unknown>) => {
    if (commands === null || readOnly) return;
    void run(commands).catch(() => undefined);
  };

  const present = async (fromStart: boolean) => {
    if (commands === null) return;
    if (fromStart) await goToNumber(1);
    await commands.execute("slideshow", null);
  };

  const guardCanvasDrag = (event: React.PointerEvent<HTMLDivElement>) => {
    const press = canvasPress.current;
    if (!press || press.pointerId !== event.pointerId) return;
    if (event.type === "pointerup") canvasPress.current = null;
    if (Math.hypot(event.clientX - press.x, event.clientY - press.y) < 4) return;
    const stage = event.currentTarget.querySelector('[role="application"]');
    if (stage?.hasPointerCapture(event.pointerId)) {
      canvasPress.current = null;
      stage.dispatchEvent(
        new PointerEvent("pointercancel", { bubbles: true, pointerId: event.pointerId }),
      );
    }
  };

  if (session.initial.status !== "ready" || deck === null) {
    return (
      <StudioLoading
        kind="slides"
        label={copy("work.cowork.w3.common.loadingNamedFile", session.fileName)}
      />
    );
  }

  const undoChord = shortcutChord("Z", isMacPlatform(navigator.platform) ? "Mac" : "other");
  const notesLabel = copy("work.cowork.w3.slides.speakerNotesLabel");
  const proposalSlides = [...new Set(proposals.map((proposal) => proposal.slide))].toSorted(
    (a, b) => a - b,
  );

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-work-slides-studio=""
      data-work-relative-path={props.relativePath}
      data-read-only={readOnly ? "" : undefined}
      data-work-slides-notes-hidden={notesHidden ? "" : undefined}
    >
      {notesHidden ? (
        <style>{`[data-work-slides-notes-hidden] [aria-label="${CSS.escape(notesLabel)}"]{display:none !important}`}</style>
      ) : null}
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-background px-3 py-1.5">
        <div className="flex items-center gap-0.5">
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={copy("work.cowork.w3.slides.previousSlideAction")}
            disabled={slide.current <= 1}
            onClick={() => void goToNumber(slide.current - 1)}
            data-work-slides-previous=""
          >
            <ChevronLeftIcon />
          </Button>
          <span
            className="min-w-20 text-center text-xs text-muted-foreground tabular-nums"
            data-work-slides-counter={`${slide.current}/${slide.count}`}
          >
            {copy("work.cowork.w3.slides.slideCounter", slide.current, slide.count)}
          </span>
          <Button
            size="icon-xs"
            variant="ghost"
            aria-label={copy("work.cowork.w3.slides.nextSlideAction")}
            disabled={slide.current >= slide.count}
            onClick={() => void goToNumber(slide.current + 1)}
            data-work-slides-next=""
          >
            <ChevronRightIcon />
          </Button>
        </div>
        {selection?.shapeId === undefined ? null : (
          <Badge variant="outline" data-work-slides-selection={selection.label}>
            {copy("work.cowork.w3.slides.selectionShapeBadge", selection.name ?? selection.label)}
          </Badge>
        )}
        <div className="ms-auto flex items-center gap-1.5">
          <StudioSaveStatus
            kind="slides"
            status={session.saveStatus}
            onRetry={session.flushSync}
            copy={copy}
          />
          <Button
            size="xs"
            variant={notesHidden ? "ghost" : "secondary"}
            aria-pressed={!notesHidden}
            onClick={() => setNotesHidden((value) => !value)}
            data-work-slides-notes-toggle=""
          >
            <MessageSquareTextIcon />
            {copy("work.cowork.w3.slides.speakerNotesToggle")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void present(true)}
            data-work-slides-start=""
          >
            <PresentationIcon />
            {copy("work.cowork.w3.slides.startSlideshowAction")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void present(false)}
            data-work-slides-present-current=""
          >
            <PlayIcon />
            {copy("work.cowork.w3.slides.presentFromCurrentAction")}
          </Button>
          <Button
            size="xs"
            variant={readOnly ? "secondary" : "ghost"}
            aria-pressed={readOnly}
            onClick={() => setReadOnly((value) => !value)}
            data-work-slides-read-only-toggle=""
          >
            <LockIcon />
            {copy("work.cowork.w3.common.readOnlyBadge")}
          </Button>
        </div>
      </div>
      {readOnly ? null : (
        <PptxCommandProvider commands={commands}>
          <EditorToolbar
            mode="commands"
            i18n={translations}
            className="shrink-0 border-b border-border/60 bg-background"
          >
            <EditorToolbar.Toolbar>
              <ToolbarGroup label={translations.toolbar?.groups?.history ?? ""}>
                <ToolbarCommand id="undo" />
                <ToolbarCommand id="redo" />
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup label={copy("work.cowork.w3.slides.toolbarFontFamily")}>
                <ToolbarCommand id="fontFamily" />
                <ToolbarCommand id="fontSize" />
                <ToolbarCommand id="bold" />
                <ToolbarCommand id="italic" />
                <ToolbarCommand id="underline" />
                <ToolbarCommand id="textColor" />
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup label={copy("work.cowork.w3.slides.toolbarAlignment")}>
                <ToolbarCommand id="alignment" />
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup label={copy("work.cowork.w3.slides.toolbarShapeFill")}>
                <ToolbarCommand id="shapeFill" />
                <ToolbarCommand id="shapeStrokeColor" />
              </ToolbarGroup>
              {canvasEditing ? (
                <>
                  <ToolbarSeparator />
                  <ToolbarGroup label={copy("work.cowork.w3.slides.toolbarInsertShape")}>
                    <ToolbarCommand id="tool" />
                    <ToolbarCommand id="insertImage" />
                  </ToolbarGroup>
                </>
              ) : null}
              <ToolbarSeparator />
              <ToolbarGroup label={translations.toolbar?.groups?.zoom ?? ""}>
                <ToolbarCommand id="zoom" />
              </ToolbarGroup>
            </EditorToolbar.Toolbar>
          </EditorToolbar>
        </PptxCommandProvider>
      )}
      {readOnly || !canvasEditing ? null : (
        <div
          className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 bg-background px-3 py-1"
          role="toolbar"
          aria-label={copy("work.cowork.w3.slides.slideRailAriaLabel")}
        >
          <Button
            size="xs"
            variant="ghost"
            onClick={() => runCommand((store) => store.execute("duplicateSlide", null))}
            data-work-slides-duplicate=""
          >
            <CopyIcon />
            {copy("work.cowork.w3.slides.duplicateSlideAction")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={slide.count <= 1}
            onClick={() => setDeleteDialog(slide.current)}
            data-work-slides-delete=""
          >
            <Trash2Icon />
            {copy("work.cowork.w3.slides.deleteSlideAction")}
          </Button>
        </div>
      )}
      <StudioConflictBanner
        relativePath={props.relativePath}
        fileName={session.fileName}
        {...session.conflict}
      />
      {proposals.length > 0 ? (
        <div
          role="region"
          aria-label={copy("work.cowork.w3.slides.proposalBannerTitle")}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-info/20 bg-info/6 px-3 py-1.5 text-xs"
          data-work-slides-proposal-bar=""
        >
          <span className="font-medium">{copy("work.cowork.w3.slides.proposalBannerTitle")}</span>
          {proposalSlides.map((number) => (
            <span key={number} className="text-muted-foreground">
              {copy("work.cowork.w3.slides.proposalBannerSlide", number)}
            </span>
          ))}
          <div className="ms-auto flex items-center gap-1">
            <Button
              size="xs"
              variant="ghost"
              disabled={deciding || !commands}
              onClick={() => void commands?.execute("proposalsPanel", null)}
            >
              {copy("work.cowork.w3.common.reviewChangesToggle")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || deciding}
              onClick={() => decideProposals("accept")}
              data-work-slides-accept=""
            >
              <CheckIcon />
              {copy("work.cowork.w3.slides.acceptProposalAction")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || deciding}
              onClick={() => decideProposals("reject")}
              data-work-slides-reject=""
            >
              <XIcon />
              {copy("work.cowork.w3.slides.rejectProposalAction")}
            </Button>
          </div>
        </div>
      ) : null}
      {session.liveUndoHint ? (
        <StudioLiveUndoHint kind="slides" undoChord={undoChord} copy={copy} />
      ) : null}
      <StudioWorkerHost rootRef={session.workerRoot} onError={() => session.refuse("render")}>
        <div
          className="flex min-h-0 flex-1 flex-col"
          data-work-slides-canvas=""
          data-level-one={canvasEditing ? undefined : ""}
          onPointerDownCapture={(event) => {
            if (canvasEditing || !event.isPrimary || event.button !== 0) return;
            canvasPress.current = null;
            if (!(event.target instanceof Element) || !event.target.closest('[role="application"]'))
              return;
            const hit = contextRef.current?.geometry?.getPositionAtPoint(
              event.clientX,
              event.clientY,
            );
            if (hit?.kind !== "text" || event.target.hasAttribute("data-pptx-resize")) {
              canvasPress.current = {
                pointerId: event.pointerId,
                x: event.clientX,
                y: event.clientY,
              };
            }
          }}
          onPointerMoveCapture={guardCanvasDrag}
          onPointerUpCapture={guardCanvasDrag}
          onDragStartCapture={(event) => {
            if (
              !canvasEditing &&
              event.target instanceof Element &&
              event.target.closest("button[data-slide-id]")
            )
              event.preventDefault();
          }}
          onDropCapture={(event) => {
            if (!canvasEditing) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onContextMenuCapture={(event) => {
            if (event.target instanceof Element && event.target.closest("button[data-slide-id]")) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onKeyDownCapture={(event) => {
            if (
              event.target instanceof Element &&
              event.target.closest("button[data-slide-id]") &&
              ((!canvasEditing && event.altKey && /^Arrow(Up|Down)$/.test(event.key)) ||
                event.key === "ContextMenu" ||
                (event.shiftKey && event.key === "F10"))
            ) {
              event.preventDefault();
              event.stopPropagation();
            }
          }}
          onClickCapture={(event) => {
            if (!(event.target instanceof Element)) return;
            const button = event.target.closest("button");
            const action = button?.dataset.testid;
            if (action !== "pptx-proposal-accept" && action !== "pptx-proposal-reject") return;
            event.stopPropagation();
            const id = button?.closest<HTMLElement>("[data-proposal-id]")?.dataset.proposalId;
            if (id && !readOnly && !button?.disabled) {
              decideProposals(action === "pptx-proposal-accept" ? "accept" : "reject", id);
            }
          }}
        >
          <style>{`
            [data-work-slides-canvas] [data-testid="pptx-proposal-force"],
            [data-work-slides-canvas] aside:has(button[data-slide-id]) + div > button:last-child,
            [data-work-slides-canvas][data-level-one] aside:has(button[data-slide-id]) + div,
            [data-work-slides-canvas][data-level-one] [data-pptx-resize] {display:none!important}
          `}</style>
          <PptxEditor
            file={deck}
            fonts={NO_FONTS}
            fileName={session.fileName}
            className="min-h-0 flex-1"
            style={{ height: "100%" }}
            readOnly={readOnly}
            shortcuts={
              canvasEditing ? { deleteSlide: null } : { deleteSlide: null, duplicateSlide: null }
            }
            i18n={translations}
            {...(savedView?.slide === undefined ? {} : { initialSlide: savedView.slide })}
            toolbar={null}
            downloadOnSave={false}
            plugins={plugins}
            onSaveRequest={() => {
              session.flushSync();
              return false;
            }}
            onDocumentChange={(change) => onDocumentChange(change.version)}
            onReady={(ready) => {
              const draft = session.getPendingDraft();
              session.setReadyApi(ready);
              setCommands(ready.commands);
              void ready
                .handleAsync()
                .then((access) => {
                  if (session.getApi() === ready) accessRef.current = access;
                })
                .catch(() => undefined);
              const dispatchedQueued = session.finishPropReload(() => {
                carriedEntriesRef.current = [];
              });
              if (!dispatchedQueued) {
                session.resumeDraftOnReady(draft, (journal) => {
                  carriedEntriesRef.current = [...journal];
                });
              }
              return () => {
                if (session.clearApiIfCurrent(ready)) accessRef.current = null;
              };
            }}
            onError={() => {
              const editor = session.getApi();
              session.handleEngineRecoveryError(
                editor === null || editor.failure !== undefined,
                editor === null ? undefined : () => editor.recoverySave(),
              );
            }}
          />
        </div>
      </StudioWorkerHost>
      <StudioConfirmDialog
        open={deleteDialog !== null}
        popupDataAttr={{ "data-work-slides-dialog": "delete" }}
        confirmDataAttr={{ "data-work-slides-delete-confirm": "" }}
        confirmVariant="destructive"
        title={copy("work.cowork.w3.slides.deleteSlideConfirmTitle", deleteDialog ?? 1)}
        body={copy("work.cowork.w3.slides.deleteSlideConfirmBody")}
        confirmLabel={copy("work.cowork.w3.slides.deleteSlideAction")}
        cancelLabel={copy("work.cowork.w3.common.cancelAction")}
        onCancel={() => setDeleteDialog(null)}
        onConfirm={() => {
          const number = deleteDialog;
          setDeleteDialog(null);
          if (number === null) return;
          runCommand(async (store) => {
            if (slide.current !== number) await goToNumber(number);
            await store.execute("deleteSlide", null);
          });
        }}
      />
    </div>
  );
}
