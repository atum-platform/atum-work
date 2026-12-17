import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect, useSyncExternalStore } from "react";

import { connectPairing } from "../connection/onboarding";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { environmentSummaries } from "../state/presentation";
import {
  createPeerEnvironmentSync,
  EMPTY_PEER_ENVIRONMENTS_SNAPSHOT,
  PEER_ENVIRONMENTS_POLL_MS,
  type AtumWorkPeerBridge,
  type PeerEnvironmentsSnapshot,
  type PeerEnvironmentSync,
  type PeerPairingInput,
} from "./peerEnvironments.logic";

export * from "./peerEnvironments.logic";

function readPeerBridge(): AtumWorkPeerBridge | null {
  if (import.meta.env.VITE_ATUM_WORK_BUILD !== "1" || typeof window === "undefined") return null;
  const bridge = window.atumWork as unknown as AtumWorkPeerBridge | undefined;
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
  void activeSync?.refresh();
}

const pairWithNativeOnboarding = async (input: PeerPairingInput): Promise<string | null> => {
  const pairing = {
    host: input.host,
    pairingCode: input.pairingCode,
    ...(input.expectedEnvironmentId !== undefined
      ? { expectedEnvironmentId: EnvironmentId.make(input.expectedEnvironmentId) }
      : {}),
  };
  const result = await runAtomCommand(appAtomRegistry, connectPairing, pairing, {
    label: "atum:peer-environments:pair",
    reportFailure: false,
  });
  return AsyncResult.isSuccess(result) ? result.value : null;
};

/**
 * Mounted once at the root of an Atum Work build. A no-op without the host's
 * `getPeerEnvironments`, so single-Mac and non-Atum builds never poll.
 */
export function AtumPeerEnvironmentSync() {
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- keeps the host poll timer and window focus listener running while the app is mounted
  useEffect(() => {
    const bridge = readPeerBridge();
    if (bridge === null) return;
    const sync = createPeerEnvironmentSync({
      bridge,
      pair: pairWithNativeOnboarding,
      connectedEnvironmentIds: () =>
        new Set(appAtomRegistry.get(environmentSummaries.connectedEnvironmentIdsAtom)),
      onError: (cause) => console.warn("[atum] peer environments refresh failed", cause),
    });
    activeSync = sync;
    const unsubscribe = sync.subscribe(notifyActive);
    const refresh = () => void sync.refresh();
    refresh();
    const interval = window.setInterval(refresh, PEER_ENVIRONMENTS_POLL_MS);
    window.addEventListener("focus", refresh);
    return () => {
      window.clearInterval(interval);
      window.removeEventListener("focus", refresh);
      unsubscribe();
      if (activeSync === sync) activeSync = null;
      notifyActive();
    };
  }, []);
  return null;
}
