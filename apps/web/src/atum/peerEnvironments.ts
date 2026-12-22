import {
  connectionRouteAddress,
  connectionRouteId,
  connectionRoutes,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import * as Option from "effect/Option";
import { useEffect, useSyncExternalStore } from "react";

import { environmentCatalog } from "../connection/catalog";
import { connectPairing } from "../connection/onboarding";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import {
  createPeerEnvironmentSync,
  EMPTY_PEER_ENVIRONMENTS_SNAPSHOT,
  startPeerEnvironmentPolling,
  type AtumWorkPeerBridge,
  type PeerEnvironmentsSnapshot,
  isPeerPairing,
  type PeerEnvironmentSync,
  type PeerEnvironmentSyncDeps,
  type PeerPairing,
  type PeerPairingInput,
} from "./peerEnvironments.logic";

export * from "./peerEnvironments.logic";

function readPeerBridge(): AtumWorkPeerBridge | null {
  if (import.meta.env.VITE_ATUM_WORK_BUILD !== "1" || typeof window === "undefined") return null;
  const bridge = window.atumWork;
  return typeof bridge?.getPeerEnvironments === "function" ? bridge : null;
}

let activeSync: PeerEnvironmentSync | null = null;
const activeListeners = new Set<() => void>();
const notifyActive = () => {
  for (const listener of activeListeners) listener();
};

function subscribePeerEnvironments(listener: () => void): () => void {
  activeListeners.add(listener);
  return () => activeListeners.delete(listener);
}

function readPeerEnvironments(): PeerEnvironmentsSnapshot {
  return activeSync?.getSnapshot() ?? EMPTY_PEER_ENVIRONMENTS_SNAPSHOT;
}

export function usePeerEnvironments(): PeerEnvironmentsSnapshot {
  return useSyncExternalStore(
    subscribePeerEnvironments,
    readPeerEnvironments,
    readPeerEnvironments,
  );
}

/** Asks the host again now, such as when the machine picker opens. */
export function refreshPeerEnvironments(): void {
  void activeSync?.refresh(true);
}

const pairWithNativeOnboarding = async (input: PeerPairingInput): Promise<string | null> => {
  const pairing = {
    host: input.host,
    pairingCode: input.pairingCode,
    expectedEnvironmentId: EnvironmentId.make(input.expectedEnvironmentId),
  };
  const result = await runAtomCommand(appAtomRegistry, connectPairing, pairing, {
    label: "atum:peer-environments:pair",
    reportFailure: false,
  });
  return AsyncResult.isSuccess(result) ? result.value : null;
};

const PAIRINGS_STORAGE_KEY = "atum:peer-pairings:v1";

/** Unreadable storage forgets which pairings are ours, so none is ever removed by guesswork. */
const pairings: PeerEnvironmentSyncDeps["pairings"] = {
  read: () => {
    try {
      const stored: unknown = JSON.parse(window.localStorage.getItem(PAIRINGS_STORAGE_KEY) ?? "[]");
      return Array.isArray(stored) ? stored.filter(isPeerPairing) : [];
    } catch {
      return [];
    }
  },
  write: (next) => {
    try {
      window.localStorage.setItem(PAIRINGS_STORAGE_KEY, JSON.stringify(next));
    } catch (cause) {
      console.warn("[atum] could not save peer pairings", cause);
    }
  },
};

const readRevokedEnvironmentIds = (): ReadonlySet<string> => {
  const revoked = new Set<string>();
  for (const environmentId of appAtomRegistry
    .get(environmentCatalog.catalogValueAtom)
    .entries.keys()) {
    const state = AsyncResult.value(
      appAtomRegistry.get(environmentCatalog.stateAtom(environmentId)),
    );
    if (
      Option.isSome(state) &&
      state.value.phase === "blocked" &&
      state.value.lastFailure?.failureCause === "session_revoked"
    ) {
      revoked.add(environmentId);
    }
  }
  return revoked;
};

/** Removes only the route this pairing saved; an environment paired another way keeps its own. */
const forgetPairing = async (pairing: PeerPairing): Promise<boolean> => {
  const catalog = appAtomRegistry.get(environmentCatalog.catalogValueAtom);
  if (!catalog.isReady) return false;
  const environmentId = EnvironmentId.make(pairing.environmentId);
  const entry = catalog.entries.get(environmentId);
  const route =
    entry &&
    connectionRoutes(entry).find((candidate) => {
      const address = connectionRouteAddress(candidate);
      return (
        candidate.target._tag === "BearerConnectionTarget" &&
        address !== null &&
        URL.parse(address)?.origin === pairing.host
      );
    });
  if (route === undefined) return true;
  const result = await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.removeRoute,
    { environmentId, routeId: connectionRouteId(route.target) },
    { label: "atum:peer-environments:forget", reportFailure: false },
  );
  return AsyncResult.isSuccess(result);
};

/**
 * Mounted once at the root of an Atum Work build. A no-op without the host's
 * `getPeerEnvironments`, so older hosts and non-Atum builds never poll.
 */
export function AtumPeerEnvironmentSync() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the host poll timer and visibility/focus listeners running while the app is mounted
  useEffect(() => {
    const bridge = readPeerBridge();
    if (bridge === null) return;
    const sync = createPeerEnvironmentSync({
      bridge,
      pair: pairWithNativeOnboarding,
      connectedEnvironmentIds: () =>
        new Set(appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom)),
      pairings,
      revokedEnvironmentIds: readRevokedEnvironmentIds,
      forget: forgetPairing,
      onError: (cause) => console.warn("[atum] peer environments refresh failed", cause),
    });
    activeSync = sync;
    const unsubscribe = sync.subscribe(notifyActive);
    const stopPolling = startPeerEnvironmentPolling(
      {
        refresh: () => void sync.refresh(),
        onFocus: refreshPeerEnvironments,
      },
      {
        isHidden: () => typeof document !== "undefined" && document.visibilityState === "hidden",
        addVisibilityListener: (listener) => {
          if (typeof document === "undefined") return () => undefined;
          document.addEventListener("visibilitychange", listener);
          return () => document.removeEventListener("visibilitychange", listener);
        },
        addFocusListener: (listener) => {
          window.addEventListener("focus", listener);
          return () => window.removeEventListener("focus", listener);
        },
        setInterval: (cb, ms) => window.setInterval(cb, ms),
        clearInterval: (handle) => window.clearInterval(handle as number),
      },
    );
    return () => {
      stopPolling();
      unsubscribe();
      if (activeSync === sync) activeSync = null;
      notifyActive();
    };
  }, []);
  return null;
}
