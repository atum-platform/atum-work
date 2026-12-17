import { AuthStandardClientScopes } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AtumConnectorConfig from "../../mcp/toolkits/atum/config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { CompanyMode } from "../company/companyMode.ts";
import { makeDesktopPeerConnector } from "./connector.ts";
import { makeDesktopPeerRoute, type DesktopPeerBootstrap } from "./exchange.ts";
import {
  DESKTOP_PEER_LIMITS,
  DESKTOP_PEER_PAIRING_SUBJECT,
  isDesktopPeerEnvEnabled,
} from "./protocol.ts";

/** Pairing credential the caller trades at `POST /oauth/token`, like any one-time pairing link. */
export const mintDesktopPeerBootstrap = (
  auth: EnvironmentAuth.EnvironmentAuth["Service"],
  callerDeviceServiceId: string,
) =>
  auth
    .createPairingLink({
      ttl: Duration.millis(DESKTOP_PEER_LIMITS.bootstrapTtlMs),
      scopes: AuthStandardClientScopes,
      subject: DESKTOP_PEER_PAIRING_SUBJECT,
      label: `Atum Desktop peer ${callerDeviceServiceId}`,
    })
    .pipe(
      Effect.map((issued): DesktopPeerBootstrap => ({
        credential: issued.credential,
        expiresAtMs: issued.expiresAt.epochMilliseconds,
      })),
    );

/**
 * Mounted only with `ATUM_WORK_DESKTOP_PEER_ENABLED=1`, outside company mode and without a managed
 * policy. Otherwise no route exists, so the path answers the router's 404.
 */
export const layer = Layer.unwrap(
  Effect.gen(function* () {
    const companyMode = yield* CompanyMode;
    const policy = yield* ManagedPolicy.ManagedPolicy;
    if (!isDesktopPeerEnvEnabled() || companyMode.isCompanyMode || policy.document !== undefined) {
      return Layer.empty;
    }
    const auth = yield* EnvironmentAuth.EnvironmentAuth;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    return makeDesktopPeerRoute({
      enabled: true,
      connector: makeDesktopPeerConnector({
        connectorUrl: AtumConnectorConfig.toolsEndpoint ?? AtumConnectorConfig.endpoint,
        connectorToken: AtumConnectorConfig.token,
      }),
      environmentId: serverEnvironment.getEnvironmentId,
      mintBootstrap: ({ callerDeviceServiceId }) =>
        mintDesktopPeerBootstrap(auth, callerDeviceServiceId),
    });
  }),
);
