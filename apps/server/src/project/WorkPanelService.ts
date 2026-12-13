import {
  WORK_THREAD_VIEW_STATE_MAX_BYTES,
  WORK_THREAD_VIEW_STATE_MAX_FILES,
  WORK_THREAD_VIEW_STATE_MAX_SURFACES,
  WORK_THREAD_VIEW_STATE_VERSION,
  ThreadWorkspaceState,
  WorkPanelReportError,
  type ActivePanelContext,
  type IsoDateTime,
  type ThreadId,
  type WorkFileViewState,
  type WorkPanelOpenRequest,
  type WorkPanelPresence,
  type WorkPanelReportInput,
  type WorkPanelReportResult,
  type WorkPanelSurface,
  type WorkPanelViewState,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as PubSub from "effect/PubSub";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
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
    baseSha256?: string;
    documentTitle?: string;
  } = { ...existing };
  if (patch.slide !== undefined) merged.slide = patch.slide;
  if (patch.slideCount !== undefined) merged.slideCount = patch.slideCount;
  if (patch.page !== undefined) merged.page = patch.page;
  if (patch.sheet !== undefined) merged.sheet = patch.sheet;
  if (patch.scroll !== undefined) merged.scroll = patch.scroll;
  if (patch.zoom !== undefined) merged.zoom = patch.zoom;
  if (patch.selection !== undefined) merged.selection = patch.selection;
  if (patch.mode !== undefined) merged.mode = patch.mode;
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

const serializeBoundedWorkspaceState = (
  state: ThreadWorkspaceState,
  openFilePaths: ReadonlySet<string>,
):
  | { readonly ok: true; readonly state: ThreadWorkspaceState; readonly json: string }
  | { readonly ok: false; readonly bytes: number } => {
  let candidate: ThreadWorkspaceState = state;
  let json = JSON.stringify(candidate);
  let bytes = utf8ByteLength(json);
  if (bytes <= WORK_THREAD_VIEW_STATE_MAX_BYTES) {
    return { ok: true, state: candidate, json };
  }

  // First trim oldest userEdits if present.
  let trimmedEdits = candidate.userEdits;
  if (trimmedEdits.length > 0) {
    let edits = [...trimmedEdits];
    while (edits.length > 0 && bytes > WORK_THREAD_VIEW_STATE_MAX_BYTES) {
      edits = edits.slice(Math.max(1, Math.ceil(edits.length / 2)));
      json = JSON.stringify({ ...state, userEdits: edits });
      bytes = utf8ByteLength(json);
    }
    trimmedEdits = edits;
    candidate = { ...state, userEdits: trimmedEdits };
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
  const effectiveSelection = activePresence?.selection ?? fileState?.selection;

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
  const surfaceId = `file:${request.relativePath}`;
  const existingSurface = base.panel.surfaces.find(
    (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
      surface.kind === "file" && surface.id === surfaceId,
  );
  const nextSurfaces: WorkPanelSurface[] = existingSurface
    ? [...base.panel.surfaces]
    : [
        ...base.panel.surfaces.filter((surface) => surface.kind !== "files"),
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
  return {
    ...base,
    revision: base.revision + 1,
    panel: sanitizePanelView({
      ...base.panel,
      isOpen: true,
      activeSurfaceId: surfaceId,
      surfaces: nextSurfaces,
    }),
    files: nextFiles,
  };
};

const activePanelContextToWorkspaceState = (
  previous: ThreadWorkspaceState | undefined,
  panel: ActivePanelContext,
): ThreadWorkspaceState => {
  const base = previous ?? makeEmptyWorkspaceState(0);
  const surfaces: WorkPanelSurface[] = panel.openFilePaths.map((relativePath) => {
    const existing = base.panel.surfaces.find(
      (surface): surface is Extract<WorkPanelSurface, { kind: "file" }> =>
        surface.kind === "file" && surface.relativePath === relativePath,
    );
    return (
      existing ?? {
        id: `file:${relativePath}`,
        kind: "file" as const,
        relativePath,
      }
    );
  });
  const openFilePaths = new Set(panel.openFilePaths);
  const activeFile = panel.activeFile;
  const filePatch: Record<string, WorkFileViewState> | undefined =
    activeFile !== undefined
      ? {
          [activeFile.relativePath]: {
            ...(activeFile.slideIndex !== undefined ? { slide: activeFile.slideIndex } : {}),
            ...(activeFile.slideCount !== undefined ? { slideCount: activeFile.slideCount } : {}),
            ...(activeFile.pageNumber !== undefined ? { page: activeFile.pageNumber } : {}),
            ...(activeFile.sheetName !== undefined ? { sheet: activeFile.sheetName } : {}),
            ...(activeFile.selection !== undefined ? { selection: activeFile.selection } : {}),
          },
        }
      : undefined;
  return {
    ...base,
    revision: base.revision + 1,
    panel: sanitizePanelView({
      ...base.panel,
      isOpen: panel.isOpen,
      activeSurfaceId: panel.activeSurfaceId,
      surfaces,
    }),
    files: applyFilesPatchWithLru(base.files, filePatch, openFilePaths),
  };
};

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
    readonly subscribeState: (threadId: ThreadId) => Stream.Stream<ThreadWorkspaceState>;
    readonly disconnectConnection: (connectionId: string) => Effect.Effect<void>;
    readonly getPresence: (
      threadId: ThreadId,
    ) => Effect.Effect<ReadonlyMap<string, WorkPanelPresence>>;
    readonly deleteThread: (threadId: ThreadId) => Effect.Effect<void>;
    readonly recordContext: (threadId: ThreadId, panel: ActivePanelContext) => Effect.Effect<void>;
    readonly getContext: (
      threadId: ThreadId,
      connectionId?: string,
    ) => Effect.Effect<ActivePanelContext | undefined>;
    readonly publishOpenFile: (request: WorkPanelOpenRequest) => Effect.Effect<void>;
    readonly subscribeOpenFile: (threadId: ThreadId) => Stream.Stream<WorkPanelOpenRequest>;
  }
>()("t3/project/WorkPanelService") {}

const make = Effect.fn("WorkPanelService.make")(function* (sql: SqlClient.SqlClient | undefined) {
  const legacyPanelByThreadId = new Map<ThreadId, ActivePanelContext>();
  const memoryStateByThreadId = new Map<ThreadId, ThreadWorkspaceState>();
  const presenceByThreadId = new Map<ThreadId, Map<string, WorkPanelPresence>>();
  const lastSeqByConnectionThread = new Map<string, ConnectionSeqRecord>();
  const threadLocks = new Map<ThreadId, { readonly gate: Semaphore.Semaphore; pending: number }>();
  const openFilePubSub = yield* PubSub.unbounded<WorkPanelOpenRequest>();
  const statePubSub = yield* PubSub.unbounded<StateBroadcastEvent>();

  const withThreadLock = <A, E, R>(
    threadId: ThreadId,
    effect: Effect.Effect<A, E, R>,
  ): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        const entry = threadLocks.get(threadId) ?? {
          gate: Semaphore.makeUnsafe(1),
          pending: 0,
        };
        entry.pending += 1;
        threadLocks.set(threadId, entry);
        return entry;
      }),
      (entry) => entry.gate.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.pending -= 1;
          if (entry.pending === 0 && threadLocks.get(threadId) === entry) {
            threadLocks.delete(threadId);
          }
        }),
    );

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
    return sql<{ readonly revision: number; readonly state_json: string }>`
        SELECT revision, state_json
        FROM work_thread_view_state
        WHERE thread_id = ${threadId}
      `.pipe(
      Effect.map((rows) => {
        const row = rows[0];
        if (row === undefined) return undefined;
        let parsed: unknown;
        try {
          parsed = JSON.parse(row.state_json);
        } catch {
          return undefined;
        }
        const decoded = decodeThreadWorkspaceState(parsed);
        if (Option.isNone(decoded)) return undefined;
        return {
          ...decoded.value,
          revision: row.revision,
        };
      }),
      Effect.catch(() => Effect.sync(() => memoryStateByThreadId.get(threadId))),
    );
  };

  const writePersistedState = (
    threadId: ThreadId,
    state: ThreadWorkspaceState,
    json: string,
    updatedAt: IsoDateTime,
  ): Effect.Effect<void> => {
    setMemoryState(threadId, state);
    if (sql === undefined) return Effect.void;
    return sql`
        INSERT INTO work_thread_view_state (thread_id, revision, state_json, updated_at)
        VALUES (${threadId}, ${state.revision}, ${json}, ${updatedAt})
        ON CONFLICT(thread_id) DO UPDATE SET
          revision = excluded.revision,
          state_json = excluded.state_json,
          updated_at = excluded.updated_at
      `.pipe(Effect.ignore);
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
          return { revision: lastSeq.appliedRevision } satisfies WorkPanelReportResult;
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
        const existingPresence = presenceByThreadId.get(input.threadId)?.get(connectionId);
        if (input.patch.presence !== undefined) {
          const nextSelection =
            input.patch.presence.selection === null
              ? undefined
              : input.patch.presence.selection !== undefined
                ? input.patch.presence.selection
                : existingPresence?.selection;
          upsertPresence(input.threadId, connectionId, {
            windowId: input.windowId,
            activeSurfaceId: input.patch.presence.activeSurfaceId,
            ...(nextSelection !== undefined ? { selection: nextSelection } : {}),
            focusedAt: input.patch.presence.focusedAt ?? timestamp,
          });
        } else if (input.patch.panel !== undefined) {
          upsertPresence(input.threadId, connectionId, {
            windowId: input.windowId,
            activeSurfaceId: input.patch.panel.activeSurfaceId,
            ...(existingPresence?.selection !== undefined
              ? { selection: existingPresence.selection }
              : {}),
            focusedAt: timestamp,
          });
        }

        const hasPersistedPatch =
          input.patch.panel !== undefined || input.patch.files !== undefined;
        if (!hasPersistedPatch) {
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
        const nextRevision = current.revision + 1;
        const candidate: ThreadWorkspaceState = {
          version: WORK_THREAD_VIEW_STATE_VERSION,
          revision: nextRevision,
          panel: nextPanel,
          files: nextFiles,
          userEdits: current.userEdits,
          journalAckedSeq: current.journalAckedSeq,
        };

        const serialized = serializeBoundedWorkspaceState(candidate, openFilePaths);
        if (!serialized.ok) {
          return yield* new WorkPanelReportError({
            code: "payload_too_large",
            message: `Work thread view state exceeds the ${WORK_THREAD_VIEW_STATE_MAX_BYTES} byte limit (${serialized.bytes} bytes).`,
          });
        }

        yield* writePersistedState(input.threadId, serialized.state, serialized.json, timestamp);
        lastSeqByConnectionThread.set(seqKey, {
          seq: input.seq,
          appliedRevision: serialized.state.revision,
        });
        yield* PubSub.publish(statePubSub, {
          threadId: input.threadId,
          state: serialized.state,
        });
        return { revision: serialized.state.revision } satisfies WorkPanelReportResult;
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
    subscribeState: (threadId) =>
      Stream.unwrap(
        Effect.map(PubSub.subscribe(statePubSub), (subscription) =>
          Stream.fromSubscription(subscription).pipe(
            Stream.filter((event) => event.threadId === threadId),
            Stream.map((event) => event.state),
          ),
        ),
      ),
    disconnectConnection,
    getPresence,
    deleteThread,
    recordContext: Effect.fn("WorkPanelService.recordContext")((threadId, panel) =>
      withThreadLock(
        threadId,
        Effect.gen(function* () {
          setLegacyTracked(threadId, panel);
          const existing = yield* readPersistedState(threadId);
          if (existing === undefined) {
            const seeded = activePanelContextToWorkspaceState(undefined, panel);
            const openFilePaths = new Set(panel.openFilePaths);
            const serialized = serializeBoundedWorkspaceState(seeded, openFilePaths);
            if (serialized.ok) {
              const timestamp = yield* nowIso;
              yield* writePersistedState(threadId, serialized.state, serialized.json, timestamp);
            }
          }
        }),
      ),
    ),
    getContext: Effect.fn("WorkPanelService.getContext")(function* (
      threadId: ThreadId,
      connectionId?: string,
    ) {
      const persisted = yield* readPersistedState(threadId);
      if (persisted !== undefined) {
        const derived = deriveActivePanelContext(
          persisted,
          presenceByThreadId.get(threadId),
          connectionId,
        );
        if (derived !== undefined) return derived;
      }
      return legacyPanelByThreadId.get(threadId);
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
            yield* writePersistedState(
              request.threadId,
              serialized.state,
              serialized.json,
              timestamp,
            );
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
