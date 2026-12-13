import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import type { PptxEditRequest, PptxEditStep } from "@betteroffice/pptx";
import { afterEach, describe, expect, it } from "vite-plus/test";

import { ArtifactFileSync } from "../../components/files/artifactFileSync";
import { isEditableWorkPptx, filePreviewRenderer } from "../seams";
import { workEditableOfficePath } from "../../components/files/filePreviewMode";
import {
  slidesJournalEntries,
  slidesOpaqueEntry,
  slidesOutline,
  slidesSelectionLabel,
  SLIDES_JOURNAL_MAX_ENTRIES,
  type SlidesOutline,
  type SlidesOutlineShape,
} from "./slidesJournal.logic";
import {
  answerSlidesLiveEdit,
  SLIDES_MAX_READ_SLIDES,
  type SlidesLiveEditContext,
  type SlidesLiveEditorApi,
  type SlidesSelectedTarget,
} from "./slidesLiveEdits";
import {
  hasWorkSlidesStudioRefused,
  isWorkSlidesCanvasEditingEnabled,
  isWorkSlidesStudioEnabled,
  recordWorkSlidesStudioFallback,
  resetWorkSlidesStudioFallbacksForTests,
  setWorkSlidesCanvasEditingForTests,
  setWorkSlidesStudioFlagForTests,
  workSlidesStudioFallbackCount,
} from "./workSlidesStudioFlag";

const BASE = "c".repeat(64);
const PATH = "Kế hoạch.pptx";

function shape(overrides: Partial<SlidesOutlineShape> & { shapeId: string }): SlidesOutlineShape {
  return {
    key: overrides.shapeId,
    name: "Tiêu đề",
    x: 0,
    y: 0,
    width: 100,
    height: 50,
    text: "Kế hoạch",
    style: { bold: "", font: "Calibri" },
    fill: "null",
    outline: "null",
    ...overrides,
  };
}

const BEFORE: SlidesOutline = [
  {
    slideId: "s1",
    key: "s1",
    notes: "",
    shapes: [shape({ shapeId: "a" }), shape({ shapeId: "b", name: "Hộp", text: "東京" })],
  },
  { slideId: "s2", key: "s2", notes: "Ghi chú", shapes: [shape({ shapeId: "c", name: "Thân" })] },
  { slideId: "s3", key: "s3", notes: "", shapes: [] },
];

describe("Slides journal (plan 5.2)", () => {
  it("types text, notes, formatting, fills and outlines per shape, never assistant inputs", () => {
    const after: SlidesOutline = [
      {
        slideId: "s1",
        key: "s1",
        notes: "",
        shapes: [
          shape({ shapeId: "a", text: "Kế hoạch mới", style: { bold: "true", font: "Calibri" } }),
          shape({ shapeId: "b", name: "Hộp", text: "東京", fill: '{"rgb":"FF0000"}' }),
        ],
      },
      {
        slideId: "s2",
        key: "s2",
        notes: "Ghi chú mới",
        shapes: [shape({ shapeId: "c", name: "Thân" })],
      },
      { slideId: "s3", key: "s3", notes: "", shapes: [] },
    ];
    const entries = slidesJournalEntries({ path: PATH, before: BEFORE, after });
    expect(entries.map((entry) => entry.summary)).toEqual([
      {
        kind: "text",
        path: PATH,
        anchor: "Slide 1 › Tiêu đề (a)",
        diff: "- Kế hoạch\n+ Kế hoạch mới",
      },
      // Bold was added while the text changed: a value it had (none) is not gone, so it is typing.
      { kind: "format", target: "Slide 1 › Hộp (b)", properties: ["fill"] },
      {
        kind: "text",
        path: PATH,
        anchor: "Slide 2 › Speaker notes",
        diff: "- Ghi chú\n+ Ghi chú mới",
      },
    ]);
    expect(entries.every((entry) => entry.path === PATH)).toBe(true);
  });

  it("reports formatting on unchanged text, and a lost style value even while typing", () => {
    const bolded = slidesJournalEntries({
      path: PATH,
      before: BEFORE,
      after: [
        {
          ...BEFORE[0]!,
          shapes: [
            shape({ shapeId: "a", style: { bold: "true", font: "Calibri" } }),
            BEFORE[0]!.shapes[1]!,
          ],
        },
        BEFORE[1]!,
        BEFORE[2]!,
      ],
    });
    expect(bolded.map((entry) => entry.summary)).toEqual([
      { kind: "format", target: "Slide 1 › Tiêu đề (a)", properties: ["bold"] },
    ]);
    const refonted = slidesJournalEntries({
      path: PATH,
      before: BEFORE,
      after: [
        {
          ...BEFORE[0]!,
          shapes: [
            shape({ shapeId: "a", text: "Mới", style: { bold: "", font: "Arial" } }),
            BEFORE[0]!.shapes[1]!,
          ],
        },
        BEFORE[1]!,
        BEFORE[2]!,
      ],
    });
    expect(refonted.map((entry) => entry.summary.kind)).toEqual(["text", "format"]);
  });

  it("records moved and resized shapes, added and removed shapes and slides, and reorders", () => {
    const after: SlidesOutline = [
      BEFORE[1]!,
      {
        slideId: "s1",
        key: "s1",
        notes: "",
        shapes: [
          shape({ shapeId: "a", x: 127_000, y: 0 }),
          shape({ shapeId: "d", name: "Hộp mới", text: "" }),
        ],
      },
      { slideId: "s4", key: "s4", notes: "", shapes: [] },
    ];
    const resized = slidesJournalEntries({
      path: PATH,
      before: [BEFORE[1]!],
      after: [{ ...BEFORE[1]!, shapes: [shape({ shapeId: "c", name: "Thân", width: 254_000 })] }],
    });
    expect(resized.map((entry) => entry.summary)).toEqual([
      {
        kind: "layout",
        target: "Slide 1 › Thân (c)",
        action: "resize",
        from: "0,0 0×0 pt",
        to: "0,0 20×0 pt",
      },
    ]);
    const summaries = slidesJournalEntries({ path: PATH, before: BEFORE, after }).map(
      (entry) => entry.summary,
    );
    expect(summaries).toEqual([
      { kind: "layout", target: "Slide 3", action: "insert" },
      { kind: "layout", target: "Slide 3", action: "delete" },
      { kind: "layout", target: "Slide 1", action: "reorder", from: "Slide 2", to: "Slide 1" },
      { kind: "layout", target: "Slide 2", action: "reorder", from: "Slide 1", to: "Slide 2" },
      {
        kind: "layout",
        target: "Slide 2 › Tiêu đề (a)",
        action: "move",
        from: "0,0 0×0 pt",
        to: "10,0 0×0 pt",
      },
      { kind: "layout", target: "Slide 2 › Hộp mới (d)", action: "insert" },
      { kind: "layout", target: "Slide 2 › Hộp (b)", action: "delete" },
    ]);
  });

  it("folds a very long save into one line, and falls back to an opaque entry", () => {
    const many: SlidesOutline = Array.from({ length: 40 }, (_, index) => ({
      slideId: `n${index}`,
      key: `n${index}`,
      notes: "",
      shapes: [],
    }));
    const entries = slidesJournalEntries({ path: PATH, before: [], after: many });
    expect(entries).toHaveLength(SLIDES_JOURNAL_MAX_ENTRIES + 1);
    expect(entries.at(-1)!.summary).toEqual({
      kind: "opaque",
      path: PATH,
      note: "16 more changes on the slides",
    });
    expect(slidesOpaqueEntry(PATH, "2026-12-14T00:00:00Z")).toEqual({
      path: PATH,
      at: "2026-12-14T00:00:00Z",
      summary: { kind: "opaque", path: PATH, note: "changed, details unavailable" },
    });
  });

  it("builds the outline from engine snapshots, keyed by file ids, with group children", () => {
    const run = (text: string, style: Record<string, unknown>) => ({ text, style });
    const outline = slidesOutline([
      {
        id: "slide:0:256",
        notes: "Ghi chú",
        shapes: [
          {
            id: "slide:0:256:shape:0",
            sourceId: 7,
            name: "Nhóm",
            x: 1,
            y: 2,
            width: 3,
            height: 4,
            fill: null,
            outline: null,
            textStories: [],
            children: [
              {
                id: "slide:0:256:shape:1",
                sourceId: 8,
                name: "Tiêu đề",
                x: 0,
                y: 0,
                width: 10,
                height: 10,
                fill: { type: "solid" },
                outline: null,
                textStories: [
                  {
                    paragraphs: [
                      {
                        alignment: "ctr",
                        bulletJson: null,
                        runs: [run("Kế ", { bold: true }), run("hoạch", { bold: null })],
                      },
                      {
                        alignment: null,
                        bulletJson: null,
                        runs: [run("東京", { fontFamily: "Yu Gothic" })],
                      },
                    ],
                  },
                ],
                children: [],
              },
            ],
          },
        ],
      },
    ]);
    expect(outline[0]!.notes).toBe("Ghi chú");
    expect(outline[0]!.shapes.map((entry) => [entry.shapeId, entry.key, entry.text])).toEqual([
      ["slide:0:256:shape:0", "7", ""],
      ["slide:0:256:shape:1", "8", "Kế hoạch\n東京"],
    ]);
    expect(outline[0]!.shapes[1]!.style).toMatchObject({
      alignment: "ctr",
      bold: "true",
      font: "Yu Gothic",
    });
  });

  it("labels the selection with the slide, shape name and id, and 200 characters of text", () => {
    expect(slidesSelectionLabel(4)).toBe("Slide 4");
    expect(
      slidesSelectionLabel(4, { name: "Tiêu đề", shapeId: "s:4:1", text: "Kế hoạch\n quý 4" }),
    ).toBe("Slide 4 › Tiêu đề (s:4:1): “Kế hoạch quý 4”");
    const long = slidesSelectionLabel(1, { name: "", shapeId: "x", text: "a".repeat(300) });
    expect(long).toMatch(/^Slide 1 › Shape \(x\): “a+…”$/u);
    expect(long.length).toBeLessThan(230);
  });
});

/** A small in-memory deck behind the engine's async API: versions, reads, finds, batches. */
function fakeEngine() {
  let version = 1;
  const stories = new Map<string, string>([
    ["st-a", "Kế hoạch quý 4"],
    ["st-b", "東京支店\n上海分公司"],
    ["st-c", "Doanh thu"],
  ]);
  const notes = new Map<string, string>();
  const applied: PptxEditRequest[] = [];
  const proposals: unknown[][] = [];
  const shapeOf = (id: string, name: string, storyId: string, slideId: string) => ({
    id,
    sourceId: 1,
    kind: "shape",
    name,
    x: 0,
    y: 0,
    width: 10,
    height: 10,
    resolvedFillColor: null,
    resolvedOutlineColor: null,
    children: [],
    storyId,
    slideId,
  });
  const layout = [
    {
      id: "s1",
      shapes: [shapeOf("a", "Tiêu đề", "st-a", "s1"), shapeOf("b", "Hộp", "st-b", "s1")],
    },
    { id: "s2", shapes: [shapeOf("c", "Thân", "st-c", "s2")] },
  ];
  const read = () => ({
    ok: true as const,
    version: `v${version}`,
    slides: layout.map((slide) => ({
      id: slide.id,
      title: null,
      notes: notes.get(slide.id),
      shapes: slide.shapes,
    })),
    stories: layout.flatMap((slide) =>
      slide.shapes.map((entry) => {
        const text = stories.get(entry.storyId)!;
        let offset = 0;
        return {
          slideId: slide.id,
          shapeId: entry.id,
          storyId: entry.storyId,
          text,
          paragraphs: text.split("\n").map((paragraph, index) => {
            const start = offset;
            offset += paragraph.length + 1;
            return { paragraphId: `p${index}`, start, end: start + paragraph.length };
          }),
        };
      }),
    ),
  });
  const api: SlidesLiveEditorApi = {
    version: async () => `v${version}`,
    readContent: async () => read() as never,
    findText: async (request) =>
      ({
        ok: true,
        version: `v${version}`,
        truncated: false,
        matches: read()
          .stories.filter((story) => story.text.includes(request.text))
          .map((story) => ({
            text: request.text,
            range: {
              slideId: story.slideId,
              shapeId: story.shapeId,
              storyId: story.storyId,
              start: story.text.indexOf(request.text),
              end: story.text.indexOf(request.text) + request.text.length,
            },
          })),
      }) as never,
    validateEdits: async (request) =>
      (request.expectVersion === `v${version}`
        ? { ok: true, baseVersion: `v${version}`, wouldApply: true, previews: [] }
        : {
            ok: false,
            version: `v${version}`,
            failure: { code: "stale-version", message: "" },
          }) as never,
    applyEdits: async (request) => {
      if (request.expectVersion !== `v${version}`)
        return {
          ok: false,
          version: `v${version}`,
          failure: { code: "stale-version", message: "" },
        } as never;
      applied.push(request);
      for (const step of request.steps) {
        const target = (step as { target: { storyId?: string; slideId: string } }).target;
        if (step.op === "replaceText" && target.storyId !== undefined) {
          const range = target as unknown as { storyId: string; start: number; end: number };
          const text = stories.get(range.storyId)!;
          stories.set(
            range.storyId,
            text.slice(0, range.start) + step.text + text.slice(range.end),
          );
        }
        if (step.op === "setSlideNotes") notes.set(target.slideId, step.text);
      }
      version += 1;
      return {
        ok: true,
        source: "agent",
        baseVersion: `v${version - 1}`,
        version: `v${version}`,
        applied: true,
        receipts: [],
        changedSlides: [],
        changedStories: [],
      } as never;
    },
    propose: async (_agent, _note, edits) => {
      proposals.push([...edits]);
      return { id: `p${proposals.length}`, changes: edits };
    },
  };
  return {
    api,
    applied,
    proposals,
    stories,
    notes,
    bump: () => {
      version += 1;
    },
  };
}

function fakeSync() {
  return new ArtifactFileSync(
    {
      serialize: async () => new Uint8Array([1]),
      load: () => undefined,
      write: async () => ({ status: "saved" }),
      readDisk: async () => new Uint8Array([1]),
      onStateChange: () => undefined,
    },
    BASE,
    60_000,
  );
}

const SELECTED_LABEL = "Slide 1 › Tiêu đề (a): “Kế hoạch quý 4”";

function harness(options?: {
  readOnly?: boolean;
  selected?: SlidesSelectedTarget | undefined;
  noProposals?: boolean;
}) {
  const engine = fakeEngine();
  const sync = fakeSync();
  const appliedEvents: Array<{ operation: string; undoable: boolean }> = [];
  const navigations: unknown[] = [];
  const proposed: unknown[] = [];
  let mutations = 0;
  let selected: SlidesSelectedTarget | undefined =
    options && "selected" in options ? options.selected : { slideId: "s1", slide: 1, shapeId: "a" };
  let label: string | undefined = selected?.shapeId === undefined ? undefined : SELECTED_LABEL;
  const api: SlidesLiveEditorApi =
    options?.noProposals === true ? { ...engine.api, propose: undefined } : engine.api;
  const context: SlidesLiveEditContext = {
    api: () => api,
    sync: () => sync,
    relativePath: () => PATH,
    readOnly: () => options?.readOnly ?? false,
    selection: () => label,
    selectedTarget: () => selected,
    navigate: async (target) => {
      navigations.push(target);
      return true;
    },
    assistantId: "Atum Assistant",
    asLiveMutation: async (mutation) => {
      mutations += 1;
      return mutation();
    },
    onApplied: (event) => appliedEvents.push(event),
    onProposed: (proposal) => proposed.push(proposal),
  };
  let counter = 0;
  const request = (
    operation: string,
    payload: Record<string, unknown>,
    overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
  ): WorkPanelBrokerLiveEditRequest => ({
    kind: "live_edit",
    requestId: overrides?.requestId ?? `req-${(counter += 1)}`,
    threadId: ThreadId.make("thread-w3c"),
    relativePath: PATH,
    baseSha256: BASE,
    expectedVersion: sync.editorVersion,
    operation,
    payload: payload as never,
    ...overrides,
  });
  return {
    engine,
    sync,
    appliedEvents,
    navigations,
    proposed,
    mutations: () => mutations,
    select: (next: SlidesSelectedTarget | undefined, nextLabel?: string) => {
      selected = next;
      label = nextLabel;
    },
    answer: (
      operation: string,
      payload: Record<string, unknown>,
      overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
    ) => answerSlidesLiveEdit(context, request(operation, payload, overrides)),
  };
}

describe("Slides live edits (plan 5.5, 6.3)", () => {
  it("reads slides, shapes, text and the selection, bounded, and finds text", async () => {
    const test = harness();
    const read = await test.answer("readSlides", {});
    expect(read).toMatchObject({
      status: "applied",
      result: {
        version: "v1",
        slideCount: 2,
        selection: SELECTED_LABEL,
        selected: { slide: 1, shapeId: "a" },
        truncated: false,
        slides: [
          {
            slide: 1,
            slideId: "s1",
            shapes: [
              {
                shapeId: "a",
                name: "Tiêu đề",
                stories: [{ storyId: "st-a", text: "Kế hoạch quý 4", paragraphs: 1 }],
              },
              { shapeId: "b", stories: [{ text: "東京支店\n上海分公司", paragraphs: 2 }] },
            ],
          },
          { slide: 2 },
        ],
      },
    });
    expect(await test.answer("readContent", { slides: [2] })).toMatchObject({
      result: { truncated: false, slides: [{ slide: 2, shapes: [{ name: "Thân" }] }] },
    });
    expect(await test.answer("readSlides", { slides: [9] })).toMatchObject({
      status: "stale_target",
      reason: "missing-target",
    });
    expect(SLIDES_MAX_READ_SLIDES).toBe(20);
    expect(await test.answer("findText", { text: "上海" })).toMatchObject({
      status: "applied",
      result: { matches: [{ slide: 1, shapeId: "b", storyId: "st-b", start: 5, end: 7 }] },
    });
  });

  it("applies steps to the selected shape as one separate-history batch, replayed once", async () => {
    const test = harness();
    const response = await test.answer(
      "applyEdits",
      {
        expectVersion: "v1",
        steps: [
          { op: "replaceText", text: "Kế hoạch năm" },
          { op: "setShapeFill", color: "#FFE08A" },
          { op: "replaceText", slide: 2, shape: "Thân", text: "Doanh thu tăng" },
          { op: "setSlideNotes", slide: 2, text: "Ghi chú" },
        ],
      },
      { requestId: "live-1", selection: SELECTED_LABEL },
    );
    expect(response).toMatchObject({ status: "applied", editorVersion: 1 });
    expect(test.engine.applied).toHaveLength(1);
    const batch = test.engine.applied[0]!;
    expect(batch).toMatchObject({ expectVersion: "v1", source: "agent", history: "separate" });
    expect(batch.steps as PptxEditStep[]).toEqual([
      {
        op: "replaceText",
        text: "Kế hoạch năm",
        target: { kind: "range", slideId: "s1", shapeId: "a", storyId: "st-a", start: 0, end: 14 },
      },
      { op: "setShapeFill", color: "#FFE08A", target: { slideId: "s1", shapeId: "a" } },
      {
        op: "replaceText",
        text: "Doanh thu tăng",
        target: { kind: "range", slideId: "s2", shapeId: "c", storyId: "st-c", start: 0, end: 9 },
      },
      { op: "setSlideNotes", text: "Ghi chú", target: { slideId: "s2" } },
    ]);
    expect(test.engine.stories.get("st-a")).toBe("Kế hoạch năm");
    expect(test.appliedEvents).toEqual([{ operation: "applyEdits", undoable: true }]);
    expect(test.sync.pendingLiveRequestIds).toEqual(["live-1"]);
    // A replay answers the recorded result and applies nothing.
    expect(
      await test.answer(
        "applyEdits",
        { expectVersion: "v1", steps: [] },
        { requestId: "live-1", expectedVersion: 0 },
      ),
    ).toMatchObject({
      status: "applied",
      editorVersion: 1,
    });
    expect(test.engine.applied).toHaveLength(1);
    expect(test.mutations()).toBe(1);
  });

  it("refuses every stale binding with nothing applied", async () => {
    const test = harness();
    const steps = [{ op: "replaceText", text: "x" }];
    for (const [overrides, reason] of [
      [{ relativePath: "Other.pptx" }, "path"],
      [{ baseSha256: "0".repeat(64) }, "base"],
      [{ expectedVersion: 7 }, "version"],
      [{ selection: "Slide 2 › Thân (c)" }, "selection"],
    ] as const) {
      expect(
        await test.answer("applyEdits", { expectVersion: "v1", steps }, overrides),
      ).toMatchObject({
        status: "stale_target",
        reason,
      });
    }
    // The engine moved on (the person typed): its own refusal, as `version`.
    test.engine.bump();
    expect(await test.answer("applyEdits", { expectVersion: "v1", steps })).toMatchObject({
      status: "stale_target",
      reason: "version",
    });
    // A missing or ambiguous target: a multi-paragraph story needs `find` or `paragraph`.
    expect(
      await test.answer("applyEdits", {
        expectVersion: "v2",
        steps: [{ op: "replaceText", shapeId: "b", text: "x" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "ambiguous-target" });
    expect(
      await test.answer("applyEdits", {
        expectVersion: "v2",
        steps: [{ op: "replaceText", shapeId: "zz", text: "x" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "missing-target" });
    for (const target of [
      { shapeId: "" },
      { shapeId: "Tiêu đề" },
      { slide: 2, slideId: "s1", shapeId: "a" },
      { find: "" },
      { target: null },
    ]) {
      expect(
        await test.answer("applyEdits", {
          expectVersion: "v2",
          steps: [{ op: "replaceText", ...target, text: "x" }],
        }),
      ).toMatchObject({ status: "stale_target" });
    }
    // Nothing selected and no target named.
    test.select(undefined);
    expect(await test.answer("applyEdits", { expectVersion: "v2", steps })).toMatchObject({
      status: "stale_target",
      reason: "missing-target",
    });
    expect(test.engine.applied).toEqual([]);
    expect(test.sync.lookupLiveRequest("req-1")).toMatchObject({
      found: true,
      outcome: "not_applied",
    });
  });

  it("finds text inside a paragraph, and refuses structural steps, unknown ops and Viewing", async () => {
    const test = harness();
    expect(
      await test.answer("validateEdits", {
        expectVersion: "v1",
        steps: [{ op: "replaceText", shapeId: "b", find: "上海", text: "大阪" }],
      }),
    ).toMatchObject({ status: "applied", result: { ok: true } });
    for (const op of [
      "insertSlide",
      "deleteSlide",
      "createShape",
      "insertShape",
      "deleteShape",
      "removeShape",
    ]) {
      expect(
        await test.answer("applyEdits", { expectVersion: "v1", steps: [{ op }] }),
      ).toMatchObject({ status: "stale_target", reason: "unsupported" });
    }
    expect(
      await test.answer("applyEdits", { expectVersion: "v1", steps: [{ op: "explode" }] }),
    ).toMatchObject({ status: "stale_target", reason: "invalid-step" });
    expect(await test.answer("transmogrify", {})).toMatchObject({
      status: "stale_target",
      reason: "unsupported_operation",
    });
    expect(await test.answer("renderPng", { slide: 1 })).toMatchObject({
      status: "stale_target",
      reason: "unsupported",
    });
    const viewing = harness({ readOnly: true });
    expect(
      await viewing.answer("applyEdits", {
        expectVersion: "v1",
        steps: [{ op: "replaceText", text: "x" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "viewing" });
    expect(viewing.engine.applied).toEqual([]);
    // Reads still answer in Viewing.
    expect((await viewing.answer("readSlides", {})).status).toBe("applied");
  });

  it("stages proposals from friendly and native edits, bound to the read version", async () => {
    const test = harness();
    expect(
      await test.answer(
        "proposeChanges",
        {
          expectVersion: "v1",
          note: "Tighten",
          edits: [
            { type: "replaceText", slide: 1, shape: "Hộp", find: "上海分公司", text: "大阪" },
            { type: "setSlideNotes", slide: 2, text: "Nói chậm" },
            { type: "addTextBox", slideId: "s2", draft: { name: "x" } },
          ],
        },
        { requestId: "prop-1" },
      ),
    ).toMatchObject({ status: "applied", result: { proposalId: "p1", slide: 1, applied: false } });
    expect(test.engine.proposals[0]).toEqual([
      { type: "replaceText", storyId: "st-b", start: 5, end: 10, text: "大阪" },
      { type: "setSlideNotes", slideId: "s2", text: "Nói chậm" },
      { type: "addTextBox", slideId: "s2", draft: { name: "x" } },
    ]);
    expect(test.proposed).toEqual([{ id: "p1", requestId: "prop-1", slide: 1, count: 3 }]);
    expect(test.engine.applied).toEqual([]);
    expect(test.appliedEvents).toEqual([{ operation: "proposeChanges", undoable: false }]);
    expect(
      await test.answer("proposeChanges", {
        expectVersion: "v0",
        edits: [{ type: "setSlideNotes", text: "x" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "version" });
    expect(
      await harness({ noProposals: true }).answer("proposeChanges", {
        expectVersion: "v1",
        edits: [{ type: "setSlideNotes", text: "x" }],
      }),
    ).toMatchObject({ status: "stale_target", reason: "unsupported" });
  });

  it("goes to slides, selects and highlights shapes, by id, name or text", async () => {
    const test = harness();
    expect(await test.answer("goToSlide", { slide: 2 })).toMatchObject({
      status: "applied",
      result: { slide: 2, slideId: "s2" },
    });
    expect(await test.answer("selectShape", { slide: 1, shape: "Hộp" })).toMatchObject({
      result: { slide: 1, shapeId: "b", name: "Hộp" },
    });
    expect(await test.answer("highlight", { slide: 2, text: "Doanh" })).toMatchObject({
      result: { slide: 2, shapeId: "c" },
    });
    expect(test.navigations).toEqual([
      { slideId: "s2", shapeId: undefined, highlight: false },
      { slideId: "s1", shapeId: "b", highlight: false },
      { slideId: "s2", shapeId: "c", highlight: true },
    ]);
    expect(await test.answer("goToSlide", { slide: 5 })).toMatchObject({
      status: "stale_target",
      reason: "missing-target",
    });
  });
});

describe("Slides studio flag and seam", () => {
  afterEach(() => {
    setWorkSlidesStudioFlagForTests(undefined);
    setWorkSlidesCanvasEditingForTests(undefined);
    resetWorkSlidesStudioFallbacksForTests();
  });

  it("is off by default, counts a refused file once, and keeps level 2 off by default", () => {
    expect(isWorkSlidesStudioEnabled()).toBe(false);
    expect(isWorkSlidesCanvasEditingEnabled()).toBe(false);
    setWorkSlidesStudioFlagForTests(true);
    expect(isWorkSlidesStudioEnabled()).toBe(true);
    recordWorkSlidesStudioFallback("t\u0000Deck.pptx");
    recordWorkSlidesStudioFallback("t\u0000Deck.pptx");
    expect(hasWorkSlidesStudioRefused("t\u0000Deck.pptx")).toBe(true);
    expect(workSlidesStudioFallbackCount()).toBe(1);
    recordWorkSlidesStudioFallback("t\u0000Pitch.pptx");
    expect(workSlidesStudioFallbackCount()).toBe(2);
  });

  it("mounts the Slides studio for .pptx only in Work mode with the flag on", () => {
    const input = {
      environmentId: EnvironmentId.make("env-1"),
      resource: {
        _tag: "workspace-file" as const,
        threadId: ThreadId.make("thread-1"),
        path: "/tmp/Deck.pptx",
      },
      cwd: "/tmp",
      relativePath: "Deck.pptx",
      revision: "r1",
      fallback: null,
    };
    expect(filePreviewRenderer(input, "work")).toBeNull();
    setWorkSlidesStudioFlagForTests(true);
    expect(filePreviewRenderer(input, "code")).toBeNull();
    expect(filePreviewRenderer(input, "work")).not.toBeNull();
    expect(filePreviewRenderer({ ...input, canEdit: false }, "work")).toBeNull();
    expect(isEditableWorkPptx("Deck.PPTX")).toBe(true);
    expect(isEditableWorkPptx("Deck.ppt")).toBe(false);
    expect(filePreviewRenderer({ ...input, relativePath: "Deck.odp" }, "work")).toBeNull();
  });

  it("makes a workspace .pptx writable in Work only while the Slides studio is on", () => {
    const deck = {
      workMode: true,
      previewPath: "Deck.pptx",
      hostFile: false,
      canWriteFiles: true,
      binaryFileWrites: true,
    };
    expect(workEditableOfficePath(deck)).toBeNull();
    expect(workEditableOfficePath({ ...deck, slidesStudio: true })).toBe("Deck.pptx");
    expect(workEditableOfficePath({ ...deck, slidesStudio: true, workMode: false })).toBeNull();
    expect(
      workEditableOfficePath({ ...deck, slidesStudio: true, binaryFileWrites: false }),
    ).toBeNull();
    expect(workEditableOfficePath({ ...deck, sheetsStudio: true })).toBeNull();
  });
});
