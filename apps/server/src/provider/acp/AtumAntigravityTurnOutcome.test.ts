import * as NodeSqlite from "node:sqlite";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import type { AcpPromptOutcomeOptions } from "@t3tools/provider-acp/server/adapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import type * as EffectAcpSchema from "effect-acp/compat";

import { watchAtumAntigravityPromptOutcome } from "./AtumAntigravityTurnOutcome.ts";

const USER_INPUT = 14;
const PLANNER_RESPONSE = 15;
const ERROR_MESSAGE = 17;
const DONE_STEP_STATUS = 3;

const errorPayload = (error: string) =>
  Buffer.concat([
    Buffer.from([0x0a, 0x24]),
    Buffer.from(
      `Agent execution terminated due to error.\u0012agent executor error: ${error}: ${error}\n(1) attached stack trace\n  -- stack trace:`,
    ),
  ]);

const RATE_LIMIT_ERROR = errorPayload(
  "Error 429, Message: Resource has been exhausted (e.g. check quota)., Status: RESOURCE_EXHAUSTED, Details: [map[@type:type.googleapis.com/google.rpc.ErrorInfo domain:cloudcode-pa.googleapis.com reason:RATE_LIMIT_EXCEEDED] map[@type:type.googleapis.com/google.rpc.RetryInfo retryDelay:42s]]",
);

const failureOf = <A>(outcome: A | "completed") =>
  outcome === "completed" ? assert.fail("expected no completed outcome") : outcome;

describe("watchAtumAntigravityPromptOutcome", () => {
  it.effect(
    "fails standalone harness error banners without step 17 while preserving step 17 precedence",
    () =>
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const path = yield* Path.Path;
        const profileDirectory = yield* fs.makeTempDirectoryScoped();
        const sessionId = "e6aba774-5472-4277-b6ee-27b2e05570a7";
        const conversations = path.join(profileDirectory, "antigravity-acp", "conversations");
        yield* fs.makeDirectory(conversations, { recursive: true });
        let nextIndex = 0;
        const appendSteps = (
          steps: ReadonlyArray<readonly [number, Uint8Array, number | null]>,
        ) => {
          const database = new NodeSqlite.DatabaseSync(path.join(conversations, `${sessionId}.db`));
          try {
            database.exec(
              "CREATE TABLE IF NOT EXISTS steps (idx INTEGER PRIMARY KEY, step_type INTEGER, status INTEGER, step_payload BLOB)",
            );
            const insert = database.prepare("INSERT INTO steps VALUES (?, ?, ?, ?)");
            for (const [type, payload, status] of steps) {
              insert.run(nextIndex++, type, status, payload);
            }
          } finally {
            database.close();
          }
        };
        const turn = (
          steps: ReadonlyArray<readonly [number, Uint8Array, number | null]>,
          result: EffectAcpSchema.PromptResponse = { stopReason: "end_turn" },
          options?: AcpPromptOutcomeOptions,
        ) =>
          Effect.gen(function* () {
            const check = yield* watchAtumAntigravityPromptOutcome(profileDirectory, sessionId);
            appendSteps(steps);
            return failureOf(yield* check(result, options));
          });

        const input = Buffer.from("Run the fixture.");
        const reply = Buffer.from("FIXTURE_OK");
        assert.isUndefined(
          yield* turn([
            [USER_INPUT, input, DONE_STEP_STATUS],
            [PLANNER_RESPONSE, reply, DONE_STEP_STATUS],
          ]),
        );

        const banner = "⚠ INVALID_ARGUMENT (code 400): Request contains an invalid argument.";
        const end = { stopReason: "end_turn" } as const;
        const checkBanner = (standaloneAssistantText: string) =>
          turn([], end, { standaloneAssistantText });

        assert.deepInclude((yield* checkBanner(banner))?.failure, {
          class: "provider_error",
          code: "INVALID_ARGUMENT",
          message: "Request contains an invalid argument.",
          retryable: false,
        });
        assert.deepInclude(
          (yield* checkBanner(" ⚠ RESOURCE_EXHAUSTED (code 429): Try later. Resets in 42s.\n"))
            ?.failure,
          {
            class: "usage_limit",
            code: "RESOURCE_EXHAUSTED",
            retryable: true,
            resetAt: "1970-01-01T00:00:42.000Z",
          },
        );
        assert.deepInclude((yield* checkBanner("⚠ UNAVAILABLE (code 503): Try again."))?.failure, {
          class: "provider_error",
          code: "UNAVAILABLE",
          retryable: true,
        });
        assert.deepInclude(
          (yield* checkBanner(
            "⚠ agent executor error: Error 502, Message: Gateway failure, Status: UNAVAILABLE",
          ))?.failure,
          { code: "UNAVAILABLE", retryable: true },
        );

        for (const text of [
          `The log says: ${banner}`,
          `${banner}\n\nCheck the request arguments.`,
          `> ${banner}`,
          banner.slice(2),
          "⚠ SUCCESS (code 200): All good.",
        ]) {
          assert.isUndefined(yield* checkBanner(text));
        }

        // Step 17 error records keep precedence over a standalone banner.
        assert.equal(
          (yield* turn([[ERROR_MESSAGE, RATE_LIMIT_ERROR, DONE_STEP_STATUS]], end, {
            standaloneAssistantText: banner,
          }))?.failure.code,
          "RESOURCE_EXHAUSTED",
        );

        // A retired prompt whose only reply is a banner fails instead of completing.
        assert.deepInclude(
          (yield* turn([[PLANNER_RESPONSE, Buffer.from(banner), DONE_STEP_STATUS]], end, {
            retired: true,
            standaloneAssistantText: banner,
          }))?.failure,
          {
            class: "provider_error",
            code: "INVALID_ARGUMENT",
            retryable: false,
          },
        );

        // Works without a profile directory as well (both banners and typed refusals).
        const withoutProfile = yield* watchAtumAntigravityPromptOutcome(undefined, sessionId);
        assert.deepInclude(
          failureOf(yield* withoutProfile(end, { standaloneAssistantText: banner }))?.failure,
          {
            class: "provider_error",
            code: "INVALID_ARGUMENT",
            retryable: false,
          },
        );
        assert.deepInclude(failureOf(yield* withoutProfile({ stopReason: "refusal" }))?.failure, {
          class: "usage_limit",
          code: "QUOTA_EXHAUSTED",
          retryable: true,
        });
      }).pipe(Effect.provide(NodeServices.layer)),
  );
});
