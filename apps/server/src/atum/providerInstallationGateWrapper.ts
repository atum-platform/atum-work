import type { ProviderInstanceId } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";

import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import { fileInstallingMarker } from "../provider/providerMaintenanceCommandCoordinator.ts";

interface RunningSession {
  readonly scope: Scope.Scope;
  readonly requestIdleRelease: Deferred.Deferred<void>;
  readonly closed: Deferred.Deferred<void>;
}

interface InstanceGate {
  readonly turnstile: Semaphore.Semaphore;
  readonly room: Semaphore.Semaphore;
  readonly sessions: Set<RunningSession>;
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

export class AtumInstallationHold extends Context.Service<
  AtumInstallationHold,
  {
    readonly hold: (instanceId: ProviderInstanceId) => Effect.Effect<void, never, Scope.Scope>;
  }
>()("t3/atum/AtumInstallationHold") {}

const holdByGate = new WeakMap<
  ProviderInstallationGate.ProviderInstallationGate["Service"],
  (instanceId: ProviderInstanceId) => Effect.Effect<void, never, Scope.Scope>
>();

/**
 * Acquires an installation hold on an Atum-wrapped `ProviderInstallationGate`, or succeeds
 * immediately when running under a plain upstream test stub.
 */
export const holdProviderInstallation = (
  gate: ProviderInstallationGate.ProviderInstallationGate["Service"],
  instanceId: ProviderInstanceId,
): Effect.Effect<void, never, Scope.Scope> => {
  const hold = holdByGate.get(gate);
  return hold === undefined ? Effect.void : hold(instanceId);
};

export interface AtumProviderInstallationGate
  extends Omit<ProviderInstallationGate.ProviderInstallationGate["Service"], "update"> {
  readonly hold: (instanceId: ProviderInstanceId) => Effect.Effect<void, never, Scope.Scope>;
  readonly update: <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
    installation?: ProviderInstallationGate.LocatedInstallation | null,
  ) => Effect.Effect<A, E | ProviderInstallationBusyError, R>;
}

/**
 * Builds an Atum `ProviderInstallationGate` with `hold`, `ProviderInstallationBusyError`, and
 * `DEFAULT_UPDATE_DRAIN_TIMEOUT`, keeping upstream `apps/server/src/provider/ProviderInstallationGate.ts`
 * byte-identical to `v0.1.17`.
 */
export const makeAtumInstallationGate = (
  markerOrOptions?:
    | ProviderInstallationGate.InstallingMarker
    | { readonly updateDrainTimeout?: Duration.Input },
  maybeOptions?: { readonly updateDrainTimeout?: Duration.Input },
): AtumProviderInstallationGate => {
  const marker =
    markerOrOptions !== undefined && "isInstalling" in markerOrOptions
      ? markerOrOptions
      : fileInstallingMarker();
  const options =
    markerOrOptions !== undefined && !("isInstalling" in markerOrOptions)
      ? markerOrOptions
      : maybeOptions;
  const drainTimeout = options?.updateDrainTimeout ?? DEFAULT_UPDATE_DRAIN_TIMEOUT;

  const gates = new Map<ProviderInstanceId, InstanceGate>();
  const gateFor = (instanceId: ProviderInstanceId) =>
    Effect.sync(() => {
      let gate = gates.get(instanceId);
      if (gate === undefined) {
        gate = {
          turnstile: Semaphore.makeUnsafe(1),
          room: Semaphore.makeUnsafe(ROOM_PERMITS),
          sessions: new Set(),
        };
        gates.set(instanceId, gate);
      }
      return gate;
    });

  let resolveInstallation: (
    instanceId: ProviderInstanceId,
  ) => Effect.Effect<ProviderInstallationGate.Installation | null> = () => Effect.succeed(null);

  const waitForExternalInstall = (instanceId: ProviderInstanceId) =>
    resolveInstallation(instanceId).pipe(
      Effect.flatMap((installation) =>
        installation === null
          ? Effect.void
          : marker.isInstalling(installation).pipe(
              Effect.repeat({
                schedule: Schedule.spaced("200 millis"),
                while: (installing) => installing,
              }),
              Effect.asVoid,
            ),
      ),
    );

  const execute = Effect.fn("ProviderInstallationGate.atum.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
    session?: RunningSession,
  ) {
    const gate = yield* gateFor(instanceId);
    yield* waitForExternalInstall(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermits(1)(
      session === undefined
        ? effect
        : Effect.acquireUseRelease(
            Effect.sync(() => {
              gate.sessions.add(session);
            }),
            () => effect,
            () =>
              Effect.sync(() => {
                gate.sessions.delete(session);
              }),
          ),
    );
  });

  const hold = Effect.fn("ProviderInstallationGate.atum.hold")(function* (
    instanceId: ProviderInstanceId,
  ) {
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    yield* gate.room.takeScoped(1);
  });

  const update = Effect.fn("ProviderInstallationGate.atum.update")(function* <A, E, R>(
    instanceIds: ReadonlyArray<ProviderInstanceId>,
    effect: Effect.Effect<A, E, R>,
    installation?: ProviderInstallationGate.LocatedInstallation | null,
  ) {
    const uniqueIds = Array.from(new Set(instanceIds)).toSorted();
    const instanceGates = yield* Effect.forEach(uniqueIds, gateFor);
    const marked =
      installation != null
        ? Effect.scoped(Effect.andThen(marker.hold(installation), effect))
        : effect;
    const drainSessions = Effect.gen(function* () {
      const sessions = instanceGates.flatMap((gate) => Array.from(gate.sessions));
      for (const session of sessions) {
        yield* Deferred.succeed(session.requestIdleRelease, undefined);
      }
      for (const session of sessions) yield* Deferred.await(session.closed);
    });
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
            yield* drainSessions;
            return yield* marked;
          }),
        (drainScope) => Scope.close(drainScope, Exit.void),
      );
    return yield* instanceGates.reduceRight(
      (inner, gate) => gate.turnstile.withPermits(1)(inner),
      drainThenRun,
    );
  });

  const setInstallationResolver = (
    resolve: (
      instanceId: ProviderInstanceId,
    ) => Effect.Effect<ProviderInstallationGate.Installation | null>,
  ) =>
    Effect.sync(() => {
      resolveInstallation = resolve;
    });

  const service: AtumProviderInstallationGate = {
    execute,
    hold,
    update,
    setInstallationResolver,
  };
  holdByGate.set(
    service as unknown as ProviderInstallationGate.ProviderInstallationGate["Service"],
    hold,
  );
  return service;
};

export const layerAtumInstallationGate = Layer.syncContext(() => {
  const gate = makeAtumInstallationGate(fileInstallingMarker());
  return Context.make(
    ProviderInstallationGate.ProviderInstallationGate,
    gate as unknown as ProviderInstallationGate.ProviderInstallationGate["Service"],
  ).pipe(Context.add(AtumInstallationHold, AtumInstallationHold.of({ hold: gate.hold })));
});
