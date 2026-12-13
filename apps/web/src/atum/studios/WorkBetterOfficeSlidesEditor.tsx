/**
 * Slides studio editor: BetterOffice's presentation editor (Apache-2.0, unmodified) wired to
 * ArtifactFileSync (5.4), awareness and typed journal entries (5.2) and bound live edits (5.5).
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
  type PptxAsyncEditorApi,
  type PptxAsyncEditorAccess,
  type PptxCommandStore,
  type PptxPluginContext,
  type PptxPluginEvent,
  type PptxPluginGeometry,
  type PptxPluginSelection,
} from "@betteroffice/pptx-react";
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
  ChevronLeftIcon,
  ChevronRightIcon,
  CopyIcon,
  InfoIcon,
  LockIcon,
  MessageSquareTextIcon,
  PlayIcon,
  PresentationIcon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import {
  useEffect,
  useLayoutEffect,
  useRef,
  useState,
  useSyncExternalStore,
  type ReactNode,
} from "react";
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
import { toastManager } from "~/components/ui/toast";
import {
  ArtifactFileSync,
  bytesToBase64,
  sha256Hex,
  type ArtifactFileSyncState,
  type ArtifactWriteOutcome,
  type ArtifactWriteRequest,
} from "~/components/files/artifactFileSync";
import { OFFICE_PREVIEW_MAX_BYTES } from "~/components/files/officePreviewProtocol";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";
import { projectEnvironment } from "~/state/projects";
import { useAtomCommand } from "~/state/use-atom-command";

import { WorkConflictResolver } from "../WorkConflictResolver";
import { useWorkCoworkLocale } from "../workCoworkW2bCopy";
import { formatWorkCoworkW3Copy, shortcutChord, type WorkCoworkW3Copy } from "../workCoworkW3Copy";
import {
  getWorkEditorMountKey,
  queueWorkUserEdits,
  selectWorkFileViewState,
  usePresentationSlideStore,
  useWorkFileViewStore,
} from "../workPanel";
import { attachWorkEditor } from "../workPanelTransport";
import {
  registerWorkEditorReload,
  reportWorkEditorReloaded,
  useWorkHistoryTransport,
} from "../workVersionHistory";
import { displayFileName, replacementKind } from "../workVersionHistory.logic";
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
import { isWorkSlidesCanvasEditingEnabled } from "./workSlidesStudioFlag";

// No font request may leave the machine: deck fonts come from the bundled packs only, served
// by the app itself (plan 6.4, BO-3).
configureFontCdn({ baseUrl: false });

/** Who proposals are staged as (BetterOffice shows it on each proposal). */
export const SLIDES_ASSISTANT_ID = "Atum Assistant";
const LIVE_UNDO_HINT_MS = 6_000;
const HIGHLIGHT_MS = 1_600;
const OUTLINE_REFRESH_MS = 300;
const NO_FONTS: never[] = [];

export interface WorkSlidesEditorProps {
  readonly environmentId: EnvironmentId;
  readonly threadRef?: ScopedThreadRef | undefined;
  readonly resource: AssetResource;
  readonly cwd: string;
  readonly relativePath: string;
  /** Moves when the file changes on disk, including after our own saves. */
  readonly revision: string | null;
  /** Increments when an explicit refresh is requested (e.g. work_open_file refresh: true). */
  readonly refreshRevision?: number | undefined;
  /** 1-based slide a `work_open_file` request shows. */
  readonly targetSlide?: number | undefined;
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
  /** The read-only viewer, shown when the editor cannot open this file. */
  readonly fallback: ReactNode;
  /** The editor could not open or keep this file; the studio hands it to the viewer. */
  readonly onRefused: (reason: string) => void;
}

// Switching tabs detaches the DOM before the worker can finish saving. Keep just the native
// editor alive for that flush. A fast reopen waits for it, including conflict recovery.
interface SlidesDraft {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly liveRequestIds: ReadonlyArray<string>;
  readonly journal: ReturnType<typeof slidesJournalEntries>;
}
const closingFiles = new Map<string, Promise<SlidesDraft | null>>();

// Presence belongs to the sending connection and is stripped on server hydration.
// Keep only the last selected shape id on this device, never its text or a broker binding.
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
  /** The shape's name, for the badge. */
  readonly name?: string | undefined;
}

/** Overlay state the plugin's overlay reads: a flashed shape. */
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

function isStaleWrite(error: unknown): boolean {
  return (
    typeof error === "object" &&
    error !== null &&
    "failure" in error &&
    (error as { readonly failure?: unknown }).failure === "stale_file"
  );
}

function StudioLoading(props: { readonly label: string }) {
  return (
    <div
      role="status"
      className="flex min-h-0 flex-1 items-center justify-center gap-2 text-xs text-muted-foreground"
      data-work-slides-studio-loading=""
    >
      <Spinner className="size-3.5" />
      <span>{props.label}</span>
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
      data-work-slides-save-status={props.status}
    >
      {label}
    </span>
  );
}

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

/** The studio's one plugin: awareness events and the flash overlay. */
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
  const refreshUrl = useAssetUrlRefresh(props.environmentId, props.resource);
  const writeFile = useAtomCommand(projectEnvironment.writeFile, { reportFailure: false });
  const historyTransport = useWorkHistoryTransport();
  const latest = useRef({ refreshUrl, writeFile, props, historyTransport, copy });
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Publishes this render's callbacks to the long-lived file sync ports.
  useEffect(() => {
    latest.current = { refreshUrl, writeFile, props, historyTransport, copy };
  });

  const workerRoot = useRef<Root | null>(null);
  const [draftKey] = useState(() =>
    props.threadRef
      ? getWorkEditorMountKey(props.threadRef, props.relativePath)
      : JSON.stringify([props.environmentId, props.cwd, props.relativePath]),
  );
  const [savedView] = useState(() =>
    selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      props.threadRef,
      props.relativePath,
    ),
  );
  const [initial, setInitial] = useState<
    | { readonly status: "loading" }
    | { readonly status: "ready"; readonly bytes: Uint8Array; readonly sha256: string }
    | { readonly status: "failed" }
  >({ status: "loading" });
  // The bytes the engine shows; a disk reload replaces them (the engine reopens the deck).
  const [deck, setDeck] = useState<Uint8Array | null>(null);
  const [api, setApi] = useState<PptxAsyncEditorApi | null>(null);
  const [readOnly, setReadOnly] = useState(() => savedView?.mode === "view");
  const [syncState, setSyncState] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflictSha256, setConflictSha256] = useState<string>();
  const [conflictByAssistant, setConflictByAssistant] = useState(false);
  const [selection, setSelection] = useState<TrackedSelection | null>(null);
  const [slide, setSlide] = useState<{ readonly current: number; readonly count: number }>({
    current: savedView?.slide ?? 1,
    count: savedView?.slideCount ?? 1,
  });
  const [proposals, setProposals] = useState<ReadonlyArray<PendingProposal>>([]);
  const decidingRef = useRef<Promise<void> | null>(null);
  const [deciding, setDeciding] = useState(false);
  const closingRef = useRef(false);
  const pendingDraftRef = useRef<SlidesDraft | null>(null);
  const [liveUndoHint, setLiveUndoHint] = useState(false);
  const [commands, setCommands] = useState<PptxCommandStore | null>(null);
  const [notesHidden, setNotesHidden] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<number | null>(null);
  const [canvasEditing] = useState(isWorkSlidesCanvasEditingEnabled);
  const canvasPress = useRef<{ pointerId: number; x: number; y: number } | null>(null);

  const apiRef = useRef<PptxAsyncEditorApi | null>(null);
  const accessRef = useRef<PptxAsyncEditorAccess | null>(null);
  const syncRef = useRef<ArtifactFileSync | null>(null);
  const readOnlyRef = useRef(readOnly);
  const registrationRef = useRef<ReturnType<typeof attachWorkEditor> | null>(null);
  const reloadRegistrationRef = useRef<(() => void) | null>(null);
  const contextRef = useRef<PptxPluginContext<null> | null>(null);
  const [overlay] = useState(createOverlayStore);
  const selectionRef = useRef<TrackedSelection | null>(null);
  const rawSelectionRef = useRef<PptxPluginSelection>(null);
  const restoredRef = useRef(false);
  const proposalsRef = useRef<ReadonlyArray<PendingProposal>>([]);
  // The deck as the person last saw it settle (labels, slide count) and as the journal last
  // described it; a manual edit is the difference between the two at save time.
  const outlineRef = useRef<SlidesOutline>([]);
  const baselineRef = useRef<SlidesOutline | null>(null);
  const manualDirtyRef = useRef(false);
  const carriedEntriesRef = useRef<ReturnType<typeof slidesJournalEntries>>([]);
  // Deck versions the studio itself produced (loads, live edits, proposal decisions).
  const ownVersionsRef = useRef(new Set<string>());
  const liveDepthRef = useRef(0);
  const reloadingRef = useRef(false);
  const versionsDuringLiveRef = useRef<string[]>([]);
  const refusedRef = useRef(false);
  const liveUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const outlineTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bytes recovered from a failed engine session, saved before the studio steps aside.
  const recoveryRef = useRef<Uint8Array | null>(null);

  const refuse = (reason: string) => {
    if (refusedRef.current) return;
    refusedRef.current = true;
    latest.current.props.onRefused(reason);
  };

  const updateView = (
    patch: Parameters<ReturnType<typeof useWorkFileViewStore.getState>["updateFileView"]>[2],
  ) => {
    const current = latest.current.props;
    if (current.threadRef === undefined) return;
    useWorkFileViewStore.getState().updateFileView(current.threadRef, current.relativePath, patch);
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

  /** Reads the deck's outline (after pending input) and keeps it for labels and counts. */
  const readOutline = async (editor: PptxAsyncEditorApi): Promise<SlidesOutline | null> => {
    const result = await editor.readContent();
    if (!result.ok || apiRef.current !== editor) return null;
    const outline = slidesOutline(result.slides);
    outlineRef.current = outline;
    return outline;
  };

  /** The selection label and badge for a raw engine selection, from the cached outline. */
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
    updateView({ slide: Math.min(current, count), slideCount: count });
    const ref = latest.current.props.threadRef;
    if (ref !== undefined) {
      usePresentationSlideStore
        .getState()
        .setPresentationSlide(ref, latest.current.props.relativePath, current, count);
    }
  };

  /** Tracks and, once the view is restored, reports the selection: label, badge, slide. */
  const reportSelection = (raw: PptxPluginSelection) => {
    rawSelectionRef.current = raw;
    const tracked = describeSelection(raw);
    selectionRef.current = tracked;
    if (!restoredRef.current) return;
    setSelection(tracked);
    updateView({ selection: tracked?.label ?? "" });
    if (tracked !== null) reportSlide(tracked.slide);
    try {
      const key = cursorKey(latest.current.props);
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

  /** Refreshes the outline after the deck changed, then the label that depends on it. */
  const scheduleOutlineRefresh = () => {
    if (outlineTimerRef.current !== null) clearTimeout(outlineTimerRef.current);
    outlineTimerRef.current = setTimeout(() => {
      const editor = apiRef.current;
      if (editor === null || reloadingRef.current) return;
      void readOutline(editor)
        .then((outline) => {
          if (outline === null) return;
          setSlide((previous) => ({ ...previous, count: Math.max(outline.length, 1) }));
          reportSelection(rawSelectionRef.current);
        })
        .catch(() => undefined);
    }, OUTLINE_REFRESH_MS);
  };

  const markManualEdit = () => {
    manualDirtyRef.current = true;
    syncRef.current?.edited();
    setDirty(true);
    updateView({ dirty: true });
    registrationRef.current?.refresh();
  };

  /** The person's changes since the journal's baseline, carried until a save lands. */
  const captureManualEdits = async (editor: PptxAsyncEditorApi) => {
    if (!manualDirtyRef.current) return;
    manualDirtyRef.current = false;
    const outline = await readOutline(editor);
    const path = latest.current.props.relativePath;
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

  /** Runs assistant work: the person's edits are described first, the result is not theirs. */
  const asAssistantChange = async <T,>(mutation: () => Promise<T>): Promise<T> => {
    const editor = apiRef.current;
    if (editor !== null) await captureManualEdits(editor);
    liveDepthRef.current += 1;
    versionsDuringLiveRef.current = [];
    let resultVersion: string | undefined;
    try {
      const result = await mutation();
      const value = result as { version?: unknown };
      resultVersion = typeof value?.version === "string" ? value.version : undefined;
      if (resultVersion !== undefined && !versionsDuringLiveRef.current.includes(resultVersion)) {
        const recent = ownVersionsRef.current;
        recent.add(resultVersion);
        if (recent.size > 64) recent.delete(recent.values().next().value!);
      }
      return result;
    } finally {
      liveDepthRef.current -= 1;
      const seen = versionsDuringLiveRef.current;
      versionsDuringLiveRef.current = [];
      // The assistant's change is the journal's new baseline, never the person's edit.
      if (editor !== null && apiRef.current === editor) {
        const after = await readOutline(editor).catch(() => null);
        if (after !== null) baselineRef.current = after;
      }
      // A version other than the result: the person typed while the change ran.
      if (seen.some((version) => version !== resultVersion)) markManualEdit();
      scheduleOutlineRefresh();
    }
  };

  const queueJournal = (entries: ReturnType<typeof slidesJournalEntries>) => {
    const ref = latest.current.props.threadRef;
    if (ref !== undefined && entries.length > 0) queueWorkUserEdits(ref, entries);
  };

  const write = async (request: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    setSaving(true);
    const journal = carriedEntriesRef.current.splice(0);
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
    // The saved manual edits, as typed journal entries (plan 5.2); else with the next save.
    if (outcome.status === "saved" || outcome.status === "already_committed") queueJournal(journal);
    else carriedEntriesRef.current.unshift(...journal);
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
        pendingDraftRef.current = draft ?? null;
        setInitial({ status: "ready", bytes, sha256 });
        // The engine may take the buffer into its worker; it gets its own copy.
        setDeck(bytes.slice());
        updateView({ baseSha256: sha256 });
      })
      .catch(() => {
        if (!cancelled) setInitial({ status: "failed" });
      });
    return () => {
      cancelled = true;
    };
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- The panel remounts the editor for another file.
  }, []);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- A file the studio cannot read falls back to the read-only viewer.
  useEffect(() => {
    if (initial.status === "failed") refuse("load");
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- refuse reads the latest props.
  }, [initial.status]);

  /** Runs a navigation against a fresh plugin context (contexts are superseded by events). */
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

  /** Reopen or relaunch: back to the saved slide and selected shape. */
  const restoreView = async () => {
    const current = latest.current.props;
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
    const { highlight, targetSlide } = latest.current.props;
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
    const editor = apiRef.current;
    const access = accessRef.current;
    const liveApi: SlidesLiveEditorApi | null =
      editor === null || reloadingRef.current || closingRef.current || decidingRef.current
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
          apiRef.current === editor &&
          !closingRef.current &&
          !reloadingRef.current &&
          !decidingRef.current
            ? liveApi
            : null,
        sync: () => syncRef.current,
        relativePath: () => latest.current.props.relativePath,
        readOnly: () => readOnlyRef.current,
        selection: () => selectionRef.current?.label,
        selectedTarget: () => selectionRef.current ?? undefined,
        navigate,
        assistantId: SLIDES_ASSISTANT_ID,
        asLiveMutation: asAssistantChange,
        onApplied: ({ undoable }) => {
          // executeLiveRequest has now advanced the version and recorded the live id.
          const sync = syncRef.current;
          if (!sync) return;
          setDirty(sync.dirty);
          registrationRef.current?.refresh();
          updateView({ dirty: sync.dirty });
          if (!undoable) return;
          setLiveUndoHint(true);
          if (liveUndoTimerRef.current !== null) clearTimeout(liveUndoTimerRef.current);
          liveUndoTimerRef.current = setTimeout(() => setLiveUndoHint(false), LIVE_UNDO_HINT_MS);
        },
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the file sync controller and broker registration for the loaded deck, and saves pending edits when the panel closes.
  useEffect(() => {
    if (initial.status !== "ready") return;
    let registration: ReturnType<typeof attachWorkEditor> | undefined;
    const sync = new ArtifactFileSync(
      {
        serialize: async () => {
          const recovered = recoveryRef.current;
          if (recovered !== null) return recovered;
          const editor = apiRef.current;
          if (editor === null || reloadingRef.current) return null;
          const bytes = await editor.save();
          await captureManualEdits(editor);
          return new Uint8Array(bytes);
        },
        load: (bytes) => {
          reloadingRef.current = true;
          restoredRef.current = false;
          selectionRef.current = null;
          ownVersionsRef.current.clear();
          baselineRef.current = null;
          pendingDraftRef.current = null;
          recoveryRef.current = null;
          proposalsRef.current = [];
          setLiveUndoHint(false);
          setProposals([]);
          setDeck(bytes.slice());
        },
        write,
        readDisk,
        onStateChange: (next) => {
          if (recoveryRef.current && !sync.dirty && !next.saveFailed && !next.conflict)
            refuse("engine");
          setSyncState(next);
          setDirty(sync.dirty);
          setConflictSha256(sync.conflictDisk?.sha256);
          updateView({ dirty: sync.dirty, baseSha256: sync.baseSha256 });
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
    closingRef.current = false;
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
        flush: async () => {
          const ready = apiRef.current;
          if (!ready || reloadingRef.current || decidingRef.current || liveDepthRef.current > 0)
            return {
              status: "dirty" as const,
              diskSha256: sync.baseSha256,
              editorVersion: sync.editorVersion,
            };
          // Drain accepted input even when onDocumentChange hasn't reached us yet.
          await ready.version();
          if (ready !== apiRef.current || reloadingRef.current || decidingRef.current)
            return {
              status: "dirty" as const,
              diskSha256: sync.baseSha256,
              editorVersion: sync.editorVersion,
            };
          return sync.flush();
        },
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
      closingRef.current = true;
      reloadRegistrationRef.current?.();
      reloadRegistrationRef.current = null;
      registration?.dispose();
      if (registrationRef.current === registration) registrationRef.current = null;
      const root = workerRoot.current;
      workerRoot.current = null;
      const editor = apiRef.current;
      const close = async (): Promise<SlidesDraft | null> => {
        if (!editor) return pendingDraftRef.current;
        await decidingRef.current;
        await editor.version().catch(() => undefined);
        const result = await sync.flushForClose();
        if (result.status === "clean") return null;
        // A stale write must still present the same three-way choice on reopen.
        const bytes = recoveryRef.current ?? (await editor.save());
        await captureManualEdits(editor).catch(() => undefined);
        return {
          bytes: new Uint8Array(bytes),
          sha256: sync.baseSha256,
          liveRequestIds: sync.pendingLiveRequestIds,
          journal: carriedEntriesRef.current.splice(0),
        };
      };
      const closing = close()
        .catch(() => pendingDraftRef.current)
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
    if (initial.status !== "ready" || api === null) return;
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
  }, [api, initial.status, props.revision, props.refreshRevision]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Shows and flashes the slide or shape a work_open_file request names.
  useEffect(() => {
    if (api === null || !restoredRef.current) return;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- navigationRequest reads the latest props; a repeated work_open_file request navigates again.
    void navigationRequest().catch(() => undefined);
  }, [api, props.highlight, props.targetSlide, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the studio's timers when the editor unmounts.
  useEffect(
    () => () => {
      for (const timer of [liveUndoTimerRef, flashTimerRef, outlineTimerRef]) {
        if (timer.current !== null) clearTimeout(timer.current);
      }
    },
    [],
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps the file view's mode in step so the tab reopens read-only or editable.
  useLayoutEffect(() => {
    readOnlyRef.current = readOnly;
    updateView({ mode: readOnly ? "view" : "edit" });
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- updateView reads the latest props.
  }, [readOnly]);

  const onDocumentChange = useStableCallback((version: string) => {
    if (liveDepthRef.current > 0 || reloadingRef.current) {
      versionsDuringLiveRef.current.push(version);
      return;
    }
    scheduleOutlineRefresh();
    if (ownVersionsRef.current.has(version)) {
      ownVersionsRef.current.delete(version);
      return;
    }
    // All proposal decisions go through decideProposal. Mark manual input synchronously so
    // a tab close or a clean-editor acknowledgement cannot overtake it.
    markManualEdit();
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
          const editor = apiRef.current;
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
  // One plugin instance for the editor's life: a new definition would restart it.
  const [plugins] = useState(() => [
    createAwarenessPlugin({ store: overlay, onContext, onEvent: onPluginEvent }),
  ]);

  const decideProposal = async (
    { id, requestId }: PendingProposal,
    decision: "accept" | "reject",
  ) => {
    const editor = apiRef.current;
    const sync = syncRef.current;
    if (!editor || !sync || reloadingRef.current) return;
    const command = decision === "accept" ? "proposalAccept" : "proposalReject";
    // A just-staged proposal reaches the command store on the editor's next refresh.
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
          editor !== apiRef.current ||
          reloadingRef.current ||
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
      setDirty(true);
      updateView({ dirty: true });
      registrationRef.current?.refresh();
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
    if (decidingRef.current || liveDepthRef.current > 0) return;
    setDeciding(true);
    decidingRef.current = (async () => {
      for (const proposal of proposalsRef.current) {
        if (id === undefined || id === proposal.id) await decideProposal(proposal, decision);
      }
    })()
      .catch(() => {
        // A refused decision leaves the proposal in place for another attempt.
      })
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

  // The pinned editor has no separate read-only mode for object gestures. Cancel the
  // captured drag before the native pointer-up commits it, leaving clicks and text input alone.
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

  const fileName = displayFileName(props.relativePath);
  if (initial.status !== "ready" || deck === null) {
    return <StudioLoading label={copy("work.cowork.w3.common.loadingNamedFile", fileName)} />;
  }

  const undoChord = shortcutChord("Z", isMacPlatform(navigator.platform) ? "Mac" : "other");
  const saveStatus = syncState.saveFailed
    ? "failed"
    : saving
      ? "saving"
      : dirty
        ? "unsaved"
        : "saved";
  const notesLabel = copy("work.cowork.w3.slides.speakerNotesLabel");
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
            const bytes = await apiRef.current?.save();
            return bytes ? new Uint8Array(bytes) : null;
          },
        }}
      />
    );
  }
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
        // The engine's notes panel stays mounted (and keeps its text); it is only hidden.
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
          <SaveStatus
            status={saveStatus}
            onRetry={() => void syncRef.current?.flush()}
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
      {conflictOrNotice}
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
      {liveUndoHint ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
          data-work-slides-live-undo-hint=""
        >
          <InfoIcon className="size-3.5" />
          {copy("work.cowork.w3.common.liveUndoHint", undoChord)}
        </div>
      ) : null}
      <WorkerHost rootRef={workerRoot} onError={() => refuse("render")}>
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
            // 0.6.1 has no proposal-decision hook. Its native preview panel must use the
            // same save barrier, live id and close promise as the banner.
            if (!(event.target instanceof Element)) return;
            const button = event.target.closest("button");
            const action = button?.dataset.testid;
            if (action !== "pptx-proposal-accept" && action !== "pptx-proposal-reject") return;
            event.stopPropagation();
            const id = button?.closest<HTMLElement>("[data-proposal-id]")?.dataset.proposalId;
            if (id && !readOnly && !button?.disabled)
              decideProposals(action === "pptx-proposal-accept" ? "accept" : "reject", id);
          }}
        >
          {/* A stale preview cannot override the version the person reviewed. */}
          <style>{`
            [data-work-slides-canvas] [data-testid="pptx-proposal-force"],
            [data-work-slides-canvas] aside:has(button[data-slide-id]) + div > button:last-child,
            [data-work-slides-canvas][data-level-one] aside:has(button[data-slide-id]) + div,
            [data-work-slides-canvas][data-level-one] [data-pptx-resize] {display:none!important}
          `}</style>
          <PptxEditor
            file={deck}
            fonts={NO_FONTS}
            fileName={fileName}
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
              void syncRef.current?.flush();
              return false;
            }}
            onDocumentChange={(change) => onDocumentChange(change.version)}
            onReady={(ready) => {
              const draft = pendingDraftRef.current;
              apiRef.current = ready;
              setApi(ready);
              setCommands(ready.commands);
              void ready
                .handleAsync()
                .then((access) => {
                  if (apiRef.current === ready) accessRef.current = access;
                })
                .catch(() => undefined);
              if (reloadingRef.current) {
                // A reload reopened the deck: nothing typed since belongs to the old bytes.
                reloadingRef.current = false;
                versionsDuringLiveRef.current = [];
                carriedEntriesRef.current = [];
                manualDirtyRef.current = false;
                setDirty(syncRef.current?.dirty ?? false);
              }
              if (draft && syncRef.current) {
                pendingDraftRef.current = null;
                closingFiles.delete(draftKey);
                carriedEntriesRef.current = [...draft.journal];
                syncRef.current.resumeDraft(draft.liveRequestIds);
                setDirty(true);
                registrationRef.current?.refresh();
                void syncRef.current.diskChanged();
              }
              return () => {
                if (apiRef.current === ready) {
                  apiRef.current = null;
                  accessRef.current = null;
                }
              };
            }}
            onError={() => {
              // A failed engine session or a deck it cannot open refuses; other reports stay in
              // the editor.
              const editor = apiRef.current;
              if (editor !== null && editor.failure === undefined) return;
              const sync = syncRef.current;
              if (sync === null || !sync.dirty || editor === null) {
                refuse("engine");
                return;
              }
              // Unsaved edits first: the engine hands back what it held when the session failed.
              void editor
                .recoverySave()
                .then(async ({ bytes }) => {
                  recoveryRef.current = bytes;
                  if ((await sync.flushForClose()).status === "clean") refuse("engine");
                })
                .catch(() => refuse("engine"));
            }}
          />
        </div>
      </WorkerHost>
      <Dialog open={deleteDialog !== null} onOpenChange={(open) => !open && setDeleteDialog(null)}>
        <DialogPopup showCloseButton={false} data-work-slides-dialog="delete">
          <DialogHeader>
            <DialogTitle>
              {copy("work.cowork.w3.slides.deleteSlideConfirmTitle", deleteDialog ?? 1)}
            </DialogTitle>
            <DialogDescription>
              {copy("work.cowork.w3.slides.deleteSlideConfirmBody")}
            </DialogDescription>
          </DialogHeader>
          <DialogFooter>
            <Button type="button" variant="outline" onClick={() => setDeleteDialog(null)}>
              {copy("work.cowork.w3.common.cancelAction")}
            </Button>
            <Button
              type="button"
              variant="destructive"
              onClick={() => {
                const number = deleteDialog;
                setDeleteDialog(null);
                if (number === null) return;
                runCommand(async (store) => {
                  if (slide.current !== number) await goToNumber(number);
                  await store.execute("deleteSlide", null);
                });
              }}
              data-work-slides-delete-confirm=""
            >
              {copy("work.cowork.w3.slides.deleteSlideAction")}
            </Button>
          </DialogFooter>
        </DialogPopup>
      </Dialog>
    </div>
  );
}
