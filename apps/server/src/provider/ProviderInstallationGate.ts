import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

// Executions share `room` and an update drains it. A Semaphore lets a smaller request overtake a
// waiting larger one, so an update first holds `turnstile` and new executions queue behind it.
interface InstanceGate {
  readonly turnstile: Semaphore.Semaphore;
  readonly room: Semaphore.Semaphore;
}

const ROOM_PERMITS = Number.MAX_SAFE_INTEGER;

/**
 * Turns hold the room for their whole run, which can be long or wait on new work on the same
 * installation (a parent turn awaiting a delegated child). An update therefore excludes new work
 * only this long while it waits for running work to finish, then steps aside and reports busy.
 */
export const DEFAULT_UPDATE_DRAIN_TIMEOUT = Duration.seconds(30);

export class ProviderInstallationBusyError extends Schema.TaggedError<ProviderInstallationBusyError>()(
  "ProviderInstallationBusyError",
  {
    instanceIds: Schema.Array(Schema.String),
  },
) {
  override get message(): string {
    return "Provider work is still running on this installation. The update will be retried once it finishes.";
  }
}

export class ProviderInstallationGate extends Context.Service<
  ProviderInstallationGate,
  {
    /** Runs provider work once no update of the instance's installation is running or waiting. */
    readonly execute: <A, E, R>(
      instanceId: ProviderInstanceId,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E, R>;
    /**
     * Holds the instance's installation until the caller's scope closes, for work that outlives one
     * effect (a provider turn). Waits like `execute` while an update runs or waits.
     */
    readonly hold: (instanceId: ProviderInstanceId) => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Runs an installation update after the instances' in-flight work, excluding new work. Fails
     * with `ProviderInstallationBusyError`, without running it, when that work outlasts the drain.
     */
    readonly update: <A, E, R>(
      instanceIds: ReadonlyArray<ProviderInstanceId>,
      effect: Effect.Effect<A, E, R>,
    ) => Effect.Effect<A, E | ProviderInstallationBusyError, R>;
  }
>()("t3/provider/ProviderInstallationGate") {}

export const make = (options?: { readonly updateDrainTimeout?: Duration.Input }) => {
  const drainTimeout = options?.updateDrainTimeout ?? DEFAULT_UPDATE_DRAIN_TIMEOUT;
  // Instances are few and configured, so their gates are kept for the server's lifetime.
  const gates = new Map<ProviderInstanceId, InstanceGate>();
  const gateFor = (instanceId: ProviderInstanceId) =>
    Effect.sync(() => {
      const existing = gates.get(instanceId);
      if (existing) return existing;
      const gate = {
        turnstile: Semaphore.makeUnsafe(1),
        room: Semaphore.makeUnsafe(ROOM_PERMITS),
      };
      gates.set(instanceId, gate);
      return gate;
    });

  const execute = Effect.fn("ProviderInstallationGate.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
  ) {
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermits(1)(effect);
  });

  const hold = Effect.fn("ProviderInstallationGate.hold")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    // Takes the permit and registers its release in one step, so an interrupt cannot leak it.
    yield* gate.room.takeScoped(1);
  });

  const update = Effect.fn("ProviderInstallationGate.update")(function* <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
  ) {
    // A stable order keeps two updates that share instances from deadlocking.
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    // Permits drained before a timeout stay in `drainScope`, so stepping aside returns them all.
    const drainThenRun: Effect.Effect<A, E | ProviderInstallationBusyError, R> =
      Effect.acquireUseRelease(
        Scope.make(),
        (drainScope) =>
          Effect.gen(function* () {
            const drained = yield* Effect.forEach(
              instanceGates,
              (gate) => gate.room.takeScoped(ROOM_PERMITS),
              { discard: true },
            ).pipe(
              Effect.provideService(Scope.Scope, drainScope),
              Effect.timeoutOption(drainTimeout),
            );
            if (Option.isNone(drained)) {
              return yield* new ProviderInstallationBusyError({ instanceIds: [...instanceIds] });
            }
            return yield* effect;
          }),
        (drainScope) => Scope.close(drainScope, Exit.void),
      );
    return yield* instanceGates.reduceRight(
      (inner, gate) => gate.turnstile.withPermits(1)(inner),
      drainThenRun,
    );
  });

  return ProviderInstallationGate.of({ execute, hold, update });
};

export const layer = Layer.sync(ProviderInstallationGate, () => make());
