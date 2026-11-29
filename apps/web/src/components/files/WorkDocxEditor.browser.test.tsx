import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import JSZip from "jszip";
import { AsyncResult } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import "~/index.css";
import fixtureUrl from "../../../test/fixtures/docx/python-docx-report.docx?url";
import { render } from "../../../test/render";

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

function mountEditor(revision: string) {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:760px;height:900px";
  return render(
    <WorkDocxEditor
      environmentId={environmentId}
      resource={resource}
      cwd="/workspace"
      relativePath="report.docx"
      revision={revision}
      fallback={<p>Read-only viewer</p>}
    />,
    { container, router: false },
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
