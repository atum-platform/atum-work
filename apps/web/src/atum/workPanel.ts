import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import {
  WORK_THREAD_VIEW_STATE_MAX_FILES,
  type ActivePanelContext,
  type EnvironmentId,
  type ScopedThreadRef,
  type ThreadWorkspaceState,
  type WorkFileViewState,
  type WorkPanelHighlightTarget,
  type WorkPanelOpenRequest,
  type WorkPanelRenamedEvent,
  type WorkPanelReportInput,
  type WorkPanelReportPatch,
  type WorkPanelReportResult,
  type WorkPanelSurface,
  type WorkPanelViewState,
  type WorkUserEditInput,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { getLocalStorageItem, setLocalStorageItem } from "../hooks/useLocalStorage";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";
import { randomUUID } from "../lib/utils";
import {
  onRightPanelThreadRemoved,
  rightPanelHostRef,
  useRightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "./overrides/patchedRightPanelStore";

import { parseA1CellRange } from "./workHighlight";

export interface WorkFileRevealTarget {
  readonly slide?: number;
  readonly page?: number;
  readonly sheet?: string;
  readonly highlight?: WorkPanelHighlightTarget;
}

export interface PresentationSlideState {
  /** 1-based active slide number. */
  readonly slideIndex: number;
  readonly slideCount: number;
}

export interface WorkFileOpenTarget {
  readonly relativePath: string;
  readonly line?: number;
  readonly slide?: number;
  readonly page?: number;
  readonly sheet?: string;
  readonly refresh?: boolean;
  readonly activate?: boolean;
  readonly highlight?: WorkPanelHighlightTarget;
}

export const PRESENTATION_SLIDE_STORAGE_KEY = "t3code:presentation-slide-state:v1";
const PRESENTATION_SLIDE_STORAGE_VERSION = 1;
export const PRESENTATION_SLIDE_MAX_ENTRIES = 200;
export const WORK_PANEL_REPORT_DEBOUNCE_MS = 500;
const WORK_FILE_VIEW_MAX_ENTRIES = 200;
const WORK_WINDOW_ID_STORAGE_KEY = "t3code:work-window-id:v1";
const MAX_STALE_CAS_RETRIES = 3;
// One renderer multiplexes its controllers on one socket. Switching threads
// must never reset the server's high-water mark.
let reportSequence = 0;

function readPanelWidth(hostKey: string): number | undefined {
  try {
    const width = getLocalStorageItem(`t3code:preview-panel-width:${hostKey}`, Schema.Finite);
    return width !== null && width > 0 ? Math.round(width) : undefined;
  } catch {
    return undefined;
  }
}

interface PresentationSlideStoreState {
  byFileKey: Record<string, PresentationSlideState>;
  setPresentationSlide: (
    ref: ScopedThreadRef,
    relativePath: string,
    slideIndex: number,
    slideCount: number,
  ) => void;
  clearPresentationSlide: (ref: ScopedThreadRef, relativePath: string) => void;
  clearThreadSlides: (ref: ScopedThreadRef) => void;
}

export function presentationSlideKey(ref: ScopedThreadRef, relativePath: string): string {
  return `${scopedThreadKey(rightPanelHostRef(ref))}:${relativePath}`;
}

export function parsePresentationSlideKey(key: string): {
  readonly environmentId: EnvironmentId;
  readonly threadKey: string;
  readonly relativePath: string;
} | null {
  const firstColon = key.indexOf(":");
  if (firstColon <= 0 || firstColon >= key.length - 1) return null;
  const secondColon = key.indexOf(":", firstColon + 1);
  if (secondColon <= firstColon + 1 || secondColon >= key.length - 1) return null;
  const threadKey = key.slice(0, secondColon);
  const parsedThread = parseScopedThreadKey(threadKey);
  if (!parsedThread) return null;
  const relativePath = key.slice(secondColon + 1);
  if (relativePath.length === 0 || relativePath.length > 1024) return null;
  return {
    environmentId: parsedThread.environmentId,
    threadKey,
    relativePath,
  };
}

export function selectPresentationSlide(
  byFileKey: Record<string, PresentationSlideState>,
  ref: ScopedThreadRef | null | undefined,
  relativePath: string | null | undefined,
): PresentationSlideState | undefined {
  if (!ref || !relativePath) return undefined;
  return byFileKey[presentationSlideKey(ref, relativePath)];
}

export function migratePersistedPresentationSlideState(persistedState: unknown): {
  byFileKey: Record<string, PresentationSlideState>;
} {
  if (!persistedState || typeof persistedState !== "object") {
    return { byFileKey: {} };
  }
  const rawByFileKey =
    "byFileKey" in persistedState &&
    persistedState.byFileKey &&
    typeof persistedState.byFileKey === "object" &&
    !Array.isArray(persistedState.byFileKey)
      ? (persistedState.byFileKey as Record<string, unknown>)
      : null;
  if (!rawByFileKey) {
    return { byFileKey: {} };
  }
  const entries: Array<[string, PresentationSlideState]> = [];
  for (const [key, value] of Object.entries(rawByFileKey)) {
    if (!parsePresentationSlideKey(key)) continue;
    if (!value || typeof value !== "object") continue;
    const record = value as Record<string, unknown>;
    const slideIndex = record.slideIndex;
    const slideCount = record.slideCount;
    if (
      typeof slideIndex !== "number" ||
      typeof slideCount !== "number" ||
      !Number.isSafeInteger(slideIndex) ||
      !Number.isSafeInteger(slideCount) ||
      slideIndex < 1 ||
      slideCount < 1 ||
      slideIndex > slideCount
    ) {
      continue;
    }
    entries.push([key, { slideIndex, slideCount }]);
  }
  const capped =
    entries.length > PRESENTATION_SLIDE_MAX_ENTRIES
      ? entries.slice(-PRESENTATION_SLIDE_MAX_ENTRIES)
      : entries;
  return { byFileKey: Object.fromEntries(capped) };
}

interface WorkFileViewStoreState {
  byFileKey: Record<string, WorkFileViewState>;
  hydratedThreads: Record<string, boolean>;
  updateFileView: (
    ref: ScopedThreadRef,
    relativePath: string,
    patch: Partial<WorkFileViewState>,
  ) => void;
  setDocumentTitle: (ref: ScopedThreadRef, relativePath: string, title: string | null) => void;
  setThreadHydrated: (ref: ScopedThreadRef, hydrated: boolean) => void;
  clearFileView: (ref: ScopedThreadRef, relativePath: string) => void;
  clearThreadFiles: (ref: ScopedThreadRef) => void;
}

function shallowEqualFileView(
  a: WorkFileViewState | undefined,
  b: WorkFileViewState | undefined,
): boolean {
  if (a === b) return true;
  if (a === undefined || b === undefined) return false;
  return (
    a.slide === b.slide &&
    a.slideCount === b.slideCount &&
    a.page === b.page &&
    a.sheet === b.sheet &&
    a.zoom === b.zoom &&
    a.selection === b.selection &&
    a.mode === b.mode &&
    a.dirty === b.dirty &&
    a.baseSha256 === b.baseSha256 &&
    a.documentTitle === b.documentTitle &&
    JSON.stringify(a.scroll) === JSON.stringify(b.scroll)
  );
}

export const useWorkFileViewStore = create<WorkFileViewStoreState>()((set, get) => ({
  byFileKey: {},
  hydratedThreads: {},
  updateFileView: (ref, relativePath, patch) => {
    const trimmed = relativePath.trim();
    if (trimmed.length === 0 || trimmed.length > 1024) return;
    const key = presentationSlideKey(ref, trimmed);
    const current = get().byFileKey[key];
    const next: {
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
    } = { ...current };
    if (patch.slide !== undefined && Number.isSafeInteger(patch.slide) && patch.slide >= 1) {
      next.slide = patch.slide;
    }
    if (
      patch.slideCount !== undefined &&
      Number.isSafeInteger(patch.slideCount) &&
      patch.slideCount >= 1
    ) {
      next.slideCount = patch.slideCount;
    }
    if (patch.page !== undefined && Number.isSafeInteger(patch.page) && patch.page >= 1) {
      next.page = patch.page;
    }
    if (patch.sheet !== undefined && patch.sheet.trim().length > 0) {
      next.sheet = patch.sheet.trim();
    }
    if (patch.scroll !== undefined) {
      next.scroll = patch.scroll;
    }
    if (patch.zoom !== undefined && Number.isFinite(patch.zoom) && patch.zoom > 0) {
      next.zoom = patch.zoom;
    }
    if (patch.selection !== undefined) {
      next.selection = patch.selection;
    }
    if (patch.mode !== undefined) {
      next.mode = patch.mode;
    }
    if (patch.dirty !== undefined) {
      next.dirty = patch.dirty;
    }
    if (patch.baseSha256 !== undefined && patch.baseSha256.trim().length > 0) {
      next.baseSha256 = patch.baseSha256.trim();
    }
    if (patch.documentTitle !== undefined && patch.documentTitle.trim().length > 0) {
      next.documentTitle = patch.documentTitle.trim();
    }
    if (shallowEqualFileView(current, next)) return;
    set((state) => {
      const { [key]: _existing, ...rest } = state.byFileKey;
      const entries = Object.entries(rest);
      entries.push([key, next]);
      const capped =
        entries.length > WORK_FILE_VIEW_MAX_ENTRIES
          ? entries.slice(-WORK_FILE_VIEW_MAX_ENTRIES)
          : entries;
      return { byFileKey: Object.fromEntries(capped) };
    });
  },
  setDocumentTitle: (ref, relativePath, title) => {
    const trimmedTitle = title?.trim() ?? "";
    if (trimmedTitle.length === 0) return;
    get().updateFileView(ref, relativePath, { documentTitle: trimmedTitle });
  },
  setThreadHydrated: (ref, hydrated) => {
    const key = scopedThreadKey(rightPanelHostRef(ref));
    if (get().hydratedThreads[key] === hydrated) return;
    set((state) => ({
      hydratedThreads: {
        ...state.hydratedThreads,
        [key]: hydrated,
      },
    }));
  },
  clearFileView: (ref, relativePath) => {
    const key = presentationSlideKey(ref, relativePath);
    if (!(key in get().byFileKey)) return;
    set((state) => {
      const { [key]: _removed, ...byFileKey } = state.byFileKey;
      return { byFileKey };
    });
  },
  clearThreadFiles: (ref) => {
    const hostKey = scopedThreadKey(rightPanelHostRef(ref));
    const prefix = `${hostKey}:`;
    const current = get();
    const hasFiles = Object.keys(current.byFileKey).some((key) => key.startsWith(prefix));
    const hasHydrated = hostKey in current.hydratedThreads;
    if (!hasFiles && !hasHydrated) return;
    set((state) => {
      const { [hostKey]: _removedHydrated, ...hydratedThreads } = state.hydratedThreads;
      return {
        byFileKey: Object.fromEntries(
          Object.entries(state.byFileKey).filter(([key]) => !key.startsWith(prefix)),
        ),
        hydratedThreads,
      };
    });
  },
}));

export function selectWorkFileViewState(
  byFileKey: Record<string, WorkFileViewState>,
  ref: ScopedThreadRef | null | undefined,
  relativePath: string | null | undefined,
): WorkFileViewState | undefined {
  if (!ref || !relativePath) return undefined;
  return byFileKey[presentationSlideKey(ref, relativePath)];
}

export function selectWorkFileDocumentTitle(
  byFileKey: Record<string, WorkFileViewState>,
  ref: ScopedThreadRef | null | undefined,
  relativePath: string | null | undefined,
): string | undefined {
  return selectWorkFileViewState(byFileKey, ref, relativePath)?.documentTitle;
}

export function isWorkPanelHydrated(ref: ScopedThreadRef | null | undefined): boolean {
  if (!ref) return true;
  const hostKey = scopedThreadKey(rightPanelHostRef(ref));
  const value = useWorkFileViewStore.getState().hydratedThreads[hostKey];
  return value !== false;
}

export const usePresentationSlideStore = create<PresentationSlideStoreState>()(
  persist(
    (set, get) => ({
      byFileKey: {},
      setPresentationSlide: (ref, relativePath, slideIndex, slideCount) => {
        if (
          !Number.isSafeInteger(slideIndex) ||
          !Number.isSafeInteger(slideCount) ||
          slideIndex < 1 ||
          slideCount < 1
        ) {
          return;
        }
        const clampedSlideIndex = Math.min(slideIndex, slideCount);
        const key = presentationSlideKey(ref, relativePath);
        const current = get().byFileKey[key];
        if (current?.slideIndex === clampedSlideIndex && current.slideCount === slideCount) {
          return;
        }
        set((state) => {
          const { [key]: _existing, ...rest } = state.byFileKey;
          const entries = Object.entries(rest);
          entries.push([key, { slideIndex: clampedSlideIndex, slideCount }]);
          const capped =
            entries.length > PRESENTATION_SLIDE_MAX_ENTRIES
              ? entries.slice(-PRESENTATION_SLIDE_MAX_ENTRIES)
              : entries;
          return { byFileKey: Object.fromEntries(capped) };
        });
        useWorkFileViewStore
          .getState()
          .updateFileView(ref, relativePath, { slide: clampedSlideIndex, slideCount });
      },
      clearPresentationSlide: (ref, relativePath) => {
        const key = presentationSlideKey(ref, relativePath);
        if (key in get().byFileKey) {
          set((state) => {
            const { [key]: _removed, ...byFileKey } = state.byFileKey;
            return { byFileKey };
          });
        }
        const existingFileView = useWorkFileViewStore.getState().byFileKey[key];
        if (
          existingFileView !== undefined &&
          (existingFileView.slide !== undefined || existingFileView.slideCount !== undefined)
        ) {
          const { slide: _slide, slideCount: _slideCount, ...restView } = existingFileView;
          useWorkFileViewStore.setState((state) => ({
            byFileKey:
              Object.keys(restView).length === 0
                ? Object.fromEntries(
                    Object.entries(state.byFileKey).filter(([entryKey]) => entryKey !== key),
                  )
                : { ...state.byFileKey, [key]: restView },
          }));
        }
      },
      clearThreadSlides: (ref) => {
        const slidePrefix = `${scopedThreadKey(rightPanelHostRef(ref))}:`;
        const current = get().byFileKey;
        if (!Object.keys(current).some((key) => key.startsWith(slidePrefix))) return;
        set((state) => ({
          byFileKey: Object.fromEntries(
            Object.entries(state.byFileKey).filter(([key]) => !key.startsWith(slidePrefix)),
          ),
        }));
      },
    }),
    {
      name: PRESENTATION_SLIDE_STORAGE_KEY,
      version: PRESENTATION_SLIDE_STORAGE_VERSION,
      storage: createJSONStorage(() =>
        resolveStorage(typeof window !== "undefined" ? window.localStorage : undefined),
      ),
      partialize: (state) => ({
        byFileKey: state.byFileKey,
      }),
      migrate: migratePersistedPresentationSlideState,
    },
  ),
);

onRightPanelThreadRemoved((ref) => {
  usePresentationSlideStore.getState().clearThreadSlides(ref);
  useWorkFileViewStore.getState().clearThreadFiles(ref);
});

const EMPTY_PANEL_STATE: ThreadRightPanelState = {
  isOpen: false,
  activeSurfaceId: null,
  surfaces: [],
};

function normalizeWorkRevealLine(line: number | undefined): number | null {
  if (line === undefined || !Number.isFinite(line)) return null;
  return Math.max(1, Math.trunc(line));
}

function buildWorkFileSurface(
  relativePath: string,
  revealLine: number | null,
  revealRequestId: number,
  revealTarget?: WorkFileRevealTarget,
  refreshRevision?: number,
): Extract<RightPanelSurface, { kind: "file" }> {
  return {
    id: `file:${relativePath}`,
    kind: "file",
    relativePath,
    revealLine,
    revealRequestId,
    ...(revealTarget !== undefined &&
    (revealTarget.slide !== undefined ||
      revealTarget.page !== undefined ||
      revealTarget.sheet !== undefined ||
      revealTarget.highlight !== undefined)
      ? { revealTarget }
      : {}),
    ...(refreshRevision !== undefined && refreshRevision > 0 ? { refreshRevision } : {}),
  };
}

/**
 * Agent-driven file open/refresh from Work MCP (does not bump userActionRevision as a user action).
 * Drives upstream `useRightPanelStore` through its public state surface.
 */
export function openWorkFile(ref: ScopedThreadRef, target: WorkFileOpenTarget): void {
  const relativePath = target.relativePath.trim();
  if (relativePath.length === 0) return;
  const hostRef = rightPanelHostRef(ref);
  const hostKey = scopedThreadKey(hostRef);
  const highlightSlide =
    target.highlight?.kind === "slideShape" ? target.highlight.slide : undefined;
  const effectiveSlide = target.slide ?? highlightSlide;
  const normalizedSlide =
    effectiveSlide !== undefined && Number.isSafeInteger(effectiveSlide) && effectiveSlide >= 1
      ? effectiveSlide
      : undefined;
  const normalizedPage =
    target.page !== undefined && Number.isSafeInteger(target.page) && target.page >= 1
      ? target.page
      : undefined;
  const highlightSheet =
    target.highlight?.kind === "cellRange"
      ? target.highlight.sheet?.trim() || parseA1CellRange(target.highlight.range)?.sheet
      : undefined;
  const normalizedSheet = target.sheet?.trim() || highlightSheet || undefined;
  const activate = target.activate !== false;
  const revealTarget: WorkFileRevealTarget | undefined =
    normalizedSlide !== undefined ||
    normalizedPage !== undefined ||
    normalizedSheet !== undefined ||
    target.highlight !== undefined
      ? {
          ...(normalizedSlide === undefined ? {} : { slide: normalizedSlide }),
          ...(normalizedPage === undefined ? {} : { page: normalizedPage }),
          ...(normalizedSheet === undefined ? {} : { sheet: normalizedSheet }),
          ...(target.highlight === undefined ? {} : { highlight: target.highlight }),
        }
      : undefined;

  useRightPanelStore.setState((state) => {
    const current = state.byThreadKey[hostKey] ?? EMPTY_PANEL_STATE;
    const withoutStandaloneExplorer = activate
      ? current.surfaces.filter((surface) => surface.kind !== "files")
      : current.surfaces;
    const surfaceId = `file:${relativePath}` as const;
    const existing = withoutStandaloneExplorer.find(
      (surface): surface is Extract<RightPanelSurface, { kind: "file" }> =>
        surface.id === surfaceId && surface.kind === "file",
    );
    const nextRevealLine =
      target.line !== undefined
        ? normalizeWorkRevealLine(target.line)
        : target.refresh
          ? null
          : (existing?.revealLine ?? null);
    const nextRefreshRevision = target.refresh
      ? (existing?.refreshRevision ?? 0) + 1
      : (existing?.refreshRevision ?? 0);
    const surface = buildWorkFileSurface(
      relativePath,
      nextRevealLine,
      (existing?.revealRequestId ?? 0) + 1,
      revealTarget ?? (target.refresh ? undefined : existing?.revealTarget),
      nextRefreshRevision,
    );
    const nextThreadState: ThreadRightPanelState = {
      ...current,
      isOpen: activate ? true : current.isOpen,
      activeSurfaceId: activate ? surface.id : current.activeSurfaceId,
      surfaces: existing
        ? withoutStandaloneExplorer.map((entry) => (entry.id === surface.id ? surface : entry))
        : [...withoutStandaloneExplorer, surface],
    };
    return {
      byThreadKey: {
        ...state.byThreadKey,
        [hostKey]: nextThreadState,
      },
    };
  });

  if (normalizedSlide !== undefined) {
    const existingSlide =
      usePresentationSlideStore.getState().byFileKey[`${hostKey}:${relativePath}`];
    usePresentationSlideStore
      .getState()
      .setPresentationSlide(
        hostRef,
        relativePath,
        normalizedSlide,
        Math.max(existingSlide?.slideCount ?? normalizedSlide, normalizedSlide),
      );
  }
  if (normalizedPage !== undefined || normalizedSheet !== undefined) {
    useWorkFileViewStore.getState().updateFileView(hostRef, relativePath, {
      ...(normalizedPage === undefined ? {} : { page: normalizedPage }),
      ...(normalizedSheet === undefined ? {} : { sheet: normalizedSheet }),
    });
  }
}

const ACTIVE_PANEL_MAX_OPEN_FILES = 32;

interface ActivePanelSyncBinding {
  readonly windowId: string;
  readonly panelRevision: number;
  readonly connectionId?: string | undefined;
}

const activePanelSyncBindings = new Map<string, ActivePanelSyncBinding>();

export function setActivePanelSyncBinding(
  ref: ScopedThreadRef,
  binding: ActivePanelSyncBinding | null,
): void {
  const key = scopedThreadKey(rightPanelHostRef(ref));
  if (binding === null) {
    activePanelSyncBindings.delete(key);
  } else {
    activePanelSyncBindings.set(key, binding);
  }
}

export function resetActivePanelSyncBindingsForTests(): void {
  activePanelSyncBindings.clear();
}

export function readActivePanelContext(ref: ScopedThreadRef): ActivePanelContext | undefined {
  const state = useRightPanelStore.getState();
  const hostRef = rightPanelHostRef(ref);
  const threadKey = scopedThreadKey(hostRef);
  const panel = state.byThreadKey[threadKey];
  if (!panel) return undefined;
  const openFilePaths: string[] = [];
  const seenPaths = new Set<string>();
  for (const surface of panel.surfaces) {
    if (surface.kind !== "file" || surface.id.startsWith("attachment:")) continue;
    const relativePath = surface.relativePath.trim();
    if (relativePath.length === 0 || relativePath.length > 1024 || seenPaths.has(relativePath)) {
      continue;
    }
    seenPaths.add(relativePath);
    openFilePaths.push(relativePath);
    if (openFilePaths.length >= ACTIVE_PANEL_MAX_OPEN_FILES) break;
  }
  const activeSurface =
    panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId) ?? null;
  const activeFilePath =
    activeSurface?.kind === "file" && !activeSurface.id.startsWith("attachment:")
      ? activeSurface.relativePath.trim()
      : "";
  const slide =
    activeFilePath.length > 0
      ? usePresentationSlideStore.getState().byFileKey[`${threadKey}:${activeFilePath}`]
      : undefined;
  const fileView =
    activeFilePath.length > 0
      ? useWorkFileViewStore.getState().byFileKey[`${threadKey}:${activeFilePath}`]
      : undefined;
  const activeTarget =
    activeSurface?.kind === "file" && !activeSurface.id.startsWith("attachment:")
      ? activeSurface.revealTarget
      : undefined;
  const effectivePage = activeTarget?.page ?? fileView?.page;
  const effectiveSheet = activeTarget?.sheet ?? fileView?.sheet;
  const effectiveSelection = fileView?.selection;
  const activeFile =
    activeFilePath.length > 0 && activeFilePath.length <= 1024
      ? {
          relativePath: activeFilePath,
          ...(slide !== undefined
            ? { slideIndex: slide.slideIndex, slideCount: slide.slideCount }
            : fileView?.slide !== undefined
              ? {
                  slideIndex: fileView.slide,
                  ...(fileView.slideCount === undefined ? {} : { slideCount: fileView.slideCount }),
                }
              : activeTarget?.slide !== undefined
                ? { slideIndex: activeTarget.slide }
                : {}),
          ...(effectivePage !== undefined ? { pageNumber: effectivePage } : {}),
          ...(effectiveSheet !== undefined ? { sheetName: effectiveSheet } : {}),
          ...(effectiveSelection !== undefined && effectiveSelection.length > 0
            ? { selection: effectiveSelection }
            : {}),
        }
      : undefined;
  if (!panel.isOpen && openFilePaths.length === 0 && activeFile === undefined) {
    return undefined;
  }
  const activeSurfaceId =
    panel.activeSurfaceId !== null &&
    panel.activeSurfaceId.trim().length > 0 &&
    panel.activeSurfaceId.trim().length <= 1024
      ? panel.activeSurfaceId.trim()
      : null;
  const syncBinding = activePanelSyncBindings.get(threadKey);
  const topLevelSelection =
    effectiveSelection !== undefined && effectiveSelection.trim().length > 0
      ? effectiveSelection.trim().slice(0, 2048)
      : undefined;
  return {
    isOpen: panel.isOpen,
    activeSurfaceId,
    ...(activeFile === undefined ? {} : { activeFile }),
    openFilePaths,
    ...(syncBinding === undefined
      ? {}
      : {
          windowId: syncBinding.windowId,
          panelRevision: syncBinding.panelRevision,
          ...(syncBinding.connectionId === undefined
            ? {}
            : { connectionId: syncBinding.connectionId }),
        }),
    ...(topLevelSelection === undefined ? {} : { selection: topLevelSelection }),
  };
}

const MAX_APPLIED_WORK_PANEL_REQUESTS = 256;
const appliedWorkPanelRequestIds = new Set<string>();

/**
 * Applies a server->client `work-panel-open` stream event to `useRightPanelStore`, deduplicating by `requestId`.
 */
export function applyWorkPanelOpenRequest(
  ref: ScopedThreadRef,
  request: WorkPanelOpenRequest,
): boolean {
  if (appliedWorkPanelRequestIds.has(request.requestId)) {
    return false;
  }
  appliedWorkPanelRequestIds.add(request.requestId);
  if (appliedWorkPanelRequestIds.size > MAX_APPLIED_WORK_PANEL_REQUESTS) {
    for (const oldest of appliedWorkPanelRequestIds) {
      appliedWorkPanelRequestIds.delete(oldest);
      if (appliedWorkPanelRequestIds.size <= MAX_APPLIED_WORK_PANEL_REQUESTS) break;
    }
  }
  openWorkFile(ref, {
    relativePath: request.relativePath,
    ...(request.line === undefined ? {} : { line: request.line }),
    ...(request.slide === undefined ? {} : { slide: request.slide }),
    ...(request.page === undefined ? {} : { page: request.page }),
    ...(request.sheet === undefined ? {} : { sheet: request.sheet }),
    ...(request.refresh === undefined ? {} : { refresh: request.refresh }),
    ...(request.activate === undefined ? {} : { activate: request.activate }),
    ...(request.highlight === undefined ? {} : { highlight: request.highlight }),
  });
  return true;
}

export function resetAppliedWorkPanelRequestsForTests(): void {
  appliedWorkPanelRequestIds.clear();
  appliedWorkPanelRenames.clear();
  workEditorMountKeys.clear();
}

const MAX_APPLIED_WORK_PANEL_RENAMES = 256;
const appliedWorkPanelRenames = new Set<string>();
const workEditorMountKeys = new Map<string, string>();

/**
 * Returns a stable React mount key for an open Work editor so an atomic starter rename
 * (`from` -> `to`) re-binds the live mounted editor without unmounting or losing dirty buffers.
 */
export function getWorkEditorMountKey(
  ref: ScopedThreadRef | null | undefined,
  relativePath: string,
): string {
  if (!ref) return relativePath;
  const hostKey = scopedThreadKey(rightPanelHostRef(ref));
  const mapKey = `${hostKey}:${relativePath}`;
  const existing = workEditorMountKeys.get(mapKey);
  if (existing !== undefined) return existing;
  const mountKey = `${mapKey}:${randomUUID()}`;
  workEditorMountKeys.set(mapKey, mountKey);
  return mountKey;
}

/**
 * Applies a server->client `work-panel-renamed` stream event so open tabs, per-file view state,
 * slide positions, and mounted editors re-bind cleanly to the new path without reloading.
 */
export function applyWorkPanelRenamed(ref: ScopedThreadRef, event: WorkPanelRenamedEvent): boolean {
  const from = event.from.trim();
  const to = event.to.trim();
  if (from.length === 0 || to.length === 0 || from === to) return false;
  const dedupKey = `${scopedThreadKey(ref)}:${event.revision}:${from}->${to}`;
  if (appliedWorkPanelRenames.has(dedupKey)) return false;
  appliedWorkPanelRenames.add(dedupKey);
  if (appliedWorkPanelRenames.size > MAX_APPLIED_WORK_PANEL_RENAMES) {
    for (const oldest of appliedWorkPanelRenames) {
      appliedWorkPanelRenames.delete(oldest);
      if (appliedWorkPanelRenames.size <= MAX_APPLIED_WORK_PANEL_RENAMES) break;
    }
  }

  const hostRef = rightPanelHostRef(ref);
  const hostKey = scopedThreadKey(hostRef);
  const fromKey = `${hostKey}:${from}`;
  const toKey = `${hostKey}:${to}`;

  // Preserve the editor's React mount key across the path rename so React does not remount it.
  const stableMountKey = workEditorMountKeys.get(fromKey) ?? fromKey;
  workEditorMountKeys.set(toKey, stableMountKey);
  workEditorMountKeys.delete(fromKey);

  // Move per-file view state & slide store entries atomically before updating panel surfaces.
  const currentFileViews = useWorkFileViewStore.getState().byFileKey;
  if (fromKey in currentFileViews) {
    const moved = currentFileViews[fromKey]!;
    const { [fromKey]: _removed, ...rest } = currentFileViews;
    useWorkFileViewStore.setState({
      byFileKey: { ...rest, [toKey]: moved },
    });
  }
  const currentSlides = usePresentationSlideStore.getState().byFileKey;
  if (fromKey in currentSlides) {
    const moved = currentSlides[fromKey]!;
    const { [fromKey]: _removed, ...rest } = currentSlides;
    usePresentationSlideStore.setState({
      byFileKey: { ...rest, [toKey]: moved },
    });
  }

  const fromSurfaceId = `file:${from}` as const;
  const toSurfaceId = `file:${to}` as const;
  useRightPanelStore.setState((state) => {
    const current = state.byThreadKey[hostKey];
    if (!current) return state;
    const hasToSurface = current.surfaces.some((surface) => surface.id === toSurfaceId);
    let changed = false;
    const nextSurfaces: RightPanelSurface[] = [];
    for (const surface of current.surfaces) {
      if (
        surface.kind === "file" &&
        (surface.id === fromSurfaceId || surface.relativePath === from)
      ) {
        changed = true;
        if (!hasToSurface) {
          nextSurfaces.push({
            ...surface,
            id: toSurfaceId,
            relativePath: to,
          });
        }
        continue;
      }
      nextSurfaces.push(surface);
    }
    if (!changed) return state;
    return {
      byThreadKey: {
        ...state.byThreadKey,
        [hostKey]: {
          ...current,
          activeSurfaceId:
            current.activeSurfaceId === fromSurfaceId ? toSurfaceId : current.activeSurfaceId,
          surfaces: nextSurfaces,
        },
      },
    };
  });
  return true;
}

export function resetAppliedWorkPanelRenamesForTests(): void {
  appliedWorkPanelRenames.clear();
  workEditorMountKeys.clear();
}

const isWorkPersistedSurface = (
  surface: RightPanelSurface,
): surface is
  | Extract<RightPanelSurface, { kind: "file" }>
  | Extract<RightPanelSurface, { kind: "files" }>
  | Extract<RightPanelSurface, { kind: "preview" }>
  | Extract<RightPanelSurface, { kind: "thread" }> => {
  if (surface.kind === "file") {
    return !surface.id.startsWith("attachment:") && surface.attachment === undefined;
  }
  return surface.kind === "files" || surface.kind === "preview" || surface.kind === "thread";
};

function toWorkPanelSurface(
  surface: RightPanelSurface,
  ref: ScopedThreadRef,
  filesByKey: Record<string, WorkFileViewState>,
): WorkPanelSurface | null {
  if (!isWorkPersistedSurface(surface)) return null;
  if (surface.kind === "file") {
    const relativePath = surface.relativePath.trim();
    if (relativePath.length === 0) return null;
    const documentTitle = selectWorkFileDocumentTitle(filesByKey, ref, relativePath);
    return {
      id: surface.id,
      kind: "file",
      relativePath,
      ...(surface.tabMode === "preview" ? { tabMode: "preview" as const } : {}),
      ...(surface.folderTrail !== undefined && surface.folderTrail.trim().length > 0
        ? { folderTrail: surface.folderTrail.trim() }
        : {}),
      ...(documentTitle !== undefined ? { documentTitle } : {}),
    };
  }
  if (surface.kind === "files") {
    return {
      id: "files",
      kind: "files",
      ...(surface.folderTrail !== undefined && surface.folderTrail.trim().length > 0
        ? { folderTrail: surface.folderTrail.trim() }
        : {}),
    };
  }
  if (surface.kind === "preview") {
    return {
      id: surface.id,
      kind: "preview",
    };
  }
  return {
    id: surface.id,
    kind: "thread",
    threadId: surface.threadId,
  };
}

function fromWorkPanelSurface(
  surface: WorkPanelSurface,
  existingById: ReadonlyMap<string, RightPanelSurface>,
): RightPanelSurface {
  const existing = existingById.get(surface.id);
  if (surface.kind === "file") {
    const existingFile = existing?.kind === "file" ? existing : undefined;
    return {
      id: `file:${surface.relativePath}`,
      kind: "file",
      relativePath: surface.relativePath,
      revealLine: existingFile?.revealLine ?? null,
      revealRequestId: existingFile?.revealRequestId ?? 0,
      ...(existingFile?.revealTarget !== undefined
        ? { revealTarget: existingFile.revealTarget }
        : {}),
      ...(existingFile?.refreshRevision !== undefined
        ? { refreshRevision: existingFile.refreshRevision }
        : {}),
      ...(surface.tabMode === "preview" ? { tabMode: "preview" as const } : {}),
      ...(surface.folderTrail !== undefined ? { folderTrail: surface.folderTrail } : {}),
    };
  }
  if (surface.kind === "files") {
    return {
      id: "files",
      kind: "files",
      ...(surface.folderTrail !== undefined ? { folderTrail: surface.folderTrail } : {}),
    };
  }
  if (surface.kind === "preview") {
    if (existing?.kind === "preview") return existing;
    return surface.id === "browser:new"
      ? { id: "browser:new", kind: "preview", resourceId: null }
      : {
          id: surface.id.startsWith("browser:")
            ? (surface.id as `browser:${string}`)
            : `browser:${surface.id}`,
          kind: "preview",
          resourceId: surface.id.startsWith("browser:")
            ? surface.id.slice("browser:".length)
            : surface.id,
        };
  }
  return {
    id: `thread:${surface.threadId}`,
    kind: "thread",
    threadId: surface.threadId,
  };
}

/**
 * Extracts the Work-only persistable panel snapshot from upstream `useRightPanelStore`.
 * Code-only surfaces (diff, terminal, pull-request, issue, etc.) are excluded.
 */
export function extractWorkPanelViewState(
  ref: ScopedThreadRef,
  options?: { readonly widthPx?: number; readonly maximized?: boolean },
): WorkPanelViewState {
  const hostRef = rightPanelHostRef(ref);
  const hostKey = scopedThreadKey(hostRef);
  const panel = useRightPanelStore.getState().byThreadKey[hostKey];
  const filesByKey = useWorkFileViewStore.getState().byFileKey;
  if (!panel) {
    return {
      isOpen: false,
      maximized: options?.maximized ?? false,
      ...(options?.widthPx !== undefined ? { widthPx: options.widthPx } : {}),
      activeSurfaceId: null,
      surfaces: [],
    };
  }
  const width = options?.widthPx ?? readPanelWidth(hostKey);
  const surfaces: WorkPanelSurface[] = [];
  for (const surface of panel.surfaces) {
    const converted = toWorkPanelSurface(surface, hostRef, filesByKey);
    if (converted !== null) surfaces.push(converted);
  }
  const surfaceIds = new Set(surfaces.map((surface) => surface.id));
  const activeSurfaceId =
    panel.activeSurfaceId !== null && surfaceIds.has(panel.activeSurfaceId)
      ? panel.activeSurfaceId
      : (surfaces[0]?.id ?? null);
  return {
    isOpen: panel.isOpen,
    maximized: options?.maximized ?? panel.maximized ?? false,
    ...(width !== undefined && width > 0 ? { widthPx: Math.round(width) } : {}),
    activeSurfaceId,
    surfaces,
  };
}

/** Collects persisted per-file view entries for `ref` from both slide & file-view stores. */
export function extractWorkFilesMap(ref: ScopedThreadRef): Record<string, WorkFileViewState> {
  const hostRef = rightPanelHostRef(ref);
  const prefix = `${scopedThreadKey(hostRef)}:`;
  const result: Record<string, WorkFileViewState> = {};
  const fileViews = useWorkFileViewStore.getState().byFileKey;
  for (const [key, value] of Object.entries(fileViews)) {
    if (!key.startsWith(prefix)) continue;
    const relativePath = key.slice(prefix.length);
    if (relativePath.length === 0) continue;
    result[relativePath] = { ...value };
  }
  const slides = usePresentationSlideStore.getState().byFileKey;
  for (const [key, slide] of Object.entries(slides)) {
    if (!key.startsWith(prefix)) continue;
    const relativePath = key.slice(prefix.length);
    if (relativePath.length === 0) continue;
    result[relativePath] = {
      ...result[relativePath],
      slide: slide.slideIndex,
      slideCount: slide.slideCount,
    };
  }
  const entries = Object.entries(result);
  if (entries.length > WORK_THREAD_VIEW_STATE_MAX_FILES) {
    return Object.fromEntries(entries.slice(-WORK_THREAD_VIEW_STATE_MAX_FILES));
  }
  return result;
}

/**
 * Hydrates upstream `useRightPanelStore`, `usePresentationSlideStore`, and `useWorkFileViewStore`
 * from a server `ThreadWorkspaceState`. On live updates from another window, preserves this
 * window's own active tab and selection.
 */
export function hydrateLocalStoresFromServerState(
  ref: ScopedThreadRef,
  serverState: ThreadWorkspaceState,
  options: { readonly isInitialHydration: boolean },
): void {
  const hostRef = rightPanelHostRef(ref);
  const hostKey = scopedThreadKey(hostRef);

  if (
    serverState.panel.widthPx !== undefined &&
    readPanelWidth(hostKey) !== serverState.panel.widthPx
  ) {
    try {
      setLocalStorageItem(
        `t3code:preview-panel-width:${hostKey}`,
        serverState.panel.widthPx,
        Schema.Finite,
      );
    } catch {
      // Storage may be unavailable. The panel still works at its default width.
    }
  }
  // Hydrate files & slides BEFORE updating panel surfaces so newly mounted viewers read the
  // restored slide/page/sheet/scroll/zoom on their very first render (never emitting slide 1).
  const existingFileViews = useWorkFileViewStore.getState().byFileKey;
  const nextFileViews: Record<string, WorkFileViewState> = { ...existingFileViews };
  const nextSlides: Record<string, PresentationSlideState> = {
    ...usePresentationSlideStore.getState().byFileKey,
  };
  // A server deletion or eviction must also remove stale browser entries.
  const prefix = hostKey + ":";
  for (const key of Object.keys(nextFileViews)) {
    if (!key.startsWith(prefix) || Object.hasOwn(serverState.files, key.slice(prefix.length)))
      continue;
    const selection = nextFileViews[key]?.selection;
    if (!options.isInitialHydration && selection !== undefined) nextFileViews[key] = { selection };
    else delete nextFileViews[key];
  }
  for (const key of Object.keys(nextSlides)) {
    if (key.startsWith(prefix) && serverState.files[key.slice(prefix.length)]?.slide === undefined)
      delete nextSlides[key];
  }
  for (const [relativePath, serverFile] of Object.entries(serverState.files)) {
    const fileKey = `${hostKey}:${relativePath}`;
    const localFile = existingFileViews[fileKey];
    const { selection: _ignored, ...shared } = serverFile;
    const mergedFile: WorkFileViewState = {
      ...shared,
      // On live multi-window convergence, keep this window's own selection.
      ...(!options.isInitialHydration && localFile?.selection !== undefined
        ? { selection: localFile.selection }
        : {}),
    };
    delete nextFileViews[fileKey];
    nextFileViews[fileKey] = mergedFile;
    if (serverFile.slide !== undefined) {
      const slideCount = Math.max(serverFile.slideCount ?? serverFile.slide, serverFile.slide);
      delete nextSlides[fileKey];
      nextSlides[fileKey] = { slideIndex: serverFile.slide, slideCount };
    }
  }
  for (const surface of serverState.panel.surfaces) {
    if (surface.kind === "file" && surface.documentTitle !== undefined) {
      const fileKey = `${hostKey}:${surface.relativePath}`;
      nextFileViews[fileKey] = {
        ...nextFileViews[fileKey],
        documentTitle: surface.documentTitle,
      };
    }
  }
  useWorkFileViewStore.setState({
    byFileKey: Object.fromEntries(Object.entries(nextFileViews).slice(-WORK_FILE_VIEW_MAX_ENTRIES)),
  });
  usePresentationSlideStore.setState({
    byFileKey: Object.fromEntries(
      Object.entries(nextSlides).slice(-PRESENTATION_SLIDE_MAX_ENTRIES),
    ),
  });

  useRightPanelStore.setState((state) => {
    const current = state.byThreadKey[hostKey] ?? EMPTY_PANEL_STATE;
    const existingById = new Map(current.surfaces.map((surface) => [surface.id, surface]));
    const nonWorkSurfaces = current.surfaces.filter((surface) => !isWorkPersistedSurface(surface));
    const hydratedWorkSurfaces = serverState.panel.surfaces.map((surface) => {
      const restored = fromWorkPanelSurface(surface, existingById);
      if (options.isInitialHydration || restored.kind !== "file" || !existingById.has(restored.id))
        return restored;
      // Already mounted viewers only consume their initial props once. Use
      // their native navigation path for a position moved by another window.
      const previous = existingFileViews[presentationSlideKey(hostRef, restored.relativePath)];
      const next = serverState.files[restored.relativePath];
      if (!next) return restored;
      const target = {
        ...(next.slide !== undefined && previous?.slide !== next.slide
          ? { slide: next.slide }
          : {}),
        ...(next.page !== undefined && previous?.page !== next.page ? { page: next.page } : {}),
        ...(next.sheet !== undefined && previous?.sheet !== next.sheet
          ? { sheet: next.sheet }
          : {}),
      };
      if (!Object.keys(target).length) return restored;
      return { ...restored, revealRequestId: restored.revealRequestId + 1, revealTarget: target };
    });
    const mergedSurfaces = [...hydratedWorkSurfaces, ...nonWorkSurfaces];
    const mergedIds = new Set<string>(mergedSurfaces.map((surface) => surface.id));

    const codeActive = nonWorkSurfaces.some((surface) => surface.id === current.activeSurfaceId);
    const keepLocalActive =
      (!options.isInitialHydration || codeActive) &&
      current.activeSurfaceId !== null &&
      mergedIds.has(current.activeSurfaceId);
    const nextActiveSurfaceId = keepLocalActive
      ? current.activeSurfaceId
      : serverState.panel.activeSurfaceId !== null &&
          mergedIds.has(serverState.panel.activeSurfaceId)
        ? serverState.panel.activeSurfaceId
        : (mergedSurfaces[0]?.id ?? null);

    const { maximized: _previous, ...rest } = current;
    return {
      byThreadKey: {
        ...state.byThreadKey,
        [hostKey]: {
          ...rest,
          ...((codeActive ? current.maximized : serverState.panel.maximized)
            ? { maximized: true as const }
            : {}),
          isOpen: codeActive ? current.isOpen : serverState.panel.isOpen,
          activeSurfaceId: nextActiveSurfaceId,
          surfaces: mergedSurfaces,
        },
      },
    };
  });
}

let fallbackWindowId: string | null = null;

export function getOrCreateWorkWindowId(): string {
  try {
    if (typeof window !== "undefined" && window.sessionStorage) {
      const existing = window.sessionStorage.getItem(WORK_WINDOW_ID_STORAGE_KEY)?.trim();
      if (existing && existing.length > 0) return existing;
      const created = randomUUID();
      window.sessionStorage.setItem(WORK_WINDOW_ID_STORAGE_KEY, created);
      return created;
    }
  } catch {
    // Ignore storage failures in restricted contexts.
  }
  if (fallbackWindowId === null) {
    fallbackWindowId = randomUUID();
  }
  return fallbackWindowId;
}

export interface ThreadViewStateServerSnapshot {
  readonly workPanelState?: ThreadWorkspaceState | undefined;
  readonly streamLive: boolean;
}

export interface ThreadViewStateSyncTransport {
  readonly subscribeServerState: (
    ref: ScopedThreadRef,
    listener: (snapshot: ThreadViewStateServerSnapshot) => void,
  ) => () => void;
  readonly report: (
    environmentId: EnvironmentId,
    input: WorkPanelReportInput,
  ) => Promise<WorkPanelReportResult | null>;
}

export interface ThreadViewStateSyncController {
  readonly flush: () => Promise<void>;
  readonly dispose: () => void;
  readonly getLastRevision: () => number;
  readonly isHydrated: () => boolean;
}

function mergePanelSurfacesForRebase(
  serverPanel: WorkPanelViewState,
  localPanel: WorkPanelViewState,
  lastBasePanel: WorkPanelViewState | undefined,
): WorkPanelViewState {
  const base = new Map(lastBasePanel?.surfaces.map((surface) => [surface.id, surface]));
  const remote = new Map(serverPanel.surfaces.map((surface) => [surface.id, surface]));
  const merged: WorkPanelSurface[] = [];
  for (const local of localPanel.surfaces) {
    const previous = base.get(local.id);
    const latest = remote.get(local.id);
    if (previous && !latest) continue;
    merged.push(latest && JSON.stringify(previous) === JSON.stringify(local) ? latest : local);
    remote.delete(local.id);
  }
  for (const added of remote.values()) {
    if (!base.has(added.id)) merged.push(added);
  }
  const width =
    localPanel.widthPx === lastBasePanel?.widthPx ? serverPanel.widthPx : localPanel.widthPx;
  return {
    isOpen: localPanel.isOpen === lastBasePanel?.isOpen ? serverPanel.isOpen : localPanel.isOpen,
    maximized:
      localPanel.maximized === lastBasePanel?.maximized
        ? serverPanel.maximized
        : localPanel.maximized,
    ...(width === undefined ? {} : { widthPx: width }),
    surfaces: merged,
    activeSurfaceId: merged.some((surface) => surface.id === localPanel.activeSurfaceId)
      ? localPanel.activeSurfaceId
      : (merged[0]?.id ?? null),
  };
}

type FileChanges = Record<string, WorkFileViewState | null>;

function applyFileChanges(base: ThreadWorkspaceState["files"], changes: FileChanges) {
  const files = { ...base };
  for (const [path, change] of Object.entries(changes)) {
    if (change === null) delete files[path];
    else files[path] = { ...files[path], ...change };
  }
  return files;
}

// Typed journal entries for saved manual edits (plan 5.2), per Work thread, waiting for the
// thread's sync controller to report them. Bounded like the server journal.
const pendingUserEdits = new Map<string, WorkUserEditInput[]>();
const userEditListeners = new Map<string, () => void>();
const MAX_PENDING_USER_EDITS = 200;

/** Queues typed `userEdits` journal entries for the thread's next panel report. */
export function queueWorkUserEdits(
  ref: ScopedThreadRef,
  entries: ReadonlyArray<WorkUserEditInput>,
): void {
  if (entries.length === 0) return;
  const key = scopedThreadKey(rightPanelHostRef(ref));
  const queued = [...(pendingUserEdits.get(key) ?? []), ...entries];
  pendingUserEdits.set(key, queued.slice(-MAX_PENDING_USER_EDITS));
  userEditListeners.get(key)?.();
}

export function readQueuedWorkUserEditsForTests(
  ref: ScopedThreadRef,
): ReadonlyArray<WorkUserEditInput> {
  return pendingUserEdits.get(scopedThreadKey(rightPanelHostRef(ref))) ?? [];
}

export function resetQueuedWorkUserEditsForTests(): void {
  pendingUserEdits.clear();
}

/** Coordinates server-backed Work thread view-state hydration, 500 ms debounced reporting, pagehide flush, and CAS rebase-and-retry. */
export function createThreadViewStateSyncController(
  ref: ScopedThreadRef,
  transport: ThreadViewStateSyncTransport,
  options?: {
    readonly windowId?: string;
    readonly debounceMs?: number;
  },
): ThreadViewStateSyncController {
  const hostRef = rightPanelHostRef(ref);
  const hostKey = scopedThreadKey(hostRef);
  const windowId = options?.windowId ?? getOrCreateWorkWindowId();
  const debounceMs = options?.debounceMs ?? WORK_PANEL_REPORT_DEBOUNCE_MS;

  let disposed = false;
  let hydrated = false;
  let suppressLocalReport = false;
  let lastServerRevision = 0;
  let lastServerConnectionId: string | undefined;
  let lastServerState: ThreadWorkspaceState | undefined;
  const syncBinding = () => {
    if (disposed) return;
    setActivePanelSyncBinding(hostRef, {
      windowId,
      panelRevision: lastServerRevision,
      ...(lastServerConnectionId === undefined ? {} : { connectionId: lastServerConnectionId }),
    });
  };
  syncBinding();
  let pendingServer: ThreadWorkspaceState | undefined;
  let sending = false;
  let detachedPanel: WorkPanelViewState | undefined;
  let detachedFiles: Record<string, WorkFileViewState> | undefined;
  let dirtyPanel = false;
  let dirtyPresence = false;
  let dirtyFiles: FileChanges = {};
  let debounceTimer: ReturnType<typeof setTimeout> | null = null;
  let inFlightFlush: Promise<void> | null = null;

  let prevPanelJson = JSON.stringify(extractWorkPanelViewState(hostRef));
  let prevFilesSnapshot = extractWorkFilesMap(hostRef);

  useWorkFileViewStore.getState().setThreadHydrated(hostRef, false);

  const cancelDebounce = () => {
    if (debounceTimer !== null) {
      clearTimeout(debounceTimer);
      debounceTimer = null;
    }
  };

  const scheduleFlush = () => {
    if (disposed || !hydrated) return;
    cancelDebounce();
    debounceTimer = setTimeout(() => {
      debounceTimer = null;
      void flush();
    }, debounceMs);
  };

  const captureLocalDiffs = () => {
    if (disposed || suppressLocalReport) return;
    const nextPanel = extractWorkPanelViewState(hostRef);
    const nextPanelJson = JSON.stringify(nextPanel);
    const nextFiles = extractWorkFilesMap(hostRef);

    let changed = false;
    if (nextPanelJson !== prevPanelJson) {
      const prevPanel = JSON.parse(prevPanelJson) as WorkPanelViewState;
      const surfacesOrOpenChanged =
        prevPanel.isOpen !== nextPanel.isOpen ||
        prevPanel.maximized !== nextPanel.maximized ||
        prevPanel.widthPx !== nextPanel.widthPx ||
        JSON.stringify(prevPanel.surfaces) !== JSON.stringify(nextPanel.surfaces);
      if (surfacesOrOpenChanged) {
        dirtyPanel = true;
      } else if (prevPanel.activeSurfaceId !== nextPanel.activeSurfaceId) {
        dirtyPresence = true;
      }
      prevPanelJson = nextPanelJson;
      changed = true;
    }

    const allPaths = new Set([...Object.keys(prevFilesSnapshot), ...Object.keys(nextFiles)]);
    for (const path of allPaths) {
      const before = prevFilesSnapshot[path];
      const after = nextFiles[path];
      if (shallowEqualFileView(before, after)) continue;
      changed = true;
      if (before?.selection !== after?.selection) dirtyPresence = true;
      if (after === undefined) {
        dirtyFiles[path] = null;
        continue;
      }
      // Only send fields actually changed here. A local zoom must not undo
      // a concurrent slide change to this same document.
      const delta = Object.entries(after).filter(
        ([key, value]) =>
          key !== "selection" &&
          JSON.stringify(before?.[key as keyof WorkFileViewState]) !== JSON.stringify(value),
      );
      if (delta.length > 0)
        dirtyFiles[path] = { ...dirtyFiles[path], ...Object.fromEntries(delta) };
    }
    prevFilesSnapshot = nextFiles;

    if (changed && hydrated) {
      scheduleFlush();
    }
  };

  const hasChanges = () =>
    dirtyPanel ||
    dirtyPresence ||
    Object.keys(dirtyFiles).length > 0 ||
    (pendingUserEdits.get(hostKey)?.length ?? 0) > 0;

  const acceptServer = (state: ThreadWorkspaceState) => {
    if (state.revision <= lastServerRevision) return;
    const initial = !hydrated;
    if (initial) {
      // Viewers have not mounted yet. Ignore any pre-hydration default position.
      dirtyFiles = {};
      dirtyPresence = false;
    }
    // State and the dedicated rename notification travel on independent streams.
    // Transfer editor identity and any unreported edits before hydrating the new tab.
    if (!disposed && state.renamed) {
      const { from, to } = state.renamed;
      suppressLocalReport = true;
      try {
        applyWorkPanelRenamed(hostRef, state.renamed);
        const pending = dirtyFiles[from];
        if (pending) dirtyFiles[to] = { ...pending, ...dirtyFiles[to] };
        delete dirtyFiles[from];
      } finally {
        suppressLocalReport = false;
      }
    }
    const panel = dirtyPanel
      ? mergePanelSurfacesForRebase(
          state.panel,
          detachedPanel ?? extractWorkPanelViewState(hostRef),
          lastServerState?.panel,
        )
      : state.panel;
    lastServerState = state;
    lastServerRevision = state.revision;
    syncBinding();
    if (disposed) {
      // A detached request may finish its CAS retry, but must never hydrate a
      // newly mounted panel or read another controller's state.
      detachedPanel = panel;
      return;
    }
    suppressLocalReport = true;
    try {
      hydrateLocalStoresFromServerState(
        hostRef,
        {
          ...state,
          panel,
          files: applyFileChanges(state.files, dirtyFiles),
        },
        { isInitialHydration: initial },
      );
      prevPanelJson = JSON.stringify(extractWorkPanelViewState(hostRef));
      prevFilesSnapshot = extractWorkFilesMap(hostRef);
      hydrated = true;
      useWorkFileViewStore.getState().setThreadHydrated(hostRef, true);
    } finally {
      suppressLocalReport = false;
    }
    if (initial && hasChanges()) scheduleFlush();
  };

  const runFlush = async (): Promise<void> => {
    if (disposed || !hydrated) return;
    let attempts = 0;
    while (hasChanges() && attempts <= MAX_STALE_CAS_RETRIES) {
      const sendPanel = dirtyPanel;
      const sendPresence = dirtyPresence;
      const files = dirtyFiles;
      const userEdits = pendingUserEdits.get(hostKey) ?? [];
      dirtyPanel = false;
      dirtyPresence = false;
      dirtyFiles = {};
      pendingUserEdits.delete(hostKey);

      const panel = detachedPanel ?? extractWorkPanelViewState(hostRef);
      const active = panel.surfaces.find((surface) => surface.id === panel.activeSurfaceId);
      const selection =
        active?.kind === "file"
          ? (detachedFiles ?? extractWorkFilesMap(hostRef))[active.relativePath]?.selection
          : undefined;
      const patch: WorkPanelReportPatch = {
        ...(sendPanel ? { panel } : {}),
        ...(Object.keys(files).length ? { files } : {}),
        ...(userEdits.length > 0 ? { userEdits } : {}),
        ...(sendPresence || sendPanel
          ? { presence: { activeSurfaceId: panel.activeSurfaceId, selection: selection ?? null } }
          : {}),
      };
      const envelope: WorkPanelReportInput = {
        threadId: hostRef.threadId,
        windowId,
        baseRevision: lastServerRevision,
        seq: ++reportSequence,
        patch,
      };
      sending = true;
      let result = await transport.report(hostRef.environmentId, envelope).catch(() => null);
      if (result === null && !disposed) {
        // A missing response can mean the write landed. Retry the identical envelope once.
        result = await transport.report(hostRef.environmentId, envelope).catch(() => null);
      }
      sending = false;
      const broadcast = pendingServer;
      pendingServer = undefined;
      if (result !== null && result.connectionId !== undefined) {
        lastServerConnectionId = result.connectionId;
        syncBinding();
      }
      if (result === null || "stale" in result) {
        dirtyPanel ||= sendPanel;
        dirtyPresence ||= sendPresence;
        if (userEdits.length > 0) {
          // Not recorded: put them back ahead of anything queued meanwhile.
          const newer = pendingUserEdits.get(hostKey) ?? [];
          pendingUserEdits.set(hostKey, [...userEdits, ...newer].slice(-MAX_PENDING_USER_EDITS));
        }
        for (const [path, value] of Object.entries(files)) {
          const newer = dirtyFiles[path];
          dirtyFiles[path] =
            newer === undefined ? value : newer === null ? null : { ...value, ...newer };
        }
        const latest =
          broadcast && (!result || broadcast.revision > result.revision)
            ? broadcast
            : result?.state;
        if (latest) acceptServer(latest);
        if (!result) return;
        attempts++;
        continue;
      }

      if (broadcast && broadcast.revision === result.revision) {
        acceptServer(broadcast);
      } else {
        lastServerRevision = result.revision;
        syncBinding();
        lastServerState = {
          version: 1,
          revision: result.revision,
          panel: sendPanel ? panel : (lastServerState?.panel ?? panel),
          files: applyFileChanges(lastServerState?.files ?? {}, files),
          userEdits: lastServerState?.userEdits ?? [],
          journalAckedSeq: lastServerState?.journalAckedSeq ?? 0,
        };
        if (broadcast) acceptServer(broadcast);
      }
      attempts = 0;
    }
  };

  const flush = (): Promise<void> => {
    cancelDebounce();
    inFlightFlush ??= runFlush().finally(() => {
      inFlightFlush = null;
    });
    return inFlightFlush;
  };

  const unsubServer = transport.subscribeServerState(hostRef, (snapshot) => {
    if (disposed) return;
    if (!snapshot.streamLive) {
      lastServerConnectionId = undefined;
      syncBinding();
    }
    const server = snapshot.workPanelState;
    if (server && server.revision > lastServerRevision) {
      if (sending) {
        if (!pendingServer || server.revision > pendingServer.revision) pendingServer = server;
      } else acceptServer(server);
      return;
    }
    if (!hydrated && snapshot.streamLive) {
      // No server row yet. Migrate the local W1a tabs and positions even if
      // the user never touches a tab during this visit.
      const panel = extractWorkPanelViewState(hostRef);
      const files = extractWorkFilesMap(hostRef);
      dirtyPanel = panel.surfaces.length > 0 || panel.isOpen;
      for (const [path, file] of Object.entries(files)) {
        const { selection: _local, ...shared } = file;
        dirtyFiles[path] = shared;
      }
      hydrated = true;
      useWorkFileViewStore.getState().setThreadHydrated(hostRef, true);
      if (hasChanges()) scheduleFlush();
    }
  });

  const onUserEdits = () => {
    if (hydrated) scheduleFlush();
  };
  userEditListeners.set(hostKey, onUserEdits);

  const unsubRightPanel = useRightPanelStore.subscribe(() => {
    captureLocalDiffs();
  });
  const unsubFileView = useWorkFileViewStore.subscribe(() => {
    captureLocalDiffs();
  });
  const unsubSlides = usePresentationSlideStore.subscribe(() => {
    captureLocalDiffs();
  });

  const handlePageHide = () => {
    void flush();
  };
  if (typeof window !== "undefined" && typeof window.addEventListener === "function") {
    window.addEventListener("pagehide", handlePageHide);
    window.addEventListener("pointerup", captureLocalDiffs);
  }

  return {
    flush,
    getLastRevision: () => lastServerRevision,
    isHydrated: () => hydrated,
    dispose: () => {
      if (disposed) return;
      if (sending || hasChanges()) {
        detachedPanel = extractWorkPanelViewState(hostRef);
        detachedFiles = extractWorkFilesMap(hostRef);
        void flush();
      }
      disposed = true;
      setActivePanelSyncBinding(hostRef, null);
      cancelDebounce();
      unsubServer();
      if (userEditListeners.get(hostKey) === onUserEdits) userEditListeners.delete(hostKey);
      unsubRightPanel();
      unsubFileView();
      unsubSlides();
      if (typeof window !== "undefined" && typeof window.removeEventListener === "function") {
        window.removeEventListener("pagehide", handlePageHide);
        window.removeEventListener("pointerup", captureLocalDiffs);
      }
      const currentHydrated = useWorkFileViewStore.getState().hydratedThreads;
      if (hostKey in currentHydrated) {
        const { [hostKey]: _removed, ...rest } = currentHydrated;
        useWorkFileViewStore.setState({ hydratedThreads: rest });
      }
    },
  };
}
