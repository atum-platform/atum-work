import type * as Layer from "effect/Layer";

import type * as ServerEnvironment from "../environment/ServerEnvironment.ts";

export const ATUM_SERVER_CAPABILITIES = {
  workStarters: true,
  binaryFileWrites: true,
  loopbackBootstrapAuth: true,
} as const;

/**
 * Keeps upstream `ServerEnvironment` descriptor wire payloads 100% schema-valid against `v0.1.17`
 * `ExecutionEnvironmentCapabilities`; Atum capabilities are served over the dedicated
 * `work.environment.capabilities` Work RPC on `WorkWsRpcGroup`.
 */
export function wrapServerEnvironmentForAtum<ROut, E, R>(
  baseLayer: Layer.Layer<ROut | ServerEnvironment.ServerEnvironment, E, R>,
): Layer.Layer<ROut | ServerEnvironment.ServerEnvironment, E, R> {
  return baseLayer;
}
