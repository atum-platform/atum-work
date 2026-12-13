import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import JSZip from "jszip";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import "~/index.css";
import fixtureUrl from "../../../test/fixtures/docx/python-docx-report.docx?url";
import { render } from "../../../test/render";

import { selectWorkFileViewState, useWorkFileViewStore } from "~/atum/workPanel";
import { sha256Hex } from "./docxFileSync";

const disk = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: [] as { readonly bytes: Uint8Array; readonly expectedSha256: string | undefined }[],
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
      readonly input: { readonly contents: string; readonly expectedSha256?: string };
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
      disk.writes.push({ bytes, expectedSha256: request.input.expectedSha256 });
      return AsyncResult.success({ relativePath: "report.docx" });
    }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "light" }) as never,
}));

const { default: WorkDocxEditor } = await import("./WorkDocxEditor");

const environmentId = EnvironmentId.make("environment-local");
const resource = {
  _tag: "media-file" as const,
  threadId: ThreadId.make("thread-1"),
  path: "/workspace/report.docx",
};

async function documentXml(bytes: Uint8Array) {
  return (await JSZip.loadAsync(bytes)).file("word/document.xml")!.async("string");
}

async function replaceDocumentXml(
  bytes: Uint8Array,
  transform: (xml: string) => string,
): Promise<Uint8Array<ArrayBuffer>> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  zip.file("word/document.xml", transform(xml));
  return new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }));
}

function editorElement(options: {
  readonly revision: string;
  readonly refreshRevision?: number | undefined;
  readonly targetPage?: number | undefined;
  readonly navigationRequestId?: number | undefined;
}) {
  return (
    <WorkDocxEditor
      environmentId={environmentId}
      threadRef={{ environmentId, threadId: resource.threadId }}
      resource={resource}
      cwd="/workspace"
      relativePath="report.docx"
      revision={options.revision}
      refreshRevision={options.refreshRevision}
      targetPage={options.targetPage}
      navigationRequestId={options.navigationRequestId}
      fallback={<p>Read-only viewer</p>}
    />
  );
}

function mountEditor(
  revisionOrOptions:
    | string
    | {
        readonly revision: string;
        readonly refreshRevision?: number | undefined;
        readonly targetPage?: number | undefined;
        readonly navigationRequestId?: number | undefined;
        readonly heightPx?: number | undefined;
      },
) {
  const options =
    typeof revisionOrOptions === "string" ? { revision: revisionOrOptions } : revisionOrOptions;
  const container = document.createElement("div");
  container.style.cssText = `display:flex;flex-direction:column;width:760px;height:${options.heightPx ?? 900}px`;
  return render(editorElement(options), { container, router: false });
}

function findScrollableViewport(container: HTMLElement): HTMLElement | null {
  const root = container.querySelector<HTMLElement>("[data-work-docx-editor]");
  if (!root) return null;
  for (const el of root.querySelectorAll<HTMLElement>("*")) {
    if (el.scrollHeight > el.clientHeight + 20 && el.clientHeight > 100) {
      const style = getComputedStyle(el);
      if (style.overflowY === "auto" || style.overflowY === "scroll" || el.scrollTop > 0) {
        return el;
      }
    }
  }
  return (
    Array.from(root.querySelectorAll<HTMLElement>("*")).find(
      (el) => el.scrollHeight > el.clientHeight + 20 && el.clientHeight > 100,
    ) ?? null
  );
}

it("types into a python-docx report and saves it back with its content intact", async () => {
  disk.bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  disk.writes = [];
  const loadedSha256 = await sha256Hex(disk.bytes);
  await using screen = await mountEditor("r1");

  const heading = screen.getByText("Quarterly Report").first();
  await expect.element(heading).toBeVisible();
  await userEvent.click(heading);
  await userEvent.keyboard("{End} draft");
  await expect.element(screen.getByText(/Quarterly Report draft/).first()).toBeVisible();

  await vi.waitFor(() => expect(disk.writes).toHaveLength(1), { timeout: 10_000 });
  // The save was made against the bytes the editor loaded.
  expect(disk.writes[0]!.expectedSha256).toBe(loadedSha256);
  const zip = await JSZip.loadAsync(disk.bytes);
  const xml = await documentXml(disk.bytes);
  expect(xml).toContain("Quarterly Report draft");
  for (const text of ["Bold claim.", "Italic aside.", "North led the quarter", "Region", "120"]) {
    expect(xml).toContain(text);
  }
  expect(xml).toMatch(/<w:pStyle w:val="Heading1"\/>/);
  expect(xml).toMatch(/<w:pStyle w:val="ListBullet"\/>/);
  expect(xml).toMatch(/<w:b\/>/);
  expect(xml).toMatch(/<w:i\/>/);
  expect(xml).toContain("<w:hyperlink");
  expect(zip.file("word/styles.xml")).not.toBeNull();
  expect(await zip.file("word/_rels/document.xml.rels")!.async("string")).toContain(
    "https://example.com/report",
  );
});

it("falls back to the read-only viewer when the file is not a document it can open", async () => {
  disk.bytes = new TextEncoder().encode("not a zip");
  disk.writes = [];
  await using screen = await mountEditor("r1");
  await expect.element(screen.getByText("Read-only viewer")).toBeVisible();
  expect(disk.writes).toHaveLength(0);
});

it("preserves unsaved edits and conflict state across refreshRevision instead of remounting", async () => {
  const originalBytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  disk.bytes = originalBytes;
  disk.writes = [];
  await using screen = await mountEditor({ revision: "r1", refreshRevision: 0 });

  const heading = screen.getByText("Quarterly Report").first();
  await expect.element(heading).toBeVisible();
  await userEvent.click(heading);
  await userEvent.keyboard("{End} local");
  await expect.element(screen.getByText(/Quarterly Report local/).first()).toBeVisible();

  // Simulate an external agent overwrite + work_open_file({ refresh: true }) before autosave runs.
  disk.bytes = await replaceDocumentXml(originalBytes, (xml) =>
    xml.replace("Quarterly Report", "Agent Rewritten Heading"),
  );
  expect(disk.writes).toHaveLength(0);
  await screen.rerender(editorElement({ revision: "r1", refreshRevision: 1 }));

  // The conflict dialog asks; the person's unsaved edit stays mounted until they choose.
  const conflictDialog = page.getByRole("dialog");
  await expect
    .element(
      conflictDialog.getByRole("heading", { name: "report.docx changed while you were editing" }),
    )
    .toBeVisible();
  await expect.element(screen.getByText(/Quarterly Report local/).first()).toBeVisible();

  await userEvent.click(conflictDialog.getByRole("button", { name: "Use the newer file" }));
  await expect.element(screen.getByText("Agent Rewritten Heading").first()).toBeVisible();
});

it("scrolls writable DOCX to targetPage (with clamping) and restores scroll on refreshRevision", async () => {
  const baseBytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  const multiPageBytes = await replaceDocumentXml(baseBytes, (xml) =>
    xml.replace(
      "</w:body>",
      '<w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>Page 2 Marker</w:t></w:r></w:p>' +
        '<w:p><w:r><w:br w:type="page"/></w:r></w:p><w:p><w:r><w:t>Page 3 Marker</w:t></w:r></w:p></w:body>',
    ),
  );
  disk.bytes = multiPageBytes;
  disk.writes = [];

  await using screen = await mountEditor({
    revision: "r1",
    refreshRevision: 0,
    targetPage: undefined,
    navigationRequestId: 0,
    heightPx: 600,
  });

  await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
  let viewport: HTMLElement | null = null;
  await vi.waitFor(() => {
    viewport = findScrollableViewport(screen.container);
    expect(viewport).not.toBeNull();
  });

  await screen.rerender(
    editorElement({ revision: "r1", refreshRevision: 0, targetPage: 2, navigationRequestId: 1 }),
  );
  await vi.waitFor(() => {
    expect(viewport!.scrollTop).toBeGreaterThan(0);
  });
  const page2ScrollTop = viewport!.scrollTop;

  // Out-of-bounds target page clamps to the final page (page 3).
  await screen.rerender(
    editorElement({ revision: "r1", refreshRevision: 0, targetPage: 99, navigationRequestId: 2 }),
  );
  await vi.waitFor(() => {
    expect(viewport!.scrollTop).toBeGreaterThan(page2ScrollTop);
  });
  const page3ScrollTop = viewport!.scrollTop;

  // A user scroll updates the saved position without another reveal command.
  viewport!.scrollTop = 0;
  await vi.waitFor(() => {
    expect(
      selectWorkFileViewState(
        useWorkFileViewStore.getState().byFileKey,
        { environmentId, threadId: resource.threadId },
        "report.docx",
      )?.page,
    ).toBe(1);
  });

  // Combined agent refresh + page navigation reloads the clean document and scrolls to page 2.
  disk.bytes = await replaceDocumentXml(multiPageBytes, (xml) =>
    xml.replace("Quarterly Report", "Quarterly Report v2"),
  );
  await screen.rerender(
    editorElement({ revision: "r1", refreshRevision: 1, targetPage: 2, navigationRequestId: 3 }),
  );
  await expect.element(screen.getByText("Quarterly Report v2").first()).toBeVisible();
  await vi.waitFor(() => {
    expect(viewport!.scrollTop).toBeGreaterThan(0);
    expect(viewport!.scrollTop).toBeLessThan(page3ScrollTop);
  });
});
