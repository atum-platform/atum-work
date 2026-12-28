import {
  EnvironmentHttpApi,
  type ExecutionEnvironmentDescriptor,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as HttpRouter from "effect/http/HttpRouter";
import * as HttpServer from "effect/http/HttpServer";
import * as HttpApi from "effect/http-api/HttpApi";
import * as HttpApiBuilder from "effect/http-api/HttpApiBuilder";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as AuthHttp from "../auth/http.ts";
import * as McpOAuth from "../auth/McpOAuth.ts";
import * as McpOAuthHttp from "../auth/mcpOAuthHttp.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as ServerHttp from "../http.ts";
import * as McpHttpServer from "../mcp/McpHttpServer.ts";
import * as McpSessionRegistryTestkit from "../mcp/McpSessionRegistry.testkit.ts";
import * as PeerHttp from "../peer/http.ts";
import * as PeerClientPairing from "../peer/PeerClientPairing.ts";
import * as Sqlite from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as ServerSettings from "../serverSettings.ts";
import { wrapEnvironmentAuthForAtum } from "./environmentAuthWrapper.ts";
import {
  layerAtumMcpClientAuthenticator,
  wrapMcpOAuthForAtum,
} from "./mcpOAuthConsentWrapper.ts";

class AtumPeerTestApi extends HttpApi.make("environment")
  .add(EnvironmentHttpApi.groups.metadata)
  .add(EnvironmentHttpApi.groups.mcpOAuth)
  .add(EnvironmentHttpApi.groups.peerLink) {}

const layerAtumPeerEnvironmentAuth = (prefix: string) => {
  const sqlite = Sqlite.layerMemory;
  const managedPolicy = ManagedPolicy.layerTest();
  const baseDeps = Layer.mergeAll(
    sqlite,
    managedPolicy,
    ServerSettings.layerTest(),
    ServerSecretStore.layer,
    ServerEnvironment.layerIdentity,
  ).pipe(
    Layer.provideMerge(ServerConfig.layerTest(process.cwd(), { prefix })),
    Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );
  return wrapEnvironmentAuthForAtum().pipe(
    Layer.provideMerge(EnvironmentAuth.layer),
    Layer.provideMerge(baseDeps),
    Layer.fresh,
  );
};

/**
 * Like `PeerLinks.testkit.servePeer`, but mounts Atum's `wrapMcpOAuthForAtum` and
 * `layerAtumMcpClientAuthenticator` so `McpHttpServer.nativeConsent.test.ts` tests the live
 * Atum consent layer without touching upstream `McpOAuth.ts` or `PeerLinks.testkit.ts`.
 */
export const serveAtumPeer = Effect.fn("AtumPeerTestkit.serveAtumPeer")(function* <E, R>(
  descriptor: ExecutionEnvironmentDescriptor,
  tools: Layer.Layer<never, E, R>,
) {
    const layerEnvironment = Layer.succeed(ServerEnvironment.ServerEnvironment, {
      getEnvironmentId: Effect.succeed(descriptor.environmentId),
      getDescriptor: Effect.succeed(descriptor),
    });
    const authContext = yield* Layer.build(layerAtumPeerEnvironmentAuth("t3-atum-peer-"));
    const layerRoutes = Layer.mergeAll(
      HttpApiBuilder.layer(AtumPeerTestApi).pipe(
        Layer.provide(
          McpOAuthHttp.layerWithLinkState(() => Effect.succeed({ linked: false })).pipe(
            Layer.provide(wrapMcpOAuthForAtum(McpOAuth.layer)),
          ),
        ),
        Layer.provide(PeerHttp.layer.pipe(Layer.provide(PeerClientPairing.layerIssuer))),
        Layer.provide(ServerHttp.layerServerEnvironmentHttpApi),
        Layer.provide(AuthHttp.layerAuthenticatedAuth),
      ),
      McpHttpServer.layerMcpTransport(tools).pipe(
        Layer.provide(McpSessionRegistryTestkit.layer),
        Layer.provide(layerAtumMcpClientAuthenticator),
      ),
    ).pipe(
      Layer.provide(layerEnvironment),
      Layer.provide(Layer.succeedContext(authContext)),
    );
    yield* HttpRouter.serve(layerRoutes, { disableListenLog: true, disableLogger: true }).pipe(
      Layer.provide(Layer.succeedContext(authContext)),
      Layer.fresh,
      Layer.build,
    );
    const address = (yield* HttpServer.HttpServer).address;
    return {
      url:
        address._tag === "InetAddressV4" || address._tag === "InetAddressV6"
          ? `http://127.0.0.1:${address.port}`
          : "",
      auth: Context.get(authContext, EnvironmentAuth.EnvironmentAuth),
    };
  });
