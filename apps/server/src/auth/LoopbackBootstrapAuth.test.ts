import {
  companySha256Bytes,
  companySha256Hex,
  companyWorkCanonicalJson,
  verifyCompanyEnvironmentSignature,
} from "../atum/company/companyProtocol.ts";
import { RELAY_BINDING_PATH } from "../atum/relayBindingProtocol.ts";
import { layerRelayBinding } from "../atum/relayBinding.ts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  EnvironmentHttpApi,
  EnvironmentId,
  ORCHESTRATION_V2_WS_METHODS,
  RpcScopeAuthorization,
  WS_METHODS,
} from "@t3tools/contracts";
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { HttpBody, HttpClient, HttpClientRequest, HttpServer } from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServerRequest from "effect/http/HttpServerRequest";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";
import * as NetAddress from "effect/net/NetAddress";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as AgentAwarenessRelay from "../relay/AgentAwarenessRelay.ts";
import * as CliTokenManager from "../cloud/CliTokenManager.ts";
import * as CloudLink from "../cloud/CloudLink.ts";
import * as ConnectHttp from "../cloud/http.ts";
import * as ConnectReachability from "../cloud/ConnectReachability.ts";
import * as EnvironmentKeys from "../cloud/environmentKeys.ts";
import * as ManagedEndpointRuntime from "../cloud/ManagedEndpointRuntime.ts";
import {
  DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT,
  wrapEnvironmentAuthForAtum,
} from "../atum/environmentAuthWrapper.ts";
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import { layerAtumRpcAuthorization } from "../atum/rpcAuthorizationWrapper.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import { isDirectLoopbackRequest, readRemoteAddressFromSource } from "../atum/directLoopback.ts";
import {
  layerAuthSessionsRoute,
  wrapAuthenticatedAuthForAtum,
} from "../atum/desktopBootstrapHttp.ts";

const STATIC_BOOTSTRAP_TOKEN = "desktop-loopback-bootstrap-secret-token";
const ROTATING_BOOTSTRAP_SECRET = "desktop-loopback-hmac-secret";
const LOOPBACK_ORIGIN = "http://127.0.0.1:3773";

class LoopbackAuthTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.auth,
  EnvironmentHttpApi.groups.connect,
) {}

const makeBaseAuthDependencies = (overrides: {
  readonly desktopBootstrapToken?: string;
  readonly desktopBootstrapSecret?: string;
}) => {
  const layerConfig = Layer.effect(
    ServerConfig.ServerConfig,
    Effect.gen(function* () {
      const config = yield* ServerConfig.ServerConfig;
      return {
        ...config,
        mode: "desktop" as const,
        host: "127.0.0.1",
        port: 3773,
        desktopBootstrapToken: overrides.desktopBootstrapToken,
        ...(overrides.desktopBootstrapSecret === undefined
          ? {}
          : { desktopBootstrapSecret: overrides.desktopBootstrapSecret }),
      };
    }),
  ).pipe(
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-loopback-auth-test-" })),
  );

  const secretStoreLayer = ServerSecretStore.layer.pipe(
    Layer.provide(layerConfig),
    Layer.provide(NodeServices.layer),
  );

  const routesLayer = Layer.mergeAll(
    HttpApiBuilder.layer(LoopbackAuthTestApi).pipe(
      Layer.provide([AuthHttp.layer, ConnectHttp.layer]),
      Layer.provide(wrapAuthenticatedAuthForAtum(AuthHttp.layerAuthenticatedAuth)),
    ),
    layerAuthSessionsRoute,
    layerRelayBinding.pipe(
      Layer.provide(
        // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Only the managed tunnel is external to this loopback proof.
        Layer.mock(CloudLink.CloudLink)({
          linkState: () =>
            Effect.succeed({
              linked: true,
              linkRevoked: false,
              managedTunnelActive: true,
              tunnelHostname: "mac.example.com",
              cloudUserId: "local",
              relayUrl: null,
              relayIssuer: null,
              publishAgentActivity: false,
              holdWebhooksWhileOffline: false,
            }),
        }),
      ),
    ),
  ).pipe(
    Layer.provide(CloudLink.layer),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provide(EnvironmentKeys.layer),
    Layer.provide(
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
      Layer.mock(ConnectReachability.ConnectReachability)({ latest: () => Effect.succeedNone }),
    ),
    Layer.provideMerge(wrapEnvironmentAuthForAtum()),
    Layer.provide([
      ManagedPolicy.layerTest(),
      SqlitePersistence.layerMemory,
      ServerEnvironment.layerIdentity,
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getEnvironmentId: Effect.succeed(
          EnvironmentId.make("12345678-1234-4321-8000-123456789abc"),
        ),
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make("env:loopback-test"),
          label: "Desktop Mac",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true },
        }),
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
      Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
        withLinkStateLock: (effect) => effect,
      }),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
      Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
      // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unexpected external HTTP call")),
      ),
    ]),
    Layer.provideMerge(secretStoreLayer),
    Layer.provide(layerConfig),
    Layer.provideMerge(HttpPlatform.layer.pipe(Layer.provideMerge(Etag.layerWeak))),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

  return { routesLayer, secretStoreLayer };
};

const makeRealLoopbackServer = (overrides: {
  readonly desktopBootstrapToken?: string;
  readonly desktopBootstrapSecret?: string;
}) =>
  Effect.gen(function* () {
    const { routesLayer, secretStoreLayer } = makeBaseAuthDependencies(overrides);
    const services = yield* Layer.build(
      HttpRouter.serve(routesLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(secretStoreLayer),
        Layer.provide(NodeCrypto.layer),
      ),
    );
    const httpClient = Context.get(services, HttpClient.HttpClient);
    const auth = Context.get(services, EnvironmentAuth.EnvironmentAuth);
    return { httpClient, auth };
  });

const makeLoopbackHttpRequest = (input: {
  readonly method?: "GET" | "POST";
  readonly url: string;
  readonly token: string;
  readonly host?: string;
  readonly remoteAddress?: string;
  readonly extraHeaders?: Record<string, string>;
}): HttpServerRequest.HttpServerRequest =>
  ({
    url: input.url,
    originalUrl: input.url,
    protocol: "http",
    method: input.method ?? "GET",
    cookies: {},
    headers: {
      host: input.host ?? "127.0.0.1:3773",
      authorization: `Bearer ${input.token}`,
      ...input.extraHeaders,
    },
    source:
      input.remoteAddress === undefined ? {} : { socket: { remoteAddress: input.remoteAddress } },
  }) as unknown as HttpServerRequest.HttpServerRequest;

describe("Loopback desktopBootstrapToken auth for Desktop Main", () => {
  it.live("only Desktop Main may co-sign a live statement for this linked environment", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { httpClient } = yield* makeRealLoopbackServer({
          desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
        });
        const get = HttpClientRequest.get(RELAY_BINDING_PATH).pipe(
          HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
        );
        const response = yield* httpClient.execute(get);
        expect(response.status).toBe(200);
        const { environmentId, environmentKeyPem, endpoint } = (yield* response.json) as {
          environmentId: string;
          environmentKeyPem: string;
          endpoint: string;
        };
        const der = Buffer.from(environmentKeyPem.split("\n").slice(1, -1).join(""), "base64");
        const payload = {
          operation: "company_base_mac_set",
          companyId: "32345678-1234-4321-8000-123456789abc",
          deviceServiceId: "22345678-1234-4321-8000-123456789abc",
          enrollmentId: "work:1",
          enrollmentEpoch: 1,
          environmentId,
          environmentKeySha256: companySha256Hex(der),
          expectedEpoch: 0,
          endpoint,
          bodyDigest: "0".repeat(64),
          nonce: "X".repeat(32),
          expiresAt: Math.floor((yield* Clock.currentTimeMillis) / 1000) + 60,
        };
        const sign = (body: unknown) =>
          HttpClientRequest.post(RELAY_BINDING_PATH).pipe(
            HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
            HttpClientRequest.setBody(HttpBody.jsonUnsafe(body)),
          );
        const signed = yield* httpClient.execute(sign(payload));
        expect(signed.status).toBe(200);
        const proof = (yield* signed.json) as { signature: string };
        const digest = companySha256Bytes(
          "atum.company-base-mac.v1\0PossessionProof\0" + companyWorkCanonicalJson(payload),
        );
        expect(verifyCompanyEnvironmentSignature(environmentKeyPem, digest, proof.signature)).toBe(
          true,
        );
        for (const request of [
          sign(payload).pipe(HttpClientRequest.setHeader("origin", LOOPBACK_ORIGIN)),
          get.pipe(HttpClientRequest.setHeader("x-forwarded-for", "203.0.113.4")),
          sign(payload).pipe(HttpClientRequest.bearerToken("wrong-token")),
        ])
          expect((yield* httpClient.execute(request)).status).toBe(403);
        for (const invalid of [
          { expiresAt: 1 },
          { endpoint: "https://other.example.com" },
          { environmentId: payload.deviceServiceId },
          { environmentKeySha256: "1".repeat(64) },
        ]) {
          expect((yield* httpClient.execute(sign({ ...payload, ...invalid }))).status).toBe(409);
        }
        expect((yield* httpClient.execute(sign({ digest }))).status).toBe(400);
      }),
    ),
  );

  it.live(
    "authorizes direct loopback /api/connect/link-state and /api/auth/sessions while rejecting proxied, bad tokens, non-allowlisted HTTP routes, preview media, and socketless requests",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const { httpClient, auth } = yield* makeRealLoopbackServer({
            desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
          });

          // Direct loopback TCP GET /api/connect/link-state succeeds without a browser cookie
          const linkStateOk = yield* httpClient.execute(
            HttpClientRequest.get("/api/connect/link-state").pipe(
              HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
            ),
          );
          expect(linkStateOk.status).toBe(200);
          const linkStateBody = (yield* linkStateOk.json) as {
            linked: boolean;
            linkableHere?: boolean;
          };
          expect(linkStateBody.linked).toBe(false);
          expect(linkStateBody.linkableHere).toBe(false);

          // Direct loopback TCP GET /api/auth/sessions succeeds without a browser cookie
          const sessionsOk = yield* httpClient.execute(
            HttpClientRequest.get("/api/auth/sessions").pipe(
              HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
            ),
          );
          expect(sessionsOk.status).toBe(200);
          const sessionsBody = (yield* sessionsOk.json) as {
            sessions: ReadonlyArray<unknown>;
          };
          expect(Array.isArray(sessionsBody.sessions)).toBe(true);

          // Rejects proxied/tunneled loopback requests (x-forwarded-for / cf-connecting-ip / Origin)
          for (const extraHeaders of [
            { "x-forwarded-for": "203.0.113.9" },
            { "cf-connecting-ip": "203.0.113.9" },
            { origin: "http://127.0.0.1:5173" },
          ]) {
            const proxied = yield* httpClient.execute(
              HttpClientRequest.get("/api/connect/link-state").pipe(
                HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
                HttpClientRequest.setHeaders(extraHeaders),
              ),
            );
            expect(proxied.status).toBe(401);
          }

          // Rejects wrong token
          const wrongToken = yield* httpClient.execute(
            HttpClientRequest.get("/api/connect/link-state").pipe(
              HttpClientRequest.bearerToken("wrong-desktop-bootstrap-token"),
            ),
          );
          expect(wrongToken.status).toBe(401);

          // Rejects non-allowlisted HTTP routes (pairing token creation, session state)
          const pairingDenied = yield* httpClient.execute(
            HttpClientRequest.post("/api/auth/pairing-token").pipe(
              HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
              HttpClientRequest.setBody(HttpBody.jsonUnsafe({ scopes: ["orchestration:read"] })),
            ),
          );
          expect(pairingDenied.status).toBe(401);

          const sessionState = yield* httpClient.execute(
            HttpClientRequest.get("/api/auth/session").pipe(
              HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
            ),
          );
          expect(sessionState.status).toBe(200);
          const sessionBody = (yield* sessionState.json) as {
            authenticated: boolean;
          };
          expect(sessionBody.authenticated).toBe(false);

          // P1-1: Preview media stream/download auth ("media" use) MUST reject desktopBootstrapToken
          const loopbackMediaReq = makeLoopbackHttpRequest({
            url: "/api/preview-stream/download?threadId=t1&tabId=tab1&id=dl1",
            token: STATIC_BOOTSTRAP_TOKEN,
            remoteAddress: "127.0.0.1",
          });
          const mediaUpgradeExit = yield* Effect.exit(
            auth.authenticateWebSocketUpgrade(loopbackMediaReq, "media"),
          );
          expect(Exit.isFailure(mediaUpgradeExit)).toBe(true);

          // Direct loopback RPC WebSocket upgrade ("rpc" use) succeeds
          const loopbackRpcReq = makeLoopbackHttpRequest({
            url: "/ws?orchestrationProtocol=2",
            token: STATIC_BOOTSTRAP_TOKEN,
            remoteAddress: "127.0.0.1",
          });
          const rpcSession = yield* auth.authenticateWebSocketUpgrade(loopbackRpcReq, "rpc");
          expect(rpcSession.subject).toBe(DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT);

          // P1-1: Non-allowlisted raw HTTP routes (preview download, attachments, POST) fail at authenticateHttpRequest
          for (const deniedReq of [
            makeLoopbackHttpRequest({
              url: "/api/preview-stream/download?threadId=t1&tabId=tab1&id=dl1",
              token: STATIC_BOOTSTRAP_TOKEN,
              remoteAddress: "127.0.0.1",
            }),
            makeLoopbackHttpRequest({
              url: "/attachments/some-file.png",
              token: STATIC_BOOTSTRAP_TOKEN,
              remoteAddress: "127.0.0.1",
            }),
            makeLoopbackHttpRequest({
              method: "POST",
              url: "/api/connect/link-state",
              token: STATIC_BOOTSTRAP_TOKEN,
              remoteAddress: "127.0.0.1",
            }),
          ]) {
            const exit = yield* Effect.exit(auth.authenticateHttpRequest(deniedReq));
            expect(Exit.isFailure(exit)).toBe(true);
          }

          // P1-1: Socketless requests without positive loopback peer evidence MUST fail closed
          const socketlessWebReq = HttpServerRequest.fromWeb(
            new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
              headers: {
                host: "127.0.0.1:3773",
                authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}`,
              },
            }),
          );
          expect(isDirectLoopbackRequest(socketlessWebReq)).toBe(false);
          expect(readRemoteAddressFromSource({ remoteAddress: " ::ffff:127.0.0.1 " })).toBe(
            "127.0.0.1",
          );
          expect(
            readRemoteAddressFromSource({
              remoteAddress: "127.0.0.1",
              socket: { remoteAddress: "::1" },
            }),
          ).toBe("::1");
          const socketlessHttpExit = yield* Effect.exit(
            auth.authenticateHttpRequest(socketlessWebReq),
          );
          expect(Exit.isFailure(socketlessHttpExit)).toBe(true);
          const socketlessRpcExit = yield* Effect.exit(
            auth.authenticateWebSocketUpgrade(socketlessWebReq, "rpc"),
          );
          expect(Exit.isFailure(socketlessRpcExit)).toBe(true);

          // Non-loopback TCP peer socket is strictly rejected even with valid token & loopback Host
          const remoteSocketExit = yield* Effect.exit(
            auth.authenticateHttpRequest(
              makeLoopbackHttpRequest({
                url: "/api/connect/link-state",
                token: STATIC_BOOTSTRAP_TOKEN,
                host: "127.0.0.1:3773",
                remoteAddress: "192.168.1.99",
              }),
            ),
          );
          expect(Exit.isFailure(remoteSocketExit)).toBe(true);
        }),
      ),
  );

  it.live("accepts rotating desktopBootstrapSecret HMAC tokens on direct loopback only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const { httpClient } = yield* makeRealLoopbackServer({
          desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
          desktopBootstrapSecret: ROTATING_BOOTSTRAP_SECRET,
        });
        const nowMs = yield* Clock.currentTimeMillis;
        const rotatingToken = yield* currentDesktopBootstrapToken(
          ROTATING_BOOTSTRAP_SECRET,
          nowMs,
        ).pipe(Effect.provide(NodeCrypto.layer));

        const ok = yield* httpClient.execute(
          HttpClientRequest.get("/api/connect/link-state").pipe(
            HttpClientRequest.bearerToken(rotatingToken),
          ),
        );
        expect(ok.status).toBe(200);

        // Static token is rejected when rotating secret is configured
        const staticRejected = yield* httpClient.execute(
          HttpClientRequest.get("/api/connect/link-state").pipe(
            HttpClientRequest.bearerToken(STATIC_BOOTSTRAP_TOKEN),
          ),
        );
        expect(staticRejected.status).toBe(401);

        // Socketless WebHandler (no TCP peer address) fails closed even with a valid rotating token
        const { routesLayer } = makeBaseAuthDependencies({
          desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
          desktopBootstrapSecret: ROTATING_BOOTSTRAP_SECRET,
        });
        const web = yield* Effect.acquireRelease(
          Effect.sync(() =>
            HttpRouter.toWebHandler(
              routesLayer.pipe(
                Layer.provide(
                  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Exercise the real auth routes without launching cloud or relay services.
                  Layer.mock(HttpServer.HttpServer)({
                    address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
                  }),
                ),
              ),
              { disableLogger: true },
            ),
          ),
          (handle) => Effect.promise(() => handle.dispose()),
        );
        const socketlessResponse = yield* Effect.promise(() =>
          web.handler(
            new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
              headers: {
                host: "127.0.0.1:3773",
                authorization: `Bearer ${rotatingToken}`,
              },
            }),
          ),
        );
        expect(socketlessResponse.status).toBe(401);
      }),
    ),
  );

  it.effect("RpcAuthorization strictly allowlists Desktop Main loopback RPC methods", () =>
    Effect.gen(function* () {
      const middleware = yield* RpcScopeAuthorization.pipe(
        Effect.provide(
          layerAtumRpcAuthorization(
            ["orchestration:read", "relay:read", "access:read"],
            undefined,
            {
              subject: DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT,
            },
          ),
        ),
      );

      for (const allowedMethod of [
        WS_METHODS.subscribeServerConfig,
        WS_METHODS.serverGetConfig,
        WS_METHODS.serverRefreshProviders,
        WS_METHODS.subscribeAuthAccess,
      ]) {
        const res = yield* middleware(Effect.succeed("ok" as never), {
          rpc: { _tag: allowedMethod } as never,
          payload: {},
          client: {} as never,
          requestId: 0 as never,
          remoteParentSpan: undefined,
          headers: {} as never,
        });
        expect(res).toBe("ok");
      }

      for (const deniedMethod of [
        WS_METHODS.serverUpdateSettings,
        WS_METHODS.projectsMutate,
        ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
        ORCHESTRATION_V2_WS_METHODS.subscribeShell,
      ]) {
        const exit = yield* Effect.exit(
          middleware(Effect.succeed("ok" as never), {
            rpc: { _tag: deniedMethod } as never,
            payload: {},
            client: {} as never,
            requestId: 0 as never,
            remoteParentSpan: undefined,
            headers: {} as never,
          }),
        );
        expect(Exit.isFailure(exit)).toBe(true);
      }
    }),
  );
});
