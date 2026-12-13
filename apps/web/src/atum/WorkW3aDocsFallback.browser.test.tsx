import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import { useEffect } from "react";
import { expect, it, vi } from "vite-plus/test";
import { commands } from "vite-plus/test/browser";
import "~/index.css";
import fixtureUrl from "../../test/fixtures/docx/python-docx-report.docx?url";
import { render } from "../../test/render";

import { sha256Hex } from "~/components/files/artifactFileSync";
import { filePreviewRenderer } from "./seams";
import {
  resetWorkDocsStudioFallbacksForTests,
  setWorkDocsStudioFlagForTests,
  workDocsStudioFallbackCount,
} from "./studios/workDocsStudioFlag";

const harness = vi.hoisted(() => ({
  bytes: new Uint8Array(),
  writes: 0,
  /** How the stubbed studio engine reports: a fatal error, or one it recovers from. */
  error: "fatal" as "fatal" | "recoverable",
  mounts: 0,
}));

// The studio engine refuses every file; the rest of its package stays real.
vi.mock(import("@betteroffice/docx-react"), async (original) => ({
  ...(await original()),
  DocxEditor: ((props: { onError?: (error: Error, info?: { recoverable: boolean }) => void }) => {
    useEffect(() => {
      harness.mounts += 1;
      props.onError?.(
        new Error("This document uses a feature the engine cannot open."),
        harness.error === "recoverable" ? { recoverable: true } : undefined,
      );
    }, []);
    return <div data-stub-studio-engine="">engine</div>;
  }) as never,
}));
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
      relativePath: "Plan.docx",
      resultSha256: await sha256Hex(harness.bytes),
    });
  }) as never,
}));
vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "light" }) as never,
}));

const environmentId = EnvironmentId.make("environment-local");
const threadId = ThreadId.make("thread-w3a-fallback");

function mount(relativePath: string) {
  const container = document.createElement("div");
  container.style.cssText = "display:flex;flex-direction:column;width:900px;height:900px";
  return render(
    filePreviewRenderer(
      {
        environmentId,
        threadRef: { environmentId, threadId },
        resource: { _tag: "media-file", threadId, path: `/workspace/${relativePath}` },
        cwd: "/workspace",
        relativePath,
        revision: "r1",
        fallback: <p>Read-only viewer</p>,
      },
      "work",
    ),
    { container, router: false },
  );
}

async function studioSession(error: "fatal" | "recoverable" = "fatal") {
  await commands.blockExternalNetwork();
  setWorkDocsStudioFlagForTests(true);
  resetWorkDocsStudioFallbacksForTests();
  harness.bytes = new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
  harness.writes = 0;
  harness.error = error;
  harness.mounts = 0;
  return {
    [Symbol.asyncDispose]: async () => {
      setWorkDocsStudioFlagForTests(undefined);
      resetWorkDocsStudioFallbacksForTests();
      expect(await commands.externalNetworkRequests()).toEqual([]);
    },
  };
}

it("opens a file the studio refuses in the backup Word editor, not the viewer", async () => {
  await using _session = await studioSession();
  {
    await using screen = await mount("Plan.docx");
    await expect
      .poll(() => screen.container.querySelector("[data-work-docx-editor]"), { timeout: 15_000 })
      .not.toBeNull();
    // Editable in the backup editor, with the calm notice and no vendor names.
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
    const notice = screen.container.querySelector("[data-work-docs-backup-notice]");
    expect(notice?.textContent).toContain("Opened in the backup Word editor");
    expect(notice?.textContent).toContain("Backup editor");
    expect(notice?.textContent).toContain(
      "Tracked-change review isn’t available in the backup editor.",
    );
    expect(notice?.textContent).not.toMatch(/BetterOffice|EigenPal|docx-react/u);
    expect(screen.container.textContent).not.toContain("Read-only viewer");
    expect(screen.container.querySelector("[data-work-docs-read-only-fallback]")).toBeNull();
    expect(workDocsStudioFallbackCount()).toBe(1);
    expect(harness.mounts).toBe(1);
  }

  // Reopening the same file goes straight to the backup editor and counts nothing new.
  await using again = await mount("Plan.docx");
  await expect
    .poll(() => again.container.querySelector("[data-work-docx-editor]"), { timeout: 15_000 })
    .not.toBeNull();
  expect(harness.mounts).toBe(1);
  expect(workDocsStudioFallbackCount()).toBe(1);
});

it("keeps the studio through an error the engine recovers from", async () => {
  await using _session = await studioSession("recoverable");
  await using screen = await mount("Notes.docx");
  await expect
    .poll(() => screen.container.querySelector("[data-stub-studio-engine]"), { timeout: 15_000 })
    .not.toBeNull();
  expect(screen.container.querySelector("[data-work-docs-studio]")).not.toBeNull();
  expect(screen.container.querySelector("[data-work-docx-editor]")).toBeNull();
  expect(workDocsStudioFallbackCount()).toBe(0);
});

it("falls back to the read-only viewer only when neither editor can open the file", async () => {
  await using _session = await studioSession();
  harness.bytes = new TextEncoder().encode("not a word document");
  await using screen = await mount("Broken.docx");
  await expect
    .poll(() => screen.container.querySelector("[data-work-docs-read-only-fallback]"), {
      timeout: 15_000,
    })
    .not.toBeNull();
  expect(screen.container.textContent).toContain("Read-only viewer");
  expect(screen.container.textContent).toContain("Opened in read-only view");
  expect(screen.container.textContent).toContain(
    "Broken.docx couldn’t be opened for direct editing.",
  );
  expect(workDocsStudioFallbackCount()).toBe(1);
  expect(harness.writes).toBe(0);
});
