import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

import {
  migratePersistedRightPanelState,
  type ThreadPanelVisibility,
  type ThreadRightPanelState,
  useRightPanelStore,
} from "./overrides/patchedRightPanelStore";
import {
  migratePersistedPresentationSlideState,
  parsePresentationSlideKey,
  PRESENTATION_SLIDE_MAX_ENTRIES,
  type PresentationSlideState,
  usePresentationSlideStore,
} from "./workPanel";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

/** Hard cap per recovered candidate payload (1 MiB, matching Desktop `view-state-contract.ts`). */
export const WORK_VIEW_STATE_MAX_CANDIDATE_BYTES = 1024 * 1024;

/** Hard cap on how many candidate origins are processed in one recovery payload. */
export const WORK_VIEW_STATE_MAX_CANDIDATES = 64;

/** Transient non-credential marker recording threads mid-commit across both stores. */
export const WORK_VIEW_STATE_IMPORT_PENDING_KEY = "t3code:view-state-import-pending:v1";

export interface WorkViewStateCandidate {
  readonly origin: string;
  readonly lastModifiedMs: number;
  readonly rightPanelState?: string;
  readonly presentationSlideState?: string;
}

export interface WorkViewStateImportPayload {
  readonly version: 1;
  readonly candidates: ReadonlyArray<WorkViewStateCandidate>;
}

export interface WorkViewStateImportBridge {
  readonly getViewStateImport?: () => Promise<WorkViewStateImportPayload>;
  readonly confirmViewStateImport?: (origins: ReadonlyArray<string>) => Promise<boolean>;
}

export interface WorkViewStateImportResult {
  readonly importedOrigins: ReadonlyArray<string>;
  readonly adoptedThreadKeys: ReadonlyArray<string>;
  readonly adoptedSlideKeys: ReadonlyArray<string>;
}

const utf8Encoder = new TextEncoder();

export function isLoopbackWorkOrigin(value: unknown): value is string {
  if (typeof value !== "string") return false;
  const match = /^http:\/\/127\.0\.0\.1:([1-9][0-9]{0,4})$/u.exec(value);
  return Boolean(match && Number(match[1]) <= 65535);
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function parsePersistedZustandPayload(raw: string): Record<string, unknown> | null {
  if (
    raw.length === 0 ||
    utf8Encoder.encode(raw).byteLength > WORK_VIEW_STATE_MAX_CANDIDATE_BYTES
  ) {
    return null;
  }
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }
  if (!isPlainRecord(parsed)) return null;
  if ("state" in parsed) {
    return isPlainRecord(parsed.state) ? parsed.state : null;
  }
  return parsed;
}

function readPendingImportThreadKeys(): Set<string> {
  if (typeof window === "undefined") return new Set();
  try {
    const raw = window.localStorage.getItem(WORK_VIEW_STATE_IMPORT_PENDING_KEY);
    if (!raw) return new Set();
    const parsed: unknown = JSON.parse(raw);
    if (!isPlainRecord(parsed) || parsed.version !== 1 || !Array.isArray(parsed.threadKeys)) {
      return new Set();
    }
    return new Set(
      parsed.threadKeys.filter(
        (item): item is string => typeof item === "string" && item.length > 0,
      ),
    );
  } catch {
    return new Set();
  }
}

function writePendingImportThreadKeys(threadKeys: ReadonlyArray<string>): void {
  if (typeof window === "undefined") return;
  try {
    if (threadKeys.length === 0) {
      window.localStorage.removeItem(WORK_VIEW_STATE_IMPORT_PENDING_KEY);
    } else {
      window.localStorage.setItem(
        WORK_VIEW_STATE_IMPORT_PENDING_KEY,
        JSON.stringify({ version: 1, threadKeys }),
      );
    }
  } catch {
    // Storage unavailable; proceed with in-memory rollback semantics.
  }
}

function clearPendingImportThreadKeys(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(WORK_VIEW_STATE_IMPORT_PENDING_KEY);
  } catch {
    // Ignore cleanup errors when storage is blocked.
  }
}

function isValidRetainedFileSurface(surface: ThreadRightPanelState["surfaces"][number]): boolean {
  if (surface.kind !== "file") return true;
  return (
    typeof surface.id === "string" &&
    surface.id.trim().length > 0 &&
    (surface.id.startsWith("file:") || surface.id.startsWith("attachment:")) &&
    typeof surface.relativePath === "string" &&
    surface.relativePath.trim().length > 0
  );
}

interface ParsedCandidateData {
  readonly hasValidPayload: boolean;
  readonly panelByThread: Map<string, ThreadRightPanelState>;
  readonly visibilityByThread: Map<string, ThreadPanelVisibility>;
  readonly slidesByThread: Map<string, Array<[string, PresentationSlideState]>>;
}

function parseCandidateForEnvironment(
  candidate: Record<string, unknown>,
  environmentId: EnvironmentId,
): ParsedCandidateData {
  const panelByThread = new Map<string, ThreadRightPanelState>();
  const visibilityByThread = new Map<string, ThreadPanelVisibility>();
  const slidesByThread = new Map<string, Array<[string, PresentationSlideState]>>();
  let hasValidPayload = false;

  if (typeof candidate.rightPanelState === "string") {
    const unwrapped = parsePersistedZustandPayload(candidate.rightPanelState);
    if (unwrapped !== null) {
      const hasByThreadKeyField = "byThreadKey" in unwrapped;
      const rawByThreadKey =
        hasByThreadKeyField && isPlainRecord(unwrapped.byThreadKey) ? unwrapped.byThreadKey : null;
      const hasVisibilityField = "threadPanelVisibilityByThreadKey" in unwrapped;
      const rawVisibility =
        hasVisibilityField && isPlainRecord(unwrapped.threadPanelVisibilityByThreadKey)
          ? unwrapped.threadPanelVisibilityByThreadKey
          : null;

      if (
        (!hasByThreadKeyField || rawByThreadKey !== null) &&
        (!hasVisibilityField || rawVisibility !== null)
      ) {
        const migrated = migratePersistedRightPanelState(unwrapped);
        let rawEnvThreadCount = 0;
        let validEnvThreadCount = 0;

        if (rawByThreadKey !== null) {
          for (const threadKey of Object.keys(rawByThreadKey)) {
            const parsedThread = parseScopedThreadKey(threadKey);
            if (parsedThread && parsedThread.environmentId === environmentId) {
              rawEnvThreadCount += 1;
            }
          }
        }

        for (const [threadKey, threadState] of Object.entries(migrated.byThreadKey)) {
          const parsedThread = parseScopedThreadKey(threadKey);
          if (!parsedThread || parsedThread.environmentId !== environmentId) continue;
          const rawEntry = rawByThreadKey?.[threadKey];
          if (!isPlainRecord(rawEntry) || !Array.isArray(rawEntry.surfaces)) continue;
          if (!threadState.surfaces.every(isValidRetainedFileSurface)) continue;
          // If the raw row had surfaces and every one failed validation, drop the row instead of
          // claiming the thread with an empty placeholder.
          if (rawEntry.surfaces.length > 0 && threadState.surfaces.length === 0) continue;
          panelByThread.set(threadKey, threadState);
          validEnvThreadCount += 1;
        }

        for (const [threadKey, visibility] of Object.entries(
          migrated.threadPanelVisibilityByThreadKey,
        )) {
          const parsedThread = parseScopedThreadKey(threadKey);
          if (!parsedThread || parsedThread.environmentId !== environmentId) continue;
          visibilityByThread.set(threadKey, visibility);
        }

        if (rawEnvThreadCount === 0 || validEnvThreadCount > 0 || visibilityByThread.size > 0) {
          hasValidPayload = true;
        }
      }
    }
  }

  if (typeof candidate.presentationSlideState === "string") {
    const unwrapped = parsePersistedZustandPayload(candidate.presentationSlideState);
    if (unwrapped !== null) {
      const hasByFileKeyField = "byFileKey" in unwrapped;
      const rawByFileKey =
        hasByFileKeyField && isPlainRecord(unwrapped.byFileKey) ? unwrapped.byFileKey : null;
      if (!hasByFileKeyField || rawByFileKey !== null) {
        let rawEnvSlideCount = 0;
        let validEnvSlideCount = 0;
        if (rawByFileKey !== null) {
          for (const fileKey of Object.keys(rawByFileKey)) {
            const parsedSlide = parsePresentationSlideKey(fileKey);
            if (parsedSlide && parsedSlide.environmentId === environmentId) {
              rawEnvSlideCount += 1;
            }
          }
        }
        const migrated = migratePersistedPresentationSlideState(unwrapped);
        for (const [fileKey, slideState] of Object.entries(migrated.byFileKey)) {
          const parsedSlide = parsePresentationSlideKey(fileKey);
          if (!parsedSlide || parsedSlide.environmentId !== environmentId) continue;
          const list = slidesByThread.get(parsedSlide.threadKey) ?? [];
          list.push([fileKey, slideState]);
          slidesByThread.set(parsedSlide.threadKey, list);
          validEnvSlideCount += 1;
        }
        if (rawEnvSlideCount === 0 || validEnvSlideCount > 0) {
          hasValidPayload = true;
        }
      }
    }
  }

  return {
    hasValidPayload,
    panelByThread,
    visibilityByThread,
    slidesByThread,
  };
}

/**
 * Validates and idempotently merges recovered per-thread panel and slide state from older loopback
 * origins. Each thread resolves atomically from at most one origin across both stores.
 */
export function importWorkViewState(options: {
  readonly environmentId: EnvironmentId;
  readonly payload: unknown;
}): WorkViewStateImportResult {
  const { environmentId, payload } = options;
  if (!isPlainRecord(payload) || payload.version !== 1 || !Array.isArray(payload.candidates)) {
    return { importedOrigins: [], adoptedThreadKeys: [], adoptedSlideKeys: [] };
  }

  const currentPanel = useRightPanelStore.getState();
  const currentSlides = usePresentationSlideStore.getState();
  const pendingResumeThreads = readPendingImportThreadKeys();

  // Any thread already owning state on the current origin (tabs, visibility, OR slides) is
  // preserved untouched, unless it was left half-committed by an interrupted prior import.
  const currentOriginThreads = new Set<string>();
  for (const threadKey of Object.keys(currentPanel.byThreadKey)) {
    if (!pendingResumeThreads.has(threadKey)) currentOriginThreads.add(threadKey);
  }
  for (const threadKey of Object.keys(currentPanel.threadPanelVisibilityByThreadKey)) {
    if (!pendingResumeThreads.has(threadKey)) currentOriginThreads.add(threadKey);
  }
  for (const fileKey of Object.keys(currentSlides.byFileKey)) {
    const parsed = parsePresentationSlideKey(fileKey);
    if (parsed && !pendingResumeThreads.has(parsed.threadKey)) {
      currentOriginThreads.add(parsed.threadKey);
    }
  }

  const claimedThreads = new Set<string>();
  const adoptedByThreadKey: Record<string, ThreadRightPanelState> = {};
  const adoptedVisibilityByThreadKey: Record<string, ThreadPanelVisibility> = {};
  const adoptedSlideEntries: Array<[string, PresentationSlideState]> = [];
  const importedOrigins: string[] = [];
  const seenOrigins = new Set<string>();

  for (const candidate of payload.candidates.slice(0, WORK_VIEW_STATE_MAX_CANDIDATES)) {
    if (!isPlainRecord(candidate)) continue;
    const origin = candidate.origin;
    if (!isLoopbackWorkOrigin(origin) || seenOrigins.has(origin)) continue;
    seenOrigins.add(origin);

    const parsed = parseCandidateForEnvironment(candidate, environmentId);
    if (!parsed.hasValidPayload) continue;
    importedOrigins.push(origin);

    const candidateThreads = new Set<string>([
      ...parsed.panelByThread.keys(),
      ...parsed.visibilityByThread.keys(),
      ...parsed.slidesByThread.keys(),
    ]);

    for (const threadKey of candidateThreads) {
      if (currentOriginThreads.has(threadKey) || claimedThreads.has(threadKey)) continue;
      // Claim this thread atomically across BOTH stores from this single winning origin.
      claimedThreads.add(threadKey);

      const panelState = parsed.panelByThread.get(threadKey);
      if (panelState !== undefined && !(threadKey in currentPanel.byThreadKey)) {
        adoptedByThreadKey[threadKey] = panelState;
      }

      const visibility = parsed.visibilityByThread.get(threadKey);
      if (
        visibility !== undefined &&
        !(threadKey in currentPanel.threadPanelVisibilityByThreadKey)
      ) {
        adoptedVisibilityByThreadKey[threadKey] = visibility;
      }

      const slideEntries = parsed.slidesByThread.get(threadKey);
      if (slideEntries !== undefined) {
        for (const [fileKey, slideState] of slideEntries) {
          if (!(fileKey in currentSlides.byFileKey)) {
            adoptedSlideEntries.push([fileKey, slideState]);
          }
        }
      }
    }
  }

  const adoptedThreadKeys = Object.keys(adoptedByThreadKey);
  const adoptedVisibilityKeys = Object.keys(adoptedVisibilityByThreadKey);
  const threadsToCommit = new Set<string>([...adoptedThreadKeys, ...adoptedVisibilityKeys]);
  for (const [fileKey] of adoptedSlideEntries) {
    const parsed = parsePresentationSlideKey(fileKey);
    if (parsed) threadsToCommit.add(parsed.threadKey);
  }

  if (threadsToCommit.size === 0) {
    if (pendingResumeThreads.size > 0) clearPendingImportThreadKeys();
    return { importedOrigins, adoptedThreadKeys: [], adoptedSlideKeys: [] };
  }

  const previousSlidesByFileKey = currentSlides.byFileKey;
  const previousPanelByThreadKey = currentPanel.byThreadKey;
  const previousVisibilityByThreadKey = currentPanel.threadPanelVisibilityByThreadKey;

  writePendingImportThreadKeys([...new Set([...pendingResumeThreads, ...threadsToCommit])]);

  let adoptedSlideKeys: string[] = [];
  try {
    // Persist slides BEFORE right-panel tabs so any deck tab rendered by adopting panel state
    // sees its restored slide synchronously on first mount.
    if (adoptedSlideEntries.length > 0) {
      const existingEntries = Object.entries(usePresentationSlideStore.getState().byFileKey);
      const combined = [...[...adoptedSlideEntries].reverse(), ...existingEntries];
      const capped =
        combined.length > PRESENTATION_SLIDE_MAX_ENTRIES
          ? combined.slice(-PRESENTATION_SLIDE_MAX_ENTRIES)
          : combined;
      const cappedKeys = new Set(capped.map(([key]) => key));
      adoptedSlideKeys = adoptedSlideEntries
        .map(([key]) => key)
        .filter((key) => cappedKeys.has(key));
      usePresentationSlideStore.setState({ byFileKey: Object.fromEntries(capped) });
    }

    if (adoptedThreadKeys.length > 0 || adoptedVisibilityKeys.length > 0) {
      useRightPanelStore.setState((state) => ({
        byThreadKey: {
          ...adoptedByThreadKey,
          ...state.byThreadKey,
        },
        threadPanelVisibilityByThreadKey: {
          ...adoptedVisibilityByThreadKey,
          ...state.threadPanelVisibilityByThreadKey,
        },
      }));
    }

    clearPendingImportThreadKeys();
  } catch (error) {
    let rolledBack = true;
    try {
      usePresentationSlideStore.setState({ byFileKey: previousSlidesByFileKey });
      useRightPanelStore.setState({
        byThreadKey: previousPanelByThreadKey,
        threadPanelVisibilityByThreadKey: previousVisibilityByThreadKey,
      });
    } catch {
      rolledBack = false;
    }
    if (rolledBack) {
      clearPendingImportThreadKeys();
    }
    throw error;
  }

  return {
    importedOrigins,
    adoptedThreadKeys,
    adoptedSlideKeys,
  };
}

export async function runWorkViewStateImport(options: {
  readonly environmentId: EnvironmentId;
  readonly bridge?: WorkViewStateImportBridge | undefined;
}): Promise<WorkViewStateImportResult | null> {
  const bridge = options.bridge ?? (typeof window !== "undefined" ? window.atumWork : undefined);
  if (!bridge || typeof bridge.getViewStateImport !== "function") {
    return null;
  }

  const payload = await bridge.getViewStateImport();
  const result = importWorkViewState({
    environmentId: options.environmentId,
    payload,
  });

  if (result.importedOrigins.length > 0 && typeof bridge.confirmViewStateImport === "function") {
    await bridge.confirmViewStateImport(result.importedOrigins);
  }

  return result;
}

/**
 * Starts the one-shot, idempotent view-state import once the primary server environment ID is
 * known. Complete no-op when `window.atumWork?.getViewStateImport` is absent (standalone browser /
 * Code mode / older hosts).
 */
export function startWorkViewStateImport(
  registry: AtomRegistry.AtomRegistry,
  bridge?: WorkViewStateImportBridge | undefined,
): () => void {
  const targetBridge = bridge ?? (typeof window !== "undefined" ? window.atumWork : undefined);
  if (!targetBridge || typeof targetBridge.getViewStateImport !== "function") {
    return () => {};
  }

  let started = false;
  let unsubscribe: (() => void) | null = null;
  const handleEnvironmentId = (environmentId: EnvironmentId | null) => {
    if (started || environmentId === null) return;
    started = true;
    unsubscribe?.();
    void runWorkViewStateImport({ environmentId, bridge: targetBridge }).catch(() => undefined);
  };

  const unsub = registry.subscribe(primaryEnvironmentIdAtom, handleEnvironmentId, {
    immediate: true,
  });
  if (started) {
    unsub();
    return () => {};
  }
  unsubscribe = unsub;
  return () => {
    unsub();
  };
}
