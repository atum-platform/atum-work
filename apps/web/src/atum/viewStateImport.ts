import { parseScopedThreadKey } from "@t3tools/client-runtime/environment";
import type { EnvironmentId } from "@t3tools/contracts";
import type { AtomRegistry } from "effect/reactivity";

import {
  migratePersistedPresentationSlideState,
  migratePersistedRightPanelState,
  parsePresentationSlideKey,
  PRESENTATION_SLIDE_MAX_ENTRIES,
  type PresentationSlideState,
  type ThreadPanelVisibility,
  type ThreadRightPanelState,
  usePresentationSlideStore,
  useRightPanelStore,
} from "../rightPanelStore";
import { primaryEnvironmentIdAtom } from "../state/primaryEnvironment";

/** Hard cap per recovered candidate payload (1 MiB, matching Desktop `view-state-contract.ts`). */
export const WORK_VIEW_STATE_MAX_CANDIDATE_BYTES = 1024 * 1024;

/** Hard cap on how many candidate origins are processed in one recovery payload. */
export const WORK_VIEW_STATE_MAX_CANDIDATES = 64;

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

/**
 * Validates and idempotently merges recovered per-thread right-panel and slide state from older
 * loopback origins into the live Zustand stores. Never overwrites threads that already have state
 * on the current origin, and drops entries belonging to any other server environment.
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

  const existingPanelThreads = new Set(Object.keys(currentPanel.byThreadKey));
  const existingVisibilityThreads = new Set(
    Object.keys(currentPanel.threadPanelVisibilityByThreadKey),
  );
  const existingSlideThreads = new Set<string>();
  for (const key of Object.keys(currentSlides.byFileKey)) {
    const parsed = parsePresentationSlideKey(key);
    if (parsed) existingSlideThreads.add(parsed.threadKey);
  }

  const adoptedByThreadKey: Record<string, ThreadRightPanelState> = {};
  const adoptedVisibilityByThreadKey: Record<string, ThreadPanelVisibility> = {};
  const adoptedSlideThreads = new Set<string>();
  const adoptedSlideEntries: Array<[string, PresentationSlideState]> = [];
  const seenSlideKeys = new Set(Object.keys(currentSlides.byFileKey));
  const importedOrigins: string[] = [];
  const seenOrigins = new Set<string>();

  for (const candidate of payload.candidates.slice(0, WORK_VIEW_STATE_MAX_CANDIDATES)) {
    if (!isPlainRecord(candidate)) continue;
    const origin = candidate.origin;
    if (!isLoopbackWorkOrigin(origin) || seenOrigins.has(origin)) continue;
    seenOrigins.add(origin);
    importedOrigins.push(origin);

    if (typeof candidate.rightPanelState === "string") {
      const unwrapped = parsePersistedZustandPayload(candidate.rightPanelState);
      if (unwrapped !== null) {
        const migrated = migratePersistedRightPanelState(unwrapped);
        for (const [threadKey, threadState] of Object.entries(migrated.byThreadKey)) {
          const parsedThread = parseScopedThreadKey(threadKey);
          if (!parsedThread || parsedThread.environmentId !== environmentId) continue;
          if (existingPanelThreads.has(threadKey) || threadKey in adoptedByThreadKey) continue;
          adoptedByThreadKey[threadKey] = threadState;
        }
        for (const [threadKey, visibility] of Object.entries(
          migrated.threadPanelVisibilityByThreadKey,
        )) {
          const parsedThread = parseScopedThreadKey(threadKey);
          if (!parsedThread || parsedThread.environmentId !== environmentId) continue;
          if (
            existingPanelThreads.has(threadKey) ||
            existingVisibilityThreads.has(threadKey) ||
            threadKey in adoptedVisibilityByThreadKey
          ) {
            continue;
          }
          adoptedVisibilityByThreadKey[threadKey] = visibility;
        }
      }
    }

    if (typeof candidate.presentationSlideState === "string") {
      const unwrapped = parsePersistedZustandPayload(candidate.presentationSlideState);
      if (unwrapped !== null) {
        const migrated = migratePersistedPresentationSlideState(unwrapped);
        const candidateSlideThreads = new Set<string>();
        for (const [fileKey, slideState] of Object.entries(migrated.byFileKey)) {
          const parsedSlide = parsePresentationSlideKey(fileKey);
          if (!parsedSlide || parsedSlide.environmentId !== environmentId) continue;
          if (
            existingPanelThreads.has(parsedSlide.threadKey) ||
            existingSlideThreads.has(parsedSlide.threadKey) ||
            adoptedSlideThreads.has(parsedSlide.threadKey) ||
            seenSlideKeys.has(fileKey)
          ) {
            continue;
          }
          seenSlideKeys.add(fileKey);
          candidateSlideThreads.add(parsedSlide.threadKey);
          adoptedSlideEntries.push([fileKey, slideState]);
        }
        for (const threadKey of candidateSlideThreads) {
          adoptedSlideThreads.add(threadKey);
        }
      }
    }
  }

  // Persist slides BEFORE right-panel tabs so any deck tab that renders as a result of adopting
  // right-panel state sees its restored slide synchronously on first mount.
  let adoptedSlideKeys: string[] = [];
  if (adoptedSlideEntries.length > 0) {
    const existingEntries = Object.entries(usePresentationSlideStore.getState().byFileKey);
    const combined = [...[...adoptedSlideEntries].reverse(), ...existingEntries];
    const capped =
      combined.length > PRESENTATION_SLIDE_MAX_ENTRIES
        ? combined.slice(-PRESENTATION_SLIDE_MAX_ENTRIES)
        : combined;
    const cappedKeys = new Set(capped.map(([key]) => key));
    adoptedSlideKeys = adoptedSlideEntries.map(([key]) => key).filter((key) => cappedKeys.has(key));
    usePresentationSlideStore.setState({ byFileKey: Object.fromEntries(capped) });
  }

  const adoptedThreadKeys = Object.keys(adoptedByThreadKey);
  if (adoptedThreadKeys.length > 0 || Object.keys(adoptedVisibilityByThreadKey).length > 0) {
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
