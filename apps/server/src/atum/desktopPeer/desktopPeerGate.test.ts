// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- Real sockets and streamed responses are the boundary under test.
import * as NodeHttp from "node:http";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import { WebSocket } from "@effect/platform-node/NodeWS";
import { assert, expect, it } from "@effect/vitest";
import {
  AuthOrchestrationReadScope,
  AuthSessionId,
  CommandId,
  MessageId,
  ORCHESTRATION_PROTOCOL_QUERY_PARAM,
  ORCHESTRATION_PROTOCOL_VERSION,
  ORCHESTRATION_V2_WS_METHODS,
  ThreadId,
  WS_METHODS,
  WsRpcGroup,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, HttpServerRequest, HttpServerResponse } from "effect/http";
import * as FetchHttpClient from "effect/http/FetchHttpClient";
import * as Rpc from "effect/rpc/Rpc";
import * as RpcGroup from "effect/rpc/RpcGroup";
import * as RpcServer from "effect/rpc/RpcServer";
import * as RpcTest from "effect/rpc/RpcTest";
import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";

import { describe } from "vite-plus/test";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as RpcAuthorization from "../../auth/RpcAuthorization.ts";
import { layerAtumRpcAuthorization } from "../rpcAuthorizationWrapper.ts";
import * as SessionStore from "../../auth/SessionStore.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as AnalyticsService from "../../telemetry/AnalyticsService.ts";
import * as Ws from "../atumWs.ts";
import * as DesktopPeerAuthority from "./authority.ts";
import { CurrentDesktopPeerSession } from "./gate.ts";
import { mintDesktopPeerBootstrap } from "./http.ts";
import { AuthDesktopPeerClientScopes } from "./protocol.ts";
import { layerAuth, makeBinding, makeFakeDesktop } from "./testkit.ts";

const layerPlatform = Layer.mergeAll(NodeServices.layer, NodePlatformCrypto.layer);
const layerAnalytics = AnalyticsService.layer.pipe(
  Layer.provide(
    ManagedPolicy.layerTest({
      schemaVersion: 1,
      organization: "Test",
      limits: { telemetry: false },
    }),
  ),
  Layer.provide(FetchHttpClient.layer),
);

const Ticks = Rpc.make("ticks", { success: Schema.Number, stream: true });
const Slow = Rpc.make("slow", { success: Schema.String });

/** A real server with the RPC socket, a slow route, a streaming route and a media socket. */
const startServer = Effect.gen(function* () {
  const { desktop, connector } = makeFakeDesktop();
  const ticks = yield* Queue.unbounded<number>();
  const slowStarted = yield* Queue.unbounded<void>();
  const finishSlow = yield* Deferred.make<void>();
  const slow = Queue.offer(slowStarted, undefined).pipe(
    Effect.andThen(Deferred.await(finishSlow)),
    Effect.as("secret result"),
  );
  const group = RpcGroup.make(Ticks, Slow);
  const authenticated = <E, R>(
    respond: (
      request: HttpServerRequest.HttpServerRequest,
    ) => Effect.Effect<HttpServerResponse.HttpServerResponse, E, R>,
    media = false,
  ) =>
    Effect.gen(function* () {
      const auth = yield* EnvironmentAuth.EnvironmentAuth;
      const request = yield* HttpServerRequest.HttpServerRequest;
      const session = yield* (
        media
          ? auth.authenticateWebSocketUpgrade(request, "media")
          : auth.authenticateHttpRequest(request)
      ).pipe(Effect.option);
      if (Option.isNone(session)) return HttpServerResponse.empty({ status: 401 });
      return yield* respond(request);
    });
  const encoder = new TextEncoder();
  const routes = Layer.mergeAll(
    Ws.makeWsRoute(() =>
      RpcServer.make(group, Ws.WS_RPC_SERVER_OPTIONS).pipe(
        Effect.provide(group.toLayer({ ticks: () => Stream.fromQueue(ticks), slow: () => slow })),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/slow",
      authenticated(() => Effect.map(slow, (text) => HttpServerResponse.text(text))),
    ),
    HttpRouter.add(
      "GET",
      "/stream",
      authenticated(() =>
        Effect.succeed(
          HttpServerResponse.stream(
            Stream.concat(Stream.make(encoder.encode("first")), Stream.never),
          ),
        ),
      ),
    ),
    HttpRouter.add(
      "GET",
      "/media",
      authenticated(
        (request) =>
          Effect.gen(function* () {
            const socket = yield* request.upgrade;
            const reader = yield* socket.reader;
            yield* reader.pull;
            return yield* Effect.never;
          }).pipe(
            Effect.scoped,
            Effect.orElseSucceed(() => HttpServerResponse.empty()),
          ),
        true,
      ),
    ),
  );
  const context = yield* Layer.build(
    HttpRouter.serve(routes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
      ),
      Layer.provide(layerAnalytics),
      Layer.provideMerge(layerAuth(connector)),
    ),
  );
  const auth = Context.get(context, EnvironmentAuth.EnvironmentAuth);
  const sessions = Context.get(context, SessionStore.SessionStore);
  const authority = Context.get(context, DesktopPeerAuthority.DesktopPeerAuthority);
  const minted = Option.getOrThrow(
    yield* mintDesktopPeerBootstrap(
      auth,
      authority,
      makeBinding("a-1", yield* Clock.currentTimeMillis),
    ),
  );
  const { access_token: token } = yield* auth.exchangeBootstrapCredentialForAccessToken(
    minted.credential,
    undefined,
    { deviceType: "desktop" },
  );
  const { sessionId } = yield* sessions.verify(token);
  const origin = HttpServer.formatAddress(
    Context.get(context, HttpServer.HttpServer).address,
  ).replace("0.0.0.0", "127.0.0.1");

  const connect = Effect.fnUntraced(function* (path: string, use: "rpc" | "media") {
    const ticket = yield* sessions.issueWebSocketToken(sessionId, { audience: use });
    const url = new URL(path, origin.replace(/^http/, "ws"));
    url.searchParams.set("wsTicket", ticket.token);
    url.searchParams.set(
      ORCHESTRATION_PROTOCOL_QUERY_PARAM,
      String(ORCHESTRATION_PROTOCOL_VERSION),
    );
    const received: Array<string> = [];
    const socket = yield* Effect.acquireRelease(
      Effect.sync(() => new WebSocket(url)),
      (open) => Effect.sync(() => open.terminate()),
    );
    socket.on("message", (data) => received.push(String(data)));
    const closed = new Promise<number>((resolve) => socket.on("close", resolve));
    yield* Effect.promise(
      () =>
        new Promise<void>((resolve, reject) => {
          socket.once("open", () => resolve());
          socket.once("error", reject);
        }),
    );
    const send = (id: string, tag: string) =>
      Effect.sync(() =>
        socket.send(JSON.stringify({ _tag: "Request", id, tag, payload: null, headers: [] })),
      );
    return { received, closed: Effect.promise(() => closed), send };
  });
  const get = (path: string) =>
    Effect.promise(() =>
      fetch(new URL(path, origin), { headers: { authorization: `Bearer ${token}` } }),
    );
  return { desktop, ticks, slowStarted, finishSlow, sessions, sessionId, connect, get };
});

const activePeers = (sessions: SessionStore.SessionStore["Service"], sessionId: AuthSessionId) =>
  Effect.map(
    sessions.listActive(),
    (list) => list.filter((session) => session.sessionId === sessionId).length,
  );

describe("desktop peer sockets and responses", () => {
  it.live("cuts an active stream on removal and never delivers what was in flight", () =>
    Effect.gen(function* () {
      const server = yield* startServer;
      const socket = yield* server.connect("/ws", "rpc");
      yield* socket.send("1", "ticks");
      yield* Queue.offer(server.ticks, 11);
      yield* Effect.promise(() => expect.poll(() => socket.received.join("\n")).toContain("11"));

      server.desktop.answer = { status: "revoked", reason: "device_removed" };
      yield* Queue.offer(server.ticks, 22);
      yield* socket.closed.pipe(Effect.timeout("5 seconds"));
      expect(socket.received.join("\n")).not.toContain("22");
      expect(yield* activePeers(server.sessions, server.sessionId)).toBe(0);
    }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
  );

  it.live("closes every socket of the session, idle and media ones too, without traffic", () =>
    Effect.gen(function* () {
      const server = yield* startServer;
      const sockets = [
        yield* server.connect("/ws", "rpc"),
        yield* server.connect("/ws", "rpc"),
        yield* server.connect("/media", "media"),
      ];
      server.desktop.answer = { status: "revoked", reason: "signed_out" };
      yield* Effect.forEach(sockets, ({ closed }) => closed, { concurrency: "unbounded" }).pipe(
        Effect.timeout("5 seconds"),
      );
    }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
  );

  it.live("closes a socket during an outage but keeps the session for when it ends", () =>
    Effect.gen(function* () {
      const server = yield* startServer;
      const socket = yield* server.connect("/ws", "rpc");
      server.desktop.answer = { status: "unavailable" };
      yield* socket.send("1", "slow");
      yield* socket.closed.pipe(Effect.timeout("5 seconds"));
      expect(yield* Queue.size(server.slowStarted)).toBe(0);
      expect(yield* activePeers(server.sessions, server.sessionId)).toBe(1);
      server.desktop.answer = { status: "current" };
      yield* server.connect("/ws", "rpc");
    }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
  );

  it.live("withholds an RPC and an HTTP result computed while access ended", () =>
    Effect.gen(function* () {
      const server = yield* startServer;
      const socket = yield* server.connect("/ws", "rpc");
      yield* socket.send("1", "slow");
      const response = yield* Effect.forkChild(server.get("/slow"), { startImmediately: true });
      yield* Queue.take(server.slowStarted);
      yield* Queue.take(server.slowStarted);
      server.desktop.answer = { status: "denied" };
      yield* Deferred.succeed(server.finishSlow, undefined);
      const answered = yield* Fiber.join(response);
      expect(answered.status).toBe(401);
      expect(yield* Effect.promise(() => answered.text())).toBe("");
      yield* socket.closed.pipe(Effect.timeout("5 seconds"));
      expect(socket.received.join("\n")).not.toContain("secret result");
    }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
  );

  it.live("ends a streaming response that has gone quiet", () =>
    Effect.gen(function* () {
      const server = yield* startServer;
      const response = yield* server.get("/stream");
      expect(response.status).toBe(200);
      const reader = response.body!.getReader();
      const first = yield* Effect.promise(() => reader.read());
      expect(new TextDecoder().decode(first.value)).toBe("first");
      server.desktop.answer = { status: "revoked", reason: "company_restricted" };
      const ended = yield* Effect.promise(() =>
        reader.read().then(
          ({ done }) => done,
          () => true,
        ),
      ).pipe(Effect.timeout("5 seconds"));
      expect(ended).toBe(true);
    }).pipe(Effect.scoped, Effect.provide(layerPlatform)),
  );
});

const tested = [
  WS_METHODS.serverProbe,
  WS_METHODS.peerLinksNames,
  WS_METHODS.scheduledTasksRotateWebhookToken,
  WS_METHODS.threadHandoffStart,
  ORCHESTRATION_V2_WS_METHODS.dispatchCommand,
] as const;
const group = WsRpcGroup.omit(
  ...[...WsRpcGroup.requests.keys()].filter(
    (
      tag,
    ): tag is Exclude<keyof typeof RpcAuthorization.RPC_REQUIRED_SCOPES, (typeof tested)[number]> =>
      !(tested as ReadonlyArray<string>).includes(tag),
  ),
);

it.effect("refuses a peer trust, forwarding and lasting credentials its scopes would allow", () =>
  Effect.gen(function* () {
    const marked: Array<string> = [];
    const ran: Array<unknown> = [];
    const sessionId = AuthSessionId.make("peer-session");
    const makeClient = (peer: boolean) =>
      RpcTest.makeClient(group).pipe(
        Effect.provide(
          Layer.mergeAll(
            group.toLayerHandler(WS_METHODS.serverProbe, () =>
              Effect.flatMap(CurrentDesktopPeerSession, (current) =>
                Effect.sync(() => {
                  ran.push(current);
                  return {};
                }),
              ),
            ),
            group.toLayerHandler(WS_METHODS.peerLinksNames, () => Effect.die("reached")),
            group.toLayerHandler(WS_METHODS.scheduledTasksRotateWebhookToken, () =>
              Effect.die("reached"),
            ),
            group.toLayerHandler(WS_METHODS.threadHandoffStart, () => Effect.die("reached")),
            group.toLayerHandler(ORCHESTRATION_V2_WS_METHODS.dispatchCommand, ({ type }) =>
              Effect.sync(() => {
                ran.push(type);
                return { sequence: 1 };
              }),
            ),
            layerAtumRpcAuthorization(AuthDesktopPeerClientScopes, undefined, {
              desktopPeer: peer
                ? {
                    sessionId,
                    markThreads: (ids) => Effect.sync(() => void marked.push(...ids)),
                  }
                : undefined,
            }),
          ),
        ),
      );
    const peer = yield* makeClient(true);
    const refusal = { _tag: "EnvironmentAuthorizationError" };
    expect(yield* peer[WS_METHODS.peerLinksNames]({}).pipe(Effect.flip)).toMatchObject(refusal);
    expect(
      yield* peer[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
        type: "thread.guest-share.close",
        commandId: CommandId.make("c-1"),
        threadId: ThreadId.make("thread-1"),
      } as never).pipe(Effect.flip),
    ).toBeDefined();
    expect(ran).toEqual([]);

    yield* peer[WS_METHODS.serverProbe]({});
    expect(ran).toEqual([sessionId]);
    yield* peer[ORCHESTRATION_V2_WS_METHODS.dispatchCommand]({
      type: "message.dispatch",
      commandId: CommandId.make("c-2"),
      threadId: ThreadId.make("thread-1"),
      messageId: MessageId.make("m-1"),
      text: "hello",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
      dispatchMode: { type: "start_immediately" },
    } as never);
    assert.deepEqual(marked, ["thread-1"]);

    yield* (yield* makeClient(false))[WS_METHODS.serverProbe]({});
    expect(ran.at(-1)).toBeUndefined();
    expect(AuthDesktopPeerClientScopes).toContain(AuthOrchestrationReadScope);
  }).pipe(Effect.scoped),
);
