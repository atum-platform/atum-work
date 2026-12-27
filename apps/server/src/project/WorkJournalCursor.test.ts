import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
// oxlint-disable effecttsgo/node-builtin-import -- Exercises SQLite journal cursor & turn-start snapshot across RunExecutionService turns.
// oxlint-disable t3code/no-mock-soup-in-tests -- Existing test isolates RunExecutionService dependencies.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CheckpointScopeId,
  CommandId,
  MessageId,
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  RunAttemptId,
  RunId,
  ThreadId,
  WORK_THREAD_VIEW_STATE_MAX_USER_EDITS,
  WORK_USER_EDITS_MAX_BYTES,
  type ActivePanelContext,
  type OrchestrationV2AppThread,
  type OrchestrationV2CheckpointScope,
  type OrchestrationV2ExecutionNode,
  type OrchestrationV2ProviderThread,
  type OrchestrationV2Run,
  type OrchestrationV2RunAttempt,
  type WorkUserEditInput,
} from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";

import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderEventIngestor from "../orchestration-v2/ProviderEventIngestor.ts";
import * as RunExecutionService from "../orchestration-v2/RunExecutionService.ts";
import {
  AtumPendingRunStart,
  wrapRunExecutionServiceForAtum,
} from "../atum/workRunExecutionWrapper.ts";
import * as DelegateLaunches from "../orchestration-v2/DelegateLaunches.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import { layerFromPath } from "../persistence/Sqlite.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkFileWriter from "./WorkFileWriter.ts";
import * as WorkPanelService from "./WorkPanelService.ts";
import { collapseUserEditsToBounds } from "./WorkPanelService.ts";
import { writeWorkFileViaRpc } from "./workRpcHelpers.ts";
import { formatActivePanelAppContext } from "./workDeliverable.ts";

describe("Work typed userEdits journal, overflow collapse, and RunExecutionService journal cursor (§5.2, §5.5)", () => {
  it("formats all 6 typed edit kinds (text, cells, format, layout, structure, opaque) and collapses overflow at 200 entries & 16 KiB", async () => {
    const sampleEdits = [
      {
        seq: 1,
        path: "Memo.docx",
        at: "2026-12-13T12:00:01.000Z" as never,
        summary: {
          kind: "text" as const,
          path: "Memo.docx",
          anchor: "p2",
          diff: "-Old title\n+New title",
        },
      },
      {
        seq: 2,
        path: "Budget.xlsx",
        at: "2026-12-13T12:00:02.000Z" as never,
        summary: {
          kind: "cells" as const,
          sheet: "Sheet1",
          range: "B2:D4",
          valueKind: "formula" as const,
          count: 3,
          samples: [{ cell: "B2", before: "10", after: "=SUM(A1:A5)" }],
        },
      },
      {
        seq: 3,
        path: "Memo.docx",
        at: "2026-12-13T12:00:03.000Z" as never,
        summary: { kind: "format" as const, target: "p2", properties: ["bold", "font"] },
      },
      {
        seq: 4,
        path: "Deck.pptx",
        at: "2026-12-13T12:00:04.000Z" as never,
        summary: {
          kind: "layout" as const,
          target: "slide-2/shape-4",
          action: "move" as const,
          from: "10,20",
          to: "40,80",
        },
      },
      {
        seq: 5,
        path: "Deck.pptx",
        at: "2026-12-13T12:00:05.000Z" as never,
        summary: { kind: "structure" as const, change: "slide added", detail: "Slide 5" },
      },
      {
        seq: 6,
        path: "Design.svg",
        at: "2026-12-13T12:00:06.000Z" as never,
        summary: {
          kind: "opaque" as const,
          path: "Design.svg",
          note: "changed, details unavailable",
        },
      },
    ];

    const appCtx = await formatActivePanelAppContext(
      {
        isOpen: true,
        activeSurfaceId: "file:Memo.docx",
        activeFile: { relativePath: "Memo.docx" },
        openFilePaths: ["Memo.docx"],
        windowId: "win-1",
        panelRevision: 4,
        selection: "p2: New title",
      },
      null,
      { pendingUserEdits: sampleEdits },
    );
    assert.isDefined(appCtx);
    const text = appCtx!.text;
    assert.include(text, "Selection: p2: New title");
    assert.include(text, "Memo.docx (text @ p2)");
    assert.include(text, "Budget.xlsx (cells Sheet1!B2:D4, 3 formula edits)");
    assert.include(text, "Memo.docx (format p2): bold, font");
    assert.include(text, "Deck.pptx (layout move slide-2/shape-4)");
    assert.include(text, "Deck.pptx (structure slide added): Slide 5");
    assert.include(text, "Design.svg: changed, details unavailable");

    // Overflow collapse at >200 entries: oldest entries for a file collapse into "N earlier edits to <file>".
    const many = Array.from({ length: 215 }, (_, idx) => ({
      seq: idx + 1,
      path: "Memo.docx",
      at: "2026-12-13T12:00:00.000Z" as never,
      summary: { kind: "text" as const, path: "Memo.docx", diff: `edit ${idx + 1}` },
    }));
    const collapsedByCount = collapseUserEditsToBounds(many);
    assert.isAtMost(collapsedByCount.length, WORK_THREAD_VIEW_STATE_MAX_USER_EDITS);
    const firstSummary = collapsedByCount[0]?.summary as {
      kind?: string;
      count?: number;
      text?: string;
    };
    assert.strictEqual(firstSummary.kind, "collapsed");
    assert.isAtLeast(firstSummary.count ?? 0, 16);
    assert.include(firstSummary.text ?? "", "earlier edits to Memo.docx");
    // Newest entry is preserved verbatim.
    assert.strictEqual(collapsedByCount.at(-1)?.seq, 215);
    const unrelated = collapseUserEditsToBounds(sampleEdits.slice(0, 2), { maxEntries: 1 });
    assert.strictEqual(unrelated[0]?.path, "multiple files");

    // Overflow collapse at >16 KiB bytes (even with <200 entries).
    const bigDiffs = Array.from({ length: 40 }, (_, idx) => ({
      seq: idx + 1,
      path: "Large.docx",
      at: "2026-12-13T12:00:00.000Z" as never,
      summary: { kind: "text" as const, path: "Large.docx", diff: "x".repeat(700) },
    }));
    const collapsedByBytes = collapseUserEditsToBounds(bigDiffs);
    assert.isAtMost(
      Buffer.byteLength(JSON.stringify(collapsedByBytes), "utf8"),
      WORK_USER_EDITS_MAX_BYTES,
    );
    const collapsedEntry = collapsedByBytes.find(
      (entry) => (entry.summary as { kind?: string }).kind === "collapsed",
    );
    assert.isDefined(collapsedEntry);
    assert.include(
      (collapsedEntry!.summary as { text?: string }).text ?? "",
      "earlier edits to Large.docx",
    );
  });

  it.effect(
    "Journal cursor: failed dispatch keeps cursor unchanged, cancelled dispatch keeps cursor unchanged, delivered turn advances cursor, mid-turn edit stays above cursor",
    () =>
      Effect.gen(function* () {
        const rootDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-w2a-journal-"));
        const workspaceRoot = NodePath.join(rootDir, "workspace");
        const dbPath = NodePath.join(rootDir, "statev2.sqlite");
        NodeFS.mkdirSync(workspaceRoot, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(workspaceRoot, "Memo.docx"), "turn-start-content");

        const threadId = ThreadId.make("thread-journal-cursor");
        const driver = ProviderDriverKind.make("codex");
        const providerInstanceId = ProviderInstanceId.make("codex");

        const sqliteLayer = layerFromPath(dbPath).pipe(Layer.provide(NodeServices.layer));
        const workPanelLayer = WorkPanelService.layerSql.pipe(Layer.provide(sqliteLayer));
        const workWriterLayer = WorkFileWriter.layerSql.pipe(Layer.provide(sqliteLayer));
        const testLayer = Layer.mergeAll(
          sqliteLayer,
          workPanelLayer,
          workWriterLayer,
          wrapRunExecutionServiceForAtum(RunExecutionService.layer).pipe(
            Layer.provide(
              Layer.mergeAll(
                workPanelLayer,
                workWriterLayer,
                PreviewAgentActivity.layer,
                Layer.mock(McpAppModelContext.McpAppModelContext)({
                  forThread: () => Effect.succeed([]),
                }),
                Layer.mock(CheckpointService.CheckpointServiceV2)({
                  captureBaseline: () => Effect.void,
                }),
                Layer.mock(TurnItemPositionStore.TurnItemPositionStoreV2)({
                  allocate: () => Effect.succeed(1),
                }),
                Layer.mock(EventSink.EventSinkV2)({
                  consumeProviderEvents: (source, process, after) =>
                    source.pipe(
                      Stream.mapEffect((event) => process(event).pipe(Effect.andThen(after))),
                      Stream.takeUntil(Boolean),
                      Stream.runDrain,
                    ),
                  write: () => Effect.succeed([]),
                  writeWithEffects: () => Effect.succeed([]),
                  writeIfRunCurrent: () => Effect.succeed({ committed: true, storedEvents: [] }),
                }),
                IdAllocator.layer.pipe(Layer.provide(NodeCrypto.layer)),
                ThreadCommandExecutor.layer.pipe(
                  Layer.provide(ProviderInstanceRegistry.layerEmpty),
                ),
                Layer.mock(ProviderEventIngestor.ProviderEventIngestorV2)({
                  ingestNormalized: () => Effect.succeed([]),
                }),
                ServerSettings.layerTest(),
                NodeServices.layer,
                DelegateLaunches.layer,
                ThreadViewers.layer,
              ),
            ),
            Layer.provide(ProviderInstanceRegistry.layerEmpty),
          ),
        );

        try {
          yield* Effect.gen(function* () {
            const sql = yield* SqlClient.SqlClient;
            const workPanel = yield* WorkPanelService.WorkPanelService;
            const workWriter = yield* WorkFileWriter.WorkFileWriter;
            const runExecBase = yield* RunExecutionService.RunExecutionServiceV2;
            // ProviderTurnStartService hands the panel context over this way in production.
            const runExec = {
              startRootRun: (
                input: Parameters<typeof runExecBase.startRootRun>[0] & {
                  readonly activePanelContext?: ActivePanelContext;
                  readonly workPresentation?: boolean;
                },
              ) =>
                runExecBase.startRootRun(input).pipe(
                  Effect.provideService(AtumPendingRunStart, {
                    activePanelContext: input.activePanelContext,
                    workPresentation: input.workPresentation,
                  }),
                ),
            };

            // Seed thread row for work_thread_view_state FK/guard.
            const now = "2026-12-13T12:00:00.000Z";
            yield* sql`
              INSERT INTO orchestration_v2_projection_threads (
                thread_id, project_id, title, default_provider, runtime_mode,
                interaction_mode, active_provider_thread_id, created_at, updated_at,
                archived_at, deleted_at, payload_json
              ) VALUES (
                ${threadId}, 'proj-j', 'Memo', 'codex', 'full-access',
                'default', NULL, ${now}, ${now},
                NULL, NULL, ${JSON.stringify({ worktreePath: workspaceRoot })}
              )
            `;

            // Record initial manual edit (seq = 1).
            const edit1: WorkUserEditInput = {
              path: "Memo.docx",
              summary: {
                kind: "text",
                path: "Memo.docx",
                anchor: "h1",
                diff: "-Draft\n+Q4 Summary",
              },
            };
            yield* workPanel.appendUserEdits(threadId, [edit1]);
            const beforeTurns = yield* workPanel.getPendingUserEdits(threadId);
            assert.strictEqual(beforeTurns.ackedSeq, 0);
            assert.strictEqual(beforeTurns.highestSeq, 1);

            const makeRunInput = (
              ordinal: number,
              startTurn: (
                input: ProviderAdapter.ProviderAdapterTurnInput,
              ) => Effect.Effect<void, ProviderAdapter.ProviderAdapterTurnStartError>,
              shouldStartProviderTurn?: () => Effect.Effect<boolean>,
            ) => ({
              commandId: CommandId.make(`cmd-${ordinal}`),
              appThread: {
                id: threadId,
                worktreePath: workspaceRoot,
                lineage: {
                  parentThreadId: null,
                  relationshipToParent: null,
                  rootThreadId: threadId,
                },
              } as OrchestrationV2AppThread,
              providerSessionId: ProviderSessionId.make(`ps-${ordinal}`),
              session: {
                driver,
                events: Stream.empty,
                startTurn,
              } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime,
              run: {
                id: RunId.make(`run-${ordinal}`),
                threadId,
                ordinal,
                providerInstanceId,
              } as OrchestrationV2Run,
              rootNode: { id: NodeId.make(`node-${ordinal}`) } as OrchestrationV2ExecutionNode,
              checkpointScope: {
                id: CheckpointScopeId.make(`cp-${ordinal}`),
                cwd: workspaceRoot,
              } as OrchestrationV2CheckpointScope,
              providerThread: {
                id: ProviderThreadId.make(`pt-${ordinal}`),
                driver,
              } as OrchestrationV2ProviderThread,
              attempt: {
                id: RunAttemptId.make(`att-${ordinal}`),
                providerTurnId: null,
              } as OrchestrationV2RunAttempt,
              attemptId: RunAttemptId.make(`att-${ordinal}`),
              providerTurnOrdinal: ordinal,
              message: {
                messageId: MessageId.make(`msg-${ordinal}`),
                text: `Turn ${ordinal}`,
                attachments: [],
                createdBy: "user" as const,
                creationSource: "web" as const,
              },
              activePanelContext: {
                isOpen: true,
                activeSurfaceId: "file:Memo.docx",
                activeFile: { relativePath: "Memo.docx" },
                openFilePaths: ["Memo.docx"],
                windowId: "win-1",
                panelRevision: 1,
              },
              workPresentation: true,
              modelSelection: { instanceId: providerInstanceId, model: "gpt-5.4" },
              runtimePolicy: {
                runtimeMode: "full-access" as const,
                interactionMode: "default" as const,
                cwd: workspaceRoot,
              },
              ...(shouldStartProviderTurn === undefined ? {} : { shouldStartProviderTurn }),
            });

            // 1. Turn 1 dispatch is forced to FAIL -> cursor MUST NOT advance!
            const deliveredTexts: string[] = [];
            yield* runExec.startRootRun(
              makeRunInput(1, (turnInput) => {
                deliveredTexts.push(
                  turnInput.appContext?.find((c) => c.key === "work_active_panel")?.text ?? "",
                );
                return Effect.fail(
                  new ProviderAdapter.ProviderAdapterTurnStartError({
                    driver,
                    threadId,
                    providerThreadId: ProviderThreadId.make("pt-1"),
                    runId: RunId.make("run-1"),
                    cause: new Error("forced provider dispatch failure"),
                  }),
                );
              }),
            );
            const afterFailed = yield* workPanel.getPendingUserEdits(threadId);
            assert.strictEqual(afterFailed.ackedSeq, 0);
            assert.strictEqual(afterFailed.entries.length, 1);

            // 2. Turn 2 is CANCELLED before dispatch (`shouldStartProviderTurn` -> false) -> cursor MUST NOT advance!
            yield* runExec.startRootRun(
              makeRunInput(
                2,
                () => Effect.void,
                () => Effect.succeed(false),
              ),
            );
            const afterCancelled = yield* workPanel.getPendingUserEdits(threadId);
            assert.strictEqual(afterCancelled.ackedSeq, 0);
            assert.strictEqual(afterCancelled.entries.length, 1);

            // 3. Turn 3 dispatches and SUCCEEDS -> receives edit1 AND mid-turn edit2 stays above cursor!
            yield* runExec.startRootRun(
              makeRunInput(3, (turnInput) =>
                Effect.gen(function* () {
                  deliveredTexts.push(
                    turnInput.appContext?.find((c) => c.key === "work_active_panel")?.text ?? "",
                  );
                  // Simulate a mid-turn manual edit arriving while turn 3 is dispatching!
                  yield* workPanel
                    .appendUserEdits(threadId, [
                      {
                        path: "Memo.docx",
                        summary: { kind: "format", target: "h1", properties: ["bold"] },
                      },
                    ])
                    .pipe(Effect.ignore);
                }),
              ),
            );
            assert.include(deliveredTexts[1] ?? "", "Q4 Summary");
            const afterDelivered = yield* workPanel.getPendingUserEdits(threadId);
            // Cursor advanced to 1 (deliveredThrough), leaving mid-turn edit (seq = 2) ABOVE the cursor!
            assert.strictEqual(afterDelivered.ackedSeq, 1);
            assert.strictEqual(afterDelivered.entries.length, 1);
            assert.strictEqual(afterDelivered.entries[0]?.seq, 2);

            // 4. Turn 4 dispatches and SUCCEEDS -> receives ONLY seq=2 (NOT seq=1 again!), cursor advances to 2!
            yield* runExec.startRootRun(
              makeRunInput(4, (turnInput) => {
                deliveredTexts.push(
                  turnInput.appContext?.find((c) => c.key === "work_active_panel")?.text ?? "",
                );
                return Effect.void;
              }),
            );
            const turn4PanelText = deliveredTexts[2] ?? "";
            assert.notInclude(turn4PanelText, "Q4 Summary");
            assert.include(turn4PanelText, "Memo.docx (format h1): bold");
            const afterTurn4 = yield* workPanel.getPendingUserEdits(threadId);
            assert.strictEqual(afterTurn4.ackedSeq, 2);
            assert.strictEqual(afterTurn4.entries.length, 0);

            const rpc = {
              threadId,
              cwd: workspaceRoot,
              relativePath: "Manual.docx",
              expectedSha256: null,
              contents: "one",
              requestId: "manual-save",
            };
            yield* writeWorkFileViaRpc(undefined, workWriter, rpc, workPanel);
            yield* writeWorkFileViaRpc(undefined, workWriter, rpc, workPanel);
            const manual = yield* workPanel.getPendingUserEdits(threadId);
            assert.lengthOf(manual.entries, 1);
            assert.deepStrictEqual(manual.entries[0]?.summary, {
              kind: "opaque",
              path: "Manual.docx",
            });
            yield* workPanel.appendUserEdits(
              threadId,
              Array.from({ length: 14 }, (_, i) => ({
                path: "Manual.docx",
                summary: {
                  kind: "text" as const,
                  path: "Manual.docx",
                  diff: `edit-${i} ${"x".repeat(300)}`,
                },
              })),
            );
            let delivered = "";
            yield* runExec.startRootRun(
              makeRunInput(5, (turn) => {
                delivered = turn.appContext?.find((c) => c.key === "work_active_panel")?.text ?? "";
                return Effect.void;
              }),
            );
            const remaining = yield* workPanel.getPendingUserEdits(threadId);
            assert.isAbove(remaining.entries.length, 0);
            assert.include(delivered, `[#${remaining.ackedSeq}]`);
            assert.notInclude(delivered, `[#${remaining.ackedSeq + 1}]`);
            assert.strictEqual(remaining.entries[0]?.seq, remaining.ackedSeq + 1);
            // Verify C7 turn-start snapshots were created for Memo.docx!
            const history = yield* workWriter.listHistory({
              workspaceRoot,
              relativePath: "Memo.docx",
            });
            assert.isAtLeast(history.length, 1);
            assert.strictEqual(history[0]?.writer, "turnstart");
          }).pipe(Effect.provide(testLayer));
        } finally {
          NodeFS.rmSync(rootDir, { recursive: true, force: true });
        }
      }),
  );
});
