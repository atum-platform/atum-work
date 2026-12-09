import { ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const OTHER_INSTANCE_ID = ProviderInstanceId.make("codex_work");

it.effect("queues work that starts while an update waits for in-flight work", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const inFlightStarted = yield* Deferred.make<void>();
    const releaseInFlight = yield* Deferred.make<void>();
    const log: Array<string> = [];

    const inFlight = yield* gate
      .execute(
        INSTANCE_ID,
        Deferred.succeed(inFlightStarted, undefined).pipe(
          Effect.andThen(Deferred.await(releaseInFlight)),
          Effect.andThen(Effect.sync(() => log.push("in-flight work finished"))),
        ),
      )
      .pipe(Effect.forkScoped);
    yield* Deferred.await(inFlightStarted);
    // Starting immediately runs each fiber until it blocks: the update while draining in-flight
    // work, by which point it holds the turnstile, and later work at the gate.
    const update = yield* gate
      .update(
        [INSTANCE_ID],
        Effect.sync(() => log.push("update ran")),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    const later = yield* gate
      .execute(
        INSTANCE_ID,
        Effect.sync(() => log.push("later work ran")),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    yield* Deferred.succeed(releaseInFlight, undefined);
    yield* Fiber.join(inFlight);
    yield* Fiber.join(update);
    yield* Fiber.join(later);

    assert.deepStrictEqual(log, ["in-flight work finished", "update ran", "later work ran"]);
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);

it.effect("holds an update until a held turn's scope closes, and queues new holds behind it", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const log: Array<string> = [];
    const turn = yield* Scope.make();
    yield* gate.hold(INSTANCE_ID).pipe(Effect.provideService(Scope.Scope, turn));

    const update = yield* gate
      .update(
        [INSTANCE_ID],
        Effect.sync(() => log.push("update ran")),
      )
      .pipe(Effect.forkScoped({ startImmediately: true }));
    const later = yield* gate
      .hold(INSTANCE_ID)
      .pipe(
        Effect.andThen(Effect.sync(() => log.push("later turn started"))),
        Effect.scoped,
        Effect.forkScoped({ startImmediately: true }),
      );
    yield* Effect.yieldNow;
    assert.deepStrictEqual(log, []);

    yield* Scope.close(turn, Exit.void);
    yield* Fiber.join(update);
    yield* Fiber.join(later);
    assert.deepStrictEqual(log, ["update ran", "later turn started"]);
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);

it.effect("steps an update aside when held work outlasts the drain, returning every permit", () =>
  Effect.gen(function* () {
    const gate = yield* ProviderInstallationGate.ProviderInstallationGate;
    const log: Array<string> = [];
    const turn = yield* Scope.make();
    // The drain takes the free instance first, then times out on the held one.
    yield* gate.hold(INSTANCE_ID).pipe(Effect.provideService(Scope.Scope, turn));

    const busy = yield* gate
      .update(
        [OTHER_INSTANCE_ID, INSTANCE_ID],
        Effect.sync(() => log.push("update ran")),
      )
      .pipe(Effect.flip, Effect.forkScoped({ startImmediately: true }));
    yield* TestClock.adjust(ProviderInstallationGate.DEFAULT_UPDATE_DRAIN_TIMEOUT);
    assert.strictEqual((yield* Fiber.join(busy))._tag, "ProviderInstallationBusyError");

    // Nothing stays drained or excluded: work and a later update both proceed.
    yield* gate.execute(
      OTHER_INSTANCE_ID,
      Effect.sync(() => log.push("other work ran")),
    );
    yield* Scope.close(turn, Exit.void);
    yield* gate.update(
      [OTHER_INSTANCE_ID, INSTANCE_ID],
      Effect.sync(() => log.push("update ran")),
    );
    assert.deepStrictEqual(log, ["other work ran", "update ran"]);
  }).pipe(Effect.provide(ProviderInstallationGate.layer)),
);
