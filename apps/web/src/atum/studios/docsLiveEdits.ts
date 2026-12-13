/**
 * Docs studio handler for broker `live_edit` requests (plan 5.5): bound to path, loaded hash,
 * editor version and selection (`stale_target` on any mismatch, nothing applied); mutations run
 * through `executeLiveRequest` (64-id replay memory) as one engine undo step.
 */
import type {
  DocxEditRequest,
  DocxEditStep,
  DocxProposalInput,
  DocxReadParagraphsRequest,
  DocxTextView,
} from "@betteroffice/docx/yrs";
import type {
  WorkPanelBrokerLiveEditRequest,
  WorkPanelBrokerLiveEditResponse,
} from "@t3tools/contracts";

import * as Schema from "effect/Schema";

import type { ArtifactFileSync } from "../../components/files/artifactFileSync";

export type DocsStudioMode = "editing" | "suggesting" | "viewing";

interface EngineAnswer {
  readonly ok: boolean;
  readonly failure?: { readonly code: string };
}

/** The part of the BetterOffice editor ref the live handler uses. */
export interface DocsLiveEditorApi {
  readonly readParagraphs: (request: DocxReadParagraphsRequest) => Promise<
    | {
        readonly ok: true;
        readonly version: string;
        readonly paragraphs: ReadonlyArray<{
          readonly story: string;
          readonly paraId: string;
          readonly text: string;
          readonly styleId?: string | undefined;
        }>;
      }
    | { readonly ok: false; readonly version: string; readonly failure: { readonly code: string } }
  >;
  readonly findText: (request: {
    text: string;
    within: { kind: "story"; story: string } | { kind: "paragraph"; story: string; paraId: string };
    view: DocxTextView;
    limit?: number;
  }) => Promise<EngineAnswer>;
  readonly validateEdits: (request: DocxEditRequest) => Promise<EngineAnswer>;
  readonly applyEdits: (
    request: DocxEditRequest,
  ) => Promise<
    | { readonly ok: true; readonly version: string; readonly applied: boolean }
    | { readonly ok: false; readonly version: string; readonly failure: { readonly code: string } }
  >;
  readonly proposeChanges: (request: {
    expectVersion: string;
    proposals: readonly DocxProposalInput[];
  }) => Promise<
    | { readonly ok: true; readonly snapshot: unknown }
    | { readonly ok: false; readonly version: string; readonly failure: { readonly code: string } }
  >;
  readonly getParagraphIdentities: () => Promise<{
    readonly sessionId: string;
    readonly paragraphs: ReadonlyArray<{
      readonly session: {
        readonly kind: "session";
        readonly sessionId: string;
        readonly story: string;
        readonly paraId: string;
      } | null;
    }>;
  }>;
  readonly findParagraphs: (
    query: string,
    options?: { caseSensitive?: boolean; limit?: number },
  ) => Promise<ReadonlyArray<{ readonly paraId: string }>>;
  readonly scrollToParagraph: (
    paraId: string,
    options?: { highlight?: { color?: string; durationMs?: number } },
  ) => Promise<boolean>;
}

export type DocsLiveSync = Pick<
  ArtifactFileSync,
  | "hasConflict"
  | "pendingLiveRequestIds"
  | "flush"
  | "baseSha256"
  | "editorVersion"
  | "executeLiveRequest"
  | "recordLiveRequestNotApplied"
  | "lookupLiveRequest"
>;

export interface DocsLiveEditContext {
  readonly api: () => DocsLiveEditorApi | null;
  readonly sync: () => DocsLiveSync | null;
  readonly relativePath: () => string;
  readonly mode: () => DocsStudioMode;
  /** The sending window's current selection label, as reported to the panel. */
  readonly selection: () => string | undefined;
  readonly author: string;
  readonly now?: (() => Date) | undefined;
  /**
   * Wraps an engine mutation so the editor does not count it as the person's own edit (the
   * request already counts it once through `executeLiveRequest`).
   */
  readonly asLiveMutation: <T>(mutation: () => Promise<T>) => Promise<T>;
  /** A mutation landed in place; `undoable` when it is one step `Cmd+Z` can undo. */
  readonly onApplied?:
    | ((event: { readonly operation: string; readonly undoable: boolean }) => void)
    | undefined;
}

const READ_OPERATIONS = new Set(["readParagraphs", "readContent", "findText", "validateEdits"]);
const NAVIGATION_OPERATIONS = new Set(["selectText", "highlight"]);
const MUTATING_OPERATIONS = new Set(["applyEdits", "proposeChanges"]);
/** Bounds a read answer: the agent pages with `paraIds` for longer documents. */
const MAX_READ_PARAGRAPHS = 2_000;
const MAX_PARAGRAPH_CHARS = 4_000;

class LiveRefusal extends Schema.TaggedError<LiveRefusal>()("LiveRefusal", {
  code: Schema.String,
}) {}
const isLiveRefusal = Schema.is(LiveRefusal);

type Payload = Record<string, unknown>;

function asPayload(value: unknown): Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

function stringField(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

function viewOf(payload: Payload): DocxTextView {
  return payload.view === "original" ? "original" : "accepted";
}

function stale(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
  sync: DocsLiveSync | null,
): WorkPanelBrokerLiveEditResponse {
  if (sync !== null && MUTATING_OPERATIONS.has(event.operation)) {
    sync.recordLiveRequestNotApplied(event.requestId);
  }
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "stale_target",
    reason,
    ...(sync === null ? {} : { editorVersion: sync.editorVersion, currentSha256: sync.baseSha256 }),
  };
}

function failed(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
): WorkPanelBrokerLiveEditResponse {
  return { kind: "live_edit", requestId: event.requestId, status: "failed", reason };
}

function applied(
  event: WorkPanelBrokerLiveEditRequest,
  editorVersion: number,
  result: unknown,
): WorkPanelBrokerLiveEditResponse {
  return {
    kind: "live_edit",
    requestId: event.requestId,
    status: "applied",
    editorVersion,
    result: JSON.parse(JSON.stringify(result ?? null)) as never,
  };
}

function suggestionStamp(context: DocsLiveEditContext) {
  return { author: context.author, date: (context.now?.() ?? new Date()).toISOString() };
}

function editSteps(payload: Payload, context: DocsLiveEditContext): DocxEditStep[] {
  const steps = payload.steps;
  if (!Array.isArray(steps) || steps.length === 0) throw new LiveRefusal({ code: "invalid-step" });
  if (context.mode() !== "suggesting") return steps as DocxEditStep[];
  // Suggesting mode: every text step becomes a tracked change for the person to review.
  const suggest = suggestionStamp(context);
  return (steps as DocxEditStep[]).map((step) =>
    step.op === "setContentControlText" || "suggest" in step ? step : { ...step, suggest },
  );
}

async function sessionAnchors(api: DocsLiveEditorApi) {
  const identities = await api.getParagraphIdentities();
  const byParaId = new Map<
    string,
    NonNullable<(typeof identities.paragraphs)[number]["session"]>
  >();
  for (const paragraph of identities.paragraphs) {
    if (paragraph.session !== null) byParaId.set(paragraph.session.paraId, paragraph.session);
  }
  return byParaId;
}

async function proposals(
  api: DocsLiveEditorApi,
  payload: Payload,
  context: DocsLiveEditContext,
  requestId: string,
): Promise<DocxProposalInput[]> {
  const items = payload.proposals ?? payload.changes;
  if (!Array.isArray(items) || items.length === 0) throw new LiveRefusal({ code: "invalid-step" });
  const anchors = await sessionAnchors(api);
  const suggest = suggestionStamp(context);
  return items.map((raw, index) => {
    const item = asPayload(raw);
    const paraId = stringField(item, "paraId");
    const anchor = paraId === undefined ? undefined : anchors.get(paraId);
    if (anchor === undefined) throw new LiveRefusal({ code: "missing-target" });
    const id = stringField(item, "id") ?? `${requestId}:${index}`;
    if (item.op === "insertText") {
      const text = stringField(item, "text");
      if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
      const at = item.at === "start" || item.at === "end" ? item.at : "end";
      return { id, paragraph: anchor, suggest, op: "insertText", at, text };
    }
    const search = typeof item.search === "string" ? item.search : undefined;
    const replaceWith = typeof item.replaceWith === "string" ? item.replaceWith : undefined;
    if (search === undefined || replaceWith === undefined)
      throw new LiveRefusal({ code: "invalid-step" });
    return { id, paragraph: anchor, suggest, op: "replaceText", search, replaceWith };
  });
}

async function readParagraphs(api: DocsLiveEditorApi, payload: Payload) {
  const paraIds = Array.isArray(payload.paraIds)
    ? payload.paraIds.filter((id): id is string => typeof id === "string")
    : undefined;
  const story = stringField(payload, "story");
  const result = await api.readParagraphs({
    view: viewOf(payload),
    ...(story === undefined ? {} : { story }),
    ...(paraIds === undefined ? {} : { paraIds }),
  });
  if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
  return {
    version: result.version,
    truncated: result.paragraphs.length > MAX_READ_PARAGRAPHS,
    paragraphs: result.paragraphs.slice(0, MAX_READ_PARAGRAPHS).map((paragraph) => ({
      story: paragraph.story,
      paraId: paragraph.paraId,
      text: paragraph.text.slice(0, MAX_PARAGRAPH_CHARS),
      ...(paragraph.styleId === undefined ? {} : { styleId: paragraph.styleId }),
    })),
  };
}

async function resolveParagraph(api: DocsLiveEditorApi, payload: Payload): Promise<string> {
  const paraId = stringField(payload, "paraId") ?? stringField(payload, "paragraphId");
  if (paraId !== undefined) return paraId;
  const text = stringField(payload, "text");
  if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
  const [match] = await api.findParagraphs(text, { limit: 1 });
  if (match === undefined) throw new LiveRefusal({ code: "missing-target" });
  return match.paraId;
}

async function runRead(
  api: DocsLiveEditorApi,
  event: WorkPanelBrokerLiveEditRequest,
  context: DocsLiveEditContext,
) {
  const payload = asPayload(event.payload);
  switch (event.operation) {
    case "readParagraphs":
    case "readContent":
      return readParagraphs(api, payload);
    case "findText": {
      const text = stringField(payload, "text");
      if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
      const story = stringField(payload, "story") ?? "body";
      const paraId = stringField(payload, "paraId");
      return api.findText({
        text,
        within:
          paraId === undefined ? { kind: "story", story } : { kind: "paragraph", story, paraId },
        view: viewOf(payload),
        ...(typeof payload.limit === "number" ? { limit: payload.limit } : {}),
      });
    }
    default: {
      const expectVersion = stringField(payload, "expectVersion");
      if (expectVersion === undefined || !Array.isArray(payload.steps))
        throw new LiveRefusal({ code: "invalid-step" });
      return api.validateEdits({
        expectVersion,
        source: "agent",
        steps: editSteps(payload, context),
      });
    }
  }
}

/** Answers one broker `live_edit` request against the open Docs studio. */
export async function answerDocsLiveEdit(
  context: DocsLiveEditContext,
  event: WorkPanelBrokerLiveEditRequest,
): Promise<WorkPanelBrokerLiveEditResponse> {
  const sync = context.sync();
  const api = context.api();
  // Nothing can have been applied in either case, so the request settles as not applied.
  if (sync === null || api === null) return stale(event, "editor_not_ready", null);

  const remembered = sync.lookupLiveRequest(event.requestId);
  if (remembered.found) {
    return remembered.outcome === "applied"
      ? applied(event, remembered.editorVersion, remembered.result)
      : stale(event, "not_applied", null);
  }

  const { operation } = event;
  if (
    !READ_OPERATIONS.has(operation) &&
    !NAVIGATION_OPERATIONS.has(operation) &&
    !MUTATING_OPERATIONS.has(operation)
  ) {
    return stale(event, "unsupported_operation", null);
  }
  // Bound to the file and the exact bytes this editor loaded.
  if (event.relativePath !== context.relativePath()) return stale(event, "path", sync);
  if (event.baseSha256 !== sync.baseSha256) return stale(event, "base", sync);

  const payload = asPayload(event.payload);
  try {
    if (READ_OPERATIONS.has(operation)) {
      const result = await runRead(api, event, context);
      if ("ok" in result && !result.ok)
        throw new LiveRefusal({ code: result.failure?.code ?? "invalid-step" });
      return applied(event, sync.editorVersion, result);
    }
    if (NAVIGATION_OPERATIONS.has(operation)) {
      const paraId = await resolveParagraph(api, payload);
      const shown = await api.scrollToParagraph(
        paraId,
        operation === "highlight" ? { highlight: { durationMs: 1_600 } } : undefined,
      );
      if (!shown) throw new LiveRefusal({ code: "missing-target" });
      return applied(event, sync.editorVersion, { paraId });
    }

    // Recheck after awaiting autosave, manual journal snapshots or proposal anchors.
    const checkTarget = () => {
      if (
        context.sync() !== sync ||
        context.api() !== api ||
        context.relativePath() !== event.relativePath
      )
        throw new LiveRefusal({ code: "path" });
      if (sync.hasConflict || event.baseSha256 !== sync.baseSha256)
        throw new LiveRefusal({ code: "base" });
      if (event.expectedVersion !== sync.editorVersion) throw new LiveRefusal({ code: "version" });
      if (event.selection !== undefined && event.selection !== context.selection())
        throw new LiveRefusal({ code: "selection" });
      if (context.mode() === "viewing" && operation === "applyEdits")
        throw new LiveRefusal({ code: "viewing" });
    };
    checkTarget();
    // ProjectWriteFileInput accepts at most 64 live ids. Drain this batch before
    // accepting any more, even if a steady stream of edits keeps resetting autosave.
    if (sync.pendingLiveRequestIds.length >= 64) {
      if ((await sync.flush()).status !== "clean") throw new LiveRefusal({ code: "save_pending" });
      checkTarget();
    }
    const expectVersion = stringField(payload, "expectVersion");
    if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });

    const outcome = await sync.executeLiveRequest(event.requestId, () =>
      context.asLiveMutation(async () => {
        if (operation === "applyEdits") {
          checkTarget();
          const result = await api.applyEdits({
            expectVersion,
            source: "agent",
            history: "separate",
            steps: editSteps(payload, context),
          });
          if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
          return { version: result.version, applied: result.applied };
        }
        const changes = await proposals(api, payload, context, event.requestId);
        checkTarget();
        const result = await api.proposeChanges({ expectVersion, proposals: changes });
        if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
        return { snapshot: result.snapshot };
      }),
    );
    context.onApplied?.({
      operation,
      undoable:
        operation === "applyEdits" &&
        "applied" in outcome.result &&
        outcome.result.applied &&
        context.mode() === "editing",
    });
    return applied(event, outcome.editorVersion, outcome.result);
  } catch (error) {
    if (isLiveRefusal(error)) {
      // `stale-version` is the engine's own refusal of a changed document.
      return stale(event, error.code === "stale-version" ? "version" : error.code, sync);
    }
    const reason = error instanceof Error ? error.message.slice(0, 200) : "failed";
    if (!MUTATING_OPERATIONS.has(operation)) return stale(event, reason, null);
    // A worker failure is ambiguous. Never offer "not_applied" as reconciliation proof.
    return failed(event, reason);
  }
}
