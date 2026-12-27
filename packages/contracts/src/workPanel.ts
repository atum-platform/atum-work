import * as Schema from "effect/Schema";

import {
  IsoDateTime,
  NonNegativeInt,
  PositiveInt,
  ThreadId,
  TrimmedNonEmptyString,
} from "./baseSchemas.ts";

export const WORK_THREAD_VIEW_STATE_VERSION = 1 as const;
export const WORK_THREAD_VIEW_STATE_MAX_BYTES = 64 * 1024;
export const WORK_THREAD_VIEW_STATE_MAX_FILES = 32;
export const WORK_THREAD_VIEW_STATE_MAX_SURFACES = 64;
export const WORK_THREAD_VIEW_STATE_MAX_USER_EDITS = 200;
export const WORK_USER_EDITS_MAX_BYTES = 16 * 1024;
export const WORK_USER_EDITS_MAX_CELL_SAMPLES = 8;

export const WorkPanelFileSurface = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literal("file"),
  relativePath: TrimmedNonEmptyString,
  tabMode: Schema.optionalKey(Schema.Literal("preview")),
  folderTrail: Schema.optionalKey(TrimmedNonEmptyString),
  documentTitle: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkPanelFileSurface = typeof WorkPanelFileSurface.Type;

export const WorkPanelFilesSurface = Schema.Struct({
  id: Schema.Literal("files"),
  kind: Schema.Literal("files"),
  folderTrail: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkPanelFilesSurface = typeof WorkPanelFilesSurface.Type;

export const WorkPanelPreviewUrlSurface = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literal("preview"),
  url: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkPanelPreviewUrlSurface = typeof WorkPanelPreviewUrlSurface.Type;

export const WorkPanelThreadSurface = Schema.Struct({
  id: TrimmedNonEmptyString,
  kind: Schema.Literal("thread"),
  threadId: ThreadId,
});
export type WorkPanelThreadSurface = typeof WorkPanelThreadSurface.Type;

/**
 * Only Work-compatible right-panel surfaces are persisted in `ThreadWorkspaceState`.
 * Code-only surfaces (diff, terminal, pull-request, issue, etc.) stay in upstream's local store.
 */
export const WorkPanelSurface = Schema.Union([
  WorkPanelFileSurface,
  WorkPanelFilesSurface,
  WorkPanelPreviewUrlSurface,
  WorkPanelThreadSurface,
]);
export type WorkPanelSurface = typeof WorkPanelSurface.Type;

export const WorkFileScrollPosition = Schema.Union([
  Schema.Struct({
    x: Schema.Number,
    y: Schema.Number,
  }),
  Schema.Struct({
    anchor: TrimmedNonEmptyString,
  }),
]);
export type WorkFileScrollPosition = typeof WorkFileScrollPosition.Type;

export const WorkFileViewMode = Schema.Literals(["edit", "view", "suggest"]);
export type WorkFileViewMode = typeof WorkFileViewMode.Type;

export const WorkFileViewState = Schema.Struct({
  slide: Schema.optionalKey(PositiveInt),
  slideCount: Schema.optionalKey(PositiveInt),
  page: Schema.optionalKey(PositiveInt),
  sheet: Schema.optionalKey(TrimmedNonEmptyString),
  scroll: Schema.optionalKey(WorkFileScrollPosition),
  zoom: Schema.optionalKey(Schema.Number),
  selection: Schema.optionalKey(Schema.String),
  mode: Schema.optionalKey(WorkFileViewMode),
  dirty: Schema.optionalKey(Schema.Boolean),
  baseSha256: Schema.optionalKey(TrimmedNonEmptyString),
  documentTitle: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkFileViewState = typeof WorkFileViewState.Type;

export const WorkPanelHighlightTarget = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("text"),
    text: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
    paragraphId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    paragraphIndex: Schema.optionalKey(NonNegativeInt),
  }),
  Schema.Struct({
    kind: Schema.Literal("cellRange"),
    range: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
    sheet: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  }),
  Schema.Struct({
    kind: Schema.Literal("slideShape"),
    slide: Schema.optionalKey(PositiveInt),
    slideId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    shapeId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    text: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  }),
  Schema.Struct({
    kind: Schema.Literal("htmlElement"),
    selector: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
    elementId: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
    text: Schema.optionalKey(TrimmedNonEmptyString.check(Schema.isMaxLength(512))),
  }),
]);
export type WorkPanelHighlightTarget = typeof WorkPanelHighlightTarget.Type;

export const WorkPanelRenamedEvent = Schema.Struct({
  threadId: ThreadId,
  from: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  to: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  revision: NonNegativeInt,
});
export type WorkPanelRenamedEvent = typeof WorkPanelRenamedEvent.Type;

export const WorkUserEditTextSummary = Schema.Struct({
  kind: Schema.Literal("text"),
  path: TrimmedNonEmptyString,
  anchor: Schema.optionalKey(TrimmedNonEmptyString),
  diff: Schema.String,
});
export type WorkUserEditTextSummary = typeof WorkUserEditTextSummary.Type;

export const WorkUserEditCellSample = Schema.Struct({
  cell: TrimmedNonEmptyString,
  before: Schema.optionalKey(Schema.String),
  after: Schema.optionalKey(Schema.String),
});
export type WorkUserEditCellSample = typeof WorkUserEditCellSample.Type;

export const WorkUserEditCellsSummary = Schema.Struct({
  kind: Schema.Literal("cells"),
  sheet: TrimmedNonEmptyString,
  range: TrimmedNonEmptyString,
  valueKind: Schema.Literals(["value", "formula"]),
  count: PositiveInt,
  samples: Schema.Array(WorkUserEditCellSample).check(
    Schema.isMaxLength(WORK_USER_EDITS_MAX_CELL_SAMPLES),
  ),
});
export type WorkUserEditCellsSummary = typeof WorkUserEditCellsSummary.Type;

export const WorkUserEditFormatSummary = Schema.Struct({
  kind: Schema.Literal("format"),
  target: TrimmedNonEmptyString,
  properties: Schema.Array(TrimmedNonEmptyString),
});
export type WorkUserEditFormatSummary = typeof WorkUserEditFormatSummary.Type;

export const WorkUserEditLayoutSummary = Schema.Struct({
  kind: Schema.Literal("layout"),
  target: TrimmedNonEmptyString,
  action: Schema.Literals(["move", "resize", "reorder", "insert", "delete"]),
  from: Schema.optionalKey(Schema.String),
  to: Schema.optionalKey(Schema.String),
});
export type WorkUserEditLayoutSummary = typeof WorkUserEditLayoutSummary.Type;

export const WorkUserEditStructureSummary = Schema.Struct({
  kind: Schema.Literal("structure"),
  change: TrimmedNonEmptyString,
  detail: Schema.optionalKey(Schema.String),
});
export type WorkUserEditStructureSummary = typeof WorkUserEditStructureSummary.Type;

export const WorkUserEditOpaqueSummary = Schema.Struct({
  kind: Schema.Literal("opaque"),
  path: TrimmedNonEmptyString,
  note: Schema.optionalKey(Schema.String),
});
export type WorkUserEditOpaqueSummary = typeof WorkUserEditOpaqueSummary.Type;

export const WorkUserEditCollapsedSummary = Schema.Struct({
  kind: Schema.Literal("collapsed"),
  path: TrimmedNonEmptyString,
  count: PositiveInt,
  text: TrimmedNonEmptyString,
});
export type WorkUserEditCollapsedSummary = typeof WorkUserEditCollapsedSummary.Type;

export const WorkUserEditSummary = Schema.Union([
  WorkUserEditTextSummary,
  WorkUserEditCellsSummary,
  WorkUserEditFormatSummary,
  WorkUserEditLayoutSummary,
  WorkUserEditStructureSummary,
  WorkUserEditOpaqueSummary,
  WorkUserEditCollapsedSummary,
]);
export type WorkUserEditSummary = typeof WorkUserEditSummary.Type;

export const WorkUserEditInput = Schema.Struct({
  path: TrimmedNonEmptyString,
  at: Schema.optionalKey(IsoDateTime),
  summary: WorkUserEditSummary,
});
export type WorkUserEditInput = typeof WorkUserEditInput.Type;

export const WorkUserEditEntry = Schema.Struct({
  seq: NonNegativeInt,
  path: TrimmedNonEmptyString,
  at: IsoDateTime,
  summary: Schema.Union([WorkUserEditSummary, Schema.Json]),
});
export type WorkUserEditEntry = typeof WorkUserEditEntry.Type;

export const WorkPanelViewState = Schema.Struct({
  isOpen: Schema.Boolean,
  maximized: Schema.Boolean,
  widthPx: Schema.optionalKey(PositiveInt),
  activeSurfaceId: Schema.NullOr(TrimmedNonEmptyString),
  surfaces: Schema.Array(WorkPanelSurface),
});
export type WorkPanelViewState = typeof WorkPanelViewState.Type;

export const ThreadWorkspaceState = Schema.Struct({
  version: Schema.Literal(WORK_THREAD_VIEW_STATE_VERSION),
  revision: NonNegativeInt,
  /** Delivered with the live revision so the editor can rebind before hydrating its tabs. */
  renamed: Schema.optionalKey(WorkPanelRenamedEvent),
  panel: WorkPanelViewState,
  files: Schema.Record(Schema.String, WorkFileViewState),
  userEdits: Schema.Array(WorkUserEditEntry),
  journalAckedSeq: NonNegativeInt,
});
export type ThreadWorkspaceState = typeof ThreadWorkspaceState.Type;

export const WorkPanelPresence = Schema.Struct({
  windowId: TrimmedNonEmptyString,
  activeSurfaceId: Schema.NullOr(TrimmedNonEmptyString),
  selection: Schema.optionalKey(Schema.String),
  focusedAt: IsoDateTime,
});
export type WorkPanelPresence = typeof WorkPanelPresence.Type;

export const WorkPanelPresencePatch = Schema.Struct({
  activeSurfaceId: Schema.NullOr(TrimmedNonEmptyString),
  selection: Schema.optionalKey(Schema.NullOr(Schema.String)),
  focusedAt: Schema.optionalKey(IsoDateTime),
});
export type WorkPanelPresencePatch = typeof WorkPanelPresencePatch.Type;

export const WorkPanelReportPatch = Schema.Struct({
  panel: Schema.optionalKey(WorkPanelViewState),
  files: Schema.optionalKey(Schema.Record(Schema.String, Schema.NullOr(WorkFileViewState))),
  presence: Schema.optionalKey(WorkPanelPresencePatch),
  userEdits: Schema.optionalKey(Schema.Array(WorkUserEditInput)),
});
export type WorkPanelReportPatch = typeof WorkPanelReportPatch.Type;

/**
 * Bound to revision, windowId, and connectionId (connectionId is assigned by the server per socket
 * and is never accepted from the client payload).
 */
export const WorkPanelReportInput = Schema.Struct({
  threadId: ThreadId,
  windowId: TrimmedNonEmptyString,
  baseRevision: NonNegativeInt,
  seq: NonNegativeInt,
  patch: WorkPanelReportPatch,
});
export type WorkPanelReportInput = typeof WorkPanelReportInput.Type;

export const WorkPanelReportResult = Schema.Union([
  Schema.Struct({
    stale: Schema.Literal(true),
    revision: NonNegativeInt,
    state: ThreadWorkspaceState,
    connectionId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
  Schema.Struct({
    revision: NonNegativeInt,
    connectionId: Schema.optionalKey(TrimmedNonEmptyString),
  }),
]);
export type WorkPanelReportResult = typeof WorkPanelReportResult.Type;

export class WorkPanelReportError extends Schema.TaggedError<WorkPanelReportError>()(
  "WorkPanelReportError",
  {
    code: Schema.Literals(["payload_too_large", "invalid_state", "unavailable"]),
    message: Schema.String,
  },
) {}

export const WorkPanelBrokerOpenFile = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  editorInstanceId: TrimmedNonEmptyString,
  editorVersion: Schema.optionalKey(NonNegativeInt),
  dirty: Schema.optionalKey(Schema.Boolean),
});
export type WorkPanelBrokerOpenFile = typeof WorkPanelBrokerOpenFile.Type;

export const WorkPanelBrokerConnectInput = Schema.Struct({
  threadId: ThreadId,
  windowId: TrimmedNonEmptyString,
  openFiles: Schema.Array(WorkPanelBrokerOpenFile),
});
export type WorkPanelBrokerConnectInput = typeof WorkPanelBrokerConnectInput.Type;

export const WorkPanelBrokerUpdateOpenFilesInput = Schema.Struct({
  threadId: ThreadId,
  openFiles: Schema.Array(WorkPanelBrokerOpenFile),
});
export type WorkPanelBrokerUpdateOpenFilesInput = typeof WorkPanelBrokerUpdateOpenFilesInput.Type;

export const WorkPanelBrokerFlushRequest = Schema.Struct({
  kind: Schema.Literal("flush"),
  requestId: TrimmedNonEmptyString,
  threadId: ThreadId,
  relativePath: TrimmedNonEmptyString,
});
export type WorkPanelBrokerFlushRequest = typeof WorkPanelBrokerFlushRequest.Type;

export const WorkPanelBrokerLiveEditRequest = Schema.Struct({
  kind: Schema.Literal("live_edit"),
  requestId: TrimmedNonEmptyString,
  threadId: ThreadId,
  relativePath: TrimmedNonEmptyString,
  baseSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  expectedVersion: NonNegativeInt,
  selection: Schema.optionalKey(Schema.String),
  operation: TrimmedNonEmptyString,
  payload: Schema.Json,
});
export type WorkPanelBrokerLiveEditRequest = typeof WorkPanelBrokerLiveEditRequest.Type;

export const WorkPanelBrokerDedupQueryRequest = Schema.Struct({
  kind: Schema.Literal("dedup_query"),
  requestId: TrimmedNonEmptyString,
  threadId: ThreadId,
  relativePath: TrimmedNonEmptyString,
  queryRequestId: TrimmedNonEmptyString,
});
export type WorkPanelBrokerDedupQueryRequest = typeof WorkPanelBrokerDedupQueryRequest.Type;

export const WorkPanelBrokerConnectedEvent = Schema.Struct({
  kind: Schema.Literal("connected"),
  connectionId: TrimmedNonEmptyString,
});
export type WorkPanelBrokerConnectedEvent = typeof WorkPanelBrokerConnectedEvent.Type;

export const WorkPanelBrokerServerEvent = Schema.Union([
  WorkPanelBrokerConnectedEvent,
  WorkPanelBrokerFlushRequest,
  WorkPanelBrokerLiveEditRequest,
  WorkPanelBrokerDedupQueryRequest,
]);
export type WorkPanelBrokerServerEvent = typeof WorkPanelBrokerServerEvent.Type;

export const WorkPanelBrokerFlushResponse = Schema.Struct({
  kind: Schema.Literal("flush"),
  requestId: TrimmedNonEmptyString,
  state: Schema.Literals(["clean", "dirty", "conflict", "failed"]),
  diskSha256: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  editorVersion: NonNegativeInt,
});
export type WorkPanelBrokerFlushResponse = typeof WorkPanelBrokerFlushResponse.Type;

export const WorkPanelBrokerLiveEditResponse = Schema.Struct({
  kind: Schema.Literal("live_edit"),
  requestId: TrimmedNonEmptyString,
  status: Schema.Literals(["applied", "stale_target", "failed"]),
  editorVersion: Schema.optionalKey(NonNegativeInt),
  currentSha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
  reason: Schema.optionalKey(Schema.String),
  result: Schema.optionalKey(Schema.Json),
});
export type WorkPanelBrokerLiveEditResponse = typeof WorkPanelBrokerLiveEditResponse.Type;

export const WorkPanelBrokerDedupQueryResponse = Schema.Struct({
  kind: Schema.Literal("dedup_query"),
  requestId: TrimmedNonEmptyString,
  found: Schema.Boolean,
  outcome: Schema.optionalKey(Schema.Literals(["applied", "not_applied"])),
  editorVersion: Schema.optionalKey(NonNegativeInt),
});
export type WorkPanelBrokerDedupQueryResponse = typeof WorkPanelBrokerDedupQueryResponse.Type;

export const WorkPanelBrokerRespondInput = Schema.Union([
  WorkPanelBrokerFlushResponse,
  WorkPanelBrokerLiveEditResponse,
  WorkPanelBrokerDedupQueryResponse,
]);
export type WorkPanelBrokerRespondInput = typeof WorkPanelBrokerRespondInput.Type;

export class WorkPanelBrokerRpcError extends Schema.TaggedError<WorkPanelBrokerRpcError>()(
  "WorkPanelBrokerRpcError",
  {
    code: Schema.Literals(["unavailable", "not_found", "invalid_request"]),
    message: Schema.String,
  },
) {}

export const WorkHeldPathSummary = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  baseSha256: Schema.NullOr(Schema.String),
  expectedVersion: Schema.NullOr(NonNegativeInt),
  state: Schema.Literals(["dispatched", "unknown_outcome"]),
  at: IsoDateTime,
});
export type WorkHeldPathSummary = typeof WorkHeldPathSummary.Type;

export const WorkHeldPathReconciliationOutcome = Schema.Literals([
  "dispatched",
  "applied",
  "not_applied",
  "not_on_disk",
  "unknown_outcome",
]);
export type WorkHeldPathReconciliationOutcome = typeof WorkHeldPathReconciliationOutcome.Type;

export const WorkHeldPathWithOutcome = Schema.Struct({
  requestId: TrimmedNonEmptyString,
  path: TrimmedNonEmptyString,
  baseSha256: Schema.NullOr(Schema.String),
  expectedVersion: Schema.NullOr(NonNegativeInt),
  state: Schema.Literals(["dispatched", "unknown_outcome"]),
  at: IsoDateTime,
  reconciliationOutcome: WorkHeldPathReconciliationOutcome,
  currentSha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
});
export type WorkHeldPathWithOutcome = typeof WorkHeldPathWithOutcome.Type;

export const WorkFileHistoryWriter = Schema.Literals(["user", "assistant", "restore", "turnstart"]);
export type WorkFileHistoryWriter = typeof WorkFileHistoryWriter.Type;

export const WorkFileHistoryEntry = Schema.Struct({
  entryId: TrimmedNonEmptyString,
  relativePath: TrimmedNonEmptyString,
  timestamp: TrimmedNonEmptyString,
  writer: WorkFileHistoryWriter,
  /** Verified result of the write that preserved these bytes, when still in the write log. */
  resultSha256: Schema.optionalKey(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  sizeBytes: NonNegativeInt,
  sha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
});
export type WorkFileHistoryEntry = typeof WorkFileHistoryEntry.Type;

export const WorkFilesListHistoryInput = Schema.Struct({
  /** Poll for a new live hold without hashing the file and all of its predecessors. */
  holdOnly: Schema.optionalKey(Schema.Boolean),
  threadId: ThreadId,
  cwd: TrimmedNonEmptyString,
  relativePath: TrimmedNonEmptyString,
});
export type WorkFilesListHistoryInput = typeof WorkFilesListHistoryInput.Type;

export const WorkFilesListHistoryResult = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  entries: Schema.Array(WorkFileHistoryEntry),
  /** Hash of the file's current bytes, the base a restore from this listing writes against. */
  currentSha256: Schema.optionalKey(
    Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
  ),
  /** Unresolved live-edit hold on this path (assistant edits paused until it is reconciled). */
  held: Schema.optionalKey(
    Schema.NullOr(
      Schema.Struct({
        requestId: TrimmedNonEmptyString,
        reconciliationOutcome: WorkHeldPathReconciliationOutcome,
      }),
    ),
  ),
});
export type WorkFilesListHistoryResult = typeof WorkFilesListHistoryResult.Type;

export const WorkFilesRestoreHistoryInput = Schema.Struct({
  threadId: ThreadId,
  cwd: TrimmedNonEmptyString,
  relativePath: TrimmedNonEmptyString,
  entryId: TrimmedNonEmptyString,
  baseSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  requestId: TrimmedNonEmptyString,
});
export type WorkFilesRestoreHistoryInput = typeof WorkFilesRestoreHistoryInput.Type;

export const WorkFilesRestoreHistoryResult = Schema.Struct({
  relativePath: TrimmedNonEmptyString,
  resultSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  alreadyCommitted: Schema.Boolean,
  currentSha256: Schema.NullOr(Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/))),
});
export type WorkFilesRestoreHistoryResult = typeof WorkFilesRestoreHistoryResult.Type;

export class WorkFilesHistoryError extends Schema.TaggedError<WorkFilesHistoryError>()(
  "WorkFilesHistoryError",
  {
    code: Schema.Literals([
      "unavailable",
      "invalid_path",
      "not_found",
      "stale_base",
      "missing_base",
      "io_error",
    ]),
    message: Schema.String,
    currentSha256: Schema.optionalKey(Schema.NullOr(Schema.String)),
  },
) {}

/** `work.design.editGrant` (plan 6.3 G-2): edit rendering for a signed `.html` page preview. */
export const WorkDesignEditGrantInput = Schema.Struct({
  /** The preview frame's signed asset URL (absolute or root-relative). */
  src: TrimmedNonEmptyString.check(Schema.isMaxLength(8192)),
});
export type WorkDesignEditGrantInput = typeof WorkDesignEditGrantInput.Type;

export const WorkDesignEditGrantResult = Schema.Struct({
  /** Added to the preview URL as `atum-edit-grant`, with `atum-render=file-edit`. */
  grant: TrimmedNonEmptyString,
  /** Hash of the exact bytes the edit rendering is built from; every frame message carries it. */
  sourceSha256: Schema.String.check(Schema.isPattern(/^[0-9a-f]{64}$/)),
  contentsBase64: Schema.String,
});
export type WorkDesignEditGrantResult = typeof WorkDesignEditGrantResult.Type;

export class WorkDesignEditError extends Schema.TaggedError<WorkDesignEditError>()(
  "WorkDesignEditError",
  {
    code: Schema.Literals(["not_editable", "too_large", "not_utf8", "unavailable"]),
    message: Schema.String,
  },
) {}

export const WorkPanelOpenRequest = Schema.Struct({
  requestId: TrimmedNonEmptyString.check(Schema.isMaxLength(128)),
  threadId: ThreadId,
  relativePath: TrimmedNonEmptyString.check(Schema.isMaxLength(1024)),
  slide: Schema.optional(PositiveInt),
  page: Schema.optional(PositiveInt),
  sheet: Schema.optional(TrimmedNonEmptyString.check(Schema.isMaxLength(256))),
  line: Schema.optional(PositiveInt),
  refresh: Schema.optional(Schema.Boolean),
  activate: Schema.optional(Schema.Boolean),
  highlight: Schema.optional(WorkPanelHighlightTarget),
});
export type WorkPanelOpenRequest = typeof WorkPanelOpenRequest.Type;

export const WorkPanelSubscribeInput = Schema.Struct({
  threadId: ThreadId,
});
export type WorkPanelSubscribeInput = typeof WorkPanelSubscribeInput.Type;

export const WorkPanelStreamEvent = Schema.Union([
  Schema.Struct({
    kind: Schema.Literal("synchronized"),
  }),
  Schema.Struct({
    kind: Schema.Literal("work-panel-open"),
    request: WorkPanelOpenRequest,
  }),
  Schema.Struct({
    kind: Schema.Literal("work-panel-state"),
    state: ThreadWorkspaceState,
  }),
  Schema.Struct({
    kind: Schema.Literal("work-panel-renamed"),
    event: WorkPanelRenamedEvent,
  }),
]);
export type WorkPanelStreamEvent = typeof WorkPanelStreamEvent.Type;
