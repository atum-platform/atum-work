// Wire parity with AtumMobile `WorkPeerBridge.swift` (P1-D2). The fixtures are exactly what the
// Swift encoders emit: optionals as required keys with explicit JSON null, `revision` as a String,
// failures as `{ ok: false, code }`. The closed vocabularies are mirrored as of 2026-12-22; a
// change on either side must update both this file and docs/atum/mobile-graft.md "Wire".
import { describe, expect, it } from "vite-plus/test";

import { createAtumHostBridge, type BrownfieldMessagingTransport } from "./hostBridge";
import {
  ATUM_CREDENTIAL_FAILURE_CODES,
  ATUM_CREDENTIAL_ISSUE_REASONS,
  ATUM_PEER_LIVENESS_STATES,
  ATUM_PEER_STATUSES,
  parseAtumMobilePeersSnapshot,
} from "./peers.logic";

// WorkPeerBridge.Status, WorkMobileSyncLivenessState, WorkPeerBridge.Code, WorkPeerBridge.Reason.
const SWIFT_STATUS = [
  "ready",
  "connecting",
  "sleeping",
  "offline",
  "restricted",
  "unavailable",
  "needs_update",
];
const SWIFT_LIVENESS = ["online", "sleeping", "offline", "unknown"];
const SWIFT_CODES = [
  "offline",
  "unreachable",
  "restricted",
  "denied",
  "unavailable",
  "needs_update",
  "rate_limited",
  "budget_exhausted",
  "stale_generation",
];
const SWIFT_REASONS = [
  "first_pair",
  "expired",
  "renewal_rejected",
  "credential_unusable",
  "user_reconnect",
];

/** `JSONEncoder().encode(WorkPeerBridge.Snapshot)`: one ready Mac and one Mac with no route. */
const SWIFT_SNAPSHOT = JSON.parse(
  '{"contract":"atum.work.peers/1","generation":3,"seq":7,"revision":"1734850000123","observedAtMs":1734850000456,' +
    '"peers":[{"deviceServiceId":"dsv_a","displayName":"Studio Mac","livenessState":"online","reachable":true,' +
    '"status":"ready","reconnectRequired":false,"environmentId":"env_a","httpBaseUrl":"https://mac-a.atumplatform.com","wsBaseUrl":"wss://mac-a.atumplatform.com",' +
    '"enrollmentEpoch":4,"routeEpoch":9,"routeExpiresAtMs":1734853600000},' +
    '{"deviceServiceId":"dsv_b","displayName":"Home Mac","livenessState":"sleeping","reachable":false,' +
    '"status":"sleeping","reconnectRequired":true,"environmentId":null,"httpBaseUrl":null,"wsBaseUrl":null,' +
    '"enrollmentEpoch":1,"routeEpoch":null,"routeExpiresAtMs":null}]}',
) as unknown;

function fakeTransport() {
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Set<(message: unknown) => void>();
  const transport: BrownfieldMessagingTransport = {
    sendMessage: (message) => {
      sent.push(message);
    },
    addMessageListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  return { transport, sent, emit: (message: unknown) => listeners.forEach((l) => l(message)) };
}

describe("wire parity with WorkPeerBridge.swift", () => {
  it("shares the closed vocabularies (JS may only be a superset where Swift never sends)", () => {
    expect([...ATUM_PEER_STATUSES].toSorted()).toEqual(SWIFT_STATUS.toSorted());
    for (const value of SWIFT_LIVENESS) expect(ATUM_PEER_LIVENESS_STATES).toContain(value);
    expect([...ATUM_CREDENTIAL_FAILURE_CODES].toSorted()).toEqual(SWIFT_CODES.toSorted());
    expect([...ATUM_CREDENTIAL_ISSUE_REASONS].toSorted()).toEqual(SWIFT_REASONS.toSorted());
  });

  it("parses the Swift snapshot encoding, explicit nulls and string revision included", () => {
    const snapshot = parseAtumMobilePeersSnapshot(SWIFT_SNAPSHOT);
    expect(snapshot).toMatchObject({ generation: 3, seq: 7, revision: "1734850000123" });
    expect(snapshot.peers.map((peer) => peer.deviceServiceId)).toEqual(["dsv_a", "dsv_b"]);
    expect(snapshot.peers[0]).toMatchObject({
      displayName: "Studio Mac",
      reconnectRequired: false,
      httpBaseUrl: "https://mac-a.atumplatform.com",
      wsBaseUrl: "wss://mac-a.atumplatform.com",
      routeEpoch: 9,
    });
    expect(snapshot.peers[1]).toMatchObject({
      reconnectRequired: true,
      environmentId: null,
      httpBaseUrl: null,
      routeEpoch: null,
      routeExpiresAtMs: null,
    });
  });

  it("sends validated probeOutcome directly on peers.issueCredential with no reverse peers.probe RPC", async () => {
    const fake = fakeTransport();
    const bridge = createAtumHostBridge({ transport: fake.transport, initialGeneration: 3 });
    const target = { deviceServiceId: "dsv_a", environmentId: "env_a" };
    const issue = bridge.issueCredential({
      ...target,
      reason: "renewal_rejected",
      probeOutcome: { kind: "session_expired", eventId: 1234 },
    });
    const request = fake.sent[0]!;
    expect(request).toMatchObject({
      op: "peers.issueCredential",
      generation: 3,
      deviceServiceId: "dsv_a",
      environmentId: "env_a",
      reason: "renewal_rejected",
      probeOutcome: { kind: "session_expired", eventId: 1234 },
    });
    fake.emit({ replyTo: request.id, generation: 3, payload: { ok: false, code: "denied" } });
    await expect(issue).resolves.toEqual({ ok: false, code: "denied" });
    bridge.dispose();
  });

  it("retires the outgoing generation synchronously even without a generation bump", async () => {
    const fake = fakeTransport();
    const bridge = createAtumHostBridge({ transport: fake.transport, initialGeneration: 3 });
    const target = { deviceServiceId: "dsv_a", environmentId: "env_a" };
    const result = bridge.issueCredential({ ...target, reason: "first_pair" });
    fake.emit({ op: "account.teardown", id: "td", generation: 3 });
    bridge.reportReconnectRequired(target);
    await expect(result).resolves.toEqual({ ok: false, code: "stale_generation" });
    await expect(bridge.getPeers()).rejects.toMatchObject({ code: "disposed" });
    expect(fake.sent.map((value) => value.op)).toEqual([
      "peers.issueCredential",
      "account.teardown.ack",
    ]);
  });

  it("round-trips peers.get(forceRefresh), Issued, Failure, and peers.requireReconnect", async () => {
    const fake = fakeTransport();
    const bridge = createAtumHostBridge({ transport: fake.transport, initialGeneration: 3 });

    const refresh = bridge.getPeers({ forceRefresh: true });
    expect(fake.sent.at(-1)).toMatchObject({
      op: "peers.get",
      generation: 3,
      forceRefresh: true,
    });
    fake.emit({ replyTo: fake.sent.at(-1)!.id, generation: 3, payload: SWIFT_SNAPSHOT });
    await expect(refresh).resolves.toMatchObject({ generation: 3, seq: 7 });

    const issued = bridge.issueCredential({
      deviceServiceId: "dsv_a",
      environmentId: "env_a",
      reason: "user_reconnect",
    });
    const request = fake.sent.at(-1)!;
    expect(Object.keys(request).toSorted()).toEqual(
      ["deviceServiceId", "environmentId", "generation", "id", "op", "reason"].toSorted(),
    );
    fake.emit({
      replyTo: request.id,
      generation: 3,
      payload: JSON.parse(
        '{"ok":true,"credential":{"bootstrapToken":"SYNTH_TOKEN","expiresAtMs":1734850120000,"environmentId":"env_a",' +
          '"httpBaseUrl":"https://mac-a.atumplatform.com","deviceServiceId":"dsv_a","enrollmentEpoch":4,"routeEpoch":9}}',
      ),
    });
    await expect(issued).resolves.toMatchObject({ ok: true, credential: { routeEpoch: 9 } });

    for (const code of SWIFT_CODES) {
      const failed = bridge.issueCredential({
        deviceServiceId: "dsv_a",
        environmentId: "env_a",
        reason: "expired",
      });
      fake.emit({ replyTo: fake.sent.at(-1)!.id, generation: 3, payload: { ok: false, code } });
      await expect(failed).resolves.toEqual({ ok: false, code });
    }

    bridge.reportReconnectRequired({ deviceServiceId: "dsv_a", environmentId: "env_a" });
    expect(fake.sent.at(-1)).toEqual({
      op: "peers.requireReconnect",
      generation: 3,
      deviceServiceId: "dsv_a",
      environmentId: "env_a",
    });
    const count = fake.sent.length;
    bridge.reportReconnectRequired({ deviceServiceId: "", environmentId: "env_a" });
    expect(fake.sent.length).toBe(count);
    bridge.dispose();
  });
});
