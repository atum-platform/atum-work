import { parseScopedThreadKey, scopedThreadKey } from "@t3tools/client-runtime/environment";
import type {
  ActivePanelContext,
  EnvironmentId,
  ScopedThreadRef,
  WorkPanelOpenRequest,
} from "@t3tools/contracts";
import { create } from "zustand";
import { createJSONStorage, persist } from "zustand/middleware";

import { resolveStorage } from "../lib/storage";
import {
  onRightPanelThreadRemoved,
  rightPanelHostRef,
  useRightPanelStore,
  type RightPanelSurface,
  type ThreadRightPanelState,
} from "../rightPanelStore";

export interface WorkFileRevealTarget {
  readonly slide?: number;
  readonly page?: number;
  readonly sheet?: string;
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
}

export const PRESENTATION_SLIDE_STORAGE_KEY = "t3code:presentation-slide-state:v1";
const PRESENTATION_SLIDE_STORAGE_VERSION = 1;
export const PRESENTATION_SLIDE_MAX_ENTRIES = 200;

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
      },
      clearPresentationSlide: (ref, relativePath) => {
        const key = presentationSlideKey(ref, relativePath);
        if (!(key in get().byFileKey)) return;
        set((state) => {
          const { [key]: _removed, ...byFileKey } = state.byFileKey;
          return { byFileKey };
        });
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
      revealTarget.sheet !== undefined)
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
  const normalizedSlide =
    target.slide !== undefined && Number.isSafeInteger(target.slide) && target.slide >= 1
      ? target.slide
      : undefined;
  const normalizedPage =
    target.page !== undefined && Number.isSafeInteger(target.page) && target.page >= 1
      ? target.page
      : undefined;
  const normalizedSheet = target.sheet?.trim() || undefined;
  const revealTarget: WorkFileRevealTarget | undefined =
    normalizedSlide !== undefined || normalizedPage !== undefined || normalizedSheet !== undefined
      ? {
          ...(normalizedSlide === undefined ? {} : { slide: normalizedSlide }),
          ...(normalizedPage === undefined ? {} : { page: normalizedPage }),
          ...(normalizedSheet === undefined ? {} : { sheet: normalizedSheet }),
        }
      : undefined;

  useRightPanelStore.setState((state) => {
    const current = state.byThreadKey[hostKey] ?? EMPTY_PANEL_STATE;
    const withoutStandaloneExplorer = current.surfaces.filter(
      (surface) => surface.kind !== "files",
    );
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
      isOpen: true,
      activeSurfaceId: surface.id,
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
}

const ACTIVE_PANEL_MAX_OPEN_FILES = 32;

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
  const activeTarget =
    activeSurface?.kind === "file" && !activeSurface.id.startsWith("attachment:")
      ? activeSurface.revealTarget
      : undefined;
  const activeFile =
    activeFilePath.length > 0 && activeFilePath.length <= 1024
      ? {
          relativePath: activeFilePath,
          ...(slide !== undefined
            ? { slideIndex: slide.slideIndex, slideCount: slide.slideCount }
            : activeTarget?.slide !== undefined
              ? { slideIndex: activeTarget.slide }
              : {}),
          ...(activeTarget?.page !== undefined ? { pageNumber: activeTarget.page } : {}),
          ...(activeTarget?.sheet !== undefined ? { sheetName: activeTarget.sheet } : {}),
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
  return {
    isOpen: panel.isOpen,
    activeSurfaceId,
    ...(activeFile === undefined ? {} : { activeFile }),
    openFilePaths,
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
  });
  return true;
}

export function resetAppliedWorkPanelRequestsForTests(): void {
  appliedWorkPanelRequestIds.clear();
}
