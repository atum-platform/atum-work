/**
 * Work's HTML design studio end to end in Chromium (plan 6.3 G-2 to G-7): real sandboxed frames
 * loaded from signed-URL stand-ins with the exact response headers (preview policy, or the
 * per-response nonce policy for `file-edit`), the vendored bridge, and fixtures R and S.
 */
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { FILE_PREVIEW_SCROLL_SCRIPT } from "@t3tools/shared/htmlRender";
import {
  buildWorkDesignEditDocument,
  WORK_DESIGN_PREVIEW_CSP,
  workDesignEditCsp,
} from "@t3tools/shared/workDesignEdit";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { commands, page, userEvent } from "vite-plus/test/browser";
import "~/index.css";

import fixtureR from "../../test/fixtures/design/fixture-r.html?raw";
import fixtureS from "../../test/fixtures/design/fixture-s.html?raw";
import styleCss from "../../test/fixtures/design/style.css?raw";
import stallUrl from "../../test/fixtures/design/img/stall.png?url";
import stall2Url from "../../test/fixtures/design/img/stall-2.png?url";
import { render } from "../../test/render";

import { sha256Hex } from "~/components/files/artifactFileSync";
import { BrowserDocumentFrame } from "~/components/files/BrowserDocumentFrame";
import { workWorkspaceAssetResource as workspaceAssetResource } from "./workFilePreviewMode";
import { WORK_DESIGN_STUDIO_FLAG } from "./design-studio/workDesignStudioFlag";
import { filePreviewRenderer } from "./seams";
import { getWorkEditorReload } from "./workVersionHistory";
import {
  readQueuedWorkUserEditsForTests,
  resetQueuedWorkUserEditsForTests,
  selectWorkFileViewState,
  useWorkFileViewStore,
} from "./workPanel";

declare module "vite-plus/test/browser" {
  interface BrowserCommands {
    blockExternalNetwork: () => Promise<void>;
    externalNetworkRequests: () => Promise<string[]>;
    insertText: (text: string) => Promise<void>;
    designServe: (
      routes: Record<
        string,
        { status: number; headers: Record<string, string>; bodyBase64: string }
      >,
    ) => Promise<void>;
    designFrame: (
      match: string,
      action:
        | { readonly kind: "click"; readonly selector: string }
        | { readonly kind: "press"; readonly key: string }
        | { readonly kind: "evaluate"; readonly expression: string },
    ) => Promise<unknown>;
    designFrameUrls: () => Promise<string[]>;
    desktopDesignGate: (base64: string, format: "html" | "svg") => Promise<string>;
  }
}

const disk = vi.hoisted(() => ({
  files: new Map<string, Uint8Array>(),
  page: "Spring Market.html",
  /** When set, the edit rendering is built from these bytes instead of the file (stale frame). */
  frameOverride: null as Uint8Array | null,
  failNextSave: false,
  writes: [] as Array<{ readonly expectedSha256: string | undefined; readonly bytes: Uint8Array }>,
  serve: async () => undefined as void,
}));

// The "server": projects.writeFile with its stale-write rule, then the new bytes are served.
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Keep signed asset and file writes in the fixture while Chromium runs the real editor.
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    async (request: {
      readonly input: { readonly contents: string; readonly expectedSha256?: string };
    }) => {
      if (disk.failNextSave) {
        disk.failNextSave = false;
        throw new Error("Temporary write failure");
      }
      const current = disk.files.get(disk.page)!;
      if (request.input.expectedSha256 !== (await sha256Hex(current))) {
        return AsyncResult.failure(
          (await import("effect/Cause")).fail({
            _tag: "ProjectWriteFileError",
            failure: "stale_file",
          }) as never,
        );
      }
      const bytes = Uint8Array.from(atob(request.input.contents), (char) => char.charCodeAt(0));
      disk.files.set(disk.page, bytes);
      disk.writes.push({ expectedSha256: request.input.expectedSha256, bytes });
      await disk.serve();
      return AsyncResult.success({ relativePath: disk.page, resultSha256: await sha256Hex(bytes) });
    }) as never,
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Keep signed asset and file writes in the fixture while Chromium runs the real editor.
vi.mock(import("./design-studio/workDesignTransport"), async (original) => ({
  ...(await original()),
  useWorkDesignTransport: () => ({
    editGrant: async () => {
      const bytes = disk.files.get(disk.page)!.slice();
      return { grant: "g", sourceSha256: await sha256Hex(bytes), bytes };
    },
  }),
}));
// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- Keep signed asset and file writes in the fixture while Chromium runs the real editor.
vi.mock(import("./workPanelTransport"), async (original) => ({
  ...(await original()),
  attachWorkEditor: () => ({
    refresh: () => undefined,
    rebind: () => undefined,
    dispose: () => undefined,
  }),
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3c-design");
const threadRef = { environmentId, threadId };
const TOKEN = "tok";
const encoder = new TextEncoder();
const decoder = new TextDecoder();
const text = () => decoder.decode(disk.files.get(disk.page)!);
const pathFor = (name: string) =>
  `/__design/${TOKEN}/${name.split("/").map(encodeURIComponent).join("/")}`;
const previewSrc = () => `${location.origin}${pathFor(disk.page)}?workspace-revision=r1`;
const EDIT_MATCH = "atum-render=file-edit";
const PREVIEW_MATCH = "?workspace-revision=r1";

function base64(bytes: Uint8Array): string {
  let binary = "";
  for (const byte of bytes) binary += String.fromCharCode(byte);
  return btoa(binary);
}

/** Serves every file as the asset route does: preview with the scroll script, edit stamped. */
async function serve(): Promise<void> {
  const routes: Record<
    string,
    { status: number; headers: Record<string, string>; bodyBase64: string }
  > = {};
  for (const [name, bytes] of disk.files) {
    if (!name.endsWith(".html")) {
      routes[pathFor(name)] = {
        status: 200,
        headers: { "content-type": name.endsWith(".css") ? "text/css" : "image/png" },
        bodyBase64: base64(bytes),
      };
      continue;
    }
    const preview = new Uint8Array([...bytes, ...encoder.encode(FILE_PREVIEW_SCROLL_SCRIPT)]);
    routes[`${pathFor(name)}?workspace-revision=r1`] = {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": WORK_DESIGN_PREVIEW_CSP,
        "cache-control": "no-store",
      },
      bodyBase64: base64(preview),
    };
    const frameBytes = name === disk.page && disk.frameOverride ? disk.frameOverride : bytes;
    const nonce = base64(crypto.getRandomValues(new Uint8Array(18))).replace(/[+/=]/gu, "x");
    routes[`${pathFor(name)}?workspace-revision=r1&atum-render=file-edit&atum-edit-grant=g`] = {
      status: 200,
      headers: {
        "content-type": "text/html; charset=utf-8",
        "content-security-policy": workDesignEditCsp(nonce),
        "cache-control": "no-store",
      },
      bodyBase64: base64(
        encoder.encode(
          buildWorkDesignEditDocument({
            source: decoder.decode(frameBytes),
            sourceSha256: await sha256Hex(frameBytes),
            nonce,
          }),
        ),
      ),
    };
  }
  await commands.designServe(routes);
}

async function load(url: string): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(url)).arrayBuffer());
}

async function setFiles(page: string, html: string): Promise<void> {
  disk.page = page;
  disk.files = new Map([
    [page, encoder.encode(html)],
    ["style.css", encoder.encode(styleCss)],
    ["img/stall.png", await load(stallUrl)],
    ["img/stall-2.png", await load(stall2Url)],
  ]);
  disk.writes = [];
  disk.frameOverride = null;
  disk.failNextSave = false;
  disk.serve = serve;
  await serve();
}

function mount(draft = false) {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:1100px;height:760px";
  const src = previewSrc();
  return render(
    filePreviewRenderer(
      {
        environmentId,
        threadRef,
        resource: workspaceAssetResource({
          kind: "workspace-file",
          workMode: true,
          threadRef,
          draft,
          workspaceRoot: "/workspace",
          absolutePath: `/workspace/${disk.page}`,
        }),
        cwd: "/workspace",
        relativePath: disk.page,
        revision: "r1",
        previewSrc: src,
        documentKey: `doc:${disk.page}`,
        title: disk.page,
        canEdit: true,
        fallback: (
          <BrowserDocumentFrame src={src} title={disk.page} pdf={false} documentKey="preview" />
        ),
      },
      "work",
    ),
    { container, router: false },
  );
}

const frameEval = (match: string, expression: string) =>
  commands.designFrame(match, { kind: "evaluate", expression });

async function waitForFrame(match: string, expression: string, expected: unknown) {
  await vi.waitFor(
    async () => {
      const urls = await commands.designFrameUrls();
      expect(urls.some((url) => url.includes(match))).toBe(true);
      expect(await frameEval(match, expression)).toEqual(expected);
    },
    { timeout: 8_000, interval: 100 },
  );
}

async function editHeadline(value: string) {
  await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "h1" });
  await commands.designFrame(EDIT_MATCH, { kind: "press", key: "ControlOrMeta+a" });
  await commands.insertText(value);
  await commands.designFrame(EDIT_MATCH, { kind: "press", key: "Enter" });
}

async function setInspectorField(label: string, value: string) {
  const field = page.getByLabelText(label, { exact: true });
  await userEvent.clear(field);
  await userEvent.fill(field, value);
  await userEvent.keyboard("{Enter}");
}

/** Each test's environment: the flag, a fresh journal, the files, and the network guard. */
async function designSession(pageName: string, html: string) {
  await commands.blockExternalNetwork();
  resetQueuedWorkUserEditsForTests();
  await setFiles(pageName, html);
  return {
    [Symbol.asyncDispose]: async () => {
      resetQueuedWorkUserEditsForTests();
      expect(await commands.externalNetworkRequests()).toEqual([]);
    },
  };
}

/** The studio's record of its last edit request (saved, unchanged, refused, runtime, dropped). */
function outcome(): { readonly kind: string; readonly seq: number } {
  const root = document.querySelector<HTMLElement>("[data-work-design-studio]");
  return {
    kind: root?.dataset.workDesignOutcome ?? "",
    seq: Number(root?.dataset.workDesignOutcomeSeq ?? "0"),
  };
}

async function nextOutcome(after: number, kind: string) {
  await vi.waitFor(
    () => {
      const current = outcome();
      expect(current.seq).toBeGreaterThan(after);
      expect(current.kind).toBe(kind);
    },
    { timeout: 8_000 },
  );
}

it("fixture R in a fresh draft: preview runs page scripts, edit runs only the bridge, and relative assets load in both", async () => {
  await using _session = await designSession("Spring Market.html", fixtureR);
  const sha = await sha256Hex(disk.files.get(disk.page)!);
  {
    await using _screen = await mount(true);
    // Preview: upstream's frame, page scripts run, no bridge, the stylesheet and image load.
    await waitForFrame(PREVIEW_MATCH, "document.documentElement.dataset.pageScript ?? null", "ran");
    expect(
      await frameEval(PREVIEW_MATCH, "!!document.querySelector('[data-od-edit-bridge]')"),
    ).toBe(false);
    const previewColor = await frameEval(
      PREVIEW_MATCH,
      "getComputedStyle(document.querySelector('h1')).color",
    );
    expect(previewColor).toBe("rgb(13, 79, 108)");
    await waitForFrame(PREVIEW_MATCH, "document.querySelector('img').naturalWidth", 16);

    // A page script in preview forges an edit message with the right hash: nothing changes.
    await frameEval(
      PREVIEW_MATCH,
      `window.parent.postMessage({ type: "od-edit-text-commit", id: "path-0-0", value: "Forged", sourceSha256: "${sha}" }, "*"); 1`,
    );
    // (Checked below: the first write the studio makes is the person's own headline.)

    // Edit: the same signed URL with the file-edit intent; the page's own script does not run.
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForFrame(
      EDIT_MATCH,
      "document.documentElement.hasAttribute('data-od-edit-mode')",
      true,
    );
    expect(
      await frameEval(EDIT_MATCH, "document.documentElement.dataset.pageScript ?? null"),
    ).toBeNull();
    expect(
      await frameEval(
        EDIT_MATCH,
        "document.querySelector('h1').getAttribute('data-od-source-path')",
      ),
    ).toBe("path-0-0");
    // G-3: rendered identically, relative stylesheet and image resolved under the same grant.
    expect(
      await frameEval(EDIT_MATCH, "getComputedStyle(document.querySelector('h1')).color"),
    ).toBe(previewColor);
    await waitForFrame(EDIT_MATCH, "document.querySelector('img').naturalWidth", 16);
    await expect.element(page.getByText("Editable in Work only")).toBeVisible();

    // A message from any other window is ignored, even with the right hash.
    window.postMessage(
      { type: "od-edit-text-commit", id: "path-0-0", value: "Forged", sourceSha256: sha },
      "*",
    );

    // Headline, typed into the page.
    await editHeadline("Summer Market");
    await vi.waitFor(() => expect(text()).toContain("<h1>Summer Market</h1>"), { timeout: 8_000 });
    // Neither forged message wrote anything: the first write is this edit, on the original bytes.
    expect(disk.writes[0]!.expectedSha256).toBe(sha);
    expect(disk.writes.some((write) => decoder.decode(write.bytes).includes("Forged"))).toBe(false);
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Summer Market");

    // Colour, from the inspector, on the selected headline.
    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "h1" });
    await expect.element(page.getByText("Selected: Summer Market")).toBeVisible();
    await setInspectorField("Text color", "#c0392b");
    await vi.waitFor(() => expect(text()).toContain('style="color: rgb(192, 57, 43);"'), {
      timeout: 8_000,
    });

    // Image: only a file beside the page, under the same grant.
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').style.color", "rgb(192, 57, 43)");
    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "img" });
    await setInspectorField("Image source", "https://cdn.example/x.png");
    await page.getByRole("button", { name: "Replace image" }).click();
    await expect
      .element(
        page.getByText("That edit couldn’t be applied to this page. Your file wasn’t changed."),
      )
      .toBeVisible();
    expect(text()).not.toContain("cdn.example");
    await waitForFrame(
      EDIT_MATCH,
      "document.documentElement.hasAttribute('data-od-edit-mode')",
      true,
    );
    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "img" });
    await setInspectorField("Image source", "img/stall-2.png");
    await page.getByRole("button", { name: "Replace image" }).click();
    await vi.waitFor(() => expect(text()).toContain('src="img/stall-2.png"'), { timeout: 8_000 });
    await waitForFrame(
      EDIT_MATCH,
      "[document.querySelector('img').getAttribute('src'), document.querySelector('img').naturalWidth]",
      ["img/stall-2.png", 16],
    );

    // Zero stamps reach disk; typed journal entries; a bounded selection report.
    expect(text()).not.toMatch(/data-od-/u);
    const journal = readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary.kind);
    expect(journal).toEqual(["text", "format", "format"]);
    const view = selectWorkFileViewState(
      useWorkFileViewStore.getState().byFileKey,
      threadRef,
      disk.page,
    );
    expect(view?.selection).toMatch(/^<img> path-0-2: <img /u);
    await vi.waitFor(() =>
      expect(
        selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, threadRef, disk.page)
          ?.selection,
      ).toContain("img/stall-2.png"),
    );

    // Undo and redo are file writes bound to the shown revision.
    const edited = text();
    await page.getByRole("button", { name: /^Undo last edit/u }).click();
    await vi.waitFor(() => expect(text()).toContain('src="img/stall.png"'), { timeout: 8_000 });
    await page.getByRole("button", { name: /^Redo/u }).click();
    await vi.waitFor(() => expect(text()).toBe(edited), { timeout: 8_000 });

    // Fixture R never settles as HTML, and the gate does not touch the file.
    const before = await sha256Hex(disk.files.get(disk.page)!);
    expect(await commands.desktopDesignGate(base64(disk.files.get(disk.page)!), "html")).toBe(
      "invalid",
    );
    expect(await sha256Hex(disk.files.get(disk.page)!)).toBe(before);
  }

  // Close and reopen: the edits are in the file and the image still loads.
  {
    await using _reopened = await mount();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Summer Market");
    await waitForFrame(EDIT_MATCH, "document.querySelector('img').naturalWidth", 16);
    expect(
      await frameEval(EDIT_MATCH, "getComputedStyle(document.querySelector('h1')).color"),
    ).toBe("rgb(192, 57, 43)");
  }
});

it("fixture S: headline, colour and spacing edits keep Desktop's settlement format; a no-op changes no byte", async () => {
  await using _session = await designSession("Launch Flyer.html", fixtureS);
  {
    await using _screen = await mount();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForFrame(
      EDIT_MATCH,
      "document.documentElement.hasAttribute('data-od-edit-mode')",
      true,
    );
    await editHeadline("Summer Launch");
    await vi.waitFor(() => expect(text()).toContain(">Summer Launch</h1>"), { timeout: 8_000 });
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Summer Launch");

    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "h1" });
    await setInspectorField("Text color", "#c0392b");
    await vi.waitFor(() => expect(text()).toContain("color: rgb(192, 57, 43);"), {
      timeout: 8_000,
    });

    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').style.color", "rgb(192, 57, 43)");
    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "main > p" });
    await setInspectorField("Padding", "8px 12px");
    await vi.waitFor(() => expect(text()).toContain("padding: 8px 12px;"), { timeout: 8_000 });

    const edited = disk.files.get(disk.page)!;
    expect(text()).not.toMatch(/data-od-/u);
    expect(text()).toContain('<meta charset="utf-8" />');
    expect(await commands.desktopDesignGate(base64(edited), "html")).toBe("ready 1200x1600");
    expect(readQueuedWorkUserEditsForTests(threadRef).map((entry) => entry.summary.kind)).toEqual([
      "text",
      "format",
      "format",
    ]);

    // A second edit that changes nothing writes nothing.
    const writes = disk.writes.length;
    await waitForFrame(EDIT_MATCH, "document.querySelector('main > p').style.padding", "8px 12px");
    await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "h1" });
    const before = outcome().seq;
    await setInspectorField("Text color", "#c0392b");
    await nextOutcome(before, "unchanged");
    expect(disk.writes).toHaveLength(writes);
    expect(disk.files.get(disk.page)).toEqual(edited);
  }

  // Close and reopen (a relaunch reads the same file): the edits are there, still settleable.
  resetQueuedWorkUserEditsForTests();
  {
    await using _reopened = await mount();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Summer Launch");
    expect(await frameEval(EDIT_MATCH, "document.querySelector('main > p').style.padding")).toBe(
      "8px 12px",
    );
  }
  expect(await commands.desktopDesignGate(base64(disk.files.get(disk.page)!), "html")).toBe(
    "ready 1200x1600",
  );
});

it("retries one pending edit, preserves undo and drops the selection on disk replacement", async () => {
  await using _session = await designSession("Launch Flyer.html", fixtureS);
  await using _screen = await mount();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Spring Launch");
  disk.failNextSave = true;
  await editHeadline("Retried Launch");
  const retry = page.getByRole("button", { name: "Retry save" });
  await expect.element(retry).toBeVisible();
  expect(readQueuedWorkUserEditsForTests(threadRef)).toHaveLength(0);
  expect(text()).toBe(fixtureS);
  await retry.click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Retried Launch");
  const undo = page.getByRole("button", { name: /^Undo last edit/u });
  await expect.element(undo).toBeEnabled();
  await undo.click();
  await vi.waitFor(() => expect(text()).toBe(fixtureS));
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Spring Launch");
  expect(readQueuedWorkUserEditsForTests(threadRef).map(({ summary }) => summary)).toMatchObject([
    { kind: "text", diff: "- Spring Launch\n+ Retried Launch" },
    { kind: "text", diff: "- Retried Launch\n+ Spring Launch" },
  ]);
  await commands.designFrame(EDIT_MATCH, { kind: "click", selector: "h1" });
  await expect.element(page.getByText("Selected: Spring Launch")).toBeVisible();
  disk.files.set(disk.page, encoder.encode(fixtureS.replace("Spring Launch", "New page")));
  await serve();
  await getWorkEditorReload(threadRef, disk.page)!.diskChanged();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "New page");
  await expect.element(page.getByText("Selected: Spring Launch")).not.toBeInTheDocument();
  expect(
    selectWorkFileViewState(useWorkFileViewStore.getState().byFileKey, threadRef, disk.page)
      ?.selection ?? "",
  ).toBe("");
  expect(disk.writes).toHaveLength(2);
});

it("discards the unsaved journal on conflict reload and keeps imported resources offline in edit", async () => {
  await using _session = await designSession("Launch Flyer.html", fixtureS);
  await using _screen = await mount();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Spring Launch");
  const replacement = fixtureR.replace(
    "</main>",
    '<img src="https://example.invalid/banner.png" /></main>',
  );
  disk.files.set(disk.page, encoder.encode(replacement));
  await serve();
  await editHeadline("Discarded draft");
  const dialog = page.getByRole("dialog");
  await dialog.getByRole("button", { name: "Use the newer file" }).click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Spring Market");
  await waitForFrame(EDIT_MATCH, "document.querySelector('img').naturalWidth", 16);
  expect(text()).toBe(replacement);
  await editHeadline("Summer Market");
  await vi.waitFor(() => expect(text()).toContain("<h1>Summer Market</h1>"));
  await nextOutcome(0, "saved");
  expect(readQueuedWorkUserEditsForTests(threadRef).map(({ summary }) => summary)).toMatchObject([
    { kind: "text", diff: "- Spring Market\n+ Summer Market" },
  ]);
});

it("restores the conflict when a tab closes with a draft and a newer file", async () => {
  await using _session = await designSession("Launch Flyer.html", fixtureS);
  const replacement = fixtureS.replace("Spring Launch", "Updated elsewhere");
  {
    await using _screen = await mount();
    await page.getByRole("button", { name: "Edit", exact: true }).click();
    await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Spring Launch");
    disk.files.set(disk.page, encoder.encode(replacement));
    await serve();
    await editHeadline("My draft");
    await expect.element(page.getByRole("dialog")).toBeVisible();
  }
  await using _reopened = await mount();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  const dialog = page.getByRole("dialog");
  await expect.element(dialog).toBeVisible();
  expect(text()).toBe(replacement);
  await dialog.getByRole("button", { name: "Keep mine" }).click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "My draft");
  expect(disk.writes).toHaveLength(1);
  expect(disk.writes[0]?.expectedSha256).toBe(await sha256Hex(encoder.encode(replacement)));
  expect(readQueuedWorkUserEditsForTests(threadRef)).toHaveLength(1);
});

it("drops edits from a frame showing another revision, without writing", async () => {
  await using _session = await designSession("Launch Flyer.html", fixtureS);
  // The frame shows an older revision than the file the studio holds.
  disk.frameOverride = encoder.encode(fixtureS.replace("Spring Launch", "Older Launch"));
  await serve();
  await using _screen = await mount();
  await page.getByRole("button", { name: "Edit", exact: true }).click();
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Older Launch");
  // A frame can post multiple bridge events per load. Wait for drops across the
  // revision mismatch, then verify a fresh edit is also dropped without writing.
  await nextOutcome(1, "dropped");
  await waitForFrame(EDIT_MATCH, "document.querySelector('h1').textContent", "Older Launch");
  const before = outcome().seq;
  await editHeadline("Should not land");
  await nextOutcome(before, "dropped");
  expect(disk.writes).toHaveLength(0);
  expect(text()).toBe(fixtureS);
});

it("leaves .svg and Code mode alone, and mounts nothing with the flag off", async () => {
  using _flag = { [Symbol.dispose]: () => localStorage.removeItem(WORK_DESIGN_STUDIO_FLAG) };
  const input = {
    environmentId,
    threadRef,
    resource: { _tag: "workspace-file" as const, threadId, path: "/workspace/Logo.svg" },
    cwd: "/workspace",
    relativePath: "Logo.svg",
    revision: "r1",
    previewSrc: "https://work.invalid/x",
    canEdit: true,
    fallback: <p>viewer</p>,
  };
  expect(filePreviewRenderer(input, "work")).toBeNull();
  const html = { ...input, relativePath: "Flyer.html" };
  expect(filePreviewRenderer(html, "code")).toBeNull();
  expect(filePreviewRenderer(html, "work")).not.toBeNull();
  localStorage.setItem(WORK_DESIGN_STUDIO_FLAG, "false");
  expect(filePreviewRenderer(html, "work")).toBeNull();
});
