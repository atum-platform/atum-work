// @effect-diagnostics nodeBuiltinImport:off -- Create real Office ZIP fixtures and filesystem boundary tests.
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
  type ActivePanelContext,
  type OrchestrationV2ThreadShell,
  type Project,
} from "@t3tools/contracts";
import { assertWorkBrandText } from "@t3tools/shared/workBrandCheck";
import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { McpSchema, McpServer } from "effect/ai";
import { describe, expect, vi } from "vite-plus/test";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import { consumeRunWorkDeliverable } from "../../../project/workDeliverable.ts";
import * as McpHttpServer from "../../McpHttpServer.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccessTestkit from "../../McpToolAccess.testkit.ts";
import { WorkToolView } from "../../WorkToolView.ts";
import * as WorkHandlers from "./handlers.ts";
import { copyBoundedPngsToWorkspace, safePreviewDirName } from "./officeRenderPreview.ts";
import { WorkToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("env-work-test");
const threadId = ThreadId.make("thread-work-1");
const projectId = ProjectId.make("project-work-1");
const runId = RunId.make("run-work-1");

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

const samplePptx = () =>
  buildZip({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
    "ppt/presentation.xml":
      '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><p:sldIdLst><p:sldId id="256" r:id="rId1"/><p:sldId id="257" r:id="rId2"/></p:sldIdLst></p:presentation>',
    "ppt/_rels/presentation.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
    "ppt/slides/slide1.xml":
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Q4 Revenue Review</a:t></a:r></a:p></p:txBody></p:sp><p:sp><p:txBody><a:p><a:r><a:t>ARR reached $14.2M</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
    "ppt/slides/_rels/slide1.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rIdL1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slideLayout" Target="../slideLayouts/slideLayout1.xml"/><Relationship Id="rIdN1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/notesSlide" Target="../notesSlides/notesSlide1.xml"/></Relationships>',
    "ppt/slideLayouts/slideLayout1.xml":
      '<p:sldLayout xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"><p:cSld name="Title Slide"/></p:sldLayout>',
    "ppt/notesSlides/notesSlide1.xml":
      '<p:notes xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:txBody><a:p><a:r><a:t>Emphasize enterprise retention.</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:notes>',
    "ppt/slides/slide2.xml":
      '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Next Quarter Plan</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
  });

const sampleDocx = () =>
  buildZip({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml":
      '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Executive Summary</w:t></w:r></w:p><w:p><w:r><w:t>Launch is on track for Q4.</w:t></w:r></w:p><w:tbl><w:tr><w:tc><w:p><w:r><w:t>Owner</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Status</w:t></w:r></w:p></w:tc></w:tr><w:tr><w:tc><w:p><w:r><w:t>Alice</w:t></w:r></w:p></w:tc><w:tc><w:p><w:r><w:t>Green</w:t></w:r></w:p></w:tc></w:tr></w:tbl></w:body></w:document>',
  });

const sampleXlsx = () =>
  buildZip({
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
    "xl/workbook.xml":
      '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets><sheet name="Summary" sheetId="1" r:id="rId1"/></sheets></workbook>',
    "xl/_rels/workbook.xml.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet1.xml"/></Relationships>',
    "xl/sharedStrings.xml":
      '<sst xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><si><t>Region</t></si><si><t>Revenue</t></si><si><t>North</t></si></sst>',
    "xl/worksheets/sheet1.xml":
      '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><dimension ref="A1:B3"/><sheetData><row r="1"><c r="A1" t="s"><v>0</v></c><c r="B1" t="s"><v>1</v></c></row><row r="2"><c r="A2" t="s"><v>2</v></c><c r="B2"><v>42000</v></c></row><row r="3"><c r="A3" t="inlineStr"><is><t>Total</t></is></c><c r="B3" t="e"><v>#DIV/0!</v></c></row></sheetData></worksheet>',
  });

const makeScope = (
  overrides?: Partial<McpInvocationContext.McpInvocationScope>,
): McpInvocationContext.McpInvocationScope => ({
  environmentId,
  requestNamespace: "work-token",
  thread: {
    threadId,
    providerSessionId: "provider-session-1",
    providerInstanceId: ProviderInstanceId.make("codex"),
    workPresentation: true,
  },
  client: undefined,
  capabilities: new Set(["orchestration"]),
  issuedAt: 1,
  ...overrides,
});

const testClient = McpSchema.McpServerClient.of({
  clientId: 1,
  clientCapabilities: {},
  clientInfo: { name: "work-test", version: "1.0.0" },
  protocolVersion: "2025-06-18",
  initializePayload: {
    protocolVersion: "2025-06-18",
    capabilities: {},
    clientInfo: { name: "work-test", version: "1.0.0" },
  },
  getClient: Effect.die("unused"),
});

const makeHarness = (input: {
  readonly workspaceRoot: string;
  readonly onRetitle?: (title: string) => void;
  readonly fallbackPanelContext?: ActivePanelContext;
  readonly previewRenderer?: Parameters<typeof WorkHandlers.layerWithPreviewRenderer>[0];
  readonly htmlRender?: HtmlRender.HtmlRender["Service"];
  readonly processRunner?: ProcessRunner.ProcessRunner["Service"];
}) => {
  const shell = {
    ...McpToolAccessTestkit.liveThreadShell(threadId),
    projectId,
    worktreePath: null,
    activeRunId: runId,
  } as unknown as OrchestrationV2ThreadShell;
  const project = {
    id: projectId,
    workspaceRoot: input.workspaceRoot,
  } as unknown as Project;
  const handlers =
    input.previewRenderer === undefined
      ? WorkHandlers.layer
      : WorkHandlers.layerWithPreviewRenderer(input.previewRenderer);
  const optionalServices = Layer.mergeAll(
    input.htmlRender === undefined
      ? Layer.empty
      : Layer.succeed(HtmlRender.HtmlRender, input.htmlRender),
    input.processRunner === undefined
      ? Layer.empty
      : Layer.succeed(ProcessRunner.ProcessRunner, input.processRunner),
  );
  const toolkitLayer = McpHttpServer.toolkitRegistration(WorkToolkit, handlers).pipe(
    Layer.provideMerge(McpHttpServer.layerInProcessMcpServer),
    Layer.provideMerge(WorkPanelService.layer),
    Layer.provideMerge(Layer.succeed(McpSchema.McpServerClient, testClient)),
    Layer.provide(optionalServices),
    Layer.provide(Layer.succeed(WorkToolView, true)),
    Layer.provide(
      Layer.mock(ThreadManagementService.ThreadManagementService)({
        dispatch: (command) =>
          Effect.sync(() => {
            if (command.type === "thread.metadata.update" && command.workArtifactTitle)
              input.onRetitle?.(command.workArtifactTitle);
            return { sequence: 1, storedEvents: [] };
          }),
        getThreadShell: (id) => Effect.succeed(id === threadId ? shell : null),
        getThreadRecords: () =>
          Effect.succeed({
            messages:
              input.fallbackPanelContext === undefined
                ? []
                : [{ role: "user", activePanelContext: input.fallbackPanelContext }],
          } as never),
      }),
    ),
    Layer.provide(
      Layer.mock(ProjectService.ProjectService)({
        getById: (id) => Effect.succeed(id === projectId ? Option.some(project) : Option.none()),
      }),
    ),
  );
  return toolkitLayer;
};

describe("WorkToolkit", () => {
  it.effect("passes Work brand checks for every registered tool definition", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const names = server.tools.map(({ tool }) => tool.name).sort();
      expect(names).toEqual([
        "work_commit_file",
        "work_deliverable_save",
        "work_live_edit",
        "work_office_inspect",
        "work_office_render_preview",
        "work_open_file",
        "work_panel_state",
      ]);
      for (const { tool } of server.tools) {
        assertWorkBrandText(`work-tool/${tool.name}`, JSON.stringify(tool));
      }
    }).pipe(Effect.provide(makeHarness({ workspaceRoot: process.cwd() }))),
  );

  it.effect("returns tracked panel state and boolean-only runtime availability flags", () =>
    Effect.gen(function* () {
      vi.stubEnv("ATUM_WORK_PYTHON", "/opt/secret-venv/bin/python3");
      vi.stubEnv("ATUM_WORK_VALIDATE_PPTX", "/opt/secret-tools/validate_pptx.py");
      vi.stubEnv("ATUM_WORK_VALIDATE_XLSX", "");
      try {
        const panelService = yield* WorkPanelService.WorkPanelService;
        const server = yield* McpServer.McpServer;
        const panel: ActivePanelContext = {
          isOpen: true,
          activeSurfaceId: "file:decks/q4.pptx",
          activeFile: {
            relativePath: "decks/q4.pptx",
            slideIndex: 2,
            slideCount: 8,
            selection: "Headline box",
          },
          openFilePaths: ["decks/q4.pptx", "models/budget.xlsx"],
        };
        yield* panelService.recordContext(threadId, panel);
        const result = yield* server
          .callTool({ name: "work_panel_state", arguments: {} })
          .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
        expect(result.isError).toBe(false);
        const serialized = JSON.stringify(result.structuredContent);
        expect(serialized).not.toContain("/opt/secret-venv");
        expect(serialized).not.toContain("/opt/secret-tools");
        expect(result.structuredContent).toMatchObject({
          panel,
          revision: 0,
          selection: "Headline box",
          activeFileSha256: null,
          userEdits: [],
          journalAckedSeq: 0,
          heldPaths: [],
          runtime: {
            python: true,
            validatePptx: true,
            validateXlsx: false,
            memoScript: false,
            designSkill: false,
          },
        });
      } finally {
        vi.unstubAllEnvs();
      }
    }).pipe(Effect.provide(makeHarness({ workspaceRoot: process.cwd() }))),
  );

  it.effect("refuses outside clients and non-Work Code-mode threads", () =>
    Effect.gen(function* () {
      const server = yield* McpServer.McpServer;
      const outside = yield* server
        .callTool({ name: "work_panel_state", arguments: {} })
        .pipe(
          Effect.provideService(
            McpInvocationContext.McpInvocationContext,
            makeScope({ thread: undefined }),
          ),
          Effect.flip,
        );
      expect(outside.code).toBe(-32602);
      const codeThread = yield* server.callTool({ name: "work_panel_state", arguments: {} }).pipe(
        Effect.provideService(
          McpInvocationContext.McpInvocationContext,
          makeScope({
            thread: {
              threadId,
              providerSessionId: "s",
              providerInstanceId: ProviderInstanceId.make("codex"),
              workPresentation: false,
            },
          }),
        ),
        Effect.flip,
      );
      expect(codeThread.code).toBe(-32602);
      const liveEditOutside = yield* server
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
      expect(liveEditOutside.code).toBe(-32602);
      const liveEditCodeThread = yield* server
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
                providerSessionId: "s",
                providerInstanceId: ProviderInstanceId.make("codex"),
                workPresentation: false,
              },
            }),
          ),
          Effect.flip,
        );
      expect(liveEditCodeThread.code).toBe(-32602);
    }).pipe(Effect.provide(makeHarness({ workspaceRoot: process.cwd() }))),
  );

  it.effect(
    "work_open_file validates workspace boundaries, blocks symlink escape, and publishes stream event",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-open-file-")),
        );
        const workspace = NodePath.join(root, "workspace");
        const outsideFile = NodePath.join(root, "outside.txt");
        try {
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(workspace, "decks"), { recursive: true });
            await NodeFSP.writeFile(NodePath.join(workspace, "decks", "q4.pptx"), samplePptx());
            await NodeFSP.writeFile(outsideFile, "secret");
            await NodeFSP.symlink(outsideFile, NodePath.join(workspace, "escape.txt"));
          });
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const panelService = yield* WorkPanelService.WorkPanelService;
            const nextEventFiber = yield* panelService
              .subscribeOpenFile(threadId)
              .pipe(Stream.take(1), Stream.runCollect, Effect.forkChild);
            yield* Effect.yieldNow;

            const traversal = yield* server
              .callTool({ name: "work_open_file", arguments: { relativePath: "../outside.txt" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(traversal.isError).toBe(true);

            const symlink = yield* server
              .callTool({ name: "work_open_file", arguments: { relativePath: "escape.txt" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(symlink.isError).toBe(true);

            const missing = yield* server
              .callTool({
                name: "work_open_file",
                arguments: { relativePath: "decks/missing.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(missing.isError).toBe(true);

            const opened = yield* server
              .callTool({
                name: "work_open_file",
                arguments: { relativePath: "decks/q4.pptx", slide: 2, refresh: true },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(opened.isError).toBe(false);
            expect(opened.structuredContent).toMatchObject({
              opened: true,
              relativePath: "decks/q4.pptx",
              slide: 2,
              refresh: true,
            });

            const events = Array.from(yield* Fiber.join(nextEventFiber));
            expect(events).toHaveLength(1);
            expect(events[0]).toMatchObject({
              threadId,
              relativePath: "decks/q4.pptx",
              slide: 2,
              refresh: true,
            });

            const tracked = yield* panelService.getContext(threadId);
            expect(tracked?.activeFile).toMatchObject({
              relativePath: "decks/q4.pptx",
              slideIndex: 2,
            });
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
  );

  it.effect("work_office_inspect inspects pptx, docx, and xlsx read-only with safe bounds", () =>
    Effect.gen(function* () {
      const workspace = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-office-inspect-")),
      );
      try {
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(NodePath.join(workspace, "deck.pptx"), samplePptx());
          await NodeFSP.writeFile(NodePath.join(workspace, "memo.docx"), sampleDocx());
          await NodeFSP.writeFile(NodePath.join(workspace, "model.xlsx"), sampleXlsx());
        });
        yield* Effect.gen(function* () {
          const server = yield* McpServer.McpServer;
          const pptx = yield* server
            .callTool({ name: "work_office_inspect", arguments: { relativePath: "deck.pptx" } })
            .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
          expect(pptx.isError).toBe(false);
          expect(pptx.structuredContent).toMatchObject({
            format: "pptx",
            relativePath: "deck.pptx",
            slideCount: 2,
            slides: [
              {
                index: 1,
                title: "Q4 Revenue Review",
                layout: "Title Slide",
                notes: "Emphasize enterprise retention.",
              },
              {
                index: 2,
                title: "Next Quarter Plan",
              },
            ],
          });

          const docx = yield* server
            .callTool({ name: "work_office_inspect", arguments: { relativePath: "memo.docx" } })
            .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
          expect(docx.isError).toBe(false);
          expect(docx.structuredContent).toMatchObject({
            format: "docx",
            headingCount: 1,
            paragraphCount: 1,
            tableCount: 1,
            headings: [{ level: 1, text: "Executive Summary" }],
            paragraphs: ["Launch is on track for Q4."],
            tables: [
              {
                rowCount: 2,
                columnCount: 2,
                headers: ["Owner", "Status"],
                sampleRows: [["Alice", "Green"]],
              },
            ],
          });

          const xlsx = yield* server
            .callTool({ name: "work_office_inspect", arguments: { relativePath: "model.xlsx" } })
            .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
          expect(xlsx.isError).toBe(false);
          expect(xlsx.structuredContent).toMatchObject({
            format: "xlsx",
            sheetCount: 1,
            sheets: [
              {
                index: 1,
                name: "Summary",
                dimension: "A1:B3",
                rowCount: 3,
                columnCount: 2,
                headers: ["Region", "Revenue"],
                sampleRows: [
                  ["North", "42000"],
                  ["Total", "#DIV/0!"],
                ],
                formulaErrors: ["B3: #DIV/0!"],
              },
            ],
          });
        }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
      }
    }),
  );

  it.effect(
    "work_office_render_preview returns validation report and clean rendererUnavailable fallback or preview paths",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-office-preview-")),
        );
        try {
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "deck.pptx"), samplePptx());
          });
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const result = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: "deck.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(result.isError).toBe(false);
            expect(result.structuredContent).toEqual({
              valid: true,
              format: "pptx",
              relativePath: "deck.pptx",
              validation: {
                valid: true,
                findings: [],
                externalValidatorRan: false,
              },
              rendered: false,
              previewPaths: [],
              rendererUnavailable: "Renderer not installed in test harness.",
            });
          }).pipe(
            Effect.provide(
              makeHarness({
                workspaceRoot: workspace,
                previewRenderer: {
                  renderOffice: async () => ({
                    rendered: false,
                    reason: "Renderer not installed in test harness.",
                  }),
                },
              }),
            ),
          );
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_deliverable_save validates, settles pptx/xlsx over Desktop IPC, and records run deliverable for receipt cards",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-deliverable-save-")),
        );
        const onRetitle = vi.fn();
        const processFields = ["connected", "send"] as const;
        const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
        const originalSend = process.send?.bind(process);
        const send = vi.fn((message: unknown, cb?: (error: Error | null) => void) => {
          if (
            message !== null &&
            typeof message === "object" &&
            "type" in message &&
            (message.type === "work-deliverable-pin" ||
              message.type === "work-deliverable-settled") &&
            "artifactId" in message &&
            typeof message.artifactId === "string"
          ) {
            if (message.type === "work-deliverable-pin") {
              process.emit(
                "message",
                { type: "work-deliverable-pinned", artifactId: message.artifactId, accepted: true },
                undefined,
              );
            } else {
              process.emit(
                "message",
                {
                  type: "work-deliverable-ack",
                  artifactId: message.artifactId,
                  status: { state: "saved" },
                },
                undefined,
              );
            }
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
        try {
          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(
              NodePath.join(workspace, "Q4 Revenue Review.pptx"),
              samplePptx(),
            );
            await NodeFSP.writeFile(NodePath.join(workspace, "model.xlsx"), sampleXlsx());
            await NodeFSP.writeFile(NodePath.join(workspace, "broken.docx"), "not-a-zip");
            await NodeFSP.writeFile(
              NodePath.join(workspace, "macro.pptx"),
              buildZip({
                "[Content_Types].xml": "<Types/>",
                "ppt/presentation.xml": "<presentation/>",
                "ppt/slides/slide1.xml": "<sld/>",
                "ppt/vbaProject.bin": "macro",
              }),
            );
          });
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const bad = yield* server
              .callTool({
                name: "work_deliverable_save",
                arguments: { relativePath: "broken.docx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(bad.isError).toBe(true);

            const macroBad = yield* server
              .callTool({
                name: "work_deliverable_save",
                arguments: { relativePath: "macro.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(macroBad.isError).toBe(true);

            // Disconnected host IPC: validated locally, hostSynced: false, does not claim run deliverable slot.
            Object.defineProperty(process, "connected", { configurable: true, value: false });
            const disconnected = yield* server
              .callTool({
                name: "work_deliverable_save",
                arguments: { relativePath: "Q4 Revenue Review.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(onRetitle).not.toHaveBeenCalled();
            expect(disconnected.isError).toBe(false);
            const disconnectedPayload = disconnected.structuredContent as {
              readonly artifactId: string;
              readonly format: string;
              readonly relativePath: string;
              readonly settled: boolean;
              readonly hostSynced: boolean;
              readonly hostSyncReason?: string;
            };
            expect(disconnectedPayload.format).toBe("pptx");
            expect(disconnectedPayload.relativePath).toBe("Q4 Revenue Review.pptx");
            expect(disconnectedPayload.settled).toBe(false);
            expect(disconnectedPayload.hostSynced).toBe(false);
            expect(disconnectedPayload.hostSyncReason).toContain("IPC");
            expect(consumeRunWorkDeliverable(threadId, runId)).toBeUndefined();

            // Connected host IPC: pptx and xlsx pin, copy, validate, settle, and record run deliverable.
            Object.defineProperty(process, "connected", { configurable: true, value: true });
            Object.defineProperty(process, "send", { configurable: true, value: send });
            for (const [relativePath, format] of [
              ["Q4 Revenue Review.pptx", "pptx"],
              ["model.xlsx", "xlsx"],
            ] as const) {
              send.mockClear();
              const synced = yield* server
                .callTool({ name: "work_deliverable_save", arguments: { relativePath } })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(synced.isError, relativePath).toBe(false);
              const payload = synced.structuredContent as {
                readonly artifactId: string;
                readonly format: string;
                readonly relativePath: string;
                readonly settled: boolean;
                readonly hostSynced: boolean;
                readonly hostSyncReason?: string;
              };
              expect(payload.format).toBe(format);
              expect(payload.relativePath).toBe(relativePath);
              expect(payload.settled).toBe(true);
              if (format === "pptx") expect(onRetitle).toHaveBeenCalledWith("Q4 Revenue Review");
              expect(payload.hostSynced).toBe(true);
              expect(payload.hostSyncReason).toBeUndefined();
              const workCalls = send.mock.calls
                .map(([msg]) => msg)
                .filter(
                  (
                    msg,
                  ): msg is {
                    type: string;
                    threadId: unknown;
                    runId: unknown;
                    artifactId: string;
                    result?: unknown;
                  } =>
                    msg !== null &&
                    typeof msg === "object" &&
                    "type" in msg &&
                    (msg.type === "work-deliverable-pin" ||
                      msg.type === "work-deliverable-settled"),
                );
              expect(workCalls).toHaveLength(2);
              expect(workCalls[1]).toEqual({
                type: "work-deliverable-settled",
                threadId,
                runId,
                artifactId: payload.artifactId,
                result: { path: relativePath, format, preview: null },
              });
              expect(consumeRunWorkDeliverable(threadId, runId)).toEqual({
                artifactId: payload.artifactId,
                format,
                relativePath,
                hostSynced: true,
              });
            }
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace, onRetitle })));
        } finally {
          for (const [index, key] of processFields.entries()) {
            const original = originals[index];
            if (original) Object.defineProperty(process, key, original);
            else Reflect.deleteProperty(process, key);
          }
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "refuses dangling-symlink preview write escapes in both office and markup preview writers",
    () =>
      Effect.gen(function* () {
        const root = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-preview-symlink-")),
        );
        const workspace = NodePath.join(root, "workspace");
        const outsideTarget = NodePath.join(root, "outside-escape.png");
        const srcPng = NodePath.join(root, "src.png");
        try {
          const markupRel = "design.html";
          const markupSubdir = NodePath.posix.join(".work-previews", safePreviewDirName(markupRel));
          const officeSubdir = NodePath.posix.join(".work-previews", "office-test");
          yield* Effect.promise(async () => {
            await NodeFSP.mkdir(NodePath.join(workspace, markupSubdir), { recursive: true });
            await NodeFSP.mkdir(NodePath.join(workspace, officeSubdir), { recursive: true });
            await NodeFSP.writeFile(
              NodePath.join(workspace, markupRel),
              "<!doctype html><html><body><h1>Hi</h1></body></html>",
            );
            await NodeFSP.writeFile(srcPng, Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]));
            // Dangling symlinks pointing outside the workspace (outsideTarget does NOT exist yet).
            await NodeFSP.symlink(
              outsideTarget,
              NodePath.join(workspace, markupSubdir, "page-01.png"),
            );
            await NodeFSP.symlink(
              outsideTarget,
              NodePath.join(workspace, officeSubdir, "page-01.png"),
            );
          });

          // 1. Office PNG writer must throw and create zero files outside workspace.
          yield* Effect.promise(() =>
            expect(
              copyBoundedPngsToWorkspace(workspace, officeSubdir, [srcPng], 1),
            ).rejects.toThrow(/symlink/iu),
          );
          expect(
            yield* Effect.promise(() =>
              NodeFSP.lstat(outsideTarget)
                .then(() => true)
                .catch(() => false),
            ),
          ).toBe(false);

          // 2. Markup PNG writer (through work_office_render_preview) must refuse and create zero files outside workspace.
          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const res = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: markupRel },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(res.isError).toBe(true);
          }).pipe(
            Effect.provide(
              makeHarness({
                workspaceRoot: workspace,
                htmlRender: {
                  preview: () =>
                    Effect.succeed({
                      png: Buffer.from([137, 80, 78, 71, 13, 10, 26, 10]).toString("base64"),
                      contentHeight: 200,
                      console: [],
                    }),
                } as unknown as HtmlRender.HtmlRender["Service"],
              }),
            ),
          );
          expect(
            yield* Effect.promise(() =>
              NodeFSP.lstat(outsideTarget)
                .then(() => true)
                .catch(() => false),
            ),
          ).toBe(false);
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_office_render_preview stops immediately on invalid files and oversized non-XML ZIP entries without invoking validators or renderers, and renders vetted bytes",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-preview-gate-")),
        );
        const renderOfficeSpy = vi.fn(
          async (input: {
            readonly absolutePath: string;
            readonly workspaceRoot: string;
            readonly relativePath: string;
            readonly previewSubdirRel: string;
            readonly maxPages: number;
          }) => {
            // Confirm renderer receives a vetted temp snapshot outside the workspace, not the mutable workspace file.
            expect(input.absolutePath).not.toBe(NodePath.join(workspace, input.relativePath));
            const stagedBytes = await NodeFSP.readFile(input.absolutePath);
            expect(stagedBytes.length).toBeGreaterThan(0);
            return { rendered: false as const, reason: "spy" };
          },
        );
        const runnerSpy = vi.fn(() =>
          Effect.succeed({
            stdout: "ok",
            stderr: "",
            code: 0 as never,
            timedOut: false,
            stdoutTruncated: false,
            stderrTruncated: false,
            stdoutInvalidUtf8: false,
            stderrInvalidUtf8: false,
          }),
        );
        try {
          vi.stubEnv("ATUM_WORK_PYTHON", "/usr/bin/python3");
          vi.stubEnv("ATUM_WORK_VALIDATE_PPTX", "/opt/fake/validate_pptx.py");
          vi.stubEnv("ATUM_WORK_VALIDATE_XLSX", "/opt/fake/validate_xlsx.py");

          // Build a PPTX with a compressed 33 MiB non-XML media bomb entry.
          const makeDeflatedBombPptx = () => {
            const entries: Array<{ path: string; data: Buffer; deflate?: boolean }> = [
              { path: "[Content_Types].xml", data: Buffer.from("<Types/>") },
              { path: "ppt/presentation.xml", data: Buffer.from("<presentation/>") },
              { path: "ppt/slides/slide1.xml", data: Buffer.from("<sld/>") },
              {
                path: "ppt/media/bomb.bin",
                data: Buffer.alloc(33 * 1024 * 1024, 0),
                deflate: true,
              },
            ];
            const files: Buffer[] = [];
            const directory: Buffer[] = [];
            let offset = 0;
            for (const entry of entries) {
              const name = Buffer.from(entry.path);
              const compressed = entry.deflate ? NodeZlib.deflateRawSync(entry.data) : entry.data;
              const local = Buffer.alloc(30);
              local.writeUInt32LE(0x04034b50, 0);
              local.writeUInt16LE(20, 4);
              local.writeUInt16LE(entry.deflate ? 8 : 0, 8);
              local.writeUInt32LE(NodeZlib.crc32(entry.data), 14);
              local.writeUInt32LE(compressed.length, 18);
              local.writeUInt32LE(entry.data.length, 22);
              local.writeUInt16LE(name.length, 26);
              const central = Buffer.alloc(46);
              central.writeUInt32LE(0x02014b50, 0);
              local.copy(central, 6, 4, 28);
              central.writeUInt32LE(offset, 42);
              files.push(local, name, compressed);
              directory.push(central, name);
              offset += local.length + name.length + compressed.length;
            }
            const central = Buffer.concat(directory);
            const end = Buffer.alloc(22);
            end.writeUInt32LE(0x06054b50, 0);
            end.writeUInt16LE(entries.length, 8);
            end.writeUInt16LE(entries.length, 10);
            end.writeUInt32LE(central.length, 12);
            end.writeUInt32LE(offset, 16);
            return Buffer.concat([...files, central, end]);
          };

          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "bad.pptx"), "not a zip");
            await NodeFSP.writeFile(NodePath.join(workspace, "bad.docx"), "not a zip");
            await NodeFSP.writeFile(NodePath.join(workspace, "bad.xlsx"), "not a zip");
            await NodeFSP.writeFile(NodePath.join(workspace, "bomb.pptx"), makeDeflatedBombPptx());
            await NodeFSP.writeFile(NodePath.join(workspace, "good.pptx"), samplePptx());
          });

          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            for (const badFile of ["bad.pptx", "bad.docx", "bad.xlsx", "bomb.pptx"]) {
              const res = yield* server
                .callTool({
                  name: "work_office_render_preview",
                  arguments: { relativePath: badFile },
                })
                .pipe(
                  Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()),
                );
              expect(res.isError, badFile).toBe(false);
              expect(res.structuredContent, badFile).toMatchObject({
                valid: false,
                rendered: false,
                previewPaths: [],
                validation: {
                  valid: false,
                  externalValidatorRan: false,
                },
              });
            }
            // Zero external validator or renderer invocations for all rejected files!
            expect(runnerSpy).not.toHaveBeenCalled();
            expect(renderOfficeSpy).not.toHaveBeenCalled();

            // Valid PPTX runs external validator via ProcessRunner and renderer on a vetted temp file, then removes temp file.
            const goodRes = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: "good.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(goodRes.isError).toBe(false);
            expect(runnerSpy).toHaveBeenCalledTimes(1);
            expect(renderOfficeSpy).toHaveBeenCalledTimes(1);
            const vettedPathUsed = renderOfficeSpy.mock.calls[0]?.[0]?.absolutePath;
            expect(vettedPathUsed).toBeDefined();
            const stillExists = yield* Effect.promise(() =>
              NodeFSP.lstat(vettedPathUsed!)
                .then(() => true)
                .catch(() => false),
            );
            expect(stillExists).toBe(false);
          }).pipe(
            Effect.provide(
              makeHarness({
                workspaceRoot: workspace,
                previewRenderer: { renderOffice: renderOfficeSpy },
                processRunner: { run: runnerSpy },
              }),
            ),
          );
        } finally {
          vi.unstubAllEnvs();
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_office_inspect respects PPTX r:id slide ordering over misleading numeric ids and DOCX _rels/.rels document2.xml",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-ooxml-rels-")),
        );
        try {
          // Reordered PPTX: slide2.xml comes first via r:id="rId2" with misleading numeric id="256"
          // (and even a deceptive relationship Id="256" pointing to slide1.xml plus p14:sldIdLst noise).
          const reorderedPptx = buildZip({
            "[Content_Types].xml":
              '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
            "_rels/.rels":
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
            "ppt/presentation.xml":
              '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships" xmlns:p14="http://schemas.microsoft.com/office/powerpoint/2010/main"><p:sldIdLst><p:sldId id="256" r:id="rId2"/><p:sldId id="257" r:id="rId1"/></p:sldIdLst><p:extLst><p:ext uri="{521415D9}"><p14:sectionLst><p14:section name="S"><p14:sldIdLst><p14:sldId id="256"/><p14:sldId id="257"/></p14:sldIdLst></p14:section></p14:sectionLst></p:ext></p:extLst></p:presentation>',
            "ppt/_rels/presentation.xml.rels":
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="256" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide1.xml"/><Relationship Id="rId2" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/slide" Target="slides/slide2.xml"/></Relationships>',
            "ppt/slides/slide1.xml":
              '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Second Slide Content</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
            "ppt/slides/slide2.xml":
              '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main" xmlns:a="http://schemas.openxmlformats.org/drawingml/2006/main"><p:cSld><p:spTree><p:sp><p:nvSpPr><p:nvPr><p:ph type="title"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>First Slide Content</a:t></a:r></a:p></p:txBody></p:sp></p:spTree></p:cSld></p:sld>',
          });

          // DOCX whose _rels/.rels points /officeDocument to word/document2.xml (no word/document.xml).
          const webDocx = buildZip({
            "[Content_Types].xml":
              '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document2.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
            "_rels/.rels":
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document2.xml"/></Relationships>',
            "word/document2.xml":
              '<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main"><w:body><w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Word Web Title</w:t></w:r></w:p><w:p><w:r><w:t>Stored in document2.xml</w:t></w:r></w:p></w:body></w:document>',
          });

          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "reordered.pptx"), reorderedPptx);
            await NodeFSP.writeFile(NodePath.join(workspace, "web.docx"), webDocx);
          });

          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;
            const pptx = yield* server
              .callTool({
                name: "work_office_inspect",
                arguments: { relativePath: "reordered.pptx" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(pptx.isError).toBe(false);
            expect(pptx.structuredContent).toMatchObject({
              format: "pptx",
              slideCount: 2,
              slides: [
                { index: 1, title: "First Slide Content" },
                { index: 2, title: "Second Slide Content" },
              ],
            });

            const docx = yield* server
              .callTool({ name: "work_office_inspect", arguments: { relativePath: "web.docx" } })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(docx.isError).toBe(false);
            expect(docx.structuredContent).toMatchObject({
              format: "docx",
              headingCount: 1,
              paragraphCount: 1,
              headings: [{ level: 1, text: "Word Web Title" }],
              paragraphs: ["Stored in document2.xml"],
            });
          }).pipe(Effect.provide(makeHarness({ workspaceRoot: workspace })));
        } finally {
          yield* Effect.promise(() => NodeFSP.rm(workspace, { recursive: true, force: true }));
        }
      }),
  );

  it.effect(
    "work_office_render_preview runs deckLayoutQa on HTML decks: fails broken decks before rendering and preserves warnings on static decks",
    () =>
      Effect.gen(function* () {
        const workspace = yield* Effect.promise(() =>
          NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-html-deck-preview-")),
        );
        const renderMarkupSpy = vi.fn(async () => ({
          rendered: true as const,
          previewPaths: [".work-previews/deck/page-01.png"],
        }));
        try {
          const validDeck = buildWorkHtmlDeckScaffold({ title: "Board Review" });
          const staticDeck = `<!doctype html><html data-atum-deck><head><style>.slide { container-type: size; }</style></head><body><section class="slide"><div class="f-fit"><h1 class="s-mega">Static Deck</h1></div></section></body></html>`;
          const brokenDeck = `<!doctype html><html data-atum-deck><head><style>.slide { aspect-ratio: 16 / 9; }</style></head><body><section class="slide"><h1 class="s-mega clamp-2">Broken</h1></section></body></html>`;

          yield* Effect.promise(async () => {
            await NodeFSP.writeFile(NodePath.join(workspace, "valid-deck.html"), validDeck);
            await NodeFSP.writeFile(NodePath.join(workspace, "static-deck.html"), staticDeck);
            await NodeFSP.writeFile(NodePath.join(workspace, "broken-deck.html"), brokenDeck);
          });

          yield* Effect.gen(function* () {
            const server = yield* McpServer.McpServer;

            const broken = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: "broken-deck.html" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(broken.isError).toBe(false);
            expect(broken.structuredContent).toMatchObject({
              valid: false,
              format: "html",
              rendered: false,
              previewPaths: [],
              validation: {
                valid: false,
                externalValidatorRan: false,
              },
            });
            expect(renderMarkupSpy).not.toHaveBeenCalled();

            const staticRes = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: "static-deck.html" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(staticRes.isError).toBe(false);
            expect(staticRes.structuredContent).toMatchObject({
              valid: true,
              format: "html",
              rendered: true,
              previewPaths: [".work-previews/deck/page-01.png"],
              validation: {
                valid: true,
                findings: [
                  expect.objectContaining({
                    severity: "warning",
                    message: expect.stringContaining("[deck-layout/fit-runtime-missing]"),
                  }),
                ],
              },
            });
            expect(renderMarkupSpy).toHaveBeenCalledTimes(1);

            const validRes = yield* server
              .callTool({
                name: "work_office_render_preview",
                arguments: { relativePath: "valid-deck.html" },
              })
              .pipe(Effect.provideService(McpInvocationContext.McpInvocationContext, makeScope()));
            expect(validRes.isError).toBe(false);
            expect(validRes.structuredContent).toMatchObject({
              valid: true,
              format: "html",
              rendered: true,
              validation: {
                valid: true,
                findings: [],
              },
            });
            expect(renderMarkupSpy).toHaveBeenCalledTimes(2);
          }).pipe(
            Effect.provide(
              makeHarness({
                workspaceRoot: workspace,
                previewRenderer: {
                  renderOffice: async () => ({ rendered: false, reason: "unused" }),
                  renderMarkup: renderMarkupSpy,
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
