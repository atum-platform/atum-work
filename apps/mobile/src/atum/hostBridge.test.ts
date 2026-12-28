import { describe, expect, it, vi } from "vite-plus/test";

import {
  AtumHostBridgeError,
  type BrownfieldMessagingTransport,
  createAtumHostBridge,
} from "./hostBridge";

function createFakeTransport() {
  const sent: Array<Record<string, unknown>> = [];
  const listeners = new Set<(message: unknown) => void>();
  const sentWaiters: Array<{
    readonly predicate: (msg: Record<string, unknown>) => boolean;
    readonly resolve: (msg: Record<string, unknown>) => void;
  }> = [];
  const transport: BrownfieldMessagingTransport = {
    sendMessage: (message) => {
      sent.push(message);
      for (let i = sentWaiters.length - 1; i >= 0; i -= 1) {
        const waiter = sentWaiters[i];
        if (waiter !== undefined && waiter.predicate(message)) {
          sentWaiters.splice(i, 1);
          waiter.resolve(message);
        }
      }
    },
    addMessageListener: (listener) => {
      listeners.add(listener);
      return () => listeners.delete(listener);
    },
  };
  const emit = (message: unknown) => {
    for (const listener of listeners) {
      listener(message);
    }
  };
  const waitForSent = (predicate: (msg: Record<string, unknown>) => boolean) => {
    const existing = sent.find(predicate);
    if (existing !== undefined) return Promise.resolve(existing);
    return new Promise<Record<string, unknown>>((resolve) => {
      sentWaiters.push({ predicate, resolve });
    });
  };
  return { transport, sent, emit, waitForSent };
}

function rawValidSnapshot(overrides: Record<string, unknown> = {}) {
  return {
    contract: "atum.work.peers/1",
    generation: 2,
    seq: 1,
    revision: "rev-01",
    observedAtMs: 1_700_000_000_000,
    peers: [
      {
        deviceServiceId: "dev-1",
        displayName: "Work Mac",
        livenessState: "online",
        reachable: true,
        status: "ready",
        reconnectRequired: false,
        environmentId: "env-1",
        httpBaseUrl: "https://mac1.atumplatform.com",
        wsBaseUrl: "wss://mac1.atumplatform.com",
        enrollmentEpoch: 1,
        routeEpoch: 2,
        routeExpiresAtMs: 1_700_003_600_000,
      },
    ],
    ...overrides,
  };
}

describe("hostBridge", () => {
  it("tags requests with generation, validates peers.get DTO, and enforces monotonic seq on pushed snapshots", async () => {
    const fake = createFakeTransport();
    const bridge = createAtumHostBridge({
      transport: fake.transport,
      initialGeneration: 2,
    });

    const pushed: number[] = [];
    bridge.subscribePeers((snap) => pushed.push(snap.seq));

    const pending = bridge.getPeers();
    expect(fake.sent).toHaveLength(1);
    expect(fake.sent[0]).toMatchObject({ op: "peers.get", generation: 2 });
    const reqId = fake.sent[0]!.id as string;

    fake.emit({
      replyTo: reqId,
      generation: 2,
      payload: rawValidSnapshot({ seq: 5 }),
    });
    const result = await pending;
    expect(result.seq).toBe(5);
    expect(result.revision).toBe("rev-01");

    // Stale seq <= 5 is dropped
    fake.emit(rawValidSnapshot({ seq: 5 }));
    fake.emit(rawValidSnapshot({ seq: 4 }));
    // Foreign generation is dropped
    fake.emit(rawValidSnapshot({ generation: 1, seq: 99 }));
    fake.emit(rawValidSnapshot({ generation: 3, seq: 99 }));
    // Newer seq in current generation is delivered
    fake.emit(rawValidSnapshot({ seq: 6 }));

    expect(pushed).toEqual([6]);
    const forced = bridge.getPeers({ forceRefresh: true });
    expect(fake.sent.at(-1)).toMatchObject({ op: "peers.get", generation: 2, forceRefresh: true });
    const forcedId = fake.sent.at(-1)!.id;
    fake.emit({ replyTo: forcedId, generation: 2, payload: rawValidSnapshot({ seq: 7 }) });
    expect((await forced).seq).toBe(7);

    const late = bridge.getPeers();
    const replyTo = fake.sent.at(-1)!.id;
    fake.emit({ replyTo, payload: rawValidSnapshot({ seq: 99 }) });
    fake.emit({ replyTo, generation: 2, payload: rawValidSnapshot({ seq: 4 }) });
    expect((await late).seq).toBe(7);
    bridge.dispose();
  });

  it("maps issueCredential replies strictly and collapses unknown/raw native errors to closed codes", async () => {
    const fake = createFakeTransport();
    const bridge = createAtumHostBridge({
      transport: fake.transport,
      initialGeneration: 4,
    });

    // Success case with synthetic secret
    const successPromise = bridge.issueCredential({
      deviceServiceId: "dev-1",
      environmentId: "env-1",
      reason: "first_pair",
    });
    const req1 = fake.sent[0]!;
    expect(req1).toMatchObject({
      op: "peers.issueCredential",
      generation: 4,
      deviceServiceId: "dev-1",
      environmentId: "env-1",
      reason: "first_pair",
    });
    fake.emit({
      replyTo: req1.id,
      generation: 4,
      payload: {
        ok: true,
        credential: {
          bootstrapToken: "SYNTH_BOOTSTRAP_TEST_SECRET",
          expiresAtMs: 1_700_000_120_000,
          environmentId: "env-1",
          httpBaseUrl: "https://mac1.atumplatform.com",
          deviceServiceId: "dev-1",
          enrollmentEpoch: 1,
          routeEpoch: 2,
        },
      },
    });
    const reply1 = await successPromise;
    expect(reply1).toEqual({
      ok: true,
      credential: {
        bootstrapToken: "SYNTH_BOOTSTRAP_TEST_SECRET",
        expiresAtMs: 1_700_000_120_000,
        environmentId: "env-1",
        httpBaseUrl: "https://mac1.atumplatform.com",
        deviceServiceId: "dev-1",
        enrollmentEpoch: 1,
        routeEpoch: 2,
      },
    });

    // Raw error leakage attempt is collapsed to closed code `unavailable`
    const failPromise = bridge.issueCredential({
      deviceServiceId: "dev-1",
      environmentId: "env-1",
      reason: "expired",
      probeOutcome: { kind: "session_expired", eventId: 42 },
    });
    const req2 = fake.sent[1]!;
    expect(req2).toMatchObject({
      probeOutcome: { kind: "session_expired", eventId: 42 },
    });
    fake.emit({
      replyTo: req2.id,
      generation: 4,
      payload: {
        ok: false,
        code: "SYNTH_RAW_ERROR_HTTP_500_HEADER_LEAK",
        rawError: "SYNTH_MAS_BEARER_SECRET",
      },
    });
    const reply2 = await failPromise;
    expect(reply2).toEqual({ ok: false, code: "unavailable" });
    expect(JSON.stringify(reply2)).not.toContain("SYNTH_RAW_ERROR");
    expect(JSON.stringify(reply2)).not.toContain("SYNTH_MAS_BEARER");

    // Invalid probeOutcome eventId is rejected locally without touching native
    expect(
      await bridge.issueCredential({
        deviceServiceId: "dev-1",
        environmentId: "env-1",
        reason: "expired",
        probeOutcome: { kind: "session_expired", eventId: -1 },
      }),
    ).toEqual({ ok: false, code: "unavailable" });

    // Non-.atumplatform.com origin in credential reply is rejected
    const badOriginPromise = bridge.issueCredential({
      deviceServiceId: "dev-1",
      environmentId: "env-1",
      reason: "first_pair",
    });
    const req3 = fake.sent[2]!;
    fake.emit({
      replyTo: req3.id,
      generation: 4,
      payload: {
        ok: true,
        credential: {
          bootstrapToken: "SYNTH_BOOTSTRAP_TEST_SECRET",
          expiresAtMs: 1_700_000_120_000,
          environmentId: "env-1",
          httpBaseUrl: "https://evil.example.com",
          deviceServiceId: "dev-1",
          enrollmentEpoch: 1,
          routeEpoch: 2,
        },
      },
    });
    expect(await badOriginPromise).toEqual({ ok: false, code: "unavailable" });

    bridge.dispose();
  });

  it("handles account.teardown by bumping generation, rejecting pending requests, and sending bounded ack", async () => {
    const fake = createFakeTransport();
    const bridge = createAtumHostBridge({
      transport: fake.transport,
      initialGeneration: 7,
      teardownTimeoutMs: 100,
    });

    const teardownSpy = vi.fn(async () => {});
    bridge.onAccountTeardown(teardownSpy);

    const pendingPeers = bridge.getPeers();
    const ackPromise = fake.waitForSent((msg) => msg.op === "account.teardown.ack");
    fake.emit({ id: "td-1", op: "account.teardown", generation: 8 });

    await expect(pendingPeers).rejects.toMatchObject({
      _tag: "AtumHostBridgeError",
      code: "stale_generation",
    } satisfies Partial<AtumHostBridgeError>);

    const ack = await ackPromise;
    expect(teardownSpy).toHaveBeenCalledWith({ generation: 8 });
    expect(bridge.getGeneration()).toBe(8);
    expect(ack).toEqual({
      id: "td-1",
      op: "account.teardown.ack",
      generation: 8,
      ok: true,
    });

    bridge.dispose();
  });

  it("reports transport.failed with closed codes", () => {
    const fake = createFakeTransport();
    const bridge = createAtumHostBridge({
      transport: fake.transport,
      initialGeneration: 1,
    });

    bridge.reportTransportFailed({ environmentId: "env-1", code: "tunnel_5xx" });
    expect(fake.sent[0]).toEqual({
      op: "transport.failed",
      generation: 1,
      environmentId: "env-1",
      code: "tunnel_5xx",
    });

    bridge.reportTransportFailed({ environmentId: "env-1", code: "SYNTH_RAW_ERROR" as never });
    expect(fake.sent[1]?.code).toBe("unreachable");
    bridge.dispose();
  });
});
