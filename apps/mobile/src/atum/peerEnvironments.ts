/** Atum Mobile overlay connection engine orchestrating hostBridge, DPoP enforcement, and R2-P1-1/R2-P1-2. */

import { issueRemoteDpopWebSocketTicket } from "@t3tools/client-runtime/authorization";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import * as Effect from "effect/Effect";
import {
  type ConnectionCredential,
  ConnectionOnboarding,
} from "@t3tools/client-runtime/connection";
import type { EnvironmentId } from "@t3tools/contracts";

import type { AtumHostBridge, ProbeOutcome } from "./hostBridge";
import {
  type PeerPresentationStore,
  peerPresentationStore as defaultPeerPresentationStore,
} from "./peerPresentation";
import {
  type AtumAuthenticatedProbeResult,
  type AtumConnectionFailureSignal,
  type AtumCredentialFailureCode,
  type AtumCredentialIssueReason,
  type AtumFailureDisposition,
  type AtumMobilePeer,
  type AtumMobilePeersSnapshot,
  type AtumPeerReconcileAction,
  type AtumPeerUserState,
  type AtumPersistedPeerState,
  type AtumSavedPeerRecord,
  EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT,
  assertAuthorizedPeerTarget,
  classifyConnectionFailure,
  findPersistedState,
  isAuthorizedPeerTarget,
  setAtumGraftMode,
  reconcilePeersSnapshot,
  resolveRenewalProbeOutcome,
  setActiveAuthorizedPeersSnapshot,
} from "./peers.logic";

export type PairingConnectionInput = ConnectionOnboarding.PairingConnectionInput;
export type { ConnectionCredential };

export interface AtumDpopSignerAdapter {
  readonly createProof: (input: {
    readonly method: "GET" | "POST";
    readonly url: string;
    readonly accessToken?: string;
  }) => Promise<string>;
}

/**
 * Bind to the mounted registry. Forward the complete registerPairing input to
 * ConnectionOnboarding, including isPairingCurrent, without caching the code.
 */
export interface AtumOnboardingAdapter {
  readonly registerPairing: (input: {
    readonly host: string;
    readonly pairingCode: string;
    readonly expectedEnvironmentId: EnvironmentId;
    readonly requireKeyBoundSession: true;
    readonly isPairingCurrent: () => boolean;
  }) => Promise<EnvironmentId>;
  readonly supportsKeyBinding?: (httpBaseUrl: string) => Promise<boolean>;
  readonly updateBearer: (input: {
    readonly environmentId: EnvironmentId;
    readonly httpBaseUrl: string;
  }) => Promise<void>;
  readonly removeEnvironment: (environmentId: EnvironmentId) => Promise<void>;
  readonly setEnabled: (environmentId: EnvironmentId, enabled: boolean) => Promise<void>;
  readonly retryNow: (environmentId: EnvironmentId) => Promise<void>;
  readonly listSavedEnvironments: () => Promise<ReadonlyArray<AtumSavedPeerRecord>>;
  readonly getSavedCredential: (
    environmentId: EnvironmentId,
  ) => Promise<
    | { readonly _tag: "DpopConnectionCredential"; readonly accessToken: string }
    | { readonly _tag: "BearerConnectionCredential"; readonly token: string }
    | null
  >;
  readonly deleteSavedCredential: (environmentId: EnvironmentId) => Promise<void>;
}

export interface AtumPeerRuntimeState {
  readonly deviceServiceId: string;
  readonly environmentId: string | null;
  readonly userState:
    | AtumPeerUserState
    | "needs_update"
    | "device_key_unavailable"
    | "dpop_required";
  readonly reconnectRequired: boolean;
  readonly diagnosticCode: string | null;
}

export interface AtumPeerEnvironmentsEngineOptions {
  readonly bridge: AtumHostBridge;
  readonly onboarding: AtumOnboardingAdapter;
  readonly signer: AtumDpopSignerAdapter | null;
  readonly fetch?: typeof globalThis.fetch;
  readonly presentationStore?: PeerPresentationStore;
  readonly now?: () => number;
  readonly onDiagnostic?: (event: {
    readonly kind: string;
    readonly deviceServiceId?: string;
    readonly environmentId?: string | null;
    readonly code: string;
  }) => void;
}

export type AtumPairExecutionOutcome =
  | { readonly ok: true; readonly environmentId: string }
  | {
      readonly ok: false;
      readonly code:
        | AtumCredentialFailureCode
        | "unauthorized_peer_target"
        | "descriptor_mismatch"
        | "device_key_unavailable"
        | "dpop_required"
        | "registration_failed";
    };

export interface AtumPeerEnvironmentsEngine {
  readonly start: () => Promise<void>;
  readonly stop: () => void;
  readonly applySnapshot: (snapshot: AtumMobilePeersSnapshot) => Promise<void>;
  readonly refreshFromHost: (options?: {
    readonly forceRefresh?: boolean;
  }) => Promise<AtumMobilePeersSnapshot>;
  readonly markConnected: (environmentId: string) => void;
  readonly handleConnectionFailure: (
    environmentId: string,
    signal: AtumConnectionFailureSignal,
  ) => Promise<AtumFailureDisposition>;
  readonly reconnectPeer: (deviceServiceId: string) => Promise<AtumPairExecutionOutcome>;
  readonly getSnapshot: () => AtumMobilePeersSnapshot;
  /** A Macs snapshot arrived, or `start()` settled without one, so waiting longer is pointless. */
  readonly hasLoadedSnapshot: () => boolean;
  /** `start()` is running, or a discovered Mac's first automatic pairing is still in flight. */
  readonly isBootstrapping: () => boolean;
  readonly getPeerStates: () => ReadonlyMap<string, AtumPeerRuntimeState>;
  readonly subscribe: (listener: () => void) => () => void;
}

function matchesErrorPredicate(
  error: unknown,
  predicate: (record: Record<string | symbol, unknown>) => boolean,
  depth = 0,
): boolean {
  if (depth > 4 || typeof error !== "object" || error === null) return false;
  const record = error as Record<string | symbol, unknown>;
  if (predicate(record)) return true;
  if (record.error !== undefined && matchesErrorPredicate(record.error, predicate, depth + 1))
    return true;
  if (record.cause !== undefined && matchesErrorPredicate(record.cause, predicate, depth + 1))
    return true;
  if (Array.isArray(record.reasons)) {
    for (const item of record.reasons) {
      if (matchesErrorPredicate(item, predicate, depth + 1)) return true;
    }
  }
  for (const sym of Object.getOwnPropertySymbols(record)) {
    if (matchesErrorPredicate(record[sym], predicate, depth + 1)) return true;
  }
  return false;
}

function isDeviceAuthHopError(error: unknown): boolean {
  return matchesErrorPredicate(
    error,
    (record) => record.hop === "device" && record.reason === "authentication",
  );
}

function isUnsupportedServerError(error: unknown): boolean {
  return matchesErrorPredicate(
    error,
    (record) => record.reason === "unsupported" || record.serverUpdateRequired === true,
  );
}

export function createAtumPeerEnvironmentsEngine(
  options: AtumPeerEnvironmentsEngineOptions,
): AtumPeerEnvironmentsEngine {
  const presentationStore = options.presentationStore ?? defaultPeerPresentationStore;
  const now = options.now ?? (() => Date.now());

  let currentSnapshot: AtumMobilePeersSnapshot = EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT;
  const generation = options.bridge.getGeneration();
  let stopped = false;
  const active = () => !stopped && options.bridge.getGeneration() === generation;
  const current = (snapshot: AtumMobilePeersSnapshot) => active() && currentSnapshot === snapshot;
  // Publish allowlist changes synchronously, but serialize catalog updates.
  let pending = Promise.resolve();
  const serialize = <T>(work: () => Promise<T>) => {
    const result = pending.then(work);
    pending = result.then(
      () => undefined,
      () => undefined,
    );
    return result;
  };
  const revoking = new Set<string>();
  let refreshedExpiredRoutes = new Set<string>();
  // In-memory session tracking; durable reconnectRequired policy is authoritative in Swift.
  const trackedPeers = new Map<string, AtumPersistedPeerState>();
  const authorized = (peer: AtumMobilePeer) =>
    active() &&
    isAuthorizedPeerTarget(currentSnapshot, peer, now()) &&
    currentSnapshot.peers.some(
      (row) =>
        row.deviceServiceId === peer.deviceServiceId &&
        row.routeEpoch === peer.routeEpoch &&
        row.enrollmentEpoch === peer.enrollmentEpoch,
    );
  const requiresReconnect = (peer: AtumMobilePeer): boolean => {
    if (
      peer.reconnectRequired ||
      findPeerByDeviceServiceId(peer.deviceServiceId)?.reconnectRequired
    )
      return true;
    const saved = findPersistedState(trackedPeers, peer.deviceServiceId, peer.environmentId);
    return (
      saved?.reconnectRequired === true &&
      (saved.enrollmentEpoch === null || saved.enrollmentEpoch === peer.enrollmentEpoch) &&
      (saved.environmentId === null || saved.environmentId === peer.environmentId)
    );
  };
  let unsubscribePeers: (() => void) | null = null;
  const listeners = new Set<() => void>();
  const peerStates = new Map<string, AtumPeerRuntimeState>();
  const proofRejectionCounts = new Map<string, number>();
  const inFlightPairs = new Map<string, Promise<AtumPairExecutionOutcome>>();
  let snapshotLoaded = false;
  let activeStarts = 0;
  let activeFirstPairs = 0;

  const notify = () => {
    for (const listener of listeners) {
      listener();
    }
  };

  const setPeerState = (state: AtumPeerRuntimeState) => {
    if (!active()) return;
    peerStates.set(state.deviceServiceId, state);
    notify();
  };

  const findPeerByEnvironmentId = (environmentId: string): AtumMobilePeer | null =>
    currentSnapshot.peers.find((peer) => peer.environmentId === environmentId) ?? null;

  const findPeerByDeviceServiceId = (deviceServiceId: string): AtumMobilePeer | null =>
    currentSnapshot.peers.find((peer) => peer.deviceServiceId === deviceServiceId) ?? null;

  const trackPeerRecord = (patch: {
    readonly deviceServiceId: string;
    readonly environmentId?: string | null;
    readonly enrollmentEpoch?: number | null;
    readonly routeEpoch?: number | null;
    readonly reconnectRequired?: boolean;
    readonly missingSinceMs?: number | null;
  }) => {
    const existing = trackedPeers.get(patch.deviceServiceId);
    const next: AtumPersistedPeerState = {
      environmentId: null,
      enrollmentEpoch: null,
      routeEpoch: null,
      reconnectRequired: false,
      missingSinceMs: null,
      ...existing,
      ...patch,
    };
    if (active()) trackedPeers.set(patch.deviceServiceId, next);
    return next;
  };

  const discardBearer = async (environmentId: EnvironmentId, deviceServiceId: string | null) => {
    await options.onboarding.setEnabled(environmentId, false).catch(() => undefined);
    if (!active()) return;
    await options.onboarding.deleteSavedCredential(environmentId).catch(() => undefined);
    if (!active()) return;
    options.bridge.reportTransportFailed({ environmentId, code: "dpop_required" });
    if (deviceServiceId !== null) {
      setPeerState({
        deviceServiceId,
        environmentId,
        userState: "dpop_required",
        reconnectRequired: false,
        diagnosticCode: "dpop_required",
      });
    }
    await options.onboarding.removeEnvironment(environmentId);
  };

  /**
   * Key-bound DPoP pairing + R2-P1-2 allowlist + strict secret redaction.
   * `registerPairing(requireKeyBoundSession: true)` enforces descriptor/DPoP/min-version
   * in a single round-trip, followed by Layer-3 `getSavedCredential` DPoP verification.
   */
  const executeKeyBoundPair = async (input: {
    readonly peer: AtumMobilePeer;
    readonly reason: AtumCredentialIssueReason;
    readonly probeOutcome?: ProbeOutcome;
  }): Promise<AtumPairExecutionOutcome> => {
    const { peer, reason } = input;
    const mayPair = () =>
      authorized(peer) &&
      !revoking.has(peer.deviceServiceId) &&
      (reason === "user_reconnect" || !requiresReconnect(peer));
    if (reason !== "user_reconnect" && requiresReconnect(peer)) {
      return { ok: false, code: "budget_exhausted" };
    }
    if (!mayPair()) return { ok: false, code: "unauthorized_peer_target" };
    if (peer.environmentId === null || peer.httpBaseUrl === null) {
      return { ok: false, code: "unavailable" };
    }
    const expectedEnvironmentId = peer.environmentId as EnvironmentId;
    const authorizedHttpBaseUrl = peer.httpBaseUrl;

    if (options.signer === null) {
      setPeerState({
        deviceServiceId: peer.deviceServiceId,
        environmentId: expectedEnvironmentId,
        userState: "device_key_unavailable",
        reconnectRequired: false,
        diagnosticCode: "device_key_unavailable",
      });
      return { ok: false, code: "device_key_unavailable" };
    }

    // Request one-time credential directly (no redundant pre-issuance fetchDescriptor/createProof).
    if (!mayPair()) return { ok: false, code: "unauthorized_peer_target" };
    const issued = await options.bridge.issueCredential({
      deviceServiceId: peer.deviceServiceId,
      environmentId: expectedEnvironmentId,
      reason,
      ...(input.probeOutcome !== undefined ? { probeOutcome: input.probeOutcome } : {}),
    });

    if (!active()) {
      return { ok: false, code: "stale_generation" };
    }

    if (!issued.ok) {
      if (issued.code === "restricted" || issued.code === "denied") {
        setPeerState({
          deviceServiceId: peer.deviceServiceId,
          environmentId: expectedEnvironmentId,
          userState: issued.code === "restricted" ? "restricted" : "permission_denied",
          reconnectRequired: false,
          diagnosticCode: issued.code,
        });
      } else if (issued.code === "needs_update") {
        setPeerState({
          deviceServiceId: peer.deviceServiceId,
          environmentId: expectedEnvironmentId,
          userState: "needs_update",
          reconnectRequired: false,
          diagnosticCode: "needs_update",
        });
      } else if (issued.code === "budget_exhausted") {
        setPeerState({
          deviceServiceId: peer.deviceServiceId,
          environmentId: expectedEnvironmentId,
          userState: "revoked_reconnect_required",
          reconnectRequired: true,
          diagnosticCode: "budget_exhausted",
        });
      } else if (issued.code !== "stale_generation") {
        setPeerState({
          deviceServiceId: peer.deviceServiceId,
          environmentId: expectedEnvironmentId,
          userState: "unreachable",
          reconnectRequired: false,
          diagnosticCode: issued.code,
        });
      }
      return { ok: false, code: issued.code };
    }

    // Re-validate issued target against the authorized snapshot (R2-P1-2).
    const issuedCredential = issued.credential;
    if (
      !mayPair() ||
      issuedCredential.expiresAtMs <= now() ||
      issuedCredential.deviceServiceId !== peer.deviceServiceId ||
      issuedCredential.environmentId !== expectedEnvironmentId ||
      issuedCredential.httpBaseUrl !== authorizedHttpBaseUrl ||
      issuedCredential.enrollmentEpoch !== peer.enrollmentEpoch ||
      issuedCredential.routeEpoch !== peer.routeEpoch
    ) {
      return { ok: false, code: "unauthorized_peer_target" };
    }

    // Layer 2 guard: pass bootstrapToken only into registerPairing with requireKeyBoundSession: true.
    let registeredEnvId: EnvironmentId;
    try {
      registeredEnvId = await options.onboarding.registerPairing({
        host: issuedCredential.httpBaseUrl,
        pairingCode: issuedCredential.bootstrapToken,
        expectedEnvironmentId: issuedCredential.environmentId as EnvironmentId,
        requireKeyBoundSession: true,
        isPairingCurrent: mayPair,
      });
    } catch (error) {
      if (!active()) return { ok: false, code: "stale_generation" };
      // The runtime uses the same device authentication error for a locked
      // signer and a host lacking key binding. Diagnose only the failed path.
      const deviceError = isDeviceAuthHopError(error);
      const unsupported =
        isUnsupportedServerError(error) ||
        (deviceError &&
          mayPair() &&
          (await options.onboarding
            .supportsKeyBinding?.(authorizedHttpBaseUrl)
            .catch(() => null)) === false);
      if (!active()) return { ok: false, code: "stale_generation" };
      const safeCode = unsupported
        ? "needs_update"
        : deviceError
          ? "device_key_unavailable"
          : matchesErrorPredicate(
                error,
                (record) => record.hop === "server" && record.reason === "authentication",
              )
            ? "dpop_required"
            : "registration_failed";
      options.onDiagnostic?.({
        kind: "register_pairing_failed",
        deviceServiceId: peer.deviceServiceId,
        environmentId: expectedEnvironmentId,
        code: safeCode,
      });
      setPeerState({
        deviceServiceId: peer.deviceServiceId,
        environmentId: expectedEnvironmentId,
        userState:
          safeCode === "needs_update"
            ? "needs_update"
            : safeCode === "registration_failed"
              ? "unreachable"
              : safeCode,
        reconnectRequired: false,
        diagnosticCode: safeCode,
      });
      return { ok: false, code: safeCode };
    }

    // Layer 3 post-condition: assert saved credential is DPoP; delete any bearer credential immediately.
    if (!active()) return { ok: false, code: "stale_generation" };
    const savedCredential = await options.onboarding
      .getSavedCredential(registeredEnvId)
      .catch(() => null);
    if (!active()) return { ok: false, code: "stale_generation" };
    if (savedCredential?._tag !== "DpopConnectionCredential") {
      // An unreadable Keychain is not proof of a bearer. Disable without deleting local drafts.
      if (savedCredential === null) {
        await options.onboarding.setEnabled(registeredEnvId, false);
        if (active()) {
          setPeerState({
            deviceServiceId: peer.deviceServiceId,
            environmentId: registeredEnvId,
            userState: "dpop_required",
            reconnectRequired: false,
            diagnosticCode: "dpop_required",
          });
          options.bridge.reportTransportFailed({
            environmentId: registeredEnvId,
            code: "dpop_required",
          });
        }
      } else {
        await discardBearer(registeredEnvId, peer.deviceServiceId);
      }
      return { ok: false, code: "dpop_required" };
    }

    if (!mayPair() || registeredEnvId !== expectedEnvironmentId) {
      await options.onboarding.setEnabled(registeredEnvId, false);
      if (active()) await options.onboarding.deleteSavedCredential(registeredEnvId);
      return { ok: false, code: "unauthorized_peer_target" };
    }
    if (reason !== "credential_unusable") proofRejectionCounts.delete(registeredEnvId);
    trackPeerRecord({
      deviceServiceId: peer.deviceServiceId,
      environmentId: registeredEnvId,
      enrollmentEpoch: issuedCredential.enrollmentEpoch,
      routeEpoch: issuedCredential.routeEpoch,
      reconnectRequired: false,
      missingSinceMs: null,
    });
    setPeerState({
      deviceServiceId: peer.deviceServiceId,
      environmentId: registeredEnvId,
      userState: "normal",
      reconnectRequired: false,
      diagnosticCode: null,
    });

    return { ok: true, environmentId: registeredEnvId };
  };

  /**
   * An automatic pairing from discovery. A Mac that already reported a problem keeps its row (and
   * its Reconnect button) while later snapshots retry it, so only untroubled Macs count here.
   */
  const pairDiscoveredPeer = async (
    peer: AtumMobilePeer,
    reason: AtumCredentialIssueReason,
  ): Promise<void> => {
    const userState = peerStates.get(peer.deviceServiceId)?.userState ?? "normal";
    if (userState !== "normal") {
      await executeKeyBoundPair({ peer, reason });
      return;
    }
    activeFirstPairs += 1;
    try {
      notify();
      await executeKeyBoundPair({ peer, reason });
    } finally {
      activeFirstPairs -= 1;
      notify();
    }
  };

  const applySnapshot = async (snapshot: AtumMobilePeersSnapshot): Promise<void> => {
    if (
      !active() ||
      snapshot.generation !== generation ||
      snapshot.contract !== "atum.work.peers/1"
    )
      return;
    if (currentSnapshot !== EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT && snapshot.seq <= currentSnapshot.seq)
      return pending;
    currentSnapshot = snapshot;
    snapshotLoaded = true;
    setActiveAuthorizedPeersSnapshot(snapshot);
    presentationStore.applySnapshot(snapshot);
    notify();
    return serialize(() => reconcile(snapshot));
  };

  const reconcile = async (snapshot: AtumMobilePeersSnapshot): Promise<void> => {
    if (!current(snapshot)) return;
    const savedEnvironments = await options.onboarding.listSavedEnvironments();
    if (!current(snapshot)) return;
    const byEnvironment = new Map(
      [...trackedPeers.values()].map((record) => [record.environmentId, record]),
    );
    const actions = reconcilePeersSnapshot({
      snapshot,
      savedEnvironments: savedEnvironments.map((saved) => ({
        ...saved,
        deviceServiceId:
          saved.deviceServiceId ?? byEnvironment.get(saved.environmentId)?.deviceServiceId ?? null,
      })),
      persistedState: trackedPeers,
      nowMs: now(),
    });

    const pairActions: Array<Extract<AtumPeerReconcileAction, { readonly kind: "pair_peer" }>> = [];
    // A fresh sequence number alone does not make an expired route new.
    // Remember one forced read per expired route until it disappears or rotates.
    const expiredRoutes = new Set(
      snapshot.peers
        .filter((peer) => peer.routeExpiresAtMs !== null && peer.routeExpiresAtMs <= now())
        .map((peer) =>
          JSON.stringify([peer.deviceServiceId, peer.routeEpoch, peer.routeExpiresAtMs]),
        ),
    );
    let shouldRefresh = [...expiredRoutes].some((key) => !refreshedExpiredRoutes.has(key));
    refreshedExpiredRoutes = expiredRoutes;

    for (const action of actions) {
      if (!current(snapshot)) return;

      switch (action.kind) {
        case "discard_bearer_credential": {
          await discardBearer(action.environmentId as EnvironmentId, action.deviceServiceId);
          break;
        }

        case "request_hosts_refresh": {
          if (shouldRefresh) {
            shouldRefresh = false;
            void options.bridge
              .getPeers({ forceRefresh: true })
              .then((next) => applySnapshot(next))
              .catch(() => undefined);
          }
          break;
        }

        case "update_endpoint": {
          // R2-P1-2: Assert target is authorized by current snapshot before updateBearer.
          assertAuthorizedPeerTarget(
            currentSnapshot,
            {
              deviceServiceId: action.deviceServiceId,
              environmentId: action.environmentId,
              httpBaseUrl: action.httpBaseUrl,
            },
            now(),
          );
          const envId = action.environmentId as EnvironmentId;
          await options.onboarding.updateBearer({
            environmentId: envId,
            httpBaseUrl: action.httpBaseUrl,
          });
          if (!current(snapshot)) return;
          // Confirm Layer-3 invariant still holds after updateBearer.
          const afterCred = await options.onboarding.getSavedCredential(envId);
          if (!current(snapshot)) return;
          if (afterCred?._tag !== "DpopConnectionCredential") {
            if (afterCred === null) await options.onboarding.setEnabled(envId, false);
            else await discardBearer(envId, action.deviceServiceId);
            break;
          }
          if (action.resume) await options.onboarding.setEnabled(envId, true);
          if (!current(snapshot)) return;
          await options.onboarding.retryNow(envId);
          trackPeerRecord({
            deviceServiceId: action.deviceServiceId,
            environmentId: action.environmentId,
            enrollmentEpoch: action.enrollmentEpoch,
            routeEpoch: action.routeEpoch,
            missingSinceMs: null,
          });
          setPeerState({
            deviceServiceId: action.deviceServiceId,
            environmentId: action.environmentId,
            userState: "normal",
            reconnectRequired: false,
            diagnosticCode: null,
          });
          break;
        }

        case "remove_and_repair": {
          const oldEnvId = action.oldEnvironmentId as EnvironmentId;
          await options.onboarding.deleteSavedCredential(oldEnvId).catch(() => undefined);
          if (!current(snapshot)) return;
          await options.onboarding.removeEnvironment(oldEnvId);
          if (!current(snapshot)) return;
          trackPeerRecord({
            deviceServiceId: action.deviceServiceId,
            environmentId: action.newEnvironmentId,
            enrollmentEpoch: action.enrollmentEpoch,
            routeEpoch: action.routeEpoch,
            reconnectRequired: false,
            missingSinceMs: null,
          });
          if (action.pairImmediately) {
            const peer = findPeerByDeviceServiceId(action.deviceServiceId);
            if (peer !== null && current(snapshot)) {
              await pairDiscoveredPeer(peer, "first_pair");
            }
          }
          break;
        }

        case "pair_peer": {
          pairActions.push(action);
          break;
        }

        case "require_user_reconnect": {
          const envId = action.environmentId as EnvironmentId | null;
          if (
            envId &&
            savedEnvironments.some((entry) => entry.environmentId === envId && entry.enabled)
          ) {
            await options.onboarding.setEnabled(envId, false);
            if (!current(snapshot)) return;
          }
          setPeerState({
            deviceServiceId: action.deviceServiceId,
            environmentId: action.environmentId,
            userState: "revoked_reconnect_required",
            reconnectRequired: true,
            diagnosticCode: "reconnect_required",
          });
          break;
        }

        case "mark_unavailable": {
          // §3.3.6: Missing Mac -> mark unavailable, stop connecting, KEEP credentials.
          const envId = action.environmentId as EnvironmentId;
          await options.onboarding.setEnabled(envId, false);
          if (action.deviceServiceId !== null) {
            trackPeerRecord({
              deviceServiceId: action.deviceServiceId,
              environmentId: action.environmentId,
              missingSinceMs: action.missingSinceMs,
            });
            setPeerState({
              deviceServiceId: action.deviceServiceId,
              environmentId: action.environmentId,
              userState: "unreachable",
              reconnectRequired: false,
              diagnosticCode: "missing_from_hosts",
            });
          }
          break;
        }

        case "prune_missing": {
          const envId = action.environmentId as EnvironmentId;
          await options.onboarding.deleteSavedCredential(envId).catch(() => undefined);
          if (!current(snapshot)) return;
          await options.onboarding.removeEnvironment(envId);
          if (!current(snapshot)) return;
          if (action.deviceServiceId !== null) {
            trackedPeers.delete(action.deviceServiceId);
            peerStates.delete(action.deviceServiceId);
          }
          break;
        }

        case "noop": {
          if (action.reason === "already_current") {
            // After a cold start the registry only knows the environment ID.
            // Keep the Mac identity for revocation even if discovery drops it.
            const peer = findPeerByDeviceServiceId(action.deviceServiceId);
            if (peer) {
              trackPeerRecord({
                deviceServiceId: peer.deviceServiceId,
                environmentId: peer.environmentId,
                enrollmentEpoch: peer.enrollmentEpoch,
                routeEpoch: peer.routeEpoch,
                missingSinceMs: null,
              });
            }
          } else if (action.reason === "restricted") {
            setPeerState({
              deviceServiceId: action.deviceServiceId,
              environmentId: action.environmentId,
              userState: "restricted",
              reconnectRequired: false,
              diagnosticCode: "restricted",
            });
          } else if (action.reason === "needs_update") {
            setPeerState({
              deviceServiceId: action.deviceServiceId,
              environmentId: action.environmentId,
              userState: "needs_update",
              reconnectRequired: false,
              diagnosticCode: "needs_update",
            });
          }
          break;
        }
      }
    }

    // Pair independent ready Macs concurrently rather than serially.
    if (current(snapshot) && pairActions.length > 0) {
      // Keep the serialization barrier until every sibling has finished, even
      // when a registry write fails for just one Mac.
      const results = await Promise.allSettled(
        pairActions.map(async (action) => {
          if (!current(snapshot)) return;
          const peer = findPeerByDeviceServiceId(action.deviceServiceId);
          if (peer !== null) {
            await pairDiscoveredPeer(peer, action.reason);
          }
        }),
      );
      const failed = results.find((result) => result.status === "rejected");
      if (failed) throw failed.reason;
    }

    notify();
  };

  const requireReconnect = async (
    peer: Pick<AtumPersistedPeerState, "deviceServiceId" | "enrollmentEpoch" | "routeEpoch">,
    environmentId: EnvironmentId,
    disposition: AtumFailureDisposition,
  ): Promise<AtumFailureDisposition> => {
    if (!active()) return disposition;
    // An explicit revocation may already have interrupted a pending native prompt.
    if (!revoking.has(peer.deviceServiceId)) {
      options.bridge.reportReconnectRequired({
        deviceServiceId: peer.deviceServiceId,
        environmentId,
      });
    }
    trackPeerRecord({
      deviceServiceId: peer.deviceServiceId,
      environmentId,
      enrollmentEpoch: peer.enrollmentEpoch,
      routeEpoch: peer.routeEpoch,
      reconnectRequired: true,
    });
    revoking.delete(peer.deviceServiceId);
    await options.onboarding.setEnabled(environmentId, false).catch(() => undefined);
    if (!active()) return disposition;
    await options.onboarding.deleteSavedCredential(environmentId);
    setPeerState({
      deviceServiceId: peer.deviceServiceId,
      environmentId,
      userState: "revoked_reconnect_required",
      reconnectRequired: true,
      diagnosticCode: disposition.diagnosticCode,
    });
    return disposition;
  };

  const applyFailureDisposition = async (
    peer: AtumMobilePeer,
    environmentId: EnvironmentId,
    disposition: AtumFailureDisposition,
  ): Promise<AtumFailureDisposition> => {
    if (disposition.persistReconnectRequired)
      return requireReconnect(peer, environmentId, disposition);
    if (!authorized(peer) || revoking.has(peer.deviceServiceId)) return disposition;
    if (disposition.discardCredential) {
      await options.onboarding.deleteSavedCredential(environmentId);
      if (!authorized(peer)) return disposition;
    }
    if (disposition.reportTransportCode !== null) {
      options.bridge.reportTransportFailed({
        environmentId,
        code: disposition.reportTransportCode,
      });
    }

    if (disposition.reconcileAndRetryOnce) {
      const prior = proofRejectionCounts.get(environmentId) ?? 0;
      if (prior >= 1) return disposition;
      proofRejectionCounts.set(environmentId, prior + 1);
      await options.onboarding.retryNow(environmentId).catch(() => undefined);
      return disposition;
    }

    if (disposition.automaticExchangeReason !== null) {
      if (disposition.failureClass === "proof_rejection_reissue") {
        const prior = proofRejectionCounts.get(environmentId) ?? 0;
        proofRejectionCounts.set(environmentId, prior + 1);
      }
      // A missing credential alone is never proof of expiry for native authorization.
      if (disposition.diagnosticCode === "missing_credential") {
        return requireReconnect(
          peer,
          environmentId,
          resolveRenewalProbeOutcome({ kind: "ambiguous" }),
        );
      }
      await executeKeyBoundPair({
        peer,
        reason: disposition.automaticExchangeReason,
        probeOutcome: {
          kind:
            disposition.automaticExchangeReason === "credential_unusable"
              ? "credential_unusable"
              : "session_expired",
          eventId: now(),
        },
      });
      return disposition;
    }

    setPeerState({
      deviceServiceId: peer.deviceServiceId,
      environmentId,
      userState: disposition.userState,
      reconnectRequired: false,
      diagnosticCode: disposition.diagnosticCode,
    });
    return disposition;
  };

  // Use the direct ticket endpoint, bypassing automatic renewal. Only a typed expiry permits issuance.
  const probeExistingCredential = async (
    peer: AtumMobilePeer,
    envId: EnvironmentId,
  ): Promise<AtumAuthenticatedProbeResult> => {
    if (!authorized(peer) || !peer.httpBaseUrl || !options.signer) return { kind: "ambiguous" };
    const saved = await options.onboarding.getSavedCredential(envId);
    if (saved?._tag !== "DpopConnectionCredential" || !authorized(peer))
      return { kind: "ambiguous" };
    const { accessToken } = saved;
    const dpopProof = await options.signer.createProof({
      method: "POST",
      url: peer.httpBaseUrl + "/api/auth/websocket-ticket",
      accessToken,
    });
    if (!dpopProof.trim() || !authorized(peer)) return { kind: "ambiguous" };
    return Effect.runPromise(
      issueRemoteDpopWebSocketTicket({
        httpBaseUrl: peer.httpBaseUrl,
        accessToken,
        dpopProof,
      }).pipe(
        Effect.provide(
          layerRemoteHttpClient((url, init) =>
            (options.fetch ?? globalThis.fetch)(url, { ...init, redirect: "error" }),
          ),
        ),
        Effect.match({
          onSuccess: (): AtumAuthenticatedProbeResult => ({ kind: "valid" }),
          onFailure: (error): AtumAuthenticatedProbeResult => {
            if (error._tag === "EnvironmentAuthInvalidError") {
              if (error.credentialFailureReason) return { kind: error.credentialFailureReason };
              if (error.dpopFailureReason === "time_window") return { kind: "clock_skew" };
            }
            if (
              error._tag === "RemoteEnvironmentAuthTimeoutError" ||
              error._tag === "RemoteEnvironmentAuthFetchError"
            )
              return { kind: "transient_transport" };
            if (error._tag === "RemoteEnvironmentAuthUndeclaredStatusError" && error.status >= 500)
              return { kind: "transient_transport", httpStatus: error.status };
            return { kind: "ambiguous" };
          },
        }),
      ),
    );
  };

  const handleConnectionFailure = async (
    environmentId: string,
    signal: AtumConnectionFailureSignal,
  ): Promise<AtumFailureDisposition> => {
    const peer = findPeerByEnvironmentId(environmentId);
    const initial = classifyConnectionFailure(signal);
    if (!active()) return initial;
    if (initial.persistReconnectRequired && peer) {
      // The serialized work may itself be waiting for native confirmation.
      // Retire that prompt and fence issuance before waiting for the queue.
      revoking.add(peer.deviceServiceId);
      options.bridge.reportReconnectRequired({
        deviceServiceId: peer.deviceServiceId,
        environmentId,
      });
    }
    return serialize(async () => {
      if (!active()) return initial;
      const envId = environmentId as EnvironmentId;
      if (!peer) {
        // A supervisor can report a revocation before discovery or just after the Mac disappears.
        if (!initial.persistReconnectRequired && !initial.runAuthenticatedProbe) return initial;
        const saved = findPersistedState(trackedPeers, null, environmentId);
        if (!saved) return initial;
        return requireReconnect(
          saved,
          envId,
          initial.persistReconnectRequired
            ? initial
            : resolveRenewalProbeOutcome({ kind: "ambiguous" }),
        );
      }
      if (initial.persistReconnectRequired) return requireReconnect(peer, envId, initial);
      if (requiresReconnect(peer) || revoking.has(peer.deviceServiceId)) {
        return resolveRenewalProbeOutcome({ kind: "session_revoked" });
      }
      const disposition = classifyConnectionFailure({
        ...signal,
        priorProofRejectionAttempts: Math.max(
          signal.priorProofRejectionAttempts ?? 0,
          proofRejectionCounts.get(environmentId) ?? 0,
        ),
      });
      if (!disposition.runAuthenticatedProbe)
        return applyFailureDisposition(peer, envId, disposition);
      const probe = await probeExistingCredential(peer, envId).catch(
        () => ({ kind: "ambiguous" }) as const,
      );
      return applyFailureDisposition(peer, envId, resolveRenewalProbeOutcome(probe));
    });
  };

  const reconnectPeer = async (deviceServiceId: string): Promise<AtumPairExecutionOutcome> => {
    if (!active()) {
      return { ok: false, code: "stale_generation" };
    }
    const peer = findPeerByDeviceServiceId(deviceServiceId);
    if (peer === null) {
      return { ok: false, code: "unauthorized_peer_target" };
    }
    const flight = inFlightPairs.get(deviceServiceId);
    if (flight) return flight;
    const result = serialize(() => executeKeyBoundPair({ peer, reason: "user_reconnect" }));
    inFlightPairs.set(deviceServiceId, result);
    try {
      return await result;
    } finally {
      inFlightPairs.delete(deviceServiceId);
    }
  };

  const refreshFromHost = async (refreshOptions?: {
    readonly forceRefresh?: boolean;
  }): Promise<AtumMobilePeersSnapshot> => {
    const snapshot = await options.bridge.getPeers(refreshOptions);
    await applySnapshot(snapshot);
    return snapshot;
  };

  const start = async (): Promise<void> => {
    if (!active()) return;
    setAtumGraftMode(true);
    activeStarts += 1;
    try {
      unsubscribePeers?.();
      unsubscribePeers = options.bridge.subscribePeers((snapshot) => {
        void applySnapshot(snapshot).catch(() => {
          if (active())
            options.onDiagnostic?.({ kind: "peers_snapshot_rejected", code: "reconcile_failed" });
        });
      });
      notify();
      await refreshFromHost();
    } finally {
      activeStarts -= 1;
      // Also after a failed read: the Macs screen then offers Refresh instead of loading forever.
      if (active()) snapshotLoaded = true;
      notify();
    }
  };

  const stop = (): void => {
    if (stopped) return;
    stopped = true;
    unsubscribeTeardown();
    unsubscribePeers?.();
    unsubscribePeers = null;
    currentSnapshot = EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT;
    snapshotLoaded = false;
    setActiveAuthorizedPeersSnapshot(null);
    presentationStore.reset();
    trackedPeers.clear();
    refreshedExpiredRoutes.clear();
    revoking.clear();
    peerStates.clear();
    proofRejectionCounts.clear();
    notify();
  };

  const unsubscribeTeardown = options.bridge.onAccountTeardown(stop);

  return {
    start,
    stop,
    applySnapshot,
    refreshFromHost,
    handleConnectionFailure,
    markConnected: (environmentId) => {
      const peer = findPeerByEnvironmentId(environmentId);
      if (!peer || !authorized(peer)) return;
      const state = peerStates.get(peer.deviceServiceId);
      if (state?.userState !== "unreachable" && state?.userState !== "clock_skew") return;
      peerStates.delete(peer.deviceServiceId);
      notify();
    },
    reconnectPeer,
    getSnapshot: () => currentSnapshot,
    hasLoadedSnapshot: () => active() && snapshotLoaded,
    isBootstrapping: () => active() && (activeStarts > 0 || activeFirstPairs > 0),
    getPeerStates: () => peerStates,
    subscribe: (listener) => {
      listeners.add(listener);
      return () => {
        listeners.delete(listener);
      };
    },
  };
}
