import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  PositiveInt,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2AssistantMessageTurnItem,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Stream from "effect/Stream";

import { CLAUDE_PROVIDER } from "./ClaudeAdapterSupport.ts";
import {
  hasRemoteClaudePolicy,
  wrapClaudeEventsForAtum,
} from "../../provider/Drivers/AtumClaudeDriver.ts";

describe("ClaudeAdapter Atum unattended policy & assistant phase settlement", () => {
  it.effect("accepts only missing or empty remote policy for unattended Claude", () =>
    Effect.gen(function* () {
      const fs = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const home = yield* fs.makeTempDirectoryScoped();
      const file = path.join(home, "remote-settings.json");
      const check = () => hasRemoteClaudePolicy(fs, file);
      assert.isFalse(yield* check());
      for (const raw of ["{}", " \t{\r\n } "]) {
        yield* fs.writeFileString(file, raw);
        assert.isFalse(yield* check());
      }
      for (const raw of [
        '{"key":false}',
        "[]",
        "true",
        "0",
        "null",
        '""',
        "",
        "{",
        "{}{}",
        "{,}",
      ]) {
        yield* fs.writeFileString(file, raw);
        assert.isTrue(yield* check(), raw);
      }
      yield* fs.remove(file);
      yield* fs.makeDirectory(file);
      assert.isTrue(yield* check());
    }).pipe(Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "settles deferred assistant replies to commentary on follow-up and final_answer on turn.terminal",
    () =>
      Effect.gen(function* () {
        const now = DateTime.makeUnsafe("2026-06-20T00:00:00.000Z");
        const threadId = ThreadId.make("thread-phase");
        const runId = RunId.make("run-phase");
        const providerThreadId = ProviderThreadId.make("pt-phase");
        const providerTurnId = ProviderTurnId.make("turn-phase");
        const makeAssistant = (
          id: string,
          text: string,
        ): OrchestrationV2AssistantMessageTurnItem => ({
          id: TurnItemId.make(id),
          threadId,
          runId,
          nodeId: null,
          providerThreadId,
          providerTurnId,
          nativeItemRef: null,
          parentItemId: null,
          ordinal: 1,
          status: "completed",
          title: null,
          startedAt: now,
          completedAt: now,
          updatedAt: now,
          type: "assistant_message",
          messageId: MessageId.make(id),
          text,
          streaming: false,
        });

        const events: ReadonlyArray<ProviderAdapter.ProviderAdapterEvent> = [
          {
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: makeAssistant("msg-1", "The linter has run."),
          },
          {
            type: "turn_item.updated",
            driver: CLAUDE_PROVIDER,
            turnItem: makeAssistant("msg-2", "The tests pass."),
          },
          {
            type: "turn.terminal",
            driver: CLAUDE_PROVIDER,
            providerThreadId,
            providerTurnId,
            runOrdinal: PositiveInt.make(1),
            status: "completed",
            failure: null,
            threadDisposition: "reusable",
          },
        ];

        const emitted = yield* Stream.runCollect(
          wrapClaudeEventsForAtum(Stream.fromIterable(events)),
        );
        const settledFinal: Array<OrchestrationV2AssistantMessageTurnItem> = [];
        for (const event of emitted) {
          if (
            event.type === "turn_item.updated" &&
            event.turnItem.type === "assistant_message" &&
            event.turnItem.status === "completed"
          ) {
            settledFinal.push(event.turnItem);
          }
        }
        assert.deepEqual(
          settledFinal.map((item) => ({
            id: item.id,
            phase: item.phase,
            text: item.text,
          })),
          [
            { id: TurnItemId.make("msg-1"), phase: "commentary", text: "The linter has run." },
            { id: TurnItemId.make("msg-2"), phase: "final_answer", text: "The tests pass." },
          ],
        );
      }),
  );
});
