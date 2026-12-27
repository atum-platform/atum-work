import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ServerEnvironment from "../environment/ServerEnvironment.ts";

export const ATUM_SERVER_CAPABILITIES = {
  workStarters: true,
  binaryFileWrites: true,
  loopbackBootstrapAuth: true,
} as const;

/**
 * Wraps upstream `ServerEnvironment` to advertise Atum-Work capabilities
 * (`workStarters`, `binaryFileWrites`, `loopbackBootstrapAuth`) while keeping
 * `apps/server/src/environment/ServerEnvironment.ts` untouched upstream.
 */
export function wrapServerEnvironmentForAtum<ROut, E, R>(
  baseLayer: Layer.Layer<ROut | ServerEnvironment.ServerEnvironment, E, R>,
): Layer.Layer<ROut | ServerEnvironment.ServerEnvironment, E, R> {
  return Layer.effect(
    ServerEnvironment.ServerEnvironment,
    Effect.gen(function* () {
      const base = yield* ServerEnvironment.ServerEnvironment;
      return ServerEnvironment.ServerEnvironment.of({
        ...base,
        getDescriptor: base.getDescriptor.pipe(
          Effect.map((descriptor) => ({
            ...descriptor,
            capabilities: {
              ...descriptor.capabilities,
              ...ATUM_SERVER_CAPABILITIES,
            },
          })),
        ),
      });
    }),
  ).pipe(Layer.provideMerge(baseLayer)) as Layer.Layer<
    ROut | ServerEnvironment.ServerEnvironment,
    E,
    R
  >;
}
