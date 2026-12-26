import { ProviderInstanceId } from "@t3tools/contracts";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Scope from "effect/Scope";
import * as TestClock from "effect/testing/TestClock";

import * as ProviderInstallationGate from "./ProviderInstallationGate.ts";

const INSTANCE_ID = ProviderInstanceId.make("codex");
const OTHER_INSTANCE_ID = ProviderInstanceId.make("codex_work");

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
