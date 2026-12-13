/**
 * Sheets studio editor: BetterOffice's spreadsheet editor (Apache-2.0, unmodified) wired to
 * ArtifactFileSync (5.4), awareness and typed journal entries (5.2) and bound live edits (5.5).
 * An error the engine cannot recover from hands the file to the read-only viewer (`onRefused`).
 */
import { configureFontCdn } from "@betteroffice/fonts";
import {
  EditorToolbar,
  ToolbarCommand,
  ToolbarGroup,
  ToolbarSeparator,
  XlsxCommandProvider,
  XlsxEditor,
  defineXlsxPlugin,
  type XlsxAsyncEditorApi,
  type XlsxCommandStore,
  type XlsxPluginCellCommit,
  type XlsxPluginContext,
  type XlsxPluginEvent,
  type XlsxPluginGeometry,
  type XlsxPluginSelection,
} from "@betteroffice/xlsx-react";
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
  Columns2Icon,
  InfoIcon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  Rows3Icon,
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
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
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
import {
  countedW3Copy,
  formatWorkCoworkW3Copy,
  shortcutChord,
  type WorkCoworkW3Copy,
} from "../workCoworkW3Copy";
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
  cellA1,
  parseQualifiedA1,
  qualifiedA1,
  rangeA1,
  rangeCellCount,
  selectionRange,
  type SheetsCellRange,
} from "./sheetsA1.logic";
import { sheetsEngineTranslations } from "./sheetsI18n";
import {
  SHEETS_FORMAT_COMMAND_PROPERTIES,
  SHEETS_JOURNAL_MAX_COMMITS,
  sheetCatalogChanges,
  sheetsJournalEntries,
  sheetsLayoutForCommand,
  sheetsOpaqueEntry,
  type SheetsCellCommit,
  type SheetsFormatChange,
  type SheetsLayoutChange,
} from "./sheetsJournal.logic";
import { answerSheetsLiveEdit, type SheetsLiveEditorApi } from "./sheetsLiveEdits";

// No font request may leave the machine: workbook fonts come from the bundled packs only, and
// the editor's remote font provider is switched off on the component as well (plan 6.4, BO-3).
configureFontCdn({ baseUrl: false });

/** Who proposals are staged as (BetterOffice shows it on each proposal card). */
export const SHEETS_ASSISTANT_ID = "Atum Assistant";
const LIVE_UNDO_HINT_MS = 6_000;
const HIGHLIGHT_MS = 1_600;
const SCROLL_REPORT_MS = 400;
/** Cells whose current input the studio reads when selected, for `before` journal samples. */
const BEFORE_CACHE_MAX_CELLS = 64;

export interface WorkSheetsEditorProps {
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
  /** The editor could not open or keep this file; the studio hands it to the viewer. */
  readonly onRefused: (reason: string) => void;
}

// Switching tabs detaches the DOM before the worker can finish saving. Keep just the native
// editor alive for that flush. A fast reopen waits for it, including conflict recovery.
interface SheetsDraft {
  readonly bytes: Uint8Array;
  readonly sha256: string;
  readonly liveRequestIds: ReadonlyArray<string>;
  readonly journal: ReturnType<typeof sheetsJournalEntries>;
}
const closingFiles = new Map<string, Promise<SheetsDraft | null>>();

// Presence belongs to the sending connection and is stripped on server hydration.
// Keep only the last A1 coordinates on this device, never cell contents or a broker binding.
function cursorKey(file: WorkSheetsEditorProps, sheet: string) {
  return (
    "work.sheetsStudio.cursor:" +
    JSON.stringify([
      file.environmentId,
      file.threadRef?.threadId ?? file.cwd,
      file.relativePath,
      sheet,
    ])
  );
}

interface PendingJournal {
  readonly commits: SheetsCellCommit[];
  readonly formats: SheetsFormatChange[];
  readonly layouts: SheetsLayoutChange[];
  readonly catalogAfter: ReadonlyArray<string>;
  readonly manual: boolean;
}

interface PendingProposal {
  readonly id: string;
  readonly requestId: string;
  readonly range: string;
  readonly count: number;
}

/** Overlay state the plugin's overlay reads: a flashed range, and where the overlay starts. */
function createOverlayStore() {
  let flash: { readonly sheetId: string; readonly range: SheetsCellRange } | null = null;
  const listeners = new Set<() => void>();
  const origin = { current: null as HTMLDivElement | null };
  return {
    origin,
    setOrigin: (element: HTMLDivElement | null) => {
      origin.current = element;
    },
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
      data-work-sheets-studio-loading=""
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
      data-work-sheets-save-status={props.status}
    >
      {label}
    </span>
  );
}

/** The engine's command store with formatting and row/column commands reported to the journal. */
function trackCommands(
  store: XlsxCommandStore,
  onExecute: (commandId: string, args: unknown) => void,
): XlsxCommandStore {
  return {
    getDescriptor: store.getDescriptor.bind(store),
    getState: store.getState.bind(store),
    subscribe: store.subscribe.bind(store),
    execute: (async (id: string, args: unknown) => {
      const result = await store.execute(id as never, args as never);
      if (result.ok && (result as { status?: string }).status === "executed") onExecute(id, args);
      return result;
    }) as unknown as XlsxCommandStore["execute"],
  };
}

function ConfirmDialog(props: {
  readonly open: boolean;
  readonly title: string;
  readonly body?: string | undefined;
  readonly children?: ReactNode;
  readonly confirmLabel: string;
  readonly cancelLabel: string;
  readonly confirmDisabled?: boolean;
  readonly onConfirm: () => void;
  readonly onCancel: () => void;
  readonly testId: string;
}) {
  return (
    <Dialog open={props.open} onOpenChange={(open) => !open && props.onCancel()}>
      <DialogPopup showCloseButton={false} data-work-sheets-dialog={props.testId}>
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
            <Button type="submit" disabled={props.confirmDisabled}>
              {props.confirmLabel}
            </Button>
          </DialogFooter>
        </form>
      </DialogPopup>
    </Dialog>
  );
}

function FlashOverlay(props: {
  readonly store: OverlayStore;
  readonly geometry: XlsxPluginGeometry;
}) {
  const flash = useSyncExternalStore(props.store.subscribe, props.store.get, props.store.get);
  const rect =
    flash === null || flash.sheetId !== props.geometry.layout.sheetId
      ? null
      : props.geometry.getRangeRect({ sheetId: flash.sheetId, range: flash.range });
  return (
    <>
      <div
        ref={props.store.setOrigin}
        aria-hidden
        style={{ position: "absolute", left: 0, top: 0, width: 1, height: 1, opacity: 0 }}
      />
      {rect === null ? null : (
        <div
          aria-hidden
          data-work-sheets-highlight=""
          className="pointer-events-none absolute rounded-xs bg-info/15 ring-2 ring-info"
          style={{ left: rect.x, top: rect.y, width: rect.width, height: rect.height }}
        />
      )}
    </>
  );
}

/** The studio's one plugin: awareness events, the flash overlay and the person's own commits. */
function createAwarenessPlugin(handlers: {
  readonly store: OverlayStore;
  readonly onContext: (context: XlsxPluginContext<null>) => void;
  readonly onEvent: (context: XlsxPluginContext<null>, event: XlsxPluginEvent) => void;
  readonly onCommit: (commit: XlsxPluginCellCommit) => void;
}) {
  return defineXlsxPlugin<null>({
    id: "atum-work-awareness",
    createState: () => null,
    initialize: handlers.onContext,
    onEvent: handlers.onEvent,
    overlay: ({ geometry }) => <FlashOverlay store={handlers.store} geometry={geometry} />,
    // The person's own typed, cleared, pasted and cut cells (never batches or proposals).
    beforeCellCommit: (_context, commit) => {
      handlers.onCommit(commit);
      return { action: "accept" };
    },
  });
}

export default function WorkBetterOfficeSheetsEditor(props: WorkSheetsEditorProps) {
  const locale = useWorkCoworkLocale();
  const copy: WorkCoworkW3Copy = (key, ...args) => formatWorkCoworkW3Copy(key, locale, ...args);
  const translations = sheetsEngineTranslations(locale);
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
  const [initial, setInitial] = useState<
    | { readonly status: "loading" }
    | {
        readonly status: "ready";
        readonly bytes: Uint8Array;
        readonly sha256: string;
      }
    | { readonly status: "failed" }
  >({ status: "loading" });
  // The bytes the engine shows; a disk reload replaces them (the engine reopens the workbook).
  const [workbook, setWorkbook] = useState<Uint8Array | null>(null);
  const [api, setApi] = useState<XlsxAsyncEditorApi | null>(null);
  const [readOnly, setReadOnly] = useState(
    () =>
      selectWorkFileViewState(
        useWorkFileViewStore.getState().byFileKey,
        props.threadRef,
        props.relativePath,
      )?.mode === "view",
  );
  const [syncState, setSyncState] = useState<ArtifactFileSyncState>({
    conflict: false,
    saveFailed: false,
  });
  const [saving, setSaving] = useState(false);
  const [dirty, setDirty] = useState(false);
  const [conflictSha256, setConflictSha256] = useState<string>();
  const [conflictByAssistant, setConflictByAssistant] = useState(false);
  const [selectionLabel, setSelectionLabel] = useState<string | null>(null);
  const [sheetNames, setSheetNames] = useState<ReadonlyArray<string>>([]);
  const [activeSheetName, setActiveSheetName] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ReadonlyArray<PendingProposal>>([]);
  const decidingRef = useRef<Promise<void> | null>(null);
  const [deciding, setDeciding] = useState(false);
  const closingRef = useRef(false);
  const pendingDraftRef = useRef<SheetsDraft | null>(null);
  const [liveUndoHint, setLiveUndoHint] = useState(false);
  const [trackedCommands, setTrackedCommands] = useState<XlsxCommandStore | null>(null);
  const [dialog, setDialog] = useState<
    | { readonly kind: "rename"; readonly value: string; readonly touched: boolean }
    | { readonly kind: "delete"; readonly name: string }
    | null
  >(null);

  const apiRef = useRef<XlsxAsyncEditorApi | null>(null);
  const syncRef = useRef<ArtifactFileSync | null>(null);
  const readOnlyRef = useRef(readOnly);
  const registrationRef = useRef<ReturnType<typeof attachWorkEditor> | null>(null);
  const reloadRegistrationRef = useRef<(() => void) | null>(null);
  const contextRef = useRef<XlsxPluginContext<null> | null>(null);
  const [overlay] = useState(createOverlayStore);
  // Sheet catalog: names by position and ids, as the engine reported them last.
  const catalogRef = useRef<ReadonlyArray<{ readonly sheetId: string; readonly name: string }>>([]);
  const selectionRef = useRef<{
    readonly label: string;
    readonly sheetId: string;
    readonly sheetName: string;
    readonly range: SheetsCellRange;
  } | null>(null);
  const restoredRef = useRef(false);
  // Journal bookkeeping: the person's own commits, formatting and layout commands since the last
  // save, the sheet names at the last save, and whether the person changed anything.
  const commitsRef = useRef(new Map<string, SheetsCellCommit>());
  const formatsRef = useRef<SheetsFormatChange[]>([]);
  const layoutsRef = useRef<SheetsLayoutChange[]>([]);
  const baselineCatalogRef = useRef<ReadonlyArray<string> | null>(null);
  const beforeCacheRef = useRef(new Map<string, string>());
  const manualDirtyRef = useRef(false);
  const carriedEntriesRef = useRef<ReturnType<typeof sheetsJournalEntries>>([]);
  const pendingJournalRef = useRef<PendingJournal | null>(null);
  // Workbook versions the studio itself produced (loads, live edits, proposal decisions).
  const ownVersionsRef = useRef(new Set<string>());
  const liveDepthRef = useRef(0);
  const reloadingRef = useRef(false);
  const versionsDuringLiveRef = useRef<string[]>([]);
  const refusedRef = useRef(false);
  const liveUndoTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  // Bytes recovered from a failed engine session, saved before the studio steps aside.
  const recoveryRef = useRef<Uint8Array | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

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

  const refreshCatalog = async (editor: XlsxAsyncEditorApi) => {
    const result = await editor.readCells({ ranges: [] });
    if (!result.ok || apiRef.current !== editor) return catalogRef.current;
    const sheets = result.sheets.map((sheet) => ({ sheetId: sheet.sheetId, name: sheet.name }));
    catalogRef.current = sheets;
    setSheetNames(sheets.map((sheet) => sheet.name));
    return sheets;
  };

  const markManualEdit = () => {
    manualDirtyRef.current = true;
    syncRef.current?.edited();
    setDirty(true);
    updateView({ dirty: true });
    registrationRef.current?.refresh();
  };

  const selectionTarget = () => selectionRef.current?.label ?? latest.current.props.relativePath;

  const queueJournal = (entries: ReturnType<typeof sheetsJournalEntries>) => {
    const ref = latest.current.props.threadRef;
    if (ref !== undefined && entries.length > 0) queueWorkUserEdits(ref, entries);
  };

  const journalFor = (pending: PendingJournal) => {
    const path = latest.current.props.relativePath;
    const catalog = sheetCatalogChanges(
      baselineCatalogRef.current ?? pending.catalogAfter,
      pending.catalogAfter,
    );
    const entries = sheetsJournalEntries({
      path,
      commits: pending.commits,
      formats: pending.formats,
      layouts: [...pending.layouts, ...catalog.layouts],
      structures: catalog.structures,
    });
    return entries.length === 0 && pending.manual ? [sheetsOpaqueEntry(path)] : entries;
  };

  const takePendingRecords = (catalogAfter: ReadonlyArray<string>): PendingJournal => {
    const pending: PendingJournal = {
      commits: [...commitsRef.current.values()],
      formats: formatsRef.current.splice(0),
      layouts: layoutsRef.current.splice(0),
      catalogAfter,
      manual: manualDirtyRef.current,
    };
    commitsRef.current = new Map();
    manualDirtyRef.current = false;
    return pending;
  };

  const write = async (request: ArtifactWriteRequest): Promise<ArtifactWriteOutcome> => {
    const { writeFile: run, props: current } = latest.current;
    setSaving(true);
    const journal = pendingJournalRef.current;
    pendingJournalRef.current = null;
    const carried = carriedEntriesRef.current.splice(0);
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
    if (outcome.status === "saved" || outcome.status === "already_committed") {
      // The saved manual edit, as typed journal entries (plan 5.2).
      const entries = [...carried, ...(journal === null ? [] : journalFor(journal))];
      queueJournal(entries);
      if (journal !== null) baselineCatalogRef.current = journal.catalogAfter;
    } else {
      // Not saved: describe it with the next save instead.
      carriedEntriesRef.current.unshift(...carried);
      if (journal !== null) {
        for (const commit of journal.commits) {
          const key = `${commit.sheet}\u0000${commit.row}:${commit.col}`;
          if (!commitsRef.current.has(key)) commitsRef.current.set(key, commit);
        }
        formatsRef.current.unshift(...journal.formats);
        layoutsRef.current.unshift(...journal.layouts);
        manualDirtyRef.current ||= journal.manual;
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
        pendingDraftRef.current = draft ?? null;
        setInitial({ status: "ready", bytes, sha256 });
        // The engine may take the buffer into its worker; it gets its own copy.
        setWorkbook(bytes.slice());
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
    action: (context: XlsxPluginContext<null>) => Promise<T>,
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

  const flashRange = (sheetId: string, range: SheetsCellRange) => {
    overlay.set({ sheetId, range });
    if (flashTimerRef.current !== null) clearTimeout(flashTimerRef.current);
    flashTimerRef.current = setTimeout(() => overlay.set(null), HIGHLIGHT_MS);
  };

  const navigate = async (target: {
    readonly sheetId: string;
    readonly range: SheetsCellRange;
    readonly highlight: boolean;
  }): Promise<boolean> => {
    const result = await withContext((context) =>
      context.navigation.selectCells(
        {
          sheetId: target.sheetId,
          selection: {
            anchor: { row: target.range.top, col: target.range.left },
            focus: { row: target.range.bottom, col: target.range.right },
          },
        },
        { expectVersion: context.snapshot.version },
      ),
    );
    if (result === null || !result.ok) return false;
    if (target.highlight) flashRange(target.sheetId, target.range);
    return true;
  };

  /**
   * Tracks the live selection as it changes: what formatting and row commands apply to, and what
   * a live edit's `selection` must still match. Null while no cells are selected.
   */
  const trackSelection = (selection: XlsxPluginSelection) => {
    selectionRef.current = null;
    if (selection === null) return null;
    const sheetName = catalogRef.current.find((sheet) => sheet.sheetId === selection.sheetId)?.name;
    if (sheetName === undefined) return null;
    if (selection.cells === null) {
      return { sheetName, range: null };
    }
    const range = selectionRange(selection.cells);
    const label = qualifiedA1(sheetName, range);
    selectionRef.current = { label, sheetId: selection.sheetId, sheetName, range };
    return { sheetName, range, label };
  };

  /** Reports the settled selection: the panel's sheet and `Sheet!A1:B2` label. */
  const reportSelection = (selection: XlsxPluginSelection) => {
    const tracked = trackSelection(selection);
    if (!restoredRef.current) return;
    if (!tracked?.label) {
      setSelectionLabel(null);
      updateView({ selection: "" });
    }
    if (tracked === null || selection === null) return;
    const { sheetName, range } = tracked;
    try {
      const key = cursorKey(latest.current.props, sheetName);
      if (range === null) localStorage.removeItem(key);
      else localStorage.setItem(key, rangeA1(range));
    } catch {
      // Restricted storage still permits in-window restoration.
    }
    setActiveSheetName(sheetName);
    if (range === null || tracked.label === undefined) {
      updateView({ sheet: sheetName });
      return;
    }
    const label = tracked.label;
    setSelectionLabel(label);
    updateView({ sheet: sheetName, selection: label });
    // What the selected cells hold now, so a typed change can say what it replaced.
    const editor = apiRef.current;
    if (editor !== null && rangeCellCount(range) <= BEFORE_CACHE_MAX_CELLS) {
      void editor
        .readCells({
          ranges: [{ sheetId: selection.sheetId, range: { kind: "a1", a1: rangeA1(range) } }],
        })
        .then((read) => {
          if (!read.ok) return;
          const cache = beforeCacheRef.current;
          if (cache.size > 4 * BEFORE_CACHE_MAX_CELLS) cache.clear();
          read.ranges[0]?.cells.forEach((row, rowOffset) =>
            row.forEach((cell, colOffset) => {
              cache.set(
                `${sheetName}\u0000${range.top + rowOffset}:${range.left + colOffset}`,
                cell.formula === null ? cell.displayText : `=${cell.formula}`,
              );
            }),
          );
        })
        .catch(() => undefined);
    }
  };

  const recordCommand = useStableCallback((commandId: string, args: unknown) => {
    if (commandId === "insertSheet" || commandId === "deleteSheet" || commandId === "renameSheet") {
      const editor = apiRef.current;
      if (editor)
        void refreshCatalog(editor)
          .then(() => {
            if (apiRef.current === editor && contextRef.current)
              reportSelection(contextRef.current.snapshot.selection);
          })
          .catch(() => undefined);
      return;
    }
    const property = SHEETS_FORMAT_COMMAND_PROPERTIES[commandId];
    if (property !== undefined) {
      formatsRef.current.push({ target: selectionTarget(), property });
      return;
    }
    const selection = selectionRef.current;
    if (selection === null) return;
    const layout = sheetsLayoutForCommand(commandId, args, selection.sheetName, selection.range);
    if (layout !== null) layoutsRef.current.push(layout);
  });

  /** Saves the top-left visible cell as the scroll anchor that a reopen scrolls back to. */
  const reportScroll = () => {
    if (scrollTimerRef.current !== null) clearTimeout(scrollTimerRef.current);
    scrollTimerRef.current = setTimeout(() => {
      const context = contextRef.current;
      const origin = overlay.origin.current?.getBoundingClientRect();
      const geometry = context?.geometry;
      if (!restoredRef.current || origin === undefined || !geometry?.getPositionAtPoint) return;
      const position = geometry.getPositionAtPoint(origin.left + 2, origin.top + 2);
      if (position === null) return;
      const sheetName = catalogRef.current.find(
        (sheet) => sheet.sheetId === position.sheetId,
      )?.name;
      if (sheetName === undefined) return;
      updateView({
        scroll: { anchor: qualifiedA1(sheetName, cellA1(position.row, position.col)) },
      });
    }, SCROLL_REPORT_MS);
  };

  /** Reopen or relaunch: back to the saved sheet, selection and scroll position. */
  const restoreView = async () => {
    const current = latest.current.props;
    const saved = selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      current.threadRef,
      current.relativePath,
    );
    const sheets = catalogRef.current;
    const sheetIdOf = (name: string | undefined) =>
      name === undefined ? undefined : sheets.find((sheet) => sheet.name === name)?.sheetId;
    let cursor = saved?.selection;
    if (cursor === undefined && saved?.sheet !== undefined) {
      try {
        cursor = localStorage.getItem(cursorKey(current, saved.sheet)) ?? undefined;
      } catch {
        // Only the shared sheet and scroll are available.
      }
    }
    const selection = cursor === undefined ? null : parseQualifiedA1(cursor);
    const selectionSheetId = sheetIdOf(selection?.sheet ?? saved?.sheet);
    if (selection !== null && selectionSheetId !== undefined) {
      await navigate({ sheetId: selectionSheetId, range: selection.range, highlight: false });
    } else if (sheetIdOf(saved?.sheet) !== undefined) {
      await withContext((context) =>
        context.navigation.scrollToCell(
          { sheetId: sheetIdOf(saved?.sheet)!, row: 0, col: 0 },
          { expectVersion: context.snapshot.version },
        ),
      );
    }
    const scroll =
      saved?.scroll !== undefined && "anchor" in saved.scroll
        ? parseQualifiedA1(saved.scroll.anchor)
        : null;
    const scrollSheetId = sheetIdOf(scroll?.sheet);
    if (scroll !== null && scrollSheetId !== undefined && scrollSheetId === selectionSheetId) {
      await withContext((context) =>
        context.navigation.scrollToCell(
          { sheetId: scrollSheetId, row: scroll.range.top, col: scroll.range.left },
          { expectVersion: context.snapshot.version, align: "start" },
        ),
      );
    }
    restoredRef.current = true;
  };

  const highlightRequest = async () => {
    const target = latest.current.props.highlight;
    if (target === undefined || target.kind !== "cellRange") return;
    const parsed = parseQualifiedA1(target.range);
    const sheetName =
      parsed?.sheet ??
      target.sheet ??
      selectionRef.current?.sheetName ??
      catalogRef.current[0]?.name;
    const sheetId = catalogRef.current.find((sheet) => sheet.name === sheetName)?.sheetId;
    if (parsed === null || sheetId === undefined) return;
    await navigate({ sheetId, range: parsed.range, highlight: true });
  };

  const liveEdit = useStableCallback((event: WorkPanelBrokerLiveEditRequest) =>
    answerSheetsLiveEdit(
      {
        api: () =>
          reloadingRef.current || closingRef.current || decidingRef.current
            ? null
            : (apiRef.current as unknown as SheetsLiveEditorApi | null),
        sync: () => syncRef.current,
        relativePath: () => latest.current.props.relativePath,
        readOnly: () => readOnlyRef.current,
        selection: () => selectionRef.current?.label,
        activeSheetId: () =>
          selectionRef.current?.sheetId ?? contextRef.current?.snapshot.selection?.sheetId,
        navigate,
        assistantId: SHEETS_ASSISTANT_ID,
        asLiveMutation: async (mutation) => {
          liveDepthRef.current += 1;
          versionsDuringLiveRef.current = [];
          let resultVersion: string | undefined;
          try {
            const result = await mutation();
            const value = result as { version?: unknown };
            resultVersion = typeof value.version === "string" ? value.version : undefined;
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
          }
        },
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
          setProposals((previous) => [
            ...previous.filter((entry) => entry.id !== proposal.id),
            proposal,
          ]);
        },
      },
      event,
    ),
  );

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Owns the file sync controller and broker registration for the loaded workbook, and saves pending edits when the panel closes.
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
          const pending = pendingJournalRef.current;
          const hasRecords =
            manualDirtyRef.current ||
            commitsRef.current.size > 0 ||
            formatsRef.current.length > 0 ||
            layoutsRef.current.length > 0;
          if (hasRecords) {
            const names = (await refreshCatalog(editor)).map((sheet) => sheet.name);
            const next = takePendingRecords(names);
            pendingJournalRef.current =
              pending === null
                ? next
                : {
                    commits: [...pending.commits, ...next.commits],
                    formats: [...pending.formats, ...next.formats],
                    layouts: [...pending.layouts, ...next.layouts],
                    catalogAfter: next.catalogAfter,
                    manual: pending.manual || next.manual,
                  };
          }
          return new Uint8Array(bytes);
        },
        load: (bytes) => {
          reloadingRef.current = true;
          restoredRef.current = false;
          selectionRef.current = null;
          ownVersionsRef.current.clear();
          beforeCacheRef.current.clear();
          pendingJournalRef.current = null;
          pendingDraftRef.current = null;
          recoveryRef.current = null;
          setLiveUndoHint(false);
          setProposals([]);
          setWorkbook(bytes.slice());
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
          // Drain accepted grid input even when onDocumentChange hasn't reached us yet.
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
      const close = async (): Promise<SheetsDraft | null> => {
        if (!editor) return pendingDraftRef.current;
        await decidingRef.current;
        await editor.version().catch(() => undefined);
        const result = await sync.flushForClose();
        if (result.status === "clean") return null;
        // A stale write must still present the same three-way choice on reopen.
        const bytes = recoveryRef.current ?? (await editor.save());
        const journal = [...carriedEntriesRef.current];
        const pending = pendingJournalRef.current;
        const names = catalogRef.current.map((sheet) => sheet.name);
        const records = takePendingRecords(names);
        for (const part of [pending, records]) {
          if (
            part !== null &&
            (part.manual ||
              part.commits.length > 0 ||
              part.formats.length > 0 ||
              part.layouts.length > 0)
          ) {
            journal.push(...journalFor(part));
          }
        }
        return {
          bytes: new Uint8Array(bytes),
          sha256: sync.baseSha256,
          liveRequestIds: sync.pendingLiveRequestIds,
          journal,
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to and flashes the cell range a work_open_file highlight names.
  useEffect(() => {
    if (api === null || !restoredRef.current) return;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- highlightRequest reads the latest props; a repeated work_open_file request navigates again.
    void highlightRequest().catch(() => undefined);
  }, [api, props.highlight, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears the studio's timers when the editor unmounts.
  useEffect(
    () => () => {
      for (const timer of [liveUndoTimerRef, flashTimerRef, scrollTimerRef]) {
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
    } else if (ownVersionsRef.current.has(version)) {
      ownVersionsRef.current.delete(version);
    } else {
      markManualEdit();
    }
  });

  const onPluginEvent = useStableCallback(
    (context: XlsxPluginContext<null>, event: XlsxPluginEvent) => {
      contextRef.current = context;
      switch (event.type) {
        case "selection-change":
          trackSelection(event.selection);
          setActiveSheetName(
            catalogRef.current.find((sheet) => sheet.sheetId === event.selection?.sheetId)?.name ??
              null,
          );
          return;
        case "selection-settle":
          reportSelection(event.selection);
          return;
        case "layout-change":
          reportScroll();
          return;
        case "load": {
          const editor = apiRef.current;
          if (editor === null) return;
          void refreshCatalog(editor)
            .then(async (sheets) => {
              baselineCatalogRef.current ??= sheets.map((sheet) => sheet.name);
              if (!restoredRef.current) {
                await restoreView().catch(() => {
                  restoredRef.current = true;
                });
                await highlightRequest().catch(() => undefined);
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

  const onCommit = useStableCallback((commit: XlsxPluginCellCommit) => {
    const sheet = catalogRef.current.find((entry) => entry.sheetId === commit.sheetId)?.name;
    if (sheet === undefined) return;
    const commits = commitsRef.current;
    const key = `${sheet}\u0000${commit.row}:${commit.col}`;
    if (!commits.has(key) && commits.size >= SHEETS_JOURNAL_MAX_COMMITS) return;
    const before = beforeCacheRef.current.get(key);
    commits.set(key, {
      sheet,
      row: commit.row,
      col: commit.col,
      kind: commit.kind,
      input: commit.input,
      ...(before === undefined ? {} : { before }),
    });
    beforeCacheRef.current.set(key, commit.input);
  });

  const onContext = useStableCallback((context: XlsxPluginContext<null>) => {
    contextRef.current = context;
  });
  // One plugin instance for the editor's life: a new definition would restart it.
  const [plugins] = useState(() => [
    createAwarenessPlugin({ store: overlay, onContext, onEvent: onPluginEvent, onCommit }),
  ]);

  const decideProposal = async (
    { id, requestId }: PendingProposal,
    decision: "accept" | "reject",
  ) => {
    const editor = apiRef.current;
    const sync = syncRef.current;
    if (!editor || !sync || reloadingRef.current) return;
    // A just-staged proposal reaches the command store on the editor's next refresh.
    for (let attempt = 0; attempt < 20; attempt += 1) {
      const command = decision === "accept" ? "proposalAccept" : "proposalReject";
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
    const execute = async () => {
      if (
        editor !== apiRef.current ||
        reloadingRef.current ||
        (decision === "accept" && readOnlyRef.current)
      )
        throw new Error("Proposal target changed");
      // Keep manual input during the refresh wait. Only the decision itself is assistant work.
      liveDepthRef.current += 1;
      try {
        const result =
          decision === "accept"
            ? await editor.commands.execute("proposalAccept", { proposalId: id })
            : await editor.commands.execute("proposalReject", { proposalId: id });
        if (!result.ok || result.status !== "executed") throw new Error("Proposal not applied");
      } finally {
        liveDepthRef.current -= 1;
        versionsDuringLiveRef.current = [];
      }
    };
    if (decision === "accept") {
      await sync.executeLiveRequest(requestId, execute, "accept");
      setDirty(true);
      updateView({ dirty: true });
      registrationRef.current?.refresh();
    } else await execute();
    setProposals((previous) => previous.filter((entry) => entry.id !== id));
    toastManager.add({
      type: "success",
      title:
        decision === "accept"
          ? copy("work.cowork.w3.sheets.proposalAcceptedToast")
          : copy("work.cowork.w3.sheets.proposalRejectedToast"),
    });
  };

  const decideProposals = (decision: "accept" | "reject") => {
    if (decidingRef.current || liveDepthRef.current > 0) return;
    setDeciding(true);
    decidingRef.current = (async () => {
      for (const proposal of proposals) await decideProposal(proposal, decision);
    })()
      .catch(() => {
        // A refused input leaves the proposal in place for another attempt.
      })
      .finally(() => {
        decidingRef.current = null;
        setDeciding(false);
      });
  };

  const renameValidation = (value: string): string | null => {
    const name = value.trim();
    if (name.length === 0) return copy("work.cowork.w3.sheets.sheetNameEmptyError");
    if (
      sheetNames.some(
        (existing) => existing.toLowerCase() === name.toLowerCase() && existing !== activeSheetName,
      )
    ) {
      return copy("work.cowork.w3.sheets.sheetNameDuplicateError");
    }
    return null;
  };

  const runCommand = async (run: (store: XlsxCommandStore) => Promise<unknown>) => {
    const store = trackedCommands;
    if (store === null || readOnly) return;
    await run(store);
  };

  const fileName = displayFileName(props.relativePath);
  if (initial.status !== "ready" || workbook === null) {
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
  const lastSheet = sheetNames.length <= 1;
  const proposalCells = proposals.reduce((count, proposal) => count + proposal.count, 0);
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
  const renameError = dialog?.kind === "rename" ? renameValidation(dialog.value) : null;

  return (
    <div
      className="flex min-h-0 flex-1 flex-col"
      data-work-sheets-studio=""
      data-work-relative-path={props.relativePath}
      data-read-only={readOnly ? "" : undefined}
      onKeyDownCapture={(event) => {
        if (!(event.metaKey || event.ctrlKey) || event.altKey || readOnly) return;
        const key = event.key.toLowerCase();
        if (key === "b") recordCommand("bold", null);
        else if (key === "i") recordCommand("italic", null);
      }}
    >
      <div className="flex shrink-0 flex-wrap items-center gap-2 border-b border-border/60 bg-background px-3 py-1.5">
        {selectionLabel === null ? null : (
          <Badge
            variant="outline"
            aria-label={copy("work.cowork.w3.sheets.selectionRangeAriaLabel", selectionLabel)}
            data-work-sheets-selection={selectionLabel}
          >
            {copy("work.cowork.w3.sheets.selectionRangeBadge", selectionLabel)}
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
            variant={readOnly ? "secondary" : "ghost"}
            aria-pressed={readOnly}
            onClick={() => setReadOnly((value) => !value)}
            data-work-sheets-read-only-toggle=""
          >
            <LockIcon />
            {copy("work.cowork.w3.common.readOnlyBadge")}
          </Button>
        </div>
      </div>
      {readOnly ? null : (
        <XlsxCommandProvider commands={trackedCommands}>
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
              <ToolbarGroup label={copy("work.cowork.w3.sheets.numberFormatLabel")}>
                <ToolbarCommand id="numberFormat" />
                <ToolbarCommand id="decimalPlaces" args={{ direction: "decrease" }} />
                <ToolbarCommand id="decimalPlaces" args={{ direction: "increase" }} />
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup label={translations.toolbar?.groups?.font ?? ""}>
                <ToolbarCommand id="fontFamily" />
                <ToolbarCommand id="fontSize" />
                <ToolbarCommand id="bold" />
                <ToolbarCommand id="italic" />
                <ToolbarCommand id="strikethrough" />
                <ToolbarCommand id="textColor" />
                <ToolbarCommand id="fillColor" />
              </ToolbarGroup>
              <ToolbarSeparator />
              <ToolbarGroup label={copy("work.cowork.w3.sheets.formatAlignLabel")}>
                <ToolbarCommand id="borderPreset" />
                <ToolbarCommand id="merge" />
                <ToolbarCommand id="horizontalAlignment" />
                <ToolbarCommand id="textWrapping" />
              </ToolbarGroup>
            </EditorToolbar.Toolbar>
          </EditorToolbar>
        </XlsxCommandProvider>
      )}
      {readOnly ? null : (
        <div
          className="flex shrink-0 flex-wrap items-center gap-1 border-b border-border/60 bg-background px-3 py-1"
          role="toolbar"
          aria-label={copy("work.cowork.w3.sheets.sheetTabsLabel")}
        >
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              void runCommand((store) => store.execute("insertRows", { position: "above" }))
            }
            data-work-sheets-insert-row=""
          >
            <Rows3Icon />
            {copy("work.cowork.w3.sheets.insertRowAction")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            onClick={() =>
              void runCommand((store) => store.execute("insertColumns", { position: "left" }))
            }
            data-work-sheets-insert-column=""
          >
            <Columns2Icon />
            {copy("work.cowork.w3.sheets.insertColumnAction")}
          </Button>
          <span className="mx-1 h-4 w-px bg-border" aria-hidden />
          <Button
            size="xs"
            variant="ghost"
            onClick={() => void runCommand((store) => store.execute("insertSheet", null))}
            data-work-sheets-add-sheet=""
          >
            <PlusIcon />
            {copy("work.cowork.w3.sheets.addSheetAction")}
          </Button>
          <Button
            size="xs"
            variant="ghost"
            disabled={activeSheetName === null}
            onClick={() =>
              setDialog({ kind: "rename", value: activeSheetName ?? "", touched: false })
            }
            data-work-sheets-rename-sheet=""
          >
            <PencilIcon />
            {copy("work.cowork.w3.sheets.renameSheetAction")}
          </Button>
          <Tooltip>
            <TooltipTrigger
              render={
                <Button
                  size="xs"
                  variant="ghost"
                  aria-disabled={lastSheet || activeSheetName === null}
                  aria-description={
                    lastSheet ? copy("work.cowork.w3.sheets.lastSheetDeleteError") : undefined
                  }
                  onClick={() => {
                    if (lastSheet || activeSheetName === null) return;
                    setDialog({ kind: "delete", name: activeSheetName });
                  }}
                  data-work-sheets-delete-sheet=""
                />
              }
            >
              <Trash2Icon />
              {copy("work.cowork.w3.sheets.deleteSheetAction")}
            </TooltipTrigger>
            {lastSheet ? (
              <TooltipPopup>{copy("work.cowork.w3.sheets.lastSheetDeleteError")}</TooltipPopup>
            ) : null}
          </Tooltip>
        </div>
      )}
      {conflictOrNotice}
      {proposals.length > 0 ? (
        <div
          role="region"
          aria-label={copy("work.cowork.w3.sheets.proposalBannerTitle")}
          className="flex shrink-0 flex-wrap items-center gap-2 border-b border-info/20 bg-info/6 px-3 py-1.5 text-xs"
          data-work-sheets-proposal-bar=""
        >
          <span className="font-medium">{copy("work.cowork.w3.sheets.proposalBannerTitle")}</span>
          <span className="text-muted-foreground">
            {copy(
              "work.cowork.w3.sheets.proposalBannerRange",
              proposals.map((p) => p.range).join(", "),
            )}
          </span>
          <Badge variant="info" data-work-sheets-proposal-cells={proposalCells}>
            {countedW3Copy(
              locale,
              proposalCells,
              "work.cowork.w3.sheets.proposalCellsSingle",
              "work.cowork.w3.sheets.proposalCellsCount",
            )}
          </Badge>
          <div className="ms-auto flex items-center gap-1">
            <Button
              size="xs"
              variant="outline"
              disabled={readOnly || deciding}
              onClick={() => decideProposals("accept")}
              data-work-sheets-accept=""
            >
              <CheckIcon />
              {copy("work.cowork.w3.sheets.acceptChangesAction")}
            </Button>
            <Button
              size="xs"
              variant="outline"
              disabled={deciding}
              onClick={() => decideProposals("reject")}
              data-work-sheets-reject=""
            >
              <XIcon />
              {copy("work.cowork.w3.sheets.rejectChangesAction")}
            </Button>
          </div>
        </div>
      ) : null}
      {liveUndoHint ? (
        <div
          role="status"
          className="flex shrink-0 items-center gap-2 border-b border-border/60 bg-muted/40 px-3 py-1 text-xs text-muted-foreground"
          data-work-sheets-live-undo-hint=""
        >
          <InfoIcon className="size-3.5" />
          {copy("work.cowork.w3.common.liveUndoHint", undoChord)}
        </div>
      ) : null}
      <WorkerHost rootRef={workerRoot} onError={() => refuse("render")}>
        <div className="flex min-h-0 flex-1 flex-col" data-work-sheets-grid="">
          <XlsxEditor
            file={workbook}
            fileName={fileName}
            className="min-h-0 flex-1"
            style={{ height: "100%" }}
            readOnly={readOnly}
            remoteFonts="off"
            i18n={translations}
            showSheetHeaders
            fillHandle
            allowHostProposals
            downloadOnSave={false}
            toolbar={
              <EditorToolbar mode="commands" className="shrink-0">
                {/* The formula bar grows along a row; the toolbar slot stacks rows. */}
                <div
                  className="flex min-w-0 items-center px-2 py-1"
                  data-work-sheets-formula-bar=""
                  aria-label={copy("work.cowork.w3.sheets.formulaBarLabel")}
                  role="group"
                >
                  <EditorToolbar.FormulaBar />
                </div>
              </EditorToolbar>
            }
            onSaveRequest={() => {
              void syncRef.current?.flush();
              return false;
            }}
            onDocumentChange={(change) => onDocumentChange(change.version)}
            plugins={plugins}
            onReady={(ready) => {
              const draft = pendingDraftRef.current;
              apiRef.current = ready;
              setApi(ready);
              setTrackedCommands(trackCommands(ready.commands, recordCommand));
              if (reloadingRef.current) {
                // A reload reopened the workbook: nothing typed since belongs to the old bytes.
                reloadingRef.current = false;
                versionsDuringLiveRef.current = [];
                commitsRef.current = new Map();
                formatsRef.current = [];
                layoutsRef.current = [];
                carriedEntriesRef.current = [];
                manualDirtyRef.current = false;
                baselineCatalogRef.current = null;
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
                if (apiRef.current === ready) apiRef.current = null;
              };
            }}
            onError={() => {
              // A failed engine session or a workbook it cannot open refuses; other reports
              // (a refused cell entry, say) are the editor's own and stay in it.
              const editor = apiRef.current;
              if (editor !== null && editor.failure === null) return;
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
      <ConfirmDialog
        open={dialog?.kind === "rename"}
        testId="rename"
        title={copy("work.cowork.w3.sheets.renameSheetAction")}
        confirmLabel={copy("work.cowork.w3.sheets.renameSheetAction")}
        cancelLabel={copy("work.cowork.w3.common.cancelAction")}
        confirmDisabled={renameError !== null}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          if (dialog?.kind !== "rename") return;
          const name = dialog.value.trim();
          setDialog(null);
          if (name === activeSheetName) return;
          void runCommand((store) => store.execute("renameSheet", { name }));
        }}
      >
        <span className="flex flex-col gap-1.5">
          <input
            autoFocus
            value={dialog?.kind === "rename" ? dialog.value : ""}
            onChange={(event) =>
              setDialog({ kind: "rename", value: event.target.value, touched: true })
            }
            placeholder={copy("work.cowork.w3.sheets.renameSheetPlaceholder")}
            aria-label={copy("work.cowork.w3.sheets.renameSheetPlaceholder")}
            aria-invalid={renameError !== null}
            className="h-8 rounded-md border border-input bg-background px-2 text-sm text-foreground outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-inset"
          />
          {renameError !== null && dialog?.kind === "rename" && dialog.touched ? (
            <span role="alert" className="text-xs text-destructive-foreground">
              {renameError}
            </span>
          ) : null}
        </span>
      </ConfirmDialog>
      <ConfirmDialog
        open={dialog?.kind === "delete"}
        testId="delete"
        title={copy(
          "work.cowork.w3.sheets.deleteSheetConfirmTitle",
          dialog?.kind === "delete" ? dialog.name : "",
        )}
        body={copy("work.cowork.w3.sheets.deleteSheetConfirmBody")}
        confirmLabel={copy("work.cowork.w3.sheets.deleteSheetAction")}
        cancelLabel={copy("work.cowork.w3.common.cancelAction")}
        onCancel={() => setDialog(null)}
        onConfirm={() => {
          setDialog(null);
          void runCommand((store) => store.execute("deleteSheet", null));
        }}
      />
    </div>
  );
}
