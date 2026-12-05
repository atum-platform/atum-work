// @effect-diagnostics nodeBuiltinImport:off -- Inspect the run-local file with a no-follow descriptor.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import type {
  ActivePanelContext,
  RunId,
  ThreadId,
  WorkDeliverableFormat,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SaxesParser } from "saxes";
import { resolveRelativePathWithinWorkspaceRoot } from "../workspace/WorkspacePaths.ts";
import { openZipArchive } from "../zipArchive.ts";
import { validateWorkDocx, WORK_DOCX_MAX_BYTES } from "./workDocx.ts";
import { workDesignSkillPath } from "./workStarter.ts";

const filenames = { docx: "Memo.docx", html: "Design.html", svg: "Design.svg" } as const;
type SettledWorkDeliverableFormat = keyof typeof filenames;
const isSettledWorkDeliverableFormat = (
  format: WorkDeliverableFormat,
): format is SettledWorkDeliverableFormat => format in filenames;
const designFormats = ["html", "svg"] as const;
const designMaxBytes = 512 * 1024;
export const WORK_OFFICE_MAX_BYTES = 32 * 1024 * 1024;
const WORK_OFFICE_MAX_ZIP_ENTRIES = 512;
const WORK_OFFICE_MAX_EXPANDED_XML_BYTES = 64 * 1024 * 1024;
const WORK_OFFICE_MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const MAX_TRACKED_RUN_DELIVERABLES = 512;
const MAX_SETTLED_ARTIFACT_IDS = 1_024;
const folderName = (artifactId: string) => `.work-output-${artifactId}`;
const shellArg = (value: string) => "'" + value.replaceAll("'", "'\\''") + "'";
// Codex caps additionalContext entries at 4,000 UTF-8 bytes.
const WORK_APP_CONTEXT_MAX_BYTES = 3_600;
const MAX_OPEN_PANEL_TABS = 12;
const textEncoder = new TextEncoder();
const utf8ByteLength = (value: string): number => textEncoder.encode(value).length;

const truncateUtf8Bytes = (value: string, maxBytes: number): string => {
  if (maxBytes <= 0) return "";
  if (utf8ByteLength(value) <= maxBytes) return value;
  const ellipsis = "…";
  const ellipsisBytes = utf8ByteLength(ellipsis);
  if (maxBytes <= ellipsisBytes) return "";
  let used = 0;
  let result = "";
  for (const ch of value) {
    const chBytes = utf8ByteLength(ch);
    if (used + chBytes + ellipsisBytes > maxBytes) break;
    result += ch;
    used += chBytes;
  }
  return `${result}${ellipsis}`;
};

const envAbsolutePath = (name: string): string | undefined => {
  const value = process.env[name]?.trim();
  return value && NodePath.isAbsolute(value) ? value : undefined;
};

export interface WorkAuthoringRuntimeEnv {
  readonly python?: string;
  readonly validatePptx?: string;
  readonly validateXlsx?: string;
  readonly memoScript?: string;
  readonly designSkill?: string;
}

export interface WorkAuthoringRuntimeAvailability {
  readonly python: boolean;
  readonly validatePptx: boolean;
  readonly validateXlsx: boolean;
  readonly memoScript: boolean;
  readonly designSkill: boolean;
}

export function readWorkAuthoringRuntimeEnv(): WorkAuthoringRuntimeEnv {
  const python = envAbsolutePath("ATUM_WORK_PYTHON") ?? envAbsolutePath("ATUM_WORK_MEMO_PYTHON");
  const validatePptx = envAbsolutePath("ATUM_WORK_VALIDATE_PPTX");
  const validateXlsx = envAbsolutePath("ATUM_WORK_VALIDATE_XLSX");
  const memoScript = envAbsolutePath("ATUM_WORK_MEMO_SCRIPT");
  const designSkill = workDesignSkillPath();
  return {
    ...(python === undefined ? {} : { python }),
    ...(validatePptx === undefined ? {} : { validatePptx }),
    ...(validateXlsx === undefined ? {} : { validateXlsx }),
    ...(memoScript === undefined ? {} : { memoScript }),
    ...(designSkill === undefined ? {} : { designSkill }),
  };
}

export function readWorkAuthoringRuntimeAvailability(): WorkAuthoringRuntimeAvailability {
  const env = readWorkAuthoringRuntimeEnv();
  return {
    python: env.python !== undefined,
    validatePptx: env.validatePptx !== undefined,
    validateXlsx: env.validateXlsx !== undefined,
    memoScript: env.memoScript !== undefined,
    designSkill: env.designSkill !== undefined,
  };
}

interface WorkIdentity {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly artifactId: string;
}

const privateChannelAvailable = () => process.connected && process.send !== undefined;
const memoRuntime = () => {
  if (!privateChannelAvailable()) return undefined;
  const { python, memoScript: helper } = readWorkAuthoringRuntimeEnv();
  return python && helper ? { python, helper } : undefined;
};
export const workDeliverablesEnabled = privateChannelAvailable;

const send = (message: object) =>
  Effect.callback<boolean>((resume) => {
    if (!privateChannelAvailable()) return resume(Effect.succeed(false));
    process.send!(message, (error) => resume(Effect.succeed(error === null)));
  });

const pin = (identity: WorkIdentity, outputRoot: string) =>
  Effect.callback<void>((resume) => {
    if (!privateChannelAvailable()) return resume(Effect.void);
    const cleanup = () => {
      process.off("message", receive);
      process.off("disconnect", disconnect);
    };
    const finish = () => {
      cleanup();
      resume(Effect.void);
    };
    const receive = (message: unknown) => {
      if (
        message !== null &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "work-deliverable-pinned" &&
        "artifactId" in message &&
        message.artifactId === identity.artifactId
      ) {
        finish();
      }
    };
    const disconnect = finish;
    process.on("message", receive);
    process.once("disconnect", disconnect);
    process.send!({ type: "work-deliverable-pin", ...identity, outputRoot }, (error) => {
      if (error) finish();
    });
    return Effect.sync(cleanup);
  }).pipe(Effect.timeoutOption("3 seconds"), Effect.asVoid);

export const prepareWorkDeliverable = Effect.fn("Work.prepareDeliverable")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly workspace: string;
  readonly scratchRoot: string;
  readonly allowMemo?: boolean;
}) {
  if (!privateChannelAvailable()) return undefined;
  const workspace = yield* Effect.tryPromise({
    try: async () => {
      const [workspace, scratchRoot] = await Promise.all([
        NodeFSP.realpath(input.workspace),
        NodeFSP.realpath(input.scratchRoot),
      ]);
      return NodePath.dirname(workspace) === scratchRoot ? workspace : undefined;
    },
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (workspace === undefined) return undefined;
  const hasStarterSkill = (name: string) =>
    Effect.tryPromise({
      try: async () =>
        (
          await NodeFSP.lstat(NodePath.join(workspace, ".claude", "skills", name, "SKILL.md"))
        ).isFile(),
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => false));
  const stagedSkill = workDesignSkillPath();
  const designEnabled =
    stagedSkill !== undefined &&
    (yield* hasStarterSkill("work-design")) &&
    (yield* Effect.tryPromise({
      try: async () => {
        const stat = await NodeFSP.stat(stagedSkill);
        return stat.isFile() && stat.size > 0;
      },
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => false)));
  const memo = input.allowMemo !== false ? memoRuntime() : undefined;
  const runtime = designEnabled
    ? { kind: "design" as const }
    : memo !== undefined && (yield* hasStarterSkill("work-document"))
      ? { kind: "memo" as const, ...memo }
      : undefined;
  if (runtime === undefined) return undefined;
  const identity = {
    threadId: input.threadId,
    runId: input.runId,
    artifactId: NodeCrypto.randomUUID(),
  };
  const outputRoot = NodePath.join(workspace, folderName(identity.artifactId));
  const created = yield* Effect.tryPromise({
    try: () => NodeFSP.mkdir(outputRoot, { mode: 0o700 }),
    catch: () => undefined,
  }).pipe(
    Effect.as(true),
    Effect.orElseSucceed(() => false),
  );
  if (!created) return undefined;
  yield* pin(identity, outputRoot);
  if (runtime.kind === "design") {
    return {
      artifactId: identity.artifactId,
      formats: designFormats,
      context: {
        key: "work_design_output" as const,
        text: `When asked to create or revise a design, write exactly one editable file to ${NodePath.join(outputRoot, filenames.html)} or ${NodePath.join(outputRoot, filenames.svg)}. Preserve earlier copies.`,
      },
    };
  }
  const { python, helper } = runtime;
  const content = NodePath.join(outputRoot, "memo.json");
  return {
    artifactId: identity.artifactId,
    formats: ["docx"] as const,
    context: {
      key: "work_document_output" as const,
      text: [
        "This Word session has a private output slot for this turn. Use it when the user asks to create or revise the document.",
        `Write ${content} with a title and sections. Each section has a heading, optional paragraphs (array of strings), optional page_break (boolean, before this section), and optional table with headers and rows (each cell a string).`,
        "For a two-page memo, start the second page with page_break and keep each page within its margins. Use the attached notes as source material and leave any unspecified owner unassigned.",
        `Run ${shellArg(python)} -I -B ${shellArg(helper)} ${shellArg(content)} ${shellArg(NodePath.join(outputRoot, filenames.docx))}. Use those exact absolute paths even if your terminal starts in a scratchpad. Preserve earlier copies.`,
      ].join("\n"),
    },
  };
});

async function readOutput(workspace: string, artifactId: string, format: WorkDeliverableFormat) {
  if (!isSettledWorkDeliverableFormat(format)) return undefined;
  const directory = NodePath.join(await NodeFSP.realpath(workspace), folderName(artifactId));
  if ((await NodeFSP.realpath(directory)) !== directory) return undefined;
  const filePath = NodePath.join(directory, filenames[format]);
  const maxBytes = format === "docx" ? WORK_DOCX_MAX_BYTES : designMaxBytes;
  const candidate = await NodeFSP.lstat(filePath);
  if (!candidate.isFile() || candidate.nlink !== 1) return undefined;
  const file = await NodeFSP.open(
    filePath,
    NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
  );
  try {
    const before = await file.stat();
    if (
      !before.isFile() ||
      before.nlink !== 1 ||
      before.ino !== candidate.ino ||
      before.dev !== candidate.dev ||
      before.size <= 0 ||
      before.size > maxBytes
    )
      return undefined;
    const bytes = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read({ buffer: bytes, position: 0 });
    const after = await NodeFSP.lstat(filePath);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.nlink !== 1 ||
      after.size !== before.size ||
      after.ctimeMs !== before.ctimeMs ||
      bytesRead !== before.size
    )
      return undefined;
    return bytes.subarray(0, bytesRead);
  } finally {
    await file.close();
  }
}

const hasValidWorkDeliverable = Effect.fn("Work.hasValidDeliverable")(function* (
  workspace: string,
  artifactId: string,
  format: WorkDeliverableFormat,
) {
  if (!isSettledWorkDeliverableFormat(format)) return false;
  const bytes = yield* Effect.tryPromise({
    try: () => readOutput(workspace, artifactId, format),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (bytes === undefined) return false;
  // Desktop validates design markup on the same pinned snapshot it renders and places.
  return format === "docx" ? yield* validateWorkDocx(bytes) : true;
});

export const selectWorkDeliverable = Effect.fn("Work.selectDeliverable")(function* (
  workspace: string,
  output: { readonly artifactId: string; readonly formats: readonly WorkDeliverableFormat[] },
) {
  const formats = yield* Effect.filter(output.formats, (format) =>
    hasValidWorkDeliverable(workspace, output.artifactId, format),
  );
  return formats.length === 1 ? formats[0] : undefined;
});

export const settleWorkDeliverable = Effect.fn("Work.settleDeliverable")(function* (
  identity: WorkIdentity,
  workspace: string,
  format: WorkDeliverableFormat = "docx",
) {
  if (settledArtifactIds.has(identity.artifactId)) {
    return;
  }
  if (
    !privateChannelAvailable() ||
    !isSettledWorkDeliverableFormat(format) ||
    !(yield* hasValidWorkDeliverable(workspace, identity.artifactId, format))
  ) {
    return;
  }
  yield* send({
    type: "work-deliverable-settled",
    ...identity,
    result: { path: filenames[format], format, preview: null },
  }).pipe(Effect.timeoutOption("3 seconds"));
  markArtifactSettled(identity.artifactId);
});

export interface WorkDeliverableValidationFinding {
  readonly severity: "error" | "warning";
  readonly message: string;
}

export interface WorkDeliverableValidationResult {
  readonly valid: boolean;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly sizeBytes: number;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}

export interface SavedWorkDeliverable {
  readonly artifactId: string;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly sizeBytes: number;
  readonly settled: boolean;
  readonly hostSynced: boolean;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}

interface RecordedRunDeliverable {
  readonly artifactId: string;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
}

const runDeliverables = new Map<string, RecordedRunDeliverable>();
const settledArtifactIds = new Set<string>();

const runDeliverableKey = (threadId: ThreadId, runId: RunId) => `${threadId}\u0000${runId}`;

const markArtifactSettled = (artifactId: string) => {
  settledArtifactIds.delete(artifactId);
  settledArtifactIds.add(artifactId);
  if (settledArtifactIds.size > MAX_SETTLED_ARTIFACT_IDS) {
    for (const oldest of settledArtifactIds) {
      settledArtifactIds.delete(oldest);
      if (settledArtifactIds.size <= MAX_SETTLED_ARTIFACT_IDS) break;
    }
  }
};

export function recordRunWorkDeliverable(
  threadId: ThreadId,
  runId: RunId,
  deliverable: RecordedRunDeliverable,
): void {
  const key = runDeliverableKey(threadId, runId);
  runDeliverables.delete(key);
  runDeliverables.set(key, deliverable);
  if (runDeliverables.size > MAX_TRACKED_RUN_DELIVERABLES) {
    for (const oldest of runDeliverables.keys()) {
      runDeliverables.delete(oldest);
      if (runDeliverables.size <= MAX_TRACKED_RUN_DELIVERABLES) break;
    }
  }
}

export function consumeRunWorkDeliverable(
  threadId: ThreadId,
  runId: RunId,
): RecordedRunDeliverable | undefined {
  const key = runDeliverableKey(threadId, runId);
  const found = runDeliverables.get(key);
  if (found !== undefined) {
    runDeliverables.delete(key);
  }
  return found;
}

export function inferWorkDeliverableFormat(
  relativePath: string,
): WorkDeliverableFormat | undefined {
  const ext = NodePath.extname(relativePath).toLowerCase().replace(/^\./, "");
  if (ext === "docx" || ext === "pptx" || ext === "xlsx" || ext === "svg") return ext;
  if (ext === "html" || ext === "htm") return "html";
  return undefined;
}

export function maxBytesForWorkDeliverableFormat(format: WorkDeliverableFormat): number {
  switch (format) {
    case "docx":
      return WORK_DOCX_MAX_BYTES;
    case "pptx":
    case "xlsx":
      return WORK_OFFICE_MAX_BYTES;
    case "html":
    case "svg":
      return designMaxBytes;
  }
}

export function resolveWorkspaceFileSafe(
  workspaceRoot: string,
  relativePath: string,
):
  | { readonly relativePath: string; readonly absolutePath: string; readonly canonicalRoot: string }
  | undefined {
  const resolvedRoot = NodePath.resolve(workspaceRoot);
  const canonicalRoot = canonicalRealPath(resolvedRoot);
  if (canonicalRoot === undefined) return undefined;
  const resolved = resolvePanelFileWithinWorkspace(resolvedRoot, canonicalRoot, relativePath);
  if (resolved === undefined || resolved.absolutePath === undefined) return undefined;
  return {
    relativePath: resolved.relativePath,
    absolutePath: resolved.absolutePath,
    canonicalRoot,
  };
}

class InvalidOfficeZip extends Schema.TaggedError<InvalidOfficeZip>()("InvalidOfficeZip", {
  message: Schema.String,
}) {}

function validateXmlWellFormed(bytes: Buffer, requireRootLocal?: string): string | undefined {
  let rootLocal: string | undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    const parser = new SaxesParser({ xmlns: true });
    parser.on("doctype", () => {
      throw new Error("XML DTD declarations are not allowed.");
    });
    parser.on("opentag", (tag) => {
      if (rootLocal === undefined) {
        rootLocal = tag.local;
      }
    });
    parser.write(text).close();
  } catch (error) {
    return error instanceof Error ? error.message : "Malformed XML.";
  }
  if (requireRootLocal !== undefined && rootLocal !== requireRootLocal) {
    return `Expected root element <${requireRootLocal}>, found <${rootLocal ?? "none"}>.`;
  }
  return undefined;
}

const validateOpenXmlArchive = Effect.fn("Work.validateOpenXmlArchive")(function* (
  bytes: Buffer,
  kind: "pptx" | "xlsx",
) {
  const findings: WorkDeliverableValidationFinding[] = [];
  const makeError = (detail: string) => new InvalidOfficeZip({ message: detail });
  const result = yield* Effect.scoped(
    Effect.gen(function* () {
      const archive = yield* openZipArchive(bytes, (detail) => makeError(detail));
      if (archive.entryCount > WORK_OFFICE_MAX_ZIP_ENTRIES) {
        findings.push({
          severity: "error",
          message: `Archive has ${archive.entryCount} entries, exceeding the ${WORK_OFFICE_MAX_ZIP_ENTRIES} entry limit.`,
        });
        return false;
      }
      const names = new Set<string>();
      let expandedXmlBytes = 0;
      let hasContentTypes = false;
      let hasMainPart = false;
      let contentPartCount = 0;
      const mainPartName = kind === "pptx" ? "ppt/presentation.xml" : "xl/workbook.xml";
      const contentPartPattern =
        kind === "pptx" ? /^ppt\/slides\/slide\d+\.xml$/u : /^xl\/worksheets\/sheet\d+\.xml$/u;

      for (let entry = yield* archive.next; entry !== null; entry = yield* archive.next) {
        const name = entry.fileName;
        if (names.has(name)) {
          findings.push({ severity: "error", message: `Duplicate archive entry: ${name}` });
          return false;
        }
        names.add(name);
        if (/(?:vbaProject|activeX|embeddings)\b/iu.test(name)) {
          findings.push({
            severity: "error",
            message: `Disallowed embedded or macro archive entry: ${name}`,
          });
          return false;
        }
        if (name === "[Content_Types].xml") hasContentTypes = true;
        if (name === mainPartName) hasMainPart = true;
        if (contentPartPattern.test(name)) contentPartCount += 1;

        if (!name.endsWith(".xml") && !name.endsWith(".rels")) continue;
        if (entry.uncompressedSize > WORK_OFFICE_MAX_XML_PART_BYTES) {
          findings.push({
            severity: "error",
            message: `XML entry ${name} exceeds ${WORK_OFFICE_MAX_XML_PART_BYTES} bytes.`,
          });
          return false;
        }
        expandedXmlBytes += entry.uncompressedSize;
        if (expandedXmlBytes > WORK_OFFICE_MAX_EXPANDED_XML_BYTES) {
          findings.push({
            severity: "error",
            message: "Expanded XML content exceeds safety limit.",
          });
          return false;
        }
        const xmlBytes = yield* Effect.scoped(
          Effect.gen(function* () {
            const stream = yield* archive.streamEntry(entry);
            return yield* Effect.tryPromise({
              try: async () => {
                const chunks: Buffer[] = [];
                for await (const chunk of stream) chunks.push(Buffer.from(chunk));
                return Buffer.concat(chunks, entry.uncompressedSize);
              },
              catch: () => makeError(`Could not read archive entry ${name}.`),
            });
          }),
        );
        if (NodeZlib.crc32(xmlBytes) !== entry.crc32) {
          findings.push({ severity: "error", message: `CRC32 mismatch on archive entry: ${name}` });
          return false;
        }
        const xmlError = validateXmlWellFormed(xmlBytes);
        if (xmlError !== undefined) {
          findings.push({ severity: "error", message: `Invalid XML in ${name}: ${xmlError}` });
          return false;
        }
      }
      if (!hasContentTypes) {
        findings.push({ severity: "error", message: "Missing [Content_Types].xml." });
      }
      if (!hasMainPart) {
        findings.push({ severity: "error", message: `Missing required part ${mainPartName}.` });
      }
      if (contentPartCount === 0) {
        findings.push({
          severity: "error",
          message:
            kind === "pptx"
              ? "Presentation contains no slides."
              : "Workbook contains no worksheets.",
        });
      }
      return findings.every((finding) => finding.severity !== "error");
    }),
  ).pipe(
    Effect.catchTag("InvalidOfficeZip", (error) => {
      findings.push({ severity: "error", message: error.message });
      return Effect.succeed(false);
    }),
  );
  return { valid: result, findings };
});

export const validateWorkDeliverableBytes = Effect.fn("Work.validateDeliverableBytes")(function* (
  bytes: Buffer,
  format: WorkDeliverableFormat,
): Effect.fn.Return<{
  readonly valid: boolean;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}> {
  const maxBytes = maxBytesForWorkDeliverableFormat(format);
  if (bytes.length === 0) {
    return { valid: false, findings: [{ severity: "error", message: "File is empty." }] };
  }
  if (bytes.length > maxBytes) {
    return {
      valid: false,
      findings: [
        {
          severity: "error",
          message: `File size ${bytes.length} bytes exceeds maximum ${maxBytes} bytes for ${format}.`,
        },
      ],
    };
  }
  switch (format) {
    case "docx": {
      const ok = yield* validateWorkDocx(bytes);
      return {
        valid: ok,
        findings: ok
          ? []
          : [
              {
                severity: "error",
                message:
                  "DOCX failed validation: must be a well-formed editable Word archive with non-empty text and no macros or altChunks.",
              },
            ],
      };
    }
    case "pptx":
    case "xlsx":
      return yield* validateOpenXmlArchive(bytes, format);
    case "html": {
      const decoded = yield* Effect.try({
        try: () => new TextDecoder("utf-8", { fatal: true }).decode(bytes),
        catch: () => undefined,
      }).pipe(Effect.orElseSucceed(() => undefined));
      if (decoded === undefined) {
        return {
          valid: false,
          findings: [{ severity: "error", message: "HTML file is not valid UTF-8." }],
        };
      }
      if (decoded.includes("\0") || !/<[a-zA-Z][\w:-]*/u.test(decoded)) {
        return {
          valid: false,
          findings: [
            { severity: "error", message: "HTML file does not contain valid HTML markup." },
          ],
        };
      }
      return { valid: true, findings: [] };
    }
    case "svg": {
      const xmlError = validateXmlWellFormed(bytes, "svg");
      return xmlError === undefined
        ? { valid: true, findings: [] }
        : {
            valid: false,
            findings: [{ severity: "error", message: `Invalid SVG markup: ${xmlError}` }],
          };
    }
  }
});

export async function readBoundedRegularWorkspaceFile(
  workspaceRoot: string,
  relativePath: string,
  maxBytes: number,
): Promise<
  | {
      readonly ok: true;
      readonly relativePath: string;
      readonly absolutePath: string;
      readonly canonicalRoot: string;
      readonly bytes: Buffer;
    }
  | { readonly ok: false; readonly reason: string }
> {
  const resolved = resolveWorkspaceFileSafe(workspaceRoot, relativePath);
  if (resolved === undefined) {
    return {
      ok: false,
      reason: `Path must be a workspace-relative path within the workspace root: ${relativePath}`,
    };
  }
  let candidate: NodeFS.Stats;
  try {
    candidate = await NodeFSP.lstat(resolved.absolutePath);
  } catch {
    return { ok: false, reason: `File does not exist: ${resolved.relativePath}` };
  }
  if (!candidate.isFile()) {
    return {
      ok: false,
      reason: `Path is not a regular file (symlinks and directories are not permitted): ${resolved.relativePath}`,
    };
  }
  if (candidate.size <= 0) {
    return { ok: false, reason: `File is empty: ${resolved.relativePath}` };
  }
  if (candidate.size > maxBytes) {
    return {
      ok: false,
      reason: `File size ${candidate.size} bytes exceeds limit of ${maxBytes} bytes.`,
    };
  }
  const realFile = canonicalRealPath(resolved.absolutePath);
  if (realFile === undefined || !isWithinCanonicalRoot(resolved.canonicalRoot, realFile)) {
    return {
      ok: false,
      reason: `File resolves outside the workspace root: ${resolved.relativePath}`,
    };
  }
  let file: NodeFSP.FileHandle;
  try {
    file = await NodeFSP.open(
      resolved.absolutePath,
      NodeFS.constants.O_RDONLY | NodeFS.constants.O_NOFOLLOW | NodeFS.constants.O_NONBLOCK,
    );
  } catch {
    return { ok: false, reason: `Could not open file safely: ${resolved.relativePath}` };
  }
  try {
    const before = await file.stat();
    if (
      !before.isFile() ||
      before.ino !== candidate.ino ||
      before.dev !== candidate.dev ||
      before.size <= 0 ||
      before.size > maxBytes
    ) {
      return { ok: false, reason: `File changed or is not readable: ${resolved.relativePath}` };
    }
    const bytes = Buffer.alloc(before.size + 1);
    const { bytesRead } = await file.read({ buffer: bytes, position: 0 });
    const after = await NodeFSP.lstat(resolved.absolutePath);
    if (
      after.dev !== before.dev ||
      after.ino !== before.ino ||
      after.size !== before.size ||
      after.ctimeMs !== before.ctimeMs ||
      bytesRead !== before.size
    ) {
      return { ok: false, reason: `File changed while reading: ${resolved.relativePath}` };
    }
    return {
      ok: true,
      relativePath: resolved.relativePath,
      absolutePath: resolved.absolutePath,
      canonicalRoot: resolved.canonicalRoot,
      bytes: bytes.subarray(0, bytesRead),
    };
  } finally {
    await file.close();
  }
}

export const validateWorkspaceDeliverable = Effect.fn("Work.validateWorkspaceDeliverable")(
  function* (
    workspaceRoot: string,
    relativePath: string,
    explicitFormat?: WorkDeliverableFormat,
  ): Effect.fn.Return<
    | {
        readonly ok: true;
        readonly result: WorkDeliverableValidationResult;
        readonly bytes: Buffer;
        readonly canonicalRoot: string;
      }
    | { readonly ok: false; readonly message: string }
  > {
    const inferred = inferWorkDeliverableFormat(relativePath);
    const format = explicitFormat ?? inferred;
    if (format === undefined) {
      return {
        ok: false,
        message: `Unsupported deliverable format for ${relativePath}. Supported formats: docx, pptx, xlsx, html, svg.`,
      };
    }
    if (explicitFormat !== undefined && inferred !== undefined && explicitFormat !== inferred) {
      return {
        ok: false,
        message: `Format mismatch: ${relativePath} has extension .${inferred}, not ${explicitFormat}.`,
      };
    }
    const readResult = yield* Effect.promise(() =>
      readBoundedRegularWorkspaceFile(
        workspaceRoot,
        relativePath,
        maxBytesForWorkDeliverableFormat(format),
      ),
    );
    if (!readResult.ok) {
      return { ok: false, message: readResult.reason };
    }
    const validation = yield* validateWorkDeliverableBytes(readResult.bytes, format);
    return {
      ok: true,
      bytes: readResult.bytes,
      canonicalRoot: readResult.canonicalRoot,
      result: {
        valid: validation.valid,
        format,
        relativePath: readResult.relativePath,
        absolutePath: readResult.absolutePath,
        sizeBytes: readResult.bytes.length,
        findings: validation.findings,
      },
    };
  },
);

export const saveWorkDeliverable = Effect.fn("Work.saveDeliverable")(function* (input: {
  readonly threadId: ThreadId;
  readonly runId?: RunId | undefined;
  readonly workspace: string;
  readonly relativePath: string;
  readonly format?: WorkDeliverableFormat | undefined;
  readonly previewRelativePath?: string | undefined;
}): Effect.fn.Return<
  | { readonly ok: true; readonly saved: SavedWorkDeliverable }
  | {
      readonly ok: false;
      readonly message: string;
      readonly findings?: ReadonlyArray<WorkDeliverableValidationFinding>;
    }
> {
  const checked = yield* validateWorkspaceDeliverable(
    input.workspace,
    input.relativePath,
    input.format,
  );
  if (!checked.ok) {
    return checked;
  }
  if (!checked.result.valid) {
    const firstError = checked.result.findings[0]?.message ?? "Deliverable validation failed.";
    return {
      ok: false,
      message: firstError,
      findings: checked.result.findings,
    };
  }
  const artifactId = NodeCrypto.randomUUID();
  const format = checked.result.format;
  let hostSynced = false;
  let previewFileName: string | null = null;

  if (privateChannelAvailable()) {
    const outputRoot = NodePath.join(checked.canonicalRoot, folderName(artifactId));
    const safeName = NodePath.basename(checked.result.relativePath) || `Deliverable.${format}`;
    const stagedPath = NodePath.join(outputRoot, safeName);
    const staged = yield* Effect.tryPromise({
      try: async () => {
        await NodeFSP.mkdir(outputRoot, { mode: 0o700 });
        await NodeFSP.writeFile(stagedPath, checked.bytes, { mode: 0o600 });
        if (input.previewRelativePath !== undefined) {
          const previewRead = await readBoundedRegularWorkspaceFile(
            input.workspace,
            input.previewRelativePath,
            8 * 1024 * 1024,
          );
          if (previewRead.ok) {
            const previewBase = NodePath.basename(previewRead.relativePath);
            if (previewBase && previewBase !== safeName) {
              await NodeFSP.writeFile(NodePath.join(outputRoot, previewBase), previewRead.bytes, {
                mode: 0o600,
              });
              previewFileName = previewBase;
            }
          }
        }
      },
      catch: () => undefined,
    }).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (staged) {
      const identity: WorkIdentity = {
        threadId: input.threadId,
        runId: input.runId ?? ("work-mcp" as RunId),
        artifactId,
      };
      yield* pin(identity, outputRoot);
      const sent = yield* send({
        type: "work-deliverable-settled",
        ...identity,
        result: { path: safeName, format, preview: previewFileName },
      }).pipe(
        Effect.timeoutOption("3 seconds"),
        Effect.map((opt) => opt._tag === "Some" && opt.value),
      );
      hostSynced = sent;
      if (sent) {
        markArtifactSettled(artifactId);
      }
    }
  }

  if (input.runId !== undefined) {
    recordRunWorkDeliverable(input.threadId, input.runId, {
      artifactId,
      format,
      relativePath: checked.result.relativePath,
    });
  }

  return {
    ok: true,
    saved: {
      artifactId,
      format,
      relativePath: checked.result.relativePath,
      absolutePath: checked.result.absolutePath,
      sizeBytes: checked.result.sizeBytes,
      settled: true,
      hostSynced,
      findings: checked.result.findings,
    },
  };
});

const fileExtensionFormat = (filePath: string): string | undefined => {
  const ext = NodePath.extname(filePath).toLowerCase().replace(/^\./, "");
  if (ext === "") return undefined;
  if (ext === "htm") return "html";
  if (ext === "md" || ext === "markdown") return "markdown";
  return ext;
};

const canonicalRealPath = (targetPath: string): string | undefined => {
  try {
    return NodeFS.realpathSync(targetPath);
  } catch {
    return undefined;
  }
};

const isWithinCanonicalRoot = (canonicalRoot: string, candidatePath: string): boolean => {
  const rel = NodePath.relative(canonicalRoot, candidatePath);
  return (
    rel.length > 0 &&
    rel !== "." &&
    rel !== ".." &&
    !rel.startsWith(`..${NodePath.sep}`) &&
    !NodePath.isAbsolute(rel)
  );
};

interface ResolvedPanelFilePath {
  readonly relativePath: string;
  readonly absolutePath?: string;
}

const resolvePanelFileWithinWorkspace = (
  resolvedRoot: string | null,
  canonicalRoot: string | undefined,
  relativePath: string,
): ResolvedPanelFilePath | undefined => {
  const virtualRoot = resolvedRoot ?? NodePath.sep;
  const resolved = resolveRelativePathWithinWorkspaceRoot(NodePath, virtualRoot, relativePath);
  if (resolved === undefined) return undefined;
  if (resolvedRoot === null) {
    return { relativePath: resolved.relativePath };
  }
  if (canonicalRoot !== undefined) {
    let probe = resolved.absolutePath;
    const missingSegments: string[] = [];
    while (true) {
      const realProbe = canonicalRealPath(probe);
      if (realProbe !== undefined) {
        const canonicalCandidate =
          missingSegments.length === 0
            ? realProbe
            : NodePath.join(realProbe, ...missingSegments.toReversed());
        if (!isWithinCanonicalRoot(canonicalRoot, canonicalCandidate)) return undefined;
        break;
      }
      if (probe === resolvedRoot) return undefined;
      const parent = NodePath.dirname(probe);
      if (parent === probe) return undefined;
      missingSegments.push(NodePath.basename(probe));
      probe = parent;
    }
  }
  return {
    relativePath: resolved.relativePath,
    absolutePath: resolved.absolutePath,
  };
};

export function formatActivePanelAppContext(
  panel: ActivePanelContext,
  cwd: string | null,
): { readonly key: "work_active_panel"; readonly text: string } | undefined {
  const resolvedRoot = cwd ? NodePath.resolve(cwd) : null;
  const canonicalRoot = resolvedRoot === null ? undefined : canonicalRealPath(resolvedRoot);
  const resolvedActive =
    panel.activeFile === undefined
      ? undefined
      : resolvePanelFileWithinWorkspace(resolvedRoot, canonicalRoot, panel.activeFile.relativePath);
  const seenTabs = new Set<string>(
    resolvedActive === undefined ? [] : [resolvedActive.relativePath],
  );
  const otherFiles: ResolvedPanelFilePath[] = [];
  for (const filePath of panel.openFilePaths) {
    const resolvedTab = resolvePanelFileWithinWorkspace(resolvedRoot, canonicalRoot, filePath);
    if (resolvedTab === undefined || seenTabs.has(resolvedTab.relativePath)) continue;
    seenTabs.add(resolvedTab.relativePath);
    otherFiles.push(resolvedTab);
  }
  if (resolvedActive === undefined && otherFiles.length === 0) return undefined;

  const headerLine = `Right-hand side panel: ${panel.isOpen ? "open" : "closed"}`;
  const lines: string[] = [headerLine];
  if (resolvedActive !== undefined && panel.activeFile !== undefined) {
    const slideLine =
      panel.activeFile.slideIndex !== undefined && panel.activeFile.slideCount !== undefined
        ? `Current slide: ${panel.activeFile.slideIndex} / ${panel.activeFile.slideCount}`
        : undefined;
    const format = fileExtensionFormat(resolvedActive.relativePath);
    const details = [
      ...(format === undefined ? [] : [`format: ${format}`]),
      ...(resolvedActive.absolutePath === undefined
        ? []
        : [`absolute path: ${resolvedActive.absolutePath}`]),
    ];
    const activeLine = `Active file: ${resolvedActive.relativePath}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
    const reservedOtherBytes =
      utf8ByteLength(headerLine) +
      1 +
      (slideLine === undefined ? 0 : utf8ByteLength(slideLine) + 1);
    const activeLineBudget = Math.max(0, WORK_APP_CONTEXT_MAX_BYTES - reservedOtherBytes);
    lines.push(truncateUtf8Bytes(activeLine, activeLineBudget));
    if (slideLine !== undefined) {
      lines.push(slideLine);
    }
  }
  if (otherFiles.length > 0) {
    const baseBytes = utf8ByteLength(lines.join("\n"));
    const tabsPrefix = "\nOther open file tabs: ";
    const remainingTabBudget = WORK_APP_CONTEXT_MAX_BYTES - baseBytes - utf8ByteLength(tabsPrefix);
    const shown: string[] = [];
    let usedTabBytes = 0;
    for (const tab of otherFiles.slice(0, MAX_OPEN_PANEL_TABS)) {
      const item =
        tab.absolutePath === undefined
          ? tab.relativePath
          : `${tab.relativePath} (${tab.absolutePath})`;
      const separator = shown.length === 0 ? "" : ", ";
      const hiddenIfIncluded = otherFiles.length - (shown.length + 1);
      const overflowSuffix = hiddenIfIncluded > 0 ? `, +${hiddenIfIncluded} more` : "";
      const nextBytes = usedTabBytes + utf8ByteLength(separator) + utf8ByteLength(item);
      if (nextBytes + utf8ByteLength(overflowSuffix) > remainingTabBudget) break;
      shown.push(item);
      usedTabBytes = nextBytes;
    }
    const hidden = otherFiles.length - shown.length;
    if (shown.length > 0) {
      const extra = hidden > 0 ? `, +${hidden} more` : "";
      lines.push(`Other open file tabs: ${shown.join(", ")}${extra}`);
    } else if (hidden > 0) {
      const summary = `Other open file tabs: +${hidden} more`;
      if (baseBytes + 1 + utf8ByteLength(summary) <= WORK_APP_CONTEXT_MAX_BYTES) {
        lines.push(summary);
      }
    }
  }
  return {
    key: "work_active_panel",
    text: truncateUtf8Bytes(lines.join("\n"), WORK_APP_CONTEXT_MAX_BYTES),
  };
}

type WorkAuthoringKind = "pptx" | "xlsx" | "docx" | "design";

const authoringFormatFromPath = (
  filePath: string,
  allowHtmlAsDesign: boolean,
): WorkAuthoringKind | undefined => {
  const format = fileExtensionFormat(filePath);
  if (format === "pptx" || format === "xlsx" || format === "docx") return format;
  if (format === "svg") return "design";
  if (format === "html" && allowHtmlAsDesign) return "design";
  return undefined;
};

const PPTX_PROMPT_PATTERN =
  /\.pptx\b|\b(?:powerpoint|slide\s+deck|pitch\s+deck|slide\s+presentation|presentation\s+deck|presentation|slides)\b/i;
const XLSX_PROMPT_PATTERN =
  /\.xlsx\b|\b(?:spreadsheets?|workbooks?|excel|worksheets?|financial\s+model)\b/i;
const DOCX_PROMPT_PATTERN = /\.docx\b|\b(?:word\s+doc(?:ument)?s?|docx)\b/i;
const DESIGN_PROMPT_PATTERN =
  /\.svg\b|\b(?:svg\s+design|flyer|poster|infographic|brochure|one-pager|visual\s+design|social\s+card)\b/i;

const formatValidatorInvocation = (
  validatorPath: string,
  pythonPath: string | undefined,
  sampleTarget: string,
): string =>
  pythonPath !== undefined && validatorPath.toLowerCase().endsWith(".py")
    ? `${shellArg(pythonPath)} -I -B ${shellArg(validatorPath)} ${sampleTarget}`
    : `${shellArg(validatorPath)} ${sampleTarget}`;

export const prepareWorkAuthoringContext = Effect.fn("Work.prepareAuthoringContext")(
  function* (input: {
    readonly workspace: string | null;
    readonly messageText: string;
    readonly attachmentNames?: ReadonlyArray<string>;
    readonly activePanelContext?: ActivePanelContext | undefined;
    readonly existingOutputKey?: "work_document_output" | "work_design_output" | undefined;
  }) {
    const env = readWorkAuthoringRuntimeEnv();
    const detected = new Set<WorkAuthoringKind>();
    const hasStarterSkill = (name: string) =>
      input.workspace === null
        ? Effect.succeed(false)
        : Effect.tryPromise({
            try: async () =>
              (
                await NodeFSP.lstat(
                  NodePath.join(input.workspace!, ".claude", "skills", name, "SKILL.md"),
                )
              ).isFile(),
            catch: () => undefined,
          }).pipe(Effect.orElseSucceed(() => false));

    const [hasSlidesSkill, hasSpreadsheetSkill, hasDocumentSkill, hasDesignSkill] =
      yield* Effect.all([
        hasStarterSkill("work-slides"),
        hasStarterSkill("work-spreadsheet"),
        hasStarterSkill("work-document"),
        hasStarterSkill("work-design"),
      ]);
    if (hasSlidesSkill) detected.add("pptx");
    if (hasSpreadsheetSkill) detected.add("xlsx");
    if (hasDocumentSkill) detected.add("docx");
    if (hasDesignSkill) detected.add("design");

    const promptSuggestsDesign = DESIGN_PROMPT_PATTERN.test(input.messageText);
    const allowHtmlAsDesign =
      hasDesignSkill || env.designSkill !== undefined || promptSuggestsDesign;

    const panelPaths = [
      ...(input.activePanelContext?.activeFile === undefined
        ? []
        : [input.activePanelContext.activeFile.relativePath]),
      ...(input.activePanelContext?.openFilePaths ?? []),
      ...(input.attachmentNames ?? []),
    ];
    for (const filePath of panelPaths) {
      const kind = authoringFormatFromPath(filePath, allowHtmlAsDesign);
      if (kind !== undefined) detected.add(kind);
    }

    if (PPTX_PROMPT_PATTERN.test(input.messageText)) detected.add("pptx");
    if (XLSX_PROMPT_PATTERN.test(input.messageText)) detected.add("xlsx");
    if (DOCX_PROMPT_PATTERN.test(input.messageText)) detected.add("docx");
    if (promptSuggestsDesign) detected.add("design");

    if (detected.size === 0) return undefined;

    const orderedKinds = (["pptx", "xlsx", "docx", "design"] as const).filter((kind) =>
      detected.has(kind),
    );
    const lines: string[] = [
      `Atum Work deliverable authoring context (detected: ${orderedKinds.join(", ")}):`,
    ];

    const toolLines: string[] = [];
    if (env.python !== undefined) {
      toolLines.push(
        `- Python authoring runtime: ${shellArg(env.python)} (invoke with \`-I -B\` when running local authoring or validation scripts).`,
      );
    }
    if (detected.has("pptx") && env.validatePptx !== undefined) {
      toolLines.push(
        `- PPTX validator: run \`${formatValidatorInvocation(env.validatePptx, env.python, "<file.pptx>")}\` to render slides and verify layout and bounds.`,
      );
    }
    if (detected.has("xlsx") && env.validateXlsx !== undefined) {
      toolLines.push(
        `- XLSX validator: run \`${formatValidatorInvocation(env.validateXlsx, env.python, "<file.xlsx>")}\` to recalculate formulas and confirm zero formula errors.`,
      );
    }
    if (
      detected.has("docx") &&
      env.memoScript !== undefined &&
      env.python !== undefined &&
      input.existingOutputKey !== "work_document_output"
    ) {
      toolLines.push(
        `- Word authoring helper: \`${shellArg(env.python)} -I -B ${shellArg(env.memoScript)} <input.json> <output.docx>\`.`,
      );
    }
    if (
      detected.has("design") &&
      env.designSkill !== undefined &&
      input.existingOutputKey !== "work_design_output"
    ) {
      toolLines.push(`- Design skill reference: ${env.designSkill}.`);
    }
    if (toolLines.length > 0) {
      lines.push("Host runtime tools:", ...toolLines);
    }

    const guidanceLines: string[] = [];
    if (detected.has("pptx")) {
      guidanceLines.push(
        "- Slides (.pptx): author editable PowerPoint text and shapes, preserve any existing slide master or theme, keep every element cleanly within slide bounds, and validate/render slides before finishing.",
      );
    }
    if (detected.has("xlsx")) {
      guidanceLines.push(
        "- Spreadsheets (.xlsx): use live Excel formulas for derived values (never hardcode computed totals), use native charts and clean number formatting/column widths, and recalculate to confirm zero formula errors (#REF!, #DIV/0!, #VALUE!, #NAME?).",
      );
    }
    if (detected.has("docx")) {
      guidanceLines.push(
        "- Word documents (.docx): use native Word headings, paragraphs, lists, and tables, keep all text editable, and check pagination and margins.",
      );
    }
    if (detected.has("design")) {
      guidanceLines.push(
        "- Designs (.html / .svg): keep markup editable and self-contained with clean typography, visual hierarchy, and system fonts; avoid external scripts or remote assets unless requested.",
      );
    }
    lines.push("Authoring standards:", ...guidanceLines);
    lines.push(
      "File naming & delivery: when modifying an already-open or existing workspace file, edit that file in place unless asked for a new copy. When creating a new deliverable, choose a short semantic filename matching the topic (for example `investor-pitch-deck.pptx`, `q4-budget-model.xlsx`, `product-brief.docx`, or `q4-deck.html`) rather than trapping new work in `Untitled.*`. Save in the workspace and link the saved file by its absolute path in Markdown so it opens cleanly in the right-hand side panel.",
    );

    return {
      key: "work_authoring_runtime" as const,
      text: truncateUtf8Bytes(lines.join("\n"), WORK_APP_CONTEXT_MAX_BYTES),
    };
  },
);
