import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { createElement, useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands, page } from "vite-plus/test/browser";
import "~/index.css";
import { makeWorkbook } from "../../test/fixtures/xlsx/makeWorkbook";
import { render } from "../../test/render";
import { sha256Hex } from "~/components/files/artifactFileSync";
import { filePreviewRenderer } from "./seams";
import {
  resetWorkSheetsStudioFallbacksForTests,
  setWorkSheetsStudioFlagForTests,
  workSheetsStudioFallbackCount,
} from "./studios/workSheetsStudioFlag";

const harness = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: 0,
  /** The real engine, or a stub that crashes in render, refuses, or reports and recovers. */
  engine: "real" as "real" | "crash" | "fatal" | "recoverable",
  mounts: 0,
}));

// The studio engine as each test needs it; the rest of the package stays real.
vi.mock(import("@betteroffice/xlsx-react"), async (original) => {
  const real = await original();
  return {
    ...real,
    XlsxEditor: ((props: {
      onReady?: (api: unknown) => void | (() => void);
      onError?: (error: Error) => void;
    }) => {
      if (harness.engine === "real") return createElement(real.XlsxEditor, props as never);
      if (harness.engine === "recoverable") {
        // The live engine, reporting a non-fatal error once its session is up.
        return createElement(real.XlsxEditor, {
          ...(props as object),
          onReady: (api: unknown) => {
            harness.mounts += 1;
            const cleanup = props.onReady?.(api);
            queueMicrotask(() => props.onError?.(new Error("That entry was refused.")));
            return cleanup;
          },
        } as never);
      }
      if (harness.engine === "crash") {
        harness.mounts += 1;
        throw new Error("The grid could not paint this workbook.");
      }
      return createElement(function StubEngine() {
        useEffect(() => {
          harness.mounts += 1;
          props.onError?.(new Error("This workbook uses a feature the engine cannot open."));
        }, []);
        return <div data-stub-sheets-engine="">engine</div>;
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
      relativePath: "Budget.xlsx",
      resultSha256: await sha256Hex(harness.bytes),
    });
  }) as never,
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3b-fallback");

function mount(relativePath: string, mode: "work" | "code" = "work") {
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
      fallback: <p>Read-only spreadsheet viewer</p>,
    },
    mode,
  );
  // The panel renders the viewer itself when the seam falls through.
  return render(studio ?? <p>Read-only spreadsheet viewer</p>, { container, router: false });
}

async function studioSession(engine: (typeof harness)["engine"]) {
  await commands.blockExternalNetwork();
  await page.viewport(1280, 900);
  setWorkSheetsStudioFlagForTests(true);
  resetWorkSheetsStudioFallbacksForTests();
  harness.bytes = await makeWorkbook([{ name: "Sheet1", rows: [["Doanh thu", 10]] }]);
  harness.writes = 0;
  harness.engine = engine;
  harness.mounts = 0;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkSheetsStudioFlagForTests(undefined);
      resetWorkSheetsStudioFallbacksForTests();
      expect(await commands.externalNetworkRequests()).toEqual([]);
    },
  };
}

async function expectReadOnlyFallback(screen: Awaited<ReturnType<typeof mount>>, fileName: string) {
  await expect
    .poll(() => screen.container.querySelector("[data-work-sheets-read-only-fallback]"), {
      timeout: 20_000,
    })
    .not.toBeNull();
  const text = screen.container.textContent ?? "";
  expect(text).toContain("Read-only spreadsheet viewer");
  expect(text).toContain("Opened in read-only view");
  expect(text).toContain("Read-only");
  expect(text).toContain(
    `${fileName} couldn’t be opened for direct editing. You can still view it here, or ask the assistant to update it.`,
  );
  expect(text).not.toMatch(/BetterOffice|xlsx-react|WASM|worker/iu);
  expect(screen.container.querySelector("[data-work-sheets-studio]")).toBeNull();
}

it("falls back to the read-only viewer when the real engine cannot open the workbook", async () => {
  await using _session = await studioSession("real");
  harness.bytes = new TextEncoder().encode("not a spreadsheet");
  await using screen = await mount("Broken.xlsx");
  await expectReadOnlyFallback(screen, "Broken.xlsx");
  expect(workSheetsStudioFallbackCount()).toBe(1);
  expect(harness.writes).toBe(0);
});

it("falls back once per file when the editor refuses, and reopens straight in the viewer", async () => {
  await using _session = await studioSession("fatal");
  {
    await using screen = await mount("Budget.xlsx");
    await expectReadOnlyFallback(screen, "Budget.xlsx");
    expect(workSheetsStudioFallbackCount()).toBe(1);
    expect(harness.mounts).toBe(1);
  }
  // Reopening the same file goes straight to the viewer and counts nothing new.
  await using again = await mount("Budget.xlsx");
  await expectReadOnlyFallback(again, "Budget.xlsx");
  expect(harness.mounts).toBe(1);
  expect(workSheetsStudioFallbackCount()).toBe(1);
  // Another file the editor refuses counts once more.
  await using other = await mount("Forecast.xlsx");
  await expectReadOnlyFallback(other, "Forecast.xlsx");
  expect(workSheetsStudioFallbackCount()).toBe(2);
});

it("falls back when the grid crashes while rendering", async () => {
  await using _session = await studioSession("crash");
  await using screen = await mount("Crash.xlsx");
  await expectReadOnlyFallback(screen, "Crash.xlsx");
  expect(workSheetsStudioFallbackCount()).toBe(1);
});

it("keeps the studio through an error report the engine recovers from", async () => {
  await using _session = await studioSession("recoverable");
  await using screen = await mount("Notes.xlsx");
  await expect.poll(() => harness.mounts, { timeout: 20_000 }).toBe(1);
  await expect.element(page.getByPlaceholder("Name box")).toBeVisible();
  expect(screen.container.querySelector("[data-work-sheets-studio]")).not.toBeNull();
  expect(screen.container.querySelector("[data-work-sheets-read-only-fallback]")).toBeNull();
  expect(workSheetsStudioFallbackCount()).toBe(0);
});

it("never mounts the Sheets studio in Code mode, even with the flag on", async () => {
  await using _session = await studioSession("fatal");
  await using screen = await mount("Budget.xlsx", "code");
  await expect.element(page.getByText("Read-only spreadsheet viewer")).toBeVisible();
  expect(screen.container.querySelector("[data-work-sheets-studio]")).toBeNull();
  expect(harness.mounts).toBe(0);
  expect(workSheetsStudioFallbackCount()).toBe(0);
});
