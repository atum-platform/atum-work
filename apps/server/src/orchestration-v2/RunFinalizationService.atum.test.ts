// oxlint-disable t3code/no-mock-soup-in-tests -- Split Atum test isolates RunFinalizationService deliverable settlement.
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  EventId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { officeStarters } from "@t3tools/shared/workOfficeStarters";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import { vi } from "vite-plus/test";

import {
  clearPinnedRunDeliverable,
  recordPinnedRunDeliverable,
} from "../atum/workRunExecutionWrapper.ts";
import { wrapRunFinalizationForWorkDeliverables } from "../atum/workRunFinalizationWrapper.ts";
import * as CheckpointCapture from "./CheckpointCaptureService.ts";
import * as EventSink from "./EventSink.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as RunFinalization from "./RunFinalizationService.ts";

it.effect.each([
  {
    format: "pptx" as const,
    filename: "Deck.pptx",
    bytes: () => Buffer.from(officeStarters.pptx, "base64"),
    recordedOnRun: true,
  },
  {
    format: "xlsx" as const,
    filename: "Workbook.xlsx",
    bytes: () => Buffer.from(officeStarters.xlsx, "base64"),
    recordedOnRun: true,
  },
  // A new run carries no deliverable fields: the wrapper finds the staged file through the run's
  // pinned folder and records it on the run, which is what the chat's receipt reads.
  {
    format: "pptx" as const,
    filename: "Deck.pptx",
    bytes: () => Buffer.from(officeStarters.pptx, "base64"),
    recordedOnRun: false,
  },
])(
  "settles completed $format work deliverables during run finalization (on run: $recordedOnRun)",
  ({ format, filename, bytes, recordedOnRun }) =>
    Effect.gen(function* () {
      const fileSystem = yield* FileSystem.FileSystem;
      const path = yield* Path.Path;
      const workspace = yield* fileSystem.makeTempDirectoryScoped({
        prefix: `run-finalization-${format}-`,
      });
      const threadId = ThreadId.make(`thread-finalize-${format}`);
      const runId = RunId.make(`run-finalize-${format}`);
      const scopeId = CheckpointScopeId.make(`scope-finalize-${format}`);
      const artifactId = `00000000-0000-4000-8000-00000000000${
        recordedOnRun ? (format === "pptx" ? "1" : "2") : "3"
      }`;
      const written: Array<OrchestrationV2DomainEvent> = [];
      const outputRoot = path.join(workspace, `.work-output-${artifactId}`);
      const processFields = ["connected", "send"] as const;
      const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
      const originalSend = process.send?.bind(process);
      const send = vi.fn((message: unknown, cb?: (error: Error | null) => void) => {
        if (
          message !== null &&
          typeof message === "object" &&
          "type" in message &&
          message.type === "work-deliverable-settled"
        ) {
          cb?.(null);
          return true;
        }
        if (originalSend) {
          return (
            originalSend as (msg: unknown, callback?: (err: Error | null) => void) => boolean
          )(message, cb);
        }
        cb?.(null);
        return true;
      });
      const layer = wrapRunFinalizationForWorkDeliverables(RunFinalization.layer).pipe(
        Layer.provide(
          Layer.mergeAll(
            Layer.mock(CheckpointCapture.CheckpointCaptureServiceV2)({
              execute: () => Effect.void,
            }),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getRun: () =>
                Effect.succeed({
                  id: runId,
                  threadId,
                  status: "completed",
                  rootNodeId: null,
                  ...(recordedOnRun
                    ? { workDeliverableId: artifactId, workDeliverableFormat: format }
                    : {}),
                } as OrchestrationV2Run),
              getCheckpointRefresh: () =>
                Effect.succeed({
                  scopes: [{ id: scopeId, cwd: workspace, hasCheckpointForRun: false }],
                }),
            }),
            Layer.mock(EventSink.EventSinkV2)({
              write: (input) =>
                Effect.sync(() => {
                  written.push(...input.events);
                  return [];
                }),
            }),
            Layer.succeed(IdAllocator.IdAllocatorV2, {
              allocate: {
                event: () => Effect.succeed(EventId.make("event-finalize-deliverable")),
              },
            } as unknown as IdAllocator.IdAllocatorV2["Service"]),
            Layer.succeed(RunFinalization.RunFinalizationObserver, {
              refresh: () => Effect.void,
              refreshAfterTurn: () => Effect.void,
              refreshRepositories: () => Effect.void,
            }),
          ),
        ),
      );
      try {
        yield* fileSystem.makeDirectory(outputRoot, { mode: 0o700 });
        yield* fileSystem.writeFile(path.join(outputRoot, filename), bytes());
        Object.defineProperty(process, "connected", { configurable: true, value: true });
        Object.defineProperty(process, "send", { configurable: true, value: send });
        if (!recordedOnRun) {
          recordPinnedRunDeliverable({
            threadId,
            runId,
            cwd: workspace,
            workOutput: {
              artifactId,
              formats: [format],
              context: { key: "work_output", text: "staged" },
            } as never,
          });
        }
        yield* Effect.gen(function* () {
          const service = yield* RunFinalization.RunFinalizationService;
          yield* service.finalize({ threadId, runId, scopeId });
        }).pipe(Effect.provide(layer));
        const settledCalls = send.mock.calls
          .map(([msg]) => msg)
          .filter(
            (msg) =>
              msg !== null &&
              typeof msg === "object" &&
              "type" in msg &&
              msg.type === "work-deliverable-settled",
          );
        assert.strictEqual(settledCalls.length, 1);
        assert.deepEqual(settledCalls[0], {
          type: "work-deliverable-settled",
          threadId,
          runId,
          artifactId,
          result: { path: filename, format, preview: null },
        });
        if (recordedOnRun) {
          assert.lengthOf(written, 0);
        } else {
          assert.lengthOf(written, 1);
          const event = written[0]!;
          assert.strictEqual(event.type, "run.updated");
          if (event.type === "run.updated") {
            assert.strictEqual(event.payload.workDeliverableId, artifactId);
            assert.strictEqual(event.payload.workDeliverableFormat, format);
            assert.strictEqual(event.payload.status, "completed");
          }
        }
      } finally {
        clearPinnedRunDeliverable(runId);
        for (const [index, key] of processFields.entries()) {
          const original = originals[index];
          if (original) Object.defineProperty(process, key, original);
          else Reflect.deleteProperty(process, key);
        }
      }
    }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
);
