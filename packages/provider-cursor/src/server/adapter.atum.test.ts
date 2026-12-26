import { assert, describe, it } from "@effect/vitest";
import { ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { CURSOR_TEST_LAYER, cursorRunResult, openCursorHarness } from "./fakeCursorRunner.ts";

describe("CursorAdapter (Atum appContext)", () => {
  it.effect("forwards appContext entries into Cursor outgoing prompts", () =>
    Effect.gen(function* () {
      const sentMessages: Array<string> = [];
      const { thread } = yield* openCursorHarness({
        threadId: ThreadId.make("cursor-appctx-thread"),
        agentId: "native-cursor-appctx",
        model: "composer-2.5",
        onSend: ({ input, agentId }) =>
          Effect.sync(() => {
            sentMessages.push(
              typeof input.message === "string" ? input.message : input.message.text,
            );
            return {
              agentId,
              runId: "native-cursor-appctx-run",
              wait: Effect.succeed(cursorRunResult("finished", { model: { id: "composer-2.5" } })),
              cancel: Effect.void,
            };
          }),
      });
      const turn = yield* thread.startTurn("Tighten slide 2", {
        appContext: [
          { key: "work_active_panel", text: "Active file: pitch.pptx\nCurrent slide: 2 / 9" },
          { key: "work_authoring_runtime", text: "Atum Work deliverable authoring context" },
        ],
      });
      yield* turn.awaitTerminal();
      const sent = sentMessages.at(-1) ?? "";
      assert.include(
        sent,
        "<external_work_active_panel>Active file: pitch.pptx\nCurrent slide: 2 / 9</external_work_active_panel>",
      );
      assert.include(
        sent,
        "<external_work_authoring_runtime>Atum Work deliverable authoring context</external_work_authoring_runtime>",
      );
      assert.include(sent, "Tighten slide 2");
    }).pipe(Effect.scoped, Effect.provide(CURSOR_TEST_LAYER)),
  );
});
