import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import { EnvironmentId, ThreadId, type WorkPanelHighlightTarget } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import JSZip from "jszip";
import { useEffect, useState } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { userEvent } from "vite-plus/test/browser";
import fixtureUrl from "../../test/fixtures/docx/python-docx-report.docx?url";
import { render } from "../../test/render";

import { sha256Hex } from "~/components/files/artifactFileSync";
import {
  selectThreadRightPanelState,
  useRightPanelStore,
} from "./overrides/patchedRightPanelStore";
import {
  applyWorkPanelOpenRequest,
  applyWorkPanelRenamed,
  getWorkEditorMountKey,
  resetAppliedWorkPanelRequestsForTests,
  selectWorkFileViewState,
  useWorkFileViewStore,
} from "./workPanel";
import { buildWorkHtmlHighlightMessage } from "./workHighlight";

const disk = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: [] as {
    readonly relativePath: string;
    readonly bytes: Uint8Array;
    readonly expectedSha256: string | undefined;
  }[],
}));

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
        readonly relativePath: string;
        readonly contents: string;
        readonly expectedSha256?: string;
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
        relativePath: request.input.relativePath,
        bytes,
        expectedSha256: request.input.expectedSha256,
      });
      return AsyncResult.success({
        relativePath: request.input.relativePath,
        resultSha256: await sha256Hex(bytes),
      });
    }) as never,
}));

vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "light" }) as never,
}));

const { default: WorkDocsStudio } = await import("./studios/WorkDocsStudio");

const environmentId = EnvironmentId.make("environment-w2b-browser");
const threadId = ThreadId.make("thread-w2b-browser-1");
const threadRef = scopeThreadRef(environmentId, threadId);

async function documentXml(bytes: Uint8Array): Promise<string> {
  return (await JSZip.loadAsync(bytes)).file("word/document.xml")!.async("string");
}

function LivePanelDocxHost(props: {
  readonly highlight?: WorkPanelHighlightTarget | undefined;
  readonly navigationRequestId?: number | undefined;
}) {
  const panel = useRightPanelStore((state) =>
    selectThreadRightPanelState(state.byThreadKey, threadRef),
  );
  const activeSurface = panel.surfaces.find(
    (surface): surface is Extract<(typeof panel.surfaces)[number], { kind: "file" }> =>
      surface.kind === "file" && surface.id === panel.activeSurfaceId,
  );
  if (!activeSurface) {
    return <div data-testid="no-active-file">No active file</div>;
  }
  const mountKey = getWorkEditorMountKey(threadRef, activeSurface.relativePath);
  return (
    <div style={{ display: "flex", flexDirection: "column", width: 760, height: 760 }}>
      <div data-testid="active-tab-path">{activeSurface.relativePath}</div>
      <div data-testid="open-tab-paths">
        {panel.surfaces
          .filter((surface) => surface.kind === "file")
          .map((surface) => surface.relativePath)
          .join(",")}
      </div>
      <WorkDocsStudio
        key={mountKey}
        environmentId={environmentId}
        threadRef={threadRef}
        resource={{
          _tag: "media-file",
          threadId,
          path: `/workspace/${activeSurface.relativePath}`,
        }}
        cwd="/workspace"
        relativePath={activeSurface.relativePath}
        revision="r1"
        highlight={props.highlight ?? activeSurface.revealTarget?.highlight}
        navigationRequestId={props.navigationRequestId ?? activeSurface.revealRequestId}
        fallback={<p>Read-only viewer</p>}
      />
    </div>
  );
}

function HtmlHighlightFrameHarness(props: {
  readonly highlight: WorkPanelHighlightTarget | undefined;
}) {
  const [iframeEl, setIframeEl] = useState<HTMLIFrameElement | null>(null);
  const [loaded, setLoaded] = useState(false);

  useEffect(() => {
    if (!loaded || !iframeEl?.contentWindow || !props.highlight) return;
    const message = buildWorkHtmlHighlightMessage(props.highlight);
    if (message) {
      iframeEl.contentWindow.postMessage(message, "*");
    }
  }, [iframeEl, loaded, props.highlight]);

  const srcDoc = `<!doctype html>
<html>
<body>
  <div style="height: 600px">Spacer</div>
  <section id="kpi-arr" data-section="arr">Annual Recurring Revenue: $12.4M</section>
  <script>
    window.addEventListener("message", function (event) {
      var data = event.data;
      if (!data || data.type !== "atum-work-highlight") return;
      var target = (data.elementId && document.getElementById(data.elementId)) ||
        (data.selector && document.querySelector(data.selector));
      if (!target) return;
      target.scrollIntoView({ block: "center" });
      target.dataset.workHighlightFlash = "true";
      target.style.outline = "2px solid #3b82f6";
    });
  </script>
</body>
</html>`;

  return (
    <iframe
      ref={setIframeEl}
      title="Work HTML Deck"
      sandbox="allow-scripts allow-same-origin"
      srcDoc={srcDoc}
      style={{ width: 640, height: 320 }}
      onLoad={() => setLoaded(true)}
    />
  );
}

function resetWorkBrowserStores(): void {
  resetAppliedWorkPanelRequestsForTests();
  useWorkFileViewStore.setState({ byFileKey: {}, hydratedThreads: {} });
  useRightPanelStore.setState({
    byThreadKey: {},
    threadPanelVisibilityByThreadKey: {},
    userActionRevisionByThreadKey: {},
    closeRevisionByThreadKey: {},
  });
}

describe("W2b browser behavior: activate:false, highlight flash, and live dirty atomic starter rename", () => {
  it("opens background tab with activate:false without stealing active tab focus, and flashes highlight in WorkDocsStudio", async () => {
    resetWorkBrowserStores();
    // Keep the target on the second page so navigation has an observable result on canvas.
    const zip = await JSZip.loadAsync(await (await fetch(fixtureUrl)).arrayBuffer());
    const xml = await zip.file("word/document.xml")!.async("string");
    zip.file(
      "word/document.xml",
      xml.replace("</w:p>", '</w:p><w:p><w:r><w:br w:type="page"/></w:r></w:p>'),
    );
    disk.bytes = new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }));
    disk.writes = [];

    applyWorkPanelOpenRequest(threadRef, {
      requestId: "req-open-doc",
      threadId,
      relativePath: "Quarterly Brief.docx",
    });

    await using screen = await render(<LivePanelDocxHost />);
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
    await expect
      .element(screen.getByTestId("active-tab-path"))
      .toHaveTextContent("Quarterly Brief.docx");

    // Background open with activate: false adds the tab without stealing focus from Quarterly Brief.docx.
    applyWorkPanelOpenRequest(threadRef, {
      requestId: "req-open-bg-sheet",
      threadId,
      relativePath: "Q4 Forecast.xlsx",
      activate: false,
      highlight: { kind: "cellRange", range: "Summary!B2:D5" },
    });
    await expect
      .element(screen.getByTestId("active-tab-path"))
      .toHaveTextContent("Quarterly Brief.docx");
    await expect
      .element(screen.getByTestId("open-tab-paths"))
      .toHaveTextContent("Quarterly Brief.docx,Q4 Forecast.xlsx");

    const targetVisible = () => {
      const editor = screen.container
        .querySelector("[data-work-docs-studio]")
        ?.getBoundingClientRect();
      const target = Array.from(screen.container.querySelectorAll(".layout-run-text"))
        .find((node) => node.textContent === "Bold claim.")
        ?.getBoundingClientRect();
      return !!(
        editor &&
        target &&
        target.height > 0 &&
        target.top >= editor.top &&
        target.bottom <= editor.bottom
      );
    };
    expect(targetVisible()).toBe(false);
    // BetterOffice draws the flash on canvas. Verify it reveals the requested text.
    applyWorkPanelOpenRequest(threadRef, {
      requestId: "req-highlight-doc",
      threadId,
      relativePath: "Quarterly Brief.docx",
      highlight: { kind: "text", text: "Bold claim." },
    });

    await expect.poll(targetVisible).toBe(true);
  });

  it("delivers atum-work-highlight message into HTML deck frames and flashes the target element", async () => {
    resetWorkBrowserStores();
    await using screen = await render(
      <HtmlHighlightFrameHarness
        highlight={{ kind: "htmlElement", elementId: "kpi-arr", text: "Annual Recurring Revenue" }}
      />,
    );

    await vi.waitFor(() => {
      const iframe = screen.container.querySelector("iframe");
      const target = iframe?.contentDocument?.getElementById("kpi-arr");
      expect(target?.dataset.workHighlightFlash).toBe("true");
    });
  });

  it("preserves every unsaved keystroke and keeps WorkDocsStudio mounted across atomic starter rename, then autosaves to <Title>.docx", async () => {
    resetWorkBrowserStores();
    disk.bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
    disk.writes = [];
    const loadedSha256 = await sha256Hex(disk.bytes);

    applyWorkPanelOpenRequest(threadRef, {
      requestId: "req-starter-doc",
      threadId,
      relativePath: "Document.docx",
    });

    await using screen = await render(<LivePanelDocxHost />);
    const heading = screen.getByText("Quarterly Report").first();
    await expect.element(heading).toBeVisible();

    const editorRootBefore = screen.container.querySelector("[data-work-docs-studio]");
    expect(editorRootBefore).not.toBeNull();

    // User types into the open starter Document.docx (buffer is now dirty, unsaved).
    await userEvent.click(heading, { force: true });
    await userEvent.keyboard("{End} live-edit");
    await expect.element(screen.getByText(/Quarterly Report live-edit/).first()).toBeVisible();
    expect(disk.writes).toHaveLength(0);

    // Server completes atomic starter rename Document.docx -> Q4 Operating Plan.docx while dirty.
    const applied = applyWorkPanelRenamed(threadRef, {
      threadId,
      from: "Document.docx",
      to: "Q4 Operating Plan.docx",
      revision: 2,
    });
    expect(applied).toBe(true);

    // Tab switches to the new path, Document.docx is gone, and the live editor stays mounted without reload!
    await expect
      .element(screen.getByTestId("active-tab-path"))
      .toHaveTextContent("Q4 Operating Plan.docx");
    await expect
      .element(screen.getByTestId("open-tab-paths"))
      .toHaveTextContent("Q4 Operating Plan.docx");
    const editorRootAfter = screen.container.querySelector("[data-work-docs-studio]");
    expect(editorRootAfter).toBe(editorRootBefore);
    await expect.element(screen.getByText(/Quarterly Report live-edit/).first()).toBeVisible();

    expect(
      selectWorkFileViewState(
        useWorkFileViewStore.getState().byFileKey,
        threadRef,
        "Q4 Operating Plan.docx",
      )?.dirty,
    ).toBe(true);

    // Autosave lands in Q4 Operating Plan.docx with the original baseSha256 and all keystrokes intact.
    await vi.waitFor(() => expect(disk.writes).toHaveLength(1), { timeout: 10_000 });
    expect(disk.writes[0]!.relativePath).toBe("Q4 Operating Plan.docx");
    expect(disk.writes[0]!.expectedSha256).toBe(loadedSha256);
    const savedXml = await documentXml(disk.writes[0]!.bytes);
    expect(savedXml).toContain("Quarterly Report live-edit");
  });
});
