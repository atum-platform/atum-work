import {
  WORK_THREAD_VIEW_STATE_MAX_BYTES,
  WORK_THREAD_VIEW_STATE_MAX_FILES,
  WORK_THREAD_VIEW_STATE_MAX_SURFACES,
  WORK_THREAD_VIEW_STATE_MAX_USER_EDITS,
  WORK_THREAD_VIEW_STATE_VERSION,
  WORK_USER_EDITS_MAX_BYTES,
  ThreadWorkspaceState,
  WorkPanelReportError,
  type ActivePanelContext,
  type IsoDateTime,
  type ThreadId,
  type WorkFileViewState,
  type WorkPanelOpenRequest,
  type WorkPanelPresence,
  type WorkPanelRenamedEvent,
  type WorkPanelReportInput,
  type WorkPanelReportResult,
  type WorkPanelStreamEvent,
  type WorkPanelSurface,
  type WorkPanelViewState,
  type WorkUserEditCollapsedSummary,
  type WorkUserEditEntry,
  type WorkUserEditInput,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

const MAX_TRACKED_THREADS = 512;
const MAX_OPEN_FILE_PATHS = 32;
const utf8ByteLength = (value: string): number => Buffer.byteLength(value, "utf8");
const decodeThreadWorkspaceState = Schema.decodeUnknownOption(ThreadWorkspaceState);

const EMPTY_PANEL_VIEW: WorkPanelViewState = {
  isOpen: false,
  maximized: false,
  activeSurfaceId: null,
  surfaces: [],
};

const makeEmptyWorkspaceState = (revision = 0): ThreadWorkspaceState => ({
  version: WORK_THREAD_VIEW_STATE_VERSION,
  revision,
  panel: {
    ...EMPTY_PANEL_VIEW,
    surfaces: [],
  },
  files: {},
  userEdits: [],
  journalAckedSeq: 0,
});

const sanitizeSurfaces = (
  surfaces: ReadonlyArray<WorkPanelSurface>,
): ReadonlyArray<WorkPanelSurface> => {
  const seen = new Set<string>();
  const sanitized: WorkPanelSurface[] = [];
  for (const surface of surfaces) {
    if (seen.has(surface.id)) continue;
    if (surface.kind === "file") {
      const relativePath = surface.relativePath.trim();
      if (
        relativePath.length === 0 ||
        relativePath.length > 1024 ||
        surface.id.startsWith("attachment:")
      ) {
        continue;
      }
      seen.add(surface.id);
      sanitized.push({
        id: surface.id,
        kind: "file",
        relativePath,
        ...(surface.tabMode === "preview" ? { tabMode: "preview" as const } : {}),
        ...(surface.folderTrail !== undefined && surface.folderTrail.trim().length > 0
          ? { folderTrail: surface.folderTrail.trim() }
          : {}),
        ...(surface.documentTitle !== undefined && surface.documentTitle.trim().length > 0
          ? { documentTitle: surface.documentTitle.trim() }
          : {}),
      });
    } else if (surface.kind === "files") {
      seen.add("files");
      sanitized.push({
        id: "files",
        kind: "files",
        ...(surface.folderTrail !== undefined && surface.folderTrail.trim().length > 0
          ? { folderTrail: surface.folderTrail.trim() }
          : {}),
      });
    } else if (surface.kind === "preview") {
      seen.add(surface.id);
      sanitized.push({
        id: surface.id,
        kind: "preview",
        ...(surface.url !== undefined && surface.url.trim().length > 0
          ? { url: surface.url.trim() }
          : {}),
      });
    } else if (surface.kind === "thread") {
      seen.add(surface.id);
      sanitized.push({
        id: surface.id,
        kind: "thread",
        threadId: surface.threadId,
      });
    }
    if (sanitized.length >= WORK_THREAD_VIEW_STATE_MAX_SURFACES) break;
  }
  return sanitized;
};

const sanitizePanelView = (panel: WorkPanelViewState): WorkPanelViewState => {
  const surfaces = sanitizeSurfaces(panel.surfaces);
  const surfaceIds = new Set(surfaces.map((surface) => surface.id));
  const activeSurfaceId =
    panel.activeSurfaceId !== null && surfaceIds.has(panel.activeSurfaceId)
      ? panel.activeSurfaceId
      : (surfaces[0]?.id ?? null);
  return {
    isOpen: panel.isOpen,
    maximized: panel.maximized,
    ...(panel.widthPx !== undefined && Number.isSafeInteger(panel.widthPx) && panel.widthPx > 0
      ? { widthPx: panel.widthPx }
      : {}),
    activeSurfaceId,
    surfaces,
  };
};

const sanitizeFileViewState = (
  existing: WorkFileViewState | undefined,
  patch: WorkFileViewState,
): WorkFileViewState => {
  const merged: {
    slide?: number;
    slideCount?: number;
    page?: number;
    sheet?: string;
    scroll?: NonNullable<WorkFileViewState["scroll"]>;
    zoom?: number;
    selection?: string;
    mode?: NonNullable<WorkFileViewState["mode"]>;
    dirty?: boolean;
    baseSha256?: string;
    documentTitle?: string;
  } = { ...existing };
  if (patch.slide !== undefined) merged.slide = patch.slide;
  if (patch.slideCount !== undefined) merged.slideCount = patch.slideCount;
  if (patch.page !== undefined) merged.page = patch.page;
  if (patch.sheet !== undefined) merged.sheet = patch.sheet;
  if (patch.scroll !== undefined) merged.scroll = patch.scroll;
  if (patch.zoom !== undefined) merged.zoom = patch.zoom;
  // Selection belongs only to the live connection.
  delete merged.selection;
  if (patch.mode !== undefined) merged.mode = patch.mode;
  if (patch.dirty !== undefined) merged.dirty = patch.dirty;
  if (patch.baseSha256 !== undefined) merged.baseSha256 = patch.baseSha256;
  if (patch.documentTitle !== undefined) merged.documentTitle = patch.documentTitle;
  return merged;
};

const applyFilesPatchWithLru = (
  existing: Readonly<Record<string, WorkFileViewState>>,
  patch: Readonly<Record<string, WorkFileViewState | null>> | undefined,
  openFilePaths: ReadonlySet<string>,
): Record<string, WorkFileViewState> => {
  const ordered = new Map<string, WorkFileViewState>(Object.entries(existing));
  if (patch !== undefined) {
    for (const [rawPath, value] of Object.entries(patch)) {
      const path = rawPath.trim();
      if (path.length === 0 || path.length > 1024) continue;
      if (value === null) {
        ordered.delete(path);
        continue;
      }
      const prev = ordered.get(path);
      // Touch entry to the end of the insertion-ordered Map to maintain LRU recency.
      ordered.delete(path);
      ordered.set(path, sanitizeFileViewState(prev, value));
    }
  }
  while (ordered.size > WORK_THREAD_VIEW_STATE_MAX_FILES) {
    // Prefer evicting oldest entries that are not currently open as tabs; otherwise evict oldest overall.
    let evicted = false;
    for (const key of ordered.keys()) {
      if (!openFilePaths.has(key)) {
        ordered.delete(key);
        evicted = true;
        break;
      }
    }
    if (!evicted) {
      const oldest = ordered.keys().next().value;
      if (oldest === undefined) break;
      ordered.delete(oldest);
    }
  }
  return Object.fromEntries(ordered);
};

const isCollapsedUserEdit = (
  entry: WorkUserEditEntry,
): entry is WorkUserEditEntry & { readonly summary: WorkUserEditCollapsedSummary } =>
  typeof entry.summary === "object" &&
  entry.summary !== null &&
  !Array.isArray(entry.summary) &&
  (entry.summary as { readonly kind?: unknown }).kind === "collapsed";

const makeCollapsedUserEdit = (
  path: string,
  count: number,
  seq: number,
  at: IsoDateTime,
): WorkUserEditEntry => ({
  seq,
  path,
  at,
  summary: {
    kind: "collapsed",
    path,
    count,
    text: `${count} earlier ${count === 1 ? "edit" : "edits"} to ${path}`,
  },
});

/**
 * Bounds the `userEdits` journal to at most 200 entries and 16 KiB UTF-8 bytes.
 * On overflow, collapses the oldest entries for a file into a single
 * `"N earlier edits to <file>"` summary rather than dropping edits silently.
 */
export function collapseUserEditsToBounds(
  entries: ReadonlyArray<WorkUserEditEntry>,
  options?: { readonly maxEntries?: number | undefined; readonly maxBytes?: number | undefined },
): ReadonlyArray<WorkUserEditEntry> {
  const maxEntries = options?.maxEntries ?? WORK_THREAD_VIEW_STATE_MAX_USER_EDITS;
  const maxBytes = options?.maxBytes ?? WORK_USER_EDITS_MAX_BYTES;
  const list = [...entries].toSorted((a, b) => a.seq - b.seq);

  const withinBounds = () =>
    list.length <= maxEntries && utf8ByteLength(JSON.stringify(list)) <= maxBytes;

  while (!withinBounds()) {
    const firstUncollapsedIdx = list.findIndex((entry) => !isCollapsedUserEdit(entry));
    if (firstUncollapsedIdx !== -1) {
      const target = list[firstUncollapsedIdx]!;
      const priorCollapsedIdx = list.findIndex(
        (entry, idx) =>
          idx < firstUncollapsedIdx && isCollapsedUserEdit(entry) && entry.path === target.path,
      );
      if (priorCollapsedIdx !== -1) {
        const prev = list[priorCollapsedIdx]!;
        const prevCount = isCollapsedUserEdit(prev) ? prev.summary.count : 1;
        list[priorCollapsedIdx] = makeCollapsedUserEdit(
          target.path,
          prevCount + 1,
          Math.max(prev.seq, target.seq),
          target.at,
        );
        list.splice(firstUncollapsedIdx, 1);
        list.sort((a, b) => a.seq - b.seq);
        continue;
      }

      const nextSameFileIdx = list.findIndex(
        (entry, idx) => idx > firstUncollapsedIdx && entry.path === target.path,
      );
      if (nextSameFileIdx !== -1) {
        const second = list[nextSameFileIdx]!;
        const secondCount = isCollapsedUserEdit(second) ? second.summary.count : 1;
        list[firstUncollapsedIdx] = makeCollapsedUserEdit(
          target.path,
          1 + secondCount,
          Math.max(target.seq, second.seq),
          second.at,
        );
        list.splice(nextSameFileIdx, 1);
        list.sort((a, b) => a.seq - b.seq);
        continue;
      }

      list[firstUncollapsedIdx] = makeCollapsedUserEdit(target.path, 1, target.seq, target.at);
      continue;
    }

    if (list.length <= 1) {
      const only = list[0];
      if (only && !withinBounds()) {
        list[0] = makeCollapsedUserEdit(
          only.path.slice(0, 128),
          isCollapsedUserEdit(only) ? only.summary.count : 1,
          only.seq,
          only.at,
        );
      }
      break;
    }
    const first = list[0]!;
    const second = list[1]!;
    const totalCount =
      (isCollapsedUserEdit(first) ? first.summary.count : 1) +
      (isCollapsedUserEdit(second) ? second.summary.count : 1);
    list[0] = makeCollapsedUserEdit(
      first.path === second.path ? second.path : "multiple files",
      totalCount,
      Math.max(first.seq, second.seq),
      second.at,
    );
    list.splice(1, 1);
    list.sort((a, b) => a.seq - b.seq);
  }

  return list;
}

const appendUserEditsToState = (
  current: ThreadWorkspaceState,
  additions: ReadonlyArray<WorkUserEditInput>,
  timestamp: IsoDateTime,
): ReadonlyArray<WorkUserEditEntry> => {
  if (additions.length === 0) return current.userEdits;
  let nextSeq = Math.max(current.journalAckedSeq, ...current.userEdits.map((entry) => entry.seq));
  const appended = current.userEdits.filter((entry) => entry.seq > current.journalAckedSeq);
  for (const edit of additions) {
    const normalizedPath = edit.path.trim();
    if (normalizedPath.length === 0 || normalizedPath.length > 1024) continue;
    nextSeq += 1;
    appended.push({
      seq: nextSeq,
      path: normalizedPath,
      at: edit.at ?? timestamp,
      summary: edit.summary,
    });
  }
  const retained = [
    ...current.userEdits.filter((entry) => entry.seq <= current.journalAckedSeq),
    ...appended,
  ];
  if (
    retained.length <= WORK_THREAD_VIEW_STATE_MAX_USER_EDITS &&
    utf8ByteLength(JSON.stringify(retained)) <= WORK_USER_EDITS_MAX_BYTES
  )
    return retained;
  return collapseUserEditsToBounds(appended);
};

const serializeBoundedWorkspaceState = (
  state: ThreadWorkspaceState,
  openFilePaths: ReadonlySet<string>,
):
  | { readonly ok: true; readonly state: ThreadWorkspaceState; readonly json: string }
  | { readonly ok: false; readonly bytes: number } => {
  let candidate: ThreadWorkspaceState = {
    ...state,
    userEdits: collapseUserEditsToBounds(state.userEdits),
  };
  let json = JSON.stringify(candidate);
  let bytes = utf8ByteLength(json);
  if (bytes <= WORK_THREAD_VIEW_STATE_MAX_BYTES) {
    return { ok: true, state: candidate, json };
  }

  // First collapse userEdits tighter if the total workspace state still exceeds 64 KiB.
  let trimmedEdits = candidate.userEdits;
  if (trimmedEdits.length > 0) {
    const budget = Math.max(256, WORK_USER_EDITS_MAX_BYTES / 2);
    trimmedEdits = collapseUserEditsToBounds(trimmedEdits, {
      maxEntries: 32,
      maxBytes: budget,
    });
    candidate = { ...candidate, userEdits: trimmedEdits };
    json = JSON.stringify(candidate);
    bytes = utf8ByteLength(json);
    if (bytes <= WORK_THREAD_VIEW_STATE_MAX_BYTES) {
      return { ok: true, state: candidate, json };
    }
  }

  // Next evict oldest non-open files entries.
  const filesMap = new Map(Object.entries(candidate.files));
  const candidateKeys = Array.from(filesMap.keys());
  for (const key of candidateKeys) {
    if (bytes <= WORK_THREAD_VIEW_STATE_MAX_BYTES) break;
    if (openFilePaths.has(key)) continue;
    filesMap.delete(key);
    json = JSON.stringify({
      ...state,
      userEdits: trimmedEdits,
      files: Object.fromEntries(filesMap),
    });
    bytes = utf8ByteLength(json);
  }
  if (bytes <= WORK_THREAD_VIEW_STATE_MAX_BYTES) {
    candidate = {
      ...state,
      userEdits: trimmedEdits,
      files: Object.fromEntries(filesMap),
    };
    return { ok: true, state: candidate, json };
  }

  return { ok: false, bytes };
};

const deriveActivePanelContext = (
  state: ThreadWorkspaceState,
  presenceMap: ReadonlyMap<string, WorkPanelPresence> | undefined,
  connectionId?: string,
): ActivePanelContext | undefined => {
  const openFilePaths: string[] = [];
  const seen = new Set<string>();
  for (const surface of state.panel.surfaces) {
    if (surface.kind !== "file") continue;
    if (seen.has(surface.relativePath)) continue;
    seen.add(surface.relativePath);
    openFilePaths.push(surface.relativePath);
    if (openFilePaths.length >= MAX_OPEN_FILE_PATHS) break;
  }

  let activePresence: WorkPanelPresence | undefined;
  if (connectionId !== undefined) {
    activePresence = presenceMap?.get(connectionId);
  } else if (presenceMap !== undefined && presenceMap.size > 0) {
    // Pick the most recently focused live connection when no specific connectionId is requested.
    for (const candidate of presenceMap.values()) {
      if (activePresence === undefined || candidate.focusedAt > activePresence.focusedAt) {
        activePresence = candidate;
      }
    }
  }

  const effectiveActiveSurfaceId =
    activePresence?.activeSurfaceId !== undefined
      ? activePresence.activeSurfaceId
      : state.panel.activeSurfaceId;
  const activeSurface =
    state.panel.surfaces.find((surface) => surface.id === effectiveActiveSurfaceId) ?? null;
  const activeFilePath = activeSurface?.kind === "file" ? activeSurface.relativePath : undefined;
  const fileState = activeFilePath !== undefined ? state.files[activeFilePath] : undefined;
  const effectiveSelection = activePresence?.selection;

  const activeFile =
    activeFilePath !== undefined
      ? {
          relativePath: activeFilePath,
          ...(fileState?.slide !== undefined ? { slideIndex: fileState.slide } : {}),
          ...(fileState?.slideCount !== undefined ? { slideCount: fileState.slideCount } : {}),
          ...(fileState?.page !== undefined ? { pageNumber: fileState.page } : {}),
          ...(fileState?.sheet !== undefined ? { sheetName: fileState.sheet } : {}),
          ...(effectiveSelection !== undefined && effectiveSelection.length > 0
            ? { selection: effectiveSelection }
            : {}),
        }
      : undefined;

  if (!state.panel.isOpen && openFilePaths.length === 0 && activeFile === undefined) {
    return undefined;
  }
  return {
    isOpen: state.panel.isOpen,
    activeSurfaceId: effectiveActiveSurfaceId,
    ...(activeFile === undefined ? {} : { activeFile }),
    openFilePaths,
  };
};

const mergeOpenRequestIntoPanel = (
  previous: ActivePanelContext | undefined,
  request: WorkPanelOpenRequest,
): ActivePanelContext => {
  const existingPaths = previous?.openFilePaths ?? [];
  const openFilePaths = existingPaths.includes(request.relativePath)
    ? existingPaths
    : [request.relativePath, ...existingPaths].slice(0, MAX_OPEN_FILE_PATHS);
  const activate = request.activate !== false;
  if (!activate) {
    return {
      isOpen: previous?.isOpen ?? false,
      activeSurfaceId: previous?.activeSurfaceId ?? null,
      ...(previous?.activeFile === undefined ? {} : { activeFile: previous.activeFile }),
      openFilePaths,
      ...(previous?.connectionId === undefined ? {} : { connectionId: previous.connectionId }),
      ...(previous?.windowId === undefined ? {} : { windowId: previous.windowId }),
      ...(previous?.panelRevision === undefined ? {} : { panelRevision: previous.panelRevision }),
      ...(previous?.selection === undefined ? {} : { selection: previous.selection }),
    };
  }
  const previousActive =
    previous?.activeFile?.relativePath === request.relativePath ? previous.activeFile : undefined;
  return {
    isOpen: true,
    activeSurfaceId: `file:${request.relativePath}`,
    activeFile: {
      relativePath: request.relativePath,
      ...(request.slide !== undefined
        ? { slideIndex: request.slide }
        : previousActive?.slideIndex !== undefined
          ? { slideIndex: previousActive.slideIndex }
          : {}),
      ...(previousActive?.slideCount !== undefined
        ? { slideCount: previousActive.slideCount }
        : {}),
      ...(request.page !== undefined
        ? { pageNumber: request.page }
        : previousActive?.pageNumber !== undefined
          ? { pageNumber: previousActive.pageNumber }
          : {}),
      ...(request.sheet !== undefined
        ? { sheetName: request.sheet }
        : previousActive?.sheetName !== undefined
          ? { sheetName: previousActive.sheetName }
          : {}),
      ...(previousActive?.selection !== undefined ? { selection: previousActive.selection } : {}),
    },
    openFilePaths,
  };
};

const mergeOpenRequestIntoWorkspaceState = (
  previous: ThreadWorkspaceState | undefined,
  request: WorkPanelOpenRequest,
): ThreadWorkspaceState => {
  const base = previous ?? makeEmptyWorkspaceState(0);
  const activate = request.activate !== false;
  const surfaceId = `file:${request.relativePath}`;
  const existingSurface = base.panel.surfaces.find(
    (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
      surface.kind === "file" && surface.id === surfaceId,
  );
  const nextSurfaces: WorkPanelSurface[] = existingSurface
    ? [...base.panel.surfaces]
    : [
        ...base.panel.surfaces,
        {
          id: surfaceId,
          kind: "file" as const,
          relativePath: request.relativePath,
        },
      ];
  const openFilePaths = new Set(
    nextSurfaces
      .filter(
        (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
          surface.kind === "file",
      )
      .map((surface) => surface.relativePath),
  );
  const existingFile = base.files[request.relativePath];
  const filePatch: WorkFileViewState = {
    ...(request.slide !== undefined
      ? {
          slide: request.slide,
          slideCount: Math.max(existingFile?.slideCount ?? request.slide, request.slide),
        }
      : {}),
    ...(request.page !== undefined ? { page: request.page } : {}),
    ...(request.sheet !== undefined ? { sheet: request.sheet } : {}),
  };
  const nextFiles =
    Object.keys(filePatch).length > 0
      ? applyFilesPatchWithLru(base.files, { [request.relativePath]: filePatch }, openFilePaths)
      : base.files;
  const nextActiveSurfaceId = activate ? surfaceId : base.panel.activeSurfaceId;
  const sanitizedPanel = sanitizePanelView({
    ...base.panel,
    isOpen: activate ? true : base.panel.isOpen,
    activeSurfaceId: nextActiveSurfaceId,
    surfaces: nextSurfaces,
  });
  return {
    ...base,
    revision: base.revision + 1,
    panel:
      !activate && base.panel.activeSurfaceId === null
        ? { ...sanitizedPanel, activeSurfaceId: null }
        : sanitizedPanel,
    files: nextFiles,
  };
};

const renamePathInUserEditSummary = (
  summary: WorkUserEditEntry["summary"],
  fromPath: string,
  toPath: string,
): WorkUserEditEntry["summary"] => {
  if (typeof summary !== "object" || summary === null || Array.isArray(summary)) {
    return summary;
  }
  const record = summary as Record<string, unknown>;
  if (record.path !== fromPath) return summary;
  if (record.kind === "collapsed" && typeof record.count === "number") {
    return {
      ...record,
      path: toPath,
      text: `${record.count} earlier ${record.count === 1 ? "edit" : "edits"} to ${toPath}`,
    };
  }
  return { ...record, path: toPath };
};

const renameFileInWorkspaceState = (
  current: ThreadWorkspaceState,
  fromPath: string,
  toPath: string,
): ThreadWorkspaceState => {
  const fromSurfaceId = `file:${fromPath}`;
  const toSurfaceId = `file:${toPath}`;
  const hasToSurface = current.panel.surfaces.some((surface) => surface.id === toSurfaceId);
  const nextSurfaces: WorkPanelSurface[] = [];
  for (const surface of current.panel.surfaces) {
    if (
      surface.kind === "file" &&
      (surface.id === fromSurfaceId || surface.relativePath === fromPath)
    ) {
      if (!hasToSurface) {
        nextSurfaces.push({
          ...surface,
          id: toSurfaceId,
          relativePath: toPath,
        });
      }
      continue;
    }
    nextSurfaces.push(surface);
  }
  const nextActiveSurfaceId =
    current.panel.activeSurfaceId === fromSurfaceId ? toSurfaceId : current.panel.activeSurfaceId;
  const nextFilesEntries = Object.entries(current.files).flatMap(
    ([path, view]): Array<[string, WorkFileViewState]> => {
      if (path === fromPath) {
        return Object.hasOwn(current.files, toPath) ? [] : [[toPath, view]];
      }
      return [[path, view]];
    },
  );
  const nextUserEdits = current.userEdits.map((entry) =>
    entry.path === fromPath
      ? {
          ...entry,
          path: toPath,
          summary: renamePathInUserEditSummary(entry.summary, fromPath, toPath),
        }
      : entry,
  );
  return {
    ...current,
    revision: current.revision + 1,
    panel: sanitizePanelView({
      ...current.panel,
      activeSurfaceId: nextActiveSurfaceId,
      surfaces: nextSurfaces,
    }),
    files: Object.fromEntries(nextFilesEntries),
    userEdits: nextUserEdits,
  };
};

interface FileRenameInput {
  readonly threadId: ThreadId;
  readonly from: string;
  readonly to: string;
  /** Commit the view revision and writer records together while holding the thread lock. */
  readonly commit: (
    save: Effect.Effect<void, WorkPanelReportError>,
  ) => Effect.Effect<void, WorkPanelReportError>;
}

interface StateBroadcastEvent {
  readonly threadId: ThreadId;
  readonly state: ThreadWorkspaceState;
}

interface ConnectionSeqRecord {
  readonly seq: number;
  readonly appliedRevision: number;
}

export class WorkPanelService extends Context.Service<
  WorkPanelService,
  {
    readonly getState: (threadId: ThreadId) => Effect.Effect<ThreadWorkspaceState | undefined>;
    readonly reportState: (
      connectionId: string,
      input: WorkPanelReportInput,
    ) => Effect.Effect<WorkPanelReportResult, WorkPanelReportError>;
    readonly subscribeState: (
      threadId: ThreadId,
      afterRevision?: number,
      onSubscribed?: Effect.Effect<void>,
    ) => Stream.Stream<ThreadWorkspaceState>;
    /**
     * Eagerly attaches to all Work panel PubSubs before reading the persisted snapshot,
     * emits the optional initial `work-panel-state` followed by `{ kind: "synchronized" }`,
     * and streams live updates without a snapshot-vs-PubSub race window.
     */
    readonly subscribeStream: (
      threadId: ThreadId,
      onSubscribed?: Effect.Effect<void>,
    ) => Stream.Stream<WorkPanelStreamEvent>;
    readonly disconnectConnection: (connectionId: string) => Effect.Effect<void>;
    readonly getPresence: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyMap<string, WorkPanelPresence>>;
    readonly deleteThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly recordContext: (threadId: ThreadId, panel: ActivePanelContext) => Effect.Effect<void>;
    readonly recordTurnConnection: (
      threadId: ThreadId,
      connectionId: string | undefined,
    ) => Effect.Effect<void>;
    readonly getTurnConnection: (threadId: ThreadId) => Effect.Effect<string | undefined>;
    readonly getContext: (
      threadId: ThreadId,
      connectionId?: string,
    ) => Effect.Effect<ActivePanelContext | undefined>;
    readonly appendUserEdits: (
      threadId: ThreadId,
      edits: ReadonlyArray<WorkUserEditInput>,
    ) => Effect.Effect<ThreadWorkspaceState, WorkPanelReportError>;
    readonly getPendingUserEdits: (threadId: ThreadId) => Effect.Effect<{
      readonly entries: ReadonlyArray<WorkUserEditEntry>;
      readonly ackedSeq: number;
      readonly highestSeq: number | undefined;
    }>;
    readonly acknowledgeUserEdits: (
      threadId: ThreadId,
      deliveredThrough: number,
    ) => Effect.Effect<number>;
    readonly publishOpenFile: (request: WorkPanelOpenRequest) => Effect.Effect<void>;
    readonly subscribeOpenFile: (threadId: ThreadId) => Stream.Stream<WorkPanelOpenRequest>;
    readonly applyFileRename: (
      input: FileRenameInput,
    ) => Effect.Effect<WorkPanelRenamedEvent, WorkPanelReportError>;
    readonly subscribeRenamed: (threadId: ThreadId) => Stream.Stream<WorkPanelRenamedEvent>;
  }
>()("t3/project/WorkPanelService") {}

const make = Effect.fn("WorkPanelService.make")(function* (sql: SqlClient.SqlClient | undefined) {
  const legacyPanelByThreadId = new Map<ThreadId, ActivePanelContext>();
  const memoryStateByThreadId = new Map<ThreadId, ThreadWorkspaceState>();
  const presenceByThreadId = new Map<ThreadId, Map<string, WorkPanelPresence>>();
  const activeTurnConnectionByThreadId = new Map<ThreadId, string>();
  const disconnectedTurnConnections = new Set<string>();
  const lastSeqByConnectionThread = new Map<string, ConnectionSeqRecord>();
  const threadLock = yield* KeyedLock.make<ThreadId>();
  // Bounded sliding PubSubs prevent stalled subscribers from retaining unbounded memory.
  const openFilePubSub = yield* PubSub.sliding<WorkPanelOpenRequest>(128);
  const statePubSub = yield* PubSub.sliding<StateBroadcastEvent>(64);
  const renamedPubSub = yield* PubSub.sliding<WorkPanelRenamedEvent>(128);

  const withThreadLock = <A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> => threadLock.withLock(threadId, effect);

  const boundActiveTurnConnections = () => {
    if (activeTurnConnectionByThreadId.size <= MAX_TRACKED_THREADS) return;
    // Evict disconnected leases first, then oldest entries overall.
    for (const [threadId, connId] of activeTurnConnectionByThreadId) {
      if (disconnectedTurnConnections.has(connId)) {
        activeTurnConnectionByThreadId.delete(threadId);
        if (activeTurnConnectionByThreadId.size <= MAX_TRACKED_THREADS) return;
      }
    }
    for (const oldest of activeTurnConnectionByThreadId.keys()) {
      activeTurnConnectionByThreadId.delete(oldest);
      if (activeTurnConnectionByThreadId.size <= MAX_TRACKED_THREADS) break;
    }
  };

  const setActiveTurnConnection = (threadId: ThreadId, connectionId: string | undefined) => {
    if (connectionId === undefined) {
      activeTurnConnectionByThreadId.delete(threadId);
      return;
    }
    disconnectedTurnConnections.delete(connectionId);
    activeTurnConnectionByThreadId.delete(threadId);
    activeTurnConnectionByThreadId.set(threadId, connectionId);
    boundActiveTurnConnections();
  };

  const setLegacyTracked = (threadId: ThreadId, panel: ActivePanelContext) => {
    legacyPanelByThreadId.delete(threadId);
    legacyPanelByThreadId.set(threadId, panel);
    if (legacyPanelByThreadId.size > MAX_TRACKED_THREADS) {
      for (const oldest of legacyPanelByThreadId.keys()) {
        legacyPanelByThreadId.delete(oldest);
        if (legacyPanelByThreadId.size <= MAX_TRACKED_THREADS) break;
      }
    }
  };

  const setMemoryState = (threadId: ThreadId, state: ThreadWorkspaceState) => {
    memoryStateByThreadId.delete(threadId);
    memoryStateByThreadId.set(threadId, state);
    if (memoryStateByThreadId.size > MAX_TRACKED_THREADS) {
      for (const oldest of memoryStateByThreadId.keys()) {
        memoryStateByThreadId.delete(oldest);
        if (memoryStateByThreadId.size <= MAX_TRACKED_THREADS) break;
      }
    }
  };

  const readPersistedState = (
    threadId: ThreadId,
  ): Effect.Effect<ThreadWorkspaceState | undefined> => {
    if (sql === undefined) {
      return Effect.sync(() => memoryStateByThreadId.get(threadId));
    }
    const cached = memoryStateByThreadId.get(threadId);
    // Validate revision in SQLite while skipping 64 KiB JSON transfer/parse on cache hit.
    // Preserves SQLite soft-delete trigger consistency and cross-instance CAS correctness.
    const cachedRevision = cached?.revision ?? -1;
    return sql<{ readonly revision: number; readonly state_json: string | null }>`
        SELECT revision, CASE WHEN revision = ${cachedRevision} THEN NULL ELSE state_json END AS state_json
        FROM work_thread_view_state
        WHERE thread_id = ${threadId}
      `.pipe(
      Effect.map((rows) => {
        const row = rows[0];
        if (row === undefined) {
          memoryStateByThreadId.delete(threadId);
          return undefined;
        }
        if (cached !== undefined && row.revision === cached.revision && row.state_json === null) {
          setMemoryState(threadId, cached);
          return cached;
        }
        if (row.state_json === null) {
          memoryStateByThreadId.delete(threadId);
          return undefined;
        }
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.state_json);
        } catch {
          memoryStateByThreadId.delete(threadId);
          return undefined;
        }
        const decoded = decodeThreadWorkspaceState(parsed);
        if (Option.isNone(decoded)) {
          memoryStateByThreadId.delete(threadId);
          return undefined;
        }
        const hydrated: ThreadWorkspaceState = {
          ...decoded.value,
          revision: row.revision,
        };
        setMemoryState(threadId, hydrated);
        return hydrated;
      }),
      Effect.catch(() => Effect.sync(() => memoryStateByThreadId.get(threadId))),
    );
  };

  const storageError = () =>
    new WorkPanelReportError({
      code: "unavailable",
      message: "Could not save the Work panel state.",
    });

  const writePersistedState = (
    threadId: ThreadId,
    state: ThreadWorkspaceState,
    json: string,
    updatedAt: IsoDateTime,
  ): Effect.Effect<boolean, WorkPanelReportError> => {
    if (sql === undefined)
      return Effect.sync(() => {
        setMemoryState(threadId, state);
        return true;
      });
    // A late report must never recreate a deleted thread's workspace. Check the revision
    // in SQLite too, including across independent service instances.
    return sql<{ readonly revision: number }>`
        INSERT INTO work_thread_view_state (thread_id, revision, state_json, updated_at)
        SELECT ${threadId}, ${state.revision}, ${json}, ${updatedAt}
        FROM orchestration_v2_projection_threads
        WHERE thread_id = ${threadId} AND deleted_at IS NULL
          AND (${state.revision} = 1 OR EXISTS (
            SELECT 1 FROM work_thread_view_state WHERE thread_id = ${threadId}
          ))
        ON CONFLICT(thread_id) DO UPDATE SET
          revision = excluded.revision,
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
        WHERE work_thread_view_state.revision = excluded.revision - 1
        RETURNING revision
      `.pipe(
      Effect.map((rows) => {
        const saved = rows.length === 1;
        if (saved) {
          setMemoryState(threadId, state);
        } else {
          memoryStateByThreadId.delete(threadId);
        }
        return saved;
      }),
      Effect.tapError(() =>
        Effect.sync(() => {
          memoryStateByThreadId.delete(threadId);
        }),
      ),
      Effect.mapError(storageError),
    );
  };

  const upsertPresence = (
    threadId: ThreadId,
    connectionId: string,
    presence: WorkPanelPresence,
  ) => {
    let threadPresence = presenceByThreadId.get(threadId);
    if (threadPresence === undefined) {
      threadPresence = new Map();
      presenceByThreadId.set(threadId, threadPresence);
    }
    threadPresence.set(connectionId, presence);
  };

  const nowIso = DateTime.now.pipe(Effect.map((now) => DateTime.formatIso(now) as IsoDateTime));

  const getState = Effect.fn("WorkPanelService.getState")((threadId: ThreadId) =>
    readPersistedState(threadId),
  );

  const reportState = Effect.fn("WorkPanelService.reportState")(function* (
    connectionId: string,
    input: WorkPanelReportInput,
  ) {
    return yield* withThreadLock(
      input.threadId,
      Effect.gen(function* () {
        const seqKey = `${connectionId}\0${input.threadId}`;
        const lastSeq = lastSeqByConnectionThread.get(seqKey);
        if (lastSeq !== undefined && input.seq <= lastSeq.seq) {
          return {
            revision: lastSeq.appliedRevision,
          } satisfies WorkPanelReportResult;
        }

        const current = (yield* readPersistedState(input.threadId)) ?? makeEmptyWorkspaceState(0);
        if (input.baseRevision !== current.revision) {
          return {
            stale: true as const,
            revision: current.revision,
            state: current,
          } satisfies WorkPanelReportResult;
        }

        const timestamp = yield* nowIso;
        const commitPresence = () => {
          const active = input.patch.presence ?? input.patch.panel;
          if (!active) return;
          const previous = presenceByThreadId.get(input.threadId)?.get(connectionId);
          const selection =
            input.patch.presence?.selection === undefined
              ? previous?.activeSurfaceId === active.activeSurfaceId
                ? previous.selection
                : undefined
              : input.patch.presence.selection;
          upsertPresence(input.threadId, connectionId, {
            windowId: input.windowId,
            activeSurfaceId: active.activeSurfaceId,
            ...(selection == null ? {} : { selection }),
            focusedAt: input.patch.presence?.focusedAt ?? timestamp,
          });
        };
        if (
          Object.values(input.patch.files ?? {}).some(
            (file) =>
              file?.selection !== undefined &&
              utf8ByteLength(file.selection) > WORK_THREAD_VIEW_STATE_MAX_BYTES,
          )
        ) {
          return yield* new WorkPanelReportError({
            code: "payload_too_large",
            message: "Work file selection exceeds the size limit.",
          });
        }
        const hasPersistedPatch =
          input.patch.panel !== undefined ||
          input.patch.files !== undefined ||
          (input.patch.userEdits !== undefined && input.patch.userEdits.length > 0);
        if (!hasPersistedPatch) {
          commitPresence();
          lastSeqByConnectionThread.set(seqKey, {
            seq: input.seq,
            appliedRevision: current.revision,
          });
          return { revision: current.revision } satisfies WorkPanelReportResult;
        }

        const nextPanel =
          input.patch.panel !== undefined ? sanitizePanelView(input.patch.panel) : current.panel;
        const openFilePaths = new Set(
          nextPanel.surfaces
            .filter(
              (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
                surface.kind === "file",
            )
            .map((surface) => surface.relativePath),
        );
        const nextFiles = applyFilesPatchWithLru(current.files, input.patch.files, openFilePaths);
        const nextUserEdits =
          input.patch.userEdits !== undefined && input.patch.userEdits.length > 0
            ? appendUserEditsToState(current, input.patch.userEdits, timestamp)
            : current.userEdits;
        const nextRevision = current.revision + 1;
        const candidate: ThreadWorkspaceState = {
          version: WORK_THREAD_VIEW_STATE_VERSION,
          revision: nextRevision,
          panel: nextPanel,
          files: nextFiles,
          userEdits: nextUserEdits,
          journalAckedSeq: current.journalAckedSeq,
        };

        const serialized = serializeBoundedWorkspaceState(candidate, openFilePaths);
        if (!serialized.ok) {
          return yield* new WorkPanelReportError({
            code: "payload_too_large",
            message: `Work thread view state exceeds the ${WORK_THREAD_VIEW_STATE_MAX_BYTES} byte limit (${serialized.bytes} bytes).`,
          });
        }

        if (
          !(yield* writePersistedState(
            input.threadId,
            serialized.state,
            serialized.json,
            timestamp,
          ))
        ) {
          const latest = yield* readPersistedState(input.threadId);
          if (latest === undefined || latest.revision === current.revision)
            return yield* storageError();
          return {
            stale: true as const,
            revision: latest.revision,
            state: latest,
          };
        }
        commitPresence();
        lastSeqByConnectionThread.set(seqKey, {
          seq: input.seq,
          appliedRevision: serialized.state.revision,
        });
        yield* PubSub.publish(statePubSub, {
          threadId: input.threadId,
          state: serialized.state,
        });
        return {
          revision: serialized.state.revision,
        } satisfies WorkPanelReportResult;
      }),
    );
  });

  const disconnectConnection = Effect.fn("WorkPanelService.disconnectConnection")(
    (connectionId: string) =>
      Effect.sync(() => {
        for (const [threadId, threadPresence] of presenceByThreadId) {
          threadPresence.delete(connectionId);
          if (threadPresence.size === 0) {
            presenceByThreadId.delete(threadId);
          }
        }
        // A turn's lease outlives socket presence so a sole remaining editor cannot inherit an
        // in-flight request, while bounding disconnected leases to prevent unbounded map growth.
        disconnectedTurnConnections.add(connectionId);
        boundActiveTurnConnections();
        if (disconnectedTurnConnections.size > MAX_TRACKED_THREADS) {
          const retained = new Set(activeTurnConnectionByThreadId.values());
          for (const staleConn of disconnectedTurnConnections) {
            if (!retained.has(staleConn)) {
              disconnectedTurnConnections.delete(staleConn);
            }
          }
        }
        const prefix = `${connectionId}\0`;
        for (const key of lastSeqByConnectionThread.keys()) {
          if (key.startsWith(prefix)) {
            lastSeqByConnectionThread.delete(key);
          }
        }
      }),
  );

  const getPresence = Effect.fn("WorkPanelService.getPresence")((threadId: ThreadId) =>
    Effect.sync(() => new Map<string, WorkPanelPresence>(presenceByThreadId.get(threadId) ?? [])),
  );

  const deleteThread = Effect.fn("WorkPanelService.deleteThread")((threadId: ThreadId) =>
    withThreadLock(
      threadId,
      Effect.gen(function* () {
        legacyPanelByThreadId.delete(threadId);
        memoryStateByThreadId.delete(threadId);
        presenceByThreadId.delete(threadId);
        activeTurnConnectionByThreadId.delete(threadId);
        const suffix = `\0${threadId}`;
        for (const key of lastSeqByConnectionThread.keys()) {
          if (key.endsWith(suffix)) {
            lastSeqByConnectionThread.delete(key);
          }
        }
        if (sql !== undefined) {
          yield* sql`
              DELETE FROM work_thread_view_state WHERE thread_id = ${threadId}
            `.pipe(Effect.ignore);
        }
      }),
    ),
  );

  return WorkPanelService.of({
    getState,
    reportState,
    subscribeState: (threadId, afterRevision, onSubscribed) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Subscribe before the catch-up read so no write slips between snapshot and live tail.
          const subscription = yield* PubSub.subscribe(statePubSub);
          const latest =
            afterRevision === undefined ? undefined : yield* readPersistedState(threadId);
          // Only live events carry the rename needed to transfer unsaved editor state.
          if (onSubscribed) yield* onSubscribed;
          const live = Stream.fromSubscription(subscription).pipe(
            Stream.filter(
              (event) =>
                event.threadId === threadId && event.state.revision > (latest?.revision ?? 0),
            ),
            Stream.map((event) => event.state),
          );
          return latest !== undefined && latest.revision > (afterRevision ?? 0)
            ? Stream.concat(Stream.succeed(latest), live)
            : live;
        }),
      ),
    subscribeStream: (threadId, onSubscribed) =>
      Stream.unwrap(
        Effect.gen(function* () {
          // Eagerly attach all three PubSubs before reading the snapshot so no open/rename/state
          // event can slip between the persisted read and live tail subscription.
          const [openSub, renamedSub, stateSub] = yield* Effect.all([
            PubSub.subscribe(openFilePubSub),
            PubSub.subscribe(renamedPubSub),
            PubSub.subscribe(statePubSub),
          ]);
          const initialState = yield* readPersistedState(threadId);
          if (onSubscribed) yield* onSubscribed;
          const initialRevision = initialState?.revision ?? 0;
          const initialEvents: ReadonlyArray<WorkPanelStreamEvent> =
            initialState === undefined
              ? [{ kind: "synchronized" }]
              : [{ kind: "work-panel-state", state: initialState }, { kind: "synchronized" }];
          const liveStream: Stream.Stream<WorkPanelStreamEvent> = Stream.merge(
            Stream.merge(
              Stream.fromSubscription(openSub).pipe(
                Stream.filter((request) => request.threadId === threadId),
                Stream.map((request): WorkPanelStreamEvent => ({
                  kind: "work-panel-open",
                  request,
                })),
              ),
              Stream.fromSubscription(renamedSub).pipe(
                Stream.filter((event) => event.threadId === threadId),
                Stream.map((event): WorkPanelStreamEvent => ({
                  kind: "work-panel-renamed",
                  event,
                })),
              ),
            ),
            Stream.fromSubscription(stateSub).pipe(
              Stream.filter(
                (event) => event.threadId === threadId && event.state.revision > initialRevision,
              ),
              Stream.map((event): WorkPanelStreamEvent => ({
                kind: "work-panel-state",
                state: event.state,
              })),
            ),
          );
          return Stream.concat(Stream.fromIterable(initialEvents), liveStream);
        }),
      ),
    disconnectConnection,
    getPresence,
    deleteThread,
    // A turn's context is only a legacy fallback. It is a partial view (and may
    // contain a private selection), never an authoritative workspace snapshot.
    recordContext: Effect.fn("WorkPanelService.recordContext")((threadId, panel) =>
      Effect.sync(() => {
        setLegacyTracked(threadId, panel);
        setActiveTurnConnection(threadId, panel.connectionId);
      }),
    ),
    recordTurnConnection: Effect.fn("WorkPanelService.recordTurnConnection")(
      (threadId, connectionId) =>
        Effect.sync(() => {
          setActiveTurnConnection(threadId, connectionId);
        }),
    ),
    getTurnConnection: Effect.fn("WorkPanelService.getTurnConnection")((threadId) =>
      Effect.sync(() => activeTurnConnectionByThreadId.get(threadId)),
    ),
    getContext: Effect.fn("WorkPanelService.getContext")(function* (
      threadId: ThreadId,
      connectionId?: string,
    ) {
      const persisted = yield* readPersistedState(threadId);
      if (persisted !== undefined) {
        const effectiveConnectionId = connectionId ?? activeTurnConnectionByThreadId.get(threadId);
        const derived = deriveActivePanelContext(
          persisted,
          presenceByThreadId.get(threadId),
          effectiveConnectionId,
        );
        return derived;
      }
      return connectionId === undefined ? legacyPanelByThreadId.get(threadId) : undefined;
    }),
    appendUserEdits: Effect.fn("WorkPanelService.appendUserEdits")(function* (
      threadId: ThreadId,
      edits: ReadonlyArray<WorkUserEditInput>,
    ) {
      return yield* withThreadLock(
        threadId,
        Effect.gen(function* () {
          const current = (yield* readPersistedState(threadId)) ?? makeEmptyWorkspaceState(0);
          if (edits.length === 0) return current;
          const timestamp = yield* nowIso;
          const nextUserEdits = appendUserEditsToState(current, edits, timestamp);
          const openFilePaths = new Set(
            current.panel.surfaces
              .filter(
                (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
                  surface.kind === "file",
              )
              .map((surface) => surface.relativePath),
          );
          const candidate: ThreadWorkspaceState = {
            ...current,
            revision: current.revision + 1,
            userEdits: nextUserEdits,
          };
          const serialized = serializeBoundedWorkspaceState(candidate, openFilePaths);
          if (!serialized.ok) {
            return yield* new WorkPanelReportError({
              code: "payload_too_large",
              message: `Work thread view state exceeds the ${WORK_THREAD_VIEW_STATE_MAX_BYTES} byte limit (${serialized.bytes} bytes).`,
            });
          }
          const saved = yield* writePersistedState(
            threadId,
            serialized.state,
            serialized.json,
            timestamp,
          );
          if (!saved) return yield* storageError();
          yield* PubSub.publish(statePubSub, {
            threadId,
            state: serialized.state,
          });
          return serialized.state;
        }),
      );
    }),
    getPendingUserEdits: Effect.fn("WorkPanelService.getPendingUserEdits")(function* (
      threadId: ThreadId,
    ) {
      const persisted = yield* readPersistedState(threadId);
      if (persisted === undefined) {
        return {
          entries: [] as ReadonlyArray<WorkUserEditEntry>,
          ackedSeq: 0,
          highestSeq: undefined,
        };
      }
      const pending = persisted.userEdits
        .filter((entry) => entry.seq > persisted.journalAckedSeq)
        .toSorted((a, b) => a.seq - b.seq);
      return {
        entries: pending,
        ackedSeq: persisted.journalAckedSeq,
        highestSeq: pending.length > 0 ? pending[pending.length - 1]!.seq : undefined,
      };
    }),
    acknowledgeUserEdits: Effect.fn("WorkPanelService.acknowledgeUserEdits")(function* (
      threadId: ThreadId,
      deliveredThrough: number,
    ) {
      return yield* withThreadLock(
        threadId,
        Effect.gen(function* () {
          const current = yield* readPersistedState(threadId);
          if (current === undefined) return 0;
          if (deliveredThrough <= current.journalAckedSeq) {
            return current.journalAckedSeq;
          }
          const nextAcked = Math.trunc(deliveredThrough);
          const nextState: ThreadWorkspaceState = {
            ...current,
            revision: current.revision + 1,
            journalAckedSeq: nextAcked,
          };
          const openFilePaths = new Set(
            nextState.panel.surfaces
              .filter(
                (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
                  surface.kind === "file",
              )
              .map((surface) => surface.relativePath),
          );
          const serialized = serializeBoundedWorkspaceState(nextState, openFilePaths);
          if (!serialized.ok) return current.journalAckedSeq;
          const timestamp = yield* nowIso;
          const saved = yield* writePersistedState(
            threadId,
            serialized.state,
            serialized.json,
            timestamp,
          ).pipe(Effect.orElseSucceed(() => false));
          if (!saved) return current.journalAckedSeq;
          yield* PubSub.publish(statePubSub, {
            threadId,
            state: serialized.state,
          });
          return nextAcked;
        }),
      );
    }),
    publishOpenFile: Effect.fn("WorkPanelService.publishOpenFile")(function* (
      request: WorkPanelOpenRequest,
    ) {
      yield* withThreadLock(
        request.threadId,
        Effect.gen(function* () {
          setLegacyTracked(
            request.threadId,
            mergeOpenRequestIntoPanel(legacyPanelByThreadId.get(request.threadId), request),
          );
          const current = yield* readPersistedState(request.threadId);
          const next = mergeOpenRequestIntoWorkspaceState(current, request);
          const openFilePaths = new Set(
            next.panel.surfaces
              .filter(
                (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
                  surface.kind === "file",
              )
              .map((surface) => surface.relativePath),
          );
          const serialized = serializeBoundedWorkspaceState(next, openFilePaths);
          if (serialized.ok) {
            const timestamp = yield* nowIso;
            const saved = yield* writePersistedState(
              request.threadId,
              serialized.state,
              serialized.json,
              timestamp,
            ).pipe(Effect.orElseSucceed(() => false));
            if (!saved) return;
            yield* PubSub.publish(statePubSub, {
              threadId: request.threadId,
              state: serialized.state,
            });
          }
        }),
      );
      yield* PubSub.publish(openFilePubSub, request);
    }),
    subscribeOpenFile: (threadId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(openFilePubSub), (subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((request) => request.threadId === threadId),
          ),
        ),
      ),
    applyFileRename: Effect.fn("WorkPanelService.applyFileRename")(function* (
      input: FileRenameInput,
    ) {
      const event = yield* withThreadLock(
        input.threadId,
        Effect.gen(function* () {
          const current = (yield* readPersistedState(input.threadId)) ?? makeEmptyWorkspaceState(0);
          const next = renameFileInWorkspaceState(current, input.from, input.to);
          const openFilePaths = new Set(
            next.panel.surfaces
              .filter(
                (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
                  surface.kind === "file",
              )
              .map((surface) => surface.relativePath),
          );
          const serialized = serializeBoundedWorkspaceState(next, openFilePaths);
          if (!serialized.ok) return yield* storageError();
          const timestamp = yield* nowIso;
          yield* input.commit(
            writePersistedState(input.threadId, serialized.state, serialized.json, timestamp).pipe(
              Effect.flatMap((saved) => (saved ? Effect.void : Effect.fail(storageError()))),
            ),
          );
          const legacy = legacyPanelByThreadId.get(input.threadId);
          if (legacy !== undefined) {
            const fromSurfaceId = `file:${input.from}`;
            const toSurfaceId = `file:${input.to}`;
            const nextOpenPaths = Array.from(
              new Set(legacy.openFilePaths.map((p) => (p === input.from ? input.to : p))),
            );
            setLegacyTracked(input.threadId, {
              ...legacy,
              activeSurfaceId:
                legacy.activeSurfaceId === fromSurfaceId ? toSurfaceId : legacy.activeSurfaceId,
              ...(legacy.activeFile !== undefined
                ? {
                    activeFile:
                      legacy.activeFile.relativePath === input.from
                        ? { ...legacy.activeFile, relativePath: input.to }
                        : legacy.activeFile,
                  }
                : {}),
              openFilePaths: nextOpenPaths,
            });
          }

          const threadPresence = presenceByThreadId.get(input.threadId);
          if (threadPresence !== undefined) {
            const fromSurfaceId = `file:${input.from}`;
            const toSurfaceId = `file:${input.to}`;
            for (const [connId, presence] of threadPresence) {
              if (presence.activeSurfaceId === fromSurfaceId) {
                threadPresence.set(connId, { ...presence, activeSurfaceId: toSurfaceId });
              }
            }
          }

          const renamed = {
            threadId: input.threadId,
            from: input.from,
            to: input.to,
            revision: serialized.state.revision,
          };
          yield* PubSub.publish(statePubSub, {
            threadId: input.threadId,
            state: { ...serialized.state, renamed },
          });
          return renamed;
        }),
      );
      yield* PubSub.publish(renamedPubSub, event);
      return event;
    }),
    subscribeRenamed: (threadId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(renamedPubSub), (subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.threadId === threadId),
          ),
        ),
      ),
  });
});

export const layerSql = Layer.effect(
  WorkPanelService,
  Effect.flatMap(SqlClient.SqlClient, (sql) => make(sql)),
);

export const layer = Layer.effect(
  WorkPanelService,
  Effect.flatMap(Effect.serviceOption(SqlClient.SqlClient), (sql) =>
    make(Option.getOrUndefined(sql)),
  ),
);
