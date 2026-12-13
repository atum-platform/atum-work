import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import { makeDeck } from "../../test/fixtures/pptx/makeDeck";
import { render } from "../../test/render";

import { bytesToBase64, sha256Hex } from "~/components/files/artifactFileSync";
import { filePreviewRenderer } from "./seams";
import {
  readQueuedWorkUserEditsForTests,
  resetQueuedWorkUserEditsForTests,
  selectWorkFileViewState,
  useWorkFileViewStore,
} from "./workPanel";
import { answerWorkEditorRequest } from "./workPanelTransport";
import {
  resetWorkSlidesStudioFallbacksForTests,
  setWorkSlidesCanvasEditingForTests,
  setWorkSlidesStudioFlagForTests,
  workSlidesStudioFallbackCount,
} from "./studios/workSlidesStudioFlag";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    blockExternalNetwork: () => Promise<void>;
    externalNetworkRequests: () => Promise<string[]>;
    localNetworkRequests: () => Promise<string[]>;
    officeVerifyPptx: (base64: string) => Promise<unknown>;
    insertText: (text: string) => Promise<void>;
    pointerDown: () => Promise<void>;
    pointerUp: () => Promise<void>;
    pointerMove: (x: number, y: number) => Promise<void>;
  }
}

const disk = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: [] as Array<{
    readonly bytes: Uint8Array;
    readonly expectedSha256: string | undefined;
    readonly requestId: string | undefined;
    readonly liveRequestIds: ReadonlyArray<string> | undefined;
  }>,
}));
const broker = vi.hoisted(() => ({
  editor: undefined as
    | Parameters<typeof import("./workPanelTransport").attachWorkEditor>[2]
    | undefined,
  refreshes: 0,
  reportedVersion: -1,
}));

// The "server": the file on disk, served by URL and written by projects.writeFile with its
// stale-write rule.
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => async () =>
    URL.createObjectURL(new Blob([disk.bytes as Uint8Array<ArrayBuffer>])),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    async (request: {
      readonly input: {
        readonly contents: string;
        readonly expectedSha256?: string;
        readonly requestId?: string;
        readonly liveRequestIds?: ReadonlyArray<string>;
      };
    }) => {
      const current = await sha256Hex(disk.bytes);
      if (request.input.expectedSha256 !== current) {
        return AsyncResult.failure(
          (await import("effect/Cause")).fail({
            _tag: "ProjectWriteFileError",
            failure: "stale_file",
          }) as never,
        );
      }
      const bytes = Uint8Array.from(atob(request.input.contents), (char) => char.charCodeAt(0));
      disk.bytes = bytes;
      disk.writes.push({
        bytes,
        expectedSha256: request.input.expectedSha256,
        requestId: request.input.requestId,
        liveRequestIds: request.input.liveRequestIds,
      });
      return AsyncResult.success({
        relativePath: "Kế hoạch Q4.pptx",
        resultSha256: await sha256Hex(bytes),
      });
    }) as never,
}));
// The broker registration the studio makes; the test answers its requests directly.
vi.mock(import("./workPanelTransport"), async (original) => ({
  ...(await original()),
  attachWorkEditor: (_ref, _path, editor) => {
    broker.editor = editor;
    return {
      refresh: () => {
        broker.refreshes += 1;
        broker.reportedVersion = editor.editorVersion ?? -1;
      },
      rebind: () => undefined,
      dispose: () => {
        if (broker.editor === editor) broker.editor = undefined;
      },
    };
  },
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3c-slides");
const threadRef = { environmentId, threadId };
const RELATIVE_PATH = "Kế hoạch Q4.pptx";

/** Three slides: a Vietnamese title, a CJK box, and a plain body. */
function fixture(): Promise<Uint8Array<ArrayBuffer>> {
  return makeDeck([
    {
      shapes: [
        {
          name: "Tiêu đề",
          paragraphs: ["Kế hoạch quý 4"],
          x: 600_000,
          y: 400_000,
          width: 9_000_000,
          height: 900_000,
          sizePt: 40,
        },
        {
          name: "Chi nhánh",
          paragraphs: ["東京支店", "上海分公司"],
          x: 600_000,
          y: 2_000_000,
          width: 5_000_000,
          height: 2_000_000,
          font: "Yu Gothic",
          fill: "DDEEFF",
        },
      ],
    },
    {
      shapes: [
        {
          name: "Tóm tắt",
          paragraphs: ["Doanh thu tăng 12%"],
          x: 600_000,
          y: 400_000,
          width: 9_000_000,
          height: 900_000,
          sizePt: 32,
        },
        {
          name: "Ghi chú",
          paragraphs: ["Chi phí ổn định"],
          x: 600_000,
          y: 2_000_000,
          width: 6_000_000,
          height: 900_000,
        },
      ],
    },
    {
      shapes: [
        {
          name: "Kết luận",
          paragraphs: ["Cảm ơn"],
          x: 600_000,
          y: 400_000,
          width: 9_000_000,
          height: 900_000,
        },
      ],
    },
  ]);
}

function mountStudio(revision = "r1") {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1100px;height:820px";
  return render(
    filePreviewRenderer(
      {
        environmentId,
        threadRef,
        resource: { _tag: "media-file", threadId, path: `/workspace/${RELATIVE_PATH}` },
        cwd: "/workspace",
        relativePath: RELATIVE_PATH,
        revision,
        fallback: <p>Read-only viewer</p>,
      },
      "work",
    ),
    { container, router: false },
  );
}

let requestCounter = 0;

interface LiveAnswer {
  readonly status: string;
  readonly reason?: string;
  readonly editorVersion?: number;
  readonly result?: never;
}

async function liveEdit(
  operation: string,
  payload: unknown,
  overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
): Promise<LiveAnswer> {
  const editor = broker.editor!;
  return answerWorkEditorRequest(editor, {
    kind: "live_edit",
    requestId: overrides?.requestId ?? `live-${operation}-${(requestCounter += 1)}`,
    threadId,
    relativePath: RELATIVE_PATH,
    baseSha256: await sha256Hex(disk.bytes),
    expectedVersion: editor.editorVersion ?? 0,
    operation,
    payload: payload as never,
    ...overrides,
  }) as unknown as Promise<LiveAnswer>;
}

interface SlidesRead {
  readonly version: string;
  readonly slideCount: number;
  readonly selected?: { readonly slide: number; readonly shapeId?: string };
  readonly slides: ReadonlyArray<{
    readonly slide: number;
    readonly slideId: string;
    readonly notes: string;
    readonly shapes: ReadonlyArray<{
      readonly shapeId: string;
      readonly name: string;
      readonly rect: { readonly x: number; readonly y: number };
      readonly stories: ReadonlyArray<{ readonly text: string }>;
    }>;
  }>;
}

async function readSlides(payload: unknown = {}): Promise<SlidesRead> {
  const response = await liveEdit("readSlides", payload);
  expect(response.status).toBe("applied");
  return response.result as unknown as SlidesRead;
}

/** A shape's text as the engine holds it now. */
async function shapeText(slide: number, name: string): Promise<string> {
  const read = await readSlides({ slides: [slide] });
  return read.slides[0]!.shapes.find((shape) => shape.name === name)!.stories[0]!.text;
}

async function shapeId(slide: number, name: string): Promise<string> {
  const read = await readSlides({ slides: [slide] });
  return read.slides[0]!.shapes.find((shape) => shape.name === name)!.shapeId;
}

const fileView = () =>
  selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, threadRef, RELATIVE_PATH);

/** Shows the shape's slide and returns where the shape is on screen (the flash overlay). */
async function shapeRect(slide: number, name: string): Promise<DOMRect> {
  // An immediately preceding keystroke may still be committing or painting. Re-read the
  // target for this non-mutating navigation until the worker presents the current frame.
  await expect
    .poll(async () => liveEdit("highlight", { slide, shapeId: await shapeId(slide, name) }), {
      timeout: 5_000,
    })
    .toMatchObject({ status: "applied" });
  await expect.poll(() => document.querySelector("[data-work-slides-highlight]")).not.toBeNull();
  return document.querySelector("[data-work-slides-highlight]")!.getBoundingClientRect();
}

/** A person double-clicks into a text shape and types at the end of its first line. */
async function typeInto(slide: number, name: string, text: string) {
  const rect = await shapeRect(slide, name);
  await userEvent.dblClick(document.body, {
    position: { x: rect.x + rect.width / 2, y: rect.y + Math.min(20, rect.height / 2) },
  });
  await userEvent.keyboard("{End}");
  await commands.insertText(text);
}

async function waitForStudio(screen: Awaited<ReturnType<typeof mountStudio>>) {
  await expect
    .poll(() => screen.container.querySelector("[data-work-slides-studio]"), { timeout: 20_000 })
    .not.toBeNull();
  await expect.poll(() => broker.editor?.liveEdit !== undefined, { timeout: 20_000 }).toBe(true);
  // The engine is up once a live read answers.
  await expect
    .poll(async () => (await liveEdit("readSlides", {})).status, { timeout: 20_000 })
    .toBe("applied");
}

async function waitForSave(count: number) {
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  await expect.poll(() => broker.editor?.dirty, { timeout: 15_000 }).toBe(false);
}

/** Each test's environment: the flags, a fresh file and journal, and the network guard. */
async function studioSession(options?: {
  readonly flag?: boolean | undefined;
  readonly canvasEditing?: boolean;
}) {
  await page.viewport(1280, 900);
  await commands.blockExternalNetwork();
  setWorkSlidesStudioFlagForTests(options !== undefined && "flag" in options ? options.flag : true);
  setWorkSlidesCanvasEditingForTests(options?.canvasEditing ?? false);
  resetWorkSlidesStudioFallbacksForTests();
  resetQueuedWorkUserEditsForTests();
  useWorkFileViewStore.getState().clearThreadFiles(threadRef);
  try {
    localStorage.removeItem(
      `work.slidesStudio.cursor:${JSON.stringify([environmentId, threadId, RELATIVE_PATH])}`,
    );
  } catch {
    // Nothing stored.
  }
  disk.bytes = await fixture();
  disk.writes = [];
  broker.editor = undefined;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkSlidesStudioFlagForTests(undefined);
      setWorkSlidesCanvasEditingForTests(undefined);
      resetQueuedWorkUserEditsForTests();
      expect(
        (await commands.externalNetworkRequests()).filter((url) => !/[?&]family=probe/iu.test(url)),
      ).toEqual([]);
    },
  };
}

it("edits text, formatting and layout across Vietnamese and CJK slides offline and saves a verified deck", async () => {
  await using _session = await studioSession({ canvasEditing: true });
  await using screen = await mountStudio();
  await waitForStudio(screen);
  // Mounted through the Work seam as the studio, not the read-only viewer.
  expect(screen.container.textContent).not.toContain("Read-only viewer");
  expect(workSlidesStudioFallbackCount()).toBe(0);
  // The 0.6.1 editor exposes no slide image export: a clean, structured refusal.
  expect(await liveEdit("renderPng", { slide: 1 })).toMatchObject({
    status: "stale_target",
    reason: "unsupported",
  });
  // The engine's chrome speaks the locked copy.
  await expect.element(page.getByRole("button", { name: "Slide 2 of 3" })).toBeVisible();
  await expect.element(page.getByLabelText("Speaker notes")).toBeVisible();
  await expect.element(page.getByPlaceholder("Add speaker notes for this slide…")).toBeVisible();

  // Vietnamese typed into the CJK box on slide 1, CJK into the body on slide 2.
  await typeInto(1, "Chi nhánh", " Mới");
  await typeInto(2, "Ghi chú", " 大阪支店");
  await userEvent.keyboard("{Escape}");
  // Bold on the slide 1 title, from the keyboard.
  const title = await shapeRect(1, "Tiêu đề");
  await userEvent.dblClick(document.body, {
    position: { x: title.x + 30, y: title.y + title.height / 2 },
  });
  await userEvent.keyboard("{ControlOrMeta>}a{/ControlOrMeta}{ControlOrMeta>}b{/ControlOrMeta}");
  await userEvent.keyboard("{Escape}{Escape}");
  // A person drags the slide 3 shape to the right.
  const closing = await shapeRect(3, "Kết luận");
  await commands.pointerMove(closing.x + 40, closing.y + closing.height / 2);
  await commands.pointerDown();
  await commands.pointerMove(closing.x + 140, closing.y + closing.height / 2 + 30);
  await commands.pointerUp();
  await waitForSave(1);

  expect(await shapeText(1, "Chi nhánh")).toBe("東京支店\n上海分公司 Mới");
  expect(await shapeText(2, "Ghi chú")).toBe("Chi phí ổn định 大阪支店");
  const moved = (await readSlides({ slides: [3] })).slides[0]!.shapes[0]!;
  expect(moved.rect.x).toBeGreaterThan(600_000);

  // Typed journal entries for the saved manual edits (plan 5.2).
  const journal = readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary);
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "text",
      anchor: expect.stringMatching(/^Slide 1 › Chi nhánh \(/u),
      diff: "- 上海分公司\n+ 上海分公司 Mới",
    }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "text",
      anchor: expect.stringMatching(/^Slide 2 › Ghi chú \(/u),
      diff: "- Chi phí ổn định\n+ Chi phí ổn định 大阪支店",
    }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "format",
      target: expect.stringMatching(/^Slide 1 › Tiêu đề \(/u),
      properties: ["bold"],
    }),
  );
  expect(journal).toContainEqual(
    expect.objectContaining({
      kind: "layout",
      action: "move",
      target: expect.stringMatching(/^Slide 3 › Kết luận \(/u),
    }),
  );
  // Typing is not reported as formatting.
  expect(
    journal.filter((entry) => entry.kind === "format" && /Chi nhánh|Ghi chú/u.test(entry.target)),
  ).toEqual([]);
  expect(disk.writes.every((write) => (write.requestId ?? "").length > 0)).toBe(true);

  // The saved file reopens clean with every slide and its text (BetterOffice office_verify).
  const verified = (await commands.officeVerifyPptx(bytesToBase64(disk.bytes))) as {
    verify: unknown;
    slides: number;
    outline: unknown;
    reopenedSlides: number;
  };
  expect(verified.slides).toBe(3);
  expect(verified.reopenedSlides).toBe(3);
  const outline = JSON.stringify(verified.outline);
  expect(outline).toContain("上海分公司 Mới");
  expect(outline).toContain("大阪支店");
  expect(outline).toContain("Cảm ơn");

  // BO-1..BO-3 in Chromium: the worker, WebAssembly and fonts never left the test server.
  expect(
    (await commands.externalNetworkRequests()).filter((url) => !/[?&]family=probe/iu.test(url)),
  ).toEqual([]);
  const external = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(location.origin) && !/^(data|blob):/u.test(name));
  expect(external).toEqual([]);
  // ...and came from the bundled packages: the engine worker, its WebAssembly, and the Latin
  // and CJK font packs the Vietnamese, Japanese and Chinese text uses.
  const local = await commands.localNetworkRequests();
  expect(local.some((url) => /pptxSessionWorker\.mjs/u.test(url))).toBe(true);
  expect(local.some((url) => /pptx_wasm[a-z_]*_bg\.wasm/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-cjk\/assets\/NotoSansJP-/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-latin\/assets\//u.test(url))).toBe(true);
  // The guard is live: a request that would leave the machine is refused and recorded.
  await fetch("https://fonts.bunny.net/css?family=probe").catch(() => undefined);
  expect(await commands.externalNetworkRequests()).toContain(
    "https://fonts.bunny.net/css?family=probe",
  );
});

it("rewrites the selected shape as one live transaction one Cmd+Z undoes, and refuses stale targets", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);

  // The person selects the summary on slide 2; the panel reports the slide and the shape.
  const summary = await shapeId(2, "Tóm tắt");
  expect((await liveEdit("selectShape", { slide: 2, shapeId: summary })).status).toBe("applied");
  const selected = `Slide 2 › Tóm tắt (${summary}): “Doanh thu tăng 12%”`;
  await expect.poll(() => fileView()?.selection, { timeout: 5_000 }).toBe(selected);
  expect(fileView()?.slide).toBe(2);
  expect(fileView()?.slideCount).toBe(3);
  await expect.element(page.getByText("Selected: Tóm tắt")).toBeVisible();
  await expect.element(page.getByText("Slide 2 of 3", { exact: true }).first()).toBeVisible();

  const read = await readSlides();
  expect(read.selected).toMatchObject({ slide: 2, shapeId: summary });
  expect(await liveEdit("findText", { text: "Doanh thu" })).toMatchObject({
    status: "applied",
    result: { matches: [expect.objectContaining({ slide: 2, shapeId: summary })] },
  });
  // "Make this stronger": no target named, so both steps address the selected shape.
  const steps = [
    { op: "replaceText", text: "Doanh thu tăng 15%" },
    { op: "setShapeFill", color: "#FFE08A" },
  ];
  expect(await liveEdit("validateEdits", { expectVersion: read.version, steps })).toMatchObject({
    status: "applied",
    result: { ok: true },
  });
  expect(
    await liveEdit("applyEdits", {
      expectVersion: read.version,
      steps: [...steps, { op: "insertSlide" }],
    }),
  ).toMatchObject({ status: "stale_target", reason: "unsupported" });

  // Stale bindings change nothing: path, hash, editor version, selection.
  const versionBefore = broker.editor!.editorVersion!;
  for (const [overrides, reason] of [
    [{ relativePath: "Other.pptx" }, "path"],
    [{ baseSha256: "0".repeat(64) }, "base"],
    [{ expectedVersion: versionBefore + 5 }, "version"],
    [{ selection: `Slide 2 › Ghi chú (x)` }, "selection"],
  ] as const) {
    expect(
      await liveEdit("applyEdits", { expectVersion: read.version, steps }, overrides),
    ).toMatchObject({ status: "stale_target", reason });
  }

  // The person edits the selected shape before the agent's edit arrives: nothing is applied.
  await typeInto(2, "Tóm tắt", " nữa");
  await expect.poll(() => fileView()?.selection, { timeout: 5_000 }).not.toBe(selected);
  expect(
    await liveEdit("applyEdits", { expectVersion: read.version, steps }, { selection: selected }),
  ).toMatchObject({ status: "stale_target", reason: "selection" });
  expect(await liveEdit("applyEdits", { expectVersion: read.version, steps })).toMatchObject({
    status: "stale_target",
    reason: "version",
  });
  expect(await shapeText(2, "Tóm tắt")).toBe("Doanh thu tăng 12% nữa");
  await waitForSave(1);
  resetQueuedWorkUserEditsForTests();

  // The agent re-reads against the current selection and writes the shape in one transaction.
  const label = fileView()!.selection!;
  const fresh = await readSlides();
  const requestId = "live-slide-2";
  const applied = await liveEdit(
    "applyEdits",
    { expectVersion: fresh.version, steps },
    { requestId, selection: label },
  );
  expect(applied).toMatchObject({ status: "applied" });
  expect(broker.reportedVersion).toBe(applied.editorVersion);
  expect(await shapeText(2, "Tóm tắt")).toBe("Doanh thu tăng 15%");
  await expect
    .element(page.getByText(/Applied in place\. Press (⌘|Ctrl\+)Z to undo\./u))
    .toBeVisible();
  // A replay of the same request id applies nothing a second time.
  expect(
    await liveEdit(
      "applyEdits",
      { expectVersion: fresh.version, steps },
      { requestId, expectedVersion: 0 },
    ),
  ).toMatchObject({ status: "applied", editorVersion: applied.editorVersion });

  // The autosave lists the live edit it contains; the journal stays the person's alone.
  await waitForSave(2);
  expect(disk.writes.at(-1)!.liveRequestIds).toEqual([requestId]);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);

  // One Cmd+Z in the editor undoes the whole rewrite (text and bold together).
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(() => shapeText(2, "Tóm tắt")).toBe("Doanh thu tăng 12% nữa");
  const undone = (await liveEdit("readContent", { slides: [2] })).result as unknown as {
    slides: Array<{ shapes: Array<{ name: string; fill?: string }> }>;
  };
  expect(undone.slides[0]!.shapes.find((shape) => shape.name === "Tóm tắt")?.fill).toBeUndefined();
  expect((await broker.editor!.flush()).status).toBe("clean");
});

it("keeps native canvas and strip manipulation behind level 2", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const closing = await shapeRect(3, "Kết luận");
  await commands.pointerMove(closing.x + 40, closing.y + closing.height / 2);
  await commands.pointerDown();
  await commands.pointerMove(closing.x + 140, closing.y + closing.height / 2 + 30);
  await commands.pointerUp();
  expect((await readSlides({ slide: 3 })).slides[0]!.shapes[0]!.rect.x).toBe(600_000);
  expect(broker.editor!.dirty).toBe(false);
  expect(screen.getByRole("button", { name: "Add slide" }).query()).toBeNull();
  await userEvent.click(screen.getByRole("button", { name: "Slide 2 of 3" }));
  await expect.poll(() => fileView()?.selection).toBe("Slide 2");
  const current = await readSlides();
  expect(
    await liveEdit(
      "applyEdits",
      {
        expectVersion: current.version,
        steps: [{ op: "setSlideNotes", text: "stale" }],
      },
      { selection: "Slide 3" },
    ),
  ).toMatchObject({ status: "stale_target", reason: "selection" });
  await userEvent.keyboard("{Alt>}ArrowUp{/Alt}");
  expect(await shapeText(1, "Tiêu đề")).toBe("Kế hoạch quý 4");
});

it("saves only the accepted proposal on immediate tab switch from native review", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mountStudio();
    await waitForStudio(screen);
    const read = await readSlides();
    const slide = read.slides[2]!;
    expect(
      await liveEdit(
        "proposeChanges",
        {
          expectVersion: read.version,
          edits: [
            {
              type: "replaceText",
              slideId: slide.slideId,
              shapeId: slide.shapes[0]!.shapeId,
              text: "Accepted",
            },
          ],
        },
        { requestId: "close-accepted" },
      ),
    ).toMatchObject({ status: "applied", result: { applied: false } });
    await typeInto(1, "Tiêu đề", " manual");
    await userEvent.keyboard("{Escape}");
    await waitForSave(1);
    expect(disk.writes[0]?.liveRequestIds).toBeUndefined();
    expect(readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary)).toContainEqual(
      expect.objectContaining({ kind: "text", diff: "- Kế hoạch quý 4\n+ Kế hoạch quý 4 manual" }),
    );
    resetQueuedWorkUserEditsForTests();
    await userEvent.click(screen.getByRole("button", { name: "Review assistant changes" }));
    await userEvent.click(screen.getByTestId("pptx-proposal-preview"));
    await expect.element(screen.getByTestId("pptx-proposal-diff")).toBeVisible();
    await userEvent.click(screen.getByTestId("pptx-proposal-accept"));
  }
  await using reopened = await mountStudio("r2");
  await waitForStudio(reopened);
  expect(await shapeText(3, "Kết luận")).toBe("Accepted");
  expect(disk.writes.flatMap((write) => write.liveRequestIds ?? [])).toEqual(["close-accepted"]);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
});

it("stages proposals for review with Accept changes and Reject changes", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const read = await readSlides();
  expect(
    await liveEdit("proposeChanges", {
      expectVersion: read.version,
      note: "Closing line",
      edits: [{ type: "replaceText", slide: 3, shape: "Kết luận", text: "Xin cảm ơn" }],
    }),
  ).toMatchObject({ status: "applied", result: { slide: 3, applied: false } });
  const bar = screen.getByRole("region", { name: "Assistant proposed slide changes" });
  await expect.element(bar).toBeVisible();
  await expect.element(bar.getByText("Proposed edits on slide 3")).toBeVisible();
  // Staged, not written.
  expect(await shapeText(3, "Kết luận")).toBe("Cảm ơn");
  expect((await broker.editor!.flush()).status).toBe("clean");
  expect(disk.writes).toHaveLength(0);
  await userEvent.click(bar.getByRole("button", { name: "Accept changes" }));
  await expect.poll(() => shapeText(3, "Kết luận")).toBe("Xin cảm ơn");
  await expect
    .poll(() => screen.container.querySelector("[data-work-slides-proposal-bar]"))
    .toBeNull();

  // Speaker notes for slide 1, then Reject.
  const again = await readSlides();
  await liveEdit("proposeChanges", {
    expectVersion: again.version,
    edits: [{ type: "setSlideNotes", slide: 1, text: "Nhấn mạnh tăng trưởng" }],
  });
  await expect.element(page.getByText("Proposed edits on slide 1")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Reject changes" }));
  await expect
    .poll(() => screen.container.querySelector("[data-work-slides-proposal-bar]"))
    .toBeNull();
  expect((await readSlides({ slides: [1] })).slides[0]!.notes).toBe("");
  // Accepting the assistant's change is not the person's editing.
  await waitForSave(1);
  expect(disk.writes.flatMap((write) => write.liveRequestIds ?? [])).toHaveLength(1);
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);

  // Read-only takes no direct edits.
  await userEvent.click(screen.getByRole("button", { name: "Read-only" }));
  const viewing = await readSlides();
  expect(
    await liveEdit("applyEdits", {
      expectVersion: viewing.version,
      steps: [{ op: "setSlideNotes", slide: 1, text: "x" }],
    }),
  ).toMatchObject({ status: "stale_target", reason: "viewing" });
});

it("restores the active slide and selected shape when the deck reopens", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mountStudio();
    await waitForStudio(screen);
    const note = await shapeId(2, "Ghi chú");
    expect((await liveEdit("selectShape", { slide: 2, shapeId: note })).status).toBe("applied");
    await expect
      .poll(() => fileView()?.selection, { timeout: 5_000 })
      .toBe(`Slide 2 › Ghi chú (${note}): “Chi phí ổn định”`);
    expect(fileView()?.slide).toBe(2);
  }
  // A relaunch hydrates shared file state without the previous connection's presence.
  const { selection: _selection, ...shared } = fileView()!;
  useWorkFileViewStore.getState().clearThreadFiles(threadRef);
  useWorkFileViewStore.getState().updateFileView(threadRef, RELATIVE_PATH, shared);
  expect(fileView()?.selection).toBeUndefined();
  await using reopened = await mountStudio();
  await waitForStudio(reopened);
  await expect.element(reopened.getByText("Selected: Ghi chú")).toBeVisible();
  await expect.poll(() => fileView()?.slide).toBe(2);
  expect(fileView()?.selection).toMatch(/^Slide 2 › Ghi chú \(/u);
  expect(
    reopened.container
      .querySelector("[data-work-slides-counter]")
      ?.getAttribute("data-work-slides-counter"),
  ).toBe("2/3");
  // The agent's read knows where the person is.
  expect((await readSlides()).selected).toMatchObject({ slide: 2 });
});

it("saves an acknowledged live edit when the deck closes before autosave", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const read = await readSlides();
  const result = await liveEdit(
    "applyEdits",
    {
      expectVersion: read.version,
      steps: [{ op: "setSlideNotes", slide: 3, text: "Đóng trước khi lưu" }],
    },
    { requestId: "close-live" },
  );
  expect(result.status).toBe("applied");
  await screen.unmount();
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBe(1);
  expect(disk.writes[0]?.liveRequestIds).toEqual(["close-live"]);
  const verified = (await commands.officeVerifyPptx(bytesToBase64(disk.bytes))) as {
    outline: unknown;
  };
  expect(JSON.stringify(verified.outline)).toContain("Cảm ơn");
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
  await using reopened = await mountStudio("r2");
  await waitForStudio(reopened);
  expect((await readSlides({ slides: [3] })).slides[0]!.notes).toBe("Đóng trước khi lưu");
});

it("keeps a conflicting deck draft and its live id across a tab switch, comparing slide by slide", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mountStudio();
    await waitForStudio(screen);
    const read = await readSlides();
    expect(
      await liveEdit(
        "applyEdits",
        {
          expectVersion: read.version,
          steps: [{ op: "replaceText", slide: 3, shape: "Kết luận", text: "Mine" }],
        },
        { requestId: "draft-live" },
      ),
    ).toMatchObject({ status: "applied" });
    disk.bytes = await makeDeck([
      {
        shapes: [
          {
            name: "Kết luận",
            paragraphs: ["Newer"],
            x: 0,
            y: 0,
            width: 4_000_000,
            height: 800_000,
          },
        ],
      },
    ]);
    expect((await broker.editor!.flush()).status).toBe("conflict");
  }
  await using _reopened = await mountStudio("r2");
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByRole("button", { name: "Use the newer file" })).toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "See changes" }));
  await expect.element(dialog.getByText("Slide 3: Mine")).toBeVisible();
  await expect.element(dialog.getByText("Slide 1: Newer")).toBeVisible();
  expect(disk.writes).toHaveLength(0);
  const newer = await sha256Hex(disk.bytes);
  await userEvent.click(dialog.getByRole("button", { name: "Keep mine" }));
  await waitForSave(1);
  expect(disk.writes[0]).toMatchObject({ expectedSha256: newer, liveRequestIds: ["draft-live"] });
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
  expect(await shapeText(3, "Kết luận")).toBe("Mine");
});

it("adds, duplicates and deletes slides with a confirmation when canvas editing is on", async () => {
  await using _session = await studioSession({ canvasEditing: true });
  await using screen = await mountStudio();
  await waitForStudio(screen);
  const before = await readSlides();
  expect(before.slideCount).toBe(3);
  const counter = () =>
    screen.container
      .querySelector("[data-work-slides-counter]")
      ?.getAttribute("data-work-slides-counter");
  await userEvent.click(screen.getByRole("button", { name: "Duplicate slide" }));
  await expect.poll(async () => (await readSlides()).slideCount).toBe(4);
  await waitForSave(1);
  expect(readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary)).toEqual([
    { kind: "layout", target: "Slide 2", action: "insert" },
  ]);
  resetQueuedWorkUserEditsForTests();
  expect((await liveEdit("goToSlide", { slide: 1 })).status).toBe("applied");
  await expect.poll(counter).toBe("1/4");
  await userEvent.click(screen.getByRole("button", { name: "Next slide" }));
  await expect.poll(counter).toBe("2/4");
  await expect.poll(() => fileView()?.slide).toBe(2);
  await userEvent.click(
    screen.container.querySelector<HTMLButtonElement>("[data-work-slides-delete]")!,
  );
  const dialog = page.getByRole("dialog");
  await expect.element(dialog.getByText("Delete slide 2?")).toBeVisible();
  await expect
    .element(
      dialog.getByText("This removes the slide and its speaker notes from the presentation."),
    )
    .toBeVisible();
  await userEvent.click(dialog.getByRole("button", { name: "Delete slide" }));
  await expect.poll(async () => (await readSlides()).slideCount).toBe(3);
  await waitForSave(2);
  // The copy of slide 1 is gone again: one layout entry, nothing else.
  expect(readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary)).toEqual([
    { kind: "layout", target: "Slide 2", action: "delete" },
  ]);
});

it("keeps the read-only presentation viewer when the flag is off (the default)", async () => {
  await using _session = await studioSession({ flag: undefined });
  const rendered = filePreviewRenderer(
    {
      environmentId,
      threadRef,
      resource: { _tag: "media-file", threadId, path: `/workspace/${RELATIVE_PATH}` },
      cwd: "/workspace",
      relativePath: RELATIVE_PATH,
      revision: "r1",
      fallback: <p>Read-only viewer</p>,
    },
    "work",
  );
  // The seam falls through, so the panel renders upstream's read-only viewer.
  expect(rendered).toBeNull();
  expect(broker.editor).toBeUndefined();
});
