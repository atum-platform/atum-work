// @effect-diagnostics nodeBuiltinImport:off -- Exercise real filesystem boundaries and build a small ZIP fixture.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import * as HostProcess from "@t3tools/shared/HostProcess";
import { RunId, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as TestClock from "effect/testing/TestClock";
import { expect, vi } from "vite-plus/test";
import { assertWorkBrandText } from "@t3tools/shared/workBrandCheck";
import { buildWorkHtmlDeckScaffold } from "@t3tools/shared/workDeckTemplate";
import {
  consumeRunWorkDeliverable,
  formatActivePanelAppContext,
  prepareWorkAuthoringContext,
  prepareWorkDeliverable,
  readWorkAuthoringRuntimeAvailability,
  readWorkAuthoringRuntimeEnv,
  saveWorkDeliverable,
  selectWorkDeliverable,
  settleWorkDeliverable,
  validateWorkspaceDeliverable,
} from "./workDeliverable.ts";
import { validateWorkDocx, WORK_DOCX_MAX_BYTES } from "./workDocx.ts";
import { prepareWorkStarter } from "./workStarter.ts";

const wordNamespace = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const editableBody = "<w:p><w:r><w:t>Weekly pilot memo</w:t></w:r></w:p>";

function memoZip(body: string) {
  const parts = {
    "[Content_Types].xml":
      '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/></Types>',
    "_rels/.rels":
      '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/></Relationships>',
    "word/document.xml": `<w:document xmlns:w="${wordNamespace}"><w:body>${body}</w:body></w:document>`,
  };
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const [path, xml] of Object.entries(parts)) {
    const name = Buffer.from(path);
    const data = Buffer.from(xml);
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50);
    local.writeUInt16LE(20, 4);
    local.writeUInt32LE(NodeZlib.crc32(data), 14);
    local.writeUInt32LE(data.length, 18);
    local.writeUInt32LE(data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, data);
    directory.push(central, name);
    offset += local.length + name.length + data.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50);
  end.writeUInt16LE(directory.length / 2, 8);
  end.writeUInt16LE(directory.length / 2, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

it.effect("a DOCX needs well-formed Word XML with editable text", () =>
  Effect.gen(function* () {
    const valid = memoZip(editableBody);
    expect(yield* validateWorkDocx(valid)).toBe(true);
    expect(yield* validateWorkDocx(memoZip("<w:p/>"))).toBe(false);
    expect(yield* validateWorkDocx(memoZip("<w:p>"))).toBe(false);
    expect(yield* validateWorkDocx(memoZip(editableBody + "<w:altChunk/>"))).toBe(false);
    expect(yield* validateWorkDocx(Buffer.from("Memo.docx"))).toBe(false);
  }),
);

it.effect(
  "pins only Word Scratch output and emits a bounded regular DOCX over the inherited host channel",
  () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-docx-")),
      );
      const scratchRoot = NodePath.join(root, "scratch");
      const workspace = NodePath.join(scratchRoot, "memo");
      const skill = NodePath.join(workspace, ".claude", "skills", "work-document");
      const run = { threadId: ThreadId.make("thread"), runId: RunId.make("run") };
      const processFields = ["connected", "send"] as const;
      const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
      const send = vi.fn(
        (message: { type: string; artifactId: string }, cb: (error: null) => void) => {
          if (message.type === "work-deliverable-pin") {
            process.emit(
              "message",
              { type: "work-deliverable-pinned", artifactId: message.artifactId, accepted: false },
              undefined,
            );
          }
          cb(null);
          return true;
        },
      );
      try {
        Object.defineProperty(process, "connected", { configurable: true, value: true });
        Object.defineProperty(process, "send", { configurable: true, value: send });
        vi.stubEnv("ATUM_WORK_MEMO_PYTHON", NodePath.join(root, "python"));
        vi.stubEnv("ATUM_WORK_MEMO_SCRIPT", NodePath.join(root, "memo.py"));
        yield* Effect.promise(() => NodeFSP.mkdir(skill, { recursive: true }));
        const prepare = () =>
          prepareWorkDeliverable({ ...run, workspace, scratchRoot, allowMemo: true });
        expect(yield* prepare()).toBeUndefined();
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(skill, "SKILL.md"), "Write Word documents."),
        );
        const pinned = yield* prepare();
        expect(pinned).toBeDefined();
        if (!pinned) throw new Error("Expected a pinned output slot");
        const identity = { ...run, artifactId: pinned.artifactId };
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspace));
        const directory = NodePath.join(canonicalWorkspace, `.work-output-${pinned.artifactId}`);
        const docx = NodePath.join(directory, "Memo.docx");
        expect(send.mock.calls.at(-1)?.[0]).toEqual({
          type: "work-deliverable-pin",
          ...identity,
          outputRoot: directory,
        });
        if (platform !== "win32") {
          const stat = yield* Effect.promise(() => NodeFSP.lstat(directory));
          expect(stat.mode & 0o777).toBe(0o700);
        }
        const settle = () => settleWorkDeliverable(identity, workspace);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(workspace, "Memo.docx"), memoZip(editableBody)),
        );
        yield* settle();
        if (platform !== "win32") {
          yield* Effect.promise(() => NodeFSP.symlink(NodePath.join(workspace, "Memo.docx"), docx));
          yield* settle();
          yield* Effect.promise(() => NodeFSP.rm(docx));
        }
        yield* Effect.promise(() => NodeFSP.writeFile(docx, memoZip("<w:p/>")));
        yield* settle();
        yield* Effect.promise(() => NodeFSP.truncate(docx, WORK_DOCX_MAX_BYTES + 1));
        yield* settle();
        expect(send).toHaveBeenCalledTimes(1);
        yield* Effect.promise(() => NodeFSP.writeFile(docx, memoZip(editableBody)));
        yield* settle();
        expect(send.mock.calls.at(-1)?.[0]).toEqual({
          type: "work-deliverable-settled",
          ...identity,
          result: { path: "Memo.docx", format: "docx", preview: null },
        });
      } finally {
        vi.unstubAllEnvs();
        for (const [index, key] of processFields.entries()) {
          const original = originals[index];
          if (original) Object.defineProperty(process, key, original);
          else Reflect.deleteProperty(process, key);
        }
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

const designs = {
  html: '<!doctype html><html><head><meta charset="utf-8" /></head><body><h1>Draft&nbsp;flyer &mdash; Saturday</h1></body></html>',
  svg: '<svg xmlns="http://www.w3.org/2000/svg" width="480" height="320"><text x="20" y="40">Draft diagram</text></svg>',
};

it.effect("installs the host design guidance once and points other providers to it", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-design-starter-" });
    const staged = NodePath.join(root, "SKILL.md");
    const workspace = NodePath.join(root, "design");
    const skill = "Use editable markup and system fonts.";
    yield* fs.writeFileString(staged, skill);
    vi.stubEnv("ATUM_WORK_DESIGN_SKILL", staged);
    try {
      yield* prepareWorkStarter(workspace, "svg");
      expect(
        yield* fs.readFileString(NodePath.join(workspace, ".claude/skills/work-design/SKILL.md")),
      ).toBe(skill);
      expect(yield* fs.exists(NodePath.join(workspace, ".agents"))).toBe(false);
      expect(yield* fs.readFileString(NodePath.join(workspace, "AGENTS.md"))).toContain(
        ".claude/skills/work-design/SKILL.md",
      );
    } finally {
      vi.unstubAllEnvs();
    }
  }).pipe(Effect.provide(NodeServices.layer)),
);

it.effect.each(["html", "svg"] as const)(
  "settles one editable %s and preserves the first output on same-thread revision",
  (format) =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-design-")),
      );
      const scratchRoot = NodePath.join(root, "scratch");
      const workspace = NodePath.join(scratchRoot, "design");
      const starter = NodePath.join(workspace, ".claude", "skills", "work-design");
      const staged = NodePath.join(root, "SKILL.md");
      const threadId = ThreadId.make("design-thread");
      const fields = ["connected", "send"] as const;
      const originals = fields.map((key) => Object.getOwnPropertyDescriptor(process, key));
      const send = vi.fn(
        (message: { type: string; artifactId: string }, cb: (error: null) => void) => {
          if (message.type === "work-deliverable-pin") {
            process.emit(
              "message",
              { type: "work-deliverable-pinned", artifactId: message.artifactId, accepted: true },
              undefined,
            );
          }
          cb(null);
          return true;
        },
      );
      try {
        Object.defineProperty(process, "connected", { configurable: true, value: true });
        Object.defineProperty(process, "send", { configurable: true, value: send });
        vi.stubEnv("ATUM_WORK_MEMO_PYTHON", undefined);
        vi.stubEnv("ATUM_WORK_MEMO_SCRIPT", undefined);
        vi.stubEnv("ATUM_WORK_DESIGN_SKILL", staged);
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(starter, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(starter, "SKILL.md"), "Existing Design starter.");
        });
        const prepare = (runId: RunId) =>
          prepareWorkDeliverable({
            threadId,
            runId,
            workspace,
            scratchRoot,
            allowMemo: false,
          });
        const runId = RunId.make("first");
        expect(yield* prepare(runId)).toBeUndefined();
        yield* Effect.promise(() =>
          NodeFSP.writeFile(staged, "Use editable markup and system fonts."),
        );
        const output = yield* prepare(runId);
        if (!output) throw new Error("Expected a pinned design output");
        expect(output.context.text).not.toContain("Use editable markup and system fonts.");
        expect(output.context.text.split("\n")).toHaveLength(1);
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspace));
        const slot = (artifactId: string) =>
          NodePath.join(canonicalWorkspace, `.work-output-${artifactId}`);
        const outputRoot = slot(output.artifactId);
        const identity = { threadId, runId, artifactId: output.artifactId };
        const filename = `Design.${format}`;
        const source = NodePath.join(outputRoot, filename);
        const otherFormat = format === "html" ? "svg" : "html";
        const alternate = NodePath.join(outputRoot, `Design.${otherFormat}`);
        expect(output.context.text).toContain(source);
        expect(output.context.text).toContain(alternate);
        expect(send).toHaveBeenLastCalledWith(
          { type: "work-deliverable-pin", ...identity, outputRoot },
          expect.any(Function),
        );
        const settle = () => settleWorkDeliverable(identity, workspace, format);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(workspace, filename), designs[format]),
        );
        expect(yield* selectWorkDeliverable(workspace, output)).toBeUndefined();
        yield* settle();
        if (platform !== "win32") {
          yield* Effect.promise(() => NodeFSP.symlink(NodePath.join(workspace, filename), source));
          yield* settle();
          yield* Effect.promise(() => NodeFSP.unlink(source));
        }
        yield* Effect.promise(() => NodeFSP.writeFile(source, ""));
        yield* settle();
        yield* Effect.promise(() => NodeFSP.truncate(source, 512 * 1024 + 1));
        yield* settle();
        expect(send).toHaveBeenCalledTimes(1);
        yield* Effect.promise(() => NodeFSP.writeFile(source, "Desktop validates these bytes."));
        expect(yield* selectWorkDeliverable(workspace, output)).toBe(format);
        yield* settle();
        expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
          type: "work-deliverable-settled",
          result: { path: filename, format },
        });
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(source, designs[format]);
          await NodeFSP.writeFile(alternate, designs[otherFormat]);
        });
        expect(yield* selectWorkDeliverable(workspace, output)).toBeUndefined();
        yield* Effect.promise(() => NodeFSP.unlink(alternate));
        expect(yield* selectWorkDeliverable(workspace, output)).toBe(format);
        yield* settle();
        expect(send).toHaveBeenLastCalledWith(
          {
            type: "work-deliverable-settled",
            ...identity,
            result: { path: filename, format, preview: null },
          },
          expect.any(Function),
        );

        const revisionRunId = RunId.make("revision");
        const revision = yield* prepare(revisionRunId);
        if (!revision) throw new Error("Expected a revision output slot");
        expect(revision.artifactId).not.toBe(output.artifactId);
        const revisedSource = NodePath.join(slot(revision.artifactId), filename);
        yield* Effect.promise(() =>
          NodeFSP.writeFile(revisedSource, designs[format].replace("Draft", "Final")),
        );
        expect(yield* selectWorkDeliverable(workspace, revision)).toBe(format);
        yield* settleWorkDeliverable(
          { threadId, runId: revisionRunId, artifactId: revision.artifactId },
          workspace,
          format,
        );
        expect(send.mock.calls.at(-1)?.[0]).toMatchObject({
          runId: revisionRunId,
          artifactId: revision.artifactId,
        });
        expect(yield* Effect.promise(() => NodeFSP.readFile(source, "utf8"))).toBe(designs[format]);
      } finally {
        vi.unstubAllEnvs();
        for (const [index, key] of fields.entries()) {
          const original = originals[index];
          if (original) Object.defineProperty(process, key, original);
          else Reflect.deleteProperty(process, key);
        }
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it("formats active right-panel context with resolved workspace paths, slide position, and traversal omission", () => {
  const cwd = "/work/project";
  const context = formatActivePanelAppContext(
    {
      isOpen: true,
      activeSurfaceId: "file:decks/q4-review.pptx",
      activeFile: { relativePath: "decks/q4-review.pptx", slideIndex: 3, slideCount: 10 },
      openFilePaths: ["decks/q4-review.pptx", "models/budget.xlsx", "../secret.txt", "/etc/passwd"],
    },
    cwd,
  );
  expect(context).toBeDefined();
  expect(context?.key).toBe("work_active_panel");
  expect(context?.text).toContain("Right-hand side panel: open");
  expect(context?.text).toContain(
    `Active file: decks/q4-review.pptx (format: pptx, absolute path: ${NodePath.resolve(cwd, "decks/q4-review.pptx")})`,
  );
  expect(context?.text).toContain("Current slide: 3 / 10");
  expect(context?.text).toContain(
    `models/budget.xlsx (${NodePath.resolve(cwd, "models/budget.xlsx")})`,
  );
  expect(context?.text).not.toContain("secret.txt");
  expect(context?.text).not.toContain("/etc/passwd");
  assertWorkBrandText("work_active_panel", context!.text);

  expect(
    formatActivePanelAppContext(
      {
        isOpen: true,
        activeSurfaceId: "file:../outside.pptx",
        activeFile: { relativePath: "../outside.pptx", slideIndex: 1, slideCount: 5 },
        openFilePaths: ["../outside.pptx", "/etc/passwd"],
      },
      cwd,
    ),
  ).toBeUndefined();

  expect(
    formatActivePanelAppContext(
      { isOpen: true, activeSurfaceId: "terminal:1", openFilePaths: [] },
      cwd,
    ),
  ).toBeUndefined();
});

it.effect(
  "omits symlink-escaping paths from work_active_panel using canonical workspace containment",
  () =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      if (platform === "win32") return;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-panel-symlink-")),
      );
      const workspace = NodePath.join(root, "workspace");
      const outside = NodePath.join(root, "outside");
      try {
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(workspace, { recursive: true });
          await NodeFSP.mkdir(outside, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(outside, "secret.txt"), "top-secret");
          await NodeFSP.writeFile(NodePath.join(workspace, "notes.md"), "inside");
          await NodeFSP.symlink(
            NodePath.join(outside, "secret.txt"),
            NodePath.join(workspace, "linked-secret.txt"),
          );
          await NodeFSP.symlink(outside, NodePath.join(workspace, "escape-dir"));
        });

        const context = formatActivePanelAppContext(
          {
            isOpen: true,
            activeSurfaceId: "file:linked-secret.txt",
            activeFile: { relativePath: "linked-secret.txt" },
            openFilePaths: ["linked-secret.txt", "escape-dir/pending.docx", "notes.md"],
          },
          workspace,
        );
        expect(context).toBeDefined();
        expect(context?.text).not.toContain("linked-secret.txt");
        expect(context?.text).not.toContain("escape-dir");
        expect(context?.text).not.toContain("Active file:");
        expect(context?.text).toContain("notes.md");
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it("keeps work_active_panel strictly within Codex's 4,000-byte UTF-8 cap on 12 long CJK paths while preserving active file and slide", () => {
  const cwd = "/work/日本語ワークスペース";
  const cjkTabs = Array.from(
    { length: 12 },
    (_, index) =>
      `資料フォルダ_${index + 1}/${"季度财务分析报告与战略规划汇总演示文稿".repeat(4)}_${index + 1}.xlsx`,
  );
  const activeRel = "発表資料/四半期レビュー経営会議.pptx";
  const context = formatActivePanelAppContext(
    {
      isOpen: true,
      activeSurfaceId: `file:${activeRel}`,
      activeFile: { relativePath: activeRel, slideIndex: 5, slideCount: 18 },
      openFilePaths: [activeRel, ...cjkTabs],
    },
    cwd,
  );
  expect(context).toBeDefined();
  expect(Buffer.byteLength(context!.text, "utf8")).toBeLessThanOrEqual(4_000);
  expect(context!.text).toContain(`Active file: ${activeRel}`);
  expect(context!.text).toContain("Current slide: 5 / 18");
  expect(context!.text).toMatch(/\+\d+ more$/);
});

it.effect(
  "injects universal pptx/xlsx/docx/design authoring runtime context in regular folders and respects env fallbacks",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-authoring-")),
      );
      try {
        const py = "/opt/atum-work/python3";
        const memoPy = "/opt/atum-work/memo-python";
        const validatePptx = "/opt/atum-work/validate_pptx.py";
        const validateXlsx = "/opt/atum-work/validate_xlsx.py";

        vi.stubEnv("ATUM_WORK_PYTHON", "");
        vi.stubEnv("ATUM_WORK_MEMO_PYTHON", memoPy);
        vi.stubEnv("ATUM_WORK_VALIDATE_PPTX", validatePptx);
        vi.stubEnv("ATUM_WORK_VALIDATE_XLSX", validateXlsx);
        expect(readWorkAuthoringRuntimeEnv().python).toBe(memoPy);

        vi.stubEnv("ATUM_WORK_PYTHON", py);
        expect(readWorkAuthoringRuntimeEnv().python).toBe(py);

        const unrelated = yield* prepareWorkAuthoringContext({
          workspace: root,
          messageText: "Refactor the HTTP middleware",
        });
        expect(unrelated).toBeUndefined();

        const deckAndSheet = yield* prepareWorkAuthoringContext({
          workspace: root,
          messageText: "Build a Q4 financial model spreadsheet from our open slide deck",
          activePanelContext: {
            isOpen: true,
            activeSurfaceId: "file:decks/q4.pptx",
            activeFile: { relativePath: "decks/q4.pptx", slideIndex: 2, slideCount: 8 },
            openFilePaths: ["decks/q4.pptx"],
          },
        });
        expect(deckAndSheet).toBeDefined();
        expect(deckAndSheet?.key).toBe("work_authoring_runtime");
        expect(deckAndSheet?.text).toContain(py);
        expect(deckAndSheet?.text).toContain(validatePptx);
        expect(deckAndSheet?.text).toContain(validateXlsx);
        expect(deckAndSheet?.text).toContain("investor-pitch-deck.pptx");
        expect(deckAndSheet?.text).toContain("q4-budget-model.xlsx");
        expect(Buffer.byteLength(deckAndSheet!.text, "utf8")).toBeLessThan(4000);
        assertWorkBrandText("work_authoring_runtime", deckAndSheet!.text);

        // IPC settlement stays safely guarded for formats Desktop hasn't opted into.
        expect(
          yield* selectWorkDeliverable(root, {
            artifactId: "artifact-1",
            formats: ["pptx", "xlsx"],
          }),
        ).toBeUndefined();
      } finally {
        vi.unstubAllEnvs();
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it.effect("writes concrete starter instructions with semantic naming guidance", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "work-starter-copy-" });
    const slidesDir = NodePath.join(root, "slides");
    yield* prepareWorkStarter(slidesDir, "pptx");
    const agents = yield* fs.readFileString(NodePath.join(slidesDir, "AGENTS.md"));
    expect(agents).toContain("PPTX validator");
    expect(agents).toContain("investor-pitch-deck.pptx");
    expect(agents).not.toContain("Use the host-provided local authoring runtime when available.");
    assertWorkBrandText("work-starter-pptx", agents);
  }).pipe(Effect.provide(NodeServices.layer)),
);

function makeZipEntries(
  entries: ReadonlyArray<{
    readonly path: string;
    readonly data: Buffer;
    readonly deflate?: boolean;
  }>,
) {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path);
    const compressed = entry.deflate ? NodeZlib.deflateRawSync(entry.data) : entry.data;
    const method = entry.deflate ? 8 : 0;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(method, 8);
    local.writeUInt32LE(NodeZlib.crc32(entry.data), 14);
    local.writeUInt32LE(compressed.length, 18);
    local.writeUInt32LE(entry.data.length, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    local.copy(central, 6, 4, 28);
    central.writeUInt32LE(offset, 42);
    files.push(local, name, compressed);
    directory.push(central, name);
    offset += local.length + name.length + compressed.length;
  }
  const central = Buffer.concat(directory);
  const end = Buffer.alloc(22);
  end.writeUInt32LE(0x06054b50, 0);
  end.writeUInt16LE(entries.length, 8);
  end.writeUInt16LE(entries.length, 10);
  end.writeUInt32LE(central.length, 12);
  end.writeUInt32LE(offset, 16);
  return Buffer.concat([...files, central, end]);
}

it.effect(
  "saveWorkDeliverable enforces Desktop IPC contract: docx/html/svg require accepted pin and valid ack, pptx/xlsx skip IPC, and symlink escapes fail",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-save-all-")),
      );
      const workspace = NodePath.join(root, "workspace");
      const outside = NodePath.join(root, "outside.html");
      const threadId = ThreadId.make("save-thread");
      const runId = RunId.make("save-run");
      const makeZip = (parts: Readonly<Record<string, string>>) =>
        makeZipEntries(
          Object.entries(parts).map(([entryPath, xml]) => ({
            path: entryPath,
            data: Buffer.from(xml),
          })),
        );

      const processFields = ["connected", "send"] as const;
      const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
      let nextPinAccepted = true;
      let nextAckState: "saved" | "drive_unavailable" | "invalid" | "cancelled" | "omit" = "saved";
      let onSettledSent: (() => void) | null = null;
      const send = vi.fn(
        (
          message: {
            type: string;
            artifactId: string;
            outputRoot?: string;
            result?: { path: string; format: string; preview: unknown };
          },
          cb: (error: null) => void,
        ) => {
          if (message.type === "work-deliverable-pin") {
            process.emit(
              "message",
              {
                type: "work-deliverable-pinned",
                artifactId: message.artifactId,
                accepted: nextPinAccepted,
              },
              undefined,
            );
          } else if (message.type === "work-deliverable-settled") {
            if (nextAckState !== "omit") {
              process.emit(
                "message",
                {
                  type: "work-deliverable-ack",
                  artifactId: message.artifactId,
                  status: { state: nextAckState },
                },
                undefined,
              );
            }
            onSettledSent?.();
          }
          cb(null);
          return true;
        },
      );

      try {
        Object.defineProperty(process, "connected", { configurable: true, value: true });
        Object.defineProperty(process, "send", { configurable: true, value: send });
        vi.stubEnv("ATUM_WORK_PYTHON", "/opt/work/python");
        vi.stubEnv("ATUM_WORK_VALIDATE_PPTX", "/opt/work/validate_pptx.py");
        vi.stubEnv("ATUM_WORK_VALIDATE_XLSX", "");
        expect(readWorkAuthoringRuntimeAvailability()).toEqual({
          python: true,
          validatePptx: true,
          validateXlsx: false,
          memoScript: false,
          designSkill: false,
        });

        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(workspace, { recursive: true });
          await NodeFSP.writeFile(outside, "<html><body>outside</body></html>");
          await NodeFSP.symlink(outside, NodePath.join(workspace, "escaped.html"));
          await NodeFSP.writeFile(NodePath.join(workspace, "memo.docx"), memoZip(editableBody));
          await NodeFSP.writeFile(
            NodePath.join(workspace, "preview.png"),
            Buffer.from([137, 80, 78, 71]),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, "deck.pptx"),
            makeZip({
              "[Content_Types].xml": "<Types/>",
              "ppt/presentation.xml": "<presentation/>",
              "ppt/slides/slide1.xml": "<sld/>",
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, "budget.xlsx"),
            makeZip({
              "[Content_Types].xml": "<Types/>",
              "xl/workbook.xml": "<workbook/>",
              "xl/worksheets/sheet1.xml": "<worksheet/>",
            }),
          );
          await NodeFSP.writeFile(NodePath.join(workspace, "flyer.html"), designs.html);
          await NodeFSP.writeFile(NodePath.join(workspace, "diagram.svg"), designs.svg);
        });

        const escaped = yield* saveWorkDeliverable({
          threadId,
          runId,
          workspace,
          relativePath: "escaped.html",
        });
        expect(escaped.ok).toBe(false);

        // 1. pptx and xlsx MUST report hostSynced: false without sending any Desktop IPC.
        for (const [file, format] of [
          ["deck.pptx", "pptx"],
          ["budget.xlsx", "xlsx"],
        ] as const) {
          send.mockClear();
          const res = yield* saveWorkDeliverable({
            threadId,
            runId,
            workspace,
            relativePath: file,
          });
          expect(res.ok, file).toBe(true);
          if (!res.ok) continue;
          expect(res.saved.format).toBe(format);
          expect(res.saved.hostSynced).toBe(false);
          expect(res.saved.settled).toBe(false);
          expect(res.saved.hostSyncReason).toContain(format);
          expect(send).not.toHaveBeenCalled();
          expect(consumeRunWorkDeliverable(threadId, runId)).toBeUndefined();
        }

        // 2. docx, html, svg with accepted: true + valid ack -> hostSynced: true, preview: null.
        for (const [file, format] of [
          ["memo.docx", "docx"],
          ["flyer.html", "html"],
          ["diagram.svg", "svg"],
        ] as const) {
          send.mockClear();
          nextPinAccepted = true;
          nextAckState = "saved";
          const res = yield* saveWorkDeliverable({
            threadId,
            runId,
            workspace,
            relativePath: file,
            previewRelativePath: "preview.png",
          });
          expect(res.ok, file).toBe(true);
          if (!res.ok) continue;
          expect(res.saved.format).toBe(format);
          expect(res.saved.hostSynced).toBe(true);
          expect(res.saved.settled).toBe(true);
          expect(res.saved.hostSyncReason).toBeUndefined();
          expect(send).toHaveBeenCalledTimes(2);
          expect(send.mock.calls[0]?.[0]).toMatchObject({
            type: "work-deliverable-pin",
            threadId,
            runId,
            artifactId: res.saved.artifactId,
          });
          expect(send.mock.calls[1]?.[0]).toEqual({
            type: "work-deliverable-settled",
            threadId,
            runId,
            artifactId: res.saved.artifactId,
            result: { path: file, format, preview: null },
          });
          expect(consumeRunWorkDeliverable(threadId, runId)).toEqual({
            artifactId: res.saved.artifactId,
            format,
            relativePath: file,
            hostSynced: true,
          });
        }

        // 3. Pin rejected (accepted: false) -> cleans up staging dir, never sends settled, hostSynced: false.
        send.mockClear();
        nextPinAccepted = false;
        const rejectedPin = yield* saveWorkDeliverable({
          threadId,
          runId,
          workspace,
          relativePath: "memo.docx",
        });
        expect(rejectedPin.ok).toBe(true);
        if (rejectedPin.ok) {
          expect(rejectedPin.saved.hostSynced).toBe(false);
          expect(rejectedPin.saved.settled).toBe(false);
          expect(rejectedPin.saved.hostSyncReason).toBeDefined();
          expect(send).toHaveBeenCalledTimes(1);
          expect(send.mock.calls[0]?.[0]).toMatchObject({ type: "work-deliverable-pin" });
          const stagedDir = NodePath.join(
            workspace,
            `.work-output-${rejectedPin.saved.artifactId}`,
          );
          const exists = yield* Effect.promise(() =>
            NodeFSP.lstat(stagedDir)
              .then(() => true)
              .catch(() => false),
          );
          expect(exists).toBe(false);
          expect(consumeRunWorkDeliverable(threadId, runId)).toBeUndefined();
        }

        // 4. Ack returns invalid -> hostSynced: false, cleans up staging dir, does not record run deliverable.
        send.mockClear();
        nextPinAccepted = true;
        nextAckState = "invalid";
        const invalidAck = yield* saveWorkDeliverable({
          threadId,
          runId,
          workspace,
          relativePath: "flyer.html",
        });
        expect(invalidAck.ok).toBe(true);
        if (invalidAck.ok) {
          expect(invalidAck.saved.hostSynced).toBe(false);
          expect(invalidAck.saved.settled).toBe(false);
          expect(invalidAck.saved.hostSyncReason).toContain("invalid");
          expect(send).toHaveBeenCalledTimes(2);
          const stagedDir = NodePath.join(workspace, `.work-output-${invalidAck.saved.artifactId}`);
          const exists = yield* Effect.promise(() =>
            NodeFSP.lstat(stagedDir)
              .then(() => true)
              .catch(() => false),
          );
          expect(exists).toBe(false);
          expect(consumeRunWorkDeliverable(threadId, runId)).toBeUndefined();
        }

        // 5. Missing ack (settlement timeout) -> hostSynced: false, cleans up staging dir, does not record run deliverable.
        send.mockClear();
        nextPinAccepted = true;
        nextAckState = "omit";
        const settledSent = new Promise<void>((resolve) => {
          onSettledSent = resolve;
        });
        const fiber = yield* Effect.forkChild(
          saveWorkDeliverable({
            threadId,
            runId,
            workspace,
            relativePath: "memo.docx",
          }),
        );
        yield* Effect.promise(() => settledSent);
        onSettledSent = null;
        yield* Effect.yieldNow;
        yield* TestClock.adjust("15 seconds");
        const timedOutAck = yield* Fiber.join(fiber);
        expect(timedOutAck.ok).toBe(true);
        if (timedOutAck.ok) {
          expect(timedOutAck.saved.hostSynced).toBe(false);
          expect(timedOutAck.saved.settled).toBe(false);
          expect(timedOutAck.saved.hostSyncReason).toContain("timed out");
          expect(send).toHaveBeenCalledTimes(2);
          const stagedDir = NodePath.join(
            workspace,
            `.work-output-${timedOutAck.saved.artifactId}`,
          );
          const exists = yield* Effect.promise(() =>
            NodeFSP.lstat(stagedDir)
              .then(() => true)
              .catch(() => false),
          );
          expect(exists).toBe(false);
          expect(consumeRunWorkDeliverable(threadId, runId)).toBeUndefined();
        }
      } finally {
        vi.unstubAllEnvs();
        for (const [index, key] of processFields.entries()) {
          const original = originals[index];
          if (original) Object.defineProperty(process, key, original);
          else Reflect.deleteProperty(process, key);
        }
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it.effect(
  "validateWorkspaceDeliverable bounds full ZIP expansion including non-XML media entries",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-zip-bomb-")),
      );
      try {
        // 33 MiB of zeros in ppt/media/bomb.bin compresses to ~33 KiB but exceeds the per-entry/total expansion limit.
        const bombZip = makeZipEntries([
          { path: "[Content_Types].xml", data: Buffer.from("<Types/>") },
          { path: "ppt/presentation.xml", data: Buffer.from("<presentation/>") },
          { path: "ppt/slides/slide1.xml", data: Buffer.from("<sld/>") },
          { path: "ppt/media/bomb.bin", data: Buffer.alloc(33 * 1024 * 1024, 0), deflate: true },
        ]);
        yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "bomb.pptx"), bombZip));
        const checked = yield* validateWorkspaceDeliverable(root, "bomb.pptx");
        expect(checked.ok).toBe(true);
        if (checked.ok) {
          expect(checked.result.valid).toBe(false);
          expect(checked.result.findings.some((f) => f.severity === "error")).toBe(true);
        }
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it.effect(
  "validateWorkspaceDeliverable runs deckLayoutQa only for HTML decks and preserves warnings on static decks",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-html-deck-qa-")),
      );
      try {
        const plainHtml = "<!doctype html><html><body><h1>Quarterly One-Pager</h1></body></html>";
        const productGallery = `<!doctype html><html><body><section class="gallery"><figure class="slide"><img src="item.jpg" alt="Item" /><figcaption>Product A</figcaption></figure></section></body></html>`;
        const dashboardDeck = `<!doctype html><html><body><section class="deck"><article class="card">KPI Summary</article></section></body></html>`;
        const validDeck = buildWorkHtmlDeckScaffold({ title: "Q4 Board Deck" });
        const staticDeck = `<!doctype html><html data-atum-deck><head><style>.slide { container-type: size; }</style></head><body><section class="slide"><div class="f-fit"><h1 class="s-mega">Static</h1></div></section></body></html>`;
        const brokenDeck = `<!doctype html><html data-atum-deck><head><style>.slide { aspect-ratio: 16 / 9; }</style></head><body><section class="slide"><h1 class="s-mega clamp-2">Truncated</h1></section></body></html>`;

        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(NodePath.join(root, "flyer.html"), plainHtml);
          await NodeFSP.writeFile(NodePath.join(root, "gallery.html"), productGallery);
          await NodeFSP.writeFile(NodePath.join(root, "dashboard.html"), dashboardDeck);
          await NodeFSP.writeFile(NodePath.join(root, "good-deck.html"), validDeck);
          await NodeFSP.writeFile(NodePath.join(root, "static-deck.html"), staticDeck);
          await NodeFSP.writeFile(NodePath.join(root, "broken-deck.html"), brokenDeck);
        });

        for (const nonDeckFile of ["flyer.html", "gallery.html", "dashboard.html"] as const) {
          const nonDeckResult = yield* validateWorkspaceDeliverable(root, nonDeckFile);
          expect(nonDeckResult.ok).toBe(true);
          if (nonDeckResult.ok) {
            expect(nonDeckResult.result.valid).toBe(true);
            expect(nonDeckResult.result.findings).toEqual([]);
          }
        }

        const goodResult = yield* validateWorkspaceDeliverable(root, "good-deck.html");
        expect(goodResult.ok).toBe(true);
        if (goodResult.ok) {
          expect(goodResult.result.valid).toBe(true);
          expect(goodResult.result.findings).toEqual([]);
        }

        const staticResult = yield* validateWorkspaceDeliverable(root, "static-deck.html");
        expect(staticResult.ok).toBe(true);
        if (staticResult.ok) {
          expect(staticResult.result.valid).toBe(true);
          expect(staticResult.result.findings).toEqual([
            expect.objectContaining({
              severity: "warning",
              message: expect.stringContaining("[deck-layout/fit-runtime-missing]"),
            }),
          ]);
        }

        const brokenResult = yield* validateWorkspaceDeliverable(root, "broken-deck.html");
        expect(brokenResult.ok).toBe(true);
        if (brokenResult.ok) {
          expect(brokenResult.result.valid).toBe(false);
          expect(brokenResult.result.findings).toEqual(
            expect.arrayContaining([
              expect.objectContaining({
                severity: "error",
                message: expect.stringContaining("[deck-layout/frame-not-size-container]"),
              }),
              expect.objectContaining({
                severity: "error",
                message: expect.stringContaining("[deck-layout/fit-layer-missing]"),
              }),
              expect.objectContaining({
                severity: "error",
                message: expect.stringContaining("[deck-layout/headline-truncation]"),
              }),
            ]),
          );
        }
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);

it("formats all ActivePanelContext activeFile fields and enforces the UTF-8 byte cap", () => {
  const cwd = "/work/project";
  const full = formatActivePanelAppContext(
    {
      isOpen: true,
      activeSurfaceId: "file:models/q4.xlsx",
      activeFile: {
        relativePath: "models/q4.xlsx",
        slideIndex: 4,
        pageNumber: 7,
        sheetName: "Q4 Forecast",
        selection: "  Revenue   YoY   +42%  ",
      },
      openFilePaths: ["models/q4.xlsx"],
    },
    cwd,
  );
  expect(full).toBeDefined();
  expect(full?.text).toContain("Current slide: 4");
  expect(full?.text).not.toContain("Current slide: 4 /");
  expect(full?.text).toContain("Current page: 7");
  expect(full?.text).toContain("Current sheet: Q4 Forecast");
  expect(full?.text).toContain("Selection: Revenue YoY +42%");
  expect(Buffer.byteLength(full!.text, "utf8")).toBeLessThanOrEqual(3_600);

  const hugeSelection = formatActivePanelAppContext(
    {
      isOpen: true,
      activeSurfaceId: "file:decks/review.html",
      activeFile: {
        relativePath: "decks/review.html",
        slideIndex: 2,
        slideCount: 12,
        selection: "非常に長い選択テキスト".repeat(120),
      },
      openFilePaths: [
        "decks/review.html",
        ...Array.from({ length: 12 }, (_, idx) => `docs/section-${idx + 1}-${"a".repeat(120)}.md`),
      ],
    },
    cwd,
  );
  expect(hugeSelection).toBeDefined();
  expect(Buffer.byteLength(hugeSelection!.text, "utf8")).toBeLessThanOrEqual(3_600);
  expect(hugeSelection!.text).toContain("Active file: decks/review.html");
  expect(hugeSelection!.text).toContain("Current slide: 2 / 12");
  expect(hugeSelection!.text).toContain("Selection: ");
});

it.effect(
  "prepareWorkAuthoringContext includes HTML deck QA guidance for pptx and design turns",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-deck-guidance-")),
      );
      try {
        const ctx = yield* prepareWorkAuthoringContext({
          workspace: root,
          messageText: "Create an executive pitch deck and flyer",
        });
        expect(ctx).toBeDefined();
        expect(ctx?.text).toContain("container-type: size");
        expect(ctx?.text).toContain(".f-fit");
        expect(Buffer.byteLength(ctx!.text, "utf8")).toBeLessThanOrEqual(3_600);
        assertWorkBrandText("work_authoring_runtime_deck", ctx!.text);
      } finally {
        yield* Effect.promise(() => NodeFSP.rm(root, { recursive: true, force: true }));
      }
    }),
);
