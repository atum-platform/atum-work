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
import { officeStarters } from "@t3tools/shared/workOfficeStarters";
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
  validateWorkDeliverableBytes,
  validateWorkspaceDeliverable,
  WORK_OFFICE_MAX_BYTES,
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
        expect(deckAndSheet?.text).toContain("Q4 Investor Pitch.pptx");
        expect(deckAndSheet?.text).toContain("Q4 Budget Model.xlsx");
        expect(deckAndSheet?.text).toContain("work_commit_file");
        expect(deckAndSheet?.text).toContain("BetterOffice");
        // The live Sheets studio hint (W3b) stays within the context budget.
        expect(deckAndSheet?.text).toContain("`readCells` -> `applyEdits` or `proposeChanges`");
        expect(Buffer.byteLength(deckAndSheet!.text, "utf8")).toBeLessThan(4000);
        assertWorkBrandText("work_authoring_runtime", deckAndSheet!.text);

        // Empty output slot stays unselected until a validated deliverable file is written.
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
    readonly compressionMethod?: number;
    readonly localCompressionMethod?: number;
    readonly localGeneralPurposeBitFlag?: number;
    readonly centralGeneralPurposeBitFlag?: number;
    readonly rawCompressed?: Buffer;
    readonly declaredCompressedSize?: number;
    readonly declaredUncompressedSize?: number;
    readonly versionMadeBy?: number;
    readonly externalFileAttributes?: number;
  }>,
) {
  const files: Buffer[] = [];
  const directory: Buffer[] = [];
  let offset = 0;
  for (const entry of entries) {
    const name = Buffer.from(entry.path);
    const compressed =
      entry.rawCompressed ?? (entry.deflate ? NodeZlib.deflateRawSync(entry.data) : entry.data);
    const centralMethod = entry.compressionMethod ?? (entry.deflate ? 8 : 0);
    const localMethod = entry.localCompressionMethod ?? centralMethod;
    const centralFlags = entry.centralGeneralPurposeBitFlag ?? 0;
    const localFlags = entry.localGeneralPurposeBitFlag ?? centralFlags;
    const compressedSize = entry.declaredCompressedSize ?? compressed.length;
    const uncompressedSize = entry.declaredUncompressedSize ?? entry.data.length;
    const local = Buffer.alloc(30);
    local.writeUInt32LE(0x04034b50, 0);
    local.writeUInt16LE(20, 4);
    local.writeUInt16LE(localFlags, 6);
    local.writeUInt16LE(localMethod, 8);
    local.writeUInt32LE(NodeZlib.crc32(entry.data), 14);
    local.writeUInt32LE(compressedSize, 18);
    local.writeUInt32LE(uncompressedSize, 22);
    local.writeUInt16LE(name.length, 26);
    const central = Buffer.alloc(46);
    central.writeUInt32LE(0x02014b50, 0);
    if (entry.versionMadeBy !== undefined) {
      central.writeUInt16LE(entry.versionMadeBy, 4);
    }
    local.copy(central, 6, 4, 28);
    central.writeUInt16LE(centralFlags, 8);
    central.writeUInt16LE(centralMethod, 10);
    if (entry.externalFileAttributes !== undefined) {
      central.writeUInt32LE(entry.externalFileAttributes, 38);
    }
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
  "saveWorkDeliverable enforces Desktop IPC contract across docx/pptx/xlsx/html/svg and blocks symlink escapes",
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
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
              "_rels/.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
              "ppt/presentation.xml":
                '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
              "ppt/slides/slide1.xml":
                '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
            }),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, "budget.xlsx"),
            makeZip({
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
              "_rels/.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
              "xl/workbook.xml":
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
              "xl/worksheets/sheet1.xml":
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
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

        // 1. docx, pptx, xlsx, html, svg with accepted: true + valid ack -> hostSynced: true, preview: null.
        for (const [file, format] of [
          ["memo.docx", "docx"],
          ["deck.pptx", "pptx"],
          ["budget.xlsx", "xlsx"],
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
          const pinCall = send.mock.calls[0]?.[0];
          expect(pinCall).toMatchObject({
            type: "work-deliverable-pin",
            threadId,
            runId,
            artifactId: res.saved.artifactId,
          });
          const stagedFile = NodePath.join(pinCall!.outputRoot!, file);
          const stagedBytes = yield* Effect.promise(() => NodeFSP.readFile(stagedFile));
          const sourceBytes = yield* Effect.promise(() =>
            NodeFSP.readFile(NodePath.join(workspace, file)),
          );
          expect(stagedBytes.equals(sourceBytes)).toBe(true);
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

        // 1b. Nested paths preserve safe basename and leading-dot names fall back to Deck.pptx / Workbook.xlsx.
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(NodePath.join(workspace, "decks"), { recursive: true });
          await NodeFSP.writeFile(
            NodePath.join(workspace, "decks", "q4-review.pptx"),
            Buffer.from(officeStarters.pptx, "base64"),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, ".draft.xlsx"),
            Buffer.from(officeStarters.xlsx, "base64"),
          );
        });
        for (const [relativePath, expectedPath, format] of [
          ["decks/q4-review.pptx", "q4-review.pptx", "pptx"],
          [".draft.xlsx", "Workbook.xlsx", "xlsx"],
        ] as const) {
          send.mockClear();
          nextPinAccepted = true;
          nextAckState = "saved";
          const res = yield* saveWorkDeliverable({
            threadId,
            runId,
            workspace,
            relativePath,
          });
          expect(res.ok, relativePath).toBe(true);
          if (!res.ok) continue;
          expect(res.saved.hostSynced).toBe(true);
          expect(send.mock.calls[1]?.[0]).toEqual({
            type: "work-deliverable-settled",
            threadId,
            runId,
            artifactId: res.saved.artifactId,
            result: { path: expectedPath, format, preview: null },
          });
          expect(consumeRunWorkDeliverable(threadId, runId)).toEqual({
            artifactId: res.saved.artifactId,
            format,
            relativePath,
            hostSynced: true,
          });
        }

        // 1c. NFD-decomposed Unicode basenames (macOS) normalize to NFC before byte-length/extension checks
        // so settled paths satisfy Desktop's drive-deliverables-source.ts NFC settlement contract.
        const nfdPptxName = "Ba\u0301o ca\u0301o.pptx";
        const nfcPptxName = nfdPptxName.normalize("NFC");
        const nfdXlsxName = "Ba\u0301o ca\u0301o.xlsx";
        const nfcXlsxName = nfdXlsxName.normalize("NFC");
        // 75 decomposed "a\u0301" chars + ".pptx" = 230 UTF-8 bytes in NFD (> 200, <= 255 for Linux ext4),
        // but 155 UTF-8 bytes in NFC (<= 200).
        const nfdBoundaryName = `${"a\u0301".repeat(75)}.pptx`;
        const nfcBoundaryName = nfdBoundaryName.normalize("NFC");
        expect(Buffer.byteLength(nfdBoundaryName, "utf8")).toBeGreaterThan(200);
        expect(Buffer.byteLength(nfdBoundaryName, "utf8")).toBeLessThanOrEqual(255);
        expect(Buffer.byteLength(nfcBoundaryName, "utf8")).toBeLessThanOrEqual(200);
        yield* Effect.promise(async () => {
          await NodeFSP.writeFile(
            NodePath.join(workspace, nfdPptxName),
            Buffer.from(officeStarters.pptx, "base64"),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, nfdXlsxName),
            Buffer.from(officeStarters.xlsx, "base64"),
          );
          await NodeFSP.writeFile(
            NodePath.join(workspace, "decks", nfdBoundaryName),
            Buffer.from(officeStarters.pptx, "base64"),
          );
        });
        for (const [relativePath, expectedNfcPath, format] of [
          [nfdPptxName, nfcPptxName, "pptx"],
          [nfdXlsxName, nfcXlsxName, "xlsx"],
          [`decks/${nfdBoundaryName}`, nfcBoundaryName, "pptx"],
        ] as const) {
          send.mockClear();
          nextPinAccepted = true;
          nextAckState = "saved";
          const res = yield* saveWorkDeliverable({
            threadId,
            runId,
            workspace,
            relativePath,
          });
          expect(res.ok, relativePath).toBe(true);
          if (!res.ok) continue;
          expect(res.saved.hostSynced).toBe(true);
          const settledMsg = send.mock.calls[1]?.[0];
          const settledPath = settledMsg?.result?.path;
          expect(settledPath).toBe(expectedNfcPath);
          // Desktop drive-deliverables-source.ts:14 + work-deliverable-native.ts:63 path invariants.
          expect(settledPath).toBe(settledPath?.normalize("NFC"));
          expect(Buffer.byteLength(settledPath!, "utf8")).toBeLessThanOrEqual(200);
          expect(settledPath!.toLowerCase().endsWith(`.${format}`)).toBe(true);
          expect(settledPath!.startsWith(".")).toBe(false);
          expect(settledPath!.includes("/") || settledPath!.includes("\\")).toBe(false);
          expect(consumeRunWorkDeliverable(threadId, runId)?.hostSynced).toBe(true);
        }

        // 2. Pin rejected (accepted: false) -> cleans up staging dir, never sends settled, hostSynced: false.
        send.mockClear();
        nextPinAccepted = false;
        const rejectedPin = yield* saveWorkDeliverable({
          threadId,
          runId,
          workspace,
          relativePath: "deck.pptx",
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

        // 3. Ack returns invalid -> hostSynced: false, cleans up staging dir, does not record run deliverable.
        send.mockClear();
        nextPinAccepted = true;
        nextAckState = "invalid";
        const invalidAck = yield* saveWorkDeliverable({
          threadId,
          runId,
          workspace,
          relativePath: "budget.xlsx",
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

        // 4. Missing ack (settlement timeout) -> hostSynced: false, cleans up staging dir, does not record run deliverable.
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

it.effect.each([
  {
    format: "pptx" as const,
    skill: "work-slides",
    filename: "Deck.pptx",
    contextKey: "work_slides_output" as const,
    validBytes: () => Buffer.from(officeStarters.pptx, "base64"),
    invalidBytes: () =>
      makeZipEntries([
        { path: "[Content_Types].xml", data: Buffer.from("<Types/>") },
        { path: "ppt/presentation.xml", data: Buffer.from("<presentation/>") },
      ]),
  },
  {
    format: "xlsx" as const,
    skill: "work-spreadsheet",
    filename: "Workbook.xlsx",
    contextKey: "work_spreadsheet_output" as const,
    validBytes: () => Buffer.from(officeStarters.xlsx, "base64"),
    invalidBytes: () =>
      makeZipEntries([
        { path: "[Content_Types].xml", data: Buffer.from("<Types/>") },
        { path: "xl/workbook.xml", data: Buffer.from("<workbook/>") },
      ]),
  },
])(
  "pins Scratch $format starter output and settles a validated $filename via work-deliverable-settled",
  ({ format, skill, filename, contextKey, validBytes, invalidBytes }) =>
    Effect.gen(function* () {
      const platform = yield* HostProcess.Platform;
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), `work-${format}-`)),
      );
      const scratchRoot = NodePath.join(root, "scratch");
      const workspace = NodePath.join(scratchRoot, format);
      const skillDir = NodePath.join(workspace, ".claude", "skills", skill);
      const run = { threadId: ThreadId.make(`thread-${format}`), runId: RunId.make("run-1") };
      const processFields = ["connected", "send"] as const;
      const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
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
        yield* Effect.promise(async () => {
          await NodeFSP.mkdir(skillDir, { recursive: true });
          await NodeFSP.writeFile(NodePath.join(skillDir, "SKILL.md"), `Author ${format} files.`);
        });

        const pinned = yield* prepareWorkDeliverable({
          ...run,
          workspace,
          scratchRoot,
          allowMemo: false,
        });
        expect(pinned).toBeDefined();
        if (!pinned) throw new Error(`Expected pinned output slot for ${format}`);
        expect(pinned.formats).toEqual([format]);
        expect(pinned.context.key).toBe(contextKey);
        const identity = { ...run, artifactId: pinned.artifactId };
        const canonicalWorkspace = yield* Effect.promise(() => NodeFSP.realpath(workspace));
        const outputRoot = NodePath.join(canonicalWorkspace, `.work-output-${pinned.artifactId}`);
        const target = NodePath.join(outputRoot, filename);
        assertWorkBrandText(contextKey, pinned.context.text.replaceAll(outputRoot, "/work/slot"));
        expect(pinned.context.text).toContain(target);
        expect(send).toHaveBeenLastCalledWith(
          { type: "work-deliverable-pin", ...identity, outputRoot },
          expect.any(Function),
        );
        if (platform !== "win32") {
          const stat = yield* Effect.promise(() => NodeFSP.lstat(outputRoot));
          expect(stat.mode & 0o777).toBe(0o700);
        }

        // Unpinned workspace file, symlink, invalid archive, and oversized file are all refused.
        yield* Effect.promise(() =>
          NodeFSP.writeFile(NodePath.join(workspace, filename), validBytes()),
        );
        expect(yield* selectWorkDeliverable(workspace, pinned)).toBeUndefined();
        yield* settleWorkDeliverable(identity, workspace, format);
        if (platform !== "win32") {
          yield* Effect.promise(() => NodeFSP.symlink(NodePath.join(workspace, filename), target));
          expect(yield* selectWorkDeliverable(workspace, pinned)).toBeUndefined();
          yield* settleWorkDeliverable(identity, workspace, format);
          yield* Effect.promise(() => NodeFSP.unlink(target));
        }
        yield* Effect.promise(() => NodeFSP.writeFile(target, invalidBytes()));
        expect(yield* selectWorkDeliverable(workspace, pinned)).toBeUndefined();
        yield* settleWorkDeliverable(identity, workspace, format);
        yield* Effect.promise(() => NodeFSP.truncate(target, WORK_OFFICE_MAX_BYTES + 1));
        expect(yield* selectWorkDeliverable(workspace, pinned)).toBeUndefined();
        yield* settleWorkDeliverable(identity, workspace, format);
        expect(send).toHaveBeenCalledTimes(1);

        // Valid OOXML archive selects and emits work-deliverable-settled once.
        yield* Effect.promise(() => NodeFSP.writeFile(target, validBytes()));
        expect(yield* selectWorkDeliverable(workspace, pinned)).toBe(format);
        yield* settleWorkDeliverable(identity, workspace, format);
        expect(send).toHaveBeenCalledTimes(2);
        expect(send.mock.calls.at(-1)?.[0]).toEqual({
          type: "work-deliverable-settled",
          ...identity,
          result: { path: filename, format, preview: null },
        });

        // Second settlement call is idempotent.
        yield* settleWorkDeliverable(identity, workspace, format);
        expect(send).toHaveBeenCalledTimes(2);
      } finally {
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
  "OOXML validation rejects macros/VBA, external links/targets, XXE/DTD, and unsafe ZIP paths for pptx and xlsx without emitting IPC",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-ooxml-security-")),
      );
      const makeZip = (parts: Readonly<Record<string, string>>) =>
        makeZipEntries(
          Object.entries(parts).map(([entryPath, xml]) => ({
            path: entryPath,
            data: Buffer.from(xml),
          })),
        );
      const basePptx: Record<string, string> = {
        "[Content_Types].xml":
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
        "_rels/.rels":
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
        "ppt/presentation.xml":
          '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
        "ppt/slides/slide1.xml":
          '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
      };
      const baseXlsx: Record<string, string> = {
        "[Content_Types].xml":
          '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/></Types>',
        "_rels/.rels":
          '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>',
        "xl/workbook.xml":
          '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
        "xl/worksheets/sheet1.xml":
          '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
      };

      const processFields = ["connected", "send"] as const;
      const originals = processFields.map((key) => Object.getOwnPropertyDescriptor(process, key));
      const send = vi.fn((_message: unknown, cb: (error: null) => void) => {
        cb(null);
        return true;
      });
      try {
        Object.defineProperty(process, "connected", { configurable: true, value: true });
        Object.defineProperty(process, "send", { configurable: true, value: send });

        // Bundled OOXML starters must pass cleanly.
        expect(
          (yield* validateWorkDeliverableBytes(Buffer.from(officeStarters.pptx, "base64"), "pptx"))
            .valid,
        ).toBe(true);
        expect(
          (yield* validateWorkDeliverableBytes(Buffer.from(officeStarters.xlsx, "base64"), "xlsx"))
            .valid,
        ).toBe(true);

        const rejectedCases: ReadonlyArray<{
          readonly name: string;
          readonly format: "pptx" | "xlsx";
          readonly bytes: Buffer;
        }> = [
          {
            name: "pptx-vba-macro.pptx",
            format: "pptx",
            bytes: makeZip({ ...basePptx, "ppt/vbaProject.bin": "macro-bytes" }),
          },
          {
            name: "xlsx-vba-data.xlsx",
            format: "xlsx",
            bytes: makeZip({ ...baseXlsx, "xl/vbaData.xml": "<vbaData/>" }),
          },
          {
            name: "xlsx-macrosheet.xlsx",
            format: "xlsx",
            bytes: makeZip({ ...baseXlsx, "xl/macrosheets/sheet1.xml": "<macrosheet/>" }),
          },
          {
            name: "pptx-macro-content-type.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.ms-powerpoint.presentation.macroEnabled.main+xml"/></Types>',
            }),
          },
          {
            name: "pptx-external-rels.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/slides/_rels/slide1.xml.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/hyperlink" Target="https://evil.example/leak" TargetMode="External"/></Relationships>',
            }),
          },
          {
            name: "xlsx-external-link-part.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/externalLinks/externalLink1.xml": "<externalLink/>",
            }),
          },
          {
            name: "xlsx-rels-traversal.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/worksheets/_rels/sheet1.xml.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/image" Target="../../../etc/passwd"/></Relationships>',
            }),
          },
          {
            name: "xlsx-dde-element.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/workbook.xml":
                '<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><externalReferences/><ddeLink/></workbook>',
            }),
          },
          {
            name: "pptx-xxe-doctype.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/slides/slide1.xml":
                '<?xml version="1.0"?><!DOCTYPE sld [<!ENTITY xxe SYSTEM "file:///etc/passwd">]><p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
            }),
          },
          {
            name: "pptx-unsafe-zip-traversal.pptx",
            format: "pptx",
            bytes: makeZipEntries([
              { path: "[Content_Types].xml", data: Buffer.from(basePptx["[Content_Types].xml"]!) },
              {
                path: "ppt/presentation.xml",
                data: Buffer.from(basePptx["ppt/presentation.xml"]!),
              },
              {
                path: "ppt/slides/slide1.xml",
                data: Buffer.from(basePptx["ppt/slides/slide1.xml"]!),
              },
              { path: "../escape.xml", data: Buffer.from("<evil/>") },
            ]),
          },
          {
            name: "xlsx-unix-symlink-entry.xlsx",
            format: "xlsx",
            bytes: makeZipEntries([
              { path: "[Content_Types].xml", data: Buffer.from(baseXlsx["[Content_Types].xml"]!) },
              { path: "xl/workbook.xml", data: Buffer.from(baseXlsx["xl/workbook.xml"]!) },
              {
                path: "xl/worksheets/sheet1.xml",
                data: Buffer.from(baseXlsx["xl/worksheets/sheet1.xml"]!),
              },
              {
                path: "xl/link.txt",
                data: Buffer.from("/etc/passwd"),
                versionMadeBy: 3 << 8,
                externalFileAttributes: (0o120777 << 16) >>> 0,
              },
            ]),
          },
          {
            name: "pptx-arbitrary-bin-part.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/custom.bin": "opaque-binary",
            }),
          },
          {
            name: "pptx-activex-bin-part.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/activeX/activeX1.bin": "activex-binary",
            }),
          },
          {
            name: "pptx-ole-bin-part.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/embeddings/oleObject1.bin": "ole-binary",
            }),
          },
          {
            name: "pptx-cross-format-printer-settings.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
              "xl/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-printer-settings-missing-content-type.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "ppt/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-printer-settings-wrong-content-type.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/octet-stream"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
              "ppt/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-printer-settings-cross-content-type.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
              "ppt/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-printer-settings-oversized.pptx",
            format: "pptx",
            bytes: makeZipEntries([
              {
                path: "[Content_Types].xml",
                data: Buffer.from(
                  '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
                ),
              },
              {
                path: "ppt/presentation.xml",
                data: Buffer.from(basePptx["ppt/presentation.xml"]!),
              },
              {
                path: "ppt/slides/slide1.xml",
                data: Buffer.from(basePptx["ppt/slides/slide1.xml"]!),
              },
              {
                path: "ppt/printerSettings/printerSettings1.bin",
                data: Buffer.alloc(256 * 1024 + 1, 0x41),
                deflate: true,
              },
            ]),
          },
          {
            name: "xlsx-connections-part.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/connections.xml":
                '<connections xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
            }),
          },
          {
            name: "xlsx-query-table-part.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/queryTables/queryTable1.xml":
                '<queryTable xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
            }),
          },
          {
            name: "xlsx-web-publish-items-part.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/webPublishItems/webPublishItem1.xml":
                '<webPublishItems xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"/>',
            }),
          },
          {
            name: "xlsx-connections-content-type.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/data.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.connections+xml"/></Types>',
            }),
          },
          {
            name: "xlsx-query-table-rel.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/worksheets/_rels/sheet1.xml.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/queryTable" Target="../data/q1.xml"/></Relationships>',
            }),
          },
          {
            name: "xlsx-connections-rel.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/_rels/workbook.xml.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/connections" Target="data.xml"/></Relationships>',
            }),
          },
          {
            name: "xlsx-query-table-parts-element.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/worksheets/sheet1.xml":
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><queryTableParts count="1"><queryTablePart/></queryTableParts></worksheet>',
            }),
          },
          {
            name: "xlsx-web-publish-items-element.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/worksheets/sheet1.xml":
                '<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><webPublishItems count="1"><webPublishItem/></webPublishItems></worksheet>',
            }),
          },
          {
            name: "xlsx-external-pivot-cache.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "xl/pivotCache/pivotCacheDefinition1.xml":
                '<pivotCacheDefinition xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><cacheSource type="external" connectionId="1"/></pivotCacheDefinition>',
            }),
          },
          {
            name: "pptx-case-duplicate-entry.pptx",
            format: "pptx",
            bytes: makeZipEntries([
              { path: "[Content_Types].xml", data: Buffer.from(basePptx["[Content_Types].xml"]!) },
              { path: "_rels/.rels", data: Buffer.from(basePptx["_rels/.rels"]!) },
              {
                path: "ppt/presentation.xml",
                data: Buffer.from(basePptx["ppt/presentation.xml"]!),
              },
              {
                path: "ppt/slides/slide1.xml",
                data: Buffer.from(basePptx["ppt/slides/slide1.xml"]!),
              },
              {
                path: "PPT/SLIDES/SLIDE1.XML",
                data: Buffer.from(basePptx["ppt/slides/slide1.xml"]!),
              },
            ]),
          },
          {
            name: "pptx-missing-root-rels.pptx",
            format: "pptx",
            bytes: makeZip({
              "[Content_Types].xml": basePptx["[Content_Types].xml"]!,
              "ppt/presentation.xml": basePptx["ppt/presentation.xml"]!,
              "ppt/slides/slide1.xml": basePptx["ppt/slides/slide1.xml"]!,
            }),
          },
          {
            name: "xlsx-missing-root-rels.xlsx",
            format: "xlsx",
            bytes: makeZip({
              "[Content_Types].xml": baseXlsx["[Content_Types].xml"]!,
              "xl/workbook.xml": baseXlsx["xl/workbook.xml"]!,
              "xl/worksheets/sheet1.xml": baseXlsx["xl/worksheets/sheet1.xml"]!,
            }),
          },
          {
            name: "pptx-root-rels-missing-office-doc.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "_rels/.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/metadata/core-properties" Target="docProps/core.xml"/></Relationships>',
            }),
          },
          {
            name: "xlsx-root-rels-wrong-target.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "_rels/.rels":
                '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/worksheets/sheet1.xml"/></Relationships>',
            }),
          },
          {
            name: "pptx-printer-settings-foreign-ns-default.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types" xmlns:x="http://example.invalid/ns"><x:Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
              "ppt/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "xlsx-printer-settings-foreign-ns-override.xlsx",
            format: "xlsx",
            bytes: makeZip({
              ...baseXlsx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types" xmlns:x="http://example.invalid/ns"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><x:Override PartName="/xl/printerSettings/printerSettings1.bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/></Types>',
              "xl/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-printer-settings-nested-default.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/></Override></Types>',
              "ppt/printerSettings/printerSettings1.bin": "printer-bytes",
            }),
          },
          {
            name: "pptx-content-types-foreign-root-ns.pptx",
            format: "pptx",
            bytes: makeZip({
              ...basePptx,
              "[Content_Types].xml":
                '<Types xmlns="http://example.invalid/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
            }),
          },
        ];

        for (const testCase of rejectedCases) {
          yield* Effect.promise(() =>
            NodeFSP.writeFile(NodePath.join(root, testCase.name), testCase.bytes),
          );
          const saved = yield* saveWorkDeliverable({
            threadId: ThreadId.make("sec-thread"),
            runId: RunId.make("sec-run"),
            workspace: root,
            relativePath: testCase.name,
            format: testCase.format,
          });
          expect(saved.ok, testCase.name).toBe(false);
        }
        expect(send).not.toHaveBeenCalled();

        // Standard printerSettings\d+.bin parts (<= 256 KiB with matching OOXML printerSettings content type) must pass.
        const validPptxWithPrinterSettingsDefault = makeZipEntries([
          {
            path: "ppt/printerSettings/printerSettings1.bin",
            data: Buffer.alloc(256 * 1024, 0x20),
            deflate: true,
          },
          {
            path: "[Content_Types].xml",
            data: Buffer.from(
              '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="bin" ContentType="application/vnd.openxmlformats-officedocument.presentationml.printerSettings"/><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
            ),
          },
          { path: "_rels/.rels", data: Buffer.from(basePptx["_rels/.rels"]!) },
          { path: "ppt/presentation.xml", data: Buffer.from(basePptx["ppt/presentation.xml"]!) },
          { path: "ppt/slides/slide1.xml", data: Buffer.from(basePptx["ppt/slides/slide1.xml"]!) },
        ]);
        expect(
          (yield* validateWorkDeliverableBytes(validPptxWithPrinterSettingsDefault, "pptx")).valid,
        ).toBe(true);

        const validXlsxWithPrinterSettingsOverride = makeZipEntries([
          {
            path: "xl/printerSettings/printerSettings2.bin",
            data: Buffer.from("DEVMODE-PRINTER-SETTINGS"),
          },
          {
            path: "[Content_Types].xml",
            data: Buffer.from(
              '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/printerSettings/printerSettings2.bin" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings"/></Types>',
            ),
          },
          { path: "_rels/.rels", data: Buffer.from(baseXlsx["_rels/.rels"]!) },
          { path: "xl/workbook.xml", data: Buffer.from(baseXlsx["xl/workbook.xml"]!) },
          {
            path: "xl/worksheets/sheet1.xml",
            data: Buffer.from(baseXlsx["xl/worksheets/sheet1.xml"]!),
          },
          {
            path: "xl/worksheets/_rels/sheet1.xml.rels",
            data: Buffer.from(
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/printerSettings" Target="../printerSettings/printerSettings2.bin"/></Relationships>',
            ),
          },
        ]);
        expect(
          (yield* validateWorkDeliverableBytes(validXlsxWithPrinterSettingsOverride, "xlsx")).valid,
        ).toBe(true);
      } finally {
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
  "validateWorkspaceDeliverable bounds full ZIP expansion through EOF, rejects spoofed headers, and restricts compression methods",
  () =>
    Effect.gen(function* () {
      const root = yield* Effect.promise(() =>
        NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "work-zip-bomb-")),
      );
      try {
        const validBasePptxEntries = [
          {
            path: "[Content_Types].xml",
            data: Buffer.from(
              '<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Override PartName="/ppt/presentation.xml" ContentType="application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml"/></Types>',
            ),
          },
          {
            path: "_rels/.rels",
            data: Buffer.from(
              '<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="ppt/presentation.xml"/></Relationships>',
            ),
          },
          {
            path: "ppt/presentation.xml",
            data: Buffer.from(
              '<p:presentation xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
            ),
          },
          {
            path: "ppt/slides/slide1.xml",
            data: Buffer.from(
              '<p:sld xmlns:p="http://schemas.openxmlformats.org/presentationml/2006/main"/>',
            ),
          },
        ] as const;

        // 1. 33 MiB of zeros in ppt/media/bomb.png compresses to ~33 KiB but exceeds the per-entry/total expansion limit.
        const bombZip = makeZipEntries([
          ...validBasePptxEntries,
          { path: "ppt/media/bomb.png", data: Buffer.alloc(33 * 1024 * 1024, 0), deflate: true },
        ]);
        yield* Effect.promise(() => NodeFSP.writeFile(NodePath.join(root, "bomb.pptx"), bombZip));
        const checked = yield* validateWorkspaceDeliverable(root, "bomb.pptx");
        expect(checked.ok).toBe(true);
        if (checked.ok) {
          expect(checked.result.valid).toBe(false);
          expect(checked.result.findings.some((f) => f.severity === "error")).toBe(true);
        }

        // 2. Spoofed tiny declared uncompressedSize (16 bytes) hiding a 2 MiB deflated payload must fail during streaming.
        const spoofedSmallZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/spoofed.png",
            data: Buffer.alloc(2 * 1024 * 1024, 0),
            deflate: true,
            declaredUncompressedSize: 16,
          },
        ]);
        expect((yield* validateWorkDeliverableBytes(spoofedSmallZip, "pptx")).valid).toBe(false);

        // 3. Spoofed inflated header larger than actual decompressed bytes must fail at EOF.
        const spoofedLargeZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/short.png",
            data: Buffer.from("tiny-payload"),
            deflate: true,
            declaredUncompressedSize: 2048,
          },
        ]);
        expect((yield* validateWorkDeliverableBytes(spoofedLargeZip, "pptx")).valid).toBe(false);

        // 4. Stored entry with mismatched compressedSize vs uncompressedSize must be rejected.
        const storedMismatchZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/mismatch.png",
            data: Buffer.from("1234567890"),
            compressionMethod: 0,
            declaredUncompressedSize: 5,
          },
        ]);
        expect((yield* validateWorkDeliverableBytes(storedMismatchZip, "pptx")).valid).toBe(false);

        // 5. Unsupported compression method (e.g., 12 / BZIP2) must be rejected.
        const unsupportedMethodZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/bzip.png",
            data: Buffer.from("payload"),
            compressionMethod: 12,
          },
        ]);
        const methodRes = yield* validateWorkDeliverableBytes(unsupportedMethodZip, "pptx");
        expect(methodRes.valid).toBe(false);
        expect(methodRes.findings[0]?.message).toContain("compression method");

        // 6. Truncated deflate payload (incomplete EOF) must be rejected.
        const fullDeflate = NodeZlib.deflateRawSync(Buffer.alloc(4096, 0x55));
        const truncatedDeflateZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/trunc.png",
            data: Buffer.alloc(4096, 0x55),
            compressionMethod: 8,
            rawCompressed: fullDeflate.subarray(0, Math.max(1, fullDeflate.length - 4)),
          },
        ]);
        expect((yield* validateWorkDeliverableBytes(truncatedDeflateZip, "pptx")).valid).toBe(
          false,
        );

        // 7. Local header encrypted/patched flag set while central directory claims unencrypted must be rejected.
        for (const localFlagBit of [0x01, 0x20, 0x40] as const) {
          const localEncryptedZip = makeZipEntries([
            ...validBasePptxEntries,
            {
              path: "ppt/media/local-flag.png",
              data: Buffer.from("unencrypted-payload"),
              centralGeneralPurposeBitFlag: 0,
              localGeneralPurposeBitFlag: localFlagBit,
            },
          ]);
          const localFlagRes = yield* validateWorkDeliverableBytes(localEncryptedZip, "pptx");
          expect(localFlagRes.valid, `local flag 0x${localFlagBit.toString(16)}`).toBe(false);
          expect(localFlagRes.findings[0]?.message).toMatch(/local file header/iu);
        }

        // 8. Local header compression method mismatch vs central directory must be rejected.
        const localMethodMismatchZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/method-mismatch.png",
            data: Buffer.from("stored-payload"),
            compressionMethod: 0,
            localCompressionMethod: 8,
          },
        ]);
        const localMethodRes = yield* validateWorkDeliverableBytes(localMethodMismatchZip, "pptx");
        expect(localMethodRes.valid).toBe(false);
        expect(localMethodRes.findings[0]?.message).toMatch(/compression method/iu);

        // 9. Deflated stream with trailing garbage bytes / unconsumed declared compressed bytes must be rejected.
        const cleanPayload = Buffer.from("valid-png-bytes-".repeat(64));
        const trailingDeflateZip = makeZipEntries([
          ...validBasePptxEntries,
          {
            path: "ppt/media/trailing.png",
            data: cleanPayload,
            compressionMethod: 8,
            rawCompressed: Buffer.concat([
              NodeZlib.deflateRawSync(cleanPayload),
              Buffer.from("TRAILING_GARBAGE"),
            ]),
          },
        ]);
        const trailingRes = yield* validateWorkDeliverableBytes(trailingDeflateZip, "pptx");
        expect(trailingRes.valid).toBe(false);
        expect(trailingRes.findings[0]?.message).toMatch(/compressed payload/iu);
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
