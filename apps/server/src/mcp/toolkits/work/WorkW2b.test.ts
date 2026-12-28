// oxlint-disable effecttsgo/node-builtin-import -- End-to-end tests for W2b Work MCP tools, BetterOffice MCP, work_commit_file, and naming gate.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { it } from "@effect/vitest";
import {
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type IsoDateTime,
  type OrchestrationV2ThreadShell,
  type Project,
} from "@t3tools/contracts";
import { assertWorkBrandText } from "@t3tools/shared/workBrandCheck";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import * as workBetterOffice from "@t3tools/shared/workBetterOffice";
import { describe, expect, vi } from "vite-plus/test";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as SqlitePersistence from "../../../persistence/Sqlite.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkFileWriter from "../../../project/WorkFileWriter.ts";
import * as WorkPanelBroker from "../../../project/WorkPanelBroker.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import {
  formatActivePanelAppContext,
  prepareWorkAuthoringContext,
} from "../../../project/workDeliverable.ts";
import { sha256Hex } from "../../../project/workFilePaths.ts";
import { evaluateDeliverableNamingGate } from "../../../project/workNamingGate.ts";
import * as McpHttpServer from "../../../atum/atumMcpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { WorkToolView } from "../../WorkToolView.ts";
import {
  BETTER_OFFICE_STATIC_TOOL_CATALOG,
  CALL_TOOL_TIMEOUT_MS,
  CLOSE_ALL_DRAIN_TIMEOUT_MS,
  CREATE_SESSION_TIMEOUT_MS,
  createOfficeSessionPool,
  IDLE_SESSION_TTL_MS,
  layerBetterOfficeToolkit,
  loadBetterOfficeToolCatalog,
  MAX_ACTIVE_SESSIONS,
  OfficeSessionTimeoutError,
  oldestIdleOfficeThread,
} from "./betterOfficeMcp.ts";
import * as WorkHandlers from "./handlers.ts";
import { WorkToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-w2b-test");
const threadId = ThreadId.make("thread-w2b-1");
const projectId = ProjectId.make("project-w2b-1");
const runId = RunId.make("run-w2b-1");

function buildZip(parts: Readonly<Record<string, string>>): Buffer {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [entryPath, content] of Object.entries(parts)) {
    const name = Buffer.from(entryPath);
    const data = Buffer.from(content);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(Object.keys(parts).length, 8);
  end.writeUInt16LE(Object.keys(parts).length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

const sampleDocx = (text = "Hello BetterOffice World") =>
  buildZip({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:r><w:t>${text}</w:t></w:r></w:p></w:body></w:document>`,
  });

const sampleXlsx = () =>
  buildZip({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/worksheets/sheet1.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/></Types>',
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/worksheets/sheet1.xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData><row r="1"><c r="A1" t="inlineStr"><is><t>Revenue</t></is></c><c r="B1"><v>100</v></c></row></sheetData></worksheet>',
  });

const samplePptx = (title = "Q4 Investor Pitch") =>
  buildZip({
    "[Content_Types].xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/><Override PartName="/ppt/slides/slide1.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.slide+xml"/></Types>',
    "_rels/.rels":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    "ppt/presentation.xml":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/></p:sldIdLst><p:sldSz cx="9144000" cy="6858000"/></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<?xml version="1.0" encoding="UTF-8" standalone="yes"?><Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/></Relationships>',
    "ppt/slides/slide1.xml": `<?xml version="1.0" encoding="UTF-8" standalone="yes"?><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:nvGrpSpPr><p:cNvPr id="1" name=""/><p:cNvGrpSpPr/><p:nvPr/></p:nvGrpSpPr><p:grpSpPr/><p:sp><p:nvSpPr><p:cNvPr id="2" name="Title 1"/><p:cNvSpPr/><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:spPr><a:xfrm><a:off x="457200" y="274638"/><a:ext cx="8229600" cy="1143000"/></a:xfrm></p:spPr><p:txBody><a:bodyPr/><a:lstStyle/><a:p><a:r><a:t>${title}</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>`,
  });

const makeScope = (
  overrides?: Partial<McpInvocationContext.McpInvocationScope>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "work-w2b-token",
  thread: {
    threadId,
    providerSessionId: "provider-session-w2b",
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
  clientInfo: { name: "work-w2b-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "work-w2b-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const seedThreadRow = (workspaceRoot: string, title = "Q4 Board Review") =>
  Effect.gen(function* () {
    const sql = yield* SqlClient.SqlClient;
    yield* sql`
      INSERT OR IGNORE INTO orchestration_v2_projection_threads (
        thread_id, project_id, title, default_provider, runtime_mode, interaction_mode, created_at, updated_at, payload_json
      ) VALUES (
        ${threadId}, ${projectId}, ${title}, 'codex', 'full-access', 'default', '2026-12-14T00:00:00.000Z', '2026-12-14T00:00:00.000Z', ${JSON.stringify({ worktreePath: workspaceRoot })}
      )
    `;
  });

const makeW2bHarness = (input: {
  readonly workspaceRoot: string;
  readonly threadTitle?: string;
  readonly includeBetterOffice?: boolean;
  readonly otherThread?: { readonly id: ThreadId; readonly root: string };
}) => {
  const shell = {
    ...McpToolAccessTestkit.liveThreadShell(threadId),
    title: input.threadTitle ?? "Q4 Board Review",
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
  const writerLayer = WorkFileWriter.layerSql.pipe(
    Layer.provideMerge(brokerLayer),
    Layer.provide(sqliteLayer),
  );
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Minimal stub for W2b MCP handler unit test harness.
  const threadsLayer = Layer.mock(ThreadManagementService.ThreadManagementService)({
    dispatch: () => Effect.succeed({ sequence: 1, storedEvents: [] } as never),
    getThreadShell: (id) =>
      Effect.succeed(
        id === threadId
          ? shell
          : id === input.otherThread?.id
            ? { ...shell, threadId: id, worktreePath: input.otherThread.root }
            : null,
      ),
    getThreadRecords: () => Effect.succeed({ messages: [] } as never),
  });
  // oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Minimal stub for W2b MCP handler unit test harness.
  const projectsLayer = Layer.mock(ProjectService.ProjectService)({
    getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
  });

  const coreDeps = Layer.mergeAll(
    sqliteLayer,
    panelLayer,
    brokerLayer,
    writerLayer,
    threadsLayer,
    projectsLayer,
    Layer.succeed(WorkToolView, true),
    Layer.succeed(McpSchema.McpServerClient, testClient),
  );

  const registrations = input.includeBetterOffice
    ? Layer.mergeAll(
        McpHttpServer.toolkitRegistration(WorkToolkit, WorkHandlers.layer),
        layerBetterOfficeToolkit,
      )
    : McpHttpServer.toolkitRegistration(WorkToolkit, WorkHandlers.layer);

  return registrations.pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(coreDeps),
  );
};

describe("W2b-Core Work MCP & BetterOffice Suite", () => {
  it.effect(
    "work_panel_state returns selection, per-file dirty, userEdits journal, disk SHA-256, held paths with outcomes, and live mid-turn tab switches on initiating connection",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-panel-state-")),
        );
        try {
          const memoBytes = Buffer.from("Draft v1");
          const deckBytes = samplePptx("Board Deck");
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Project Brief.docx"), memoBytes);
            await NodeFSP.writeFile(NodePath.join(workspace, "Board Deck.pptx"), deckBytes);
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const workPanel = yield* WorkPanelService.WorkPanelService;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            // Connect two windows (connA = initiating turn window, connB = secondary window).
            yield* workPanel.reportState("conn-A", {
              threadId,
              windowId: "win-A",
              baseRevision: 0,
              seq: 1,
              patch: {
                panel: {
                  isOpen: true,
                  maximized: false,
                  activeSurfaceId: "file:Project Brief.docx",
                  surfaces: [
                    {
                      id: "file:Project Brief.docx",
                      kind: "file",
                      relativePath: "Project Brief.docx",
                      documentTitle: "Project Brief",
                    },
                    {
                      id: "file:Board Deck.pptx",
                      kind: "file",
                      relativePath: "Board Deck.pptx",
                      documentTitle: "Board Deck",
                    },
                  ],
                },
                files: {
                  "Project Brief.docx": {
                    mode: "edit",
                    dirty: true,
                    baseSha256: sha256Hex(memoBytes),
                  },
                  "Board Deck.pptx": { slide: 3, slideCount: 8 },
                },
                presence: {
                  activeSurfaceId: "file:Project Brief.docx",
                  selection: "Paragraph 2: launch timeline",
                },
                userEdits: [
                  {
                    path: "Project Brief.docx",
                    summary: {
                      kind: "text",
                      path: "Project Brief.docx",
                      anchor: "p2",
                      diff: "- old\n+ new",
                    },
                  },
                ],
              },
            });

            // Bind initiating turn connection to conn-A.
            yield* workPanel.recordTurnConnection(threadId, "conn-A");

            // Connect window B on a different tab.
            yield* workPanel.reportState("conn-B", {
              threadId,
              windowId: "win-B",
              baseRevision: 1,
              seq: 1,
              patch: {
                presence: {
                  activeSurfaceId: "file:Board Deck.pptx",
                  selection: "Slide 3 title",
                },
              },
            });

            // Create a held path on Project Brief.docx via lost live-edit ACK.
            const brokerStream = yield* broker.connect("conn-live", {
              threadId,
              windowId: "win-A",
              openFiles: [
                {
                  relativePath: "Project Brief.docx",
                  editorInstanceId: "ed-1",
                  dirty: true,
                },
              ],
            });
            const eventQueue = yield* Queue.unbounded<unknown>();
            const consumerFiber = yield* brokerStream.pipe(
              Stream.tap((evt) => Queue.offer(eventQueue, evt)),
              Stream.runDrain,
              Effect.forkChild,
            );
            // Wait for connected event.
            yield* Queue.take(eventQueue);

            const liveFiber = yield* broker
              .dispatchLiveEdit({
                threadId,
                connectionId: "conn-live",
                relativePath: "Project Brief.docx",
                baseSha256: sha256Hex(memoBytes),
                expectedVersion: 1,
                operation: "insert_paragraph",
                payload: { text: "Added mid-turn" },
                requestId: "live-hold-1",
              })
              .pipe(Effect.forkChild);
            // Wait for live_edit frame then disconnect before ACK -> unknown_outcome hold.
            yield* Queue.take(eventQueue);
            yield* broker.disconnectConnection("conn-live");
            const liveRes = yield* Fiber.join(liveFiber);
            expect(liveRes.status).toBe("unknown_outcome");
            yield* Fiber.interrupt(consumerFiber);

            // Read work_panel_state: should reflect conn-A (Project Brief.docx), dirty=true, sha256, journal, heldPaths.
            const state1 = yield* server
              .callTool({ name: "work_panel_state", arguments: {} })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(state1.isError).toBe(false);
            const payload1 = state1.structuredContent as {
              readonly panel: { readonly activeSurfaceId: string | null };
              readonly revision: number;
              readonly selection: string | null;
              readonly activeFileSha256: string | null;
              readonly tabs: ReadonlyArray<{
                readonly relativePath?: string;
                readonly active: boolean;
                readonly dirty: boolean;
                readonly diskSha256: string | null;
              }>;
              readonly userEdits: ReadonlyArray<{ readonly seq: number; readonly path: string }>;
              readonly heldPaths: ReadonlyArray<{
                readonly requestId: string;
                readonly path: string;
                readonly reconciliationOutcome: string;
              }>;
            };
            expect(payload1.panel.activeSurfaceId).toBe("file:Project Brief.docx");
            expect(payload1.selection).toBe("Paragraph 2: launch timeline");
            expect(payload1.activeFileSha256).toBe(sha256Hex(memoBytes));
            expect(payload1.revision).toBe(1);
            expect(payload1.userEdits).toHaveLength(1);
            expect(payload1.tabs).toEqual(
              expect.arrayContaining([
                expect.objectContaining({
                  relativePath: "Project Brief.docx",
                  active: true,
                  dirty: true,
                  diskSha256: sha256Hex(memoBytes),
                }),
                expect.objectContaining({
                  relativePath: "Board Deck.pptx",
                  active: false,
                  dirty: false,
                  diskSha256: sha256Hex(deckBytes),
                }),
              ]),
            );
            expect(payload1.heldPaths).toEqual([
              expect.objectContaining({
                requestId: "live-hold-1",
                path: "Project Brief.docx",
                reconciliationOutcome: "not_on_disk",
              }),
            ]);

            // Mid-turn tab switch on initiating connection conn-A!
            yield* workPanel.reportState("conn-A", {
              threadId,
              windowId: "win-A",
              baseRevision: 1,
              seq: 2,
              patch: {
                presence: {
                  activeSurfaceId: "file:Board Deck.pptx",
                  selection: "Slide 3 chart",
                },
              },
            });

            const state2 = yield* server
              .callTool({ name: "work_panel_state", arguments: {} })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(state2.isError).toBe(false);
            const payload2 = state2.structuredContent as typeof payload1;
            expect(payload2.panel.activeSurfaceId).toBe("file:Board Deck.pptx");
            expect(payload2.selection).toBe("Slide 3 chart");
            expect(payload2.activeFileSha256).toBe(sha256Hex(deckBytes));
          }).pipe(Effect.provide(makeW2bHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_active_panel includes selection and caps journal to 10 lines within ~1.5 KiB",
    () =>
      Effect.gen(function* () {
        const edits = Array.from({ length: 15 }, (_, idx) => ({
          seq: idx + 1,
          path: "Project Brief.docx",
          at: "2026-12-14T00:00:00.000Z" as IsoDateTime,
          summary: {
            kind: "text" as const,
            path: "Project Brief.docx",
            anchor: `p${idx + 1}`,
            diff: `Edited paragraph ${idx + 1} with revised metrics ${"x".repeat(40)}`,
          },
        }));
        const included: number[] = [];
        const ctx = yield* Effect.promise(() =>
          formatActivePanelAppContext(
            {
              isOpen: true,
              activeSurfaceId: "file:Project Brief.docx",
              activeFile: { relativePath: "Project Brief.docx", selection: "Summary heading" },
              openFilePaths: ["Project Brief.docx"],
              selection: "Summary heading",
            },
            "/tmp/ws",
            {
              pendingUserEdits: edits,
              onIncluded: (seq) => included.push(seq),
            },
          ),
        );
        expect(ctx).toBeDefined();
        expect(ctx!.text).toContain("Selection: Summary heading");
        expect(ctx!.text).toContain("Recent manual edits since last turn:");
        expect(included.length).toBeLessThanOrEqual(10);
        const journalSection = ctx!.text.slice(
          ctx!.text.indexOf("Recent manual edits since last turn:"),
        );
        expect(Buffer.byteLength(journalSection, "utf8")).toBeLessThanOrEqual(1_536);
      }),
  );

  it.effect(
    "work_open_file supports activate: false (background open without stealing active tab) and highlight targets",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-open-file-")),
        );
        try {
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Project Brief.docx"), sampleDocx());
            await NodeFSP.writeFile(NodePath.join(workspace, "Budget Model.xlsx"), sampleXlsx());
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const workPanel = yield* WorkPanelService.WorkPanelService;

            // Open first file actively.
            const first = yield* server
              .callTool({
                name: "work_open_file",
                arguments: { relativePath: "Project Brief.docx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(first.isError).toBe(false);
            expect(first.structuredContent).toMatchObject({
              opened: true,
              relativePath: "Project Brief.docx",
              activate: true,
            });

            // Open second file in background with cellRange highlight.
            const nextEventFiber = yield* workPanel
              .subscribeOpenFile(threadId)
              .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
            yield* Effect.yieldNow;

            const bg = yield* server
              .callTool({
                name: "work_open_file",
                arguments: {
                  relativePath: "Budget Model.xlsx",
                  activate: false,
                  highlight: { kind: "cellRange", range: "B2:D9", sheet: "Summary" },
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(bg.isError).toBe(false);
            expect(bg.structuredContent).toMatchObject({
              opened: true,
              relativePath: "Budget Model.xlsx",
              activate: false,
              highlight: { kind: "cellRange", range: "B2:D9", sheet: "Summary" },
            });

            const events = Array.from(yield* Fiber.join(nextEventFiber));
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({
              relativePath: "Budget Model.xlsx",
              activate: false,
              highlight: { kind: "cellRange", range: "B2:D9", sheet: "Summary" },
            });

            // Active surface MUST STILL be Project Brief.docx (background open did not steal focus).
            const state = yield* workPanel.getState(threadId);
            expect(state?.panel.activeSurfaceId).toBe("file:Project Brief.docx");
            expect(state?.panel.surfaces.map((s) => s.id)).toEqual([
              "file:Project Brief.docx",
              "file:Budget Model.xlsx",
            ]);
          }).pipe(Effect.provide(makeW2bHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_commit_file enforces required baseSha256, C4 multi-window flush, C5 no stale promotion, C6 replay, held-path RECONCILE_REQUIRED + reconciles, and hiddenOutsideWorkThreads",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-commit-file-")),
        );
        try {
          const v0Bytes = Buffer.from("Version 0 content");
          const v0Hash = sha256Hex(v0Bytes);
          const v1UserBytes = Buffer.from("Version 1 user edit");
          const v1UserHash = sha256Hex(v1UserBytes);
          const exportedBytes = Buffer.from("Assistant exported revision");
          const exportedHash = sha256Hex(exportedBytes);
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Report.txt"), v0Bytes);
            await NodeFSP.writeFile(NodePath.join(workspace, "Report.export.txt"), exportedBytes);
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;
            const broker = yield* WorkPanelBroker.WorkPanelBroker;

            // 1. Hidden / denied outside Work threads.
            const codeThreadDenied = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  baseSha256: v0Hash,
                  requestId: "req-denied",
                  sourcePath: "Report.export.txt",
                },
              })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({
                    thread: {
                      threadId,
                      providerSessionId: "s",
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      workPresentation: false,
                    } as McpInvocationContext.McpThreadCaller,
                  }),
                ),
                Effect.flip,
              );
            expect(codeThreadDenied.code).toBe(-32602);

            // 2. Missing baseSha256 is rejected at schema boundary.
            const missingBase = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  requestId: "req-missing-base",
                  sourcePath: "Report.export.txt",
                },
              })
              .pipe(
                Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                Effect.flip,
              );
            expect(missingBase.code).toBe(-32602);

            // 3. C4 multi-window flush + C5 stale export rejection (flush saves H0 -> H1, commit with H0 MUST fail STALE_BASE without promoting H1).
            const streamA = yield* broker.connect("win-A", {
              threadId,
              windowId: "win-A",
              openFiles: [{ relativePath: "Report.txt", editorInstanceId: "ed-A", dirty: true }],
            });
            const streamB = yield* broker.connect("win-B", {
              threadId,
              windowId: "win-B",
              openFiles: [{ relativePath: "Report.txt", editorInstanceId: "ed-B", dirty: false }],
            });
            const responderA = yield* streamA.pipe(
              Stream.tap((evt) =>
                evt.kind === "flush"
                  ? Effect.gen(function* () {
                      // Window A flushes user edit H0 -> H1 onto disk!
                      yield* Effect.promise(() =>
                        NodeFSP.writeFile(NodePath.join(workspace, "Report.txt"), v1UserBytes),
                      );
                      yield* broker.respond("win-A", {
                        kind: "flush",
                        requestId: evt.requestId,
                        state: "clean",
                        diskSha256: v1UserHash,
                        editorVersion: 2,
                      });
                    })
                  : Effect.void,
              ),
              Stream.runDrain,
              Effect.forkChild,
            );
            const responderB = yield* streamB.pipe(
              Stream.tap((evt) =>
                evt.kind === "flush"
                  ? broker.respond("win-B", {
                      kind: "flush",
                      requestId: evt.requestId,
                      state: "clean",
                      diskSha256: v1UserHash,
                      editorVersion: 2,
                    })
                  : Effect.void,
              ),
              Stream.runDrain,
              Effect.forkChild,
            );
            yield* Effect.yieldNow;

            const staleExport = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  baseSha256: v0Hash,
                  requestId: "req-stale-export",
                  sourcePath: "Report.export.txt",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(staleExport.isError).toBe(true);
            expect(JSON.stringify(staleExport.content)).toContain("STALE_BASE");
            expect(JSON.stringify(staleExport.content)).toContain(v1UserHash);
            // File bytes remain H1 (user flush), never promoted or overwritten!
            const onDiskAfterStale = yield* Effect.promise(() =>
              NodeFSP.readFile(NodePath.join(workspace, "Report.txt")),
            );
            expect(sha256Hex(onDiskAfterStale)).toBe(v1UserHash);

            yield* broker.disconnectConnection("win-A");
            yield* broker.disconnectConnection("win-B");
            yield* Fiber.interrupt(responderA);
            yield* Fiber.interrupt(responderB);

            // 4. Held-path RECONCILE_REQUIRED enforcement + reconciles release.
            const liveStream = yield* broker.connect("win-hold", {
              threadId,
              windowId: "win-hold",
              openFiles: [{ relativePath: "Report.txt", editorInstanceId: "ed-H" }],
            });
            const q = yield* Queue.unbounded<unknown>();
            const holdConsumer = yield* liveStream.pipe(
              Stream.tap((evt) => Queue.offer(q, evt)),
              Stream.runDrain,
              Effect.forkChild,
            );
            yield* Queue.take(q);
            const liveEditFiber = yield* broker
              .dispatchLiveEdit({
                threadId,
                connectionId: "win-hold",
                relativePath: "Report.txt",
                baseSha256: v1UserHash,
                expectedVersion: 2,
                operation: "patch",
                payload: {},
                requestId: "live-req-42",
              })
              .pipe(Effect.forkChild);
            yield* Queue.take(q);
            yield* broker.disconnectConnection("win-hold");
            yield* Fiber.join(liveEditFiber);
            yield* Fiber.interrupt(holdConsumer);

            // Commit without reconciles -> RECONCILE_REQUIRED.
            const heldRefused = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  baseSha256: v1UserHash,
                  requestId: "req-blocked-by-hold",
                  sourcePath: "Report.export.txt",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(heldRefused.isError).toBe(true);
            expect(JSON.stringify(heldRefused.content)).toContain("RECONCILE_REQUIRED");
            expect(JSON.stringify(heldRefused.content)).toContain("live-req-42");

            // Commit WITH reconciles + current H1 -> commits & lifts hold!
            const committed = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  baseSha256: v1UserHash,
                  requestId: "req-reconcile-commit-1",
                  sourcePath: "Report.export.txt",
                  reconciles: "live-req-42",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(committed.isError).toBe(false);
            expect(committed.structuredContent).toMatchObject({
              status: "committed",
              requestId: "req-reconcile-commit-1",
              relativePath: "Report.txt",
              resultSha256: exportedHash,
              previousSha256: v1UserHash,
            });
            expect(yield* broker.listHeldPaths(threadId)).toEqual([]);

            // 5. C6 requestId replay returns already_committed without adding duplicate history.
            const replayed = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Report.txt",
                  baseSha256: v1UserHash,
                  requestId: "req-reconcile-commit-1",
                  sourcePath: "Report.export.txt",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(replayed.isError).toBe(false);
            expect(replayed.structuredContent).toMatchObject({
              status: "already_committed",
              requestId: "req-reconcile-commit-1",
              resultSha256: exportedHash,
              currentSha256: exportedHash,
            });
          }).pipe(Effect.provide(makeW2bHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "keeps concurrent BetterOffice sessions rooted independently and evicts only idle handles",
    () =>
      Effect.gen(function* () {
        const second = ThreadId.make("thread-w2b-2");
        const sessions = new Map([
          [threadId, 1],
          [second, 2],
        ]);
        expect(oldestIdleOfficeThread(sessions, new Set([threadId]))).toBe(second);
        expect(oldestIdleOfficeThread(sessions, new Set([threadId, second]))).toBeUndefined();
        const root = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-roots-")),
        );
        const firstRoot = NodePath.join(root, "one");
        const secondRoot = NodePath.join(root, "two");
        try {
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(firstRoot);
            await NodeFSP.mkdir(secondRoot);
            await NodeFSP.writeFile(NodePath.join(firstRoot, "First.docx"), sampleDocx());
            await NodeFSP.writeFile(NodePath.join(secondRoot, "Second.xlsx"), sampleXlsx());
          });
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const list = (id: ThreadId) =>
              server.callTool({ name: "office_files", arguments: {} }).pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({ thread: { ...makeScope().thread!, threadId: id } }),
                ),
                Effect.map((result) => JSON.stringify(result.content)),
              );
            const [one, two, again] = yield* Effect.all(
              [list(threadId), list(second), list(threadId)],
              { concurrency: "unbounded" },
            );
            expect(one).toContain("First.docx");
            expect(one).not.toContain("Second.xlsx");
            expect(two).toContain("Second.xlsx");
            expect(two).not.toContain("First.docx");
            expect(again).toBe(one);
          }).pipe(
            Effect.provide(
              makeW2bHarness({
                workspaceRoot: firstRoot,
                otherThread: { id: second, root: secondRoot },
                includeBetterOffice: true,
              }),
            ),
          );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "BetterOffice MCP hosts the unmodified tool catalogue for Work threads, executes real .docx/.xlsx/.pptx round-trips with work_commit_file, and enforces Work visibility & fork guard",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-betteroffice-")),
        );
        try {
          const initialDocx = sampleDocx("Initial Quarterly Memo");
          const initialDocxHash = sha256Hex(initialDocx);
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "Quarterly Memo.docx"), initialDocx);
            await NodeFSP.writeFile(NodePath.join(workspace, "Budget Model.xlsx"), sampleXlsx());
            await NodeFSP.writeFile(NodePath.join(workspace, "Board Deck.pptx"), samplePptx());
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace);
            const server = yield* McpServer.McpServer;

            // 1. Verify unmodified BetterOffice catalogue is registered and brand-clean.
            const toolNames = new Set(server.tools.map(({ tool }) => tool.name));
            expect(
              [...toolNames].filter((name) => /^(office|docx|xlsx|pptx)_/u.test(name)),
            ).toHaveLength(39);
            for (const expectedTool of [
              "office_open",
              "office_outline",
              "office_grep",
              "office_read",
              "office_cells",
              "office_propose",
              "office_propose_cells",
              "office_review",
              "office_accept",
              "office_reject",
              "office_render",
              "office_verify",
              "office_export",
              "docx_edit",
              "docx_read_runs",
              "xlsx_outline",
              "xlsx_write_range",
              "xlsx_preview",
              "pptx_outline",
              "pptx_edit",
              "pptx_preview",
            ]) {
              expect(toolNames.has(expectedTool), expectedTool).toBe(true);
            }
            for (const { tool } of server.tools) {
              assertWorkBrandText(`bo-tool/${tool.name}`, JSON.stringify(tool));
            }

            // 2. Hidden outside Work threads & fork MCP guard enforcement (Code-mode, outside, read-only, allowList).
            const codeThreadAttempt = yield* server
              .callTool({ name: "office_open", arguments: { path: "Quarterly Memo.docx" } })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({
                    thread: {
                      threadId,
                      providerSessionId: "s",
                      providerInstanceId: ProviderInstanceId.make("codex"),
                      workPresentation: false,
                    } as McpInvocationContext.McpThreadCaller,
                  }),
                ),
                Effect.flip,
              );
            expect(codeThreadAttempt.code).toBe(-32602);

            const readOnlyExportAttempt = yield* server
              .callTool({
                name: "office_export",
                arguments: { document: "doc1", path: "out.docx" },
              })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({
                    client: {
                      label: "c1",
                      sessionId: "s1",
                      access: "read-only",
                    },
                  }),
                ),
              );
            expect(readOnlyExportAttempt.isError).toBe(true);
            expect(JSON.stringify(readOnlyExportAttempt.content)).toContain("capability_denied");

            const allowListBlocked = yield* server
              .callTool({ name: "office_open", arguments: { path: "Quarterly Memo.docx" } })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({
                    toolAllowList: new Set(["work_panel_state"]),
                  } as Partial<McpInvocationContext.McpInvocationScope>),
                ),
              );
            expect(allowListBlocked.isError).toBe(true);
            expect(JSON.stringify(allowListBlocked.content)).toContain("capability_denied");

            // 3. Real DOCX open -> outline -> edit -> export -> work_commit_file round-trip!
            const docxOpen = yield* server
              .callTool({ name: "office_open", arguments: { path: "Quarterly Memo.docx" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(docxOpen.isError).toBe(false);
            const docxHandle = JSON.parse(
              (docxOpen.content[0] as { readonly text: string }).text,
            ) as { readonly document: string };

            // Closing a document discards in-memory proposals and is a write.
            const readOnlyClose = yield* server
              .callTool({
                name: "office_close",
                arguments: { document: docxHandle.document },
              })
              .pipe(
                Effect.provideService(
                  McpInvocationContext.McpInvocationContext,
                  makeScope({
                    client: { label: "reader", sessionId: "reader", access: "read-only" },
                  }),
                ),
              );
            expect(readOnlyClose.isError).toBe(true);
            const docxOutline = yield* server
              .callTool({
                name: "office_outline",
                arguments: { document: docxHandle.document },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(docxOutline.isError).toBe(false);
            const outlineJson = JSON.parse(
              (docxOutline.content[0] as { readonly text: string }).text,
            ) as {
              readonly items: ReadonlyArray<{ readonly ref: string; readonly revision: number }>;
            };
            expect(outlineJson.items.length).toBeGreaterThan(0);

            const docxExport = yield* server
              .callTool({
                name: "office_export",
                arguments: { document: docxHandle.document, path: "Quarterly Memo.export.docx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(docxExport.isError).toBe(false);

            const exportRequestId = `bo-commit-${NodeCrypto.randomUUID()}`;
            const commitRes = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Quarterly Memo.docx",
                  baseSha256: initialDocxHash,
                  requestId: exportRequestId,
                  sourcePath: "Quarterly Memo.export.docx",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(commitRes.isError).toBe(false);
            expect(commitRes.structuredContent).toMatchObject({
              status: "committed",
              relativePath: "Quarterly Memo.docx",
              previousSha256: initialDocxHash,
            });

            yield* Effect.promise(() =>
              NodeFSP.unlink(NodePath.join(workspace, "Quarterly Memo.export.docx")),
            );
            const replay = yield* server
              .callTool({
                name: "work_commit_file",
                arguments: {
                  relativePath: "Quarterly Memo.docx",
                  baseSha256: initialDocxHash,
                  requestId: exportRequestId,
                  sourcePath: "Quarterly Memo.export.docx",
                },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(replay.structuredContent).toMatchObject({ status: "already_committed" });

            // 4. Real XLSX open -> xlsx_outline -> xlsx_preview (returns PNG without @napi-rs/canvas).
            const xlsxOpen = yield* server
              .callTool({ name: "office_open", arguments: { path: "Budget Model.xlsx" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(xlsxOpen.isError).toBe(false);
            const xlsxDoc = (
              JSON.parse((xlsxOpen.content[0] as { readonly text: string }).text) as {
                readonly document: string;
              }
            ).document;
            const xlsxOutline = yield* server
              .callTool({ name: "xlsx_outline", arguments: { document: xlsxDoc } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(xlsxOutline.isError).toBe(false);
            const xlsxPreview = yield* server
              .callTool({
                name: "xlsx_preview",
                arguments: { document: xlsxDoc, sheet: "Summary", range: "A1:B1" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(xlsxPreview.isError).toBe(false);
            expect(xlsxPreview.content.some((block) => block.type === "image")).toBe(true);

            // 5. Real PPTX open -> pptx_outline -> pptx_preview (returns PNG without @napi-rs/canvas).
            const pptxOpen = yield* server
              .callTool({ name: "office_open", arguments: { path: "Board Deck.pptx" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(pptxOpen.isError).toBe(false);
            const pptxDoc = (
              JSON.parse((pptxOpen.content[0] as { readonly text: string }).text) as {
                readonly document: string;
              }
            ).document;
            const pptxOutline = yield* server
              .callTool({ name: "pptx_outline", arguments: { document: pptxDoc } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(pptxOutline.isError).toBe(false);
            const slideId = (
              JSON.parse((pptxOutline.content[0] as { readonly text: string }).text) as {
                readonly slides: ReadonlyArray<{ readonly id: string }>;
              }
            ).slides[0]!.id;
            const pptxPreview = yield* server
              .callTool({
                name: "pptx_preview",
                arguments: { document: pptxDoc, slide: slideId },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(pptxPreview.isError).toBe(false);
            expect(pptxPreview.content.some((block) => block.type === "image")).toBe(true);

            // 6. C7 authoring guidance steers Office edits to BetterOffice + work_commit_file and never claims shell writes are safe or atomic.
            const guidance = yield* prepareWorkAuthoringContext({
              workspace,
              messageText: "Update my Quarterly Memo.docx and Board Deck.pptx",
            });
            expect(guidance?.text).toContain("BetterOffice");
            expect(guidance?.text).toContain("work_commit_file");
            expect(guidance?.text).toContain("not atomic or hash-guarded");
          }).pipe(
            Effect.provide(makeW2bHarness({ workspaceRoot: workspace, includeBetterOffice: true })),
          );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "work_deliverable_save naming gate rejects generic names and bare hex/UUID strings with D5 human suggestions and accepts descriptive human names",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-naming-gate-")),
        );
        try {
          const rejectedFiles = [
            "output.docx",
            "Deck.pptx",
            "untitled-2.xlsx",
            "document.docx",
            "final_3.pptx",
            "deadbeef1234.docx",
            "550e8400-e29b-41d4-a716-446655440000.pptx",
          ] as const;
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "output.docx"), sampleDocx());
            await NodeFSP.writeFile(
              NodePath.join(workspace, "Deck.pptx"),
              samplePptx("Q4 Investor Pitch"),
            );
            await NodeFSP.writeFile(NodePath.join(workspace, "untitled-2.xlsx"), sampleXlsx());
            await NodeFSP.writeFile(NodePath.join(workspace, "document.docx"), sampleDocx());
            await NodeFSP.writeFile(NodePath.join(workspace, "final_3.pptx"), samplePptx());
            await NodeFSP.writeFile(NodePath.join(workspace, "deadbeef1234.docx"), sampleDocx());
            await NodeFSP.writeFile(
              NodePath.join(workspace, "550e8400-e29b-41d4-a716-446655440000.pptx"),
              samplePptx("Series B Narrative"),
            );
            await NodeFSP.writeFile(
              NodePath.join(workspace, "Q4 Investor Pitch.pptx"),
              samplePptx("Q4 Investor Pitch"),
            );
          });

          // Unit check of deterministic gate helper.
          const deckGate = evaluateDeliverableNamingGate({
            relativePath: "Deck.pptx",
            format: "pptx",
            documentTitle: "Q4 Investor Pitch",
          });
          expect(deckGate).toMatchObject({
            ok: false,
            reason: "generic",
            suggestedFileName: "Q4 Investor Pitch.pptx",
          });
          const uuidGate = evaluateDeliverableNamingGate({
            relativePath: "550e8400-e29b-41d4-a716-446655440000.pptx",
            format: "pptx",
            sessionTitle: "Q4 Board Review",
          });
          expect(uuidGate).toMatchObject({
            ok: false,
            reason: "auto_id",
            suggestedFileName: "Q4 Board Review.pptx",
          });

          yield* Effect.gen(function* () {
            yield* seedThreadRow(workspace, "Q4 Board Review");
            const server = yield* McpServer.McpServer;

            for (const badName of rejectedFiles) {
              const res = yield* server
                .callTool({
                  name: "work_deliverable_save",
                  arguments: { relativePath: badName },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(res.isError, badName).toBe(true);
              const text = JSON.stringify(res.content);
              expect(text, badName).toContain("Suggested filename:");
            }

            // Human D5 filename with spaces is accepted!
            const accepted = yield* server
              .callTool({
                name: "work_deliverable_save",
                arguments: { relativePath: "Q4 Investor Pitch.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(accepted.isError).toBe(false);
            expect(accepted.structuredContent).toMatchObject({
              format: "pptx",
              relativePath: "Q4 Investor Pitch.pptx",
            });
          }).pipe(Effect.provide(makeW2bHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.live(
    "BETTER_OFFICE_STATIC_TOOL_CATALOG matches live createOfficeMcpServer().listTools() with zero drift and layerBetterOfficeToolkit boots without loading @betteroffice/agents",
    () =>
      Effect.gen(function* () {
        // 1. Layer startup registers all 39 BetterOffice tools WITHOUT invoking loadBetterOfficeMcpRuntime().
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "w2b-bo-coldstart-")),
        );
        const runtimeSpy = vi.spyOn(workBetterOffice, "loadBetterOfficeMcpRuntime");
        try {
          const registeredNames = yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            return server.tools
              .map(({ tool }) => tool.name)
              .filter((name) => /^(office|docx|xlsx|pptx)_/u.test(name));
          }).pipe(
            Effect.provide(makeW2bHarness({ workspaceRoot: workspace, includeBetterOffice: true })),
          );
          expect(registeredNames).toHaveLength(39);
          expect(runtimeSpy).not.toHaveBeenCalled();
        } finally {
          runtimeSpy.mockRestore();
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }

        // 2. Static catalog matches live createOfficeMcpServer().listTools() byte-for-byte.
        const liveCatalog = yield* Effect.promise(() => loadBetterOfficeToolCatalog());
        expect(BETTER_OFFICE_STATIC_TOOL_CATALOG).toEqual(liveCatalog);
      }),
  );

  it.live(
    "OfficeSessionPool enforces MAX_ACTIVE_SESSIONS=12 LRU cap, 5-minute idle TTL eviction, and race-free concurrent cleanup",
    () =>
      Effect.promise(async () => {
        expect(MAX_ACTIVE_SESSIONS).toBe(12);
        expect(IDLE_SESSION_TTL_MS).toBe(5 * 60 * 1000);

        let clockMs = 1_000_000;
        let nextId = 0;
        const closedIds: Array<number> = [];
        const closeCount = new Map<number, number>();
        const pool = createOfficeSessionPool<{ readonly id: number; readonly root: string }>({
          maxSessions: MAX_ACTIVE_SESSIONS,
          idleTtlMs: IDLE_SESSION_TTL_MS,
          now: () => clockMs,
          createSession: async (root) => ({ id: ++nextId, root }),
          closeSession: async (session) => {
            await Promise.resolve();
            await Promise.resolve();
            closedIds.push(session.id);
            closeCount.set(session.id, (closeCount.get(session.id) ?? 0) + 1);
          },
        });

        // 1. Fill to MAX_ACTIVE_SESSIONS + 2 -> 2 oldest idle sessions evicted, capped at 12.
        for (let i = 1; i <= MAX_ACTIVE_SESSIONS + 2; i += 1) {
          clockMs += 10;
          await pool.useSession(ThreadId.make(`t-${i}`), `/ws/${i}`, async () => undefined);
        }
        expect(pool.size()).toBe(MAX_ACTIVE_SESSIONS);
        expect(pool.has(ThreadId.make("t-1"))).toBe(false);
        expect(pool.has(ThreadId.make("t-2"))).toBe(false);
        expect(pool.has(ThreadId.make("t-3"))).toBe(true);
        expect(closedIds).toEqual([1, 2]);

        // 2. Touch t-3 so it becomes MRU, then add t-15 -> t-4 (not t-3) is evicted.
        clockMs += 10;
        await pool.useSession(ThreadId.make("t-3"), "/ws/3", async () => undefined);
        clockMs += 10;
        await pool.useSession(ThreadId.make("t-15"), "/ws/15", async () => undefined);
        expect(pool.has(ThreadId.make("t-3"))).toBe(true);
        expect(pool.has(ThreadId.make("t-4"))).toBe(false);
        expect(pool.size()).toBe(MAX_ACTIVE_SESSIONS);

        // 3. Busy session is never evicted by concurrent idle sweeps even past idle TTL.
        const releaseBusy = Promise.withResolvers<void>();
        const enteredBusy = Promise.withResolvers<void>();
        const busyCall = pool.useSession(ThreadId.make("t-3"), "/ws/3", async () => {
          enteredBusy.resolve();
          await releaseBusy.promise;
        });
        await enteredBusy.promise;

        clockMs += IDLE_SESSION_TTL_MS + 1;
        // Run concurrent sweeps to verify no double-close race and busy session stays alive.
        const [evictedA, evictedB] = await Promise.all([pool.evictIdle(), pool.evictIdle()]);
        expect(evictedA + evictedB).toBe(MAX_ACTIVE_SESSIONS - 1);
        expect(pool.has(ThreadId.make("t-3"))).toBe(true);
        expect(pool.size()).toBe(1);

        releaseBusy.resolve();
        await busyCall;
        expect(pool.has(ThreadId.make("t-3"))).toBe(true);

        // Advance past idle TTL again -> now idle t-3 is cleanly evicted.
        clockMs += IDLE_SESSION_TTL_MS + 1;
        expect(await pool.evictIdle()).toBe(1);
        expect(pool.size()).toBe(0);

        // Every closed session was closed exactly once (zero double-close races).
        for (const [, count] of closeCount.entries()) {
          expect(count).toBe(1);
        }
        const same = ThreadId.make("concurrent");
        // oxlint-disable-next-line effecttsgo/promise-all-in-effect -- Tests raw Promise pool concurrency directly.
        const sessions = await Promise.all(
          [1, 2].map(() => pool.useSession(same, "/ws", async (session) => session.id)),
        );
        expect(sessions[0]).toBe(sessions[1]);

        const entered = Promise.withResolvers<void>();
        const finish = Promise.withResolvers<void>();
        const id = ThreadId.make("shutdown");
        const use = pool.useSession(id, "/ws", async (session) => {
          entered.resolve();
          await finish.promise;
          expect(closeCount.has(session.id)).toBe(false);
        });
        await entered.promise;
        const shutdown = pool.closeAll();
        await expect(pool.useSession(id, "/ws", async () => undefined)).rejects.toThrow("closed");
        finish.resolve();
        await Promise.all([use, shutdown]);
        expect(closeCount.get(nextId)).toBe(1);
        expect(pool.size()).toBe(0);
      }),
  );

  it.effect(
    "createOfficeSessionPool bounds create/call/shutdown timeouts and evicts poisoned sessions without leaking handles",
    () =>
      Effect.promise(async () => {
        expect(CREATE_SESSION_TIMEOUT_MS).toBe(10_000);
        expect(CALL_TOOL_TIMEOUT_MS).toBe(60_000);
        expect(CLOSE_ALL_DRAIN_TIMEOUT_MS).toBe(5_000);

        // 1. Poisoned / throwing session is immediately evicted & closed; next call gets a fresh session.
        let nextId = 0;
        const closed: Array<number> = [];
        const pool = createOfficeSessionPool<{ readonly id: number }>({
          createSessionTimeoutMs: 50,
          callTimeoutMs: 50,
          closeAllTimeoutMs: 60,
          createSession: async () => ({ id: ++nextId }),
          closeSession: async (session) => {
            closed.push(session.id);
          },
        });

        const t1 = ThreadId.make("t-poison");
        await expect(
          pool.useSession(t1, "/ws/1", async () => {
            throw new Error("transport closed");
          }),
        ).rejects.toThrow("transport closed");
        expect(pool.has(t1)).toBe(false);
        expect(closed).toEqual([1]);

        const recoveredId = await pool.useSession(t1, "/ws/1", async (session) => session.id);
        expect(recoveredId).toBe(2);
        expect(pool.has(t1)).toBe(true);

        // 2. Hung tool call times out cleanly, evicts & closes session, and unblocks subsequent calls on the same thread.
        await expect(
          pool.useSession(t1, "/ws/1", async () => new Promise<never>(() => undefined)),
        ).rejects.toBeInstanceOf(OfficeSessionTimeoutError);
        expect(pool.has(t1)).toBe(false);
        expect(closed).toEqual([1, 2]);

        const afterTimeoutId = await pool.useSession(t1, "/ws/1", async (session) => session.id);
        expect(afterTimeoutId).toBe(3);

        // 3. Hung createSession times out and closes the late-resolving session to prevent handle leaks.
        const lateSession = Promise.withResolvers<{ readonly id: number }>();
        const lateClosedDone = Promise.withResolvers<void>();
        const lateClosed: Array<number> = [];
        const slowCreatePool = createOfficeSessionPool<{ readonly id: number }>({
          createSessionTimeoutMs: 30,
          callTimeoutMs: 50,
          closeAllTimeoutMs: 60,
          createSession: () => lateSession.promise,
          closeSession: async (session) => {
            lateClosed.push(session.id);
            lateClosedDone.resolve();
          },
        });
        await expect(
          slowCreatePool.useSession(ThreadId.make("t-slow-create"), "/ws/slow", async () => "ok"),
        ).rejects.toBeInstanceOf(OfficeSessionTimeoutError);
        lateSession.resolve({ id: 99 });
        await lateClosedDone.promise;
        expect(lateClosed).toEqual([99]);

        // 4. closeAll() does not deadlock when an in-flight call hangs past the drain timeout.
        const hungStarted = Promise.withResolvers<void>();
        const lateFailure = Promise.withResolvers<never>();
        const hangClosed: Array<number> = [];
        const shutdownPool = createOfficeSessionPool<{ readonly id: number }>({
          createSessionTimeoutMs: 50,
          callTimeoutMs: 5_000,
          closeAllTimeoutMs: 40,
          createSession: async () => ({ id: 77 }),
          closeSession: async (session) => {
            hangClosed.push(session.id);
          },
        });
        const hungCall = shutdownPool
          .useSession(ThreadId.make("t-hang-shutdown"), "/ws/hang", async () => {
            hungStarted.resolve();
            return lateFailure.promise;
          })
          .catch((error: unknown) => error);
        await hungStarted.promise;

        // Closing the transport may reject the pending call after the drain deadline.
        await shutdownPool.closeAll();
        expect(hangClosed).toEqual([77]);
        expect(shutdownPool.size()).toBe(0);
        const disconnected = new Error("transport closed");
        lateFailure.reject(disconnected);
        expect(await hungCall).toBe(disconnected);
        expect(hangClosed).toEqual([77]);

        await pool.closeAll();
        await slowCreatePool.closeAll();
      }),
  );
});
