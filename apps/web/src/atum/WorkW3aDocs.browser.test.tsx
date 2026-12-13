import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import JSZip from "jszip";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import fixtureUrl from "../../test/fixtures/docx/python-docx-report.docx?url";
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
  resetWorkDocsStudioFallbacksForTests,
  setWorkDocsStudioFlagForTests,
  workDocsStudioFallbackCount,
} from "./studios/workDocsStudioFlag";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    blockExternalNetwork: () => Promise<void>;
    externalNetworkRequests: () => Promise<string[]>;
    localNetworkRequests: () => Promise<string[]>;
    officeVerifyDocx: (base64: string) => Promise<unknown>;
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
        relativePath: "Bao-cao.docx",
        resultSha256: await sha256Hex(bytes),
      });
    }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "light" }) as never,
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
const threadId = ThreadId.make("thread-w3a");
const threadRef = { environmentId, threadId };
const RELATIVE_PATH = "Bao-cao.docx";
const VI_TEXT = "Doanh thu tăng trưởng ở mọi khu vực.";
const CJK_TEXT = "売上は全地域で増加。营收全面增长。營收全面成長。";

async function documentXml(bytes: Uint8Array) {
  return (await JSZip.loadAsync(bytes)).file("word/document.xml")!.async("string");
}

/** The report fixture with its second paragraph in Vietnamese, Japanese and Chinese. */
async function multilingualFixture(): Promise<Uint8Array<ArrayBuffer>> {
  const bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  const next = xml.replace(
    /<w:t[^>]*>Revenue grew in every region\. <\/w:t>/u,
    `<w:t xml:space="preserve">${VI_TEXT} ${CJK_TEXT} Revenue grew in every region. </w:t>`,
  );
  expect(next).not.toBe(xml);
  zip.file("word/document.xml", next);
  return new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }));
}

function mountStudio(revision = "r1") {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:900px";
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

async function liveEdit(
  operation: string,
  payload: unknown,
  overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
) {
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
  }) as unknown as Promise<{
    status: string;
    reason?: string;
    editorVersion?: number;
    result?: never;
  }>;
}

async function paragraphs(): Promise<{
  version: string;
  paragraphs: Array<{ paraId: string; story: string; text: string }>;
}> {
  const response = await liveEdit("readParagraphs", { view: "accepted" });
  expect(response.status).toBe("applied");
  return response.result!;
}

async function waitForSave(count: number) {
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(count);
  await expect.poll(() => broker.editor?.dirty, { timeout: 15_000 }).toBe(false);
}

/** Each test's environment: the flag, a fresh file and journal, and the network guard. */
async function studioSession(options?: { readonly flag?: boolean | undefined }) {
  await commands.blockExternalNetwork();
  setWorkDocsStudioFlagForTests(options === undefined ? true : options.flag);
  resetWorkDocsStudioFallbacksForTests();
  resetQueuedWorkUserEditsForTests();
  useWorkFileViewStore.getState().clearThreadFiles(threadRef);
  disk.bytes = await multilingualFixture();
  disk.writes = [];
  broker.editor = undefined;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkDocsStudioFlagForTests(undefined);
      resetQueuedWorkUserEditsForTests();
      expect(
        (await commands.externalNetworkRequests()).filter(
          (url) => url !== "https://fonts.googleapis.com/css2?family=Probe",
        ),
      ).toEqual([]);
    },
  };
}

it("opens a Vietnamese and CJK document offline, types, formats and saves a clean round trip", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await expect
    .poll(() => screen.container.querySelector("[data-work-docs-studio]"), { timeout: 15_000 })
    .not.toBeNull();
  await expect.element(screen.getByText(VI_TEXT, { exact: false }).first()).toBeVisible();
  await expect
    .element(screen.getByText("売上は全地域で増加", { exact: false }).first())
    .toBeVisible();
  await expect.poll(() => broker.editor?.liveEdit !== undefined).toBe(true);
  // Mounted through the Work seam as the studio, not the backup editor or the viewer.
  expect(screen.container.querySelector("[data-work-docx-editor]")).toBeNull();
  expect(screen.container.textContent).not.toContain("Read-only viewer");
  expect(workDocsStudioFallbackCount()).toBe(0);

  // Type at the end of the heading.
  const heading = screen.getByText("Quarterly Report").first();
  // The page canvas takes the pointer; click where the heading's text is painted.
  await userEvent.click(heading, { force: true });
  await userEvent.keyboard("{End} Xin chào 你好");
  await waitForSave(1);
  expect(await documentXml(disk.bytes)).toContain("Xin chào 你好");
  expect(disk.writes[0]!.requestId).toMatch(/.+/u);

  // Bold a word through the studio toolbar.
  await userEvent.dblClick(screen.getByText("Highlights").first(), { force: true });
  await userEvent.click(page.getByRole("button", { name: /^bold/iu }).first());
  await waitForSave(2);
  const xml = await documentXml(disk.bytes);
  expect(xml).toMatch(/<w:b\/>[\s\S]*Highlights|Highlights[\s\S]*<w:b\/>/u);
  expect(xml).toContain(VI_TEXT);
  expect(xml).toContain(CJK_TEXT);

  // Typed journal entries for the saved manual edits (plan 5.2).
  const journal = readQueuedWorkUserEditsForTests(threadRef);
  expect(journal.some((entry) => entry.summary.kind === "text")).toBe(true);
  expect(
    journal.some(
      (entry) => entry.summary.kind === "format" && entry.summary.properties.includes("bold"),
    ),
  ).toBe(true);
  expect(journal.find((entry) => entry.summary.kind === "text")?.summary).toMatchObject({
    diff: expect.stringContaining("Xin chào 你好"),
  });

  // The saved file reopens with its structure intact (BetterOffice office_verify).
  const verified = (await commands.officeVerifyDocx(bytesToBase64(disk.bytes))) as {
    reopened: boolean;
    structure: { ok: boolean; lost: unknown[] };
  };
  expect(verified.reopened).toBe(true);
  expect(verified.structure.ok).toBe(true);
  expect(verified.structure.lost).toEqual([]);

  // BO-1..BO-3 in Chromium: workers, WebAssembly and fonts never left the test server.
  // (The guard's own probes, from this file or one running beside it, are the only entries.)
  expect(
    (await commands.externalNetworkRequests()).filter((url) => !/[?&]family=probe/iu.test(url)),
  ).toEqual([]);
  const external = performance
    .getEntriesByType("resource")
    .map((entry) => entry.name)
    .filter((name) => !name.startsWith(location.origin) && !/^(data|blob):/u.test(name));
  expect(external).toEqual([]);
  // ...and came from the bundled packages: the editor worker (BO-1), its WebAssembly engines
  // (BO-2), and the Latin and CJK font packs the Vietnamese, Japanese and Chinese text uses (BO-3).
  const local = await commands.localNetworkRequests();
  expect(local.some((url) => /docxWorker\.mjs/u.test(url))).toBe(true);
  expect(local.some((url) => /docx_edit_bg\.wasm/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-cjk\/assets\/NotoSansJP-/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-cjk\/assets\/NotoSansSC-/u.test(url))).toBe(true);
  expect(local.some((url) => /fonts-latin\/assets\//u.test(url))).toBe(true);
  // The guard is live: a request that would leave the machine is refused and recorded.
  await fetch("https://fonts.googleapis.com/css2?family=Probe").catch(() => undefined);
  expect(await commands.externalNetworkRequests()).toContain(
    "https://fonts.googleapis.com/css2?family=Probe",
  );
});

it("reports the settled selection and applies live edits bound to version, path and selection", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await expect.poll(() => broker.editor?.liveEdit !== undefined, { timeout: 15_000 }).toBe(true);
  await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();

  // selection-settle -> the panel selection: paragraph id plus its first 200 characters.
  await userEvent.click(screen.getByText(VI_TEXT, { exact: false }).first(), { force: true });
  await expect
    .poll(
      () =>
        selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, threadRef, RELATIVE_PATH)
          ?.selection,
      { timeout: 5_000 },
    )
    .toMatch(/^paragraph body:p1: Doanh thu tăng trưởng/u);
  const selection = selectWorkFileViewState(
    useWorkFileViewStore.getState().byFileKey,
    threadRef,
    RELATIVE_PATH,
  )!.selection!;
  expect(selection.length).toBeLessThanOrEqual("paragraph body:p1: ".length + 200);

  const before = await paragraphs();
  const heading = before.paragraphs[0]!;
  const step = {
    op: "insertText",
    target: { kind: "paragraph", story: heading.story, paraId: heading.paraId },
    at: "end",
    text: " (Live)",
  };
  const versionBefore = broker.editor!.editorVersion!;

  // Stale bindings answer STALE_TARGET and change nothing.
  for (const [overrides, reason] of [
    [{ expectedVersion: versionBefore + 5 }, "version"],
    [{ relativePath: "Other.docx" }, "path"],
    [{ baseSha256: "0".repeat(64) }, "base"],
    [{ selection: "paragraph body:p0: Quarterly Report" }, "selection"],
  ] as const) {
    expect(
      await liveEdit("applyEdits", { expectVersion: before.version, steps: [step] }, overrides),
    ).toMatchObject({ status: "stale_target", reason });
  }
  expect(
    await liveEdit("applyEdits", { expectVersion: "stale-engine-version", steps: [step] }),
  ).toMatchObject({ status: "stale_target", reason: "version" });
  expect((await paragraphs()).paragraphs[0]!.text).toBe("Quarterly Report");

  expect(await liveEdit("findText", { text: "Quarterly" })).toMatchObject({
    status: "applied",
    result: { ok: true, matches: [{ text: "Quarterly" }] },
  });
  expect(
    await liveEdit("validateEdits", { expectVersion: before.version, steps: [step] }),
  ).toMatchObject({
    status: "applied",
    result: { ok: true },
  });
  expect(await liveEdit("validateEdits", { expectVersion: "old", steps: [step] })).toMatchObject({
    status: "stale_target",
    reason: "version",
  });

  // A verified live transaction in Editing mode, bound to the sending window's selection.
  const requestId = "live-apply-1";
  const applied = await liveEdit(
    "applyEdits",
    { expectVersion: before.version, steps: [step] },
    { requestId, selection },
  );
  expect(applied).toMatchObject({ status: "applied", editorVersion: versionBefore + 1 });
  expect(broker.reportedVersion).toBe(applied.editorVersion);
  await expect.element(screen.getByText("Quarterly Report (Live)").first()).toBeVisible();
  await expect
    .element(page.getByText(/Applied in place\. Press (⌘|Ctrl\+)Z to undo\./u))
    .toBeVisible();
  // A replay of the same request id applies nothing a second time.
  expect(
    await liveEdit(
      "applyEdits",
      { expectVersion: before.version, steps: [step] },
      { requestId, expectedVersion: 0 },
    ),
  ).toMatchObject({ status: "applied", editorVersion: versionBefore + 1 });
  expect((await paragraphs()).paragraphs[0]!.text).toBe("Quarterly Report (Live)");

  // The autosave lists the live edit it contains (plan 5.5 reconciliation proof).
  await waitForSave(1);
  expect(disk.writes.at(-1)!.liveRequestIds).toEqual([requestId]);
  // The live edit is the assistant's: no journal entry for it.
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);

  // One Cmd+Z undoes the whole transaction.
  await userEvent.click(screen.getByText(VI_TEXT, { exact: false }).first(), { force: true });
  await userEvent.keyboard("{ControlOrMeta>}z{/ControlOrMeta}");
  await expect.poll(async () => (await paragraphs()).paragraphs[0]!.text).toBe("Quarterly Report");
  expect((await paragraphs()).paragraphs[1]!.text).toContain(VI_TEXT);
  expect((await broker.editor!.flush()).status).toBe("clean");
});

it("shows proposals as tracked changes with Accept and Reject in Suggesting mode", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await expect.poll(() => broker.editor?.liveEdit !== undefined, { timeout: 15_000 }).toBe(true);
  await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();

  await userEvent.click(screen.getByRole("radio", { name: "Suggesting" }));
  await expect
    .poll(() =>
      screen.container.querySelector("[data-work-docs-studio]")?.getAttribute("data-mode"),
    )
    .toBe("suggesting");

  const read = await paragraphs();
  const target = read.paragraphs.find((paragraph) => paragraph.text.includes("Revenue grew"))!;
  expect(
    await liveEdit("proposeChanges", {
      expectVersion: read.version,
      proposals: [
        { paraId: target.paraId, search: "Revenue grew", replaceWith: "Revenue rose" },
        { paraId: read.paragraphs[0]!.paraId, search: "Quarterly", replaceWith: "Annual" },
      ],
    }),
  ).toMatchObject({ status: "applied" });

  const bar = screen.getByRole("region", { name: "Tracked changes" });
  await expect.element(bar).toBeVisible();
  await expect.element(bar.getByText("2 pending suggestions")).toBeVisible();

  // Accept the first, reject the second.
  await userEvent.click(bar.getByRole("button", { name: "Accept", exact: true }));
  await expect.element(bar.getByText("1 pending suggestion")).toBeVisible();
  await userEvent.click(bar.getByRole("button", { name: "Reject", exact: true }));
  await expect.element(bar.getByText("All suggestions reviewed")).toBeVisible();

  const after = await paragraphs();
  const texts = after.paragraphs.map((paragraph) => paragraph.text).join("\n");
  expect(texts).toContain("Revenue rose in every region.");
  expect(texts).not.toContain("Revenue grew");
  expect(texts).toContain("Quarterly Report");
  expect(texts).not.toContain("Annual Report");

  // Accept all asks first.
  const again = await paragraphs();
  await liveEdit("proposeChanges", {
    expectVersion: again.version,
    proposals: [{ paraId: again.paragraphs[0]!.paraId, search: "Report", replaceWith: "Review" }],
  });
  await expect.element(bar.getByText("1 pending suggestion")).toBeVisible();
  await userEvent.click(bar.getByRole("button", { name: "Accept all" }));
  await expect.element(page.getByText("Accept all suggestions?")).toBeVisible();
  await userEvent.click(page.getByRole("button", { name: "Accept all" }).last());
  await expect.poll(async () => (await paragraphs()).paragraphs[0]!.text).toBe("Quarterly Review");

  // Comments: add one at the selection; the count follows.
  await userEvent.click(screen.getByText(VI_TEXT, { exact: false }).first(), { force: true });
  await userEvent.click(screen.getByRole("button", { name: "Add comment" }));
  await userEvent.fill(screen.getByPlaceholder("Add a comment…"), "Kiểm tra số liệu");
  await userEvent.click(screen.getByRole("button", { name: "Post" }));
  await expect
    .poll(() => screen.container.querySelector("[data-work-docs-comments-toggle]")?.textContent)
    .toContain("1");
  expect(
    screen.container
      .querySelector("[data-work-docs-comments-toggle]")
      ?.getAttribute("aria-description"),
  ).toBe("1 comment");

  // Viewing mode takes no direct edits.
  await userEvent.click(screen.getByRole("radio", { name: "Viewing" }));
  const viewing = await paragraphs();
  expect(
    await liveEdit("applyEdits", {
      expectVersion: viewing.version,
      steps: [
        {
          op: "insertText",
          target: { kind: "paragraph", story: "body", paraId: viewing.paragraphs[0]!.paraId },
          at: "end",
          text: "!",
        },
      ],
    }),
  ).toMatchObject({ status: "stale_target", reason: "viewing" });
  expect((await broker.editor!.flush()).status).toBe("clean");
});

it("saves an acknowledged live edit when the document closes before autosave", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
  const before = await paragraphs();
  const heading = before.paragraphs[0]!;
  const result = await liveEdit(
    "applyEdits",
    {
      expectVersion: before.version,
      steps: [
        {
          op: "insertText",
          target: { kind: "paragraph", story: heading.story, paraId: heading.paraId },
          at: "end",
          text: " before close",
        },
      ],
    },
    { requestId: "close-live" },
  );
  expect(result.status).toBe("applied");
  await screen.unmount();
  await expect.poll(() => disk.writes.length).toBe(1);
  expect(disk.writes[0]?.liveRequestIds).toEqual(["close-live"]);
  expect(await documentXml(disk.bytes)).toContain("before close");
  expect(readQueuedWorkUserEditsForTests(threadRef)).toEqual([]);
});

it("reopens a conflicted manual draft and keeps the newer disk bytes until a choice", async () => {
  await using _session = await studioSession();
  await using screen = await mountStudio();
  const heading = screen.getByText("Quarterly Report").first();
  await expect.element(heading).toBeVisible();
  await userEvent.click(heading, { force: true });
  await userEvent.keyboard("{End} manual draft");
  await expect.poll(() => broker.editor?.dirty).toBe(true);
  disk.bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  const newer = await sha256Hex(disk.bytes);
  await screen.unmount();
  await using reopened = await mountStudio();
  await expect.element(reopened.getByText("Quarterly Report manual draft").first()).toBeVisible();
  await expect.element(page.getByRole("button", { name: "Keep mine" }).last()).toBeVisible();
  expect(disk.writes).toHaveLength(0);
  expect(await sha256Hex(disk.bytes)).toBe(newer);
  await userEvent.click(page.getByRole("button", { name: "Keep mine" }).last());
  await waitForSave(1);
  expect(disk.writes[0]?.expectedSha256).toBe(newer);
  expect(await documentXml(disk.bytes)).toContain("manual draft");
  expect(readQueuedWorkUserEditsForTests(threadRef)).toContainEqual(
    expect.objectContaining({
      summary: expect.objectContaining({
        kind: "text",
        diff: expect.stringContaining("manual draft"),
      }),
    }),
  );
});

it("keeps the EigenPal editor when the flag is off (the default)", async () => {
  await using _session = await studioSession({ flag: undefined });
  await using screen = await mountStudio();
  await expect
    .poll(() => screen.container.querySelector("[data-work-docx-editor]"), { timeout: 15_000 })
    .not.toBeNull();
  expect(screen.container.querySelector("[data-work-docs-studio]")).toBeNull();
  expect(screen.container.querySelector("[data-work-docs-backup-notice]")).toBeNull();
  const heading = screen.getByText("Quarterly Report").first();
  await expect.element(heading).toBeVisible();
  await userEvent.click(heading);
  await userEvent.keyboard("{End} kept");
  await expect.poll(() => disk.writes.length, { timeout: 15_000 }).toBeGreaterThanOrEqual(1);
  expect(await documentXml(disk.bytes)).toContain("kept");
});
