import { AuthDesktopPeerClientScopes } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as EnvironmentAuth from "../../auth/EnvironmentAuth.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as AtumConnectorConfig from "../../mcp/toolkits/atum/config.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import { CompanyMode } from "../company/companyMode.ts";
import * as DesktopPeerAuthority from "./authority.ts";
import { CurrentDesktopPeerConnector } from "./connector.ts";
import { DesktopPeerSessionManager } from "./sessionStoreWrapper.ts";
import {
  makeDesktopPeerRevokeRoute,
  makeDesktopPeerRoute,
  type DesktopPeerBootstrap,
} from "./exchange.ts";
import {
  DESKTOP_PEER_LIMITS,
  DESKTOP_PEER_PAIRING_SUBJECT,
  type DesktopPeerBinding,
  isDesktopPeerEnvEnabled,
} from "./protocol.ts";

/**
 * Pairing credential the caller trades at `POST /oauth/token`, like any one-time pairing link, stored
 * with the verified binding. None when the assertion was used before.
 */
export const mintDesktopPeerBootstrap = Effect.fn("desktopPeer.mintBootstrap")(function* (
  auth: Pick<EnvironmentAuth.EnvironmentAuth["Service"], "createPairingLink">,
  authority: Pick<DesktopPeerAuthority.DesktopPeerAuthority["Service"], "bindGrant">,
  binding: DesktopPeerBinding,
) {
  const remainingMs = binding.expiresAt - (yield* Clock.currentTimeMillis);
  const issued = yield* authority.bindGrant(
    binding,
    auth.createPairingLink({
      ttl: Duration.millis(Math.min(DESKTOP_PEER_LIMITS.bootstrapTtlMs, Math.max(remainingMs, 1))),
      scopes: AuthDesktopPeerClientScopes,
      subject: DESKTOP_PEER_PAIRING_SUBJECT,
      label: `Atum Desktop peer ${binding.callerId}`,
    }),
  );
  return Option.map(issued, (link): DesktopPeerBootstrap => ({
    credential: link.credential,
    expiresAtMs: link.expiresAt.epochMilliseconds,
  }));
});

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
    const authority = yield* DesktopPeerAuthority.DesktopPeerAuthority;
    const desktopPeerSessions = yield* DesktopPeerSessionManager;
    const serverEnvironment = yield* ServerEnvironment.ServerEnvironment;
    return Layer.mergeAll(
      makeDesktopPeerRoute({
        enabled: true,
        connector: yield* CurrentDesktopPeerConnector,
        environmentId: serverEnvironment.getEnvironmentId,
        mintBootstrap: (binding) => mintDesktopPeerBootstrap(auth, authority, binding),
      }),
      makeDesktopPeerRevokeRoute({
        connectorToken: AtumConnectorConfig.token,
        endPeers: desktopPeerSessions.endDesktopPeers,
      }),
      Layer.effectDiscard(
        Effect.sleep(Duration.millis(DESKTOP_PEER_LIMITS.reconcileMs)).pipe(
          Effect.andThen(
            desktopPeerSessions.reconcileDesktopPeers.pipe(
              Effect.repeat(Schedule.spaced(DESKTOP_PEER_LIMITS.reconcileMs)),
            ),
          ),
          Effect.forkScoped,
        ),
      ),
    );
  }),
);
