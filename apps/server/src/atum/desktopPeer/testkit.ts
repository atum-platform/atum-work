import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { wrapEnvironmentAuthForAtum } from "../environmentAuthWrapper.ts";
import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { CurrentDesktopPeerConnector, type DesktopPeerConnector } from "./connector.ts";
import type { DesktopPeerAction, DesktopPeerAdmission, DesktopPeerBinding } from "./protocol.ts";

export const TARGET_ENVIRONMENT_ID = "5b0c7e6e-9f43-4a55-8a1f-2f6d0c1b7a01";

export const makeBinding = (
  assertionId: string,
  nowMs: number,
  overrides: Partial<DesktopPeerBinding> = {},
): DesktopPeerBinding => ({
  assertionId,
  owner: "0d9f3f1c-1111-4c1e-9d10-000000000001",
  callerKind: "desktop",
  callerId: "0d9f3f1c-2222-4c1e-9d10-000000000002",
  callerEnrollmentEpoch: 4,
  targetDeviceId: "0d9f3f1c-3333-4c1e-9d10-000000000003",
  targetEnrollmentEpoch: 7,
  targetRouteEpoch: 9,
  targetEnvironmentId: TARGET_ENVIRONMENT_ID,
  expiresAt: nowMs + 60_000,
  ...overrides,
});

/** A Desktop whose answer a test changes, and which records what it was asked. */
export const makeFakeDesktop = () => {
  const asked: Array<{ readonly action: DesktopPeerAction; readonly binding: DesktopPeerBinding }> =
    [];
  const desktop = {
    asked,
    answer: { status: "current" } as DesktopPeerAdmission,
    /** Runs while a check is in flight, before it answers. */
    before: Effect.void as Effect.Effect<void>,
  };
  const connector: DesktopPeerConnector = {
    verify: () => Effect.succeed({ ok: false, status: 401 }),
    check: (input) =>
      Effect.suspend(() => {
        asked.push(input);
        return desktop.before;
      }).pipe(Effect.andThen(Effect.sync(() => desktop.answer))),
  };
  return { desktop, connector };
};

/** The real auth stack over `database`, asking `connector`. */
export const layerAuth = (
  connector: DesktopPeerConnector | null,
  options: { readonly baseDir?: string; readonly databasePath?: string } = {},
) =>
  wrapEnvironmentAuthForAtum().pipe(
    Layer.provide(Layer.succeed(CurrentDesktopPeerConnector, connector)),
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(
      options.databasePath === undefined
        ? SqlitePersistence.layerMemory
        : SqlitePersistence.layerFromPath(options.databasePath),
    ),
    Layer.provideMerge(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provideMerge(
      ServerConfig.layerTest(process.cwd(), options.baseDir ?? { prefix: "t3-desktop-peer-test-" }),
    ),
  );
