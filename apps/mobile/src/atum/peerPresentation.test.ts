import { describe, expect, it, vi } from "vite-plus/test";

import { createPeerPresentationStore } from "./peerPresentation";
import { ATUM_MOBILE_PEERS_CONTRACT, type AtumMobilePeersSnapshot } from "./peers.logic";

function snapshot(overrides: Partial<AtumMobilePeersSnapshot> = {}): AtumMobilePeersSnapshot {
  return {
    contract: ATUM_MOBILE_PEERS_CONTRACT,
    generation: 1,
    seq: 1,
    revision: "rev-1",
    observedAtMs: 1000,
    peers: [
      {
        deviceServiceId: "dev-1",
        displayName: "Atum Studio Mac",
        livenessState: "online",
        reachable: true,
        status: "ready",
        reconnectRequired: false,
        environmentId: "env-1",
        httpBaseUrl: "https://mac1.atumplatform.com",
        wsBaseUrl: "wss://mac1.atumplatform.com",
        enrollmentEpoch: 1,
        routeEpoch: 1,
        routeExpiresAtMs: 2000,
      },
    ],
    ...overrides,
  };
}

describe("peerPresentation", () => {
  it("maps environmentId -> displayName from snapshots, falls back for unknown ids, and resets cleanly", () => {
    const store = createPeerPresentationStore();
    const listener = vi.fn();
    const unsub = store.subscribe(listener);

    expect(store.getDisplayName("env-1", "Server Label")).toBe("Server Label");

    store.applySnapshot(snapshot());
    expect(store.getDisplayName("env-1", "Server Label")).toBe("Atum Studio Mac");
    expect(store.getDisplayName("env-other", "Other Server")).toBe("Other Server");
    expect(listener).toHaveBeenCalledTimes(1);

    // Older seq or generation is ignored
    store.applySnapshot(snapshot({ seq: 1 }));
    store.applySnapshot(snapshot({ generation: 0, seq: 99 }));
    expect(listener).toHaveBeenCalledTimes(1);

    // Reset clears all mappings on teardown
    store.reset();
    expect(store.getDisplayName("env-1", "Server Label")).toBe("Server Label");
    expect(listener).toHaveBeenCalledTimes(2);
    unsub();
  });
});
