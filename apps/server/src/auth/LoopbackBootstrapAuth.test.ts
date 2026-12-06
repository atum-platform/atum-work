import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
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
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import { HttpClient, HttpServer } from "effect/http";
import * as Etag from "effect/http/Etag";
import * as HttpPlatform from "effect/http/HttpPlatform";
import * as HttpRouter from "effect/http/HttpRouter";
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
import * as EnvironmentAuth from "./EnvironmentAuth.ts";
import * as AuthHttp from "./http.ts";
import * as RpcAuthorization from "./RpcAuthorization.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";

const STATIC_BOOTSTRAP_TOKEN = "desktop-loopback-bootstrap-secret-token";
const ROTATING_BOOTSTRAP_SECRET = "desktop-loopback-hmac-secret";
const LOOPBACK_ORIGIN = "http://127.0.0.1:3773";
const NON_LOOPBACK_ORIGIN = "http://192.168.1.44:3773";

class LoopbackAuthTestApi extends HttpApi.make("environment").add(
  EnvironmentHttpApi.groups.auth,
  EnvironmentHttpApi.groups.connect,
) {}

const makeRoutesLayer = (overrides: {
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

  return HttpApiBuilder.layer(LoopbackAuthTestApi).pipe(
    Layer.provide([AuthHttp.layer, ConnectHttp.layer]),
    Layer.provide(AuthHttp.layerAuthenticatedAuth),
    Layer.provide(CloudLink.layer),
    Layer.provide(ServerSettings.ServerSettingsService.layerTest()),
    Layer.provide(EnvironmentKeys.layer),
    Layer.provide(
      Layer.mock(ConnectReachability.ConnectReachability)({ latest: Effect.succeedNone }),
    ),
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provide([
      ManagedPolicy.layerTest(),
      SqlitePersistence.layerMemory,
      ServerEnvironment.layerIdentity,
      Layer.mock(ServerEnvironment.ServerEnvironment)({
        getDescriptor: Effect.succeed({
          environmentId: EnvironmentId.make("env:loopback-test"),
          label: "Desktop Mac",
          platform: { os: "darwin", arch: "arm64" },
          serverVersion: "0.0.0-test",
          capabilities: { repositoryIdentity: true, loopbackBootstrapAuth: true },
        }),
      }),
      Layer.mock(ManagedEndpointRuntime.CloudManagedEndpointRuntime)({
        withLinkStateLock: (effect) => effect,
      }),
      Layer.mock(CliTokenManager.CloudCliTokenManager)({}),
      Layer.mock(AgentAwarenessRelay.AgentAwarenessRelay)({}),
      Layer.mock(HttpServer.HttpServer)({
        address: NetAddress.inetAddressFromIpStringUnsafe("127.0.0.1", 3773),
      }),
      Layer.succeed(
        HttpClient.HttpClient,
        HttpClient.make(() => Effect.die("Unexpected external HTTP call")),
      ),
    ]),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(layerConfig),
    Layer.provideMerge(HttpPlatform.layer.pipe(Layer.provideMerge(Etag.layerWeak))),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
};

describe("Loopback desktopBootstrapToken auth for Desktop Main", () => {
  it.effect(
    "authorizes loopback /api/connect/link-state and /api/auth/sessions while rejecting non-loopback, proxied, bad tokens, and non-allowlisted routes",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const routes = makeRoutesLayer({ desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN });
          const web = yield* Effect.acquireRelease(
            Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
            (handle) => Effect.promise(() => handle.dispose()),
          );

          // Direct loopback GET /api/connect/link-state succeeds without a browser cookie
          const linkStateOk = yield* Effect.promise(() =>
            web.handler(
              new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
                headers: { authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}` },
              }),
            ),
          );
          expect(linkStateOk.status).toBe(200);
          const linkStateBody = (yield* Effect.promise(() => linkStateOk.json())) as {
            linked: boolean;
            linkableHere?: boolean;
          };
          expect(linkStateBody.linked).toBe(false);
          expect(linkStateBody.linkableHere).toBe(false);

          // Direct loopback GET /api/auth/sessions succeeds without a browser cookie
          const sessionsOk = yield* Effect.promise(() =>
            web.handler(
              new Request(`${LOOPBACK_ORIGIN}/api/auth/sessions`, {
                headers: { authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}` },
              }),
            ),
          );
          expect(sessionsOk.status).toBe(200);
          const sessionsBody = (yield* Effect.promise(() => sessionsOk.json())) as {
            sessions: ReadonlyArray<unknown>;
          };
          expect(Array.isArray(sessionsBody.sessions)).toBe(true);

          // Rejects non-loopback host
          const nonLoopback = yield* Effect.promise(() =>
            web.handler(
              new Request(`${NON_LOOPBACK_ORIGIN}/api/connect/link-state`, {
                headers: { authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}` },
              }),
            ),
          );
          expect(nonLoopback.status).toBe(401);

          // Rejects proxied/tunneled loopback requests (x-forwarded-for / cf-connecting-ip / Origin)
          for (const extraHeaders of [
            { "x-forwarded-for": "203.0.113.9" },
            { "cf-connecting-ip": "203.0.113.9" },
            { origin: "http://127.0.0.1:5173" },
          ]) {
            const proxied = yield* Effect.promise(() =>
              web.handler(
                new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
                  headers: {
                    authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}`,
                    ...extraHeaders,
                  },
                }),
              ),
            );
            expect(proxied.status).toBe(401);
          }

          // Rejects bad/wrong token
          const wrongToken = yield* Effect.promise(() =>
            web.handler(
              new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
                headers: { authorization: "Bearer wrong-desktop-bootstrap-token" },
              }),
            ),
          );
          expect(wrongToken.status).toBe(401);

          // Rejects non-allowlisted HTTP routes (e.g. pairing credential creation / unlink)
          const pairingDenied = yield* Effect.promise(() =>
            web.handler(
              new Request(`${LOOPBACK_ORIGIN}/api/auth/pairing-token`, {
                method: "POST",
                headers: {
                  authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}`,
                  "content-type": "application/json",
                },
                body: JSON.stringify({ scopes: ["orchestration:read"] }),
              }),
            ),
          );
          expect(pairingDenied.status).toBe(401);
        }),
      ),
  );

  it.live("accepts rotating desktopBootstrapSecret HMAC tokens on direct loopback only", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const routes = makeRoutesLayer({
          desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
          desktopBootstrapSecret: ROTATING_BOOTSTRAP_SECRET,
        });
        const web = yield* Effect.acquireRelease(
          Effect.sync(() => HttpRouter.toWebHandler(routes, { disableLogger: true })),
          (handle) => Effect.promise(() => handle.dispose()),
        );
        const nowMs = yield* Clock.currentTimeMillis;
        const rotatingToken = yield* currentDesktopBootstrapToken(
          ROTATING_BOOTSTRAP_SECRET,
          nowMs,
        ).pipe(Effect.provide(NodeCrypto.layer));

        const ok = yield* Effect.promise(() =>
          web.handler(
            new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
              headers: { authorization: `Bearer ${rotatingToken}` },
            }),
          ),
        );
        expect(ok.status).toBe(200);

        // Static token is rejected when rotating secret is configured
        const staticRejected = yield* Effect.promise(() =>
          web.handler(
            new Request(`${LOOPBACK_ORIGIN}/api/connect/link-state`, {
              headers: { authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}` },
            }),
          ),
        );
        expect(staticRejected.status).toBe(401);

        // Non-loopback TCP peer socket is strictly rejected even with a valid token & loopback Host
        const auth = yield* EnvironmentAuth.EnvironmentAuth.pipe(
          Effect.provide(
            EnvironmentAuth.layer.pipe(
              Layer.provide(ManagedPolicy.layerTest()),
              Layer.provide(SqlitePersistence.layerMemory),
              Layer.provide(ServerSecretStore.layer),
              Layer.provide(ServerEnvironment.layerIdentity),
              Layer.provide(
                Layer.effect(
                  ServerConfig.ServerConfig,
                  Effect.map(ServerConfig.ServerConfig, (config) => ({
                    ...config,
                    mode: "desktop" as const,
                    desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
                  })),
                ).pipe(
                  Layer.provide(
                    ServerConfig.layerTest(process.cwd(), { prefix: "t3-loopback-socket-test-" }),
                  ),
                ),
              ),
              Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
            ),
          ),
        );
        const remoteSocketExit = yield* Effect.exit(
          auth.authenticateHttpRequest({
            url: "/api/connect/link-state",
            originalUrl: "/api/connect/link-state",
            protocol: "http",
            method: "GET",
            cookies: {},
            headers: {
              host: "127.0.0.1:3773",
              authorization: `Bearer ${STATIC_BOOTSTRAP_TOKEN}`,
            },
            source: { socket: { remoteAddress: "192.168.1.99" } },
          } as never),
        );
        expect(Exit.isFailure(remoteSocketExit)).toBe(true);
      }),
    ),
  );

  it.effect("RpcAuthorization strictly allowlists Desktop Main loopback RPC methods", () =>
    Effect.gen(function* () {
      const middleware = yield* RpcScopeAuthorization.pipe(
        Effect.provide(
          RpcAuthorization.layer(["orchestration:read", "relay:read", "access:read"], undefined, {
            subject: EnvironmentAuth.DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT,
          }),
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
