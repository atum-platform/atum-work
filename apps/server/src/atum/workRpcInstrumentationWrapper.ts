import { WORK_WS_METHODS } from "@t3tools/shared/workRpc";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import { rpcRequestDuration, rpcRequestsTotal, withMetrics } from "../observability/Metrics.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";

export const WORK_RPC_AGGREGATES: Readonly<Record<string, string>> = {
  [WORK_WS_METHODS.workPanelReport]: "orchestrationV2",
  [WORK_WS_METHODS.workPanelSubscribe]: "orchestrationV2",
  [WORK_WS_METHODS.workPanelBrokerConnect]: "orchestrationV2",
  [WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles]: "orchestrationV2",
  [WORK_WS_METHODS.workPanelBrokerRespond]: "orchestrationV2",
  [WORK_WS_METHODS.workFilesWrite]: "workspace",
  [WORK_WS_METHODS.workFilesListHistory]: "workspace",
  [WORK_WS_METHODS.workFilesRestoreHistory]: "workspace",
  [WORK_WS_METHODS.workDesignEditGrant]: "workspace",
  [WORK_WS_METHODS.workEnvironmentCapabilities]: "server",
  [WORK_WS_METHODS.workProvidersFreshness]: "server",
  [WORK_WS_METHODS.workSettingsGet]: "server",
  [WORK_WS_METHODS.workSettingsUpdate]: "server",
  [WORK_WS_METHODS.workSettingsSubscribe]: "server",
};

const RPC_SPAN_PREFIX = "ws.rpc";
const DEFAULT_RPC_SPAN_ATTRIBUTES = {
  "rpc.transport": "websocket",
  "rpc.system": "effect-rpc",
} as const;
const MAX_USER_AGENT_LENGTH = 256;

/**
 * Wraps upstream `RpcInstrumentation.makeRpcInstrumentationLayer` to instrument fork-owned
 * `WS_METHODS.work*` RPCs with their aggregate labels while keeping upstream
 * `apps/server/src/observability/RpcInstrumentation.ts` byte-identical to `v0.1.17`.
 */
export const makeAtumRpcInstrumentationLayer = (client: {
  readonly userAgent: string | undefined;
  readonly surface: string | undefined;
}) => {
  const baseLayer = RpcInstrumentation.makeRpcInstrumentationLayer(client);
  const connectionAttributes = {
    ...DEFAULT_RPC_SPAN_ATTRIBUTES,
    ...(client.userAgent
      ? { "user_agent.original": client.userAgent.slice(0, MAX_USER_AGENT_LENGTH) }
      : {}),
    ...(client.surface === undefined ? {} : { "t3.client.surface": client.surface }),
  };
  return Layer.effect(
    RpcInstrumentation.RpcInstrumentation,
    Effect.map(RpcInstrumentation.RpcInstrumentation, (base) => (effect, options) => {
      const aggregate = WORK_RPC_AGGREGATES[options.rpc._tag];
      if (aggregate === undefined) {
        return base(effect, options);
      }
      const method = options.rpc._tag;
      const measured = effect.pipe(
        withMetrics({
          counter: rpcRequestsTotal,
          timer: rpcRequestDuration,
          attributes: { method },
        }),
      );
      return Effect.currentParentSpan.pipe(
        Effect.option,
        Effect.flatMap((connection) =>
          measured.pipe(
            Effect.withSpan(`${RPC_SPAN_PREFIX}.${method}`, {
              root: true,
              links: Option.match(connection, {
                onNone: () => [],
                onSome: (span) => [{ span, attributes: {} }],
              }),
              attributes: {
                ...connectionAttributes,
                "rpc.method": method,
                "rpc.aggregate": aggregate,
              },
            }),
          ),
        ),
      );
    }),
  ).pipe(Layer.provide(baseLayer));
};
