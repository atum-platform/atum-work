import * as NodeEvents from "node:events";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Exercises raw Node HTTP tunnel disconnect handling.
import type * as NodeHttp from "node:http";
import { assert, it } from "@effect/vitest";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";

import { makeCompanyDoorRawHandler } from "./companyDoorHttp.ts";
import type { CompanyDoorServiceShape } from "./companyDoorService.ts";
import {
  COMPANY_WORK_AUTH_SCHEME,
  COMPANY_WORK_CONTRACT_HEADER,
  COMPANY_WORK_CONTRACT_HEADER_VALUE,
  COMPANY_WORK_DOOR_PREFIX,
} from "./companyProtocol.ts";

function makeStubDoor(
  pollThreadEvents: CompanyDoorServiceShape["pollThreadEvents"],
): CompanyDoorServiceShape {
  const unsupported = () => Effect.succeed({ status: 500, body: { error: "unused" } });
  return {
    admit: () =>
      Effect.succeed({
        ok: true as const,
        admitted: {
          assertionHash: "hash",
          companyId: "co_1",
          hostId: "host_1",
          memberId: "mem_1",
          issuedAtMs: 0,
          expiresAtMs: 1_800_000_000_000,
        },
      }),
    getStatus: unsupported,
    listThreads: unsupported,
    getThreadDetail: unsupported,
    getThreadHistory: unsupported,
    pollThreadEvents,
    getTurnDiff: unsupported,
    postReply: unsupported,
    postStop: unsupported,
    postDeny: unsupported,
    refuseReservedKind: unsupported,
    getLocalIdentity: unsupported,
    getLocalStatus: unsupported,
    postLocalCountersign: unsupported,
    postLocalMemberErased: unsupported,
  } as unknown as CompanyDoorServiceShape;
}

class FakeIncomingMessage extends NodeEvents.EventEmitter {
  complete = false;
  method = "GET";
  url = `${COMPANY_WORK_DOOR_PREFIX}/threads/t1/events?wait=25`;
  headers: Record<string, string> = {
    [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
    authorization: `${COMPANY_WORK_AUTH_SCHEME} test-assertion`,
  };
  destroyed = false;
}

class FakeServerResponse extends NodeEvents.EventEmitter {
  statusCode = 200;
  writableEnded = false;
  destroyed = false;
  endCalls = 0;
  setHeaderCalls = 0;

  setHeader(_name: string, _value: string): this {
    if (this.writableEnded || this.destroyed) {
      throw new Error("setHeader called after response ended or destroyed");
    }
    this.setHeaderCalls += 1;
    return this;
  }

  end(_chunk?: string): this {
    if (this.writableEnded || this.destroyed) {
      throw new Error("end called after response ended or destroyed");
    }
    this.endCalls += 1;
    this.writableEnded = true;
    return this;
  }
}

it.effect.each(["request", "response"] as const)(
  "interrupts a long poll on %s disconnect",
  (side) =>
    Effect.gen(function* () {
      const started = yield* Deferred.make<void>();
      const interrupted = yield* Deferred.make<void>();

      const door = makeStubDoor(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          return yield* Effect.never.pipe(
            Effect.onInterrupt(() => Deferred.succeed(interrupted, undefined).pipe(Effect.asVoid)),
          );
        }),
      );

      const handler = makeCompanyDoorRawHandler(door);
      const req = new FakeIncomingMessage();
      const res = new FakeServerResponse();

      const handlerPromise = handler(
        req as unknown as NodeHttp.IncomingMessage,
        res as unknown as NodeHttp.ServerResponse,
        `${COMPANY_WORK_DOOR_PREFIX}/threads/t1/events`,
      );

      yield* Deferred.await(started);
      if (side === "request") {
        req.destroyed = true;
        req.emit("close");
      } else {
        req.complete = true;
        res.destroyed = true;
        res.emit("close");
      }

      yield* Deferred.await(interrupted);
      yield* Effect.promise(() => Promise.resolve(handlerPromise));
      assert.strictEqual(res.endCalls, 0);
      assert.strictEqual(req.listenerCount("close"), 0);
      assert.strictEqual(res.listenerCount("close"), 0);
    }),
);

it.effect("answers a completed request when its response is still open", () =>
  Effect.gen(function* () {
    const started = yield* Deferred.make<void>();
    const finish = yield* Deferred.make<void>();
    const handler = makeCompanyDoorRawHandler(
      makeStubDoor(() =>
        Effect.gen(function* () {
          yield* Deferred.succeed(started, undefined);
          yield* Deferred.await(finish);
          return { status: 200, body: { events: [] } };
        }),
      ),
    );
    const req = new FakeIncomingMessage();
    const res = new FakeServerResponse();
    const done = handler(
      req as unknown as NodeHttp.IncomingMessage,
      res as unknown as NodeHttp.ServerResponse,
      `${COMPANY_WORK_DOOR_PREFIX}/threads/t1/events`,
    );
    yield* Deferred.await(started);
    req.complete = true;
    req.destroyed = true;
    req.emit("close");
    yield* Deferred.succeed(finish, undefined);
    yield* Effect.promise(() => Promise.resolve(done));
    assert.strictEqual(res.endCalls, 1);
    assert.strictEqual(req.listenerCount("close"), 0);
    assert.strictEqual(res.listenerCount("close"), 0);
  }),
);

it.effect("sendJson does not write to an already ended or destroyed response", () =>
  Effect.gen(function* () {
    const door = makeStubDoor(() =>
      Effect.succeed({ status: 200, body: { events: [], cursor: "1" } }),
    );
    const handler = makeCompanyDoorRawHandler(door);
    const req = new FakeIncomingMessage();
    const res = new FakeServerResponse();
    res.destroyed = true;

    yield* Effect.promise(() =>
      Promise.resolve(
        handler(
          req as unknown as NodeHttp.IncomingMessage,
          res as unknown as NodeHttp.ServerResponse,
          `${COMPANY_WORK_DOOR_PREFIX}/threads/t1/events`,
        ),
      ),
    );
    assert.strictEqual(res.endCalls, 0);
    assert.strictEqual(res.setHeaderCalls, 0);
  }),
);
