import type { EnvironmentMachineKind } from "@t3tools/contracts";

/** Mirrors Desktop sidecar/peer-contract.ts. The host keeps the signed assertion out of the webview. */
export interface AtumWorkPeerEnvironmentEntry {
  readonly id: string;
  readonly label: string;
  readonly livenessState: "online" | "degraded" | "sleeping" | "offline";
  readonly reachable: boolean;
  readonly status: "ready" | "connecting" | "sleeping" | "offline" | "needs_update" | "unavailable";
  readonly environmentId: string | null;
  readonly httpBaseUrl: string | null;
  readonly wsBaseUrl: string | null;
  readonly bootstrapToken?: string;
  readonly bootstrapExpiresAtMs?: number;
  /** Place in the owner's saved Mac order, from 1. Absent when it has none or it is not known. */
  readonly priorityRank?: number;
  /** Set only on a policy reading, never inferred from a Mac that cannot be reached. */
  readonly companyRestricted?: boolean;
}

export interface AtumWorkPeerEnvironmentsSnapshot {
  readonly revision: number;
  readonly peers: ReadonlyArray<AtumWorkPeerEnvironmentEntry>;
  /** The Mac this Work runs on, by the same full device id the peers use. */
  readonly localMac?: { readonly id: string; readonly priorityRank?: number };
  /**
   * True when `peers` is every Mac of the owner's that the platform just confirmed. Only then does
   * a missing Mac mean a removed one; a failed or partial read leaves this out.
   */
  readonly complete?: boolean;
}

export interface AtumWorkPeerBridge {
  readonly getPeerEnvironments?: () => Promise<AtumWorkPeerEnvironmentsSnapshot>;
  readonly refreshPeerEnvironments?: () => Promise<AtumWorkPeerEnvironmentsSnapshot>;
}

export type PeerEnvironmentStatus =
  | AtumWorkPeerEnvironmentEntry["status"]
  | "company_only"
  | "unknown";

/** Whether the Mac is on, apart from whether it can be used. */
export type PeerLiveness = "online" | "asleep" | "offline" | "unknown";

export interface PeerEnvironment {
  readonly id: string;
  readonly label: string;
  readonly status: PeerEnvironmentStatus;
  readonly liveness: PeerLiveness;
  readonly priorityRank: number | null;
  readonly environmentId: string | null;
  readonly httpBaseUrl: string | null;
  readonly bootstrapToken: string | null;
  readonly bootstrapExpiresAtMs: number | null;
  readonly machine: EnvironmentMachineKind;
}

const REPORTED_STATUSES: ReadonlySet<string> = new Set([
  "sleeping",
  "offline",
  "needs_update",
  "connecting",
  "unavailable",
]);
const LIVENESS: ReadonlyMap<unknown, PeerLiveness> = new Map([
  ["online", "online"],
  ["degraded", "online"],
  ["sleeping", "asleep"],
  ["offline", "offline"],
]);
const LOOPBACK_HOSTS: ReadonlySet<string> = new Set(["127.0.0.1", "localhost", "[::1]"]);
const MAX_ID_LENGTH = 256;
const MAX_LABEL_LENGTH = 256;
const MAX_TOKEN_LENGTH = 8_192;

/** Only the peer's tunnel (https) is accepted; plain http only on loopback, for local testing. */
export function normalizePeerHttpBaseUrl(value: unknown): string | null {
  if (typeof value !== "string" || value.length === 0) return null;
  let url: URL;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.username !== "" || url.password !== "") return null;
  if (url.protocol === "https:" || (url.protocol === "http:" && LOOPBACK_HOSTS.has(url.hostname))) {
    return url.origin;
  }
  return null;
}

function nonEmptyString(value: unknown, max: number): string | null {
  if (typeof value !== "string") return null;
  const trimmed = value.trim();
  return trimmed.length > 0 && trimmed.length <= max ? trimmed : null;
}

const priorityRankOf = (value: unknown): number | null =>
  typeof value === "number" && Number.isSafeInteger(value) && value > 0 ? value : null;

/** This Mac's own rank: Desktop lists it apart from the peers. */
export function localPriorityRank(raw: unknown): number | null {
  if (raw === null || typeof raw !== "object" || !("localMac" in raw)) return null;
  const { localMac } = raw;
  if (localMac === null || typeof localMac !== "object" || !("priorityRank" in localMac)) {
    return null;
  }
  return priorityRankOf(localMac.priorityRank);
}

/** Malformed rows are dropped, never guessed at; duplicates keep the first. */
export function normalizePeerEnvironments(
  raw: unknown,
  now = Date.now(),
): ReadonlyArray<PeerEnvironment> {
  const rows = raw && typeof raw === "object" && "peers" in raw ? raw.peers : raw;
  if (!Array.isArray(rows)) return [];
  const seen = new Set<string>();
  const peers: Array<PeerEnvironment> = [];
  for (const candidate of rows as ReadonlyArray<unknown>) {
    if (candidate === null || typeof candidate !== "object") continue;
    const entry = candidate as Record<string, unknown>;
    const id = nonEmptyString(entry.id, MAX_ID_LENGTH);
    if (id === null || seen.has(id)) continue;
    seen.add(id);
    const label = nonEmptyString(entry.label, MAX_LABEL_LENGTH) ?? id;
    const reachable = entry.reachable === true;
    const httpBaseUrl = normalizePeerHttpBaseUrl(entry.httpBaseUrl);
    const bootstrapToken = entry.bootstrapToken;
    const expiry = entry.bootstrapExpiresAtMs;
    const environmentId = nonEmptyString(entry.environmentId, MAX_ID_LENGTH);
    const reported =
      typeof entry.status === "string" && REPORTED_STATUSES.has(entry.status)
        ? (entry.status as PeerEnvironmentStatus)
        : null;
    const companyRestricted = entry.companyRestricted === true;
    const ready =
      !companyRestricted &&
      entry.status === "ready" &&
      reachable &&
      (entry.livenessState === "online" || entry.livenessState === "degraded") &&
      environmentId !== null &&
      httpBaseUrl !== null &&
      entry.httpBaseUrl === httpBaseUrl &&
      entry.wsBaseUrl === httpBaseUrl.replace(/^http/u, "ws") &&
      typeof bootstrapToken === "string" &&
      bootstrapToken.length <= MAX_TOKEN_LENGTH &&
      /^[!-~]+$/u.test(bootstrapToken) &&
      typeof expiry === "number" &&
      Number.isSafeInteger(expiry) &&
      expiry > now;
    peers.push({
      id,
      label,
      status: companyRestricted
        ? "company_only"
        : ready
          ? "ready"
          : (reported ?? (reachable ? "connecting" : "unknown")),
      liveness: LIVENESS.get(entry.livenessState ?? entry.status) ?? "unknown",
      priorityRank: priorityRankOf(entry.priorityRank),
      environmentId,
      httpBaseUrl: ready ? httpBaseUrl : null,
      bootstrapToken: ready ? bootstrapToken : null,
      bootstrapExpiresAtMs: ready ? expiry : null,
      machine: "desktop",
    });
  }
  return peers.toSorted((a, b) => a.label.localeCompare(b.label) || a.id.localeCompare(b.id));
}

/**
 * Ready peers to pair now: each credential is one-time, so it is tried once, and a peer already
 * connected keeps the session it has instead of minting another.
 */
export function peersToPair(
  peers: ReadonlyArray<PeerEnvironment>,
  context: {
    readonly connectedEnvironmentIds: ReadonlySet<string>;
    readonly attemptedTokens: ReadonlySet<string>;
    readonly pairedEnvironmentIdByPeer: ReadonlyMap<string, string>;
  },
): ReadonlyArray<PeerEnvironment> {
  return peers.filter((peer) => {
    if (peer.status !== "ready" || peer.bootstrapToken === null) return false;
    if (context.attemptedTokens.has(peer.bootstrapToken)) return false;
    const environmentId = peer.environmentId ?? context.pairedEnvironmentIdByPeer.get(peer.id);
    return environmentId === undefined || !context.connectedEnvironmentIds.has(environmentId);
  });
}

/** What the picker shows for a peer: ready but not yet in the catalog reads as connecting. */
export function peerDisplayStatus(
  peer: PeerEnvironment,
  connectedEnvironmentIds: ReadonlySet<string>,
  pairedEnvironmentIdByPeer: ReadonlyMap<string, string>,
): "available" | Exclude<PeerEnvironmentStatus, "ready"> {
  if (peer.status !== "ready") return peer.status;
  const environmentId = peer.environmentId ?? pairedEnvironmentIdByPeer.get(peer.id) ?? null;
  return environmentId !== null && connectedEnvironmentIds.has(environmentId)
    ? "available"
    : "connecting";
}

export function peerEnvironmentIdFor(
  peer: PeerEnvironment,
  pairedEnvironmentIdByPeer: ReadonlyMap<string, string>,
): string | null {
  return peer.environmentId ?? pairedEnvironmentIdByPeer.get(peer.id) ?? null;
}

export const PEER_ENVIRONMENTS_POLL_MS = 15_000;

export interface PeerEnvironmentsSnapshot {
  readonly peers: ReadonlyArray<PeerEnvironment>;
  /** Peer id to the environment id its pairing registered, for peers the host did not name one. */
  readonly pairedEnvironmentIdByPeer: ReadonlyMap<string, string>;
  /** Null when this Mac is not in the owner's saved order, or the order is not known. */
  readonly localPriorityRank: number | null;
}

/** A pairing this sync made, and so may undo. It holds no credential. */
export interface PeerPairing {
  readonly peerId: string;
  readonly environmentId: string;
  readonly host: string;
}

export interface PeerPairingInput {
  readonly host: string;
  readonly pairingCode: string;
  readonly expectedEnvironmentId: string;
}

export interface PeerEnvironmentSyncDeps {
  readonly bridge: AtumWorkPeerBridge;
  /** Native environment pairing; resolves the registered environment id, or null when it did not pair. */
  readonly pair: (input: PeerPairingInput) => Promise<string | null>;
  readonly connectedEnvironmentIds: () => ReadonlySet<string>;
  /** Pairings made here, oldest first, kept across reloads so a later removal still finds them. */
  readonly pairings: {
    readonly read: () => ReadonlyArray<PeerPairing>;
    readonly write: (pairings: ReadonlyArray<PeerPairing>) => void;
  };
  /** Environments whose own server answered that this device's session was revoked. */
  readonly revokedEnvironmentIds: () => ReadonlySet<string>;
  /** Drops the pairing's saved route and credential, and nothing else; false when it could not. */
  readonly forget: (pairing: PeerPairing) => Promise<boolean>;
  readonly onError?: (cause: unknown) => void;
}

export interface PeerEnvironmentSync {
  readonly refresh: (force?: boolean) => Promise<void>;
  readonly getSnapshot: () => PeerEnvironmentsSnapshot;
  readonly subscribe: (listener: () => void) => () => void;
}

export const EMPTY_PEER_ENVIRONMENTS_SNAPSHOT: PeerEnvironmentsSnapshot = {
  peers: [],
  pairedEnvironmentIdByPeer: new Map(),
  localPriorityRank: null,
};

/**
 * Whether a pairing has ended for good. An unreachable Mac, an outage and a Mac missing from an
 * unconfirmed list are not evidence of that.
 */
export function peerPairingEnded(
  pairing: PeerPairing,
  context: {
    readonly peers: ReadonlyArray<PeerEnvironment>;
    readonly complete: boolean;
    readonly revokedEnvironmentIds: ReadonlySet<string>;
  },
): boolean {
  const revoked = context.revokedEnvironmentIds.has(pairing.environmentId);
  const peer = context.peers.find(({ id }) => id === pairing.peerId);
  if (peer === undefined) return context.complete || revoked;
  if (peer.status === "company_only") return true;
  if (peer.environmentId !== null && peer.environmentId !== pairing.environmentId) return true;
  // A Mac that is ready, or only asleep, replaces a revoked session by pairing again.
  return revoked && !["ready", "connecting", "sleeping"].includes(peer.status);
}

export function isPeerPairing(value: unknown): value is PeerPairing {
  if (value === null || typeof value !== "object") return false;
  const { peerId, environmentId, host } = value as Record<string, unknown>;
  return (
    typeof peerId === "string" && typeof environmentId === "string" && typeof host === "string"
  );
}

const samePairing = (a: PeerPairing, b: PeerPairing) =>
  a.peerId === b.peerId && a.environmentId === b.environmentId && a.host === b.host;

/** One host poll at a time; each one-time credential is offered to native pairing once. */
export function createPeerEnvironmentSync(deps: PeerEnvironmentSyncDeps): PeerEnvironmentSync {
  let snapshot = EMPTY_PEER_ENVIRONMENTS_SNAPSHOT;
  let inFlight: Promise<void> | null = null;
  const attemptedTokens = new Map<string, number>();
  const listeners = new Set<() => void>();

  const publish = (next: PeerEnvironmentsSnapshot) => {
    snapshot = next;
    for (const listener of listeners) listener();
  };

  const pairPeer = async (peer: PeerEnvironment) => {
    if (
      peer.httpBaseUrl === null ||
      peer.bootstrapToken === null ||
      peer.environmentId === null ||
      peer.bootstrapExpiresAtMs === null ||
      attemptedTokens.has(peer.bootstrapToken)
    )
      return;
    attemptedTokens.set(peer.bootstrapToken, peer.bootstrapExpiresAtMs);
    const pairing: PeerPairing = {
      peerId: peer.id,
      environmentId: peer.environmentId,
      host: peer.httpBaseUrl,
    };
    const known = deps.pairings.read().some((other) => samePairing(other, pairing));
    // Recorded first, so a pairing that a reload cuts short can still be undone.
    if (!known) deps.pairings.write([...deps.pairings.read(), pairing]);
    const environmentId = await deps
      .pair({
        host: peer.httpBaseUrl,
        pairingCode: peer.bootstrapToken,
        expectedEnvironmentId: peer.environmentId,
      })
      .catch((cause: unknown) => {
        deps.onError?.(cause);
        return null;
      });
    if (environmentId === null && !known) {
      deps.pairings.write(deps.pairings.read().filter((other) => !samePairing(other, pairing)));
    }
    if (environmentId === null || snapshot.pairedEnvironmentIdByPeer.get(peer.id) === environmentId)
      return;
    const paired = new Map(snapshot.pairedEnvironmentIdByPeer);
    paired.set(peer.id, environmentId);
    publish({ ...snapshot, pairedEnvironmentIdByPeer: paired });
  };

  const forgetEnded = async (peers: ReadonlyArray<PeerEnvironment>, complete: boolean) => {
    const context = { peers, complete, revokedEnvironmentIds: deps.revokedEnvironmentIds() };
    const pairings = deps.pairings.read();
    for (const [index, pairing] of pairings.entries()) {
      const replaced = pairings.slice(index + 1).some(({ peerId }) => peerId === pairing.peerId);
      if (!replaced && !peerPairingEnded(pairing, context)) continue;
      const forgotten = await deps.forget(pairing).catch((cause: unknown) => {
        deps.onError?.(cause);
        return false;
      });
      if (!forgotten) continue;
      deps.pairings.write(deps.pairings.read().filter((other) => !samePairing(other, pairing)));
      if (snapshot.pairedEnvironmentIdByPeer.get(pairing.peerId) !== pairing.environmentId)
        continue;
      if (replaced) continue;
      const paired = new Map(snapshot.pairedEnvironmentIdByPeer);
      paired.delete(pairing.peerId);
      publish({ ...snapshot, pairedEnvironmentIdByPeer: paired });
    }
  };

  const poll = async (force: boolean) => {
    const read = (force && deps.bridge.refreshPeerEnvironments) || deps.bridge.getPeerEnvironments;
    if (typeof read !== "function") return;
    let raw: AtumWorkPeerEnvironmentsSnapshot;
    try {
      raw = await read();
    } catch (cause) {
      deps.onError?.(cause);
      return;
    }
    const now = Date.now();
    for (const [token, expiry] of attemptedTokens) {
      if (expiry <= now) attemptedTokens.delete(token);
    }
    const peers = normalizePeerEnvironments(raw, now);
    publish({ ...snapshot, peers, localPriorityRank: localPriorityRank(raw) });
    // Desktop answers revision 0 when it could not read the owner's Macs.
    if (raw?.revision > 0) await forgetEnded(peers, raw.complete === true);
    const pending = peersToPair(peers, {
      connectedEnvironmentIds: deps.connectedEnvironmentIds(),
      attemptedTokens: new Set(attemptedTokens.keys()),
      pairedEnvironmentIdByPeer: snapshot.pairedEnvironmentIdByPeer,
    });
    await Promise.all(pending.map(pairPeer));
  };

  let forcePending = false;
  return {
    refresh: (force = false) => {
      forcePending ||= force;
      inFlight ??= (async () => {
        do {
          const refreshHost = forcePending;
          forcePending = false;
          await poll(refreshHost);
        } while (forcePending);
      })().finally(() => {
        inFlight = null;
      });
      return inFlight;
    },
    getSnapshot: () => snapshot,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
}

export interface PeerPollingSchedulerTarget {
  readonly isHidden: () => boolean;
  readonly addVisibilityListener: (listener: () => void) => () => void;
  readonly addFocusListener: (listener: () => void) => () => void;
  readonly setInterval: (callback: () => void, ms: number) => unknown;
  readonly clearInterval: (handle: unknown) => void;
}

/**
 * Runs periodic peer polling while visible, pauses immediately when hidden,
 * refreshes and resumes on visibility return, and tears down timers/listeners on dispose.
 */
export function startPeerEnvironmentPolling(
  hooks: {
    readonly refresh: () => void;
    readonly onFocus: () => void;
    readonly intervalMs?: number;
  },
  target: PeerPollingSchedulerTarget,
): () => void {
  const intervalMs = hooks.intervalMs ?? PEER_ENVIRONMENTS_POLL_MS;
  let timer: unknown = null;
  const stop = () => {
    if (timer !== null) {
      target.clearInterval(timer);
      timer = null;
    }
  };
  const start = () => {
    if (timer !== null) return;
    timer = target.setInterval(hooks.refresh, intervalMs);
  };
  const onVisibilityChange = () => {
    if (target.isHidden()) {
      stop();
    } else {
      hooks.refresh();
      start();
    }
  };
  const onFocus = () => {
    if (!target.isHidden()) hooks.onFocus();
  };
  if (!target.isHidden()) {
    hooks.refresh();
    start();
  }
  const removeVisibility = target.addVisibilityListener(onVisibilityChange);
  const removeFocus = target.addFocusListener(onFocus);
  return () => {
    stop();
    removeVisibility();
    removeFocus();
  };
}
