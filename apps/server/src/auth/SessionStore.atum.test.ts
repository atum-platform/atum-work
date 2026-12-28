import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import {
  AtumPendingNativeForwardConsent,
  wrapSessionStoreForAtum,
  type AuthClientMetadataWithConsent,
} from "../atum/desktopPeer/sessionStoreWrapper.ts";
import * as ServerSecretStore from "./ServerSecretStore.ts";
import * as SessionStore from "./SessionStore.ts";

const layerSessionStore = () =>
  wrapSessionStoreForAtum(SessionStore.layer).pipe(
    Layer.provide(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(
      Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
        getEnvironmentId: Effect.succeed(EnvironmentId.make("test-environment")),
      }),
    ),
    Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "t3-auth-session-atum-test-" })),
  );

it.layer(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))(
  "SessionStore.layer (Atum)",
  (it) => {
    it.effect(
      "persists native consent in the existing session and revokes it with that session",
      () =>
        Effect.gen(function* () {
          const sessions = yield* SessionStore.SessionStore;
          const consent = "decoy-native-consent";
          const issued = yield* sessions
            .issue({
              subject: "mcp-client",
              client: { deviceType: "bot" },
            })
            .pipe(Effect.provideService(AtumPendingNativeForwardConsent, consent));
          const verified = yield* sessions.verify(issued.token);
          expect((verified.client as AuthClientMetadataWithConsent).nativeForwardConsent).toBe(
            consent,
          );
          yield* sessions.revoke(issued.sessionId);
          expect((yield* Effect.flip(sessions.verify(issued.token)))._tag).toBeDefined();
        }).pipe(Effect.provide(layerSessionStore())),
    );
  },
);
