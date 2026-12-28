// Calm states for the Atum Macs screen (locked English copy only) and the T3 failure feed into the
// peer engine. No label may carry a device id, environment id or tunnel host.
import { describe, expect, it } from "vite-plus/test";

import { connectionFailureSignalOf, createConnectionFailureDeduper } from "./connectionFailureFeed";
import { ATUM_MOBILE_GRAFT_EN_COPY as copy } from "./copy";
import { presentAtumMacRow, presentAtumMacsScreen } from "./macsPresentation";
import type { AtumPeerRuntimeState } from "./peerEnvironments";
import type { AtumMobilePeer, AtumMobilePeersSnapshot } from "./peers.logic";

const peer = (overrides: Partial<AtumMobilePeer> = {}): AtumMobilePeer => ({
  deviceServiceId: "dsv_secret_id",
  displayName: "Studio Mac",
  livenessState: "online",
  reachable: true,
  status: "ready",
  reconnectRequired: false,
  environmentId: "env_secret_id",
  httpBaseUrl: "https://tunnel-xyz.atumplatform.com",
  wsBaseUrl: "wss://tunnel-xyz.atumplatform.com",
  enrollmentEpoch: 1,
  routeEpoch: 1,
  routeExpiresAtMs: 1,
  ...overrides,
});

const state = (overrides: Partial<AtumPeerRuntimeState> = {}): AtumPeerRuntimeState => ({
  deviceServiceId: "dsv_secret_id",
  environmentId: "env_secret_id",
  userState: "normal",
  reconnectRequired: false,
  diagnosticCode: null,
  ...overrides,
});

const snapshot = (peers: AtumMobilePeer[]): AtumMobilePeersSnapshot => ({
  contract: "atum.work.peers/1",
  generation: 1,
  seq: 1,
  revision: "1",
  observedAtMs: 1,
  peers,
});

function lockedStrings(): Set<string> {
  const values = new Set<string>();
  for (const value of Object.values(copy)) {
    if (typeof value === "string") values.add(value);
    else if (typeof value === "function") {
      values.add((value as (arg: string) => string)("Studio Mac"));
      values.add((value as (arg: string) => string)("01"));
    }
  }
  return values;
}

describe("Atum Macs presentation", () => {
  const cases: Array<
    [string, AtumMobilePeer, AtumPeerRuntimeState | undefined, string, string | null]
  > = [
    ["online", peer(), undefined, "online", null],
    ["reconnect required", peer(), state({ reconnectRequired: true }), "signed_out", "reconnect"],
    [
      "snapshot reconnect required",
      peer({ reconnectRequired: true }),
      undefined,
      "signed_out",
      "reconnect",
    ],
    ["verify failed", peer(), state({ userState: "dpop_required" }), "verify_failed", "reconnect"],
    ["clock skew", peer(), state({ userState: "clock_skew" }), "clock_skew", "try_again"],
    ["permission", peer(), state({ userState: "permission_denied" }), "feature_unavailable", null],
    ["restricted", peer({ status: "restricted" }), undefined, "restricted", null],
    ["needs update", peer({ status: "needs_update" }), undefined, "needs_update", "refresh"],
    [
      "asleep",
      peer({ status: "sleeping", livenessState: "sleeping" }),
      undefined,
      "asleep",
      "refresh",
    ],
    [
      "offline",
      peer({ status: "offline", livenessState: "offline" }),
      undefined,
      "offline",
      "refresh",
    ],
    ["unreachable", peer(), state({ userState: "unreachable" }), "unreachable", "try_again"],
    ["connecting", peer({ status: "connecting" }), undefined, "reconnecting", null],
    [
      "unavailable",
      peer({ status: "unavailable", reachable: false }),
      undefined,
      "unavailable",
      "refresh",
    ],
  ];

  it.each(cases)("%s", (_name, input, runtime, kind, action) => {
    const row = presentAtumMacRow(input, runtime);
    expect(row.kind).toBe(kind);
    expect(row.action).toBe(action);
    const locked = lockedStrings();
    for (const text of [row.badge, row.title, row.body, row.diagnostic, row.actionLabel]) {
      if (text === null) continue;
      expect(locked.has(text), text).toBe(true);
      expect(text).not.toMatch(/secret_id|tunnel-xyz|atumplatform/);
    }
    expect(row.displayName).toBe("Studio Mac");
  });

  it("never shows an open-ended diagnostic code", () => {
    const row = presentAtumMacRow(
      peer(),
      state({ userState: "verification_failed", diagnosticCode: "Bad Token: abc" }),
    );
    expect(row.diagnostic).toBeNull();
    expect(
      presentAtumMacRow(
        peer(),
        state({ userState: "verification_failed", diagnosticCode: "jwt_expired" }),
      ).diagnostic,
    ).toBeNull();
    expect(
      presentAtumMacRow(
        peer(),
        state({ userState: "verification_failed", diagnosticCode: "dpop_unknown" }),
      ).diagnostic,
    ).toBe(copy.diagnosticCode("03"));
  });

  it.each([
    "dsv_secret_id",
    "env_secret_id",
    "tunnel-xyz.atumplatform.com",
    "92419da4-28ee-47e6-b3f3-ad12409feafe",
  ])("redacts machine identifiers (%s)", (displayName) => {
    const row = presentAtumMacRow(peer({ displayName, status: "offline" }), undefined);
    expect(row.displayName).toBe(copy.yourMacs);
    expect(row.title).not.toContain(displayName);
  });

  it("falls back to a locked word for an empty display name", () => {
    expect(presentAtumMacRow(peer({ displayName: "  " }), undefined).displayName).toBe(
      copy.yourMacs,
    );
  });

  it("shows the no-Mac and phone-offline notices", () => {
    expect(
      presentAtumMacsScreen({ snapshot: snapshot([]), peerStates: new Map() }).notice,
    ).toMatchObject({
      title: copy.noMacTitle,
      action: "refresh",
    });
    expect(
      presentAtumMacsScreen({
        snapshot: snapshot([peer()]),
        peerStates: new Map(),
        phoneOffline: true,
      }).notice,
    ).toMatchObject({ title: copy.phoneOfflineTitle, action: "try_again" });
    const model = presentAtumMacsScreen({ snapshot: snapshot([peer()]), peerStates: new Map() });
    expect(model.notice).toBeNull();
    expect(model.sectionTitle).toBe(copy.yourMacs);
  });
});

describe("connection failure feed", () => {
  const blocked = (reason: string) => ({
    phase: "blocked",
    generation: 1,
    attempt: 2,
    lastFailure: {
      _tag: "ConnectionBlockedError",
      reason,
      failureCause: "token_expired",
      httpStatus: 401,
      hop: "server",
    },
  });

  it("translates blocked and transient failures, nothing else", () => {
    expect(connectionFailureSignalOf(blocked("authentication"))).toEqual({
      errorTag: "ConnectionBlockedError",
      blockedReason: "authentication",
      failureCause: "token_expired",
      httpStatus: 401,
      hop: "server",
    });
    expect(connectionFailureSignalOf(blocked("mystery"))).toBeNull();
    expect(
      connectionFailureSignalOf({ ...blocked("authentication"), phase: "connected" }),
    ).toBeNull();
    expect(
      connectionFailureSignalOf({ ...blocked("authentication"), lastFailure: null }),
    ).toBeNull();
    for (const reason of ["approval-pending", "session-pending"])
      expect(
        connectionFailureSignalOf({
          phase: "backoff",
          generation: 1,
          attempt: 1,
          lastFailure: { _tag: "ConnectionTransientError", reason },
        }),
      ).toBeNull();
    expect(
      connectionFailureSignalOf({
        phase: "backoff",
        generation: 1,
        attempt: 1,
        lastFailure: { _tag: "ConnectionTransientError", reason: "network", hop: "nowhere" },
      }),
    ).toEqual({ errorTag: "ConnectionTransientError", transientReason: "network" });
  });

  it("reports each failed attempt once per environment", () => {
    const dedupe = createConnectionFailureDeduper();
    const failure = blocked("authentication");
    expect(dedupe.shouldReport("env_a", failure)).toBe(true);
    expect(dedupe.shouldReport("env_a", failure)).toBe(false);
    expect(dedupe.shouldReport("env_b", failure)).toBe(true);
    expect(dedupe.shouldReport("env_a", { ...failure, attempt: 3 })).toBe(true);
    dedupe.forget("env_a");
    expect(dedupe.shouldReport("env_a", { ...failure, attempt: 3 })).toBe(true);
  });
});
