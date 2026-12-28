import {
  AuthAccessWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthSettingsWriteScope,
  ORCHESTRATION_V2_WS_METHODS,
  RpcScopeAuthorization,
  WS_METHODS,
  type AuthEnvironmentScope,
  type AuthSessionId,
  type OrchestrationV2Command,
  type OrchestrationV2ThreadLaunchInput,
} from "@t3tools/contracts";
import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import type { SqlError } from "effect/sql/SqlError";

import { DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT } from "./environmentAuthWrapper.ts";
import * as RpcAuthorization from "../auth/RpcAuthorization.ts";
import { CurrentDesktopPeerSession } from "./desktopPeer/gate.ts";

/** Strictly allowlisted RPC methods for Desktop Main's loopback bootstrap token. */
const DESKTOP_BOOTSTRAP_LOOPBACK_ALLOWED_RPC_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.subscribeServerConfig,
  WS_METHODS.serverGetConfig,
  WS_METHODS.serverRefreshProviders,
  WS_METHODS.subscribeAuthAccess,
]);

/**
 * Refused to an Atum Desktop peer whatever its scopes: these reach this environment's own links,
 * hand access to someone else, or leave a URL or schedule that keeps working after the peer is gone.
 */
const DESKTOP_PEER_REFUSED_RPC_METHODS: ReadonlySet<string> = new Set([
  WS_METHODS.peerLinksList,
  WS_METHODS.peerLinksNames,
  WS_METHODS.peerLinksLink,
  WS_METHODS.peerLinksUnlink,
  WS_METHODS.peerLinksAnswerRequest,
  WS_METHODS.peerLinksSubscribeThread,
  WS_METHODS.peerLinksThreadHistoryPage,
  WS_METHODS.peerLinksThreadItem,
  WS_METHODS.peerLinksPairClient,
  WS_METHODS.peerLinksPairLink,
  WS_METHODS.threadHandoffOptions,
  WS_METHODS.threadHandoffStart,
  WS_METHODS.threadHandoffCancel,
  WS_METHODS.threadHandoffAdopt,
  WS_METHODS.guestShareCreate,
  WS_METHODS.scheduledTasksUpsert,
  WS_METHODS.scheduledTasksSetEnabled,
  WS_METHODS.scheduledTasksRunNow,
  WS_METHODS.scheduledTasksRotateWebhookToken,
  WS_METHODS.scheduledTasksListWebhookDeliveries,
  WS_METHODS.scheduledTasksGetWebhookDelivery,
  WS_METHODS.cloudGetRelayClientStatus,
  WS_METHODS.cloudInstallRelayClient,
]);

const DESKTOP_PEER_REFUSED_COMMAND_PREFIXES = [
  "delegated_task.remote.",
  "thread.guest-",
  "thread.handoff.",
  "thread.link-origin.",
] as const;

export const WORK_RPC_REQUIRED_SCOPES: Readonly<Record<string, AuthEnvironmentScope>> = {
  [WORK_WS_METHODS.workPanelReport]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelSubscribe]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerConnect]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workPanelBrokerRespond]: AuthOrchestrationOperateScope,
  [WORK_WS_METHODS.workFilesWrite]: AuthFilesystemWriteScope,
  [WORK_WS_METHODS.workFilesListHistory]: AuthFilesystemReadScope,
  [WORK_WS_METHODS.workFilesRestoreHistory]: AuthFilesystemWriteScope,
  [WORK_WS_METHODS.workDesignEditGrant]: AuthFilesystemReadScope,
  [WORK_WS_METHODS.workSettingsGet]: AuthOrchestrationReadScope,
  [WORK_WS_METHODS.workSettingsUpdate]: AuthSettingsWriteScope,
  [WORK_WS_METHODS.workSettingsSubscribe]: AuthOrchestrationReadScope,
};

/** Threads whose agents a call gives something to act on, or undefined when it may not run. */
const threadsDesktopPeerDrives = (
  method: string,
  payload: unknown,
): ReadonlyArray<string> | undefined => {
  if (DESKTOP_PEER_REFUSED_RPC_METHODS.has(method)) return undefined;
  if (method === ORCHESTRATION_V2_WS_METHODS.launchThread) {
    // Without an id the thread could not be marked before its agent starts. Clients always send one.
    const { threadId } = payload as OrchestrationV2ThreadLaunchInput;
    return threadId === undefined ? undefined : [threadId];
  }
  if (method === ORCHESTRATION_V2_WS_METHODS.dispatchCommand) {
    const command = payload as OrchestrationV2Command;
    if (DESKTOP_PEER_REFUSED_COMMAND_PREFIXES.some((prefix) => command.type.startsWith(prefix))) {
      return undefined;
    }
    switch (command.type) {
      case "message.dispatch":
      case "queued-run.edit":
      case "runtime-request.respond":
        return [command.threadId];
      case "delegated_task.request":
        return [command.parentThreadId];
      case "thread.merge_back":
        return [command.targetThreadId];
      default:
        return [];
    }
  }
  return [];
};

export interface DesktopPeerCaller {
  readonly sessionId: AuthSessionId;
  readonly markThreads: (threadIds: ReadonlyArray<string>) => Effect.Effect<void, SqlError>;
}

/**
 * Wraps upstream `RpcAuthorization.layer` with Work RPC scopes, Desktop loopback bootstrap
 * allowlisting, and Desktop Peer method/command fencing + `CurrentDesktopPeerSession` binding,
 * keeping `apps/server/src/auth/RpcAuthorization.ts` byte-identical to `v0.1.17`.
 */
export const layerAtumRpcAuthorization = (
  scopes: ReadonlyArray<AuthEnvironmentScope>,
  onAuthorized?: (method: string, payload: unknown) => Effect.Effect<void>,
  options?: { readonly subject?: string; readonly desktopPeer?: DesktopPeerCaller | undefined },
) => {
  const baseLayer = RpcAuthorization.layer(scopes, onAuthorized);
  return Layer.effect(
    RpcScopeAuthorization,
    Effect.map(RpcScopeAuthorization, (base) => (effect, rpcOptions) => {
      const { rpc, payload } = rpcOptions;
      if (
        options?.subject === DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT &&
        !DESKTOP_BOOTSTRAP_LOOPBACK_ALLOWED_RPC_METHODS.has(rpc._tag)
      ) {
        return Effect.fail(RpcAuthorization.rpcAuthorizationError(AuthOrchestrationOperateScope));
      }

      if (
        rpc._tag === ORCHESTRATION_V2_WS_METHODS.launchThread &&
        (payload as OrchestrationV2ThreadLaunchInput | undefined)?.workFormat !== undefined &&
        !scopes.includes(AuthFilesystemWriteScope)
      ) {
        return Effect.fail(RpcAuthorization.rpcAuthorizationError(AuthFilesystemWriteScope));
      }

      if (
        rpc._tag === WORK_WS_METHODS.workEnvironmentCapabilities ||
        rpc._tag === WORK_WS_METHODS.workProvidersFreshness
      ) {
        return onAuthorized === undefined
          ? effect
          : Effect.tap(effect, () => onAuthorized(rpc._tag, payload));
      }

      const workScope = WORK_RPC_REQUIRED_SCOPES[rpc._tag];
      const authorized =
        workScope !== undefined
          ? scopes.includes(workScope)
            ? onAuthorized === undefined
              ? effect
              : Effect.tap(effect, () => onAuthorized(rpc._tag, payload))
            : Effect.fail(RpcAuthorization.rpcAuthorizationError(workScope))
          : base(effect, rpcOptions);

      const peer = options?.desktopPeer;
      if (peer === undefined) return authorized;
      const driven = threadsDesktopPeerDrives(rpc._tag, payload);
      if (driven === undefined) {
        return Effect.fail(RpcAuthorization.rpcAuthorizationError(AuthAccessWriteScope));
      }
      return peer
        .markThreads(driven)
        .pipe(
          Effect.orDie,
          Effect.andThen(authorized),
          Effect.provideService(CurrentDesktopPeerSession, peer.sessionId),
        );
    }),
  ).pipe(Layer.provide(baseLayer));
};
