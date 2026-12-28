/**
 * Presentation-only mapping `environmentId -> displayName` fed exclusively from
 * validated `atum.work.peers/1` discovery snapshots.
 *
 * Per §3.3.2: T3's registry follows the label reported by the server (`followServerLabel`),
 * so Atum display names are applied at presentation time without ever mutating T3's registry.
 */

import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "./copy";
import { ATUM_PEER_DISPLAY_NAME_MAX_LENGTH, type AtumMobilePeersSnapshot } from "./peers.logic";

/** Native can fall back to a device identifier when no friendly name is available. */
export function macDisplayName(
  label: string,
  environmentId?: string | null,
  deviceServiceId?: string,
): string {
  const name = label.trim();
  return !name ||
    name === environmentId ||
    name === deviceServiceId ||
    /\.atumplatform\.com|[\da-f]{8}-(?:[\da-f]{4}-){3}[\da-f]{12}/i.test(name)
    ? copy.yourMacs
    : name;
}

export interface PeerPresentationStore {
  readonly applySnapshot: (snapshot: AtumMobilePeersSnapshot) => void;
  readonly reset: () => void;
  readonly getDisplayName: (environmentId: string, fallbackLabel: string) => string;
  readonly getSnapshot: () => ReadonlyMap<string, string>;
  readonly subscribe: (listener: () => void) => () => void;
}

const EMPTY_NAMES: ReadonlyMap<string, string> = new Map();

export function createPeerPresentationStore(): PeerPresentationStore {
  let currentGeneration = -1;
  let lastSeq = -1;
  let displayNames: ReadonlyMap<string, string> = EMPTY_NAMES;
  const listeners = new Set<() => void>();

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  return {
    applySnapshot: (snapshot) => {
      if (snapshot.generation < currentGeneration) return;
      if (snapshot.generation === currentGeneration && snapshot.seq <= lastSeq) return;
      currentGeneration = snapshot.generation;
      lastSeq = snapshot.seq;

      const next = new Map<string, string>();
      for (const peer of snapshot.peers) {
        if (peer.environmentId === null) continue;
        const name = macDisplayName(
          peer.displayName,
          peer.environmentId,
          peer.deviceServiceId,
        ).slice(0, ATUM_PEER_DISPLAY_NAME_MAX_LENGTH);
        if (name.length === 0) continue;
        next.set(peer.environmentId, name);
      }

      // Avoid notifying subscribers if the mapping is unchanged.
      let changed = next.size !== displayNames.size;
      if (!changed) {
        for (const [key, value] of next) {
          if (displayNames.get(key) !== value) {
            changed = true;
            break;
          }
        }
      }
      if (!changed) return;
      displayNames = next;
      notify();
    },

    reset: () => {
      currentGeneration = -1;
      lastSeq = -1;
      if (displayNames.size === 0) return;
      displayNames = EMPTY_NAMES;
      notify();
    },

    getDisplayName: (environmentId, fallbackLabel) => {
      const mapped = displayNames.get(environmentId);
      return mapped !== undefined && mapped.length > 0 ? mapped : fallbackLabel;
    },

    getSnapshot: () => displayNames,

    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}

export const peerPresentationStore = createPeerPresentationStore();

/**
 * Identity-default selector helper: returns the Atum display name when present
 * in the latest `atum.work.peers/1` snapshot, or `fallbackLabel` otherwise.
 */
export function resolvePeerDisplayName(environmentId: string, fallbackLabel: string): string {
  return peerPresentationStore.getDisplayName(environmentId, fallbackLabel);
}
