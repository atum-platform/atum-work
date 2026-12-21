import type { ProviderInstanceId } from "@t3tools/contracts";
import type { ProviderMaintenanceCapabilities } from "@t3tools/provider-core/server/maintenanceResolver";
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

import { fileInstallingMarker } from "./providerMaintenanceCommandCoordinator.ts";

interface RunningSession {
  readonly scope: Scope.Scope;
  readonly requestIdleRelease: Deferred.Deferred<void>;
  readonly closed: Deferred.Deferred<void>;
}

// Executions share `room` and an update drains it. A Semaphore lets a smaller request overtake a
// waiting larger one, so an update first holds `turnstile` and new executions queue behind it.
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

/** One driver's CLI at one location; a `null` location matches the driver's CLI anywhere. */
export interface Installation {
  readonly provider: string;
  readonly location: string | null;
}

/** An installation an update replaces, which always has a location. */
export type LocatedInstallation = Installation & { readonly location: string };

/** Tells other T3 servers on this machine that an installation is being replaced. */
export interface InstallingMarker {
  readonly isInstalling: (installation: Installation) => Effect.Effect<boolean>;
  readonly hold: (installation: LocatedInstallation) => Effect.Effect<void, never, Scope.Scope>;
}

export class ProviderInstallationGate extends Context.Service<
  ProviderInstallationGate,
  {
    /** Runs provider work once no update of the instance's installation is running or waiting. */
    readonly execute: <A, E, R>(
      instanceId: ProviderInstanceId,
      effect: Effect.Effect<A, E, R>,
      session?: RunningSession,
    ) => Effect.Effect<A, E, R>;
    /**
     * Holds the instance's installation until the caller's scope closes, for work that outlives one
     * effect (a provider turn). Waits like `execute` while an update runs or waits.
     */
    readonly hold: (instanceId: ProviderInstanceId) => Effect.Effect<void, never, Scope.Scope>;
    /**
     * Runs an installation update after the instances' in-flight work, excluding new work. Naming
     * the `installation` also holds back new work on other T3 servers on this machine. Fails with
     * `ProviderInstallationBusyError`, without running it, when that work outlasts the drain.
     */
    readonly update: <A, E, R>(
      instanceIds: ReadonlyArray<ProviderInstanceId>,
      effect: Effect.Effect<A, E, R>,
      installation?: LocatedInstallation | null,
    ) => Effect.Effect<A, E | ProviderInstallationBusyError, R>;
    /** Names the installation an instance runs, so `execute` can wait for another server's update. */
    readonly setInstallationResolver: (
      resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
    ) => Effect.Effect<void>;
  }
>()("t3/provider/ProviderInstallationGate") {}

type MaintenanceIdentity = Pick<
  ProviderMaintenanceCapabilities,
  "provider" | "update" | "commandPath"
>;

// Keyed by driver, not package: a driver whose version probe fails cannot name its package.
const installation = <Location extends string | null>(
  capabilities: MaintenanceIdentity,
  location: Location,
) => ({ provider: capabilities.provider, location });

/** The installation a command update replaces, named as the resolver names its command. */
export const installingIdentity = (capabilities: MaintenanceIdentity): LocatedInstallation | null =>
  capabilities.update
    ? installation(capabilities, capabilities.commandPath ?? capabilities.update.lockKey)
    : null;

/**
 * The installation an instance launches. A CLI not found now may be one an update is replacing, so
 * it waits on that package at any location: its launch would fail anyway.
 */
export const launchedInstallation = (
  capabilities: MaintenanceIdentity &
    Pick<ProviderMaintenanceCapabilities, "managedUpdate" | "installPath">,
): Installation | null => {
  if (capabilities.commandPath !== undefined) {
    return installation(capabilities, capabilities.commandPath);
  }
  const found =
    capabilities.update !== null ||
    capabilities.managedUpdate !== undefined ||
    capabilities.installPath !== undefined;
  return found ? installingIdentity(capabilities) : installation(capabilities, null);
};

export const make = (
  markerOrOptions?:
    | InstallingMarker
    | { readonly updateDrainTimeout?: Duration.Input },
  maybeOptions?: { readonly updateDrainTimeout?: Duration.Input },
) => {
  const marker =
    markerOrOptions !== undefined && "isInstalling" in markerOrOptions
      ? markerOrOptions
      : fileInstallingMarker();
  const options =
    markerOrOptions !== undefined && !("isInstalling" in markerOrOptions)
      ? markerOrOptions
      : maybeOptions;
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
        sessions: new Set<RunningSession>(),
      };
      gates.set(instanceId, gate);
      return gate;
    });
  let resolveInstallation = (_instanceId: ProviderInstanceId): Effect.Effect<Installation | null> =>
    Effect.succeed(null);

  const execute = Effect.fn("ProviderInstallationGate.execute")(function* <A, E, R>(
    instanceId: ProviderInstanceId,
    effect: Effect.Effect<A, E, R>,
    session?: RunningSession,
  ) {
    // Waited for before taking a permit, so this server's own update can still drain its work.
    const installation = yield* resolveInstallation(instanceId);
    if (installation !== null) {
      yield* marker.isInstalling(installation).pipe(
        Effect.repeat({
          while: (installing) => installing,
          schedule: Schedule.spaced("1 second"),
        }),
      );
    }
    const gate = yield* gateFor(instanceId);
    yield* gate.turnstile.withPermits(1)(Effect.void);
    return yield* gate.room.withPermit(
      session === undefined
        ? effect
        : Effect.gen(function* () {
            gate.sessions.add(session);
            yield* Scope.addFinalizer(
              session.scope,
              Effect.sync(() => gate.sessions.delete(session)),
            );
            return yield* effect;
          }),
    );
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
    installation?: LocatedInstallation | null,
  ) {
    // A stable order keeps two updates that share instances from deadlocking.
    const instanceGates = yield* Effect.forEach(Array.from(new Set(instanceIds)).sort(), gateFor);
    // Marked only once this server's own work has drained, so other servers wait for the install
    // alone.
    const marked = installation
      ? Effect.scoped(Effect.andThen(marker.hold(installation), effect))
      : effect;
    // No launch can register another session while all rooms are held. Wake every idle
    // check before waiting, so a busy session doesn't delay teardown of its siblings.
    const drainSessions = Effect.gen(function* () {
      const sessions = instanceGates.flatMap((gate) => [...gate.sessions]);
      for (const session of sessions)
        yield* Deferred.succeed(session.requestIdleRelease, undefined);
      for (const session of sessions) yield* Deferred.await(session.closed);
    });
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
              Effect.andThen(drainSessions),
              Effect.provideService(Scope.Scope, drainScope),
              Effect.timeoutOption(drainTimeout),
            );
            if (Option.isNone(drained)) {
              return yield* new ProviderInstallationBusyError({ instanceIds: [...instanceIds] });
            }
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
    resolve: (instanceId: ProviderInstanceId) => Effect.Effect<Installation | null>,
  ) =>
    Effect.sync(() => {
      resolveInstallation = resolve;
    });

  return ProviderInstallationGate.of({ execute, hold, update, setInstallationResolver });
};

export const layer = Layer.sync(ProviderInstallationGate, () => make(fileInstallingMarker()));
