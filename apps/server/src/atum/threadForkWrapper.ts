import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";

/**
 * Wrap `ThreadForkServiceV2` so forked threads never inherit Atum's `hidden` flag from hidden
 * relay/background source threads, keeping upstream `ThreadForkService.ts` byte-identical to `v0.1.17`.
 */
export const wrapThreadForkService = <E, R>(
  baseLayer: Layer.Layer<ThreadForkService.ThreadForkServiceV2, E, R>,
): Layer.Layer<ThreadForkService.ThreadForkServiceV2, E, R> =>
  Layer.effect(
    ThreadForkService.ThreadForkServiceV2,
    Effect.map(ThreadForkService.ThreadForkServiceV2, (base) =>
      ThreadForkService.ThreadForkServiceV2.of({
        ...base,
        plan: Effect.fn("ThreadForkServiceV2.atumPlan")(function* (input) {
          const planned = yield* base.plan(input);
          const { hidden: _hidden, ...targetThread } = planned.targetThread;
          return {
            ...planned,
            targetThread,
          };
        }),
      }),
    ),
  ).pipe(Layer.provide(baseLayer));
