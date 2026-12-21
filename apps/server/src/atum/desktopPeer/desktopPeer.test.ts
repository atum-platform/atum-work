import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { HttpRouter } from "effect/http";
import { describe } from "vite-plus/test";

import { makeDpopKey } from "../../auth/dpop.testkit.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { makeDesktopPeerConnector, type DesktopPeerConnector } from "./connector.ts";
import { makeDesktopPeerRoute, type DesktopPeerExchangeDeps } from "./exchange.ts";
import { mintDesktopPeerBootstrap } from "./http.ts";
import {
  DESKTOP_PEER_EXCHANGE_PATH,
  DESKTOP_PEER_PAIRING_SUBJECT,
  DESKTOP_PEER_LIMITS,
  makeDesktopPeerLimiter,
  interpretDesktopPeerVerifyAnswer,
  isDesktopPeerEnvEnabled,
} from "./protocol.ts";

const TARGET_ENVIRONMENT_ID = "env-target-mac-mini";
const TUNNEL_URL = `https://peer-target.example.test${DESKTOP_PEER_EXCHANGE_PATH}`;

function fakeConnector(answer: Awaited<ReturnType<typeof interpretDesktopPeerVerifyAnswer>>) {
  const calls: Array<{ assertion: string; environmentId: string }> = [];
  const connector: DesktopPeerConnector = {
    verify: (input) =>
      Effect.sync(() => {
        calls.push(input);
        return answer;
      }),
  };
  return { connector, calls };
}

function deps(overrides: Partial<DesktopPeerExchangeDeps> = {}): DesktopPeerExchangeDeps {
  return {
    enabled: true,
    connector: fakeConnector({ ok: true, callerDeviceServiceId: "caller-air" }).connector,
    environmentId: Effect.succeed(TARGET_ENVIRONMENT_ID),
    mintBootstrap: () => Effect.succeedSome({ credential: "minted-one-time", expiresAtMs: 1_234 }),
    ...overrides,
  };
}

const serve = (routeDeps: DesktopPeerExchangeDeps) =>
  Effect.acquireRelease(
    Effect.sync(() =>
      HttpRouter.toWebHandler(makeDesktopPeerRoute(routeDeps), { disableLogger: true }),
    ),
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

  it("accepts only 200 { ok: true, callerDeviceServiceId } and keeps a 403 a 403", () => {
    expect(interpretDesktopPeerVerifyAnswer(200, { ok: true, callerDeviceServiceId: "a" })).toEqual(
      { ok: true, callerDeviceServiceId: "a" },
    );
    expect(interpretDesktopPeerVerifyAnswer(200, { ok: false })).toEqual({
      ok: false,
      status: 401,
    });
    expect(
      interpretDesktopPeerVerifyAnswer(200, { ok: "true", callerDeviceServiceId: "a" }),
    ).toEqual({ ok: false, status: 401 });
    expect(
      interpretDesktopPeerVerifyAnswer(200, { ok: true, callerDeviceServiceId: "bad id\n" }),
    ).toEqual({ ok: false, status: 401 });
    expect(interpretDesktopPeerVerifyAnswer(403, { ok: true })).toEqual({ ok: false, status: 403 });
    expect(interpretDesktopPeerVerifyAnswer(500, null)).toEqual({ ok: false, status: 503 });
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
          return new Response(JSON.stringify({ ok: true, callerDeviceServiceId: "caller-air" }), {
            status: 200,
          });
        }) as typeof globalThis.fetch,
      });
      expect(connector).not.toBeNull();
      const outcome = yield* connector!.verify({
        assertion: "signed.jwt.value",
        environmentId: TARGET_ENVIRONMENT_ID,
      });
      expect(outcome).toEqual({ ok: true, callerDeviceServiceId: "caller-air" });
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
        const { connector, calls } = fakeConnector({ ok: true, callerDeviceServiceId: "x" });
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
      const { connector, calls } = fakeConnector({
        ok: true,
        callerDeviceServiceId: "caller-air",
      });
      const callers: Array<string> = [];
      const post = yield* serve(
        deps({
          connector,
          mintBootstrap: ({ callerDeviceServiceId }) =>
            Effect.sync(() => {
              callers.push(callerDeviceServiceId);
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
      expect(callers).toEqual(["caller-air"]);
    }),
  );

  it.effect("answers 503 when minting fails", () =>
    Effect.gen(function* () {
      const post = yield* serve(deps({ mintBootstrap: () => Effect.succeedNone }));
      const response = yield* post(postJson(JSON.stringify({ assertion: "a" })));
      expect(response.status).toBe(503);
      expect(response.body).not.toHaveProperty("bootstrapToken");
    }),
  );
});

const layerEnvironmentAuth = EnvironmentAuth.layer.pipe(
  Layer.provide(ManagedPolicy.layerTest()),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provide(ServerSecretStore.layer),
  Layer.provide(ServerEnvironment.layerIdentity),
  Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-desktop-peer-test-" })),
);

it.layer(Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer))(
  "desktop peer bootstrap credential",
  (it) => {
    it.effect("is a one-time credential the OAuth token exchange accepts once", () =>
      Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const minted = yield* mintDesktopPeerBootstrap(auth, "caller-air");
        expect(Number.isSafeInteger(minted.expiresAtMs)).toBe(true);

        const metadata = { deviceType: "desktop" as const, ipAddress: "203.0.113.9" };
        const exchanged = yield* auth.exchangeBootstrapCredentialForAccessToken(
          minted.credential,
          undefined,
          metadata,
        );
        expect(exchanged.access_token.length).toBeGreaterThan(0);
        const session = yield* auth.authenticateHttpRequest({
          cookies: {},
          headers: { authorization: `Bearer ${exchanged.access_token}` },
        } as unknown as Parameters<typeof auth.authenticateHttpRequest>[0]);
        expect(session.subject).toBe(DESKTOP_PEER_PAIRING_SUBJECT);

        const reused = yield* auth
          .exchangeBootstrapCredentialForAccessToken(minted.credential, undefined, metadata)
          .pipe(Effect.flip);
        expect(EnvironmentAuth.isServerAuthCredentialError(reused)).toBe(true);
      }).pipe(Effect.provide(layerEnvironmentAuth)),
    );

    it.effect(
      "grants a 30-day renewable DPoP session that renews in place and remains revocable",
      () =>
        Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const admin = yield* auth.issueSession({ label: "Owner" });
          const thumbprint = makeDpopKey().thumbprint;
          const otherThumbprint = makeDpopKey().thumbprint;
          const metadata = { deviceType: "mobile" as const, ipAddress: "203.0.113.9" };

          const minted = yield* mintDesktopPeerBootstrap(auth, "caller-iphone");
          const exchanged = yield* auth.exchangeBootstrapCredentialForAccessToken(
            minted.credential,
            undefined,
            metadata,
            { proofKeyThumbprint: thumbprint },
          );
          expect(exchanged.token_type).toBe("DPoP");
          expect(exchanged.expires_in).toBe(60 * 60);

          const verifiedInitial = yield* sessions.verify(exchanged.access_token);
          expect(verifiedInitial.subject).toBe(DESKTOP_PEER_PAIRING_SUBJECT);
          const pairedAt = (yield* DateTime.now).epochMilliseconds;

          const sessionExpiry = (sessionId: string) =>
            auth
              .listClientSessions(admin.sessionId)
              .pipe(
                Effect.map(
                  (list) =>
                    list.find((entry) => entry.sessionId === sessionId)?.expiresAt
                      .epochMilliseconds,
                ),
              );

          expect(yield* sessionExpiry(verifiedInitial.sessionId)).toBe(
            pairedAt + 30 * 24 * 60 * 60 * 1000,
          );

          yield* TestClock.adjust("20 days");
          const renewed = yield* auth.renewAccessToken(
            exchanged.access_token,
            thumbprint,
            Effect.void,
          );
          expect(renewed.token_type).toBe("DPoP");
          const verifiedRenewed = yield* sessions.verify(renewed.access_token);
          expect(verifiedRenewed.sessionId).toBe(verifiedInitial.sessionId);
          expect(yield* sessionExpiry(verifiedInitial.sessionId)).toBe(
            pairedAt + 50 * 24 * 60 * 60 * 1000,
          );

          // Wrong proof key is refused.
          const wrongKey = yield* auth
            .renewAccessToken(renewed.access_token, otherThumbprint, Effect.void)
            .pipe(Effect.flip);
          expect(wrongKey._tag).toBe("ServerAuthInvalidCredentialError");

          // Individual session revocation immediately cuts off renewal.
          expect(yield* auth.revokeClientSession(admin.sessionId, verifiedInitial.sessionId)).toBe(
            true,
          );
          const revoked = yield* auth
            .renewAccessToken(renewed.access_token, thumbprint, Effect.void)
            .pipe(Effect.flip);
          expect(revoked).toMatchObject({
            _tag: "ServerAuthInvalidCredentialError",
            credentialFailureReason: "session_revoked",
          });
        }).pipe(Effect.provide(layerEnvironmentAuth)),
    );
  },
);
