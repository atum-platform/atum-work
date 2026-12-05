import {
  ActivePanelContext,
  OrchestratorMcpFailure,
  PositiveInt,
  TrimmedNonEmptyString,
  WorkDeliverableFormat,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const RelativeWorkspacePath = TrimmedNonEmptyString.check(Schema.isMaxLength(1024)).annotate({
  description: "Workspace-relative file path.",
});

const ValidationFinding = Schema.Struct({
  severity: Schema.Literals(["error", "warning"]),
  message: Schema.String,
});

const RuntimeAvailability = Schema.Struct({
  python: Schema.Boolean,
  validatePptx: Schema.Boolean,
  validateXlsx: Schema.Boolean,
  memoScript: Schema.Boolean,
  designSkill: Schema.Boolean,
});

export const WorkPanelStateTool = Tool.make("work_panel_state", {
  description:
    "Return the calling thread's tracked right-hand side panel state (open status, active file, open tabs, active slide/page/sheet, selection) and authoring runtime availability flags.",
  success: Schema.Struct({
    panel: ActivePanelContext,
    runtime: RuntimeAvailability,
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    WorkPanelService.WorkPanelService,
  ],
})
  .annotate(Tool.Title, "Read Work side panel state")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

export const WorkOpenFileTool = Tool.make("work_open_file", {
  description:
    "Open or refresh a workspace file in the thread's right-hand side panel, optionally jumping to a specific slide, page, sheet, or line.",
  parameters: Schema.Struct({
    relativePath: RelativeWorkspacePath,
    slide: Schema.optional(
      PositiveInt.annotate({ description: "1-based slide number for presentations." }),
    ),
    page: Schema.optional(
      PositiveInt.annotate({ description: "1-based page number for paginated documents." }),
    ),
    sheet: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(256)).annotate({
        description: "Worksheet name for spreadsheets.",
      }),
    ),
    line: Schema.optional(
      PositiveInt.annotate({ description: "1-based line number for text or code files." }),
    ),
    refresh: Schema.optional(
      Schema.Boolean.annotate({ description: "Force reload if the file is already open." }),
    ),
  }),
  success: Schema.Struct({
    opened: Schema.Boolean,
    requestId: Schema.String,
    relativePath: Schema.String,
    slide: Schema.optional(PositiveInt),
    page: Schema.optional(PositiveInt),
    sheet: Schema.optional(Schema.String),
    line: Schema.optional(PositiveInt),
    refresh: Schema.optional(Schema.Boolean),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    WorkPanelService.WorkPanelService,
  ],
})
  .annotate(Tool.Title, "Open file in Work side panel")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

const PptxInspectSuccess = Schema.Struct({
  format: Schema.Literal("pptx"),
  relativePath: Schema.String,
  slideCount: Schema.Int,
  slides: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      title: Schema.optional(Schema.String),
      layout: Schema.optional(Schema.String),
      text: Schema.Array(Schema.String),
      notes: Schema.optional(Schema.String),
    }),
  ),
  truncated: Schema.Boolean,
});

const DocxInspectSuccess = Schema.Struct({
  format: Schema.Literal("docx"),
  relativePath: Schema.String,
  headingCount: Schema.Int,
  paragraphCount: Schema.Int,
  tableCount: Schema.Int,
  headings: Schema.Array(
    Schema.Struct({
      level: Schema.optional(Schema.Int),
      text: Schema.String,
    }),
  ),
  paragraphs: Schema.Array(Schema.String),
  tables: Schema.Array(
    Schema.Struct({
      rowCount: Schema.Int,
      columnCount: Schema.Int,
      headers: Schema.Array(Schema.String),
      sampleRows: Schema.Array(Schema.Array(Schema.String)),
    }),
  ),
  truncated: Schema.Boolean,
});

const XlsxInspectSuccess = Schema.Struct({
  format: Schema.Literal("xlsx"),
  relativePath: Schema.String,
  sheetCount: Schema.Int,
  sheets: Schema.Array(
    Schema.Struct({
      index: Schema.Int,
      name: Schema.String,
      dimension: Schema.optional(Schema.String),
      rowCount: Schema.Int,
      columnCount: Schema.Int,
      headers: Schema.Array(Schema.String),
      sampleRows: Schema.Array(Schema.Array(Schema.String)),
      formulaErrors: Schema.Array(Schema.String),
    }),
  ),
  truncated: Schema.Boolean,
});

export const WorkOfficeInspectTool = Tool.make("work_office_inspect", {
  description:
    "Inspect a workspace .pptx, .docx, or .xlsx file read-only without executing code. Returns bounded slide, document, or sheet structure.",
  parameters: Schema.Struct({
    relativePath: RelativeWorkspacePath,
    slide: Schema.optional(
      PositiveInt.annotate({ description: "Optional 1-based slide index filter for .pptx files." }),
    ),
    sheet: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(256)).annotate({
        description: "Optional worksheet name filter for .xlsx files.",
      }),
    ),
  }),
  success: Schema.Union([PptxInspectSuccess, DocxInspectSuccess, XlsxInspectSuccess]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Inspect Office document structure")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

export const WorkOfficeRenderPreviewTool = Tool.make("work_office_render_preview", {
  description:
    "Validate a workspace .pptx, .docx, .xlsx, .html, or .svg deliverable and render workspace-bounded preview PNGs when a local visual renderer is available.",
  parameters: Schema.Struct({
    relativePath: RelativeWorkspacePath,
    maxPages: Schema.optional(
      PositiveInt.annotate({
        description: "Maximum pages or slides to render (default 6, max 16).",
      }),
    ),
  }),
  success: Schema.Struct({
    valid: Schema.Boolean,
    format: WorkDeliverableFormat,
    relativePath: Schema.String,
    validation: Schema.Struct({
      valid: Schema.Boolean,
      findings: Schema.Array(ValidationFinding),
      externalValidatorRan: Schema.Boolean,
      externalValidatorOutput: Schema.optional(Schema.String),
    }),
    rendered: Schema.Boolean,
    previewPaths: Schema.Array(Schema.String),
    rendererUnavailable: Schema.optional(Schema.String),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Validate and render Work deliverable preview")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

export const WorkDeliverableSaveTool = Tool.make("work_deliverable_save", {
  description:
    "Validate and settle a finished workspace deliverable (.pptx, .docx, .xlsx, .html, or .svg) so Atum Work records its receipt card.",
  parameters: Schema.Struct({
    relativePath: RelativeWorkspacePath,
    format: Schema.optional(
      WorkDeliverableFormat.annotate({
        description: "Optional format override; inferred from file extension when omitted.",
      }),
    ),
    previewRelativePath: Schema.optional(
      RelativeWorkspacePath.annotate({
        description: "Optional workspace-relative PNG preview path to attach to the receipt.",
      }),
    ),
  }),
  success: Schema.Struct({
    artifactId: Schema.String,
    format: WorkDeliverableFormat,
    relativePath: Schema.String,
    sizeBytes: Schema.Int,
    settled: Schema.Boolean,
    hostSynced: Schema.Boolean,
    hostSyncReason: Schema.optional(Schema.String),
    findings: Schema.Array(ValidationFinding),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Save and settle Work deliverable")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, false)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

export const WorkToolkit = Toolkit.make(
  WorkPanelStateTool,
  WorkOpenFileTool,
  WorkOfficeInspectTool,
  WorkOfficeRenderPreviewTool,
  WorkDeliverableSaveTool,
);
