import { describe, expect, it } from "vite-plus/test";

import {
  createPeerEnvironmentSync,
  normalizePeerEnvironments,
  normalizePeerHttpBaseUrl,
  peerDisplayStatus,
  peersToPair,
  type AtumWorkPeerEnvironmentEntry,
  type PeerPairingInput,
} from "./peerEnvironments.logic";

const READY: AtumWorkPeerEnvironmentEntry = {
  id: "mini",
  label: "NM’s Mac mini",
  reachable: true,
  httpBaseUrl: "https://mini.tunnel.example/some/path",
  wsBaseUrl: "wss://mini.tunnel.example",
  bootstrapToken: "one-time-1",
  environmentId: "env-mini",
  machine: "mac-mini",
};

describe("normalizePeerEnvironments", () => {
  it("keeps a reachable peer with a tunnel and credential ready, at its origin", () => {
    expect(normalizePeerEnvironments([READY])).toEqual([
      {
        id: "mini",
        label: "NM’s Mac mini",
        status: "ready",
        environmentId: "env-mini",
        httpBaseUrl: "https://mini.tunnel.example",
        bootstrapToken: "one-time-1",
        machine: "mac-mini",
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

  it("falls back to a generic machine icon for an unknown kind", () => {
    const [peer] = normalizePeerEnvironments([{ ...READY, machine: "toaster" as "laptop" }]);
    expect(peer?.machine).toBe("desktop");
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
    let entries: ReadonlyArray<AtumWorkPeerEnvironmentEntry> = [{ ...READY, environmentId: null }];
    const connected = new Set<string>();
    const sync = createPeerEnvironmentSync({
      bridge: { getPeerEnvironments: async () => entries },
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
    expect(pairings).toEqual([{ host: "https://mini.tunnel.example", pairingCode: "one-time-1" }]);
    expect(sync.getSnapshot().pairedEnvironmentIdByPeer.get("mini")).toBe("env-mini");
    expect(notified).toBeGreaterThan(0);

    await sync.refresh();
    expect(pairings).toHaveLength(1);

    connected.add("env-mini");
    entries = [{ ...READY, environmentId: null, bootstrapToken: "one-time-2" }];
    await sync.refresh();
    expect(pairings).toHaveLength(1);

    connected.clear();
    await sync.refresh();
    expect(pairings.map((pairing) => pairing.pairingCode)).toEqual(["one-time-1", "one-time-2"]);
  });

  it("passes the expected environment and survives a host or pairing failure", async () => {
    const pairings: Array<PeerPairingInput> = [];
    const errors: Array<unknown> = [];
    let fail = true;
    const sync = createPeerEnvironmentSync({
      bridge: {
        getPeerEnvironments: async () => {
          if (fail) throw new Error("host busy");
          return [READY];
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
