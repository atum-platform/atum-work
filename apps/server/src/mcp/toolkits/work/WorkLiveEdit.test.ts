// @effect-diagnostics nodeBuiltinImport:off -- End-to-end tests for work_live_edit MCP bridge and WorkPanelBroker integration.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type ActivePanelContext,
  type OrchestrationV2ThreadShell,
  type Project,
  type WorkPanelBrokerLiveEditRequest,
  type WorkPanelBrokerLiveEditResponse,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import { describe, expect } from "vite-plus/test";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkPanelBroker from "../../../project/WorkPanelBroker.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import { sha256Hex } from "../../../project/workFilePaths.ts";
import * as McpHttpServer from "../../../atum/atumMcpHttpServer.ts";
import { hiddenOutsideWorkThreads } from "../../../atum/mcpInvocationHelpers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { WorkToolView } from "../../WorkToolView.ts";
import * as WorkHandlers from "./handlers.ts";
import { WorkToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-work-live-edit-test");
const threadId = ThreadId.make("thread-work-live-edit-1");
const projectId = ProjectId.make("project-work-live-edit-1");
const runId = RunId.make("run-work-live-edit-1");

const UUID_V4_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-4[0-9a-f]{3}-[89ab][0-9a-f]{3}-[0-9a-f]{12}$/i;

const makeScope = (
  overrides?: Partial<McpInvocationContext.McpInvocationScope>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "work-live-edit-token",
  thread: {
    threadId,
    providerSessionId: "provider-session-live-edit",
    providerInstanceId: ProviderInstanceId.make("codex"),
    workPresentation: true,
  } as McpInvocationContext.McpThreadCaller,
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  ...overrides,
});

const testClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "work-live-edit-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "work-live-edit-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const seedThreadRow = (workspaceRoot: string) =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, 'Quarterly Brief', 'codex', 'full-access', 'default', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z', ${JSON.stringify({ worktreePath: workspaceRoot })}
      )
    `;
  });

const makeHarness = (input: {
  readonly workspaceRoot: string;
  readonly fallbackPanelContext?: ActivePanelContext;
}) => {
  const shell = {
    ...McpToolAccessTestkit.liveThreadShell(threadId),
    title: "Quarterly Brief",
    projectId,
    worktreePath: input.workspaceRoot,
    activeRunId: runId,
  } as unknown as OrchestrationV2ThreadShell;
  const project = {
    id: projectId,
    workspaceRoot: input.workspaceRoot,
  } as unknown as Project;

  const sqliteLayer = SqlitePersistence.layerMemory;
  const panelLayer = WorkPanelService.layerSql.pipe(Layer.provide(sqliteLayer));
  const brokerLayer = WorkPanelBroker.layerSql.pipe(Layer.provide(sqliteLayer));
  const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
    getThreadShell: (id) => Effect.succeed(id === threadId ? shell : null),
    getThreadRecords: () =>
      Effect.succeed({
        messages:
          input.fallbackPanelContext === undefined
            ? []
            : [{ role: "user", activePanelContext: input.fallbackPanelContext }],
      } as never),
  });
  const projectsLayer = Layer.mock(ProjectService.ProjectService)({
    getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
  });

  const coreDeps = Layer.mergeAll(
    sqliteLayer,
    panelLayer,
    brokerLayer,
    threadsLayer,
    projectsLayer,
    Layer.succeed(WorkToolView, true),
    Layer.succeed(McpSchema.McpServerClient, testClient),
  );

  return McpHttpServer.toolkitRegistration(WorkToolkit, WorkHandlers.layer).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(coreDeps),
  );
};

interface SimulatedDocsEditor {
  readonly received: WorkPanelBrokerLiveEditRequest[];
  readonly appliedEdits: WorkPanelBrokerLiveEditRequest[];
  readonly setMode: (mode: "editing" | "suggesting" | "viewing") => void;
  readonly setSelection: (selection: string | undefined) => void;
  readonly getEditorVersion: () => number;
  readonly stop: Effect.Effect<void>;
}

const connectSimulatedDocsEditor = (input: {
  readonly broker: WorkPanelBroker.WorkPanelBroker["Service"];
  readonly connectionId: string;
  readonly windowId: string;
  readonly relativePath: string;
  readonly editorInstanceId: string;
  readonly baseSha256: string;
  readonly initialMode?: "editing" | "suggesting" | "viewing";
  readonly initialSelection?: string;
}) =>
  Effect.gen(function* () {
    const received: WorkPanelBrokerLiveEditRequest[] = [];
    const appliedEdits: WorkPanelBrokerLiveEditRequest[] = [];
    let mode: "editing" | "suggesting" | "viewing" = input.initialMode ?? "editing";
    let selection: string | undefined = input.initialSelection;
    let editorVersion = 0;
    let engineVersion = 1;
    const paragraphs = [
      { story: "body", paraId: "body:p0", text: "Quarterly Report", styleId: "Heading1" },
      { story: "body", paraId: "body:p1", text: "Revenue grew in every region." },
    ];

    const stream = yield* input.broker.connect(input.connectionId, {
      threadId,
      windowId: input.windowId,
      openFiles: [
        {
          relativePath: input.relativePath,
          editorInstanceId: input.editorInstanceId,
          editorVersion,
          dirty: false,
        },
      ],
    });
    const connectedQueue = yield* Queue.unbounded<void>();

    const handleLiveEdit = (
      event: WorkPanelBrokerLiveEditRequest,
    ): Effect.Effect<WorkPanelBrokerLiveEditResponse> =>
      Effect.gen(function* () {
        received.push(event);
        if (event.relativePath !== input.relativePath) {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "stale_target",
            reason: "path",
            editorVersion,
            currentSha256: input.baseSha256,
          };
        }
        if (event.baseSha256 !== input.baseSha256) {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "stale_target",
            reason: "base",
            editorVersion,
            currentSha256: input.baseSha256,
          };
        }
        if (event.operation === "readParagraphs" || event.operation === "readContent") {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "applied",
            editorVersion,
            result: {
              version: `v${engineVersion}`,
              truncated: false,
              paragraphs,
            },
          };
        }
        if (event.operation === "validateEdits") {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "applied",
            editorVersion,
            result: { ok: true, version: `v${engineVersion}` },
          };
        }
        if (event.operation === "applyEdits" || event.operation === "proposeChanges") {
          if (event.expectedVersion !== editorVersion) {
            return {
              kind: "live_edit",
              requestId: event.requestId,
              status: "stale_target",
              reason: "version",
              editorVersion,
              currentSha256: input.baseSha256,
            };
          }
          if (event.selection !== undefined && event.selection !== selection) {
            return {
              kind: "live_edit",
              requestId: event.requestId,
              status: "stale_target",
              reason: "selection",
              editorVersion,
              currentSha256: input.baseSha256,
            };
          }
          if (mode === "viewing" && event.operation === "applyEdits") {
            return {
              kind: "live_edit",
              requestId: event.requestId,
              status: "stale_target",
              reason: "viewing",
              editorVersion,
              currentSha256: input.baseSha256,
            };
          }
          const payload = (event.payload ?? {}) as { expectVersion?: string };
          if (payload.expectVersion !== `v${engineVersion}`) {
            return {
              kind: "live_edit",
              requestId: event.requestId,
              status: "stale_target",
              reason: "version",
              editorVersion,
              currentSha256: input.baseSha256,
            };
          }
          appliedEdits.push(event);
          editorVersion += 1;
          engineVersion += 1;
          yield* input.broker.updateOpenFiles(input.connectionId, threadId, [
            {
              relativePath: input.relativePath,
              editorInstanceId: input.editorInstanceId,
              editorVersion,
              dirty: true,
            },
          ]);
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "applied",
            editorVersion,
            result:
              event.operation === "applyEdits"
                ? { version: `v${engineVersion}`, applied: true }
                : { snapshot: { version: `v${engineVersion}`, proposalCount: 1 } },
          };
        }
        return {
          kind: "live_edit",
          requestId: event.requestId,
          status: "stale_target",
          reason: "unsupported_operation",
        };
      });

    const fiber = yield* stream.pipe(
      Stream.runForEach((event) => {
        if (event.kind === "connected") {
          return Queue.offer(connectedQueue, undefined).pipe(Effect.asVoid);
        }
        if (event.kind !== "live_edit") return Effect.void;
        return handleLiveEdit(event).pipe(
          Effect.flatMap((response) => input.broker.respond(input.connectionId, response)),
          Effect.ignore,
        );
      }),
      Effect.forkChild,
    );
    yield* Queue.take(connectedQueue);

    return {
      received,
      appliedEdits,
      setMode: (next) => {
        mode = next;
      },
      setSelection: (next) => {
        selection = next;
      },
      getEditorVersion: () => editorVersion,
      stop: Fiber.interrupt(fiber).pipe(Effect.asVoid),
    } satisfies SimulatedDocsEditor;
  });

describe("work_live_edit MCP bridge (W3a Docs studio)", () => {
  it.effect("is hidden outside Work threads and refuses Code-mode or outside callers", () =>
    Effect.gen(function* () {
      const workspace = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-visibility-")),
      );
      try {
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), Buffer.from("doc-v1")),
        );
        yield* Effect.gen(function* () {
          yield* seedThreadRow(workspace);
          const server = yield* McpServer.McpServer;
          const entry = server.tools.find(({ tool }) => tool.name === "work_live_edit");
          expect(entry).toBeDefined();

          // EnabledWhen predicate must hide work_live_edit in Code-mode threads and reveal it in Work threads.
          const enabledWhen = Context.getOrUndefined(entry!.annotations, McpSchema.EnabledWhen);
          expect(enabledWhen).toBe(hiddenOutsideWorkThreads);

          const enabledInCode = yield* Effect.sync(() =>
            hiddenOutsideWorkThreads(),
          ).pipe(
            Effect.provideService(
              McpInvocationContext.McpInvocationContext,
              makeScope({
                thread: {
                  threadId,
                  providerSessionId: "code-session",
                  providerInstanceId: ProviderInstanceId.make("codex"),
                  workPresentation: false,
                } as McpInvocationContext.McpThreadCaller,
              }),
            ),
          );
          expect(enabledInCode).toBe(false);

          const enabledInWork = yield* Effect.sync(() =>
            hiddenOutsideWorkThreads(),
          ).pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
          expect(enabledInWork).toBe(true);

          // Direct invocation from Code-mode thread or outside client must fail with capability_denied (-32602).
          const codeCall = yield* server
            .callTool({
              name: "work_live_edit",
              arguments: { path: "Brief.docx", operation: "readParagraphs" },
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                makeScope({
                  thread: {
                    threadId,
                    providerSessionId: "code-session",
                    providerInstanceId: ProviderInstanceId.make("codex"),
                    workPresentation: false,
                  } as McpInvocationContext.McpThreadCaller,
                }),
              ),
              Effect.flip,
            );
          expect(codeCall.code).toBe(-32602);

          const outsideCall = yield* server
            .callTool({
              name: "work_live_edit",
              arguments: { path: "Brief.docx", operation: "readParagraphs" },
            })
            .pipe(
              Effect.provideService(
                McpInvocationContext.McpInvocationContext,
                makeScope({ thread: undefined }),
              ),
              Effect.flip,
            );
          expect(outsideCall.code).toBe(-32602);
        }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "rejects path traversal, absolute paths, internal folders, and symlink escapes before reaching WorkPanelBroker",
    () =>
      Effect.gen(function* () {
        const outer = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-bounds-")),
        );
        const workspace = NodePath.join(outer, "workspace");
        try {
          const outsideFile = NodePath.join(outer, "secret.docx");
          const briefBytes = Buffer.from("brief-content");
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(workspace, { recursive: true });
            await NodeFSP.mkdir(NodePath.join(workspace, "subdir"), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(workspace, ".atum", "history", "Brief.docx"), {
              recursive: true,
            });
            await NodeFSP.writeFile(outsideFile, Buffer.from("outside-secret"));
            await NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), briefBytes);
            await NodeFSP.writeFile(
              NodePath.join(workspace, ".atum", "history", "Brief.docx", "v1.bin"),
              Buffer.from("hist"),
            );
            await NodeFSP.symlink(outsideFile, NodePath.join(workspace, "escape.docx"));
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            const editor = yield* connectSimulatedDocsEditor({
              broker,
              connectionId: "conn-bounds",
              windowId: "win-bounds",
              relativePath: "Brief.docx",
              editorInstanceId: "ed-bounds",
              baseSha256: sha256Hex(briefBytes),
            });

            try {
              const badPaths = [
                "../secret.docx",
                outsideFile,
                "escape.docx",
                ".git/config",
                ".atum/history/Brief.docx/v1.bin",
                "subdir",
                "does-not-exist.docx",
              ];
              for (const badPath of badPaths) {
                const res = yield* server
                  .callTool({
                    name: "work_live_edit",
                    arguments: { path: badPath, operation: "readParagraphs" },
                  })
                  .pipe(
                    Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                  );
                expect(res.isError, `expected error for ${badPath}`).toBe(true);
              }
              // None of the invalid paths should ever reach the broker/editor.
              expect(editor.received).toHaveLength(0);
            } finally {
              yield* editor.stop;
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(outer, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "drives readParagraphs, validateEdits, applyEdits, and proposeChanges end-to-end through WorkPanelBroker bound to initiating window",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-e2e-")),
        );
        try {
          const briefBytes = Buffer.from("docx-bytes-v1");
          const briefSha = sha256Hex(briefBytes);
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), briefBytes),
          );

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const workPanel = yield* WorkPanelService.WorkPanelService;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            // Connect two windows; bind turn connection strictly to conn-A.
            const editorA = yield* connectSimulatedDocsEditor({
              broker,
              connectionId: "conn-A",
              windowId: "win-A",
              relativePath: "Brief.docx",
              editorInstanceId: "ed-A",
              baseSha256: briefSha,
              initialSelection: "paragraph body:p1: Revenue grew",
            });
            const editorB = yield* connectSimulatedDocsEditor({
              broker,
              connectionId: "conn-B",
              windowId: "win-B",
              relativePath: "Brief.docx",
              editorInstanceId: "ed-B",
              baseSha256: briefSha,
            });
            yield* workPanel.recordTurnConnection(threadId, "conn-A");

            try {
              // 1. Read op without requestId -> auto-generates UUIDv4 and returns paragraphs + editorVersion.
              const readRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "readParagraphs",
                    payload: { view: "accepted" },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(readRes.isError).toBe(false);
              const readBody = readRes.structuredContent as {
                ok: boolean;
                brokerStatus: string;
                requestId: string;
                path: string;
                operation: string;
                applied: boolean;
                editorVersion: number;
                result: { version: string; paragraphs: ReadonlyArray<{ paraId: string }> };
              };
              expect(readBody.ok).toBe(true);
              expect(readBody.brokerStatus).toBe("acknowledged");
              expect(readBody.requestId).toMatch(UUID_V4_PATTERN);
              expect(readBody.path).toBe("Brief.docx");
              expect(readBody.applied).toBe(true);
              expect(readBody.editorVersion).toBe(0);
              expect(readBody.result.version).toBe("v1");
              expect(readBody.result.paragraphs).toHaveLength(2);
              // Bound strictly to conn-A; conn-B never received the frame.
              expect(editorA.received).toHaveLength(1);
              expect(editorB.received).toHaveLength(0);

              // 2. applyEdits with explicit expectSha256, expectEditorVersion, expectSelection, and requestId.
              const applyRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: briefSha,
                    expectEditorVersion: 0,
                    expectSelection: "paragraph body:p1: Revenue grew",
                    requestId: "edit-req-1",
                    payload: {
                      expectVersion: "v1",
                      steps: [
                        {
                          op: "insertText",
                          target: { kind: "paragraph", story: "body", paraId: "body:p1" },
                          at: "end",
                          text: " Strong Q4 momentum.",
                        },
                      ],
                    },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(applyRes.isError).toBe(false);
              expect(applyRes.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "edit-req-1",
                path: "Brief.docx",
                operation: "applyEdits",
                applied: true,
                editorVersion: 1,
                result: { version: "v2", applied: true },
              });
              expect(editorA.appliedEdits).toHaveLength(1);
              expect(editorB.appliedEdits).toHaveLength(0);

              // 3. proposeChanges with updated editorVersion 1 & engine version v2.
              const proposeRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "proposeChanges",
                    expectSha256: briefSha,
                    expectEditorVersion: 1,
                    requestId: "propose-req-1",
                    payload: {
                      expectVersion: "v2",
                      proposals: [
                        { paraId: "body:p1", search: "grew", replaceWith: "accelerated" },
                      ],
                    },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(proposeRes.isError).toBe(false);
              expect(proposeRes.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "propose-req-1",
                path: "Brief.docx",
                operation: "proposeChanges",
                applied: true,
                editorVersion: 2,
                result: { snapshot: { version: "v3", proposalCount: 1 } },
              });
              expect(editorA.appliedEdits).toHaveLength(2);
            } finally {
              yield* editorA.stop;
              yield* editorB.stop;
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "returns structured STALE_TARGET and VIEWING_MODE without mutating, and replays duplicate requestId idempotently",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-stale-replay-")),
        );
        try {
          const briefBytes = Buffer.from("docx-bytes-stale");
          const briefSha = sha256Hex(briefBytes);
          const staleSha = "f".repeat(64);
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), briefBytes),
          );

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            const editor = yield* connectSimulatedDocsEditor({
              broker,
              connectionId: "conn-1",
              windowId: "win-1",
              relativePath: "Brief.docx",
              editorInstanceId: "ed-1",
              baseSha256: briefSha,
              initialSelection: "paragraph body:p1: Revenue grew",
            });

            try {
              // A single open editor is not sufficient evidence of which window sent the turn.
              expect(yield* broker.getConnectedEditor(threadId, "Brief.docx")).toEqual({
                status: "not_connected",
              });
              const panel = yield* WorkPanelService.WorkPanelService;
              yield* panel.recordTurnConnection(threadId, "conn-1");
              // 1. Wrong baseSha256 -> STALE_TARGET with currentSha256 & currentEditorVersion, nothing applied.
              const staleBaseRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: staleSha,
                    expectEditorVersion: 0,
                    requestId: "stale-base-1",
                    payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(staleBaseRes.isError).toBe(false);
              expect(staleBaseRes.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                brokerStatus: "stale_target",
                reason: "base",
                requestId: "stale-base-1",
                retryable: true,
                currentEditorVersion: 0,
                currentSha256: briefSha,
              });
              expect(editor.appliedEdits).toHaveLength(0);

              // 2. Wrong selection -> STALE_TARGET (selection), nothing applied.
              const staleSelRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: briefSha,
                    expectEditorVersion: 0,
                    expectSelection: "paragraph body:p0: Quarterly Report",
                    requestId: "stale-sel-1",
                    payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(staleSelRes.isError).toBe(false);
              expect(staleSelRes.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                brokerStatus: "stale_target",
                reason: "selection",
                requestId: "stale-sel-1",
                retryable: true,
                currentEditorVersion: 0,
                currentSha256: briefSha,
              });
              expect(editor.appliedEdits).toHaveLength(0);

              // 3. Viewing mode refusal -> VIEWING_MODE, non-retryable, nothing applied.
              editor.setMode("viewing");
              const viewingRes = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: briefSha,
                    expectEditorVersion: 0,
                    requestId: "viewing-refusal-1",
                    payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(viewingRes.isError).toBe(false);
              expect(viewingRes.structuredContent).toMatchObject({
                ok: false,
                code: "VIEWING_MODE",
                brokerStatus: "stale_target",
                reason: "viewing",
                requestId: "viewing-refusal-1",
                retryable: false,
                currentEditorVersion: 0,
                currentSha256: briefSha,
              });
              expect(editor.appliedEdits).toHaveLength(0);

              // 4. Switch back to editing, apply once, then replay the EXACT same requestId -> idempotent!
              editor.setMode("editing");
              const firstApply = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: briefSha,
                    expectEditorVersion: 0,
                    requestId: "idempotent-edit-1",
                    payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(firstApply.isError).toBe(false);
              expect(firstApply.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "idempotent-edit-1",
                path: "Brief.docx",
                operation: "applyEdits",
                applied: true,
                editorVersion: 1,
                result: { version: "v2", applied: true },
              });
              expect(editor.appliedEdits).toHaveLength(1);
              expect(editor.getEditorVersion()).toBe(1);

              // Replay the exact same call (still carrying expectEditorVersion: 0!).
              const replayApply = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "applyEdits",
                    expectSha256: briefSha,
                    expectEditorVersion: 0,
                    requestId: "idempotent-edit-1",
                    payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(replayApply.isError).toBe(false);
              expect(replayApply.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "idempotent-edit-1",
                path: "Brief.docx",
                operation: "applyEdits",
                applied: true,
                editorVersion: 1,
                replayed: true,
                result: { version: "v2", applied: true },
              });
              // Editor was NOT mutated a second time!
              expect(editor.appliedEdits).toHaveLength(1);
              expect(editor.getEditorVersion()).toBe(1);

              // Reusing the same requestId for a different operation is refused cleanly.
              const mismatchedReplay = yield* server
                .callTool({
                  name: "work_live_edit",
                  arguments: {
                    path: "Brief.docx",
                    operation: "proposeChanges",
                    expectSha256: briefSha,
                    expectEditorVersion: 1,
                    requestId: "idempotent-edit-1",
                    payload: { expectVersion: "v2", proposals: [] },
                  },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(mismatchedReplay.isError).toBe(false);
              expect(mismatchedReplay.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "duplicate_request_id_mismatch",
                requestId: "idempotent-edit-1",
                retryable: false,
              });
              const replay = (relativePath: string) =>
                broker.dispatchLiveEdit({
                  threadId,
                  connectionId: "conn-1",
                  relativePath,
                  baseSha256: briefSha,
                  expectedVersion: 0,
                  requestId: "idempotent-edit-1",
                  operation: "applyEdits",
                  payload: {},
                });
              expect(yield* replay("Other.docx")).toMatchObject({
                status: "stale_target",
                reason: "duplicate_request_id_mismatch",
              });
              // An unresolved durable record for the same path takes precedence over the LRU.
              const sql = yield* SqlClient.SqlClient;
              yield* sql`UPDATE work_file_write_log SET state = 'unknown_outcome'
                WHERE thread_id = ${threadId} AND request_id = 'idempotent-edit-1'`;
              expect(yield* replay("Brief.docx").pipe(Effect.flip)).toMatchObject({
                requestId: "idempotent-edit-1",
                path: "Brief.docx",
              });
            } finally {
              yield* editor.stop;
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "returns structured NO_CONNECTED_EDITOR, UNKNOWN_OUTCOME (disconnect-before-ACK), RECONCILE_REQUIRED (held path), and TIMEOUT",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-failures-")),
        );
        try {
          const briefBytes = Buffer.from("docx-bytes-failures");
          const memoBytes = Buffer.from("docx-bytes-timeout");
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), briefBytes);
            await NodeFSP.writeFile(NodePath.join(workspace, "Memo.docx"), memoBytes);
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            // 1. No connected editor at all -> NO_CONNECTED_EDITOR.
            const noEditorRes = yield* server
              .callTool({
                name: "work_live_edit",
                arguments: {
                  path: "Brief.docx",
                  operation: "readParagraphs",
                  requestId: "no-ed-1",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(noEditorRes.isError).toBe(false);
            expect(noEditorRes.structuredContent).toMatchObject({
              ok: false,
              code: "NO_CONNECTED_EDITOR",
              brokerStatus: "not_connected",
              requestId: "no-ed-1",
              path: "Brief.docx",
              retryable: false,
            });

            // 2. Disconnect-before-ACK -> UNKNOWN_OUTCOME with explicit non-blind-retry hint, leaving path held!
            const panel = yield* WorkPanelService.WorkPanelService;
            yield* panel.recordTurnConnection(threadId, "conn-drop");
            const disconnectStream = yield* broker.connect("conn-drop", {
              threadId,
              windowId: "win-drop",
              openFiles: [
                {
                  relativePath: "Brief.docx",
                  editorInstanceId: "ed-drop",
                  editorVersion: 0,
                  dirty: false,
                },
              ],
            });
            const dropEvents = yield* Queue.unbounded<unknown>();
            const dropFiber = yield* disconnectStream.pipe(
              Stream.tap((evt) => Queue.offer(dropEvents, evt)),
              Stream.runDrain,
              Effect.forkChild,
            );
            // Consume connected event.
            yield* Queue.take(dropEvents);

            const unknownCallFiber = yield* server
              .callTool({
                name: "work_live_edit",
                arguments: {
                  path: "Brief.docx",
                  operation: "applyEdits",
                  requestId: "drop-edit-1",
                  payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                },
              })
              .pipe(
                Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                Effect.forkChild,
              );
            // Wait for live_edit frame to be delivered, then disconnect BEFORE ACK!
            yield* Queue.take(dropEvents);
            yield* broker.disconnectConnection("conn-drop");

            const unknownRes = yield* Fiber.join(unknownCallFiber);
            yield* Fiber.interrupt(dropFiber);
            expect(unknownRes.isError).toBe(false);
            expect(unknownRes.structuredContent).toMatchObject({
              ok: false,
              code: "UNKNOWN_OUTCOME",
              brokerStatus: "unknown_outcome",
              reason: "disconnected",
              requestId: "drop-edit-1",
              path: "Brief.docx",
              retryable: false,
            });
            expect(
              (unknownRes.structuredContent as { hint?: string }).hint?.toLowerCase(),
            ).toContain("do not blindly retry");

            // 3. Subsequent live edit on the held path -> RECONCILE_REQUIRED with heldPath & heldRequestId!
            const heldRes = yield* server
              .callTool({
                name: "work_live_edit",
                arguments: {
                  path: "Brief.docx",
                  operation: "readParagraphs",
                  requestId: "after-hold-1",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(heldRes.isError).toBe(false);
            expect(heldRes.structuredContent).toMatchObject({
              ok: false,
              code: "RECONCILE_REQUIRED",
              brokerStatus: "reconcile_required",
              requestId: "after-hold-1",
              path: "Brief.docx",
              heldPath: "Brief.docx",
              heldRequestId: "drop-edit-1",
              retryable: false,
            });

            // 4. Timeout waiting for ACK on Memo.docx -> TIMEOUT with brokerStatus: "unknown_outcome" & hint.
            yield* panel.recordTurnConnection(threadId, "conn-silent");
            const silentStream = yield* broker.connect("conn-silent", {
              threadId,
              windowId: "win-silent",
              openFiles: [
                {
                  relativePath: "Memo.docx",
                  editorInstanceId: "ed-silent",
                  editorVersion: 0,
                  dirty: false,
                },
              ],
            });
            const silentEvents = yield* Queue.unbounded<unknown>();
            const silentFiber = yield* silentStream.pipe(
              Stream.tap((evt) => Queue.offer(silentEvents, evt)),
              Stream.runDrain,
              Effect.forkChild,
            );
            yield* Queue.take(silentEvents);

            const timeoutRes = yield* server
              .callTool({
                name: "work_live_edit",
                arguments: {
                  path: "Memo.docx",
                  operation: "applyEdits",
                  requestId: "timeout-edit-1",
                  timeoutMs: 60,
                  payload: { expectVersion: "v1", steps: [{ op: "insertText" }] },
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            yield* Fiber.interrupt(silentFiber);
            expect(timeoutRes.isError).toBe(false);
            expect(timeoutRes.structuredContent).toMatchObject({
              ok: false,
              code: "TIMEOUT",
              brokerStatus: "unknown_outcome",
              reason: "timeout",
              requestId: "timeout-edit-1",
              path: "Memo.docx",
              retryable: false,
            });
            expect(
              (timeoutRes.structuredContent as { hint?: string }).hint?.toLowerCase(),
            ).toContain("do not blindly retry");
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect("never reroutes a disconnected initiating window to another connected window", () =>
    Effect.gen(function* () {
      const workspace = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3a-live-edit-window-bind-")),
      );
      try {
        const briefBytes = Buffer.from("docx-window-binding");
        const briefSha = sha256Hex(briefBytes);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(workspace, "Brief.docx"), briefBytes),
        );

        yield* Effect.gen(function* () {
          yield* seedThreadRow(workspace);
          const server = yield* McpServer.McpServer;
          const workPanel = yield* WorkPanelService.WorkPanelService;
          const broker = yield* WorkPanelBroker.WorkPanelBroker;

          // Window B is connected and has Brief.docx open, while the turn originated from conn-A which disconnected.
          const editorB = yield* connectSimulatedDocsEditor({
            broker,
            connectionId: "conn-B",
            windowId: "win-B",
            relativePath: "Brief.docx",
            editorInstanceId: "ed-B",
            baseSha256: briefSha,
          });
          yield* workPanel.recordTurnConnection(threadId, "conn-A");
          yield* workPanel.disconnectConnection("conn-A");
          expect(yield* workPanel.getTurnConnection(threadId)).toBe("conn-A");

          try {
            const res = yield* server
              .callTool({
                name: "work_live_edit",
                arguments: {
                  path: "Brief.docx",
                  operation: "readParagraphs",
                  requestId: "no-reroute-1",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(res.isError).toBe(false);
            expect(res.structuredContent).toMatchObject({
              ok: false,
              code: "NO_CONNECTED_EDITOR",
              brokerStatus: "not_connected",
              requestId: "no-reroute-1",
            });
            // Secondary window B MUST NOT receive the live edit.
            expect(editorB.received).toHaveLength(0);
          } finally {
            yield* editorB.stop;
          }
        }).pipe(
          Effect.provide(
            makeHarness({
              workspaceRoot: workspace,
              fallbackPanelContext: {
                isOpen: true,
                activeSurfaceId: "file:Brief.docx",
                connectionId: "conn-A",
                openFilePaths: ["Brief.docx"],
              },
            }),
          ),
        );
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
      }
    }),
  );
});

/**
 * The open Sheets studio as the broker sees it: bound to the user's selected range, the engine
 * version its reads return, and the editor version; structural steps refused as `unsupported`.
 */
const connectSimulatedSheetsEditor = (input: {
  readonly broker: WorkPanelBroker.WorkPanelBroker["Service"];
  readonly connectionId: string;
  readonly relativePath: string;
  readonly baseSha256: string;
  readonly initialSelection: string;
}) =>
  Effect.gen(function* () {
    const received: WorkPanelBrokerLiveEditRequest[] = [];
    const appliedEdits: WorkPanelBrokerLiveEditRequest[] = [];
    let selection = input.initialSelection;
    let editorVersion = 0;
    let engineVersion = 1;
    const column = new Map<string, string>();

    const stream = yield* input.broker.connect(input.connectionId, {
      threadId,
      windowId: "win-sheets",
      openFiles: [
        {
          relativePath: input.relativePath,
          editorInstanceId: "ed-sheets",
          editorVersion,
          dirty: false,
        },
      ],
    });
    const connectedQueue = yield* Queue.unbounded<void>();
    const stale = (event: WorkPanelBrokerLiveEditRequest, reason: string) =>
      ({
        kind: "live_edit",
        requestId: event.requestId,
        status: "stale_target",
        reason,
        editorVersion,
        currentSha256: input.baseSha256,
      }) satisfies WorkPanelBrokerLiveEditResponse;

    const handleLiveEdit = (
      event: WorkPanelBrokerLiveEditRequest,
    ): Effect.Effect<WorkPanelBrokerLiveEditResponse> =>
      Effect.gen(function* () {
        received.push(event);
        if (event.relativePath !== input.relativePath) return stale(event, "path");
        if (event.baseSha256 !== input.baseSha256) return stale(event, "base");
        const payload = (event.payload ?? {}) as {
          expectVersion?: string;
          steps?: Array<{ op: string; range?: string; formulas?: string[][] }>;
        };
        if (event.operation === "readCells") {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "applied",
            editorVersion,
            result: {
              version: `v${engineVersion}`,
              selection,
              truncated: false,
              ranges: [
                {
                  range: "'Doanh thu'!E2:E3",
                  cells: [
                    [{ a1: "E2", formula: column.get("E2") ?? null }],
                    [{ a1: "E3", formula: column.get("E3") ?? null }],
                  ],
                },
              ],
            },
          };
        }
        if (event.operation !== "applyEdits") return stale(event, "unsupported_operation");
        if (event.expectedVersion !== editorVersion) return stale(event, "version");
        if (event.selection !== undefined && event.selection !== selection) {
          return stale(event, "selection");
        }
        if (payload.steps?.some((step) => step.op === "insertRows")) {
          return stale(event, "unsupported");
        }
        if (payload.expectVersion !== `v${engineVersion}`) return stale(event, "version");
        appliedEdits.push(event);
        for (const step of payload.steps ?? []) {
          step.formulas?.forEach(([formula], index) => column.set(`E${index + 2}`, formula ?? ""));
        }
        editorVersion += 1;
        engineVersion += 1;
        yield* input.broker.updateOpenFiles(input.connectionId, threadId, [
          {
            relativePath: input.relativePath,
            editorInstanceId: "ed-sheets",
            editorVersion,
            dirty: true,
          },
        ]);
        return {
          kind: "live_edit",
          requestId: event.requestId,
          status: "applied",
          editorVersion,
          result: { version: `v${engineVersion}`, applied: true, changedCells: 2 },
        };
      });

    const fiber = yield* stream.pipe(
      Stream.runForEach((event) => {
        if (event.kind === "connected") {
          return Queue.offer(connectedQueue, undefined).pipe(Effect.asVoid);
        }
        if (event.kind !== "live_edit") return Effect.void;
        return handleLiveEdit(event).pipe(
          Effect.flatMap((response) => input.broker.respond(input.connectionId, response)),
          Effect.ignore,
        );
      }),
      Effect.forkChild,
    );
    yield* Queue.take(connectedQueue);
    return {
      received,
      appliedEdits,
      column,
      setSelection: (next: string) => {
        selection = next;
      },
      stop: Fiber.interrupt(fiber).pipe(Effect.asVoid),
    };
  });

describe("work_live_edit MCP bridge (W3b Sheets studio)", () => {
  it.effect(
    "reads cells and writes formulas into the selected range, refusing a moved selection, a stale read and structural steps",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3b-live-edit-sheets-")),
        );
        try {
          const bytes = Buffer.from("xlsx-bytes-v1");
          const sha = sha256Hex(bytes);
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Budget.xlsx"), bytes),
          );
          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const workPanel = yield* WorkPanelService.WorkPanelService;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;
            const editor = yield* connectSimulatedSheetsEditor({
              broker,
              connectionId: "conn-sheets",
              relativePath: "Budget.xlsx",
              baseSha256: sha,
              initialSelection: "'Doanh thu'!B2:D3",
            });
            yield* workPanel.recordTurnConnection(threadId, "conn-sheets");
            const call = (args: Record<string, unknown>) =>
              server
                .callTool({ name: "work_live_edit", arguments: { path: "Budget.xlsx", ...args } })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
            const sumStep = {
              op: "setFormulas",
              range: "'Doanh thu'!E2:E3",
              formulas: [["=SUM(B2:D2)"], ["=SUM(B3:D3)"]],
            };
            try {
              // 1. readCells: the engine version and the user's selection.
              const read = yield* call({ operation: "readCells", payload: {} });
              expect(read.isError).toBe(false);
              expect(read.structuredContent).toMatchObject({
                ok: true,
                brokerStatus: "acknowledged",
                operation: "readCells",
                editorVersion: 0,
                result: { version: "v1", selection: "'Doanh thu'!B2:D3" },
              });

              // 2. The user moved the selection before the edit arrived: STALE_TARGET, nothing applied.
              editor.setSelection("'Doanh thu'!A7");
              const moved = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: "'Doanh thu'!B2:D3",
                requestId: "sheets-moved",
                payload: { expectVersion: "v1", steps: [sumStep] },
              });
              expect(moved.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "selection",
                requestId: "sheets-moved",
                retryable: true,
              });
              expect(editor.appliedEdits).toHaveLength(0);

              // 3. Back on B2:D3: one applied transaction.
              editor.setSelection("'Doanh thu'!B2:D3");
              const applied = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: "'Doanh thu'!B2:D3",
                requestId: "sheets-sum",
                payload: { expectVersion: "v1", steps: [sumStep] },
              });
              expect(applied.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "sheets-sum",
                path: "Budget.xlsx",
                operation: "applyEdits",
                applied: true,
                editorVersion: 1,
                result: { version: "v2", applied: true, changedCells: 2 },
              });
              expect(editor.column.get("E3")).toBe("=SUM(B3:D3)");

              // 4. A duplicate requestId replays the settled result without applying twice.
              const replay = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: "'Doanh thu'!B2:D3",
                requestId: "sheets-sum",
                payload: { expectVersion: "v1", steps: [sumStep] },
              });
              expect(replay.structuredContent).toMatchObject({
                ok: true,
                requestId: "sheets-sum",
                editorVersion: 1,
                replayed: true,
              });
              expect(editor.appliedEdits).toHaveLength(1);

              // 5. A stale engine read is refused.
              const staleRead = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 1,
                requestId: "sheets-stale",
                payload: { expectVersion: "v1", steps: [sumStep] },
              });
              expect(staleRead.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "version",
                currentEditorVersion: 1,
              });

              // 6. Structural steps are not live edits: refused, not retryable, with a hint.
              const structural = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 1,
                requestId: "sheets-rows",
                payload: { expectVersion: "v2", steps: [{ op: "insertRows", range: "A3" }] },
              });
              expect(structural.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "unsupported",
                retryable: false,
                hint: expect.stringContaining("work_commit_file"),
              });
              expect(editor.appliedEdits).toHaveLength(1);
            } finally {
              yield* editor.stop;
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );
});

/**
 * The open Slides studio as the broker sees it: bound to the user's selected shape, the engine
 * version its reads return, and the editor version; slide and shape creation refused as
 * `unsupported` (edit batches change text, formatting, notes and a shape's rectangle and fill).
 */
const connectSimulatedSlidesEditor = (input: {
  readonly broker: WorkPanelBroker.WorkPanelBroker["Service"];
  readonly connectionId: string;
  readonly relativePath: string;
  readonly baseSha256: string;
  readonly initialSelection: string;
}) =>
  Effect.gen(function* () {
    const appliedEdits: WorkPanelBrokerLiveEditRequest[] = [];
    let selection = input.initialSelection;
    let editorVersion = 0;
    let engineVersion = 1;
    let title = "Kế hoạch quý 4";

    const stream = yield* input.broker.connect(input.connectionId, {
      threadId,
      windowId: "win-slides",
      openFiles: [
        {
          relativePath: input.relativePath,
          editorInstanceId: "ed-slides",
          editorVersion,
          dirty: false,
        },
      ],
    });
    const connectedQueue = yield* Queue.unbounded<void>();
    const stale = (event: WorkPanelBrokerLiveEditRequest, reason: string) =>
      ({
        kind: "live_edit",
        requestId: event.requestId,
        status: "stale_target",
        reason,
        editorVersion,
        currentSha256: input.baseSha256,
      }) satisfies WorkPanelBrokerLiveEditResponse;

    const handleLiveEdit = (
      event: WorkPanelBrokerLiveEditRequest,
    ): Effect.Effect<WorkPanelBrokerLiveEditResponse> =>
      Effect.gen(function* () {
        if (event.relativePath !== input.relativePath) return stale(event, "path");
        if (event.baseSha256 !== input.baseSha256) return stale(event, "base");
        const payload = (event.payload ?? {}) as {
          expectVersion?: string;
          steps?: Array<{ op: string; text?: string }>;
        };
        if (event.operation === "readSlides") {
          return {
            kind: "live_edit",
            requestId: event.requestId,
            status: "applied",
            editorVersion,
            result: {
              version: `v${engineVersion}`,
              slideCount: 4,
              selection,
              selected: { slide: 4, slideId: "slide:3:259", shapeId: "slide:3:259:shape:0" },
              slides: [
                {
                  slide: 4,
                  shapes: [
                    { shapeId: "slide:3:259:shape:0", name: "Tiêu đề", stories: [{ text: title }] },
                  ],
                },
              ],
            },
          };
        }
        if (event.operation === "renderPng") return stale(event, "unsupported");
        if (event.operation !== "applyEdits") return stale(event, "unsupported_operation");
        if (event.expectedVersion !== editorVersion) return stale(event, "version");
        if (event.selection !== undefined && event.selection !== selection) {
          return stale(event, "selection");
        }
        if (payload.steps?.some((step) => step.op === "insertSlide")) {
          return stale(event, "unsupported");
        }
        if (payload.expectVersion !== `v${engineVersion}`) return stale(event, "version");
        appliedEdits.push(event);
        title = payload.steps?.find((step) => step.op === "replaceText")?.text ?? title;
        editorVersion += 1;
        engineVersion += 1;
        yield* input.broker.updateOpenFiles(input.connectionId, threadId, [
          {
            relativePath: input.relativePath,
            editorInstanceId: "ed-slides",
            editorVersion,
            dirty: true,
          },
        ]);
        return {
          kind: "live_edit",
          requestId: event.requestId,
          status: "applied",
          editorVersion,
          result: { version: `v${engineVersion}`, applied: true, changedSlides: ["slide:3:259"] },
        };
      });

    const fiber = yield* stream.pipe(
      Stream.runForEach((event) => {
        if (event.kind === "connected") {
          return Queue.offer(connectedQueue, undefined).pipe(Effect.asVoid);
        }
        if (event.kind !== "live_edit") return Effect.void;
        return handleLiveEdit(event).pipe(
          Effect.flatMap((response) => input.broker.respond(input.connectionId, response)),
          Effect.ignore,
        );
      }),
      Effect.forkChild,
    );
    yield* Queue.take(connectedQueue);
    return {
      appliedEdits,
      title: () => title,
      setSelection: (next: string) => {
        selection = next;
      },
      stop: Fiber.interrupt(fiber).pipe(Effect.asVoid),
    };
  });

describe("work_live_edit MCP bridge (W3c Slides studio)", () => {
  it.effect(
    "reads slides and rewrites the selected shape, refusing a moved selection, a stale read, slide creation and slide images",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w3c-live-edit-slides-")),
        );
        try {
          const bytes = Buffer.from("pptx-bytes-v1");
          const sha = sha256Hex(bytes);
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(workspace, "Deck.pptx"), bytes),
          );
          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const workPanel = yield* WorkPanelService.WorkPanelService;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;
            const selected = "Slide 4 › Tiêu đề (slide:3:259:shape:0): “Kế hoạch quý 4”";
            const editor = yield* connectSimulatedSlidesEditor({
              broker,
              connectionId: "conn-slides",
              relativePath: "Deck.pptx",
              baseSha256: sha,
              initialSelection: selected,
            });
            yield* workPanel.recordTurnConnection(threadId, "conn-slides");
            const call = (args: Record<string, unknown>) =>
              server
                .callTool({ name: "work_live_edit", arguments: { path: "Deck.pptx", ...args } })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
            // "Make this shorter": no shape named, so the studio targets the selected one.
            const shorter = { op: "replaceText", text: "Kế hoạch Q4" };
            try {
              // 1. readSlides: the engine version and the user's selected shape on slide 4.
              const read = yield* call({ operation: "readSlides", payload: {} });
              expect(read.isError).toBe(false);
              expect(read.structuredContent).toMatchObject({
                ok: true,
                brokerStatus: "acknowledged",
                operation: "readSlides",
                editorVersion: 0,
                result: { version: "v1", selection: selected, selected: { slide: 4 } },
              });

              // 2. The user selected another shape before the edit arrived: nothing applied.
              editor.setSelection("Slide 4 › Nội dung (slide:3:259:shape:1)");
              const moved = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: selected,
                requestId: "slides-moved",
                payload: { expectVersion: "v1", steps: [shorter] },
              });
              expect(moved.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "selection",
                requestId: "slides-moved",
                retryable: true,
              });
              expect(editor.appliedEdits).toHaveLength(0);

              // 3. Back on the title: one applied transaction.
              editor.setSelection(selected);
              const applied = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: selected,
                requestId: "slides-shorter",
                payload: { expectVersion: "v1", steps: [shorter] },
              });
              expect(applied.structuredContent).toEqual({
                ok: true,
                brokerStatus: "acknowledged",
                requestId: "slides-shorter",
                path: "Deck.pptx",
                operation: "applyEdits",
                applied: true,
                editorVersion: 1,
                result: { version: "v2", applied: true, changedSlides: ["slide:3:259"] },
              });
              expect(editor.title()).toBe("Kế hoạch Q4");

              // 4. A duplicate requestId replays the settled result without applying twice.
              const replay = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 0,
                expectSelection: selected,
                requestId: "slides-shorter",
                payload: { expectVersion: "v1", steps: [shorter] },
              });
              expect(replay.structuredContent).toMatchObject({
                ok: true,
                requestId: "slides-shorter",
                editorVersion: 1,
                replayed: true,
              });
              expect(editor.appliedEdits).toHaveLength(1);

              // 5. A stale engine read is refused.
              const staleRead = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 1,
                requestId: "slides-stale",
                payload: { expectVersion: "v1", steps: [shorter] },
              });
              expect(staleRead.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "version",
                currentEditorVersion: 1,
              });

              // 6. Creating slides is not a live edit: refused, not retryable, with a hint.
              const structural = yield* call({
                operation: "applyEdits",
                expectSha256: sha,
                expectEditorVersion: 1,
                requestId: "slides-insert",
                payload: { expectVersion: "v2", steps: [{ op: "insertSlide" }] },
              });
              expect(structural.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "unsupported",
                retryable: false,
                hint: expect.stringContaining("work_commit_file"),
              });
              // 7. Slide images come from the file-backed render tools.
              const png = yield* call({
                operation: "renderPng",
                expectSha256: sha,
                expectEditorVersion: 1,
                payload: { slide: 4 },
              });
              expect(png.structuredContent).toMatchObject({
                ok: false,
                code: "STALE_TARGET",
                reason: "unsupported",
                retryable: false,
              });
              expect(editor.appliedEdits).toHaveLength(1);
            } finally {
              yield* editor.stop;
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );
});
