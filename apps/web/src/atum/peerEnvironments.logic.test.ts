import { describe, expect, it } from "vite-plus/test";

import {
  createPeerEnvironmentSync,
  normalizePeerEnvironments,
  normalizePeerHttpBaseUrl,
  peerDisplayStatus,
  peersToPair,
  startPeerEnvironmentPolling,
  type AtumWorkPeerEnvironmentEntry,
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
        environmentId: "env-mini",
        httpBaseUrl: "https://mini.tunnel.example",
        bootstrapToken: "one-time-1",
        machine: "desktop",
        bootstrapExpiresAtMs: READY.bootstrapExpiresAtMs,
      },
    ]);
  });

  it("reports sleeping, offline and needs-update peers honestly and drops their credentials", () => {
    const peers = normalizePeerEnvironments([
      { id: "a", label: "A", reachable: false, status: "sleeping", bootstrapToken: "x" },
      { id: "b", label: "B", reachable: false },
      { id: "c", label: "C", reachable: false, status: "needs_update" },
      { id: "d", label: "D", reachable: true },
    ]);
    expect(peers.map((peer) => [peer.id, peer.status, peer.bootstrapToken])).toEqual([
      ["a", "sleeping", null],
      ["b", "offline", null],
      ["c", "needs_update", null],
      ["d", "connecting", null],
    ]);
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
    const sync = createPeerEnvironmentSync({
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
    const deps = { pair: async () => null, connectedEnvironmentIds: () => new Set<string>() };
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
    const sync = createPeerEnvironmentSync({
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
  });

  it("does nothing without the host's getPeerEnvironments", async () => {
    const sync = createPeerEnvironmentSync({
      bridge: {},
      pair: async () => "never",
      connectedEnvironmentIds: () => new Set(),
    });
    await sync.refresh();
    expect(sync.getSnapshot().peers).toEqual([]);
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
