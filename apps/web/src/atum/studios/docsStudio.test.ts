import { EnvironmentId, ThreadId, type WorkPanelBrokerLiveEditRequest } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { ArtifactFileSync } from "../../components/files/artifactFileSync";
import { filePreviewRenderer } from "../seams";
import { answerWorkEditorRequest } from "../workPanelTransport";
import { docsJournalEntries, docsOpaqueEntry } from "./docsJournal.logic";
import { answerDocsLiveEdit, type DocsLiveEditorApi, type DocsStudioMode } from "./docsLiveEdits";
import {
  hasWorkDocsStudioRefused,
  isWorkDocsStudioEnabled,
  recordWorkDocsStudioFallback,
  resetWorkDocsStudioFallbacksForTests,
  setWorkDocsStudioFlagForTests,
  workDocsStudioFallbackCount,
} from "./workDocsStudioFlag";

const BASE = "a".repeat(64);

function fakeEngine() {
  const paragraphs = [
    { story: "body", paraId: "body:p0", text: "Quarterly Report", styleId: "Heading1" },
    { story: "body", paraId: "body:p1", text: "Revenue grew in every region." },
  ];
  let version = 1;
  const applied: unknown[] = [];
  const proposed: unknown[] = [];
  const api: DocsLiveEditorApi = {
    readParagraphs: async () => ({ ok: true, version: `v${version}`, paragraphs }),
    findText: async (request) => ({ ok: true, version: `v${version}`, matches: [request.text] }),
    validateEdits: async () => ({ ok: true, version: `v${version}` }),
    applyEdits: async (request) => {
      if (request.expectVersion !== `v${version}`) {
        return { ok: false, version: `v${version}`, failure: { code: "stale-version" } };
      }
      applied.push(request);
      version += 1;
      return { ok: true, version: `v${version}`, applied: true };
    },
    proposeChanges: async (request) => {
      proposed.push(request);
      version += 1;
      return { ok: true, snapshot: { version: `v${version}`, proposals: request.proposals } };
    },
    getParagraphIdentities: async () => ({
      sessionId: "s1",
      paragraphs: paragraphs.map((paragraph) => ({
        session: {
          kind: "session" as const,
          sessionId: "s1",
          story: "body",
          paraId: paragraph.paraId,
        },
      })),
    }),
    findParagraphs: async (query) =>
      paragraphs.filter((paragraph) => paragraph.text.includes(query)),
    scrollToParagraph: async (paraId) =>
      paragraphs.some((paragraph) => paragraph.paraId === paraId),
  };
  return { api, applied, proposed, currentVersion: () => `v${version}` };
}

function fakeSync() {
  return new ArtifactFileSync(
    {
      serialize: async () => new Uint8Array([1]),
      load: () => undefined,
      write: async () => ({ status: "saved" }),
      readDisk: async () => new Uint8Array([1]),
      onStateChange: () => undefined,
    },
    BASE,
    60_000,
  );
}

function harness(options?: { mode?: DocsStudioMode; selection?: string }) {
  const engine = fakeEngine();
  const sync = fakeSync();
  const appliedEvents: Array<{ operation: string; undoable: boolean }> = [];
  let mutations = 0;
  const context = {
    api: () => engine.api,
    sync: () => sync,
    relativePath: () => "Brief.docx",
    mode: () => options?.mode ?? "editing",
    selection: () => options?.selection,
    author: "Atum Assistant",
    now: () => new Date("2026-12-14T00:00:00.000Z"),
    asLiveMutation: async <T>(mutation: () => Promise<T>) => {
      mutations += 1;
      return mutation();
    },
    onApplied: (event: { operation: string; undoable: boolean }) => appliedEvents.push(event),
  };
  const request = (
    operation: string,
    payload: unknown,
    overrides?: Partial<WorkPanelBrokerLiveEditRequest>,
  ): WorkPanelBrokerLiveEditRequest => ({
    kind: "live_edit",
    requestId: `req-${operation}-${Math.random()}`,
    threadId: ThreadId.make("thread-1"),
    relativePath: "Brief.docx",
    baseSha256: BASE,
    expectedVersion: sync.editorVersion,
    operation,
    payload: payload as never,
    ...overrides,
  });
  return {
    engine,
    sync,
    context,
    request,
    appliedEvents,
    mutations: () => mutations,
    run: (event: WorkPanelBrokerLiveEditRequest) => answerDocsLiveEdit(context, event),
  };
}

const insertStep = {
  op: "insertText",
  target: { kind: "paragraph", story: "body", paraId: "body:p0" },
  at: "end",
  text: " (draft)",
};

describe("Docs studio live edits (plan 5.5)", () => {
  it("reads paragraphs without counting an edit", async () => {
    const h = harness();
    const response = await h.run(h.request("readParagraphs", { view: "accepted" }));
    expect(response).toMatchObject({ status: "applied", editorVersion: 0 });
    expect(
      (response as unknown as { result: { paragraphs: unknown[] } }).result.paragraphs,
    ).toHaveLength(2);
    expect(h.sync.editorVersion).toBe(0);
    expect(h.mutations()).toBe(0);
  });

  it("applies one edit batch as one undo step and replays a repeated request id", async () => {
    const h = harness();
    const event = h.request("applyEdits", { expectVersion: "v1", steps: [insertStep] });
    expect(await h.run(event)).toMatchObject({ status: "applied", editorVersion: 1 });
    expect(h.engine.applied).toEqual([
      { expectVersion: "v1", source: "agent", history: "separate", steps: [insertStep] },
    ]);
    expect(h.appliedEvents).toEqual([{ operation: "applyEdits", undoable: true }]);
    // The same id again: the recorded result, nothing applied twice.
    expect(await h.run({ ...event, expectedVersion: 1 })).toMatchObject({
      status: "applied",
      editorVersion: 1,
    });
    expect(h.engine.applied).toHaveLength(1);
    expect(h.sync.pendingLiveRequestIds).toEqual([event.requestId]);
  });

  it("answers STALE_TARGET without mutating on a changed version, path, base or selection", async () => {
    const h = harness({ selection: "paragraph body:p1: Revenue grew" });
    const payload = { expectVersion: "v1", steps: [insertStep] };
    const cases: Array<[Partial<WorkPanelBrokerLiveEditRequest>, string]> = [
      [{ expectedVersion: 7 }, "version"],
      [{ relativePath: "Other.docx" }, "path"],
      [{ baseSha256: "b".repeat(64) }, "base"],
      [{ selection: "paragraph body:p0: Quarterly Report" }, "selection"],
    ];
    for (const [override, reason] of cases) {
      const event = h.request("applyEdits", payload, override);
      expect(await h.run(event)).toMatchObject({ status: "stale_target", reason });
      // Remembered as not applied for reconciliation.
      expect(h.sync.lookupLiveRequest(event.requestId)).toMatchObject({
        found: true,
        outcome: "not_applied",
      });
    }
    // The engine's own refusal of a changed document.
    expect(
      await h.run(h.request("applyEdits", { expectVersion: "v0", steps: [insertStep] })),
    ).toMatchObject({ status: "stale_target", reason: "version" });
    expect(h.engine.applied).toEqual([]);
    expect(h.sync.editorVersion).toBe(0);
    // The matching selection goes through.
    expect(
      await h.run(
        h.request("applyEdits", payload, { selection: "paragraph body:p1: Revenue grew" }),
      ),
    ).toMatchObject({ status: "applied" });
  });

  it("records edits as tracked suggestions in Suggesting mode and refuses edits in Viewing mode", async () => {
    const suggesting = harness({ mode: "suggesting" });
    await suggesting.run(
      suggesting.request("applyEdits", { expectVersion: "v1", steps: [insertStep] }),
    );
    expect(suggesting.engine.applied).toEqual([
      expect.objectContaining({
        steps: [
          {
            ...insertStep,
            suggest: { author: "Atum Assistant", date: "2026-12-14T00:00:00.000Z" },
          },
        ],
      }),
    ]);
    expect(suggesting.appliedEvents).toEqual([{ operation: "applyEdits", undoable: false }]);

    const viewing = harness({ mode: "viewing" });
    expect(
      await viewing.run(
        viewing.request("applyEdits", { expectVersion: "v1", steps: [insertStep] }),
      ),
    ).toMatchObject({ status: "stale_target", reason: "viewing" });
    expect(viewing.engine.applied).toEqual([]);
  });

  it("rechecks mode at mutation time and never offers false proof after worker failure", async () => {
    const options: { mode: DocsStudioMode } = { mode: "editing" };
    const h = harness(options);
    const request = h.request("applyEdits", { expectVersion: "v1", steps: [insertStep] });
    const pending = h.run(request);
    options.mode = "viewing";
    expect(await pending).toMatchObject({ status: "stale_target", reason: "viewing" });
    expect(h.engine.applied).toEqual([]);
    options.mode = "editing";
    vi.spyOn(h.engine.api, "applyEdits").mockRejectedValueOnce(new Error("worker disconnected"));
    const uncertain = { ...request, requestId: "uncertain" };
    expect(await h.run(uncertain)).toMatchObject({ status: "failed" });
    expect(h.sync.lookupLiveRequest(uncertain.requestId)).toEqual({ found: false });
  });

  it("proposes changes on session paragraph anchors with the assistant as author", async () => {
    const h = harness({ mode: "suggesting" });
    const event = h.request("proposeChanges", {
      expectVersion: "v1",
      proposals: [{ paraId: "body:p1", search: "grew", replaceWith: "rose" }],
    });
    expect(await h.run(event)).toMatchObject({ status: "applied", editorVersion: 1 });
    expect(h.engine.proposed).toEqual([
      {
        expectVersion: "v1",
        proposals: [
          {
            id: `${event.requestId}:0`,
            paragraph: { kind: "session", sessionId: "s1", story: "body", paraId: "body:p1" },
            suggest: { author: "Atum Assistant", date: "2026-12-14T00:00:00.000Z" },
            op: "replaceText",
            search: "grew",
            replaceWith: "rose",
          },
        ],
      },
    ]);
    expect(
      await h.run(
        h.request(
          "proposeChanges",
          {
            expectVersion: "v2",
            proposals: [{ paraId: "body:p9", search: "x", replaceWith: "y" }],
          },
          { expectedVersion: 1 },
        ),
      ),
    ).toMatchObject({ status: "stale_target", reason: "missing-target" });
  });

  it("selects and highlights a paragraph by id or text without counting an edit", async () => {
    const h = harness();
    expect(await h.run(h.request("selectText", { text: "Revenue" }))).toMatchObject({
      status: "applied",
      result: { paraId: "body:p1" },
    });
    expect(await h.run(h.request("highlight", { paraId: "body:p0" }))).toMatchObject({
      status: "applied",
    });
    expect(await h.run(h.request("highlight", { paraId: "body:p9" }))).toMatchObject({
      status: "stale_target",
      reason: "missing-target",
    });
    expect(await h.run(h.request("deleteEverything", {}))).toMatchObject({
      status: "stale_target",
      reason: "unsupported_operation",
    });
    expect(h.sync.editorVersion).toBe(0);
  });

  it("routes broker live edits to a studio editor and keeps the backup editor file-backed", async () => {
    const h = harness();
    const event = h.request("readContent", {});
    const studio = {
      dirty: false,
      editorInstanceId: "e1",
      flush: () => h.sync.flush(),
      lookupLiveRequest: (id: string) => h.sync.lookupLiveRequest(id),
      liveEdit: (request: WorkPanelBrokerLiveEditRequest) => h.run(request),
    };
    expect(await answerWorkEditorRequest(studio, event)).toMatchObject({ status: "applied" });
    const { liveEdit: _ignored, ...backup } = studio;
    expect(await answerWorkEditorRequest(backup, event)).toEqual({
      kind: "live_edit",
      requestId: event.requestId,
      status: "stale_target",
      reason: "file_backed_editor",
    });
  });
});

describe("Docs studio journal (plan 5.2)", () => {
  it("writes a text entry for changed paragraphs and a format entry for formatting", () => {
    const entries = docsJournalEntries({
      path: "Brief.docx",
      at: "2026-12-14T00:00:00.000Z",
      before: [
        { paraId: "p0", text: "Quarterly Report", styleId: "Heading1" },
        { paraId: "p1", text: "Revenue grew." },
        { paraId: "p2", text: "Old note" },
      ],
      after: [
        { paraId: "p0", text: "Quarterly Report", styleId: "Title" },
        { paraId: "p1", text: "Doanh thu tăng. 売上増加。" },
        { paraId: "p3", text: "New line" },
      ],
      formatChanges: [{ target: "p1", property: "bold" }],
    });
    expect(entries).toEqual([
      {
        path: "Brief.docx",
        at: "2026-12-14T00:00:00.000Z",
        summary: {
          kind: "text",
          path: "Brief.docx",
          anchor: "p1, p3, p2",
          diff: "- Revenue grew.\n+ Doanh thu tăng. 売上増加。\n+ New line\n- Old note",
        },
      },
      {
        path: "Brief.docx",
        at: "2026-12-14T00:00:00.000Z",
        summary: { kind: "format", target: "p0, p1", properties: ["paragraph style", "bold"] },
      },
    ]);
  });

  it("keeps formatting-only edits as one format entry and never hides an edit", () => {
    const same = [{ paraId: "p0", text: "Title" }];
    expect(
      docsJournalEntries({
        path: "a.docx",
        before: same,
        after: same,
        formatChanges: [
          { target: "p0", property: "italic" },
          { target: "p0", property: "italic" },
        ],
      }),
    ).toEqual([
      { path: "a.docx", summary: { kind: "format", target: "p0", properties: ["italic"] } },
    ]);
    expect(
      docsJournalEntries({ path: "a.docx", before: same, after: same, formatChanges: [] }),
    ).toEqual([]);
    expect(docsOpaqueEntry("a.docx")).toEqual({
      path: "a.docx",
      summary: { kind: "opaque", path: "a.docx", note: "changed, details unavailable" },
    });
  });
});

describe("Docs studio flag and fallback counter", () => {
  afterEach(() => {
    setWorkDocsStudioFlagForTests(undefined);
    resetWorkDocsStudioFallbacksForTests();
    vi.unstubAllEnvs();
  });

  it("is off by default and on only when asked", () => {
    expect(isWorkDocsStudioEnabled()).toBe(false);
    vi.stubEnv("VITE_WORK_DOCS_STUDIO_BETTER_OFFICE", "1");
    expect(isWorkDocsStudioEnabled()).toBe(true);
    setWorkDocsStudioFlagForTests(false);
    expect(isWorkDocsStudioEnabled()).toBe(false);
  });

  it("counts each refused file once and keeps it on the backup editor", () => {
    expect(workDocsStudioFallbackCount()).toBe(0);
    recordWorkDocsStudioFallback("t1\u0000a.docx");
    recordWorkDocsStudioFallback("t1\u0000a.docx");
    recordWorkDocsStudioFallback("t1\u0000b.docx");
    expect(workDocsStudioFallbackCount()).toBe(2);
    expect(hasWorkDocsStudioRefused("t1\u0000a.docx")).toBe(true);
    expect(hasWorkDocsStudioRefused("t1\u0000c.docx")).toBe(false);
  });

  it("never mounts a studio in Code mode, even with the flag on", () => {
    setWorkDocsStudioFlagForTests(true);
    const environmentId = EnvironmentId.make("environment-local");
    const input = {
      environmentId,
      resource: { _tag: "media-file" as const, threadId: ThreadId.make("t"), path: "/w/a.docx" },
      cwd: "/w",
      relativePath: "a.docx",
      revision: "r1",
      fallback: null,
    };
    expect(filePreviewRenderer(input, "code")).toBeNull();
    expect(filePreviewRenderer(input, "work")).not.toBeNull();
  });
});
