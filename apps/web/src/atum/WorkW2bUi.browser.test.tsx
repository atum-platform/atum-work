import "~/index.css";

import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import {
  EnvironmentId,
  ThreadId,
  type WorkFileHistoryEntry,
  type WorkFileHistoryWriter,
} from "@t3tools/contracts";
import { AsyncResult } from "effect/reactivity";
import JSZip from "jszip";
import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";
import fixtureUrl from "../../test/fixtures/docx/python-docx-report.docx?url";
import { act, fakeTimers, render } from "../../test/render";

import { sha256Hex } from "~/components/files/artifactFileSync";
import { toastManager } from "~/components/ui/toast";
import type { RightPanelSurface } from "./overrides/patchedRightPanelStore";

import { resetWorkDocsStudioFallbacksForTests } from "./studios/workStudioFlag";
import { WorkFileNotices } from "./WorkFileNotices";
import { openWorkFileVersionHistory, workFileNotices, workFileTabMenuItem } from "./seams";
import {
  closeWorkVersionHistory,
  useWorkFileNoticeStore,
  WorkHistoryTransportContext,
  type WorkHistoryTransport,
} from "./workVersionHistory";

/**
 * In-memory stand-in for Work's file writer: hash-bound writes that preserve the replaced bytes
 * in a newest-first history, restores as `restore` writes, and an optional live-edit hold.
 */
const server = vi.hoisted(() => ({
  bytes: new Uint8Array() as Uint8Array,
  history: [] as {
    readonly entry: WorkFileHistoryEntry;
    readonly bytes: Uint8Array;
  }[],
  held: null as {
    readonly requestId: string;
    readonly outcome: "unknown_outcome" | "applied";
  } | null,
  restores: [] as {
    readonly entryId: string;
    readonly baseSha256: string;
    readonly requestId: string;
  }[],
  userWrites: [] as { readonly expectedSha256: string | undefined }[],
  clock: 0,
}));

async function serverWrite(
  bytes: Uint8Array,
  writer: WorkFileHistoryWriter,
  baseSha256: string | undefined,
): Promise<"saved" | "stale"> {
  const current = await sha256Hex(server.bytes);
  if (baseSha256 !== undefined && baseSha256 !== current) return "stale";
  server.clock += 1;
  const stamp = `20261214T0900${String(server.clock).padStart(2, "0")}000Z`;
  server.history.unshift({
    entry: {
      entryId: `${stamp}-0001-${writer}.docx`,
      relativePath: "Brief.docx",
      timestamp: stamp,
      writer,
      sizeBytes: server.bytes.byteLength,
      sha256: current,
      resultSha256: await sha256Hex(bytes),
    },
    bytes: server.bytes,
  });
  server.bytes = bytes;
  return "saved";
}

vi.mock(import("~/assets/assetUrls"), async (original) => ({
  ...(await original()),
  useAssetUrlRefresh: () => async () =>
    URL.createObjectURL(new Blob([server.bytes as Uint8Array<ArrayBuffer>])),
}));

vi.mock(import("~/state/use-atom-command"), async (original) => ({
  ...(await original()),
  useAtomCommand: (() =>
    async (request: {
      readonly input: { readonly contents: string; readonly expectedSha256?: string };
    }) => {
      const bytes = Uint8Array.from(atob(request.input.contents), (char) => char.charCodeAt(0));
      server.userWrites.push({ expectedSha256: request.input.expectedSha256 });
      const result = await serverWrite(bytes, "user", request.input.expectedSha256);
      if (result === "stale") {
        return AsyncResult.failure(
          (await import("effect/Cause")).fail({
            _tag: "ProjectWriteFileError",
            failure: "stale_file",
          }) as never,
        );
      }
      return AsyncResult.success({
        relativePath: "Brief.docx",
        resultSha256: await sha256Hex(bytes),
      });
    }) as never,
}));

vi.mock(import("~/hooks/useTheme"), async (original) => ({
  ...(await original()),
  useTheme: () => ({ resolvedTheme: "light" }) as never,
}));

const { default: WorkDocsStudio } = await import("./studios/WorkDocsStudio");

const environmentId = EnvironmentId.make("environment-w2b-ui");
const threadId = ThreadId.make("thread-w2b-ui");
const threadRef = scopeThreadRef(environmentId, threadId);
const relativePath = "Brief.docx";
const fileSurface = {
  id: `file:${relativePath}`,
  kind: "file",
  relativePath,
  revealLine: null,
  revealRequestId: 0,
} satisfies RightPanelSurface;

const transport: WorkHistoryTransport = {
  list: async () => ({
    entries: server.history.map((item) => item.entry),
    currentSha256: await sha256Hex(server.bytes),
    held:
      server.held === null
        ? null
        : { requestId: server.held.requestId, reconciliationOutcome: server.held.outcome },
  }),
  restore: async (input) => {
    server.restores.push({
      entryId: input.entryId,
      baseSha256: input.baseSha256,
      requestId: input.requestId,
    });
    const item = server.history.find((candidate) => candidate.entry.entryId === input.entryId);
    if (!item) return { status: "failed" };
    const result = await serverWrite(item.bytes, "restore", input.baseSha256);
    return result === "stale"
      ? { status: "stale" }
      : { status: "restored", resultSha256: await sha256Hex(item.bytes) };
  },
};

async function replaceDocumentXml(
  bytes: Uint8Array,
  transform: (xml: string) => string,
): Promise<Uint8Array<ArrayBuffer>> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")!.async("string");
  zip.file("word/document.xml", transform(xml));
  return new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }));
}

async function fixtureBytes(): Promise<Uint8Array> {
  return new Uint8Array(await (await fetch(fixtureUrl)).arrayBuffer());
}

function Harness(props: { readonly revision: string; readonly withEditor: boolean }): ReactNode {
  return (
    <WorkHistoryTransportContext value={transport}>
      <div style={{ display: "flex", flexDirection: "column", width: 820, height: 820 }}>
        <WorkFileNotices
          environmentId={environmentId}
          threadRef={threadRef}
          cwd="/workspace"
          relativePath={relativePath}
          changeKey={props.revision}
          editorBacked={props.withEditor}
        />
        {props.withEditor ? (
          <WorkDocsStudio
            environmentId={environmentId}
            threadRef={threadRef}
            resource={{ _tag: "media-file", threadId, path: `/workspace/${relativePath}` }}
            cwd="/workspace"
            relativePath={relativePath}
            revision={props.revision}
            fallback={<p>Read-only viewer</p>}
          />
        ) : (
          <p>Viewer</p>
        )}
      </div>
    </WorkHistoryTransportContext>
  );
}

function mount(revision: string, withEditor = true) {
  return render(<Harness revision={revision} withEditor={withEditor} />, { router: false });
}

const toasts: string[] = [];

/** Fresh server state and captured toasts for one test; restored when the test ends. */
function freshState(): Disposable {
  resetWorkDocsStudioFallbacksForTests();
  server.history = [];
  server.held = null;
  server.restores = [];
  server.userWrites = [];
  server.clock = 0;
  toasts.length = 0;
  useWorkFileNoticeStore.setState({ byFileKey: {} });
  const spy = vi.spyOn(toastManager, "add").mockImplementation((toast) => {
    toasts.push(String(toast.title));
    return "toast";
  });
  return { [Symbol.dispose]: () => spy.mockRestore() };
}

function expectNoUndo(text: string | null) {
  expect(text ?? "").not.toMatch(/undo|⌘z|cmd\+z/i);
}

describe("W2b-UI version history, replacement banner, conflict dialog and hold notice", () => {
  it("restores the pre-assistant file byte for byte from the Version history drawer", async () => {
    using _state = freshState();
    const original = await fixtureBytes();
    server.bytes = original;
    await using screen = await mount("r1");
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();

    // The assistant replaces the file through Work; the original goes to history.
    const assistantBytes = await replaceDocumentXml(original, (xml) =>
      xml.replace("Quarterly Report", "Assistant Rewrite"),
    );
    expect(await serverWrite(assistantBytes, "assistant", await sha256Hex(original))).toBe("saved");
    await screen.rerender(<Harness revision="r2" withEditor />);
    await expect.element(screen.getByText("Assistant Rewrite").first()).toBeVisible();

    openWorkFileVersionHistory(threadRef, fileSurface);
    const drawer = page.getByRole("dialog");
    await expect.element(drawer.getByText("Version history").first()).toBeVisible();
    await expect.element(drawer.getByText("Recent versions of Brief.docx")).toBeVisible();
    await expect.element(drawer.getByText("Current")).toBeVisible();
    await expect
      .element(drawer.getByText("Keeps up to 20 recent versions for this file."))
      .toBeVisible();

    await userEvent.click(drawer.getByRole("button", { name: "Restore this version" }));
    await expect.element(drawer.getByText(/^Restore version from /)).toBeVisible();
    await expect
      .element(
        drawer.getByText(
          "The current file will be replaced with this version. Your current version will still be kept in version history.",
        ),
      )
      .toBeVisible();
    await userEvent.click(
      drawer.getByRole("group").getByRole("button", { name: "Restore this version" }),
    );

    await expect
      .element(drawer.getByText(/^Restored Brief\.docx to the version from /))
      .toBeVisible();
    expect(Array.from(server.bytes)).toEqual(Array.from(original));
    expect(server.restores).toHaveLength(1);
    expect(server.restores[0]!.baseSha256).toBe(await sha256Hex(assistantBytes));
    // The replaced assistant version is preserved too.
    expect(server.history[0]!.entry.writer).toBe("restore");
    expect(Array.from(server.history[0]!.bytes)).toEqual(Array.from(assistantBytes));
    // The open editor reloads the restored file without a replacement banner.
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
    expect(screen.container.querySelector("[data-work-replaced-banner]")).toBeNull();
    expectNoUndo(drawer.element().textContent);
  });

  it("keeps the confirmed base across a concurrent change and retries a lost answer with the same id", async () => {
    using _state = freshState();
    const original = new TextEncoder().encode("original");
    server.bytes = original;
    await serverWrite(new TextEncoder().encode("listed"), "assistant", undefined);
    const base = await sha256Hex(server.bytes);
    await using screen = await mount("r1", false);
    openWorkFileVersionHistory(threadRef, fileSurface);
    const drawer = page.getByRole("dialog");
    await userEvent.click(drawer.getByRole("button", { name: "Restore this version" }));
    server.bytes = new TextEncoder().encode("changed since confirmation");
    await userEvent.click(
      drawer.getByRole("group").getByRole("button", { name: "Restore this version" }),
    );
    await expect.element(drawer.getByRole("alert")).toBeVisible();
    expect(server.restores[0]?.baseSha256).toBe(base);
    expect(new TextDecoder().decode(server.bytes)).toBe("changed since confirmation");
    await userEvent.click(drawer.getByRole("alert").getByRole("button").last());
    const restore = transport.restore;
    const spy = vi
      .spyOn(transport, "restore")
      .mockImplementationOnce(async (input) => {
        await restore(input);
        throw new Error("lost answer");
      })
      .mockResolvedValueOnce({ status: "restored", resultSha256: await sha256Hex(original) });
    try {
      await userEvent.click(
        drawer.getByRole("group").getByRole("button", { name: "Restore this version" }),
      );
      await userEvent.click(drawer.getByRole("alert").getByRole("button").last());
      await expect.element(drawer.getByText(/^Restored Brief/)).toBeVisible();
      expect(spy).toHaveBeenCalledTimes(2);
      expect(spy.mock.calls[1]?.[0]).toEqual(spy.mock.calls[0]?.[0]);
      expect(server.history).toHaveLength(2);
    } finally {
      spy.mockRestore();
    }
    expect(screen.container.querySelector("[data-work-docs-studio]")).toBeNull();
  });

  it("shows Restore previous version (never Undo) after an assistant replacement and restores it", async () => {
    using _state = freshState();
    const original = await fixtureBytes();
    server.bytes = original;
    await using screen = await mount("r1");
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();

    const assistantBytes = await replaceDocumentXml(original, (xml) =>
      xml.replace("Quarterly Report", "Assistant Rewrite"),
    );
    await serverWrite(assistantBytes, "assistant", await sha256Hex(original));
    await screen.rerender(<Harness revision="r2" withEditor />);

    const banner = screen.getByRole("status").filter({ hasText: "updated by the assistant" });
    await expect.element(banner).toBeVisible();
    await expect
      .element(banner.getByText("Brief.docx was updated by the assistant."))
      .toBeVisible();
    await expect
      .element(banner.getByText("The earlier version is kept in version history."))
      .toBeVisible();
    await expect.element(banner.getByRole("button", { name: "Version history" })).toBeVisible();
    await expect.element(banner.getByRole("button", { name: "Dismiss" })).toBeVisible();
    expectNoUndo(banner.element().textContent);

    await userEvent.click(banner.getByRole("button", { name: "Restore previous version" }));
    await vi.waitFor(() => expect(Array.from(server.bytes)).toEqual(Array.from(original)));
    await expect.element(screen.getByText("Quarterly Report").first()).toBeVisible();
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-work-replaced-banner]")).toBeNull(),
    );
    expect(toasts).toContain("Restored a previous version of Brief.docx.");
  });

  it("words an outside change on a viewer honestly and offers the pre-turn copy", async () => {
    using _state = freshState();
    const original = new TextEncoder().encode("pre-turn bytes");
    server.bytes = original;
    await using screen = await mount("r1", false);
    await vi.waitFor(() => expect(server.history).toHaveLength(0));
    // The turn-start snapshot, then a shell script overwrites the file directly.
    server.clock += 1;
    server.history.unshift({
      entry: {
        entryId: "20261214T090001000Z-0001-turnstart.docx",
        relativePath,
        timestamp: "20261214T090001000Z",
        writer: "turnstart",
        sizeBytes: original.byteLength,
        sha256: await sha256Hex(original),
      },
      bytes: original,
    });
    // The first listing has settled once the drawer shows the current file; close it again.
    openWorkFileVersionHistory(threadRef, fileSurface);
    await expect.element(page.getByRole("dialog").getByText("Current")).toBeVisible();
    closeWorkVersionHistory(threadRef, relativePath);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    server.bytes = new TextEncoder().encode("shell overwrite");
    await screen.rerender(<Harness revision="r2" withEditor={false} />);

    const banner = screen.getByRole("status").filter({ hasText: "changed on disk" });
    await expect
      .element(banner.getByText("Brief.docx changed on disk and was reloaded."))
      .toBeVisible();
    await expect
      .element(
        banner.getByText(
          "If a copy was saved before this turn, you can restore it from version history.",
        ),
      )
      .toBeVisible();
    expect(banner.element().textContent).not.toMatch(/safe|atomic|merged|undo/i);
    // A subsequent turn snapshots the new bytes before the original banner is clicked.
    const snapshot = server.history[0]!;
    server.history.unshift({
      entry: {
        ...snapshot.entry,
        entryId: "20261214T090002000Z-0002-turnstart.docx",
        sha256: await sha256Hex(server.bytes),
      },
      bytes: server.bytes,
    });
    openWorkFileVersionHistory(threadRef, fileSurface);
    await vi.waitFor(() =>
      expect(document.querySelectorAll("[data-work-version-history] li")).toHaveLength(3),
    );
    closeWorkVersionHistory(threadRef, relativePath);
    await expect.element(page.getByRole("dialog")).not.toBeInTheDocument();
    await userEvent.click(banner.getByRole("button", { name: "Restore previous version" }));
    await vi.waitFor(() => expect(new TextDecoder().decode(server.bytes)).toBe("pre-turn bytes"));
  });

  it("asks with Keep mine / Use the newer file / See changes on a dirty editor, keeping the edits", async () => {
    using _state = freshState();
    const original = await fixtureBytes();
    server.bytes = original;
    await using screen = await mount("r1");
    const heading = screen.getByText("Quarterly Report").first();
    await expect.element(heading).toBeVisible();
    await userEvent.click(heading, { force: true });
    await userEvent.keyboard("{End} mine");
    await expect.element(screen.getByText(/Quarterly Report mine/).first()).toBeVisible();

    // A shell write lands before the autosave: nothing records it in history.
    server.bytes = await replaceDocumentXml(original, (xml) =>
      xml.replace("Quarterly Report", "Shell Heading"),
    );
    await screen.rerender(<Harness revision="r2" withEditor />);

    const dialog = page.getByRole("dialog");
    await expect
      .element(dialog.getByRole("heading", { name: "Brief.docx changed while you were editing" }))
      .toBeVisible();
    await expect
      .element(
        dialog.getByText(
          "This file was modified directly on disk while you had unsaved edits open. Your unsaved edits are still here, and nothing was merged automatically. Choose how to continue.",
        ),
      )
      .toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Keep mine" })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "Use the newer file" })).toBeVisible();
    await expect.element(dialog.getByRole("button", { name: "See changes" })).toBeVisible();
    // A switch away and back must retain the unresolved draft and its original base.
    await userEvent.click(dialog.getByRole("button", { name: "Cancel" }));
    await screen.rerender(<Harness revision="r2" withEditor={false} />);
    await screen.rerender(<Harness revision="r2" withEditor />);
    await expect.element(dialog.getByRole("button", { name: "Keep mine" })).toBeVisible();
    expect(server.userWrites).toHaveLength(0);
    // The unsaved edit stays in the editor while the person decides.
    await expect.element(screen.getByText(/Quarterly Report mine/).first()).toBeVisible();

    await userEvent.click(dialog.getByRole("button", { name: "See changes" }));
    const compare = page.getByRole("dialog").filter({ hasText: "Changes in Brief.docx" });
    await expect.element(compare.getByRole("region", { name: "Your edits" })).toBeVisible();
    await expect.element(compare.getByRole("region", { name: "File on disk" })).toBeVisible();
    await expect
      .element(
        compare.getByRole("region", { name: "Your edits" }).getByText(/Quarterly Report mine/),
      )
      .toBeVisible();
    await expect
      .element(compare.getByRole("region", { name: "File on disk" }).getByText("Shell Heading"))
      .toBeVisible();

    const shellSha = await sha256Hex(server.bytes);
    await userEvent.click(compare.getByRole("button", { name: "Keep mine" }));
    await vi.waitFor(() =>
      expect(toasts).toContain(
        "Saved your version of Brief.docx. The replaced file was kept in version history.",
      ),
    );
    // Keep mine wrote against the newer file's hash, so the shell version is in history.
    expect(server.userWrites.at(-1)!.expectedSha256).toBe(shellSha);
    expect(server.history[0]!.entry.sha256).toBe(shellSha);
    const xml = await (
      await JSZip.loadAsync(server.bytes)
    )
      .file("word/document.xml")!
      .async("string");
    expect(xml).toContain("Quarterly Report mine");
    expectNoUndo(toasts.join(" "));
  });

  it("takes the newer file when chosen, dropping the edits only then", async () => {
    using _state = freshState();
    const original = await fixtureBytes();
    server.bytes = original;
    await using screen = await mount("r1");
    const heading = screen.getByText("Quarterly Report").first();
    await expect.element(heading).toBeVisible();
    await userEvent.click(heading, { force: true });
    await userEvent.keyboard("{End} mine");
    server.bytes = await replaceDocumentXml(original, (xml) =>
      xml.replace("Quarterly Report", "Newer Heading"),
    );
    await screen.rerender(<Harness revision="r2" withEditor />);
    const dialog = page.getByRole("dialog");
    await userEvent.click(dialog.getByRole("button", { name: "Use the newer file" }));
    await expect.element(screen.getByText("Newer Heading").first()).toBeVisible();
    expect(toasts).toContain("Loaded the newer file for Brief.docx.");
    expect(screen.container.querySelector("[data-work-conflict-bar]")).toBeNull();
  });

  it("detects a hold without a disk change and stops polling on unmount", async () => {
    using _state = freshState();
    using _clock = fakeTimers();
    const spy = vi.spyOn(transport, "list").mockImplementation(async () => ({
      entries: [],
      currentSha256: "a".repeat(64),
      held: server.held && {
        requestId: server.held.requestId,
        reconciliationOutcome: server.held.outcome,
      },
    }));
    try {
      {
        await using screen = await mount("idle", false);
        await act(() => vi.advanceTimersByTimeAsync(1));
        expect(screen.container.querySelector("[data-work-reconcile-notice]")).toBeNull();
        server.held = { requestId: "lost", outcome: "unknown_outcome" };
        await act(() => vi.advanceTimersByTimeAsync(10_000));
        expect(spy.mock.calls.some(([input]) => input.holdOnly)).toBe(true);
        expect(screen.container.querySelector("[data-work-reconcile-notice]")).not.toBeNull();
      }
      const calls = spy.mock.calls.length;
      await act(() => vi.advanceTimersByTimeAsync(20_000));
      expect(spy.mock.calls).toHaveLength(calls);
    } finally {
      spy.mockRestore();
    }
  });

  it("shows the live-edit hold notice while an assistant edit waits to be confirmed", async () => {
    using _state = freshState();
    server.bytes = new TextEncoder().encode("held");
    server.held = { requestId: "live-1", outcome: "unknown_outcome" };
    await using screen = await mount("r1", false);
    const notice = screen.getByRole("status").filter({ hasText: "Confirming edit" });
    await expect
      .element(notice.getByText("Waiting to confirm an earlier assistant edit"))
      .toBeVisible();
    await expect
      .element(
        notice.getByText(
          "Assistant edits to Brief.docx are paused until Atum confirms whether the previous edit finished. Your own saves and version history restore still work normally.",
        ),
      )
      .toBeVisible();

    server.held = { requestId: "live-1", outcome: "applied" };
    await userEvent.click(notice.getByRole("button", { name: "Check status" }));
    server.held = null;
    await userEvent.click(notice.getByRole("button", { name: "Check status" }));
    await vi.waitFor(() =>
      expect(screen.container.querySelector("[data-work-reconcile-notice]")).toBeNull(),
    );
    expect(toasts).toContain(
      "Confirmed the earlier edit to Brief.docx. Assistant edits can continue.",
    );
  });

  it("adds none of these controls in Code mode", () => {
    const surface = fileSurface;
    expect(workFileTabMenuItem({ threadRef, surface }, "code")).toBeNull();
    expect(
      workFileNotices(
        {
          environmentId,
          threadRef,
          cwd: "/workspace",
          relativePath,
          changeKey: "r1",
          editorBacked: true,
        },
        "code",
      ),
    ).toBeNull();
    expect(workFileTabMenuItem({ threadRef, surface }, "work")).toEqual({
      id: "work-version-history",
      label: "Version history",
    });
    expect(
      workFileTabMenuItem(
        { threadRef, surface: { ...surface, attachment: { id: "a" } as never } },
        "work",
      ),
    ).toBeNull();
  });
});
