import { ConnectionOnboarding, EnvironmentRegistry } from "@t3tools/client-runtime/connection";
import { ClientCapabilities } from "@t3tools/client-runtime/platform";
import { ManagedRelay } from "@t3tools/client-runtime/relay";
import { layerRemoteHttpClient } from "@t3tools/client-runtime/rpc";
import {
  AuthStandardClientScopes,
  EnvironmentId,
  type ExecutionEnvironmentDescriptor,
  ORCHESTRATION_PROTOCOL_VERSION,
} from "@t3tools/contracts";
import { describe, expect, it as vitestIt } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SubscriptionRef from "effect/SubscriptionRef";
import { vi } from "vite-plus/test";

import { type BrownfieldMessagingTransport, createAtumHostBridge } from "./hostBridge";
import { createPeerPresentationStore } from "./peerPresentation";
import {
  type AtumDpopSignerAdapter,
  type AtumOnboardingAdapter,
  createAtumPeerEnvironmentsEngine,
} from "./peerEnvironments";
import {
  ATUM_MISSING_PEER_PRUNE_MS,
  ATUM_MOBILE_PEERS_CONTRACT,
  type AtumMobilePeer,
  type AtumMobilePeersSnapshot,
  type AtumSavedPeerRecord,
} from "./peers.logic";

const SYNTH_BOOTSTRAP = "SYNTH_BOOTSTRAP_TEST_SECRET";

function makeDescriptor(
  environmentId: string,
  overrides: Partial<ExecutionEnvironmentDescriptor["capabilities"]> = {},
): ExecutionEnvironmentDescriptor {
  return {
    environmentId: EnvironmentId.make(environmentId),
    label: "Mac Server Label",
    platform: { os: "darwin", arch: "arm64" },
    serverVersion: "0.1.48",
    orchestrationProtocolVersion: ORCHESTRATION_PROTOCOL_VERSION,
    capabilities: {
      repositoryIdentity: true,
      sessionKeyPairing: true,
      accessTokenRenewal: true,
      ...overrides,
    },
  };
}

function makePeer(overrides: Partial<AtumMobilePeer> = {}): AtumMobilePeer {
  return {
    deviceServiceId: "dev-mac-1",
    displayName: "Nhat's Studio Mac",
    livenessState: "online",
    reachable: true,
    status: "ready",
    reconnectRequired: false,
    environmentId: "env-mac-1",
    httpBaseUrl: "https://mac1.relay.atumplatform.com",
    wsBaseUrl: "wss://mac1.relay.atumplatform.com",
    enrollmentEpoch: 1,
    routeEpoch: 10,
    routeExpiresAtMs: 5_000_000,
    ...overrides,
  };
}

function makeSnapshot(
  peers: ReadonlyArray<AtumMobilePeer> = [makePeer()],
  overrides: Partial<AtumMobilePeersSnapshot> = {},
): AtumMobilePeersSnapshot {
  return {
    contract: ATUM_MOBILE_PEERS_CONTRACT,
    generation: 1,
    seq: 1,
    revision: "rev-1",
    observedAtMs: 1_000_000,
    peers,
    ...overrides,
  };
}

function createBridgeHarness(options?: {
  readonly snapshot?: AtumMobilePeersSnapshot;
  readonly onGetPeers?: (req: Record<string, unknown>) => AtumMobilePeersSnapshot;
  readonly bootstrapToken?: string;
  readonly issueReply?: (req: Record<string, unknown>) => Record<string, unknown>;
}) {
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Set<(message: unknown) => void>();
  const getPeersCalls: Array<Record<string, unknown>> = [];
  const issueCalls: Array<Record<string, unknown>> = [];
  const transportFailedCalls: Array<Record<string, unknown>> = [];
  const requireReconnectCalls: Array<Record<string, unknown>> = [];

  const transport: BrownfieldMessagingTransport = {
    sendMessage: (message) => {
      sent.push(message);
      const emit = (reply: Record<string, unknown>) => {
        queueMicrotask(() => {
          for (const listener of listeners) {
            listener(reply);
          }
        });
      };

      if (message.op === "peers.get") {
        getPeersCalls.push(message);
        emit({
          replyTo: message.id,
          generation: message.generation,
          payload: options?.onGetPeers
            ? options.onGetPeers(message)
            : (options?.snapshot ?? makeSnapshot()),
        });
      } else if (message.op === "peers.issueCredential") {
        issueCalls.push(message);
        const payload = options?.issueReply
          ? options.issueReply(message)
          : {
              ok: true,
              credential: {
                bootstrapToken: options?.bootstrapToken ?? SYNTH_BOOTSTRAP,
                expiresAtMs: 2_000_000,
                environmentId: message.environmentId ?? "env-mac-1",
                httpBaseUrl: "https://mac1.relay.atumplatform.com",
                deviceServiceId: message.deviceServiceId,
                enrollmentEpoch: 1,
                routeEpoch: 10,
              },
            };
        emit({
          replyTo: message.id,
          generation: message.generation,
          payload,
        });
      } else if (message.op === "transport.failed") {
        transportFailedCalls.push(message);
      } else if (message.op === "peers.requireReconnect") {
        requireReconnectCalls.push(message);
      }
    },
    addMessageListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };

  const bridge = createAtumHostBridge({
    transport,
    initialGeneration: 1,
  });

  return { bridge, sent, getPeersCalls, issueCalls, transportFailedCalls, requireReconnectCalls };
}

function createFakeOnboarding(options?: {
  readonly saved?: AtumSavedPeerRecord[];
  readonly credentials?: Map<
    string,
    | { readonly _tag: "DpopConnectionCredential"; readonly accessToken: string }
    | { readonly _tag: "BearerConnectionCredential"; readonly token: string }
  >;
  readonly registerPairingImpl?: AtumOnboardingAdapter["registerPairing"];
}) {
  const saved: AtumSavedPeerRecord[] = [...(options?.saved ?? [])];
  const credentials =
    options?.credentials ??
    new Map<
      string,
      | { readonly _tag: "DpopConnectionCredential"; readonly accessToken: string }
      | { readonly _tag: "BearerConnectionCredential"; readonly token: string }
    >();
  const registerCalls: Array<Parameters<AtumOnboardingAdapter["registerPairing"]>[0]> = [];
  const updateBearerCalls: Array<Parameters<AtumOnboardingAdapter["updateBearer"]>[0]> = [];
  const retryNowCalls: string[] = [];
  const removeCalls: string[] = [];
  const setEnabledCalls: Array<{ readonly environmentId: string; readonly enabled: boolean }> = [];

  const adapter: AtumOnboardingAdapter = {
    registerPairing: vi.fn(async (input) => {
      registerCalls.push(input);
      if (options?.registerPairingImpl) {
        return options.registerPairingImpl(input);
      }
      credentials.set(input.expectedEnvironmentId, {
        _tag: "DpopConnectionCredential",
        accessToken: "dpop-access-token",
      });
      const existingIdx = saved.findIndex((s) => s.environmentId === input.expectedEnvironmentId);
      const record: AtumSavedPeerRecord = {
        environmentId: input.expectedEnvironmentId,
        deviceServiceId: "dev-mac-1",
        httpBaseUrl: input.host,
        enrollmentEpoch: 1,
        routeEpoch: 10,
        credentialKind: "dpop",
        enabled: true,
      };
      if (existingIdx >= 0) saved[existingIdx] = record;
      else saved.push(record);
      return input.expectedEnvironmentId;
    }),
    updateBearer: vi.fn(async (input) => {
      updateBearerCalls.push(input);
      const idx = saved.findIndex((s) => s.environmentId === input.environmentId);
      if (idx >= 0) {
        saved[idx] = { ...saved[idx]!, httpBaseUrl: input.httpBaseUrl };
      }
    }),
    removeEnvironment: vi.fn(async (environmentId) => {
      removeCalls.push(environmentId);
      const idx = saved.findIndex((s) => s.environmentId === environmentId);
      if (idx >= 0) saved.splice(idx, 1);
    }),
    setEnabled: vi.fn(async (environmentId, enabled) => {
      setEnabledCalls.push({ environmentId, enabled });
      const idx = saved.findIndex((s) => s.environmentId === environmentId);
      if (idx >= 0) saved[idx] = { ...saved[idx]!, enabled };
    }),
    retryNow: vi.fn(async (environmentId) => {
      retryNowCalls.push(environmentId);
    }),
    listSavedEnvironments: vi.fn(async () => [...saved]),
    getSavedCredential: vi.fn(async (environmentId) => credentials.get(environmentId) ?? null),
    deleteSavedCredential: vi.fn(async (environmentId) => {
      credentials.delete(environmentId);
    }),
  };

  return {
    adapter,
    saved,
    credentials,
    registerCalls,
    updateBearerCalls,
    retryNowCalls,
    removeCalls,
    setEnabledCalls,
  };
}

const it = vitestIt;

describe("peerEnvironments: discovery vs lazy issuance & DPoP enforcement (§3.3.4)", () => {
  it("performs 0 exchanges when known peer already has a valid DPoP credential, and 1 lazy first_pair when new", async () => {
    // 1. Existing DPoP peer -> 0 exchanges
    const harnessExisting = createBridgeHarness();
    const existingCreds = new Map([
      ["env-mac-1", { _tag: "DpopConnectionCredential" as const, accessToken: "existing-dpop" }],
    ]);
    const onboardingExisting = createFakeOnboarding({
      saved: [
        {
          environmentId: "env-mac-1",
          deviceServiceId: "dev-mac-1",
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          credentialKind: "dpop",
          enabled: true,
        },
      ],
      credentials: existingCreds,
    });
    const signer: AtumDpopSignerAdapter = {
      createProof: vi.fn(async () => "proof-jwt"),
    };
    const presentationStore = createPeerPresentationStore();
    const engineExisting = createAtumPeerEnvironmentsEngine({
      bridge: harnessExisting.bridge,
      onboarding: onboardingExisting.adapter,
      signer,
      presentationStore,
      now: () => 1_500_000,
    });

    await engineExisting.start();
    expect(harnessExisting.issueCalls).toHaveLength(0);
    expect(onboardingExisting.registerCalls).toHaveLength(0);
    expect(presentationStore.getDisplayName("env-mac-1", "Fallback")).toBe("Nhat's Studio Mac");
    engineExisting.stop();
    harnessExisting.bridge.dispose();

    // 2. New peer -> 1 first_pair exchange with requireKeyBoundSession: true (zero throwaway pre-issuance createProof!)
    const harnessNew = createBridgeHarness();
    const onboardingNew = createFakeOnboarding();
    const engineNew = createAtumPeerEnvironmentsEngine({
      bridge: harnessNew.bridge,
      onboarding: onboardingNew.adapter,
      signer,
      presentationStore: createPeerPresentationStore(),
      now: () => 1_500_000,
    });
    await engineNew.start();
    expect(signer.createProof).not.toHaveBeenCalled();
    expect(harnessNew.issueCalls).toHaveLength(1);
    expect(harnessNew.issueCalls[0]).toMatchObject({ reason: "first_pair" });
    expect(onboardingNew.registerCalls).toEqual([
      {
        host: "https://mac1.relay.atumplatform.com",
        pairingCode: SYNTH_BOOTSTRAP,
        isPairingCurrent: expect.any(Function),
        expectedEnvironmentId: "env-mac-1",
        requireKeyBoundSession: true,
      },
    ]);
    engineNew.stop();
    harnessNew.bridge.dispose();
  });

  it("blocks pairing synchronously when signer is null, and maps registerPairing unsupported errors to needs_update", async () => {
    // Missing signer -> device_key_unavailable with 0 credential exchanges
    const harnessNoSigner = createBridgeHarness();
    const onboardingNoSigner = createFakeOnboarding();
    const engineNoSigner = createAtumPeerEnvironmentsEngine({
      bridge: harnessNoSigner.bridge,
      onboarding: onboardingNoSigner.adapter,
      signer: null,
      now: () => 1_500_000,
    });
    await engineNoSigner.start();
    expect(harnessNoSigner.issueCalls).toHaveLength(0);
    expect(engineNoSigner.getPeerStates().get("dev-mac-1")?.userState).toBe(
      "device_key_unavailable",
    );
    engineNoSigner.stop();
    harnessNoSigner.bridge.dispose();

    // Outdated host rejected during registerPairing -> needs_update
    const harnessOldHost = createBridgeHarness();
    const onboardingOldHost = createFakeOnboarding({
      registerPairingImpl: async () => {
        throw { _tag: "ConnectionBlockedError", reason: "unsupported", serverUpdateRequired: true };
      },
    });
    const engineOldHost = createAtumPeerEnvironmentsEngine({
      bridge: harnessOldHost.bridge,
      onboarding: onboardingOldHost.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engineOldHost.start();
    expect(harnessOldHost.issueCalls).toHaveLength(1);
    expect(engineOldHost.getPeerStates().get("dev-mac-1")?.userState).toBe("needs_update");
    engineOldHost.stop();
    harnessOldHost.bridge.dispose();
  });

  it("diagnoses missing host key binding only after the runtime refuses registration", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding({
      registerPairingImpl: async () => {
        throw { _tag: "ConnectionBlockedError", reason: "authentication", hop: "device" };
      },
    });
    const supportsKeyBinding = vi.fn(async () => {
      expect(onboarding.registerCalls).toHaveLength(1);
      return false;
    });
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: { ...onboarding.adapter, supportsKeyBinding },
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    expect(supportsKeyBinding).toHaveBeenCalledOnce();
    expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("needs_update");
    engine.stop();
    harness.bridge.dispose();
  });

  it.effect(
    "Layer 2 guard: real preparePairingRegistration refuses bearer downgrade when signer fails or host lacks sessionKeyPairing, and never calls /oauth/token",
    () =>
      Effect.gen(function* () {
        const httpCalls: string[] = [];
        const fetchFn = ((input) => {
          const url = String(input);
          httpCalls.push(url);
          if (url.endsWith("/.well-known/t3/environment")) {
            return Promise.resolve(Response.json(makeDescriptor("env-mac-1")));
          }
          if (url.endsWith("/oauth/token")) {
            return Promise.resolve(
              Response.json({
                access_token: "forbidden-bearer-token",
                issued_token_type: "urn:ietf:params:oauth:token-type:access_token",
                token_type: "Bearer",
                expires_in: 3600,
                scope: AuthStandardClientScopes.join(" "),
              }),
            );
          }
          return Promise.reject(new Error(`Unexpected URL ${url}`));
        }) satisfies typeof fetch;

        const failingSignerLayer = Layer.succeed(
          ManagedRelay.ManagedRelayDpopSigner,
          ManagedRelay.ManagedRelayDpopSigner.of({
            thumbprint: Effect.succeed("device-key"),
            createProof: () =>
              Effect.fail(
                new ManagedRelay.ManagedRelayDpopProofCreationError({
                  method: "POST",
                  url: "https://mac1.relay.atumplatform.com/oauth/token",
                  cause: new Error("Keychain locked during registration"),
                }),
              ),
          }),
        );
        const clientPresentationLayer = Layer.succeed(
          ClientCapabilities.ClientPresentation,
          ClientCapabilities.ClientPresentation.of({
            metadata: { label: "AtumMobile", deviceType: "mobile", os: "ios" },
          }),
        );
        const registryLayer = Layer.effect(
          EnvironmentRegistry.EnvironmentRegistry,
          Effect.gen(function* () {
            return EnvironmentRegistry.EnvironmentRegistry.of({
              entries: yield* SubscriptionRef.make(new Map()),
              networkStatus: yield* SubscriptionRef.make("online" as const),
            } as never);
          }),
        );

        // Execute real preparePairingRegistration when signer fails -> Layer 2 refuses bearer downgrade!
        const layer2Error = yield* ConnectionOnboarding.preparePairingRegistration({
          host: "https://mac1.relay.atumplatform.com",
          pairingCode: SYNTH_BOOTSTRAP,
          expectedEnvironmentId: EnvironmentId.make("env-mac-1"),
          requireKeyBoundSession: true,
        }).pipe(
          Effect.provide(
            Layer.mergeAll(
              layerRemoteHttpClient(fetchFn),
              clientPresentationLayer,
              failingSignerLayer,
              registryLayer,
            ),
          ),
          Effect.flip,
        );
        expect(layer2Error).toMatchObject({
          _tag: "ConnectionBlockedError",
          reason: "authentication",
          hop: "device",
        });
        expect(httpCalls).toEqual([
          "https://mac1.relay.atumplatform.com/.well-known/t3/environment",
        ]);

        // Drive engine with Layer 2 throwing that exact ConnectionBlockedError (zero throwaway pre-issuance createProof!).
        const harness = createBridgeHarness();
        let signerCalls = 0;
        const onboarding = createFakeOnboarding({
          registerPairingImpl: async () => {
            throw layer2Error;
          },
        });

        const engine = createAtumPeerEnvironmentsEngine({
          bridge: harness.bridge,
          onboarding: onboarding.adapter,
          signer: {
            createProof: async () => {
              signerCalls += 1;
              return "proof";
            },
          },
          now: () => 1_500_000,
        });

        yield* Effect.promise(() => engine.start());
        expect(signerCalls).toBe(0);
        expect(harness.issueCalls).toHaveLength(1);
        expect(onboarding.registerCalls[0]).toMatchObject({
          requireKeyBoundSession: true,
          expectedEnvironmentId: "env-mac-1",
        });
        expect(onboarding.credentials.size).toBe(0);
        expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("device_key_unavailable");

        engine.stop();
        harness.bridge.dispose();
      }),
  );

  it("Layer 3 post-condition: deletes any BearerConnectionCredential immediately, disables environment, and reports dpop_required", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding({
      registerPairingImpl: async (input) => {
        // Simulate a regression where bearer credential was saved anyway.
        onboarding.credentials.set(input.expectedEnvironmentId, {
          _tag: "BearerConnectionCredential",
          token: "unexpected-bearer",
        });
        return input.expectedEnvironmentId;
      },
    });

    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });

    await engine.start();
    expect(onboarding.credentials.has("env-mac-1")).toBe(false);
    expect(onboarding.setEnabledCalls).toContainEqual({
      environmentId: "env-mac-1",
      enabled: false,
    });
    expect(onboarding.removeCalls).toContain("env-mac-1");
    expect(harness.transportFailedCalls).toContainEqual({
      op: "transport.failed",
      generation: 1,
      environmentId: "env-mac-1",
      code: "dpop_required",
    });
    expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("dpop_required");

    engine.stop();
    harness.bridge.dispose();
  });

  it("pairs independent ready Macs in parallel and forwards forceRefresh on refreshFromHost", async () => {
    const macA = makePeer({
      deviceServiceId: "dev-mac-a",
      environmentId: "env-mac-a",
      httpBaseUrl: "https://mac-a.relay.atumplatform.com",
      wsBaseUrl: "wss://mac-a.relay.atumplatform.com",
    });
    const macB = makePeer({
      deviceServiceId: "dev-mac-b",
      environmentId: "env-mac-b",
      httpBaseUrl: "https://mac-b.relay.atumplatform.com",
      wsBaseUrl: "wss://mac-b.relay.atumplatform.com",
    });
    const harness = createBridgeHarness({
      snapshot: makeSnapshot([macA, macB]),
      issueReply: (req) => ({
        ok: true,
        credential: {
          bootstrapToken: SYNTH_BOOTSTRAP,
          expiresAtMs: 2_000_000,
          environmentId: req.environmentId,
          httpBaseUrl:
            req.environmentId === "env-mac-a"
              ? "https://mac-a.relay.atumplatform.com"
              : "https://mac-b.relay.atumplatform.com",
          deviceServiceId: req.deviceServiceId,
          enrollmentEpoch: 1,
          routeEpoch: 10,
        },
      }),
    });

    let activePairs = 0;
    let maxConcurrentPairs = 0;
    let releaseBarrier!: () => void;
    const bothEntered = new Promise<void>((resolve) => {
      releaseBarrier = resolve;
    });
    const onboarding = createFakeOnboarding({
      registerPairingImpl: async (input) => {
        activePairs += 1;
        maxConcurrentPairs = Math.max(maxConcurrentPairs, activePairs);
        if (activePairs === 2) releaseBarrier();
        await bothEntered;
        activePairs -= 1;
        onboarding.credentials.set(input.expectedEnvironmentId, {
          _tag: "DpopConnectionCredential",
          accessToken: "dpop-access-token",
        });
        return input.expectedEnvironmentId;
      },
    });

    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });

    await engine.start();
    expect(maxConcurrentPairs).toBe(2);
    expect(harness.issueCalls).toHaveLength(2);

    await engine.refreshFromHost({ forceRefresh: true });
    expect(harness.getPeersCalls.at(-1)).toMatchObject({ op: "peers.get", forceRefresh: true });

    engine.stop();
    harness.bridge.dispose();
  });
});

describe("bootstrap state for the Work root (REQ-MOBILE-WORK-AUTO-CONNECT-UX-01)", () => {
  type Harness = ReturnType<typeof createBridgeHarness>;
  type Engine = ReturnType<typeof createAtumPeerEnvironmentsEngine>;
  const createEngine = (
    harness: Harness,
    onboarding: ReturnType<typeof createFakeOnboarding>,
  ): Engine =>
    createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      presentationStore: createPeerPresentationStore(),
      now: () => 1_500_000,
    });
  const stateOf = (engine: Engine) => ({
    loaded: engine.hasLoadedSnapshot(),
    bootstrapping: engine.isBootstrapping(),
  });
  /** The state subscribers last saw: a change without a notification would leave the UI behind. */
  const follow = (engine: Engine) => {
    const seen = { last: stateOf(engine) };
    engine.subscribe(() => {
      seen.last = stateOf(engine);
    });
    return seen;
  };
  /** A first pairing held open inside registerPairing. */
  const heldPairing = () => {
    const entered = Promise.withResolvers<void>();
    const released = Promise.withResolvers<void>();
    const onboarding = createFakeOnboarding({
      registerPairingImpl: async (input) => {
        entered.resolve();
        await released.promise;
        onboarding.credentials.set(input.expectedEnvironmentId, {
          _tag: "DpopConnectionCredential",
          accessToken: "dpop-access-token",
        });
        return input.expectedEnvironmentId;
      },
    });
    return { onboarding, entered: entered.promise, release: released.resolve };
  };

  it("loads during the first read, bootstraps through first_pair, then settles", async () => {
    const harness = createBridgeHarness();
    const { onboarding, entered, release } = heldPairing();
    const engine = createEngine(harness, onboarding);
    const seen = follow(engine);
    expect(stateOf(engine)).toEqual({ loaded: false, bootstrapping: false });

    const started = engine.start();
    expect(harness.getPeersCalls).toHaveLength(1);
    expect(stateOf(engine)).toEqual({ loaded: false, bootstrapping: true });
    expect(seen.last).toEqual(stateOf(engine));

    await entered;
    expect(seen.last).toEqual({ loaded: true, bootstrapping: true });

    release();
    await started;
    expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("normal");
    expect(stateOf(engine)).toEqual({ loaded: true, bootstrapping: false });
    expect(seen.last).toEqual(stateOf(engine));

    engine.stop();
    expect(stateOf(engine)).toEqual({ loaded: false, bootstrapping: false });
    harness.bridge.dispose();
  });

  it.each([
    ["budget_exhausted", "revoked_reconnect_required"],
    ["offline", "unreachable"],
    ["unreachable", "unreachable"],
    ["restricted", "restricted"],
    ["denied", "permission_denied"],
    ["needs_update", "needs_update"],
  ])("settles when native refuses the first pairing with %s", async (code, userState) => {
    const harness = createBridgeHarness({
      issueReply: () => ({ ok: false, code }),
    });
    const engine = createEngine(harness, createFakeOnboarding());
    const seen = follow(engine);
    await engine.start();
    expect(harness.issueCalls).toHaveLength(1);
    expect(engine.getPeerStates().get("dev-mac-1")).toMatchObject({
      userState,
      reconnectRequired: code === "budget_exhausted",
    });
    expect(seen.last).toEqual({ loaded: true, bootstrapping: false });
    engine.stop();
    harness.bridge.dispose();
  });

  it("settles when the first read fails, so the Work root never loads forever", async () => {
    const harness = createBridgeHarness();
    vi.spyOn(harness.bridge, "getPeers").mockRejectedValueOnce(new Error("offline"));
    const engine = createEngine(harness, createFakeOnboarding());
    const seen = follow(engine);
    await expect(engine.start()).rejects.toThrow("offline");
    expect(seen.last).toEqual({ loaded: true, bootstrapping: false });
    expect(engine.getSnapshot().peers).toEqual([]);
    engine.stop();
    harness.bridge.dispose();
  });

  it("stays in bootstrap when a pushed snapshot pairs after start itself has settled", async () => {
    const harness = createBridgeHarness({ snapshot: makeSnapshot([]) });
    const { onboarding, entered, release } = heldPairing();
    const engine = createEngine(harness, onboarding);
    await engine.start();
    expect(stateOf(engine)).toEqual({ loaded: true, bootstrapping: false });

    const applied = engine.applySnapshot(makeSnapshot([makePeer()], { seq: 2 }));
    await entered;
    expect(engine.isBootstrapping()).toBe(true);
    release();
    await applied;
    expect(engine.isBootstrapping()).toBe(false);
    engine.stop();
    harness.bridge.dispose();
  });

  it("does not go back to bootstrap when a later snapshot retries a Mac that already failed", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding({
      registerPairingImpl: async () => {
        throw new Error("tunnel down");
      },
    });
    const engine = createEngine(harness, onboarding);
    await engine.start();
    expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("unreachable");

    const states: boolean[] = [];
    engine.subscribe(() => states.push(engine.isBootstrapping()));
    await engine.applySnapshot(makeSnapshot([makePeer()], { seq: 2 }));
    expect(onboarding.registerCalls).toHaveLength(2);
    expect(states).not.toContain(true);
    engine.stop();
    harness.bridge.dispose();
  });

  it("settles on the latest snapshot even when an earlier pairing throws", async () => {
    const harness = createBridgeHarness();
    const engine = createEngine(harness, createFakeOnboarding());
    const seen = follow(engine);
    const pairing = Promise.withResolvers<never>();
    const entered = Promise.withResolvers<void>();
    vi.spyOn(harness.bridge, "issueCredential").mockImplementationOnce(() => {
      entered.resolve();
      return pairing.promise;
    });
    const started = engine.start();
    await entered.promise;
    const next = engine.applySnapshot(makeSnapshot([], { seq: 2 }));
    expect(seen.last).toEqual({ loaded: true, bootstrapping: true });
    pairing.reject(new Error("unavailable"));
    await expect(started).rejects.toThrow("unavailable");
    await next;
    expect(engine.getSnapshot().peers).toEqual([]);
    expect(seen.last).toEqual({ loaded: true, bootstrapping: false });
    engine.stop();
    harness.bridge.dispose();
  });

  it.each(["stop", "generation change"])(
    "settles after %s interrupts a first pairing",
    async (reason) => {
      const harness = createBridgeHarness();
      const { onboarding, entered, release } = heldPairing();
      const engine = createEngine(harness, onboarding);
      const started = engine.start();
      await entered;
      if (reason === "stop") engine.stop();
      else harness.bridge.setGeneration(2);
      expect(stateOf(engine)).toEqual({ loaded: false, bootstrapping: false });
      release();
      await started;
      expect(stateOf(engine)).toEqual({ loaded: false, bootstrapping: false });
      engine.stop();
      harness.bridge.dispose();
    },
  );
});

describe("R2-P1-1: offline revocation after 1h expiry on Work 0.1.47", () => {
  it.each([undefined, "session_revoked"])(
    "runs authenticated probe on unnamed renewal rejection (%s); informs Swift and honors snapshot.reconnectRequired across relaunch with ZERO Keychain store or auto re-pair",
    async (credentialFailureReason) => {
      const existingCreds = new Map([
        [
          "env-mac-1",
          { _tag: "DpopConnectionCredential" as const, accessToken: "expired-or-revoked" },
        ],
      ]);
      const harness1 = createBridgeHarness();
      const onboarding1 = createFakeOnboarding({
        saved: [
          {
            environmentId: "env-mac-1",
            deviceServiceId: "dev-mac-1",
            httpBaseUrl: "https://mac1.relay.atumplatform.com",
            enrollmentEpoch: 1,
            routeEpoch: 10,
            credentialKind: "dpop",
            enabled: true,
          },
        ],
        credentials: existingCreds,
      });

      const probe = vi.fn(async (_url: RequestInfo | URL, _init?: RequestInit) =>
        Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason: "invalid_credential",
            traceId: "offline",
            credentialFailureReason,
          },
          { status: 401 },
        ),
      );
      const engine1 = createAtumPeerEnvironmentsEngine({
        fetch: probe,
        bridge: harness1.bridge,
        onboarding: onboarding1.adapter,
        signer: { createProof: async () => "proof" },
        now: () => 1_500_000,
      });

      await engine1.start();
      expect(harness1.issueCalls).toHaveLength(0);

      // Trigger unnamed renewal rejection (Work 0.1.47 SessionStore.ts:980-998)
      const pendingProbe = engine1.handleConnectionFailure("env-mac-1", {
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        hop: "server",
        fromRenewal: true,
      });

      const pendingFailure = engine1.handleConnectionFailure("env-mac-1", {
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        failureCause: "missing_credential",
      });
      const disposition = await pendingProbe;
      expect((await pendingFailure).automaticExchangeReason).toBeNull();
      expect(probe).toHaveBeenCalledTimes(1);
      expect(String(probe.mock.calls[0]?.[0])).toBe(
        "https://mac1.relay.atumplatform.com/api/auth/websocket-ticket",
      );
      const headers = new Headers(probe.mock.calls[0]?.[1]?.headers);
      expect(headers.get("authorization")).toBe("DPoP expired-or-revoked");
      expect(headers.get("dpop")).toBe("proof");
      expect(disposition.persistReconnectRequired).toBe(true);
      expect(disposition.automaticExchangeReason).toBeNull();
      expect(harness1.issueCalls).toHaveLength(0); // ZERO auto re-pair!
      expect(harness1.requireReconnectCalls).toContainEqual({
        op: "peers.requireReconnect",
        generation: 1,
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
      });
      expect(onboarding1.credentials.has("env-mac-1")).toBe(false);
      engine1.stop();
      harness1.bridge.dispose();

      // Simulate APP RELAUNCH: Swift's authoritative snapshot carries reconnectRequired: true!
      const harness2 = createBridgeHarness({
        snapshot: makeSnapshot([makePeer({ reconnectRequired: true })]),
      });
      const onboarding2 = createFakeOnboarding({ saved: [] });
      const engine2 = createAtumPeerEnvironmentsEngine({
        bridge: harness2.bridge,
        onboarding: onboarding2.adapter,
        signer: { createProof: async () => "proof" },
        now: () => 1_600_000,
      });

      await engine2.start();
      // STILL ZERO automatic re-pair across relaunch!
      expect(harness2.issueCalls).toHaveLength(0);
      expect(engine2.getPeerStates().get("dev-mac-1")).toMatchObject({
        userState: "revoked_reconnect_required",
        reconnectRequired: true,
      });

      // A late supervisor failure must not bypass Swift's reconnectRequired fence.
      await engine2.handleConnectionFailure("env-mac-1", {
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        failureCause: "missing_credential",
      });
      expect(harness2.issueCalls).toHaveLength(0);

      // Explicit user Reconnect tap triggers exactly one `user_reconnect` exchange and clears state
      const reconnectOutcome = await engine2.reconnectPeer("dev-mac-1");
      expect(reconnectOutcome).toEqual({ ok: true, environmentId: "env-mac-1" });
      expect(harness2.issueCalls).toHaveLength(1);
      expect(harness2.issueCalls[0]).toMatchObject({ reason: "user_reconnect" });
      expect(engine2.getPeerStates().get("dev-mac-1")?.reconnectRequired).toBe(false);

      engine2.stop();
      harness2.bridge.dispose();
    },
  );

  it("performs one renewal_rejected exchange with inline probeOutcome when authenticated probe explicitly confirms session_expired", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding({
      saved: [
        {
          environmentId: "env-mac-1",
          deviceServiceId: "dev-mac-1",
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          credentialKind: "dpop",
          enabled: true,
        },
      ],
      credentials: new Map([
        ["env-mac-1", { _tag: "DpopConnectionCredential", accessToken: "expired-token" }],
      ]),
    });

    const engine = createAtumPeerEnvironmentsEngine({
      fetch: async () =>
        Response.json(
          {
            _tag: "EnvironmentAuthInvalidError",
            code: "auth_invalid",
            reason: "invalid_credential",
            credentialFailureReason: "session_expired",
            traceId: "expired",
          },
          { status: 401 },
        ),
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });

    await engine.start();
    const disposition = await engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      hop: "server",
      fromRenewal: true,
    });

    expect(disposition.automaticExchangeReason).toBe("renewal_rejected");
    expect(harness.issueCalls).toHaveLength(1);
    expect(harness.issueCalls[0]).toMatchObject({
      reason: "renewal_rejected",
      probeOutcome: { kind: "session_expired", eventId: 1_500_000 },
    });

    engine.stop();
    harness.bridge.dispose();
  });
});

describe("§3.3.6 endpoint rotation, epoch change, missing Mac & synthetic-secret redaction", () => {
  it("clears a recovered connection warning without clearing a revocation", async () => {
    const harness = createBridgeHarness();
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: createFakeOnboarding().adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    await engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionTransientError",
      transientReason: "network",
    });
    expect(engine.getPeerStates().get("dev-mac-1")?.userState).toBe("unreachable");
    engine.markConnected("env-mac-1");
    expect(engine.getPeerStates().has("dev-mac-1")).toBe(false);
    await engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_revoked",
    });
    engine.markConnected("env-mac-1");
    expect(engine.getPeerStates().get("dev-mac-1")?.reconnectRequired).toBe(true);
    engine.stop();
    harness.bridge.dispose();
  });

  it("fences a cold-start saved Mac if revocation arrives after it disappears", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding({
      saved: [
        {
          environmentId: "env-mac-1",
          deviceServiceId: null,
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          enrollmentEpoch: null,
          routeEpoch: null,
          credentialKind: "dpop",
          enabled: true,
        },
      ],
    });
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    await engine.applySnapshot(makeSnapshot([], { seq: 2 }));
    await engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_revoked",
    });
    expect(harness.requireReconnectCalls).toHaveLength(1);
    expect(harness.issueCalls).toHaveLength(0);
    engine.stop();
    harness.bridge.dispose();
  });

  it("reports revocation immediately while a reconnect is waiting on native", async () => {
    const harness = createBridgeHarness({
      snapshot: makeSnapshot([makePeer({ reconnectRequired: true })]),
    });
    const onboarding = createFakeOnboarding();
    const started = Promise.withResolvers<void>();
    const decision = Promise.withResolvers<{ ok: false; code: "budget_exhausted" }>();
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: {
        ...harness.bridge,
        issueCredential: () => {
          started.resolve();
          return decision.promise;
        },
      },
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    const reconnect = engine.reconnectPeer("dev-mac-1");
    await started.promise;
    const revoke = engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_revoked",
    });
    expect(harness.requireReconnectCalls).toHaveLength(1);
    decision.resolve({ ok: false, code: "budget_exhausted" });
    await Promise.all([reconnect, revoke]);
    expect(onboarding.registerCalls).toHaveLength(0);
    expect(engine.getPeerStates().get("dev-mac-1")?.reconnectRequired).toBe(true);
    engine.stop();
    harness.bridge.dispose();
  });

  it("does not loop on forced reads when the same expired route comes back", async () => {
    let seq = 0;
    const expired = makePeer({ routeExpiresAtMs: 999 });
    const harness = createBridgeHarness({
      onGetPeers: () => makeSnapshot([expired], { seq: Math.min(++seq, 3) }),
    });
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: createFakeOnboarding().adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    await engine.applySnapshot(makeSnapshot([expired], { seq: 2 }));
    expect(harness.getPeersCalls).toHaveLength(2);
    expect(harness.issueCalls).toHaveLength(0);
    engine.stop();
    harness.bridge.dispose();
  });

  it("rotates endpoint via updateBearer + retryNow with ZERO credential exchanges and preserved DPoP credential", async () => {
    const rotatedPeer = makePeer({
      httpBaseUrl: "https://mac1-rotated.relay.atumplatform.com",
      wsBaseUrl: "wss://mac1-rotated.relay.atumplatform.com",
      routeEpoch: 11,
    });
    const harness = createBridgeHarness({
      snapshot: makeSnapshot([rotatedPeer]),
    });
    const onboarding = createFakeOnboarding({
      saved: [
        {
          environmentId: "env-mac-1",
          deviceServiceId: "dev-mac-1",
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          credentialKind: "dpop",
          enabled: true,
        },
      ],
      credentials: new Map([
        ["env-mac-1", { _tag: "DpopConnectionCredential", accessToken: "kept-dpop-token" }],
      ]),
    });

    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });

    await engine.start();
    expect(harness.issueCalls).toHaveLength(0);
    expect(onboarding.updateBearerCalls).toEqual([
      {
        environmentId: "env-mac-1",
        httpBaseUrl: "https://mac1-rotated.relay.atumplatform.com",
      },
    ]);
    expect(onboarding.retryNowCalls).toEqual(["env-mac-1"]);
    expect(onboarding.credentials.get("env-mac-1")).toEqual({
      _tag: "DpopConnectionCredential",
      accessToken: "kept-dpop-token",
    });

    engine.stop();
    harness.bridge.dispose();
  });

  it("removes and re-pairs via first_pair on enrollmentEpoch change, and keeps credentials when Mac is missing < 30 days", async () => {
    const reEnrolledPeer = makePeer({ enrollmentEpoch: 2, environmentId: "env-mac-2" });
    const harness = createBridgeHarness({
      snapshot: makeSnapshot([reEnrolledPeer]),
      issueReply: (req) => ({
        ok: true,
        credential: {
          bootstrapToken: SYNTH_BOOTSTRAP,
          expiresAtMs: 2_000_000,
          environmentId: "env-mac-2",
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          deviceServiceId: req.deviceServiceId,
          enrollmentEpoch: 2,
          routeEpoch: 10,
        },
      }),
    });
    const onboarding = createFakeOnboarding({
      saved: [
        {
          environmentId: "env-mac-1",
          deviceServiceId: "dev-mac-1",
          httpBaseUrl: "https://mac1.relay.atumplatform.com",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          credentialKind: "dpop",
          enabled: true,
        },
      ],
      credentials: new Map([
        ["env-mac-1", { _tag: "DpopConnectionCredential", accessToken: "old-epoch-token" }],
      ]),
    });

    let currentNow = 1_500_000;
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => currentNow,
    });

    await engine.start();
    expect(onboarding.removeCalls).toContain("env-mac-1");
    expect(harness.issueCalls).toHaveLength(1);
    expect(harness.issueCalls[0]).toMatchObject({
      reason: "first_pair",
      environmentId: "env-mac-2",
    });

    // Now Mac disappears from `/hosts`: disabled, credentials KEPT
    await engine.applySnapshot(makeSnapshot([], { seq: 2 }));
    expect(onboarding.setEnabledCalls).toContainEqual({
      environmentId: "env-mac-2",
      enabled: false,
    });
    expect(onboarding.credentials.has("env-mac-2")).toBe(true);

    // 30 days later: pruned
    currentNow += ATUM_MISSING_PEER_PRUNE_MS + 1;
    await engine.applySnapshot(makeSnapshot([], { seq: 3 }));
    expect(onboarding.removeCalls).toContain("env-mac-2");
    expect(onboarding.credentials.has("env-mac-2")).toBe(false);

    engine.stop();
    harness.bridge.dispose();
  });

  it("restores a missing peer without a new pairing and honors a late revocation while absent", async () => {
    const harness = createBridgeHarness();
    const onboarding = createFakeOnboarding();
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    await engine.applySnapshot(makeSnapshot([], { seq: 2 }));
    await engine.applySnapshot(makeSnapshot([makePeer()], { seq: 3 }));
    expect(onboarding.saved[0]?.enabled).toBe(true);
    expect(onboarding.retryNowCalls).toEqual(["env-mac-1"]);
    await engine.applySnapshot(makeSnapshot([], { seq: 4 }));
    await engine.handleConnectionFailure("env-mac-1", {
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_revoked",
    });
    await engine.applySnapshot(makeSnapshot([makePeer()], { seq: 5 }));
    expect(engine.getPeerStates().get("dev-mac-1")?.reconnectRequired).toBe(true);
    expect(onboarding.saved[0]?.enabled).toBe(false);
    expect(harness.issueCalls).toHaveLength(1);
    engine.stop();
    harness.bridge.dispose();
  });

  it("drops old snapshots and never registers across a generation change", async () => {
    const harness = createBridgeHarness({ snapshot: makeSnapshot([], { seq: 5 }) });
    const onboarding = createFakeOnboarding();
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    await engine.applySnapshot(makeSnapshot());
    expect(engine.getSnapshot().seq).toBe(5);
    harness.bridge.setGeneration(2);
    await engine.applySnapshot(makeSnapshot([makePeer()], { seq: 6 }));
    expect(harness.issueCalls).toHaveLength(0);
    engine.stop();
    harness.bridge.dispose();
  });

  it("rejects stale route credentials and prevents manual pairing to restricted peers", async () => {
    const harness = createBridgeHarness({ snapshot: makeSnapshot([makePeer({ routeEpoch: 11 })]) });
    const onboarding = createFakeOnboarding();
    const engine = createAtumPeerEnvironmentsEngine({
      bridge: harness.bridge,
      onboarding: onboarding.adapter,
      signer: { createProof: async () => "proof" },
      now: () => 1_500_000,
    });
    await engine.start();
    expect(onboarding.registerCalls).toHaveLength(0);
    await engine.applySnapshot(makeSnapshot([makePeer({ status: "restricted" })], { seq: 2 }));
    await engine.reconnectPeer("dev-mac-1");
    expect(harness.issueCalls).toHaveLength(1);
    engine.stop();
    harness.bridge.dispose();
  });

  it("synthetic-secret assertion: SYNTH_BOOTSTRAP_TEST_SECRET appears ONLY in registerPairing args and never in runtime state, diagnostics, logs, or errors", async () => {
    const diagnostics: Array<Record<string, unknown>> = [];
    const warnSpy = vi.spyOn(console, "warn").mockImplementation(() => {});
    const errorSpy = vi.spyOn(console, "error").mockImplementation(() => {});
    const logSpy = vi.spyOn(console, "log").mockImplementation(() => {});

    try {
      const harness = createBridgeHarness({ bootstrapToken: SYNTH_BOOTSTRAP });
      const presentationStore = createPeerPresentationStore();
      const onboarding = createFakeOnboarding({
        registerPairingImpl: async (input) => {
          // Even if registerPairing throws an error echoing the token, nothing leaks out!
          throw new Error(`Boom echoing ${input.pairingCode}`);
        },
      });

      const engine = createAtumPeerEnvironmentsEngine({
        bridge: harness.bridge,
        onboarding: onboarding.adapter,
        signer: { createProof: async () => "proof" },
        presentationStore,
        onDiagnostic: (event) => diagnostics.push(event),
        now: () => 1_500_000,
      });

      await engine.start();

      // Token appeared ONLY in registerPairing args
      expect(onboarding.registerCalls).toHaveLength(1);
      expect(onboarding.registerCalls[0]?.pairingCode).toBe(SYNTH_BOOTSTRAP);

      // Completely absent from runtime peerStates, presentationStore, diagnostics, and console logs
      const serializedState = JSON.stringify({
        peerStates: [...engine.getPeerStates().entries()],
        presentation: [...presentationStore.getSnapshot().entries()],
        diagnostics,
        outboundMessages: harness.sent,
        logs: [warnSpy.mock.calls, errorSpy.mock.calls, logSpy.mock.calls],
      });
      expect(serializedState).not.toContain(SYNTH_BOOTSTRAP);

      engine.stop();
      harness.bridge.dispose();
    } finally {
      warnSpy.mockRestore();
      errorSpy.mockRestore();
      logSpy.mockRestore();
    }
  });
});
