import { describe, expect, it } from "vite-plus/test";

import {
  ATUM_MISSING_PEER_PRUNE_MS,
  ATUM_MOBILE_PEERS_CONTRACT,
  ATUM_PEER_DISPLAY_NAME_MAX_LENGTH,
  type AtumMobilePeer,
  type AtumMobilePeersSnapshot,
  type AtumPersistedPeerState,
  type AtumSavedPeerRecord,
  AtumPeersDtoError,
  AtumUnauthorizedPeerError,
  assertAuthorizedPeerTarget,
  classifyConnectionFailure,
  isAuthorizedPeerTarget,
  parseAtumMobilePeersSnapshot,
  reconcilePeersSnapshot,
  resolveRenewalProbeOutcome,
  validateAtumPeerHttpOrigin,
} from "./peers.logic";

function makePeer(overrides: Partial<AtumMobilePeer> = {}): AtumMobilePeer {
  return {
    deviceServiceId: "dev-mac-1",
    displayName: "Studio Mac",
    livenessState: "online",
    reachable: true,
    status: "ready",
    reconnectRequired: false,
    environmentId: "env-mac-1",
    httpBaseUrl: "https://mac1.relay.atumplatform.com",
    wsBaseUrl: "wss://mac1.relay.atumplatform.com",
    enrollmentEpoch: 1,
    routeEpoch: 10,
    routeExpiresAtMs: 2_000_000,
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
    revision: "rev-opaque-001",
    observedAtMs: 1_000_000,
    peers,
    ...overrides,
  };
}

describe("atum.work.peers/1 strict DTO parser", () => {
  it("parses a valid discovery snapshot and preserves opaque string revision", () => {
    const parsed = parseAtumMobilePeersSnapshot({
      contract: "atum.work.peers/1",
      generation: 3,
      seq: 42,
      revision: "2026-12-21T10:00:00Z#opaque",
      observedAtMs: 1_700_000_000_000,
      peers: [
        {
          deviceServiceId: "dev-1",
          displayName: "  Nhat's MacBook Pro  ",
          livenessState: "online",
          reachable: true,
          status: "ready",
          reconnectRequired: false,
          environmentId: "env-1",
          httpBaseUrl: "https://mac-a.atumplatform.com/",
          wsBaseUrl: "wss://mac-a.atumplatform.com",
          enrollmentEpoch: 5,
          routeEpoch: 9,
          routeExpiresAtMs: 1_700_003_600_000,
        },
      ],
    });

    expect(parsed.contract).toBe("atum.work.peers/1");
    expect(parsed.generation).toBe(3);
    expect(parsed.seq).toBe(42);
    expect(parsed.revision).toBe("2026-12-21T10:00:00Z#opaque");
    expect(parsed.peers).toHaveLength(1);
    expect(parsed.peers[0]).toEqual({
      deviceServiceId: "dev-1",
      displayName: "Nhat's MacBook Pro",
      livenessState: "online",
      reachable: true,
      status: "ready",
      reconnectRequired: false,
      environmentId: "env-1",
      httpBaseUrl: "https://mac-a.atumplatform.com",
      wsBaseUrl: "wss://mac-a.atumplatform.com",
      enrollmentEpoch: 5,
      routeEpoch: 9,
      routeExpiresAtMs: 1_700_003_600_000,
    });
  });

  it("rejects numeric revision (never coerces) and invalid contract versions", () => {
    expect(() =>
      parseAtumMobilePeersSnapshot({
        contract: "atum.work.peers/1",
        generation: 1,
        seq: 1,
        revision: 12345,
        observedAtMs: 1000,
        peers: [],
      }),
    ).toThrow(AtumPeersDtoError);

    expect(() =>
      parseAtumMobilePeersSnapshot({
        contract: "atum.work.peers/2",
        generation: 1,
        seq: 1,
        revision: "rev-1",
        observedAtMs: 1000,
        peers: [],
      }),
    ).toThrow(AtumPeersDtoError);
  });

  it("rejects discovery snapshots containing any forbidden secret or credential field", () => {
    expect(() =>
      parseAtumMobilePeersSnapshot({
        contract: "atum.work.peers/1",
        generation: 1,
        seq: 1,
        revision: "rev-1",
        observedAtMs: 1000,
        bootstrapToken: "SYNTH_BOOTSTRAP_TEST_SECRET",
        peers: [],
      }),
    ).toThrow(AtumPeersDtoError);

    expect(() =>
      parseAtumMobilePeersSnapshot({
        contract: "atum.work.peers/1",
        generation: 1,
        seq: 1,
        revision: "rev-1",
        observedAtMs: 1000,
        peers: [
          {
            ...makePeer(),
            bootstrapToken: "SYNTH_BOOTSTRAP_TEST_SECRET",
          },
        ],
      }),
    ).toThrow(AtumPeersDtoError);

    expect(() =>
      parseAtumMobilePeersSnapshot({
        contract: "atum.work.peers/1",
        generation: 1,
        seq: 1,
        revision: "rev-1",
        observedAtMs: 1000,
        peers: [
          {
            ...makePeer(),
            masBearer: "SYNTH_MAS_BEARER_TEST_SECRET",
          },
        ],
      }),
    ).toThrow(AtumPeersDtoError);
  });

  it("never treats a missing or malformed native reconnect fence as permission to pair", () => {
    const parsed = parseAtumMobilePeersSnapshot({
      ...makeSnapshot(),
      peers: [undefined, null, 0, "false"].map((reconnectRequired) => ({
        ...makePeer(),
        reconnectRequired,
      })),
    });
    expect(parsed.peers).toEqual([]);
  });

  it("drops rows with non-safe-integer epochs rather than rounding", () => {
    const parsed = parseAtumMobilePeersSnapshot({
      contract: "atum.work.peers/1",
      generation: 1,
      seq: 1,
      revision: "rev-1",
      observedAtMs: 1000,
      peers: [
        {
          ...makePeer({ deviceServiceId: "unsafe-enrollment" }),
          enrollmentEpoch: Number.MAX_SAFE_INTEGER + 1,
        },
        { ...makePeer({ deviceServiceId: "float-route" }), routeEpoch: 1.5 },
        { ...makePeer({ deviceServiceId: "negative-expires" }), routeExpiresAtMs: -10 },
        makePeer({ deviceServiceId: "valid-mac" }),
      ],
    });

    expect(parsed.peers.map((p) => p.deviceServiceId)).toEqual(["valid-mac"]);
  });

  it("invalidates non-.atumplatform.com or non-HTTPS origins to null and status unavailable", () => {
    expect(validateAtumPeerHttpOrigin("http://mac.atumplatform.com")).toBeNull();
    expect(validateAtumPeerHttpOrigin("https://evil.example.com")).toBeNull();
    expect(validateAtumPeerHttpOrigin("https://atumplatform.com")).toBeNull();
    expect(validateAtumPeerHttpOrigin("https://user:pass@mac.atumplatform.com")).toBeNull();
    expect(validateAtumPeerHttpOrigin("https://mac.atumplatform.com/extra")).toBeNull();

    const parsed = parseAtumMobilePeersSnapshot({
      contract: "atum.work.peers/1",
      generation: 1,
      seq: 1,
      revision: "rev-1",
      observedAtMs: 1000,
      peers: [
        makePeer({
          deviceServiceId: "bad-host",
          httpBaseUrl: "https://evil.example.com",
          wsBaseUrl: "wss://evil.example.com",
          status: "ready",
        }),
      ],
    });

    expect(parsed.peers[0]).toMatchObject({
      deviceServiceId: "bad-host",
      httpBaseUrl: null,
      wsBaseUrl: null,
      status: "unavailable",
    });
  });

  it("trims and clamps displayName to 256 characters", () => {
    const longName = `  ${"A".repeat(300)}  `;
    const parsed = parseAtumMobilePeersSnapshot({
      contract: "atum.work.peers/1",
      generation: 1,
      seq: 1,
      revision: "rev-1",
      observedAtMs: 1000,
      peers: [makePeer({ displayName: longName })],
    });
    expect(parsed.peers[0]?.displayName.length).toBe(ATUM_PEER_DISPLAY_NAME_MAX_LENGTH);
  });
});

describe("R2-P1-2: assertAuthorizedPeerTarget allowlist guard", () => {
  it("allows targets matching the current snapshot and rejects unauthorized peers or origins", () => {
    const snapshot = makeSnapshot([makePeer()]);

    const authorized = assertAuthorizedPeerTarget(snapshot, {
      deviceServiceId: "dev-mac-1",
      environmentId: "env-mac-1",
      httpBaseUrl: "https://mac1.relay.atumplatform.com",
    });
    expect(authorized.deviceServiceId).toBe("dev-mac-1");
    expect(isAuthorizedPeerTarget(snapshot, { environmentId: "env-mac-1" })).toBe(true);

    // Null/empty snapshot
    expect(() => assertAuthorizedPeerTarget(null, { environmentId: "env-mac-1" })).toThrow(
      AtumUnauthorizedPeerError,
    );
    // Unknown environmentId
    expect(() => assertAuthorizedPeerTarget(snapshot, { environmentId: "env-rogue" })).toThrow(
      AtumUnauthorizedPeerError,
    );
    // Mismatched origin for an otherwise known peer
    expect(() =>
      assertAuthorizedPeerTarget(snapshot, {
        environmentId: "env-mac-1",
        httpBaseUrl: "https://other.relay.atumplatform.com",
      }),
    ).toThrow(AtumUnauthorizedPeerError);
    // Non-atumplatform origin
    expect(() =>
      assertAuthorizedPeerTarget(snapshot, {
        environmentId: "env-mac-1",
        httpBaseUrl: "https://192.168.1.50:3773",
      }),
    ).toThrow(AtumUnauthorizedPeerError);
  });
});

describe("§3.3.5 failure-class table & R2-P1-1 renewal probe", () => {
  it("classifies explicit session_expired and missing_credential for one automatic exchange", () => {
    const expired = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_expired",
      hop: "server",
    });
    expect(expired).toMatchObject({
      failureClass: "expired",
      discardCredential: true,
      automaticExchangeReason: "expired",
      runAuthenticatedProbe: false,
      persistReconnectRequired: false,
    });

    const missing = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "missing_credential",
      hop: "device",
    });
    expect(missing).toMatchObject({
      failureClass: "expired",
      discardCredential: true,
      automaticExchangeReason: "expired",
    });
  });

  it("R2-P1-1: never treats unnamed renewal rejection as expiry; requires authenticated probe first", () => {
    const unnamedRenewal = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      hop: "server",
      fromRenewal: true,
    });
    expect(unnamedRenewal).toMatchObject({
      failureClass: "renewal_unnamed_probe_required",
      discardCredential: false,
      automaticExchangeReason: null,
      runAuthenticatedProbe: true,
      persistReconnectRequired: false,
    });

    // Probe confirms session_expired -> one automatic renewal_rejected exchange
    expect(resolveRenewalProbeOutcome({ kind: "session_expired" })).toMatchObject({
      failureClass: "expired",
      discardCredential: true,
      automaticExchangeReason: "renewal_rejected",
      persistReconnectRequired: false,
    });

    // Probe confirms session_revoked -> persisted Reconnect required, ZERO auto exchange
    expect(resolveRenewalProbeOutcome({ kind: "session_revoked" })).toMatchObject({
      failureClass: "explicit_revocation",
      discardCredential: true,
      automaticExchangeReason: null,
      persistReconnectRequired: true,
      userState: "revoked_reconnect_required",
    });

    // Probe returns ambiguous (e.g. 0.1.47 unnamed 401 after offline revoke + 1h expiry) -> persisted Reconnect required, ZERO auto exchange
    expect(resolveRenewalProbeOutcome({ kind: "ambiguous", reason: "unnamed_401" })).toMatchObject({
      failureClass: "explicit_revocation",
      discardCredential: true,
      automaticExchangeReason: null,
      persistReconnectRequired: true,
      userState: "revoked_reconnect_required",
    });

    // Probe returns transient_transport -> keep credential, ZERO exchange
    expect(
      resolveRenewalProbeOutcome({ kind: "transient_transport", httpStatus: 503 }),
    ).toMatchObject({
      failureClass: "transient_transport",
      discardCredential: false,
      automaticExchangeReason: null,
      persistReconnectRequired: false,
      reportTransportCode: "tunnel_5xx",
    });
  });

  it("classifies explicit session_revoked with zero auto exchange and persisted Reconnect", () => {
    const revoked = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "session_revoked",
      hop: "server",
    });
    expect(revoked).toMatchObject({
      failureClass: "explicit_revocation",
      discardCredential: true,
      automaticExchangeReason: null,
      persistReconnectRequired: true,
      userState: "revoked_reconnect_required",
    });
  });

  it("classifies permission denial and company_host_restricted with kept credentials and zero exchanges", () => {
    const permission = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "permission",
      hop: "server",
    });
    expect(permission).toMatchObject({
      failureClass: "permission_denial",
      discardCredential: false,
      automaticExchangeReason: null,
      userState: "permission_denied",
    });

    const restricted = classifyConnectionFailure({
      errorTag: "Other",
      platformCode: "company_host_restricted",
    });
    expect(restricted).toMatchObject({
      failureClass: "permission_denial",
      discardCredential: false,
      automaticExchangeReason: null,
      userState: "restricted",
    });
  });

  it("distinguishes proof rejection replay/request_mismatch vs key/token/invalid_proof and caps at 1 retry", () => {
    for (const subreason of ["replay", "request_mismatch"] as const) {
      const first = classifyConnectionFailure({
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        failureCause: "dpop_proof_rejected",
        dpopFailureReason: subreason,
      });
      expect(first).toMatchObject({
        failureClass: "proof_rejection_retryable",
        discardCredential: false,
        automaticExchangeReason: null,
        reconcileAndRetryOnce: true,
      });
    }

    for (const subreason of ["key_mismatch", "token_mismatch", "invalid_proof"] as const) {
      const first = classifyConnectionFailure({
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        failureCause: "dpop_proof_rejected",
        dpopFailureReason: subreason,
      });
      expect(first).toMatchObject({
        failureClass: "proof_rejection_reissue",
        discardCredential: true,
        automaticExchangeReason: "credential_unusable",
      });
    }

    expect(
      classifyConnectionFailure({
        errorTag: "ConnectionBlockedError",
        blockedReason: "authentication",
        failureCause: "dpop_proof_rejected",
      }).automaticExchangeReason,
    ).toBeNull();

    const second = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "dpop_proof_rejected",
      dpopFailureReason: "key_mismatch",
      priorProofRejectionAttempts: 1,
    });
    expect(second).toMatchObject({
      failureClass: "proof_rejection_terminal",
      automaticExchangeReason: null,
      userState: "verification_failed",
      diagnosticCode: "dpop_key_mismatch",
    });
  });

  it("classifies clock_skew and transient transport with kept credentials and zero exchanges", () => {
    const skew = classifyConnectionFailure({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "clock_skew",
    });
    expect(skew).toMatchObject({
      failureClass: "clock_skew",
      discardCredential: false,
      automaticExchangeReason: null,
      userState: "clock_skew",
    });

    for (const status of [502, 503, 522, 524, 530]) {
      const transient = classifyConnectionFailure({
        errorTag: "ConnectionTransientError",
        transientReason: "endpoint-unavailable",
        httpStatus: status,
      });
      expect(transient).toMatchObject({
        failureClass: "transient_transport",
        discardCredential: false,
        automaticExchangeReason: null,
        reportTransportCode: "tunnel_5xx",
        userState: "unreachable",
      });
    }
  });
});

describe("§3.3.6 endpoint & epoch reconciliation table", () => {
  it("emits noop (0 exchanges) when saved DPoP environment matches snapshot endpoint and epoch", () => {
    const actions = reconcilePeersSnapshot({
      snapshot: makeSnapshot([makePeer()]),
      savedEnvironments: [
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
      persistedState: new Map(),
      nowMs: 1_500_000,
    });
    expect(actions).toEqual([
      {
        kind: "noop",
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
        reason: "already_current",
      },
    ]);
  });

  it("emits update_endpoint (updateBearer, 0 exchanges) when httpBaseUrl or routeEpoch changes with same enrollmentEpoch", () => {
    const actions = reconcilePeersSnapshot({
      snapshot: makeSnapshot([
        makePeer({
          httpBaseUrl: "https://mac1-new.relay.atumplatform.com",
          wsBaseUrl: "wss://mac1-new.relay.atumplatform.com",
          routeEpoch: 11,
        }),
      ]),
      savedEnvironments: [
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
      persistedState: new Map(),
      nowMs: 1_500_000,
    });
    expect(actions).toEqual([
      {
        kind: "update_endpoint",
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
        httpBaseUrl: "https://mac1-new.relay.atumplatform.com",
        enrollmentEpoch: 1,
        routeEpoch: 11,
      },
    ]);
  });

  it("emits remove_and_repair when enrollmentEpoch or environmentId changes", () => {
    const saved: ReadonlyArray<AtumSavedPeerRecord> = [
      {
        environmentId: "env-mac-1",
        deviceServiceId: "dev-mac-1",
        httpBaseUrl: "https://mac1.relay.atumplatform.com",
        enrollmentEpoch: 1,
        routeEpoch: 10,
        credentialKind: "dpop",
        enabled: true,
      },
    ];
    const actions = reconcilePeersSnapshot({
      snapshot: makeSnapshot([makePeer({ enrollmentEpoch: 2, environmentId: "env-mac-2" })]),
      savedEnvironments: saved,
      persistedState: new Map(),
      nowMs: 1_500_000,
    });
    expect(actions).toEqual([
      {
        kind: "remove_and_repair",
        deviceServiceId: "dev-mac-1",
        oldEnvironmentId: "env-mac-1",
        newEnvironmentId: "env-mac-2",
        httpBaseUrl: "https://mac1.relay.atumplatform.com",
        enrollmentEpoch: 2,
        routeEpoch: 10,
        pairImmediately: true,
      },
    ]);
  });

  it("requests /hosts refresh when routeExpiresAtMs is in the past", () => {
    const actions = reconcilePeersSnapshot({
      snapshot: makeSnapshot([makePeer({ routeExpiresAtMs: 1_000_000 })]),
      savedEnvironments: [],
      persistedState: new Map(),
      nowMs: 1_000_001,
    });
    expect(actions).toEqual([
      {
        kind: "request_hosts_refresh",
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
        reason: "route_expired",
      },
    ]);
  });

  it("marks missing Mac unavailable while keeping credentials, then prunes after 30 days", () => {
    const saved: ReadonlyArray<AtumSavedPeerRecord> = [
      {
        environmentId: "env-mac-1",
        deviceServiceId: "dev-mac-1",
        httpBaseUrl: "https://mac1.relay.atumplatform.com",
        enrollmentEpoch: 1,
        routeEpoch: 10,
        credentialKind: "dpop",
        enabled: true,
      },
    ];
    const day1 = reconcilePeersSnapshot({
      snapshot: makeSnapshot([]),
      savedEnvironments: saved,
      persistedState: new Map(),
      nowMs: 1_000_000,
    });
    expect(day1).toEqual([
      {
        kind: "mark_unavailable",
        environmentId: "env-mac-1",
        deviceServiceId: "dev-mac-1",
        missingSinceMs: 1_000_000,
        keepCredentials: true,
      },
    ]);

    const persisted = new Map<string, AtumPersistedPeerState>([
      [
        "dev-mac-1",
        {
          deviceServiceId: "dev-mac-1",
          environmentId: "env-mac-1",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          reconnectRequired: false,
          missingSinceMs: 1_000_000,
        },
      ],
    ]);
    const day31 = reconcilePeersSnapshot({
      snapshot: makeSnapshot([]),
      savedEnvironments: saved,
      persistedState: persisted,
      nowMs: 1_000_000 + ATUM_MISSING_PEER_PRUNE_MS,
    });
    expect(day31).toEqual([
      {
        kind: "prune_missing",
        environmentId: "env-mac-1",
        deviceServiceId: "dev-mac-1",
      },
    ]);
  });

  it("blocks automatic pairing when snapshot peer.reconnectRequired or tracked reconnectRequired is true", () => {
    const fromSnapshot = reconcilePeersSnapshot({
      snapshot: makeSnapshot([makePeer({ reconnectRequired: true })]),
      savedEnvironments: [],
      persistedState: new Map(),
      nowMs: 1_500_000,
    });
    expect(fromSnapshot).toEqual([
      {
        kind: "require_user_reconnect",
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
      },
    ]);

    const persisted = new Map<string, AtumPersistedPeerState>([
      [
        "dev-mac-1",
        {
          deviceServiceId: "dev-mac-1",
          environmentId: "env-mac-1",
          enrollmentEpoch: 1,
          routeEpoch: 10,
          reconnectRequired: true,
          missingSinceMs: null,
        },
      ],
    ]);
    const actions = reconcilePeersSnapshot({
      snapshot: makeSnapshot([makePeer()]),
      savedEnvironments: [],
      persistedState: persisted,
      nowMs: 1_500_000,
    });
    expect(actions).toEqual([
      {
        kind: "require_user_reconnect",
        deviceServiceId: "dev-mac-1",
        environmentId: "env-mac-1",
      },
    ]);
  });
});
