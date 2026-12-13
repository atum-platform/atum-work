import {
  ActivePanelContext,
  NonNegativeInt,
  OrchestratorMcpFailure,
  PositiveInt,
  TrimmedNonEmptyString,
  WorkDeliverableFormat,
  WorkFileViewMode,
  WorkHeldPathWithOutcome,
  WorkPanelHighlightTarget,
  WorkUserEditEntry,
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

const Sha256Hex = Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)).annotate({
  description: "Lowercase 64-character SHA-256 hex digest of the file bytes.",
});

const WorkPanelTabState = Schema.Struct({
  id: Schema.String,
  kind: Schema.Literals(["file", "files", "preview", "thread"]),
  active: Schema.Boolean,
  relativePath: Schema.optional(Schema.String),
  documentTitle: Schema.optional(Schema.String),
  dirty: Schema.Boolean,
  diskSha256: Schema.NullOr(Schema.String),
  baseSha256: Schema.optional(Schema.String),
  slide: Schema.optional(PositiveInt),
  slideCount: Schema.optional(PositiveInt),
  page: Schema.optional(PositiveInt),
  sheet: Schema.optional(Schema.String),
  mode: Schema.optional(WorkFileViewMode),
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
    "Return the calling thread's live right-hand side panel state (open/active tabs, per-file dirty flag, current selection, typed userEdits journal, current file SHA-256 hash on disk, and held paths awaiting live-edit reconciliation) plus authoring runtime availability flags.",
  success: Schema.Struct({
    panel: ActivePanelContext,
    revision: NonNegativeInt,
    selection: Schema.NullOr(Schema.String),
    activeFileSha256: Schema.NullOr(Schema.String),
    tabs: Schema.Array(WorkPanelTabState),
    userEdits: Schema.Array(WorkUserEditEntry),
    journalAckedSeq: NonNegativeInt,
    heldPaths: Schema.Array(WorkHeldPathWithOutcome),
    runtime: RuntimeAvailability,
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
  .annotate(Tool.Title, "Read Work side panel state")
  .annotate(Tool.Readonly, true)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

export const WorkOpenFileTool = Tool.make("work_open_file", {
  description:
    "Open or refresh a workspace file in the thread's right-hand side panel, optionally opening in the background (activate: false) or scrolling to and flashing a highlighted paragraph, cell range, slide/shape, or HTML element.",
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
    activate: Schema.optional(
      Schema.Boolean.annotate({
        description:
          "Whether to focus/activate the opened tab (default true). Set false to open in the background without stealing active tab focus.",
      }),
    ),
    highlight: Schema.optional(
      WorkPanelHighlightTarget.annotate({
        description:
          "Optional target (text/paragraph, cellRange, slideShape, or htmlElement) to scroll into view and briefly flash.",
      }),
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
    activate: Schema.Boolean,
    highlight: Schema.optional(WorkPanelHighlightTarget),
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

export const WorkCommitFileTool = Tool.make("work_commit_file", {
  description:
    "Atomically commit an exported Office revision or file contents into the Work session workspace under the hash-bound write contract (requires baseSha256 and requestId, preserves predecessor in version history, requires clean-editor acknowledgement from all connected windows, and refuses stale bases or unresolved live-edit holds).",
  parameters: Schema.Struct({
    relativePath: RelativeWorkspacePath.annotate({
      description: "Target workspace-relative file path to create or replace.",
    }),
    baseSha256: Schema.NullOr(Sha256Hex).annotate({
      description:
        "Mandatory SHA-256 hex digest of the file version the edit/export was made from, or null ONLY when exclusively creating a brand-new file.",
    }),
    requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)).annotate({
      description:
        "Caller-generated durable idempotency key so retries after a lost response never double-apply or overwrite a user restore.",
    }),
    sourcePath: Schema.optional(
      RelativeWorkspacePath.annotate({
        description:
          "Workspace-relative path to an exported revision file (e.g. from BetterOffice office_export) to commit into relativePath.",
      }),
    ),
    contents: Schema.optional(
      Schema.String.annotate({
        description:
          "Inline file contents to write (UTF-8 or base64 per encoding). Provide either sourcePath or contents, not both.",
      }),
    ),
    encoding: Schema.optional(
      Schema.Literals(["utf8", "base64"]).annotate({
        description: "Encoding for inline contents (default utf8).",
      }),
    ),
    reconciles: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(128)).annotate({
        description:
          "Optional live-edit requestId from work_panel_state.heldPaths when reconciling an unresolved hold after re-reading the file.",
      }),
    ),
  }),
  success: Schema.Struct({
    status: Schema.Literals(["committed", "already_committed"]),
    requestId: Schema.String,
    relativePath: Schema.String,
    resultSha256: Schema.String,
    previousSha256: Schema.optional(Schema.NullOr(Schema.String)),
    currentSha256: Schema.optional(Schema.NullOr(Schema.String)),
    historyEntryId: Schema.optional(Schema.NullOr(Schema.String)),
  }),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
  ],
})
  .annotate(Tool.Title, "Commit file revision safely")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
  .annotate(Tool.OpenWorld, false)
  .annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenOutsideWorkThreads);

const WorkLiveEditFailureCode = Schema.Literals([
  "STALE_TARGET",
  "VIEWING_MODE",
  "RECONCILE_REQUIRED",
  "NO_CONNECTED_EDITOR",
  "TIMEOUT",
  "UNKNOWN_OUTCOME",
]);

const WorkLiveEditSuccessResult = Schema.Struct({
  ok: Schema.Literal(true),
  brokerStatus: Schema.Literal("acknowledged"),
  requestId: Schema.String,
  path: Schema.String,
  operation: Schema.String,
  applied: Schema.Boolean,
  editorVersion: Schema.optional(NonNegativeInt),
  replayed: Schema.optional(Schema.Boolean),
  result: Schema.optional(Schema.Json),
});

const WorkLiveEditErrorResult = Schema.Struct({
  ok: Schema.Literal(false),
  code: WorkLiveEditFailureCode,
  brokerStatus: Schema.String,
  requestId: Schema.String,
  path: Schema.String,
  retryable: Schema.Boolean,
  message: Schema.String,
  reason: Schema.optional(Schema.String),
  currentEditorVersion: Schema.optional(NonNegativeInt),
  currentSha256: Schema.optional(Schema.NullOr(Schema.String)),
  heldPath: Schema.optional(Schema.String),
  heldRequestId: Schema.optional(Schema.String),
  hint: Schema.optional(Schema.String),
});

export const WorkLiveEditTool = Tool.make("work_live_edit", {
  description:
    "Send a live studio operation to an open document editor in the Work side panel (Docs studio: readParagraphs/readContent/findText -> validateEdits -> applyEdits or proposeChanges, plus selectText/highlight; Sheets studio: readCells/findText -> validateEdits -> applyEdits or proposeChanges, plus selectRange/highlight/renderPng; Slides studio: readSlides/findText -> validateEdits -> applyEdits or proposeChanges, plus goToSlide/selectShape/highlight). Preserves live undo and tracked changes; use BetterOffice MCP tools + work_commit_file instead when no live editor is open or for full-file rewrites.",
  parameters: Schema.Struct({
    path: RelativeWorkspacePath.annotate({
      description: "Workspace-relative path to the open document (for example 'Brief.docx').",
    }),
    operation: TrimmedNonEmptyString.check(Schema.isMaxLength(128)).annotate({
      description:
        "Live studio operation name. Docs studio supports readParagraphs, readContent, findText, validateEdits, applyEdits, proposeChanges, selectText, and highlight. Sheets studio supports readCells, findText, validateEdits, applyEdits, proposeChanges, selectRange, highlight, and renderPng. Slides studio supports readSlides, readContent, findText, validateEdits, applyEdits, proposeChanges, goToSlide, selectShape, and highlight.",
    }),
    payload: Schema.optional(
      Schema.Record(Schema.String, Schema.Json).annotate({
        description:
          "Optional JSON object passed to the studio handler (for Docs validateEdits/applyEdits/proposeChanges, include expectVersion from readParagraphs plus steps or proposals; for Sheets, include expectVersion from readCells plus steps such as { op: 'setFormulas', range: 'Sheet1!E2:E9', formulas: [['=SUM(B2:D2)']] }, or proposeChanges edits/range+inputs; for Slides, include expectVersion from readSlides plus steps such as { op: 'replaceText', text: '...' } (omitting shapeId targets the user's selected shape)).",
      }),
    ),
    expectSha256: Schema.optional(
      Sha256Hex.annotate({
        description:
          "Optional SHA-256 hex digest the live editor loaded; defaults to the file's current SHA-256 on disk.",
      }),
    ),
    expectEditorVersion: Schema.optional(
      NonNegativeInt.annotate({
        description:
          "Optional non-negative integer editor version from the connected studio (returned as editorVersion by work_live_edit).",
      }),
    ),
    expectSelection: Schema.optional(
      Schema.String.check(Schema.isMaxLength(2048)).annotate({
        description:
          "Optional expected selection label; mutating operations refuse with STALE_TARGET if the user moved their selection.",
      }),
    ),
    requestId: Schema.optional(
      TrimmedNonEmptyString.check(Schema.isMaxLength(128)).annotate({
        description:
          "Optional idempotency key (UUIDv4 generated when omitted). Reusing the same requestId replays a settled result without double-applying.",
      }),
    ),
    timeoutMs: Schema.optional(
      PositiveInt.annotate({
        description:
          "Optional acknowledgement timeout in milliseconds (clamped to 50-30000ms, default 10000ms).",
      }),
    ),
  }),
  success: Schema.Union([WorkLiveEditSuccessResult, WorkLiveEditErrorResult]),
  failure: OrchestratorMcpFailure,
  failureMode: "return",
  dependencies: [
    McpInvocationContext.McpInvocationContext,
    ThreadManagementService.ThreadManagementService,
    ProjectService.ProjectService,
    WorkPanelService.WorkPanelService,
  ],
})
  .annotate(Tool.Title, "Edit or inspect open Work studio document live")
  .annotate(Tool.Readonly, false)
  .annotate(Tool.Destructive, false)
  .annotate(Tool.Idempotent, true)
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
  WorkCommitFileTool,
  WorkLiveEditTool,
  WorkOfficeInspectTool,
  WorkOfficeRenderPreviewTool,
  WorkDeliverableSaveTool,
);
