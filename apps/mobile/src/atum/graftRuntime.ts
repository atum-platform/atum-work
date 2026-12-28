/**
 * The live graft session, for the Atum route screens. Set by `graftSession.ts` once the launch
 * fence allowed startup, cleared on account teardown. Holds no secret: the engine keeps the
 * one-time pairing code only inside a single `registerPairing` call.
 */
import { useSyncExternalStore } from "react";

import type { AtumHostBridge } from "./hostBridge";
import type { AtumPeerEnvironmentsEngine } from "./peerEnvironments";

export interface AtumGraftRuntime {
  readonly bridge: AtumHostBridge;
  readonly engine: AtumPeerEnvironmentsEngine;
  /** Re-read `/hosts` now (a user tap). Never mints a credential. */
  readonly refresh: () => Promise<void>;
  /** A user tap on Reconnect: one native-budgeted, user-observed exchange for this Mac. */
  readonly reconnect: (deviceServiceId: string) => Promise<void>;
  /** A user tap on Try again: T3 retries the saved connection; credentials are kept. */
  readonly retry: (environmentId: string) => Promise<void>;
}

let current: AtumGraftRuntime | null = null;
const listeners = new Set<() => void>();

export function setAtumGraftRuntime(next: AtumGraftRuntime | null): void {
  if (current === next) return;
  current = next;
  for (const listener of listeners) listener();
}

export function getAtumGraftRuntime(): AtumGraftRuntime | null {
  return current;
}

function subscribe(listener: () => void): () => void {
  listeners.add(listener);
  return () => {
    listeners.delete(listener);
  };
}

export function useAtumGraftRuntime(): AtumGraftRuntime | null {
  return useSyncExternalStore(subscribe, getAtumGraftRuntime);
}
