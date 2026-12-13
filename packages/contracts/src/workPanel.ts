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
  baseSha256: Schema.optionalKey(TrimmedNonEmptyString),
  documentTitle: Schema.optionalKey(TrimmedNonEmptyString),
});
export type WorkFileViewState = typeof WorkFileViewState.Type;

export const WorkUserEditEntry = Schema.Struct({
  seq: NonNegativeInt,
  path: TrimmedNonEmptyString,
  at: IsoDateTime,
  summary: Schema.Json,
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
  }),
  Schema.Struct({
    revision: NonNegativeInt,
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
