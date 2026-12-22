import { expect, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter } from "effect/http";
import { describe } from "vite-plus/test";

import { makeDesktopPeerConnector, type DesktopPeerConnector } from "./connector.ts";
import {
  makeDesktopPeerRevokeRoute,
  makeDesktopPeerRoute,
  type DesktopPeerExchangeDeps,
} from "./exchange.ts";
import {
  DESKTOP_PEER_EXCHANGE_PATH,
  DESKTOP_PEER_LIMITS,
  DESKTOP_PEER_REVOKE_PATH,
  type DesktopPeerAdmission,
  type DesktopPeerBinding,
  type DesktopPeerRevocation,
  type DesktopPeerVerifyOutcome,
  interpretDesktopPeerCheckAnswer,
  interpretDesktopPeerVerifyAnswer,
  makeDesktopPeerLimiter,
  parseDesktopPeerRevocation,
  revocationEnds,
  isDesktopPeerEnvEnabled,
} from "./protocol.ts";

const TARGET_ENVIRONMENT_ID = "5b0c7e6e-9f43-4a55-8a1f-2f6d0c1b7a01";
const NOW_MS = 1_800_000_000_000;

const BINDING: DesktopPeerBinding = {
  assertionId: "assertion-1",
  owner: "0d9f3f1c-1111-4c1e-9d10-000000000001",
  callerKind: "desktop",
  callerId: "0d9f3f1c-2222-4c1e-9d10-000000000002",
  callerEnrollmentEpoch: 4,
  targetDeviceId: "0d9f3f1c-3333-4c1e-9d10-000000000003",
  targetEnrollmentEpoch: 7,
  targetRouteEpoch: 9,
  targetEnvironmentId: TARGET_ENVIRONMENT_ID,
  expiresAt: NOW_MS + 60_000,
};

const { callerId, ...sharedFields } = BINDING;
/** What Desktop answers `/desktop-peer/verify` with, as JSON fields. */
const DESKTOP_ANSWER = {
  ok: true,
  callerDeviceServiceId: callerId,
  ...sharedFields,
  callerDeviceId: callerId,
};
const MOBILE_ANSWER = {
  ...DESKTOP_ANSWER,
  callerKind: "mobile",
  callerDeviceId: undefined,
  callerId: "phone.installation:1",
  callerEnrollmentEpoch: 0,
  mobileSessionRef: "mobile-session-1",
};
const interpret = (status: number, body: unknown) =>
  interpretDesktopPeerVerifyAnswer(status, body, {
    environmentId: TARGET_ENVIRONMENT_ID,
    nowMs: NOW_MS,
  });
const TUNNEL_URL = `https://peer-target.example.test${DESKTOP_PEER_EXCHANGE_PATH}`;

function fakeConnector(
  answer: DesktopPeerVerifyOutcome,
  admission: DesktopPeerAdmission = { status: "current" },
) {
  const calls: Array<{ assertion: string; environmentId: string }> = [];
  const connector: DesktopPeerConnector = {
    verify: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return answer;
      }),
    check: () => Effect.succeed(admission),
  };
  return { connector, calls };
}

function deps(overrides: Partial<DesktopPeerExchangeDeps> = {}): DesktopPeerExchangeDeps {
  return {
    enabled: true,
    connector: fakeConnector({ ok: true, binding: BINDING }).connector,
    environmentId: Effect.succeed(TARGET_ENVIRONMENT_ID),
    mintBootstrap: () => Effect.succeedSome({ credential: "minted-one-time", expiresAtMs: 1_234 }),
    ...overrides,
  };
}

const serve = (routeDeps: DesktopPeerExchangeDeps) => serveRoute(makeDesktopPeerRoute(routeDeps));

const serveRoute = (route: ReturnType<typeof makeDesktopPeerRoute>) =>
  Effect.acquireRelease(
    Effect.sync(() => HttpRouter.toWebHandler(route, { disableLogger: true })),
    ({ dispose }) => Effect.promise(() => dispose()),
  ).pipe(
    Effect.map(
      ({ handler }) =>
        (init: RequestInit & { readonly url?: string }) =>
          Effect.promise(async () => {
            const response = await handler(new Request(init.url ?? TUNNEL_URL, init));
            const text = await response.text();
            return {
              status: response.status,
              cacheControl: response.headers.get("cache-control"),
              body: text.length > 0 ? (JSON.parse(text) as Record<string, unknown>) : null,
            };
          }),
    ),
  );

const postJson = (body: string, headers: Record<string, string> = {}): RequestInit => ({
  method: "POST",
  headers: {
    "content-type": "application/json",
    // The managed tunnel forwards these; the route must not depend on a loopback caller.
    "cf-connecting-ip": "203.0.113.9",
    "cf-ray": "8f00000000000000-SIN",
    ...headers,
  },
  body,
});

describe("desktop peer protocol", () => {
  it("is enabled only by ATUM_WORK_DESKTOP_PEER_ENABLED=1", () => {
    expect(isDesktopPeerEnvEnabled({})).toBe(false);
    expect(isDesktopPeerEnvEnabled({ ATUM_WORK_DESKTOP_PEER_ENABLED: "true" })).toBe(false);
    expect(isDesktopPeerEnvEnabled({ ATUM_WORK_DESKTOP_PEER_ENABLED: "0" })).toBe(false);
    expect(isDesktopPeerEnvEnabled({ ATUM_WORK_DESKTOP_PEER_ENABLED: "1" })).toBe(true);
  });

  it("accepts a full binding for this environment and keeps a 403 a 403", () => {
    expect(interpret(200, DESKTOP_ANSWER)).toEqual({ ok: true, binding: BINDING });
    expect(interpret(200, { ok: false })).toEqual({ ok: false, status: 401 });
    expect(interpret(200, { ...DESKTOP_ANSWER, ok: "true" })).toEqual({ ok: false, status: 401 });
    expect(interpret(403, DESKTOP_ANSWER)).toEqual({ ok: false, status: 403 });
    expect(interpret(404, null)).toEqual({ ok: false, status: 503 });
    expect(interpret(500, null)).toEqual({ ok: false, status: 503 });
  });

  it("refuses an older Desktop that approves without a binding", () => {
    expect(interpret(200, { ok: true, callerDeviceServiceId: "caller-air" })).toEqual({
      ok: false,
      status: 503,
    });
  });

  it.each([
    ["another environment", { targetEnvironmentId: "5b0c7e6e-9f43-4a55-8a1f-2f6d0c1b7a02" }],
    ["an expired assertion", { expiresAt: NOW_MS }],
    ["an assertion that lives too long", { expiresAt: NOW_MS + 60 * 60_000 }],
    ["a caller that is the target", { callerDeviceId: BINDING.targetDeviceId }],
    ["disagreeing caller ids", { callerId: "0d9f3f1c-2222-4c1e-9d10-000000000009" }],
    ["a Mac without an enrollment epoch", { callerEnrollmentEpoch: 0 }],
    ["a Mac with a mobile session", { mobileSessionRef: "mobile-session-1" }],
    ["a missing route epoch", { targetRouteEpoch: undefined }],
    ["a malformed owner", { owner: "me" }],
    ["a malformed assertion id", { assertionId: "bad id\n" }],
  ])("refuses %s", (_name, change) => {
    expect(interpret(200, { ...DESKTOP_ANSWER, ...change })).toEqual({ ok: false, status: 401 });
  });

  it("keeps a phone apart from an enrolled Mac: epoch 0 and its own session", () => {
    const mobile = interpret(200, MOBILE_ANSWER);
    expect(mobile).toMatchObject({
      ok: true,
      binding: {
        callerKind: "mobile",
        callerId: "phone.installation:1",
        callerEnrollmentEpoch: 0,
        mobileSessionRef: "mobile-session-1",
      },
    });
    const refused = { ok: false, status: 401 };
    expect(interpret(200, { ...MOBILE_ANSWER, callerEnrollmentEpoch: 3 })).toEqual(refused);
    expect(interpret(200, { ...MOBILE_ANSWER, mobileSessionRef: undefined })).toEqual(refused);
  });

  it("reads a check: only a matching current answer admits, only a named reason removes", () => {
    const check = (status: number, body: unknown) =>
      interpretDesktopPeerCheckAnswer(status, body, "a-1");
    const current = { ok: true, status: "current", assertionId: "a-1" };
    const revoked = { ok: false, status: "revoked", assertionId: "a-1", reason: "epoch_changed" };
    expect(check(200, current)).toEqual({ status: "current" });
    expect(check(200, revoked)).toEqual({ status: "revoked", reason: "epoch_changed" });
    expect(check(200, { ...revoked, status: "denied" })).toEqual({ status: "denied" });
    expect(check(403, null)).toEqual({ status: "denied" });
    for (const [status, body] of [
      [200, { ...current, assertionId: "a-2" }],
      [200, { ...revoked, assertionId: "a-2" }],
      [200, { ...revoked, reason: "because" }],
      [200, { ok: true, assertionId: "a-1" }],
      [200, null],
      [401, current],
      [404, null],
      [500, revoked],
    ] as const) {
      expect(check(status, body)).toEqual({ status: "unavailable" });
    }
  });
});

describe("desktop peer connector", () => {
  it("is absent without a loopback URL and a token", () => {
    expect(makeDesktopPeerConnector({ connectorUrl: undefined, connectorToken: "t" })).toBeNull();
    expect(
      makeDesktopPeerConnector({ connectorUrl: "http://127.0.0.1:4123", connectorToken: "" }),
    ).toBeNull();
    expect(
      makeDesktopPeerConnector({ connectorUrl: "https://example.test", connectorToken: "t" }),
    ).toBeNull();
  });

  it.effect("posts the assertion and environment id to /desktop-peer/verify with the bearer", () =>
    Effect.gen(function* () {
      const seen: Array<{ url: string; init: RequestInit | undefined }> = [];
      const connector = makeDesktopPeerConnector({
        connectorUrl: "http://127.0.0.1:4123/ask",
        connectorToken: "connector-token",
        fetch: (async (url: string | URL | Request, init?: RequestInit) => {
          seen.push({ url: String(url), init });
          return new Response(
            JSON.stringify(
              String(url).endsWith("/check")
                ? { ok: true, status: "current", assertionId: BINDING.assertionId }
                : DESKTOP_ANSWER,
            ),
            { status: 200 },
          );
        }) as typeof globalThis.fetch,
      });
      expect(connector).not.toBeNull();
      yield* TestClock.setTime(NOW_MS);
      const outcome = yield* connector!.verify({
        assertion: "signed.jwt.value",
        environmentId: TARGET_ENVIRONMENT_ID,
      });
      expect(outcome).toEqual({ ok: true, binding: BINDING });
      expect(seen[0]?.url).toBe("http://127.0.0.1:4123/desktop-peer/verify");
      expect(seen[0]?.init?.method).toBe("POST");
      expect(seen[0]?.init?.headers).toEqual({
        authorization: "Bearer connector-token",
        "content-type": "application/json",
      });
      expect(JSON.parse(String(seen[0]?.init?.body))).toEqual({
        assertion: "signed.jwt.value",
        environmentId: TARGET_ENVIRONMENT_ID,
      });

      expect(yield* connector!.check({ action: "http", binding: BINDING })).toEqual({
        status: "current",
      });
      expect(seen[1]?.url).toBe("http://127.0.0.1:4123/desktop-peer/check");
      expect(JSON.parse(String(seen[1]?.init?.body))).toEqual({
        version: 1,
        action: "http",
        binding: BINDING,
      });
    }),
  );

  it.effect("fails closed: 403 stays 403, other refusals 401, transport errors 503", () =>
    Effect.gen(function* () {
      const answering = (status: number, body: unknown) =>
        makeDesktopPeerConnector({
          connectorUrl: "http://127.0.0.1:4123",
          connectorToken: "connector-token",
          fetch: (async () =>
            new Response(JSON.stringify(body), { status })) as unknown as typeof fetch,
        })!;
      const input = { assertion: "a", environmentId: TARGET_ENVIRONMENT_ID };
      expect(yield* answering(403, { ok: false }).verify(input)).toEqual({
        ok: false,
        status: 403,
      });
      expect(yield* answering(401, { ok: false }).verify(input)).toEqual({
        ok: false,
        status: 401,
      });
      expect(yield* answering(200, { ok: false }).verify(input)).toEqual({
        ok: false,
        status: 401,
      });
      const unreachable = makeDesktopPeerConnector({
        connectorUrl: "http://127.0.0.1:4123",
        connectorToken: "connector-token",
        fetch: (async () => {
          throw new TypeError("connect ECONNREFUSED");
        }) as unknown as typeof fetch,
      })!;
      expect(yield* unreachable.verify(input)).toEqual({ ok: false, status: 503 });
      expect(yield* unreachable.check({ action: "http", binding: BINDING })).toEqual({
        status: "unavailable",
      });
    }),
  );
});

describe("POST /api/atum/desktop-peer/exchange", () => {
  it.effect("answers 404 while the env gate is off", () =>
    Effect.gen(function* () {
      const post = yield* serve(deps({ enabled: false }));
      const response = yield* post(postJson(JSON.stringify({ assertion: "a" })));
      expect(response.status).toBe(404);
    }),
  );

  it("shares a bounded rolling budget across IPs and frees only expired slots", () => {
    const admit = makeDesktopPeerLimiter();
    const { requestsTotal, windowMs } = DESKTOP_PEER_LIMITS;
    for (let i = 0; i < requestsTotal; i++) expect(admit(String(i), i)).toBe(true);
    expect(admit("next", windowMs - 1)).toBe(false);
    expect(admit("next", windowMs)).toBe(true);
    expect(admit("another", windowMs)).toBe(false);
  });

  it.effect("rate limits before verification and never caches a refusal", () =>
    Effect.gen(function* () {
      const { connector, calls } = fakeConnector({ ok: false, status: 401 });
      const post = yield* serve(deps({ connector }));
      for (let i = 0; i < DESKTOP_PEER_LIMITS.requestsPerIp; i++) {
        expect((yield* post(postJson('{"assertion":"a"}'))).status).toBe(401);
      }
      const response = yield* post(postJson('{"assertion":"a"}'));
      expect(response.status).toBe(429);
      expect(response.body).toEqual({ error: "rate_limited" });
      expect(response.cacheControl).toBe("no-store");
      expect(calls).toHaveLength(DESKTOP_PEER_LIMITS.requestsPerIp);
    }),
  );

  it.effect("answers 503 without a connector", () =>
    Effect.gen(function* () {
      const post = yield* serve(deps({ connector: null }));
      const response = yield* post(postJson(JSON.stringify({ assertion: "a" })));
      expect(response.status).toBe(503);
      expect(response.cacheControl).toBe("no-store");
    }),
  );

  it.effect(
    "rejects bad JSON, a wrong content type, a missing assertion and an oversized body",
    () =>
      Effect.gen(function* () {
        const { connector, calls } = fakeConnector({ ok: true, binding: BINDING });
        const post = yield* serve(deps({ connector }));
        expect((yield* post(postJson("{not json"))).status).toBe(400);
        expect((yield* post(postJson(JSON.stringify({})))).status).toBe(400);
        expect((yield* post(postJson(JSON.stringify({ assertion: 7 })))).status).toBe(400);
        expect(
          (yield* post(
            postJson(JSON.stringify({ assertion: "a" }), { "content-type": "text/plain" }),
          )).status,
        ).toBe(400);
        const oversized = yield* post(postJson(JSON.stringify({ assertion: "a".repeat(9_000) })));
        expect(oversized.status).toBe(400);
        expect(oversized.body).toEqual({ error: "body_too_large" });
        expect(oversized.cacheControl).toBe("no-store");
        expect(calls).toEqual([]);
      }),
  );

  it.effect("counts the JSON envelope and UTF-8 bytes against the 8 KiB cap", () =>
    Effect.gen(function* () {
      const { connector, calls } = fakeConnector({ ok: false, status: 401 });
      const post = yield* serve(deps({ connector }));
      const body = JSON.stringify({ assertion: "é".repeat(4_088) });
      expect(Buffer.byteLength(body)).toBe(8_192);
      expect((yield* post(postJson(body))).status).toBe(401);
      expect((yield* post(postJson(body + " "))).body).toEqual({ error: "body_too_large" });
      expect(calls).toHaveLength(1);
    }),
  );

  it.effect("fails closed with 401, or 403 when the connector says 403, and mints nothing", () =>
    Effect.gen(function* () {
      let minted = 0;
      const mintBootstrap = () =>
        Effect.sync(() => {
          minted += 1;
          return Option.some({ credential: "never", expiresAtMs: 0 });
        });
      const refused = yield* serve(
        deps({ connector: fakeConnector({ ok: false, status: 401 }).connector, mintBootstrap }),
      );
      const forbidden = yield* serve(
        deps({ connector: fakeConnector({ ok: false, status: 403 }).connector, mintBootstrap }),
      );
      const first = yield* refused(postJson(JSON.stringify({ assertion: "a" })));
      const second = yield* forbidden(postJson(JSON.stringify({ assertion: "a" })));
      expect(first.status).toBe(401);
      expect(first.cacheControl).toBe("no-store");
      expect(first.body).not.toHaveProperty("bootstrapToken");
      expect(second.status).toBe(403);
      expect(second.cacheControl).toBe("no-store");
      expect(minted).toBe(0);
    }),
  );

  it.effect("verifies against this environment and returns the minted credential, no-store", () =>
    Effect.gen(function* () {
      const { connector, calls } = fakeConnector({ ok: true, binding: BINDING });
      const bindings: Array<DesktopPeerBinding> = [];
      const post = yield* serve(
        deps({
          connector,
          mintBootstrap: (binding) =>
            Effect.sync(() => {
              bindings.push(binding);
              return Option.some({ credential: "one-time-credential", expiresAtMs: 9_000 });
            }),
        }),
      );
      const response = yield* post(postJson(JSON.stringify({ assertion: "signed.jwt" })));
      expect(response.status).toBe(200);
      expect(response.cacheControl).toBe("no-store");
      expect(response.body).toEqual({
        bootstrapToken: "one-time-credential",
        environmentId: TARGET_ENVIRONMENT_ID,
        expiresAtMs: 9_000,
      });
      expect(calls).toEqual([{ assertion: "signed.jwt", environmentId: TARGET_ENVIRONMENT_ID }]);
      expect(bindings).toEqual([BINDING]);
    }),
  );

  it.effect("answers 503 when minting fails", () =>
    Effect.gen(function* () {
      const post = yield* serve(deps({ mintBootstrap: () => Effect.fail({ _tag: "DiskFull" }) }));
      const response = yield* post(postJson(JSON.stringify({ assertion: "a" })));
      expect(response.status).toBe(503);
      expect(response.body).not.toHaveProperty("bootstrapToken");
    }),
  );

  it.effect("refuses a replayed assertion", () =>
    Effect.gen(function* () {
      const post = yield* serve(deps({ mintBootstrap: () => Effect.succeedNone }));
      const response = yield* post(postJson(JSON.stringify({ assertion: "a" })));
      expect(response.status).toBe(401);
      expect(response.body).toEqual({ error: "not_approved" });
    }),
  );

  it.effect("asks again after verifying and mints nothing unless the answer is current", () =>
    Effect.gen(function* () {
      let minted = 0;
      const mintBootstrap = () =>
        Effect.sync(() => {
          minted += 1;
          return Option.some({ credential: "never", expiresAtMs: 0 });
        });
      const statusFor = Effect.fnUntraced(function* (admission: DesktopPeerAdmission) {
        const { connector } = fakeConnector({ ok: true, binding: BINDING }, admission);
        const post = yield* serve(deps({ connector, mintBootstrap }));
        return (yield* post(postJson(JSON.stringify({ assertion: "a" })))).status;
      });
      expect(yield* statusFor({ status: "revoked", reason: "device_removed" })).toBe(403);
      expect(yield* statusFor({ status: "denied" })).toBe(403);
      expect(yield* statusFor({ status: "unavailable" })).toBe(503);
      expect(minted).toBe(0);
    }),
  );
});

describe("POST /atum-work/desktop-peer/revoke", () => {
  const TOKEN = "A".repeat(43);
  /** The body Desktop posts, `id` included. */
  const NOTICE = {
    version: 1,
    id: "0d9f3f1c-4444-4c1e-9d10-000000000004",
    owner: BINDING.owner,
    targetDeviceId: BINDING.targetDeviceId,
    callerDeviceId: BINDING.callerId,
    keep: null,
    issuedBefore: NOW_MS,
    reason: "device_removed",
  };
  const post = (body: unknown, token = TOKEN): RequestInit & { url: string } => ({
    ...postJson(JSON.stringify(body), { authorization: `Bearer ${token}` }),
    url: `http://127.0.0.1:3773${DESKTOP_PEER_REVOKE_PATH}`,
  });

  it.effect("takes a notice only from Desktop and confirms it only once it is stored", () =>
    Effect.gen(function* () {
      const ended: Array<DesktopPeerRevocation> = [];
      let fails = false;
      const send = yield* serveRoute(
        makeDesktopPeerRevokeRoute({
          connectorToken: TOKEN,
          endPeers: (notice) =>
            fails ? Effect.die("disk full") : Effect.sync(() => void ended.push(notice)),
        }),
      );
      expect((yield* send(post(NOTICE, "B".repeat(43)))).status).toBe(401);
      expect((yield* send(post({ ...NOTICE, reason: "bored" }))).status).toBe(400);
      expect((yield* send(post({ ...NOTICE, keep: { label: "x" } }))).status).toBe(400);
      expect(ended).toEqual([]);
      expect(yield* send(post(NOTICE))).toMatchObject({ status: 204, cacheControl: "no-store" });
      expect(ended).toEqual([parseDesktopPeerRevocation(NOTICE)]);
      fails = true;
      expect((yield* send(post(NOTICE))).status).toBe(503);

      const unconfigured = yield* serveRoute(
        makeDesktopPeerRevokeRoute({ connectorToken: undefined, endPeers: () => Effect.void }),
      );
      expect((yield* unconfigured(post(NOTICE))).status).toBe(401);
    }).pipe(Effect.scoped),
  );

  it("ends the named caller's older bindings, except one already on the new epochs", () => {
    const notice = (fields: object) => parseDesktopPeerRevocation({ ...NOTICE, ...fields })!;
    expect(revocationEnds(notice({}), BINDING)).toBe(true);
    expect(revocationEnds(notice({ callerDeviceId: null }), BINDING)).toBe(true);
    expect(revocationEnds(notice({ callerDeviceId: NOTICE.id }), BINDING)).toBe(false);
    expect(revocationEnds(notice({ owner: NOTICE.id }), BINDING)).toBe(false);
    expect(revocationEnds(notice({ keep: { callerEnrollmentEpoch: 4 } }), BINDING)).toBe(false);
    expect(revocationEnds(notice({ keep: { callerEnrollmentEpoch: 5 } }), BINDING)).toBe(true);
    const route = { targetEnrollmentEpoch: 7, targetRouteEpoch: 10 };
    expect(revocationEnds(notice({ keep: route }), BINDING)).toBe(true);
    const later = { ...BINDING, expiresAt: NOW_MS + 91_000 };
    expect(revocationEnds(notice({}), later)).toBe(false);
    expect(revocationEnds(notice({}), later, NOW_MS)).toBe(true);
  });
});
