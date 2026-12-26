import { assert, describe, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";

import { makeFakePi, makeFakePiAdapter, PI_INSTANCE_ID } from "./fakePi.testkit.ts";

const layerTest = AdapterHarness.testLayer();

describe("PiAdapter (Atum appContext)", () => {
  it.effect("forwards appContext entries into Pi outgoing prompts", () =>
    Effect.gen(function* () {
      const fake = yield* makeFakePi();
      const adapter = yield* makeFakePiAdapter(fake);
      const harness = yield* AdapterHarness.open(adapter, {
        threadId: ThreadId.make("thread-pi-atum-appctx"),
        providerSessionId: ProviderSessionId.make("provider-session-pi-atum-appctx"),
        modelSelection: { instanceId: PI_INSTANCE_ID, model: "default" },
        runtimePolicy: { runtimeMode: "full-access", interactionMode: "default", cwd: null },
        backgroundCompaction: Effect.succeed(false),
      });
      const thread = yield* harness.ensureThread();
      yield* thread.startTurn("Tighten slide 2", {
        appContext: [
          { key: "work_active_panel", text: "Active file: pitch.pptx\nCurrent slide: 2 / 9" },
          { key: "work_authoring_runtime", text: "Atum Work deliverable authoring context" },
        ],
      });
      const prompt = yield* fake.takeRequest("prompt");
      const message = String(prompt["message"]);
      assert.include(
        message,
        "<external_work_active_panel>Active file: pitch.pptx\nCurrent slide: 2 / 9</external_work_active_panel>",
      );
      assert.include(
        message,
        "<external_work_authoring_runtime>Atum Work deliverable authoring context</external_work_authoring_runtime>",
      );
      assert.include(message, "Tighten slide 2");
    }).pipe(Effect.scoped, Effect.provide(layerTest)),
  );
});
