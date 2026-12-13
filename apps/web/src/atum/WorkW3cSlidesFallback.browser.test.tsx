import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { createElement, useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";
import "~/index.css";
import { makeDeck } from "../../test/fixtures/pptx/makeDeck";
import { render } from "../../test/render";
import { sha256Hex } from "~/components/files/artifactFileSync";
import Presentation from "~/components/files/office/Presentation";
import { filePreviewRenderer } from "./seams";
import {
  resetWorkSlidesStudioFallbacksForTests,
  setWorkSlidesStudioFlagForTests,
  workSlidesStudioFallbackCount,
} from "./studios/workSlidesStudioFlag";

const harness = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: 0,
  /** The real engine, or a stub that crashes in render, refuses, or reports and recovers. */
  engine: "real" as "real" | "crash" | "fatal" | "recoverable",
  mounts: 0,
}));

// The studio engine as each test needs it; the rest of the package stays real.
vi.mock(import("@betteroffice/pptx-react"), async (original) => {
  const real = await original();
  return {
    ...real,
    PptxEditor: ((props: {
      onReady?: (api: unknown) => void | (() => void);
      onError?: (error: Error) => void;
    }) => {
      if (harness.engine === "real") return createElement(real.PptxEditor, props as never);
      if (harness.engine === "recoverable") {
        // The live engine, reporting a non-fatal error once its session is up.
        return createElement(real.PptxEditor, {
          ...(props as object),
          onReady: (api: unknown) => {
            harness.mounts += 1;
            const cleanup = props.onReady?.(api);
            queueMicrotask(() =>
              props.onError?.(new Error("That text box could not take the paste.")),
            );
            return cleanup;
          },
        } as never);
      }
      if (harness.engine === "crash") {
        harness.mounts += 1;
        throw new Error("The canvas could not paint this deck.");
      }
      return createElement(function StubEngine() {
        useEffect(() => {
          harness.mounts += 1;
          props.onError?.(new Error("This deck uses a feature the engine cannot open."));
        }, []);
        return <div data-stub-slides-engine="">engine</div>;
      });
    }) as never,
  };
});
vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => async () =>
    URL.createObjectURL(new Blob([harness.bytes as Uint8Array<ArrayBuffer>])),
}));
vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() => async (request: { readonly input: { readonly contents: string } }) => {
    harness.bytes = Uint8Array.from(atob(request.input.contents), (char) => char.charCodeAt(0));
    harness.writes += 1;
    return AsyncResult.success({
      relativePath: "Deck.pptx",
      resultSha256: await sha256Hex(harness.bytes),
    });
  }) as never,
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3c-slides-fallback");

function mount(relativePath: string, mode: "work" | "code" = "work", realViewer = false) {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:700px";
  const studio = filePreviewRenderer(
    {
      environmentId,
      threadRef: { environmentId, threadId },
      resource: { _tag: "media-file", threadId, path: `/workspace/${relativePath}` },
      cwd: "/workspace",
      relativePath,
      revision: "r1",
      fallback: realViewer ? (
        <Presentation
          bytes={harness.bytes.slice().buffer}
          onDetails={() => undefined}
          onError={(cause) => {
            throw cause;
          }}
        />
      ) : (
        <p>Read-only presentation viewer</p>
      ),
    },
    mode,
  );
  // The panel renders the viewer itself when the seam falls through.
  return render(studio ?? <p>Read-only presentation viewer</p>, { container, router: false });
}

async function studioSession(engine: (typeof harness)["engine"]) {
  await commands.blockExternalNetwork();
  await page.viewport(1280, 900);
  setWorkSlidesStudioFlagForTests(true);
  resetWorkSlidesStudioFallbacksForTests();
  harness.bytes = await makeDeck([
    {
      shapes: [
        {
          name: "Tiêu đề",
          paragraphs: ["Doanh thu"],
          x: 0,
          y: 0,
          width: 4_000_000,
          height: 800_000,
        },
      ],
    },
  ]);
  harness.writes = 0;
  harness.engine = engine;
  harness.mounts = 0;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkSlidesStudioFlagForTests(undefined);
      resetWorkSlidesStudioFallbacksForTests();
      expect(
        (await commands.externalNetworkRequests()).filter((url) => !/[?&]family=probe/iu.test(url)),
      ).toEqual([]);
    },
  };
}

async function expectReadOnlyFallback(screen: Awaited<ReturnType<typeof mount>>, fileName: string) {
  await expect
    .poll(() => screen.container.querySelector("[data-work-slides-read-only-fallback]"), {
      timeout: 20_000,
    })
    .not.toBeNull();
  const text = screen.container.textContent ?? "";
  expect(text).toContain("Read-only presentation viewer");
  expect(text).toContain("Opened in read-only view");
  expect(text).toContain("Read-only");
  expect(text).toContain(
    `${fileName} couldn’t be opened for direct editing. You can still view it here, or ask the assistant to update it.`,
  );
  expect(text).not.toMatch(/BetterOffice|pptx-react|WASM|worker/iu);
  expect(screen.container.querySelector("[data-work-slides-studio]")).toBeNull();
}

it("falls back to the read-only viewer when the real engine cannot open the deck", async () => {
  await using _session = await studioSession("real");
  harness.bytes = new TextEncoder().encode("not a presentation");
  await using screen = await mount("Broken.pptx");
  await expectReadOnlyFallback(screen, "Broken.pptx");
  expect(workSlidesStudioFallbackCount()).toBe(1);
  expect(harness.writes).toBe(0);
  // The fallback path stays offline too, and the guard still catches an outside request.
  expect(await commands.externalNetworkRequests()).toEqual([]);
  await fetch("https://fonts.bunny.net/css?family=probe-fallback").catch(() => undefined);
  expect(await commands.externalNetworkRequests()).toContain(
    "https://fonts.bunny.net/css?family=probe-fallback",
  );
});

it("falls back once per file when the editor refuses, and reopens straight in the viewer", async () => {
  await using _session = await studioSession("fatal");
  {
    await using screen = await mount("Deck.pptx");
    await expectReadOnlyFallback(screen, "Deck.pptx");
    expect(workSlidesStudioFallbackCount()).toBe(1);
    expect(harness.mounts).toBe(1);
  }
  // Reopening the same file goes straight to the viewer and counts nothing new.
  await using again = await mount("Deck.pptx");
  await expectReadOnlyFallback(again, "Deck.pptx");
  expect(harness.mounts).toBe(1);
  expect(workSlidesStudioFallbackCount()).toBe(1);
  // Another file the editor refuses counts once more.
  await using other = await mount("Pitch.pptx");
  await expectReadOnlyFallback(other, "Pitch.pptx");
  expect(workSlidesStudioFallbackCount()).toBe(2);
});

it("paints the real upstream presentation viewer offline after an editor crash", async () => {
  await using _session = await studioSession("crash");
  await using screen = await mount("Crash.pptx", "work", true);
  await expect.poll(() => screen.container.textContent).toContain("Opened in read-only view");
  await expect
    .poll(() => screen.container.textContent, { timeout: 10_000 })
    .toContain("Slide 1 of 1");
  await expect
    .poll(() => screen.container.querySelector("canvas")?.width ?? 0, { timeout: 5_000 })
    .toBeGreaterThan(0);
  expect(screen.container.querySelector("[data-work-slides-studio]")).toBeNull();
  expect(harness.writes).toBe(0);
  expect(workSlidesStudioFallbackCount()).toBe(1);
});

it("keeps the studio through an error report the engine recovers from", async () => {
  await using _session = await studioSession("recoverable");
  await using screen = await mount("Notes.pptx");
  await expect.poll(() => harness.mounts, { timeout: 20_000 }).toBe(1);
  await expect.element(page.getByLabelText("Speaker notes")).toBeVisible();
  expect(screen.container.querySelector("[data-work-slides-studio]")).not.toBeNull();
  expect(screen.container.querySelector("[data-work-slides-read-only-fallback]")).toBeNull();
  expect(workSlidesStudioFallbackCount()).toBe(0);
});

it("never mounts the Slides studio in Code mode, even with the flag on", async () => {
  await using _session = await studioSession("fatal");
  await using screen = await mount("Deck.pptx", "code");
  await expect.element(page.getByText("Read-only presentation viewer")).toBeVisible();
  expect(screen.container.querySelector("[data-work-slides-studio]")).toBeNull();
  expect(harness.mounts).toBe(0);
  expect(workSlidesStudioFallbackCount()).toBe(0);
});
