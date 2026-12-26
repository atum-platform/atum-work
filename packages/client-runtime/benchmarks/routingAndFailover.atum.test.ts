import { describe, expect, it } from "@effect/vitest";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as TestClock from "effect/testing/TestClock";

import { FakeWebSocket } from "../testkit/FakeHost.ts";
import * as Story from "../testkit/story/Story.ts";

const measureTimeUntil = <E>(waiter: Effect.Effect<void, E>, stepMs: number, maxSteps: number) =>
  Effect.gen(function* () {
    const start = yield* Clock.currentTimeMillis;
    const fiber = yield* waiter.pipe(
      Effect.andThen(Clock.currentTimeMillis),
      Effect.forkScoped({ startImmediately: true }),
    );
    for (let i = 0; i < maxSteps && fiber.pollUnsafe() === undefined; i += 1) {
      yield* TestClock.adjust(`${stepMs} millis`);
    }
    if (fiber.pollUnsafe() === undefined) {
      yield* Fiber.interrupt(fiber);
      return yield* Effect.die(
        new Error(`measureTimeUntil exceeded virtual budget of ${stepMs * maxSteps} ms`),
      );
    }
    const doneAt = yield* Fiber.join(fiber);
    return doneAt - start;
  });

describe("client multi-route reconnect past silent LAN (Atum)", () => {
  it.effect("reconnects past silent LAN to answering tailnet within 500 ms ceiling", () =>
    Effect.gen(function* () {
      const lanOrigin = "http://192.168.1.60:3773";
      const tailnetOrigin = "http://100.101.102.60:3773";
      const box = Story.Host.define("bench-silent-lan", {
        label: "Firewalled Box",
        httpBaseUrl: lanOrigin,
        aliasOrigins: [tailnetOrigin],
      });

      let silentLanMs = 0;

      yield* Story.make({ name: "bench-reconnect-past-silent-lan", hosts: [box] })(
        Story.Client.registerBearer(box, {
          httpBaseUrl: lanOrigin,
          connectionId: "bearer:lan-60",
        }),
        Story.Client.registerBearer(box, {
          httpBaseUrl: tailnetOrigin,
          connectionId: "bearer:tailnet-60",
        }),
        Story.Client.awaitConnected(box, { minGeneration: 1 }),
        Story.do("keep a LAN just behind the tailnet, then reconnect once it is silent", (state) =>
          Effect.gen(function* () {
            const host = state.host(box);
            const lan = host.endpointBehavior(lanOrigin);
            const reconnect = Effect.fnUntraced(function* (generation: number) {
              yield* TestClock.adjust("31 seconds");
              for (const socket of host.sockets) {
                if (socket.readyState === FakeWebSocket.OPEN) socket.close(1012);
              }
              yield* state.platform.emitWakeup("application-active-long");
              return yield* measureTimeUntil(
                state
                  .awaitState(
                    box.environmentId,
                    (s) => s.phase === "connected" && s.generation >= generation,
                  )
                  .pipe(Effect.asVoid),
                10,
                200,
              );
            });
            host.endpointBehavior(tailnetOrigin).httpDelay = "100 millis";
            lan.httpDelay = "160 millis";
            yield* reconnect(2);
            expect((yield* state.currentPrepared(box.environmentId))?.httpBaseUrl).toContain(
              lanOrigin,
            );

            lan.httpSilent = true;
            silentLanMs = yield* reconnect(3);
            expect((yield* state.currentPrepared(box.environmentId))?.httpBaseUrl).toContain(
              tailnetOrigin,
            );
          }),
        ),
      );

      expect(silentLanMs).toBeLessThanOrEqual(500);
    }),
  );
});
