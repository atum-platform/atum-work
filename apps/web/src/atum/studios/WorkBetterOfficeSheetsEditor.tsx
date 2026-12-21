/**
 * Sheets studio editor: BetterOffice's spreadsheet editor (Apache-2.0, unmodified) wired to
 * `useWorkStudioSession`, awareness and typed journal entries (5.2), and bound live edits (5.5).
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
import type { WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import {
  CheckIcon,
  Columns2Icon,
  LockIcon,
  PencilIcon,
  PlusIcon,
  Rows3Icon,
  Trash2Icon,
  XIcon,
} from "lucide-react";
import { useEffect, useLayoutEffect, useRef, useState, useSyncExternalStore } from "react";

import { Badge } from "~/components/ui/badge";
import { Button } from "~/components/ui/button";
import { toastManager } from "~/components/ui/toast";
import { Tooltip, TooltipPopup, TooltipTrigger } from "~/components/ui/tooltip";
import { useStableCallback } from "~/hooks/useStableCallback";
import { isMacPlatform } from "~/lib/utils";

import { useWorkCoworkLocale } from "../workCoworkW2bCopy";
import {
  countedW3Copy,
  formatWorkCoworkW3Copy,
  shortcutChord,
  type WorkCoworkW3Copy,
} from "../workCoworkW3Copy";
import { selectWorkFileViewState, useWorkFileViewStore } from "../workPanel";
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

// No font request may leave the machine: workbook fonts come from the bundled packs only.
configureFontCdn({ baseUrl: false });

/** Who proposals are staged as (BetterOffice shows it on each proposal card). */
export const SHEETS_ASSISTANT_ID = "Atum Assistant";
const HIGHLIGHT_MS = 1_600;
const SCROLL_REPORT_MS = 400;
/** Cells whose current input the studio reads when selected, for `before` journal samples. */
const BEFORE_CACHE_MAX_CELLS = 64;

export interface WorkSheetsEditorProps extends WorkOfficeStudioBaseProps {
  /** The editor could not open or keep this file; the studio hands it to the viewer. */
  readonly onRefused: (reason: string) => void;
}

type SheetsJournalEntry = ReturnType<typeof sheetsJournalEntries>[number];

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
  const latestProps = useRef(props);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Keeps latest props readable inside long-lived editor callbacks.
  useEffect(() => {
    latestProps.current = props;
  });

  const session = useWorkStudioSession<XlsxAsyncEditorApi, SheetsJournalEntry>({
    kind: "sheets",
    props,
    requireApiForRevisionCheck: true,
  });

  const [workbook, setWorkbook] = useState<Uint8Array | null>(null);
  const [readOnly, setReadOnly] = useState(
    () =>
      selectWorkFileViewState(
        useWorkFileViewStore.getState().byFileKey,
        props.threadRef,
        props.relativePath,
      )?.mode === "view",
  );
  const [selectionLabel, setSelectionLabel] = useState<string | null>(null);
  const [sheetNames, setSheetNames] = useState<ReadonlyArray<string>>([]);
  const [activeSheetName, setActiveSheetName] = useState<string | null>(null);
  const [proposals, setProposals] = useState<ReadonlyArray<PendingProposal>>([]);
  const decidingRef = useRef<Promise<void> | null>(null);
  const [deciding, setDeciding] = useState(false);
  const [trackedCommands, setTrackedCommands] = useState<XlsxCommandStore | null>(null);
  const [dialog, setDialog] = useState<
    | { readonly kind: "rename"; readonly value: string; readonly touched: boolean }
    | { readonly kind: "delete"; readonly name: string }
    | null
  >(null);

  const readOnlyRef = useRef(readOnly);
  const contextRef = useRef<XlsxPluginContext<null> | null>(null);
  const [overlay] = useState(createOverlayStore);
  const catalogRef = useRef<ReadonlyArray<{ readonly sheetId: string; readonly name: string }>>([]);
  const selectionRef = useRef<{
    readonly label: string;
    readonly sheetId: string;
    readonly sheetName: string;
    readonly range: SheetsCellRange;
  } | null>(null);
  const restoredRef = useRef(false);
  const commitsRef = useRef(new Map<string, SheetsCellCommit>());
  const formatsRef = useRef<SheetsFormatChange[]>([]);
  const layoutsRef = useRef<SheetsLayoutChange[]>([]);
  const baselineCatalogRef = useRef<ReadonlyArray<string> | null>(null);
  const beforeCacheRef = useRef(new Map<string, string>());
  const carriedEntriesRef = useRef<SheetsJournalEntry[]>([]);
  const pendingJournalRef = useRef<PendingJournal | null>(null);
  const flashTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const scrollTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);

  const refreshCatalog = async (editor: XlsxAsyncEditorApi) => {
    const result = await editor.readCells({ ranges: [] });
    if (!result.ok || session.getApi() !== editor) return catalogRef.current;
    const sheets = result.sheets.map((sheet) => ({ sheetId: sheet.sheetId, name: sheet.name }));
    catalogRef.current = sheets;
    setSheetNames(sheets.map((sheet) => sheet.name));
    return sheets;
  };

  const selectionTarget = () => selectionRef.current?.label ?? latestProps.current.relativePath;

  const journalFor = (pending: PendingJournal) => {
    const path = latestProps.current.relativePath;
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
      manual: session.isManualDirty(),
    };
    commitsRef.current = new Map();
    session.setManualDirty(false);
    return pending;
  };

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

  const liveEdit = useStableCallback((event: WorkPanelBrokerLiveEditRequest) =>
    answerSheetsLiveEdit(
      {
        api: () =>
          session.isReloading() || session.isClosing() || decidingRef.current
            ? null
            : (session.getApi() as unknown as SheetsLiveEditorApi | null),
        sync: () => session.getSync(),
        relativePath: () => latestProps.current.relativePath,
        readOnly: () => readOnlyRef.current,
        selection: () => selectionRef.current?.label,
        activeSheetId: () =>
          selectionRef.current?.sheetId ?? contextRef.current?.snapshot.selection?.sheetId,
        navigate,
        assistantId: SHEETS_ASSISTANT_ID,
        asLiveMutation: (mutation) => session.runLiveMutation(mutation),
        onApplied: session.handleLiveApplied,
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

  useBindWorkStudioHandlers(session, {
    onInitialLoaded: ({ bytes }) => {
      setWorkbook(bytes.slice());
    },
    serialize: async () => {
      const recovered = session.getRecoveryBytes();
      if (recovered !== null) return recovered;
      const editor = session.getApi();
      if (editor === null || session.isReloading()) return null;
      const bytes = await editor.save();
      const pending = pendingJournalRef.current;
      const hasRecords =
        session.isManualDirty() ||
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
    serializeForConflict: async () => {
      const bytes = await session.getApi()?.save();
      return bytes ? new Uint8Array(bytes) : null;
    },
    beforeWrite: () => {
      const journal = pendingJournalRef.current;
      pendingJournalRef.current = null;
      const carried = carriedEntriesRef.current.splice(0);
      return { journal, carried };
    },
    afterWrite: (outcome, token) => {
      const { journal, carried } = token as {
        readonly journal: PendingJournal | null;
        readonly carried: SheetsJournalEntry[];
      };
      if (outcome.status === "saved" || outcome.status === "already_committed") {
        const entries = [...carried, ...(journal === null ? [] : journalFor(journal))];
        session.queueJournal(entries);
        if (journal !== null) baselineCatalogRef.current = journal.catalogAfter;
      } else {
        carriedEntriesRef.current.unshift(...carried);
        if (journal !== null) {
          for (const commit of journal.commits) {
            const key = `${commit.sheet}\u0000${commit.row}:${commit.col}`;
            if (!commitsRef.current.has(key)) commitsRef.current.set(key, commit);
          }
          formatsRef.current.unshift(...journal.formats);
          layoutsRef.current.unshift(...journal.layouts);
          if (journal.manual) session.setManualDirty(true);
        }
      }
    },
    reloadMode: {
      kind: "prop",
      onBeforeStart: () => {
        restoredRef.current = false;
        selectionRef.current = null;
        beforeCacheRef.current.clear();
        pendingJournalRef.current = null;
        setProposals([]);
      },
      onApplyBytes: (bytes) => setWorkbook(bytes),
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
    },
  });

  const trackSelection = (selection: XlsxPluginSelection) => {
    selectionRef.current = null;
    if (selection === null) return null;
    const sheetName = catalogRef.current.find((sheet) => sheet.sheetId === selection.sheetId)?.name;
    if (sheetName === undefined) return null;
    if (selection.cells === null) return { sheetName, range: null };
    const range = selectionRange(selection.cells);
    const label = qualifiedA1(sheetName, range);
    selectionRef.current = { label, sheetId: selection.sheetId, sheetName, range };
    return { sheetName, range, label };
  };

  const reportSelection = (selection: XlsxPluginSelection) => {
    const tracked = trackSelection(selection);
    if (!restoredRef.current) return;
    if (!tracked?.label) {
      setSelectionLabel(null);
      session.updateView({ selection: "" });
    }
    if (tracked === null || selection === null) return;
    const { sheetName, range } = tracked;
    try {
      const key = cursorKey(latestProps.current, sheetName);
      if (range === null) localStorage.removeItem(key);
      else localStorage.setItem(key, rangeA1(range));
    } catch {
      // Restricted storage still permits in-window restoration.
    }
    setActiveSheetName(sheetName);
    if (range === null || tracked.label === undefined) {
      session.updateView({ sheet: sheetName });
      return;
    }
    const label = tracked.label;
    setSelectionLabel(label);
    session.updateView({ sheet: sheetName, selection: label });
    const editor = session.getApi();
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
      const editor = session.getApi();
      if (editor) {
        void refreshCatalog(editor)
          .then(() => {
            if (session.getApi() === editor && contextRef.current) {
              reportSelection(contextRef.current.snapshot.selection);
            }
          })
          .catch(() => undefined);
      }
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
      session.updateView({
        scroll: { anchor: qualifiedA1(sheetName, cellA1(position.row, position.col)) },
      });
    }, SCROLL_REPORT_MS);
  };

  const restoreView = async () => {
    const current = latestProps.current;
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
    const target = latestProps.current.highlight;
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

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scrolls to and flashes the cell range a work_open_file highlight names.
  useEffect(() => {
    if (session.api === null || !restoredRef.current) return;
    // oxlint-disable-next-line react/exhaustive-effect-dependencies -- highlightRequest reads latest props; repeated requests navigate again.
    void highlightRequest().catch(() => undefined);
  }, [session.api, props.highlight, props.navigationRequestId]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Clears Sheets-specific timers on unmount.
  useEffect(
    () => () => {
      for (const timer of [flashTimerRef, scrollTimerRef]) {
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
    session.handleDocumentVersion(version, { includeReloading: true });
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
          const editor = session.getApi();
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
  const [plugins] = useState(() => [
    createAwarenessPlugin({ store: overlay, onContext, onEvent: onPluginEvent, onCommit }),
  ]);

  const decideProposal = async (
    { id, requestId }: PendingProposal,
    decision: "accept" | "reject",
  ) => {
    const editor = session.getApi();
    const sync = session.getSync();
    if (!editor || !sync || session.isReloading()) return;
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
    const execute = () =>
      session.runWithinLiveDepth(async () => {
        if (
          editor !== session.getApi() ||
          session.isReloading() ||
          (decision === "accept" && readOnlyRef.current)
        )
          throw new Error("Proposal target changed");
        const result =
          decision === "accept"
            ? await editor.commands.execute("proposalAccept", { proposalId: id })
            : await editor.commands.execute("proposalReject", { proposalId: id });
        if (!result.ok || result.status !== "executed") throw new Error("Proposal not applied");
      });
    if (decision === "accept") {
      await sync.executeLiveRequest(requestId, execute, "accept");
      session.markLiveDirty();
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
    if (decidingRef.current || session.isLiveActive()) return;
    setDeciding(true);
    decidingRef.current = (async () => {
      for (const proposal of proposals) await decideProposal(proposal, decision);
    })()
      .catch(() => undefined)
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

  if (session.initial.status !== "ready" || workbook === null) {
    return (
      <StudioLoading
        kind="sheets"
        label={copy("work.cowork.w3.common.loadingNamedFile", session.fileName)}
      />
    );
  }

  const undoChord = shortcutChord("Z", isMacPlatform(navigator.platform) ? "Mac" : "other");
  const lastSheet = sheetNames.length <= 1;
  const proposalCells = proposals.reduce((count, proposal) => count + proposal.count, 0);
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
          <StudioSaveStatus
            kind="sheets"
            status={session.saveStatus}
            onRetry={session.flushSync}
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
      <StudioConflictBanner
        relativePath={props.relativePath}
        fileName={session.fileName}
        {...session.conflict}
      />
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
      {session.liveUndoHint ? (
        <StudioLiveUndoHint kind="sheets" undoChord={undoChord} copy={copy} />
      ) : null}
      <StudioWorkerHost rootRef={session.workerRoot} onError={() => session.refuse("render")}>
        <div className="flex min-h-0 flex-1 flex-col" data-work-sheets-grid="">
          <XlsxEditor
            file={workbook}
            fileName={session.fileName}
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
              session.flushSync();
              return false;
            }}
            onDocumentChange={(change) => onDocumentChange(change.version)}
            plugins={plugins}
            onReady={(ready) => {
              const draft = session.getPendingDraft();
              session.setReadyApi(ready);
              setTrackedCommands(trackCommands(ready.commands, recordCommand));
              const dispatchedQueued = session.finishPropReload(() => {
                commitsRef.current = new Map();
                formatsRef.current = [];
                layoutsRef.current = [];
                carriedEntriesRef.current = [];
                baselineCatalogRef.current = null;
              });
              if (!dispatchedQueued) {
                session.resumeDraftOnReady(draft, (journal) => {
                  carriedEntriesRef.current = [...journal];
                });
              }
              return () => {
                session.clearApiIfCurrent(ready);
              };
            }}
            onError={() => {
              const editor = session.getApi();
              session.handleEngineRecoveryError(
                editor === null || editor.failure !== null,
                editor === null ? undefined : () => editor.recoverySave(),
              );
            }}
          />
        </div>
      </StudioWorkerHost>
      <StudioConfirmDialog
        open={dialog?.kind === "rename"}
        popupDataAttr={{ "data-work-sheets-dialog": "rename" }}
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
      </StudioConfirmDialog>
      <StudioConfirmDialog
        open={dialog?.kind === "delete"}
        popupDataAttr={{ "data-work-sheets-dialog": "delete" }}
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
