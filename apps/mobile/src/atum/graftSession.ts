/**
 * Starts the live graft session after the launch fence allowed startup (`index.atum.ts`):
 * discovery snapshots, lazy credential issuance, 0.1.47 / 0.1.48 renewal recovery and Atum display
 * names, all on T3's own running connection runtime. Account teardown (generation bump) stops it
 * through the bridge before native disposes the runtime.
 */
import { AsyncResult } from "effect/reactivity";

import { environmentCatalog } from "../connection/catalog";
import { appAtomRegistry } from "../state/atom-registry";
import { connectionFailureSignalOf, createConnectionFailureDeduper } from "./connectionFailureFeed";
import { setAtumGraftRuntime } from "./graftRuntime";
import type { AtumHostBridge } from "./hostBridge";
import { createLiveAtumDpopSigner, createLiveAtumOnboardingAdapter } from "./liveOnboarding";
import { createAtumPeerEnvironmentsEngine } from "./peerEnvironments";
import { peerPresentationStore } from "./peerPresentation";
import { canUseSavedPeer } from "./peers.logic";
import { atumPeerDisplayNamesAtom } from "./seams";

export function startAtumGraftSession(input: {
  readonly bridge: AtumHostBridge;
  readonly onDiagnostic?: (event: { readonly kind: string; readonly code: string }) => void;
}): () => void {
  const { bridge } = input;
  let stopped = false;
  const onboarding = createLiveAtumOnboardingAdapter(() => !stopped);
  const engine = createAtumPeerEnvironmentsEngine({
    bridge,
    onboarding,
    signer: createLiveAtumDpopSigner(),
    presentationStore: peerPresentationStore,
    onDiagnostic: (event) => input.onDiagnostic?.({ kind: event.kind, code: event.code }),
  });
  const disposers: Array<() => void> = [];

  // Atum display names for every picker, header and row (tier-3 seam in state/presentation.ts).
  const publishNames = () =>
    appAtomRegistry.set(atumPeerDisplayNamesAtom, peerPresentationStore.getSnapshot());
  publishNames();
  disposers.push(peerPresentationStore.subscribe(publishNames));

  // T3's own failure states drive the recovery table; each failed attempt is reported once.
  const deduper = createConnectionFailureDeduper();
  const followed = new Map<string, () => void>();
  const follow = (environmentId: string) => {
    if (followed.has(environmentId)) return;
    const stateAtom = environmentCatalog.stateAtom(
      environmentId as Parameters<typeof environmentCatalog.stateAtom>[0],
    );
    const unsubscribe = appAtomRegistry.subscribe(
      stateAtom,
      (result) => {
        if (stopped) return;
        const state = AsyncResult.getOrElse(result, () => null);
        if (state === null) return;
        const signal = connectionFailureSignalOf(state);
        if (signal === null) {
          if (state.phase === "connected") {
            deduper.forget(environmentId);
            engine.markConnected(environmentId);
          }
          return;
        }
        // Only Macs the account owns are recovered; anything else is not ours to touch.
        if (!engine.getSnapshot().peers.some((peer) => peer.environmentId === environmentId))
          return;
        if (!deduper.shouldReport(environmentId, state)) return;
        void engine.handleConnectionFailure(environmentId, signal).catch(() => {
          input.onDiagnostic?.({ kind: "connection_failure_unhandled", code: "engine_rejected" });
        });
      },
      { immediate: true },
    );
    followed.set(environmentId, unsubscribe);
  };
  const syncFollowed = () => {
    if (stopped) return;
    const peers = engine.getSnapshot().peers;
    const entries = appAtomRegistry.get(environmentCatalog.catalogValueAtom).entries;
    // Subscribe with immediate delivery once discovery authorizes the Mac. A saved
    // supervisor can already be blocked before the first host snapshot arrives.
    const authorized = new Set(peers.map((peer) => peer.environmentId));
    for (const environmentId of entries.keys())
      if (authorized.has(environmentId)) follow(environmentId);
    for (const [environmentId, unsubscribe] of followed) {
      if (authorized.has(environmentId) && entries.has(environmentId as never)) continue;
      unsubscribe();
      followed.delete(environmentId);
      deduper.forget(environmentId);
    }
  };
  let followedSnapshot = engine.getSnapshot();
  disposers.push(
    engine.subscribe(() => {
      const snapshot = engine.getSnapshot();
      if (snapshot === followedSnapshot) return;
      followedSnapshot = snapshot;
      syncFollowed();
    }),
    appAtomRegistry.subscribe(environmentCatalog.catalogValueAtom, syncFollowed, {
      immediate: true,
    }),
  );

  const stop = () => {
    if (stopped) return;
    stopped = true;
    setAtumGraftRuntime(null);
    for (const dispose of disposers.splice(0)) dispose();
    for (const unsubscribe of followed.values()) unsubscribe();
    followed.clear();
    deduper.clear();
    engine.stop();
    appAtomRegistry.set(atumPeerDisplayNamesAtom, new Map());
  };
  disposers.push(bridge.onAccountTeardown(stop));

  setAtumGraftRuntime({
    bridge,
    engine,
    refresh: async () => {
      if (stopped) return;
      await engine.refreshFromHost({ forceRefresh: true });
    },
    reconnect: async (deviceServiceId) => {
      await engine.reconnectPeer(deviceServiceId);
    },
    retry: async (environmentId) => {
      if (stopped) return;
      const saved = (await onboarding.listSavedEnvironments()).find(
        (entry) => entry.environmentId === environmentId,
      );
      if (stopped) return;
      if (
        !saved?.httpBaseUrl ||
        !canUseSavedPeer(environmentId, saved.httpBaseUrl) ||
        saved.credentialKind !== "dpop"
      ) {
        await engine.refreshFromHost({ forceRefresh: true });
        return;
      }
      await onboarding.retryNow(environmentId as Parameters<typeof onboarding.retryNow>[0]);
    },
  });

  void engine.start().catch(() => {
    input.onDiagnostic?.({ kind: "peers_start_failed", code: "unavailable" });
  });
  return stop;
}
