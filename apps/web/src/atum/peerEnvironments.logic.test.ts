import { describe, expect, it, vi } from "vite-plus/test";

import {
  createPeerEnvironmentSync,
  normalizePeerEnvironments,
  normalizePeerHttpBaseUrl,
  localPriorityRank,
  peerDisplayStatus,
  peersToPair,
  startPeerEnvironmentPolling,
  type AtumWorkPeerEnvironmentEntry,
  type AtumWorkPeerEnvironmentsSnapshot,
  type PeerEnvironmentSyncDeps,
  type PeerPairing,
  type PeerPairingInput,
} from "./peerEnvironments.logic";

const READY: AtumWorkPeerEnvironmentEntry = {
  id: "mini",
  label: "NM’s Mac mini",
  livenessState: "online",
  status: "ready",
  reachable: true,
  httpBaseUrl: "https://mini.tunnel.example",
  wsBaseUrl: "wss://mini.tunnel.example",
  bootstrapToken: "one-time-1",
  environmentId: "env-mini",
  bootstrapExpiresAtMs: 4_102_444_800_000,
};

const MINI_PAIRING: PeerPairing = {
  peerId: "mini",
  environmentId: "env-mini",
  host: "https://mini.tunnel.example",
};

/** Pairing custody a test inspects: what was recorded, what was forgotten, what the target says. */
function makeCustody(recorded: ReadonlyArray<PeerPairing> = []) {
  const custody = {
    recorded,
    forgotten: [] as Array<PeerPairing>,
    revoked: new Set<string>(),
    forgets: true,
  };
  const deps = {
    pairings: {
      read: () => custody.recorded,
      write: (next) => {
        custody.recorded = next;
      },
    },
    revokedEnvironmentIds: () => custody.revoked,
    forget: async (pairing) => {
      if (custody.forgets) custody.forgotten.push(pairing);
      return custody.forgets;
    },
  } satisfies Partial<PeerEnvironmentSyncDeps>;
  return { custody, deps };
}

describe("normalizePeerEnvironments", () => {
  it("reads Desktop snapshots and accepts the same peer array directly", () => {
    expect(normalizePeerEnvironments({ revision: 12, peers: [READY] })).toEqual(
      normalizePeerEnvironments([READY]),
    );
    expect(normalizePeerEnvironments({ revision: 12, peers: null })).toEqual([]);
  });

  it("keeps a reachable peer with a tunnel and credential ready, at its origin", () => {
    expect(normalizePeerEnvironments([READY])).toEqual([
      {
        id: "mini",
        label: "NM’s Mac mini",
        status: "ready",
        liveness: "online",
        priorityRank: null,
        environmentId: "env-mini",
        httpBaseUrl: "https://mini.tunnel.example",
        bootstrapToken: "one-time-1",
        machine: "desktop",
        bootstrapExpiresAtMs: READY.bootstrapExpiresAtMs,
      },
    ]);
  });

  it("reports a peer it cannot use honestly and drops its credentials", () => {
    const peers = normalizePeerEnvironments([
      { id: "a", label: "A", reachable: false, status: "sleeping", bootstrapToken: "x" },
      { id: "b", label: "B", reachable: false, status: "offline", livenessState: "offline" },
      { id: "c", label: "C", reachable: false, status: "needs_update", livenessState: "online" },
      { id: "d", label: "D", reachable: true },
      { id: "e", label: "E", reachable: false, status: "unavailable", livenessState: "degraded" },
    ]);
    expect(peers.map((peer) => [peer.id, peer.status, peer.liveness, peer.bootstrapToken])).toEqual(
      [
        ["a", "sleeping", "asleep", null],
        ["b", "offline", "offline", null],
        ["c", "needs_update", "online", null],
        ["d", "connecting", "unknown", null],
        ["e", "unavailable", "online", null],
      ],
    );
  });

  it("calls a Mac company only when told so, never because it cannot be reached", () => {
    const [unreachable, restricted] = normalizePeerEnvironments([
      { id: "a", label: "A", reachable: false, environmentId: null, companyRestricted: "yes" },
      { ...READY, companyRestricted: true },
    ]);
    expect([unreachable?.status, unreachable?.liveness]).toEqual(["unknown", "unknown"]);
    expect([restricted?.status, restricted?.bootstrapToken]).toEqual(["company_only", null]);
  });

  it("reads each Mac's rank, this one's included, and only a real place in the order", () => {
    const ranks = [2, 0, 1.5, "1", undefined].map(
      (priorityRank) => normalizePeerEnvironments([{ ...READY, priorityRank }])[0]?.priorityRank,
    );
    expect(ranks).toEqual([2, null, null, null, null]);
    expect(localPriorityRank({ peers: [], localMac: { id: "air", priorityRank: 1 } })).toBe(1);
    expect(localPriorityRank({ peers: [], localMac: { id: "air" } })).toBeNull();
    expect(localPriorityRank({ peers: [] })).toBeNull();
  });

  it("drops malformed rows and duplicates, and refuses plain http off loopback", () => {
    expect(normalizePeerEnvironments(null)).toEqual([]);
    expect(normalizePeerEnvironments([null, 7, { label: "no id" }, READY, READY])).toHaveLength(1);
    expect(normalizePeerHttpBaseUrl("http://mini.tunnel.example")).toBeNull();
    expect(normalizePeerHttpBaseUrl("https://user:pw@mini.tunnel.example")).toBeNull();
    expect(normalizePeerHttpBaseUrl("http://127.0.0.1:3773/x")).toBe("http://127.0.0.1:3773");
    const [insecure] = normalizePeerEnvironments([
      { ...READY, httpBaseUrl: "http://mini.tunnel.example" },
    ]);
    expect(insecure?.status).toBe("connecting");
  });

  it("never pairs an expired, incomplete, unavailable or mismatched route", () => {
    for (const patch of [
      { bootstrapExpiresAtMs: 1 },
      { bootstrapExpiresAtMs: undefined },
      { environmentId: null },
      { status: "unavailable", reachable: false },
      { status: "sleeping" },
      { wsBaseUrl: "wss://elsewhere.example" },
    ]) {
      const [peer] = normalizePeerEnvironments([{ ...READY, ...patch }]);
      expect(peer?.bootstrapToken).toBeNull();
    }
  });
});

describe("peersToPair", () => {
  const peers = normalizePeerEnvironments([READY]);
  const none = new Set<string>();

  it("pairs a ready peer that is not connected yet", () => {
    expect(
      peersToPair(peers, {
        connectedEnvironmentIds: none,
        attemptedTokens: none,
        pairedEnvironmentIdByPeer: new Map(),
      }),
    ).toHaveLength(1);
  });

  it("keeps a connected peer's session and never retries a used credential", () => {
    expect(
      peersToPair(peers, {
        connectedEnvironmentIds: new Set(["env-mini"]),
        attemptedTokens: none,
        pairedEnvironmentIdByPeer: new Map(),
      }),
    ).toEqual([]);
    expect(
      peersToPair(peers, {
        connectedEnvironmentIds: none,
        attemptedTokens: new Set(["one-time-1"]),
        pairedEnvironmentIdByPeer: new Map(),
      }),
    ).toEqual([]);
  });

  it("reads a ready peer as connecting until its environment is connected", () => {
    const [peer] = peers;
    expect(peer && peerDisplayStatus(peer, none, new Map())).toBe("connecting");
    expect(peer && peerDisplayStatus(peer, new Set(["env-mini"]), new Map())).toBe("available");
  });
});

describe("createPeerEnvironmentSync", () => {
  it("pairs through native onboarding once per credential and remembers the environment", async () => {
    const pairings: Array<PeerPairingInput> = [];
    let entries: ReadonlyArray<AtumWorkPeerEnvironmentEntry> = [READY];
    const connected = new Set<string>();
    const { custody, deps } = makeCustody();
    const sync = createPeerEnvironmentSync({
      ...deps,
      bridge: {
        getPeerEnvironments: async () => ({ revision: 1, peers: entries }),
        refreshPeerEnvironments: async () => ({
          revision: 1,
          peers: [{ ...READY, bootstrapToken: "fresh" }],
        }),
      },
      pair: async (input) => {
        pairings.push(input);
        return "env-mini";
      },
      connectedEnvironmentIds: () => connected,
    });
    let notified = 0;
    sync.subscribe(() => {
      notified += 1;
    });

    await sync.refresh();
    expect(pairings).toEqual([
      {
        host: "https://mini.tunnel.example",
        pairingCode: "one-time-1",
        expectedEnvironmentId: "env-mini",
      },
    ]);
    expect(sync.getSnapshot().pairedEnvironmentIdByPeer.get("mini")).toBe("env-mini");
    expect(custody.recorded).toEqual([MINI_PAIRING]);
    expect(notified).toBeGreaterThan(0);

    await sync.refresh();
    expect(pairings).toHaveLength(1);

    connected.add("env-mini");
    entries = [{ ...READY, bootstrapToken: "one-time-2" }];
    await sync.refresh();
    expect(pairings).toHaveLength(1);

    connected.clear();
    await sync.refresh();
    await sync.refresh(true);
    expect(pairings.map((pairing) => pairing.pairingCode)).toEqual([
      "one-time-1",
      "one-time-2",
      "fresh",
    ]);
  });

  it("forces Desktop discovery on demand and falls back to a normal read on older hosts", async () => {
    const calls: string[] = [];
    const read = async () => {
      calls.push("get");
      return { revision: 1, peers: [] };
    };
    const force = async () => {
      calls.push("refresh");
      return { revision: 2, peers: [] };
    };
    const deps = {
      ...makeCustody().deps,
      pair: async () => null,
      connectedEnvironmentIds: () => new Set<string>(),
    };
    const sync = createPeerEnvironmentSync({
      ...deps,
      bridge: { getPeerEnvironments: read, refreshPeerEnvironments: force },
    });
    await Promise.all([sync.refresh(), sync.refresh(true)]);
    await createPeerEnvironmentSync({ ...deps, bridge: { getPeerEnvironments: read } }).refresh(
      true,
    );
    expect(calls).toEqual(["get", "refresh", "get"]);
  });

  it("passes the expected environment and survives a host or pairing failure", async () => {
    const pairings: Array<PeerPairingInput> = [];
    const errors: Array<unknown> = [];
    let fail = true;
    const { custody, deps } = makeCustody();
    const sync = createPeerEnvironmentSync({
      ...deps,
      bridge: {
        getPeerEnvironments: async () => {
          if (fail) throw new Error("host busy");
          return { revision: 1, peers: [READY] };
        },
      },
      pair: async (input) => {
        pairings.push(input);
        throw new Error("exchange refused");
      },
      connectedEnvironmentIds: () => new Set(),
      onError: (cause) => errors.push(cause),
    });
    await sync.refresh();
    expect(sync.getSnapshot().peers).toEqual([]);
    fail = false;
    await sync.refresh();
    expect(pairings[0]?.expectedEnvironmentId).toBe("env-mini");
    expect(sync.getSnapshot().pairedEnvironmentIdByPeer.size).toBe(0);
    expect(errors).toHaveLength(2);
    expect(custody.recorded).toEqual([]);
  });

  it("does nothing without the host's getPeerEnvironments", async () => {
    const sync = createPeerEnvironmentSync({
      ...makeCustody().deps,
      bridge: {},
      pair: async () => "never",
      connectedEnvironmentIds: () => new Set(),
    });
    await sync.refresh();
    expect(sync.getSnapshot().peers).toEqual([]);
  });
});

describe("ended peer pairings", () => {
  const AWAY: AtumWorkPeerEnvironmentEntry = {
    id: "mini",
    label: "Mini",
    livenessState: "online",
    status: "unavailable",
    reachable: false,
    environmentId: "env-mini",
    httpBaseUrl: null,
    wsBaseUrl: null,
  };

  /** What one poll of `snapshot` forgets, given the Mac paired as `recorded`. */
  const forgottenBy = async (
    snapshot: AtumWorkPeerEnvironmentsSnapshot,
    options: { readonly revoked?: string; readonly recorded?: ReadonlyArray<PeerPairing> } = {},
  ) => {
    const { custody, deps } = makeCustody(options.recorded ?? [MINI_PAIRING]);
    if (options.revoked !== undefined) custody.revoked.add(options.revoked);
    await createPeerEnvironmentSync({
      ...deps,
      bridge: { getPeerEnvironments: async () => snapshot },
      pair: async ({ expectedEnvironmentId }) => expectedEnvironmentId,
      connectedEnvironmentIds: () => new Set(),
    }).refresh();
    return custody.forgotten;
  };

  it("keeps a pairing through an outage, sleep, a failed read and an unconfirmed list", async () => {
    for (const snapshot of [
      { revision: 3, peers: [AWAY], complete: true },
      { revision: 3, peers: [{ ...AWAY, status: "sleeping" as const }], complete: true },
      { revision: 3, peers: [] },
      { revision: 0, peers: [], complete: true },
    ]) {
      expect(await forgottenBy(snapshot)).toEqual([]);
    }
  });

  it("forgets it once the Mac is removed, restricted, replaced, or itself says revoked", async () => {
    expect(await forgottenBy({ revision: 3, peers: [], complete: true })).toEqual([MINI_PAIRING]);
    expect(
      await forgottenBy({ revision: 3, peers: [{ ...AWAY, companyRestricted: true }] }),
    ).toEqual([MINI_PAIRING]);
    expect(
      await forgottenBy({ revision: 3, peers: [{ ...AWAY, environmentId: "env-new" }] }),
    ).toEqual([MINI_PAIRING]);
    expect(await forgottenBy({ revision: 3, peers: [AWAY] }, { revoked: "env-mini" })).toEqual([
      MINI_PAIRING,
    ]);
  });

  it("pairs a revoked Mac again instead of forgetting it while Desktop still offers it", async () => {
    expect(await forgottenBy({ revision: 3, peers: [READY] }, { revoked: "env-mini" })).toEqual([]);
  });

  it("touches only pairings it made, and only the old route of a moved Mac", async () => {
    const gone = { revision: 3, peers: [], complete: true };
    expect(await forgottenBy(gone, { recorded: [], revoked: "env-manual" })).toEqual([]);
    const old = { ...MINI_PAIRING, host: "https://old.tunnel.example" };
    expect(
      await forgottenBy({ revision: 3, peers: [READY] }, { recorded: [old, MINI_PAIRING] }),
    ).toEqual([old]);
  });

  it("tries again after a removal that failed, and never pairs a removed Mac again", async () => {
    const { custody, deps } = makeCustody([MINI_PAIRING]);
    const pair = vi.fn(async () => "env-mini");
    const sync = createPeerEnvironmentSync({
      ...deps,
      bridge: { getPeerEnvironments: async () => ({ revision: 3, peers: [], complete: true }) },
      pair,
      connectedEnvironmentIds: () => new Set(),
    });
    custody.forgets = false;
    await sync.refresh();
    expect(custody.recorded).toEqual([MINI_PAIRING]);
    custody.forgets = true;
    await sync.refresh();
    expect(custody.recorded).toEqual([]);
    expect(custody.forgotten).toEqual([MINI_PAIRING]);
    expect(pair).not.toHaveBeenCalled();
  });
});

describe("startPeerEnvironmentPolling", () => {
  it("pauses polling when hidden, refreshes and resumes on visible, and tears down cleanly", () => {
    let hidden = false;
    let refreshes = 0;
    let focusRefreshes = 0;
    const visibilityListeners = new Set<() => void>();
    const focusListeners = new Set<() => void>();
    const activeTimers = new Map<number, () => void>();
    let nextTimerId = 1;

    const dispose = startPeerEnvironmentPolling(
      {
        refresh: () => {
          refreshes += 1;
        },
        onFocus: () => {
          focusRefreshes += 1;
        },
      },
      {
        isHidden: () => hidden,
        addVisibilityListener: (listener) => {
          visibilityListeners.add(listener);
          return () => visibilityListeners.delete(listener);
        },
        addFocusListener: (listener) => {
          focusListeners.add(listener);
          return () => focusListeners.delete(listener);
        },
        setInterval: (callback) => {
          const id = nextTimerId++;
          activeTimers.set(id, callback);
          return id;
        },
        clearInterval: (handle) => {
          activeTimers.delete(handle as number);
        },
      },
    );

    expect(refreshes).toBe(1);
    expect(activeTimers.size).toBe(1);

    // Hide document: timer stops immediately and focus is suppressed.
    hidden = true;
    for (const listener of visibilityListeners) listener();
    expect(activeTimers.size).toBe(0);
    for (const listener of focusListeners) listener();
    expect(focusRefreshes).toBe(0);

    // Become visible again: immediate refresh + timer restarts.
    hidden = false;
    for (const listener of visibilityListeners) listener();
    expect(refreshes).toBe(2);
    expect(activeTimers.size).toBe(1);
    for (const listener of focusListeners) listener();
    expect(focusRefreshes).toBe(1);

    // Unmount/dispose clears timer and listeners completely.
    dispose();
    expect(activeTimers.size).toBe(0);
    expect(visibilityListeners.size).toBe(0);
    expect(focusListeners.size).toBe(0);
  });
});
