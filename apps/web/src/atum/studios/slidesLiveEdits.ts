/**
 * Slides studio `live_edit` handler (plan 5.5, 6.3): bound to path, hash, editor version, engine
 * `expectVersion` and selection (`stale_target`, nothing applied, on any mismatch). A mutation is
 * one `history: "separate"` batch one `Cmd+Z` undoes; slide and shape creation is `unsupported`.
 */
import type {
  PptxEditRequest,
  PptxEditResult,
  PptxEditStep,
  PptxFindRequest,
  PptxFindResult,
  PptxReadRequest,
  PptxReadResult,
  PptxValidationResult,
} from "@betteroffice/pptx";
import type {
  WorkPanelBrokerLiveEditRequest,
  WorkPanelBrokerLiveEditResponse,
} from "@t3tools/contracts";

import * as Schema from "effect/Schema";

import type { ArtifactFileSync } from "../../components/files/artifactFileSync";

type ProposalEdit = Record<string, unknown> & { readonly type: string };

/** The part of the BetterOffice async editor API (and its document access) the handler uses. */
export interface SlidesLiveEditorApi {
  readonly version: () => Promise<string>;
  readonly readContent: (request?: PptxReadRequest) => Promise<PptxReadResult>;
  readonly findText: (request: PptxFindRequest) => Promise<PptxFindResult>;
  readonly validateEdits: (request: PptxEditRequest) => Promise<PptxValidationResult>;
  readonly applyEdits: (request: PptxEditRequest) => Promise<PptxEditResult>;
  /** Stages a proposal for review; absent when the engine has no proposals. */
  readonly propose?:
    | ((
        agentId: string,
        note: string | null,
        edits: ReadonlyArray<ProposalEdit>,
      ) => Promise<{ readonly id: string; readonly changes: ReadonlyArray<unknown> }>)
    | undefined;
}

export type SlidesLiveSync = Pick<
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

export interface SlidesSelectedTarget {
  readonly slideId: string;
  /** 1-based. */
  readonly slide: number;
  readonly shapeId?: string | undefined;
}

export interface SlidesNavigationTarget {
  readonly slideId: string;
  readonly shapeId?: string | undefined;
  readonly highlight: boolean;
}

export interface SlidesLiveEditContext {
  readonly api: () => SlidesLiveEditorApi | null;
  readonly sync: () => SlidesLiveSync | null;
  readonly relativePath: () => string;
  /** Read-only (Viewing): mutations refuse with `viewing`. */
  readonly readOnly: () => boolean;
  /** The sending window's current selection label, as reported to the panel. */
  readonly selection: () => string | undefined;
  /** The current slide and selected shape, for targets an agent leaves out. */
  readonly selectedTarget: () => SlidesSelectedTarget | undefined;
  /** Shows a slide (and selects, for `highlight` flashes, a shape); false when it cannot. */
  readonly navigate: (target: SlidesNavigationTarget) => Promise<boolean>;
  readonly assistantId: string;
  /** Wraps an engine mutation so the editor does not count it as the person's own edit. */
  readonly asLiveMutation: <T>(mutation: () => Promise<T>) => Promise<T>;
  readonly onApplied?:
    | ((event: { readonly operation: string; readonly undoable: boolean }) => void)
    | undefined;
  readonly onProposed?:
    | ((proposal: {
        readonly id: string;
        readonly requestId: string;
        readonly slide: number;
        readonly count: number;
      }) => void)
    | undefined;
}

const READ_OPERATIONS = new Set(["readSlides", "readContent", "findText", "validateEdits"]);
const RENDER_OPERATIONS = new Set(["renderPng"]);
const NAVIGATION_OPERATIONS = new Set(["goToSlide", "selectShape", "highlight"]);
const MUTATING_OPERATIONS = new Set(["applyEdits", "proposeChanges"]);
const TEXT_OPS = new Set([
  "insertText",
  "replaceText",
  "deleteText",
  "formatText",
  "setParagraphAlignment",
]);
const SHAPE_OPS = new Set(["setShapeRect", "setShapeAdjust", "setShapeFill", "setShapeStroke"]);
const SLIDE_OPS = new Set(["setSlideNotes", "setSlideBackground"]);
/** Creating, removing or reordering slides and shapes: proposals or the file-backed tools. */
const STRUCTURAL_OPS = new Set([
  "insertSlide",
  "createSlide",
  "removeSlide",
  "addSlide",
  "deleteSlide",
  "duplicateSlide",
  "moveSlide",
  "addTextBox",
  "addShape",
  "createShape",
  "insertShape",
  "deleteShape",
  "addPicture",
  "removeShape",
  "reorderShape",
  "insertTableRow",
  "deleteTableRow",
  "insertTableColumn",
  "deleteTableColumn",
  "setSlideLayout",
]);
/** Bounds a read answer: the agent asks for specific slides in a larger deck. */
export const SLIDES_MAX_READ_SLIDES = 20;
const MAX_READ_SHAPES = 400;
const MAX_TEXT = 4_000;
const MAX_PROPOSAL_EDITS = 200;

class LiveRefusal extends Schema.TaggedError<LiveRefusal>()("LiveRefusal", {
  code: Schema.String,
}) {}
const isLiveRefusal = Schema.is(LiveRefusal);

type Payload = Record<string, unknown>;
type ReadOk = Extract<PptxReadResult, { ok: true }>;
type ReadSlide = ReadOk["slides"][number];
type ReadShape = ReadSlide["shapes"][number];
type ReadStory = ReadOk["stories"][number];

function asPayload(value: unknown): Payload {
  return typeof value === "object" && value !== null && !Array.isArray(value)
    ? (value as Payload)
    : {};
}

function stringField(payload: Payload, key: string): string | undefined {
  const value = payload[key];
  return typeof value === "string" && value.length > 0 ? value : undefined;
}

// A malformed explicit target must never turn into "use the selection" or "replace everything".
function targetField(payload: Payload, key: string): string | undefined {
  const value = stringField(payload, key);
  if (payload[key] !== undefined && value === undefined)
    throw new LiveRefusal({ code: "invalid-step" });
  return value;
}

function stale(
  event: WorkPanelBrokerLiveEditRequest,
  reason: string,
  sync: SlidesLiveSync | null,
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

async function readDeck(api: SlidesLiveEditorApi): Promise<ReadOk> {
  const result = await api.readContent();
  if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
  return result;
}

function flatShapes(shapes: ReadonlyArray<ReadShape>): ReadShape[] {
  return shapes.flatMap((shape) => [shape, ...flatShapes(shape.children)]);
}

/** The slide a payload names (`slide` 1-based, or `slideId`), else the person's current slide. */
function resolveSlide(
  deck: ReadOk,
  payload: Payload,
  context: SlidesLiveEditContext,
): { readonly slide: ReadSlide; readonly number: number } {
  const slideId = targetField(payload, "slideId");
  const number = payload.slide;
  let index = -1;
  if (slideId !== undefined) index = deck.slides.findIndex((slide) => slide.id === slideId);
  else if (typeof number === "number" && Number.isInteger(number)) index = number - 1;
  else if (payload.slide !== undefined) throw new LiveRefusal({ code: "invalid-step" });
  else {
    const selected = context.selectedTarget();
    index =
      selected === undefined ? 0 : deck.slides.findIndex((slide) => slide.id === selected.slideId);
  }
  const slide = deck.slides[index];
  if (slide === undefined || (number !== undefined && number !== index + 1))
    throw new LiveRefusal({ code: "missing-target" });
  return { slide, number: index + 1 };
}

/** The shape a payload names (`shapeId` or `shape` name), else the person's selected shape. */
function resolveShape(
  deck: ReadOk,
  payload: Payload,
  context: SlidesLiveEditContext,
): { readonly slide: ReadSlide; readonly number: number; readonly shape: ReadShape } {
  const selected = context.selectedTarget();
  const explicitId = targetField(payload, "shapeId");
  const name = targetField(payload, "shape");
  const shapeId = explicitId ?? (name === undefined ? selected?.shapeId : undefined);
  if (shapeId === undefined && name === undefined)
    throw new LiveRefusal({ code: "missing-target" });
  const owner = deck.slides.findIndex((slide) =>
    flatShapes(slide.shapes).some((shape) => shape.id === shapeId),
  );
  const { slide, number } =
    payload.slide === undefined && payload.slideId === undefined && owner >= 0
      ? { slide: deck.slides[owner]!, number: owner + 1 }
      : resolveSlide(deck, payload, context);
  const shapes = flatShapes(slide.shapes);
  const matches = shapes.filter(
    (candidate) =>
      (shapeId === undefined || candidate.id === shapeId) &&
      (name === undefined || candidate.name === name),
  );
  if (matches.length > 1) throw new LiveRefusal({ code: "ambiguous-target" });
  const shape = matches[0];
  if (shape === undefined) throw new LiveRefusal({ code: "missing-target" });
  return { slide, number, shape };
}

function storyOf(deck: ReadOk, shape: ReadShape, payload: Payload): ReadStory {
  const storyId = targetField(payload, "storyId");
  const stories = deck.stories.filter((story) => story.shapeId === shape.id);
  if (storyId === undefined && stories.length > 1)
    throw new LiveRefusal({ code: "ambiguous-target" });
  const story =
    storyId === undefined ? stories[0] : stories.find((candidate) => candidate.storyId === storyId);
  if (story === undefined) throw new LiveRefusal({ code: "missing-target" });
  return story;
}

interface TextSpan {
  readonly slideId: string;
  readonly shapeId: string;
  readonly storyId: string;
  readonly start: number;
  readonly end: number;
}

/**
 * The text a step addresses: `find` (an exact, unique match), `paragraph` (0-based), or the
 * whole story. `wholeStoryOk` is false for steps that must stay inside one paragraph.
 */
function textSpan(story: ReadStory, payload: Payload, wholeStoryOk: boolean): TextSpan {
  const base = { slideId: story.slideId, shapeId: story.shapeId, storyId: story.storyId };
  const find = targetField(payload, "find");
  if (find !== undefined) {
    const start = story.text.indexOf(find);
    if (start < 0) throw new LiveRefusal({ code: "missing-target" });
    if (story.text.indexOf(find, start + 1) >= 0)
      throw new LiveRefusal({ code: "ambiguous-target" });
    return { ...base, start, end: start + find.length };
  }
  if (payload.paragraph !== undefined) {
    const paragraph =
      typeof payload.paragraph === "number" ? story.paragraphs[payload.paragraph] : undefined;
    if (paragraph === undefined) throw new LiveRefusal({ code: "missing-target" });
    return { ...base, start: paragraph.start, end: paragraph.end };
  }
  if (!wholeStoryOk && story.paragraphs.length > 1)
    throw new LiveRefusal({ code: "ambiguous-target" });
  const first = story.paragraphs[0];
  const last = story.paragraphs.at(-1);
  return { ...base, start: first?.start ?? 0, end: last?.end ?? story.text.length };
}

/** Engine steps from an agent's payload: friendly targets, or the engine's own `target`. */
function editSteps(deck: ReadOk, payload: Payload, context: SlidesLiveEditContext): PptxEditStep[] {
  const steps = payload.steps;
  if (!Array.isArray(steps) || steps.length === 0) throw new LiveRefusal({ code: "invalid-step" });
  return steps.map((raw) => {
    const step = asPayload(raw);
    const op = stringField(step, "op");
    if (op !== undefined && STRUCTURAL_OPS.has(op)) throw new LiveRefusal({ code: "unsupported" });
    if (op === undefined || !(TEXT_OPS.has(op) || SHAPE_OPS.has(op) || SLIDE_OPS.has(op)))
      throw new LiveRefusal({ code: "invalid-step" });
    const {
      slide: _slide,
      slideId: _slideId,
      shapeId: _shapeId,
      shape: _shape,
      storyId: _storyId,
      find: _find,
      paragraph: _paragraph,
      target: native,
      ...rest
    } = step;
    if (native !== undefined) {
      if (typeof native !== "object" || native === null || Array.isArray(native))
        throw new LiveRefusal({ code: "invalid-step" });
      return { ...rest, op, target: native } as unknown as PptxEditStep;
    }
    if (SLIDE_OPS.has(op)) {
      const { slide } = resolveSlide(deck, step, context);
      return { ...rest, op, target: { slideId: slide.id } } as unknown as PptxEditStep;
    }
    const { slide, shape } = resolveShape(deck, step, context);
    if (SHAPE_OPS.has(op)) {
      return {
        ...rest,
        op,
        target: { slideId: slide.id, shapeId: shape.id },
      } as unknown as PptxEditStep;
    }
    const span = textSpan(
      storyOf(deck, shape, step),
      step,
      op === "formatText" || op === "setParagraphAlignment",
    );
    return { ...rest, op, target: { kind: "range", ...span } } as unknown as PptxEditStep;
  });
}

/** Proposal edits: the engine's own (with ids), or friendly ones resolved like edit steps. */
function proposalEdits(
  deck: ReadOk,
  payload: Payload,
  context: SlidesLiveEditContext,
): { readonly edits: ProposalEdit[]; readonly slide: number } {
  const items = payload.edits ?? payload.steps;
  if (!Array.isArray(items) || items.length === 0 || items.length > MAX_PROPOSAL_EDITS)
    throw new LiveRefusal({ code: "invalid-step" });
  let slideNumber: number | undefined;
  const noteSlide = (slideId: string | undefined) => {
    if (slideNumber !== undefined || slideId === undefined) return;
    const index = deck.slides.findIndex((slide) => slide.id === slideId);
    if (index >= 0) slideNumber = index + 1;
  };
  const edits = items.map((raw): ProposalEdit => {
    const item = asPayload(raw);
    const type = stringField(item, "type") ?? stringField(item, "op");
    if (type === undefined || item.target !== undefined)
      throw new LiveRefusal({ code: "invalid-step" });
    const textEdit =
      type === "replaceText" || type === "formatText" || type === "setParagraphAlignment";
    if ((type === "replaceText" || type === "setSlideNotes") && typeof item.text !== "string")
      throw new LiveRefusal({ code: "invalid-step" });
    if (
      textEdit &&
      (item.start !== undefined || item.end !== undefined) &&
      (typeof item.storyId !== "string" ||
        !Number.isInteger(item.start) ||
        !Number.isInteger(item.end))
    )
      throw new LiveRefusal({ code: "invalid-step" });
    const native = textEdit
      ? item.start !== undefined
      : type === "setStoryParagraphs" ||
        item.afterSlideId !== undefined ||
        (typeof item.slideId === "string" &&
          typeof item.shape !== "string" &&
          (!SHAPE_OPS.has(type) || typeof item.shapeId === "string"));
    const { op: _op, ...withoutOp } = item;
    if (native) {
      noteSlide(
        typeof item.slideId === "string"
          ? item.slideId
          : deck.stories.find((story) => story.storyId === item.storyId)?.slideId,
      );
      return { ...withoutOp, type };
    }
    if (type === "setSlideNotes") {
      const { slide } = resolveSlide(deck, item, context);
      noteSlide(slide.id);
      return { type, slideId: slide.id, text: String(item.text ?? "") };
    }
    const { slide, shape } = resolveShape(deck, item, context);
    noteSlide(slide.id);
    switch (type) {
      case "replaceText":
      case "setParagraphAlignment":
      case "formatText": {
        const span = textSpan(storyOf(deck, shape, item), item, true);
        const range = { type, storyId: span.storyId, start: span.start, end: span.end };
        if (type === "setParagraphAlignment") return { ...range, alignment: item.alignment };
        return type === "replaceText"
          ? { ...range, text: item.text }
          : { ...range, patch: asPayload(item.patch) };
      }
      case "setShapeRect":
      case "setShapeAdjust":
      case "setShapeFill":
      case "setShapeStroke":
      case "removeShape": {
        const {
          slide: _slide,
          shape: _shape,
          shapeId: _shapeId,
          find: _find,
          paragraph: _paragraph,
          ...fields
        } = withoutOp;
        return { ...fields, type, slideId: slide.id, shapeId: shape.id };
      }
      default:
        throw new LiveRefusal({ code: "invalid-step" });
    }
  });
  return { edits, slide: slideNumber ?? context.selectedTarget()?.slide ?? 1 };
}

function clipText(text: string): string {
  return text.length > MAX_TEXT ? `${text.slice(0, MAX_TEXT - 1)}…` : text;
}

/** A bounded read: slides, their shapes and text, notes, and the version to edit against. */
function readSlides(deck: ReadOk, payload: Payload, context: SlidesLiveEditContext) {
  const requested = Array.isArray(payload.slides) ? payload.slides : undefined;
  let indexes: number[];
  if (requested !== undefined) {
    indexes = requested.map((value) => {
      const index =
        typeof value === "number"
          ? value - 1
          : deck.slides.findIndex((slide) => slide.id === value);
      if (deck.slides[index] === undefined) throw new LiveRefusal({ code: "missing-target" });
      return index;
    });
  } else if (payload.slide !== undefined || payload.slideId !== undefined) {
    indexes = [resolveSlide(deck, payload, context).number - 1];
  } else if (deck.slides.length <= SLIDES_MAX_READ_SLIDES) {
    indexes = deck.slides.map((_slide, index) => index);
  } else {
    const current = context.selectedTarget()?.slide ?? 1;
    indexes = [current - 1];
  }
  const truncated =
    indexes.length > SLIDES_MAX_READ_SLIDES ||
    (requested === undefined && indexes.length < deck.slides.length);
  let shapesLeft = MAX_READ_SHAPES;
  const selected = context.selectedTarget();
  return {
    version: deck.version,
    slideCount: deck.slides.length,
    ...(context.selection() === undefined ? {} : { selection: context.selection() }),
    ...(selected === undefined
      ? {}
      : {
          selected: {
            slide: selected.slide,
            slideId: selected.slideId,
            ...(selected.shapeId === undefined ? {} : { shapeId: selected.shapeId }),
          },
        }),
    truncated,
    slides: indexes.slice(0, SLIDES_MAX_READ_SLIDES).map((index) => {
      const slide = deck.slides[index]!;
      const shapes = flatShapes(slide.shapes).slice(0, Math.max(0, shapesLeft));
      shapesLeft -= shapes.length;
      return {
        slide: index + 1,
        slideId: slide.id,
        ...(slide.title ? { title: slide.title } : {}),
        notes: clipText(slide.notes ?? ""),
        shapes: shapes.map((shape) => ({
          shapeId: shape.id,
          name: shape.name,
          kind: shape.kind,
          rect: { x: shape.x, y: shape.y, width: shape.width, height: shape.height },
          ...(shape.resolvedFillColor === null ? {} : { fill: shape.resolvedFillColor }),
          ...(shape.resolvedOutlineColor === null ? {} : { outline: shape.resolvedOutlineColor }),
          stories: deck.stories
            .filter((story) => story.shapeId === shape.id)
            .map((story) => ({
              storyId: story.storyId,
              text: clipText(story.text),
              paragraphs: story.paragraphs.length,
            })),
        })),
      };
    }),
  };
}

async function runRead(
  api: SlidesLiveEditorApi,
  event: WorkPanelBrokerLiveEditRequest,
  context: SlidesLiveEditContext,
) {
  const payload = asPayload(event.payload);
  const deck = await readDeck(api);
  switch (event.operation) {
    case "readSlides":
    case "readContent":
      return readSlides(deck, payload, context);
    case "findText": {
      const text = stringField(payload, "text");
      if (text === undefined) throw new LiveRefusal({ code: "invalid-step" });
      const within =
        payload.shapeId !== undefined || payload.shape !== undefined
          ? (() => {
              const { slide, shape } = resolveShape(deck, payload, context);
              return { slideId: slide.id, shapeId: shape.id };
            })()
          : payload.slide !== undefined || payload.slideId !== undefined
            ? { slideId: resolveSlide(deck, payload, context).slide.id }
            : undefined;
      const result = await api.findText({
        text,
        ...(within === undefined ? {} : { within }),
        limit: Math.min(typeof payload.limit === "number" ? payload.limit : 100, 1_000),
      });
      if (!result.ok) return result;
      return {
        version: result.version,
        truncated: result.truncated,
        matches: result.matches.map((match) => ({
          slide: deck.slides.findIndex((slide) => slide.id === match.range.slideId) + 1,
          ...match.range,
          text: match.text,
        })),
      };
    }
    default: {
      const expectVersion = stringField(payload, "expectVersion");
      if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });
      return api.validateEdits({
        expectVersion,
        source: "agent",
        steps: editSteps(deck, payload, context),
      });
    }
  }
}

/** Answers one broker `live_edit` request against the open Slides studio. */
export async function answerSlidesLiveEdit(
  context: SlidesLiveEditContext,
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
    !RENDER_OPERATIONS.has(operation) &&
    !NAVIGATION_OPERATIONS.has(operation) &&
    !MUTATING_OPERATIONS.has(operation)
  ) {
    return stale(event, "unsupported_operation", null);
  }
  // Bound to the file and the exact bytes this editor loaded.
  if (event.relativePath !== context.relativePath()) return stale(event, "path", sync);
  if (event.baseSha256 !== sync.baseSha256) return stale(event, "base", sync);
  if (event.expectedVersion !== sync.editorVersion) return stale(event, "version", sync);
  if (event.selection !== undefined && event.selection !== context.selection())
    return stale(event, "selection", sync);
  // The 0.6.1 editor has no slide-image export on its API: the file-backed render tools do it.
  if (RENDER_OPERATIONS.has(operation)) return stale(event, "unsupported", null);

  const payload = asPayload(event.payload);
  try {
    if (READ_OPERATIONS.has(operation)) {
      const result = await runRead(api, event, context);
      if ("ok" in result && result.ok === false)
        throw new LiveRefusal({ code: result.failure?.code ?? "invalid-step" });
      return applied(event, sync.editorVersion, result);
    }
    if (NAVIGATION_OPERATIONS.has(operation)) {
      const deck = await readDeck(api);
      let target: { slide: ReadSlide; number: number; shape?: ReadShape };
      if (operation === "goToSlide") {
        target = resolveSlide(deck, payload, context);
      } else if (
        operation === "highlight" &&
        payload.shapeId === undefined &&
        payload.shape === undefined &&
        stringField(payload, "text") !== undefined
      ) {
        const { slide } = resolveSlide(deck, payload, context);
        const found = await api.findText({
          text: stringField(payload, "text")!,
          within: { slideId: slide.id },
          limit: 1,
        });
        const match = found.ok ? found.matches[0] : undefined;
        if (match === undefined) throw new LiveRefusal({ code: "missing-target" });
        target = resolveShape(deck, { shapeId: match.range.shapeId }, context);
      } else if (
        operation === "highlight" &&
        payload.shapeId === undefined &&
        payload.shape === undefined
      ) {
        target = resolveSlide(deck, payload, context);
      } else {
        target = resolveShape(deck, payload, context);
      }
      const shown = await context.navigate({
        slideId: target.slide.id,
        shapeId: target.shape?.id,
        highlight: operation === "highlight",
      });
      if (!shown) throw new LiveRefusal({ code: "missing-target" });
      return applied(event, sync.editorVersion, {
        slide: target.number,
        slideId: target.slide.id,
        ...(target.shape === undefined
          ? {}
          : { shapeId: target.shape.id, name: target.shape.name }),
      });
    }

    // Recheck after every await: autosave, reads or the person may have moved on.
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
      if (context.readOnly() && operation === "applyEdits")
        throw new LiveRefusal({ code: "viewing" });
    };
    checkTarget();
    // ProjectWriteFileInput accepts at most 64 live ids: drain this batch before taking more.
    if (sync.pendingLiveRequestIds.length >= 64) {
      if ((await sync.flush()).status !== "clean") throw new LiveRefusal({ code: "save_pending" });
      checkTarget();
    }
    const expectVersion = stringField(payload, "expectVersion");
    if (operation === "proposeChanges" && api.propose === undefined)
      throw new LiveRefusal({ code: "unsupported" });
    if (expectVersion === undefined) throw new LiveRefusal({ code: "invalid-step" });

    // Resolve the agent's targets before the transaction; a refusal here applies nothing.
    const deck = await readDeck(api);
    if (deck.version !== expectVersion) throw new LiveRefusal({ code: "stale-version" });
    const steps = operation === "applyEdits" ? editSteps(deck, payload, context) : null;
    const proposal = operation === "proposeChanges" ? proposalEdits(deck, payload, context) : null;
    checkTarget();

    const outcome = await sync.executeLiveRequest(
      event.requestId,
      () =>
        context.asLiveMutation(async () => {
          checkTarget();
          if (steps !== null) {
            const result = await api.applyEdits({
              expectVersion,
              source: "agent",
              history: "separate",
              steps,
            });
            if (!result.ok) throw new LiveRefusal({ code: result.failure.code });
            return {
              version: result.version,
              applied: result.applied,
              changedSlides: result.changedSlides,
              changedStories: result.changedStories,
            };
          }
          // Proposals take no engine version; bind them to the one the agent read.
          if ((await api.version()) !== expectVersion)
            throw new LiveRefusal({ code: "stale-version" });
          checkTarget();
          const staged = await api.propose!(
            context.assistantId,
            stringField(payload, "note") ?? null,
            proposal!.edits,
          );
          return {
            proposalId: staged.id,
            slide: proposal!.slide,
            changes: staged.changes.length,
            applied: false,
          };
        }),
      operation === "proposeChanges" ? "staged" : "applied",
    );
    const result = outcome.result as { applied?: boolean; proposalId?: string; slide?: number };
    if (result.proposalId !== undefined && !outcome.deduplicated) {
      context.onProposed?.({
        id: result.proposalId,
        requestId: event.requestId,
        slide: result.slide ?? 1,
        count: proposal?.edits.length ?? 0,
      });
    }
    context.onApplied?.({
      operation,
      undoable: operation === "applyEdits" && result.applied === true,
    });
    return applied(event, outcome.editorVersion, outcome.result);
  } catch (error) {
    if (isLiveRefusal(error)) {
      // `stale-version` is the engine's own refusal of a changed deck.
      const reason =
        error.code === "stale-version"
          ? "version"
          : error.code === "read-only"
            ? "viewing"
            : error.code;
      return stale(event, reason, sync);
    }
    const reason = error instanceof Error ? error.message.slice(0, 200) : "failed";
    if (!MUTATING_OPERATIONS.has(operation)) return stale(event, reason, null);
    // A worker failure is ambiguous. Never offer "not_applied" as reconciliation proof.
    return failed(event, reason);
  }
}
