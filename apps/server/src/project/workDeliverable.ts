// @effect-diagnostics nodeBuiltinImport:off -- Inspect the run-local file with a no-follow descriptor.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import * as HostProcess from "@t3tools/shared/HostProcess";
import type {
  ActivePanelContext,
  RunId,
  ThreadId,
  WorkDeliverableFormat,
  WorkUserEditEntry,
  WorkUserEditSummary,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SaxesParser } from "saxes";
import * as Yauzl from "yauzl";
import { resolveRelativePathWithinWorkspaceRoot } from "../workspace/WorkspacePaths.ts";
import { openZipArchive } from "../zipArchive.ts";
import { analyseHtmlDeliverableIfDeck } from "./deckLayoutQa.ts";
import { validateWorkDocx, WORK_DOCX_MAX_BYTES } from "./workDocx.ts";
import { extractDocumentTitleFromBytes, humanizeDeliverableBasename } from "./workDocumentTitle.ts";
import { workDesignSkillPath } from "./workStarter.ts";
import { getOrCreateWorkArtifactId, withWorkArtifactSettlementGate } from "./workStarterRename.ts";

const filenames = {
  docx: "Memo.docx",
  pptx: "Deck.pptx",
  xlsx: "Workbook.xlsx",
  html: "Design.html",
  svg: "Design.svg",
} as const satisfies Record<WorkDeliverableFormat, string>;
type SettledWorkDeliverableFormat = keyof typeof filenames;
const isSettledWorkDeliverableFormat = (
  format: WorkDeliverableFormat,
): format is SettledWorkDeliverableFormat => format in filenames;
const designFormats = ["html", "svg"] as const;
const designMaxBytes = 512 * 1024;
export const WORK_OFFICE_MAX_BYTES = 32 * 1024 * 1024;
const WORK_OFFICE_MAX_ZIP_ENTRIES = 512;
const WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES = 64 * 1024 * 1024;
const WORK_OFFICE_MAX_ENTRY_UNCOMPRESSED_BYTES = 32 * 1024 * 1024;
const WORK_OFFICE_MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const WORK_OFFICE_MAX_PRINTER_SETTINGS_BYTES = 256 * 1024;
const WORK_OFFICE_CHUNK_BYTES = 64 * 1024;
const ZIP_LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
// Bit 0: encrypted, Bit 5: compressed patched data, Bit 6: strong encryption (matches Desktop).
const ZIP_DISALLOWED_FLAG_BITS = 0x61;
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

interface PinResult {
  readonly accepted: boolean;
  readonly reason?: string;
}

const pinWithResult = (
  identity: WorkIdentity,
  outputRoot: string,
  timeout: "3 seconds" | "5 seconds" = "5 seconds",
): Effect.Effect<PinResult> =>
  Effect.callback<PinResult>((resume) => {
    if (!privateChannelAvailable()) {
      return resume(
        Effect.succeed({ accepted: false, reason: "Desktop host IPC channel is not connected." }),
      );
    }
    let settled = false;
    const cleanup = () => {
      process.off("message", receive);
      process.off("disconnect", disconnect);
    };
    const finish = (result: PinResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resume(Effect.succeed(result));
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
        const accepted = "accepted" in message && message.accepted === true;
        finish(
          accepted
            ? { accepted: true }
            : { accepted: false, reason: "Desktop host rejected deliverable pin." },
        );
      }
    };
    const disconnect = () =>
      finish({
        accepted: false,
        reason: "Desktop IPC channel disconnected during deliverable pin.",
      });
    process.on("message", receive);
    process.once("disconnect", disconnect);
    process.send!({ type: "work-deliverable-pin", ...identity, outputRoot }, (error) => {
      if (error) {
        finish({
          accepted: false,
          reason: "Could not send deliverable pin to Desktop host.",
        });
      }
    });
    return Effect.sync(cleanup);
  }).pipe(
    Effect.timeoutOption(timeout),
    Effect.map((option) =>
      option._tag === "Some"
        ? option.value
        : { accepted: false, reason: "Desktop host timed out acknowledging deliverable pin." },
    ),
  );

const pin = (identity: WorkIdentity, outputRoot: string) =>
  pinWithResult(identity, outputRoot, "3 seconds").pipe(Effect.asVoid);

interface SettleAckResult {
  readonly synced: boolean;
  readonly state?: string;
  readonly reason?: string;
}

const settleWithAck = (
  identity: WorkIdentity,
  result: {
    readonly path: string;
    readonly format: SettledWorkDeliverableFormat;
    readonly preview: null;
  },
  timeout: "15 seconds" = "15 seconds",
): Effect.Effect<SettleAckResult> =>
  Effect.callback<SettleAckResult>((resume) => {
    if (!privateChannelAvailable()) {
      return resume(
        Effect.succeed({ synced: false, reason: "Desktop host IPC channel is not connected." }),
      );
    }
    let settled = false;
    const cleanup = () => {
      process.off("message", receive);
      process.off("disconnect", disconnect);
    };
    const finish = (ack: SettleAckResult) => {
      if (settled) return;
      settled = true;
      cleanup();
      resume(Effect.succeed(ack));
    };
    const receive = (message: unknown) => {
      if (
        message !== null &&
        typeof message === "object" &&
        "type" in message &&
        message.type === "work-deliverable-ack" &&
        "artifactId" in message &&
        message.artifactId === identity.artifactId &&
        "status" in message &&
        message.status !== null &&
        typeof message.status === "object" &&
        "state" in message.status &&
        typeof message.status.state === "string"
      ) {
        const state = message.status.state;
        if (state === "invalid" || state === "cancelled") {
          finish({
            synced: false,
            state,
            reason: `Desktop host rejected deliverable settlement (status: ${state}).`,
          });
        } else {
          finish({ synced: true, state });
        }
      }
    };
    const disconnect = () =>
      finish({
        synced: false,
        reason: "Desktop IPC channel disconnected while awaiting deliverable settlement ack.",
      });
    process.on("message", receive);
    process.once("disconnect", disconnect);
    process.send!({ type: "work-deliverable-settled", ...identity, result }, (error) => {
      if (error) {
        finish({
          synced: false,
          reason: "Could not send deliverable settlement to Desktop host.",
        });
      }
    });
    return Effect.sync(cleanup);
  }).pipe(
    Effect.timeoutOption(timeout),
    Effect.map((option) =>
      option._tag === "Some"
        ? option.value
        : {
            synced: false,
            reason: "Desktop host timed out acknowledging deliverable settlement.",
          },
    ),
  );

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
      : (yield* hasStarterSkill("work-slides"))
        ? { kind: "slides" as const }
        : (yield* hasStarterSkill("work-spreadsheet"))
          ? { kind: "spreadsheet" as const }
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
  if (runtime.kind === "slides") {
    return {
      artifactId: identity.artifactId,
      formats: ["pptx"] as const,
      context: {
        key: "work_slides_output" as const,
        text: `When asked to create or revise a presentation, write the finished PowerPoint deck to ${NodePath.join(outputRoot, filenames.pptx)} or call work_deliverable_save on your workspace .pptx file. Preserve earlier copies.`,
      },
    };
  }
  if (runtime.kind === "spreadsheet") {
    return {
      artifactId: identity.artifactId,
      formats: ["xlsx"] as const,
      context: {
        key: "work_spreadsheet_output" as const,
        text: `When asked to create or revise a spreadsheet, write the finished Excel workbook to ${NodePath.join(outputRoot, filenames.xlsx)} or call work_deliverable_save on your workspace .xlsx file. Preserve earlier copies.`,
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
  const maxBytes = maxBytesForWorkDeliverableFormat(format);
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

const readValidWorkDeliverable = Effect.fn("Work.readValidDeliverable")(function* (
  workspace: string,
  artifactId: string,
  format: WorkDeliverableFormat,
) {
  if (!isSettledWorkDeliverableFormat(format)) return undefined;
  const bytes = yield* Effect.tryPromise({
    try: () => readOutput(workspace, artifactId, format),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (bytes === undefined) return undefined;
  if (format === "docx") return (yield* validateWorkDocx(bytes)) ? bytes : undefined;
  if (format === "pptx" || format === "xlsx") {
    return (yield* validateOpenXmlArchive(bytes, format)).valid ? bytes : undefined;
  }
  // Desktop validates design markup on the same pinned snapshot it renders and places.
  return bytes;
});

export const selectWorkDeliverable = Effect.fn("Work.selectDeliverable")(function* (
  workspace: string,
  output: { readonly artifactId: string; readonly formats: readonly WorkDeliverableFormat[] },
) {
  const formats = yield* Effect.filter(output.formats, (format) =>
    readValidWorkDeliverable(workspace, output.artifactId, format).pipe(Effect.map(Boolean)),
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
  if (!privateChannelAvailable() || !isSettledWorkDeliverableFormat(format)) return;
  const bytes = yield* readValidWorkDeliverable(workspace, identity.artifactId, format);
  if (bytes === undefined) return;
  const sent = yield* send({
    type: "work-deliverable-settled",
    ...identity,
    result: { path: filenames[format], format, preview: null },
  }).pipe(Effect.timeoutOption("3 seconds"));
  if (sent._tag !== "Some" || !sent.value) return;
  markArtifactSettled(identity.artifactId);
  return {
    relativePath: filenames[format],
    artifactTitle: yield* extractDocumentTitleFromBytes(filenames[format], bytes),
  };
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
  readonly artifactTitle?: string | undefined;
  readonly artifactId: string;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
  readonly absolutePath: string;
  readonly sizeBytes: number;
  readonly settled: boolean;
  readonly hostSynced: boolean;
  readonly hostSyncReason?: string;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}

interface RecordedRunDeliverable {
  readonly artifactId: string;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
  readonly hostSynced: boolean;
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
  const ext = NodePath.extname(relativePath.normalize("NFC")).toLowerCase().replace(/^\./, "");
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

const OOXML_CONTENT_TYPES_NS = "http://schemas.openxmlformats.org/package/2006/content-types";
const OOXML_RELS_NS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OOXML_OFFICE_DOCUMENT_REL_TYPE =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const OOXML_PPTX_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";
const OOXML_XLSX_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const PPTX_MAIN_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.presentation.main+xml";
const XLSX_MAIN_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml";
const PPTX_PRINTER_SETTINGS_ENTRY_PATTERN = /^ppt\/printerSettings\/printerSettings\d+\.bin$/u;
const XLSX_PRINTER_SETTINGS_ENTRY_PATTERN = /^xl\/printerSettings\/printerSettings\d+\.bin$/u;
const PPTX_PRINTER_SETTINGS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.presentationml.printerSettings";
const XLSX_PRINTER_SETTINGS_CONTENT_TYPE =
  "application/vnd.openxmlformats-officedocument.spreadsheetml.printerSettings";
const DISALLOWED_OOXML_ENTRY_PATTERN =
  /(?:^|\/)(?:vbaProject[^/]*|vbaData[^/]*|activeX|embeddings|macrosheets|dialogsheets|externalLinks|connections[^/]*|queryTables|webPublishItems|webPublishObjects|oleObject[^/]*)(?:\/|$|\.)/iu;
const DISALLOWED_OOXML_CONTENT_TYPE_PATTERN =
  /(?:macroEnabled|vbaProject|vbaData|activeX|oleObject|externalLink|queryTable|webPublishItem|webPublishObject|[./]connections(?:\+|$))/iu;
const DISALLOWED_OOXML_REL_TYPE_PATTERN =
  /(?:vbaProject|oleObject|control|attachedTemplate|externalLink|externalLinkPath|connections|queryTable|webPublishItem|webPublishObject|frame|subDocument)/iu;
const DISALLOWED_OOXML_ELEMENTS = new Set([
  "oleObj",
  "oleObject",
  "oleLink",
  "control",
  "controls",
  "externalReferences",
  "externalReference",
  "externalLink",
  "externalBook",
  "ddeLink",
  "altChunk",
  "connections",
  "connection",
  "dbPr",
  "olapPr",
  "webPr",
  "textPr",
  "queryTable",
  "queryTableParts",
  "queryTablePart",
  "queryTableRefresh",
  "queryTableFields",
  "queryTableField",
  "webPublishItems",
  "webPublishItem",
  "webPublishObjects",
  "webPublishObject",
]);

function isAllowedPrinterSettingsPart(name: string, kind: "pptx" | "xlsx"): boolean {
  return kind === "pptx"
    ? PPTX_PRINTER_SETTINGS_ENTRY_PATTERN.test(name)
    : XLSX_PRINTER_SETTINGS_ENTRY_PATTERN.test(name);
}

function expectedPrinterSettingsContentType(kind: "pptx" | "xlsx"): string {
  return kind === "pptx" ? PPTX_PRINTER_SETTINGS_CONTENT_TYPE : XLSX_PRINTER_SETTINGS_CONTENT_TYPE;
}

interface OpenXmlContentTypes {
  defaultBinContentType: string | undefined;
  readonly overrideContentTypes: Map<string, string>;
}

function isSafeStagedFileName(name: string): boolean {
  return (
    name.length > 0 &&
    name === name.normalize("NFC") &&
    !name.startsWith(".") &&
    !name.startsWith("~$") &&
    utf8ByteLength(name) <= 200 &&
    !/[\u0000-\u001f\u007f/\\:]/u.test(name)
  );
}

function resolveStagedDeliverableFileName(
  relativePath: string,
  format: SettledWorkDeliverableFormat,
): string {
  // Normalize Unicode basename to NFC before checking UTF-8 byte limits and extension rules
  // so macOS NFD-decomposed names match Desktop's NFC settlement contract.
  const normalizedBase = NodePath.basename(relativePath).normalize("NFC");
  if (isSafeStagedFileName(normalizedBase) && normalizedBase.toLowerCase().endsWith(`.${format}`)) {
    return normalizedBase;
  }
  if (format === "html" && /\.htm$/iu.test(normalizedBase) && normalizedBase.length > 4) {
    const htmlCandidate = `${normalizedBase.slice(0, -4)}.html`;
    if (isSafeStagedFileName(htmlCandidate)) {
      return htmlCandidate;
    }
  }
  return filenames[format];
}

function isUnsafeZipEntryPath(name: string): boolean {
  if (
    name.length === 0 ||
    name.startsWith("/") ||
    name.includes("\\") ||
    name.includes("\0") ||
    /[\u0000-\u001f\u007f]/u.test(name) ||
    /^[a-zA-Z]:/u.test(name)
  ) {
    return true;
  }
  const withoutTrailingSlash = name.endsWith("/") ? name.slice(0, -1) : name;
  if (withoutTrailingSlash.length === 0) return true;
  const segments = withoutTrailingSlash.split("/");
  return segments.some((segment) => segment.length === 0 || segment === "." || segment === "..");
}

function isUnixSymlinkZipEntry(entry: {
  readonly versionMadeBy: number;
  readonly externalFileAttributes: number;
}): boolean {
  const hostOs = entry.versionMadeBy >>> 8;
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return hostOs === 3 && unixMode === 0o120000;
}

function relsOwnerDirectory(relsEntryName: string): string {
  if (relsEntryName.toLowerCase() === "_rels/.rels") return "";
  const match = /^(.*)\/_rels\/[^/]+\.rels$/iu.exec(relsEntryName);
  if (match?.[1] !== undefined) return match[1];
  const dir = NodePath.posix.dirname(relsEntryName);
  return dir === "." ? "" : dir;
}

function resolveSafeInternalRelsTarget(relsEntryName: string, target: string): string | undefined {
  if (
    target.length === 0 ||
    /[:\\%?#\u0000-\u001f\u007f]/u.test(target) ||
    target.startsWith("//")
  ) {
    return undefined;
  }
  const baseDir = relsOwnerDirectory(relsEntryName);
  const combined = target.startsWith("/")
    ? target.slice(1)
    : baseDir.length > 0
      ? `${baseDir}/${target}`
      : target;
  const normalized = NodePath.posix.normalize(combined);
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../") ||
    normalized.startsWith("/")
  ) {
    return undefined;
  }
  return normalized;
}

function validateXmlWellFormed(bytes: Buffer, requireRootLocal?: string): string | undefined {
  let rootLocal: string | undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) {
      return "XML contains NUL bytes.";
    }
    if (/<!(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
      return "XML DTD and entity declarations are not allowed.";
    }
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

function checkZipExtraFieldNoNul(extra: Buffer): string | undefined {
  let pos = 0;
  const end = extra.length;
  while (pos + 4 <= end) {
    const headerId = extra.readUInt16LE(pos);
    const dataLen = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataLen > end) {
      return "Malformed ZIP extra field length.";
    }
    if (headerId === 0x7075) {
      if (dataLen < 5) {
        return "Malformed Info-ZIP Unicode Path extra field.";
      }
      const unicodeName = extra.subarray(pos + 5, pos + dataLen);
      if (unicodeName.includes(0) || unicodeName.includes(0x5c)) {
        return "Unsafe characters in Info-ZIP Unicode Path extra field.";
      }
    }
    pos += dataLen;
  }
  return undefined;
}

function decodeZipRawFileName(rawName: Buffer, flags: number): string | undefined {
  if (rawName.includes(0) || rawName.includes(0x5c)) {
    return undefined;
  }
  if ((flags & 0x800) !== 0) {
    try {
      return new TextDecoder("utf-8", { fatal: true }).decode(rawName);
    } catch {
      return undefined;
    }
  }
  return Yauzl.getFileNameLowLevel(0, rawName, [], true);
}

function inspectRawZipEntryHeader(
  bytes: Buffer,
  entry: Yauzl.Entry,
):
  | { readonly ok: true; readonly payloadOffset: number }
  | { readonly ok: false; readonly reason: string } {
  const name = entry.fileName;
  if ((entry.generalPurposeBitFlag & ZIP_DISALLOWED_FLAG_BITS) !== 0) {
    return {
      ok: false,
      reason: `Encrypted or patched archive entry is not permitted: ${name}`,
    };
  }
  if (entry.compressionMethod !== 0 && entry.compressionMethod !== 8) {
    return {
      ok: false,
      reason: `Unsupported archive compression method (${entry.compressionMethod}) for ${name}.`,
    };
  }
  if (
    !Number.isSafeInteger(entry.relativeOffsetOfLocalHeader) ||
    entry.relativeOffsetOfLocalHeader < 0 ||
    !Number.isSafeInteger(entry.compressedSize) ||
    entry.compressedSize < 0 ||
    !Number.isSafeInteger(entry.uncompressedSize) ||
    entry.uncompressedSize < 0
  ) {
    return {
      ok: false,
      reason: `Invalid archive entry size or header offset metadata for ${name}.`,
    };
  }
  const centralName = decodeZipRawFileName(entry.fileNameRaw, entry.generalPurposeBitFlag);
  if (centralName === undefined || centralName !== name) {
    return {
      ok: false,
      reason: `Archive central directory filename mismatch or unsafe bytes for ${name}.`,
    };
  }
  const centralExtraError = checkZipExtraFieldNoNul(entry.extraFieldRaw);
  if (centralExtraError !== undefined) {
    return {
      ok: false,
      reason: `Invalid central directory extra field for ${name}: ${centralExtraError}`,
    };
  }
  const offset = entry.relativeOffsetOfLocalHeader;
  if (offset + 30 > bytes.length) {
    return { ok: false, reason: `Truncated local file header for ${name}.` };
  }
  const signature = bytes.readUInt32LE(offset);
  if (signature !== ZIP_LOCAL_FILE_HEADER_SIGNATURE) {
    return { ok: false, reason: `Invalid local file header signature for ${name}.` };
  }
  const localFlags = bytes.readUInt16LE(offset + 6);
  if ((localFlags & ZIP_DISALLOWED_FLAG_BITS) !== 0) {
    return {
      ok: false,
      reason: `Encrypted or patched local file header is not permitted: ${name}`,
    };
  }
  const localMethod = bytes.readUInt16LE(offset + 8);
  if (localMethod !== entry.compressionMethod) {
    return {
      ok: false,
      reason: `Local file header compression method (${localMethod}) does not match central directory (${entry.compressionMethod}) for ${name}.`,
    };
  }
  const localFileNameLength = bytes.readUInt16LE(offset + 26);
  const localExtraFieldLength = bytes.readUInt16LE(offset + 28);
  const fileNameStart = offset + 30;
  const extraStart = fileNameStart + localFileNameLength;
  const payloadOffset = extraStart + localExtraFieldLength;
  if (payloadOffset > bytes.length || payloadOffset + entry.compressedSize > bytes.length) {
    return { ok: false, reason: `Archive entry payload overflows archive bounds for ${name}.` };
  }
  const rawLocalName = bytes.subarray(fileNameStart, extraStart);
  const decodedLocalName = decodeZipRawFileName(rawLocalName, localFlags);
  if (decodedLocalName === undefined || decodedLocalName !== name) {
    return {
      ok: false,
      reason: `Local file header filename mismatch or unsafe bytes for ${name}.`,
    };
  }
  const localExtra = bytes.subarray(extraStart, payloadOffset);
  const localExtraError = checkZipExtraFieldNoNul(localExtra);
  if (localExtraError !== undefined) {
    return {
      ok: false,
      reason: `Invalid local file header extra field for ${name}: ${localExtraError}`,
    };
  }
  return { ok: true, payloadOffset };
}

async function readBoundedZipEntryPayload(
  bytes: Buffer,
  entry: Yauzl.Entry,
  payloadOffset: number,
  maxBytes: number,
  collect: boolean,
): Promise<{
  readonly bytes: Buffer | undefined;
  readonly entryBytes: number;
  readonly crc: number;
}> {
  const name = entry.fileName;
  if (maxBytes < 0 || entry.uncompressedSize > maxBytes) {
    throw new Error(`Expanded archive entry ${name} exceeds uncompressed safety limit.`);
  }
  const compressedSlice = bytes.subarray(payloadOffset, payloadOffset + entry.compressedSize);
  if (compressedSlice.length !== entry.compressedSize) {
    throw new Error(`Archive entry ${name} compressed payload is truncated.`);
  }
  if (entry.compressionMethod === 0) {
    if (entry.compressedSize !== entry.uncompressedSize) {
      throw new Error(
        `Stored archive entry ${name} has mismatched compressed and uncompressed sizes.`,
      );
    }
    const crc = NodeZlib.crc32(compressedSlice);
    return {
      bytes: collect ? compressedSlice : undefined,
      entryBytes: compressedSlice.length,
      crc,
    };
  }

  return await new Promise((resolve, reject) => {
    const inflater = NodeZlib.createInflateRaw({ chunkSize: WORK_OFFICE_CHUNK_BYTES });
    const chunks: Buffer[] = [];
    let entryBytes = 0;
    let crc = 0;
    let settled = false;

    const fail = (error: Error) => {
      if (settled) return;
      settled = true;
      inflater.destroy();
      reject(error);
    };

    inflater.on("data", (rawChunk: Buffer | Uint8Array | string) => {
      if (settled) return;
      const chunk = Buffer.isBuffer(rawChunk) ? rawChunk : Buffer.from(rawChunk);
      entryBytes += chunk.length;
      if (entryBytes > maxBytes || entryBytes > entry.uncompressedSize) {
        fail(new Error(`Expanded archive entry ${name} exceeds uncompressed safety limit.`));
        return;
      }
      crc = NodeZlib.crc32(chunk, crc);
      if (collect) {
        chunks.push(chunk);
      }
    });

    inflater.on("error", (cause) => {
      fail(
        cause instanceof Error && cause.message
          ? cause
          : new Error(`Could not decompress archive entry ${name}.`),
      );
    });

    inflater.on("end", () => {
      if (settled) return;
      if (inflater.bytesWritten !== entry.compressedSize) {
        fail(
          new Error(
            `Archive entry ${name} did not consume its entire compressed payload (${inflater.bytesWritten} of ${entry.compressedSize} bytes consumed).`,
          ),
        );
        return;
      }
      if (entryBytes !== entry.uncompressedSize) {
        fail(new Error(`Archive entry ${name} decompressed size mismatch.`));
        return;
      }
      settled = true;
      resolve({
        bytes: collect ? Buffer.concat(chunks, entryBytes) : undefined,
        entryBytes,
        crc,
      });
    });

    void (async () => {
      try {
        for (
          let offset = 0;
          offset < compressedSlice.length && !settled && !inflater.destroyed;
          offset += WORK_OFFICE_CHUNK_BYTES
        ) {
          const slice = compressedSlice.subarray(
            offset,
            Math.min(compressedSlice.length, offset + WORK_OFFICE_CHUNK_BYTES),
          );
          if (!inflater.write(slice)) {
            await new Promise<void>((resumeWrite) => {
              const done = () => {
                inflater.off("drain", done);
                inflater.off("close", done);
                inflater.off("end", done);
                inflater.off("error", done);
                resumeWrite();
              };
              inflater.once("drain", done);
              inflater.once("close", done);
              inflater.once("end", done);
              inflater.once("error", done);
            });
          }
        }
        if (!settled && !inflater.destroyed) {
          inflater.end();
        }
      } catch (cause) {
        fail(
          cause instanceof Error && cause.message
            ? cause
            : new Error(`Could not read archive entry ${name}.`),
        );
      }
    })();
  });
}

function validateOpenXmlPart(
  name: string,
  bytes: Buffer,
  kind: "pptx" | "xlsx",
  contentTypes: OpenXmlContentTypes,
): string | undefined {
  let rootLocal: string | undefined;
  let rootUri: string | undefined;
  let hasMainContentType = false;
  const rootOfficeDocTargets: string[] = [];
  const mainPartName = kind === "pptx" ? "ppt/presentation.xml" : "xl/workbook.xml";
  const expectedMainContentType = kind === "pptx" ? PPTX_MAIN_CONTENT_TYPE : XLSX_MAIN_CONTENT_TYPE;
  const expectedPrinterContentType = expectedPrinterSettingsContentType(kind);
  const isRels = name.toLowerCase().endsWith(".rels");
  const isRootRels = name === "_rels/.rels";
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) {
      return "XML contains NUL bytes.";
    }
    if (/<!(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
      return "XML DTD and entity declarations are not allowed.";
    }
    const parser = new SaxesParser({ xmlns: true });
    let depth = 0;
    parser.on("doctype", () => {
      throw new Error("XML DTD declarations are not allowed.");
    });
    parser.on("opentag", (tag) => {
      depth += 1;
      if (rootLocal === undefined) {
        rootLocal = tag.local;
        rootUri = tag.uri;
      }
      if (name === "[Content_Types].xml") {
        if (depth === 1) {
          if (tag.uri !== OOXML_CONTENT_TYPES_NS || tag.local !== "Types") {
            throw new Error(
              `Expected root element <Types> in ${OOXML_CONTENT_TYPES_NS}, found <${tag.local}> in ${tag.uri || "no namespace"}.`,
            );
          }
          return;
        }
        if (depth > 2) {
          throw new Error(`Unexpected nested element <${tag.local}> inside [Content_Types].xml.`);
        }
        if (
          tag.uri !== OOXML_CONTENT_TYPES_NS ||
          (tag.local !== "Override" && tag.local !== "Default")
        ) {
          throw new Error(
            `Unexpected element <${tag.local}> in namespace ${tag.uri || "none"} inside [Content_Types].xml.`,
          );
        }
        const contentType = (tag.attributes["ContentType"]?.value ?? "").trim();
        if (contentType.length === 0) {
          throw new Error("Content type declaration is missing ContentType.");
        }
        if (DISALLOWED_OOXML_CONTENT_TYPE_PATTERN.test(contentType)) {
          throw new Error(`Disallowed OOXML content type: ${contentType}`);
        }
        if (tag.local === "Default") {
          const extension = (tag.attributes["Extension"]?.value ?? "").trim().toLowerCase();
          if (extension === "bin") {
            if (contentType !== expectedPrinterContentType) {
              throw new Error(`Disallowed default content type for .bin extension: ${contentType}`);
            }
            contentTypes.defaultBinContentType = contentType;
          }
        } else {
          const partName = (tag.attributes["PartName"]?.value ?? "").trim();
          if (partName.toLowerCase().endsWith(".bin")) {
            if (
              !partName.startsWith("/") ||
              !isAllowedPrinterSettingsPart(partName.slice(1), kind) ||
              contentType !== expectedPrinterContentType
            ) {
              throw new Error(
                `Disallowed .bin override content type declaration for ${partName || "<empty>"}.`,
              );
            }
            contentTypes.overrideContentTypes.set(partName.slice(1), contentType);
          }
          if (partName === `/${mainPartName}` && contentType === expectedMainContentType) {
            hasMainContentType = true;
          }
        }
        return;
      }
      if (isRels) {
        if (depth === 1 && (tag.uri !== OOXML_RELS_NS || tag.local !== "Relationships")) {
          throw new Error(`Invalid relationships root element <${tag.local}>.`);
        }
        if (depth === 2) {
          if (tag.uri !== OOXML_RELS_NS || tag.local !== "Relationship") {
            throw new Error(`Unexpected element <${tag.local}> inside relationships part.`);
          }
          const targetMode = tag.attributes["TargetMode"]?.value ?? "Internal";
          if (targetMode !== "Internal") {
            throw new Error(`External relationship TargetMode is not allowed (${targetMode}).`);
          }
          const target = tag.attributes["Target"]?.value ?? "";
          const resolvedTarget = resolveSafeInternalRelsTarget(name, target);
          if (resolvedTarget === undefined) {
            throw new Error(`Disallowed external or unsafe relationship target: ${target}`);
          }
          if (DISALLOWED_OOXML_ENTRY_PATTERN.test(resolvedTarget)) {
            throw new Error(`Disallowed relationship target part: ${target}`);
          }
          if (
            /\.bin$/iu.test(resolvedTarget) &&
            !isAllowedPrinterSettingsPart(resolvedTarget, kind)
          ) {
            throw new Error(`Disallowed binary relationship target: ${target}`);
          }
          const relType = (tag.attributes["Type"]?.value ?? "").trim();
          if (relType.length === 0) {
            throw new Error("Relationship is missing Type attribute.");
          }
          if (DISALLOWED_OOXML_REL_TYPE_PATTERN.test(relType)) {
            throw new Error(`Disallowed relationship type: ${relType}`);
          }
          if (isRootRels && relType === OOXML_OFFICE_DOCUMENT_REL_TYPE) {
            rootOfficeDocTargets.push(resolvedTarget);
          }
        }
        if (depth > 2) {
          throw new Error(`Unexpected nested element <${tag.local}> inside relationships part.`);
        }
        return;
      }
      if (DISALLOWED_OOXML_ELEMENTS.has(tag.local)) {
        throw new Error(`Disallowed embedded or external XML element <${tag.local}>.`);
      }
      if (
        tag.local === "cacheSource" &&
        (tag.attributes["type"]?.value === "external" ||
          tag.attributes["connectionId"] !== undefined)
      ) {
        throw new Error("Disallowed external pivot cache data source <cacheSource>.");
      }
    });
    parser.on("closetag", () => {
      depth -= 1;
    });
    parser.write(text).close();
  } catch (error) {
    return error instanceof Error ? error.message : "Malformed XML.";
  }
  if (name === "[Content_Types].xml" && !hasMainContentType) {
    return `Missing main part content type override for /${mainPartName}.`;
  }
  if (isRootRels) {
    if (rootOfficeDocTargets.length !== 1 || rootOfficeDocTargets[0] !== mainPartName) {
      return `Package relationships _rels/.rels must declare exactly one officeDocument relationship targeting ${mainPartName}.`;
    }
  }
  const expectedRoot =
    name === "[Content_Types].xml"
      ? { local: "Types", uri: OOXML_CONTENT_TYPES_NS }
      : isRels
        ? { local: "Relationships", uri: OOXML_RELS_NS }
        : kind === "pptx" && name === "ppt/presentation.xml"
          ? { local: "presentation", uri: OOXML_PPTX_NS }
          : kind === "xlsx" && name === "xl/workbook.xml"
            ? { local: "workbook", uri: OOXML_XLSX_NS }
            : kind === "pptx" && /^ppt\/slides\/slide\d+\.xml$/u.test(name)
              ? { local: "sld", uri: undefined }
              : kind === "xlsx" && /^xl\/worksheets\/sheet\d+\.xml$/u.test(name)
                ? { local: "worksheet", uri: undefined }
                : undefined;
  if (
    expectedRoot !== undefined &&
    (rootLocal !== expectedRoot.local ||
      (expectedRoot.uri !== undefined && rootUri !== expectedRoot.uri))
  ) {
    return `Expected root element <${expectedRoot.local}>${expectedRoot.uri ? ` in ${expectedRoot.uri}` : ""}, found <${rootLocal ?? "none"}>${rootUri ? ` in ${rootUri}` : ""}.`;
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
      const printerSettingsEntries: string[] = [];
      const contentTypes: OpenXmlContentTypes = {
        defaultBinContentType: undefined,
        overrideContentTypes: new Map(),
      };
      let entryCount = 0;
      let totalDeclaredBytes = 0;
      let totalActualBytes = 0;
      let hasContentTypes = false;
      let hasRootRels = false;
      let hasMainPart = false;
      let contentPartCount = 0;
      const mainPartName = kind === "pptx" ? "ppt/presentation.xml" : "xl/workbook.xml";
      const contentPartPattern =
        kind === "pptx" ? /^ppt\/slides\/slide\d+\.xml$/u : /^xl\/worksheets\/sheet\d+\.xml$/u;

      for (let entry = yield* archive.next; entry !== null; entry = yield* archive.next) {
        entryCount += 1;
        if (entryCount > WORK_OFFICE_MAX_ZIP_ENTRIES) {
          findings.push({
            severity: "error",
            message: `Archive exceeds the ${WORK_OFFICE_MAX_ZIP_ENTRIES} entry limit.`,
          });
          return false;
        }
        const name = entry.fileName;
        if (isUnsafeZipEntryPath(name)) {
          findings.push({ severity: "error", message: `Unsafe archive entry path: ${name}` });
          return false;
        }
        if (isUnixSymlinkZipEntry(entry)) {
          findings.push({
            severity: "error",
            message: `Symbolic link archive entry is not permitted: ${name}`,
          });
          return false;
        }
        const lowerName = name.toLowerCase();
        if (names.has(lowerName)) {
          findings.push({ severity: "error", message: `Duplicate archive entry: ${name}` });
          return false;
        }
        names.add(lowerName);
        const inspectedHeader = inspectRawZipEntryHeader(bytes, entry);
        if (!inspectedHeader.ok) {
          findings.push({ severity: "error", message: inspectedHeader.reason });
          return false;
        }
        if (name.endsWith("/") && (entry.compressedSize !== 0 || entry.uncompressedSize !== 0)) {
          findings.push({
            severity: "error",
            message: `Directory archive entry must not contain file data: ${name}`,
          });
          return false;
        }
        if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
          findings.push({
            severity: "error",
            message: `Stored archive entry ${name} has mismatched compressed and uncompressed sizes.`,
          });
          return false;
        }
        if (DISALLOWED_OOXML_ENTRY_PATTERN.test(name)) {
          findings.push({
            severity: "error",
            message: `Disallowed embedded, external, or macro archive entry: ${name}`,
          });
          return false;
        }
        const isBinEntry = lowerName.endsWith(".bin");
        const isPrinterSettings = isBinEntry && isAllowedPrinterSettingsPart(name, kind);
        if (isBinEntry && !isPrinterSettings) {
          findings.push({
            severity: "error",
            message: `Disallowed binary archive entry: ${name}`,
          });
          return false;
        }
        if (isPrinterSettings) {
          printerSettingsEntries.push(name);
        }
        if (name === "[Content_Types].xml") hasContentTypes = true;
        if (name === "_rels/.rels") hasRootRels = true;
        if (name === mainPartName) hasMainPart = true;
        if (contentPartPattern.test(name)) contentPartCount += 1;

        const isXmlOrRels = lowerName.endsWith(".xml") || lowerName.endsWith(".rels");
        const maxEntryBytes = isPrinterSettings
          ? WORK_OFFICE_MAX_PRINTER_SETTINGS_BYTES
          : isXmlOrRels
            ? WORK_OFFICE_MAX_XML_PART_BYTES
            : WORK_OFFICE_MAX_ENTRY_UNCOMPRESSED_BYTES;
        if (entry.uncompressedSize > maxEntryBytes) {
          findings.push({
            severity: "error",
            message: `Archive entry ${name} exceeds ${maxEntryBytes} bytes.`,
          });
          return false;
        }
        totalDeclaredBytes += entry.uncompressedSize;
        if (totalDeclaredBytes > WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES) {
          findings.push({
            severity: "error",
            message: `Expanded archive content exceeds ${WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES} byte safety limit.`,
          });
          return false;
        }

        const remainingTotalBytes = WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES - totalActualBytes;
        const allowedEntryBytes = Math.min(maxEntryBytes, remainingTotalBytes);
        const streamed = yield* Effect.tryPromise({
          try: () =>
            readBoundedZipEntryPayload(
              bytes,
              entry,
              inspectedHeader.payloadOffset,
              allowedEntryBytes,
              isXmlOrRels,
            ),
          catch: (cause) =>
            makeError(
              cause instanceof Error && cause.message
                ? cause.message
                : `Could not read archive entry ${name}.`,
            ),
        });
        totalActualBytes += streamed.entryBytes;
        if (totalActualBytes > WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES) {
          findings.push({
            severity: "error",
            message: `Expanded archive content exceeds ${WORK_OFFICE_MAX_TOTAL_UNCOMPRESSED_BYTES} byte safety limit.`,
          });
          return false;
        }
        if (streamed.crc !== entry.crc32) {
          findings.push({ severity: "error", message: `CRC32 mismatch on archive entry: ${name}` });
          return false;
        }
        if (isXmlOrRels && streamed.bytes !== undefined) {
          const xmlError = validateOpenXmlPart(name, streamed.bytes, kind, contentTypes);
          if (xmlError !== undefined) {
            findings.push({ severity: "error", message: `Invalid XML in ${name}: ${xmlError}` });
            return false;
          }
        }
      }
      if (!hasContentTypes) {
        findings.push({ severity: "error", message: "Missing [Content_Types].xml." });
      }
      if (!hasRootRels) {
        findings.push({
          severity: "error",
          message: "Missing required package relationships _rels/.rels.",
        });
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
      const expectedPrinterContentType = expectedPrinterSettingsContentType(kind);
      for (const printerPart of printerSettingsEntries) {
        const effectiveType =
          contentTypes.overrideContentTypes.get(printerPart) ?? contentTypes.defaultBinContentType;
        if (effectiveType !== expectedPrinterContentType) {
          findings.push({
            severity: "error",
            message: `Printer settings part ${printerPart} must declare content type ${expectedPrinterContentType}.`,
          });
        }
      }
      return findings.every((finding) => finding.severity !== "error");
    }),
  ).pipe(
    Effect.catchTags({
      InvalidOfficeZip: (error) => {
        findings.push({ severity: "error", message: error.message });
        return Effect.succeed(false);
      },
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
      const deckReport = analyseHtmlDeliverableIfDeck(decoded);
      if (deckReport !== undefined) {
        const findings: WorkDeliverableValidationFinding[] = deckReport.issues.map((issue) => ({
          severity: issue.severity,
          message: `[deck-layout/${issue.code}] ${issue.message}`,
        }));
        return {
          valid: findings.every((finding) => finding.severity !== "error"),
          findings,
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
  return yield* withWorkArtifactSettlementGate(
    input.threadId,
    Effect.gen(function* () {
      const checked = yield* validateWorkspaceDeliverable(
        input.workspace,
        input.relativePath,
        input.format,
      );
      if (!checked.ok) {
        return checked;
      }
      if (!checked.result.valid) {
        const firstError =
          checked.result.findings.find((finding) => finding.severity === "error")?.message ??
          checked.result.findings[0]?.message ??
          "Deliverable validation failed.";
        return {
          ok: false as const,
          message: firstError,
          findings: checked.result.findings,
        };
      }
      const artifactId = getOrCreateWorkArtifactId(input.threadId, checked.result.relativePath);
      const format = checked.result.format;
      let hostSynced = false;
      let hostSyncReason: string | undefined;

      if (!isSettledWorkDeliverableFormat(format)) {
        hostSyncReason = `Desktop host deliverable sync supports docx, pptx, xlsx, html, and svg; validated ${format} locally in workspace.`;
      } else if (!privateChannelAvailable()) {
        hostSyncReason = "Desktop host IPC channel is not connected.";
      } else {
        const outputRoot = NodePath.join(checked.canonicalRoot, folderName(artifactId));
        const stagedFileName = resolveStagedDeliverableFileName(
          checked.result.relativePath,
          format,
        );
        const stagedPath = NodePath.join(outputRoot, stagedFileName);
        const cleanupStaging = () =>
          NodeFSP.rm(outputRoot, { recursive: true, force: true }).catch(() => undefined);
        const platform = yield* HostProcess.Platform;

        const staged = yield* Effect.tryPromise({
          try: async () => {
            await NodeFSP.rm(outputRoot, { recursive: true, force: true }).catch(() => undefined);
            await NodeFSP.mkdir(outputRoot, { mode: 0o700 });
            const dirStat = await NodeFSP.lstat(outputRoot);
            if (
              !dirStat.isDirectory() ||
              dirStat.isSymbolicLink() ||
              (await NodeFSP.realpath(outputRoot)) !== outputRoot ||
              (platform !== "win32" && (dirStat.mode & 0o077) !== 0)
            ) {
              throw new Error("Staging directory failed privacy verification.");
            }
            const handle = await NodeFSP.open(
              stagedPath,
              NodeFS.constants.O_WRONLY |
                NodeFS.constants.O_CREAT |
                NodeFS.constants.O_EXCL |
                NodeFS.constants.O_NOFOLLOW,
              0o600,
            );
            try {
              await handle.writeFile(checked.bytes);
            } finally {
              await handle.close();
            }
            const fileStat = await NodeFSP.lstat(stagedPath);
            const realStagedPath = await NodeFSP.realpath(stagedPath);
            if (
              !fileStat.isFile() ||
              fileStat.isSymbolicLink() ||
              (realStagedPath !== stagedPath &&
                (NodePath.dirname(realStagedPath) !== outputRoot ||
                  NodePath.basename(realStagedPath).normalize("NFC") !== stagedFileName))
            ) {
              throw new Error("Staged deliverable failed path verification.");
            }
          },
          catch: () => undefined,
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );

        if (!staged) {
          yield* Effect.promise(cleanupStaging);
          hostSyncReason = "Could not stage deliverable in private workspace output directory.";
        } else {
          const identity: WorkIdentity = {
            threadId: input.threadId,
            runId: input.runId ?? ("work-mcp" as RunId),
            artifactId,
          };
          const pinResult = yield* pinWithResult(identity, outputRoot, "5 seconds");
          if (!pinResult.accepted) {
            yield* Effect.promise(cleanupStaging);
            hostSyncReason = pinResult.reason ?? "Desktop host rejected deliverable pin.";
          } else {
            const ackResult = yield* settleWithAck(
              identity,
              { path: stagedFileName, format, preview: null },
              "15 seconds",
            );
            if (ackResult.synced) {
              hostSynced = true;
              markArtifactSettled(artifactId);
            } else {
              yield* Effect.promise(cleanupStaging);
              hostSyncReason =
                ackResult.reason ?? "Desktop host did not confirm deliverable settlement.";
            }
          }
        }
      }

      if (input.runId !== undefined && hostSynced) {
        recordRunWorkDeliverable(input.threadId, input.runId, {
          artifactId,
          format,
          relativePath: checked.result.relativePath,
          hostSynced: true,
        });
      }

      return {
        ok: true as const,
        saved: {
          artifactTitle: hostSynced
            ? ((yield* extractDocumentTitleFromBytes(checked.result.relativePath, checked.bytes)) ??
              humanizeDeliverableBasename(checked.result.relativePath))
            : undefined,
          artifactId,
          format,
          relativePath: checked.result.relativePath,
          absolutePath: checked.result.absolutePath,
          sizeBytes: checked.result.sizeBytes,
          settled: hostSynced,
          hostSynced,
          ...(hostSyncReason === undefined ? {} : { hostSyncReason }),
          findings: checked.result.findings,
        },
      };
    }),
  );
});

/**
 * Safely writes a preview image inside a verified workspace subdirectory (e.g. `.work-previews/<slug>`).
 * Verifies every directory component via lstat + realpath inside canonical `workspaceRoot`, writes to an
 * exclusively created temp file (`O_CREAT | O_EXCL | O_NOFOLLOW`, `0o600`), refuses if the destination
 * path is a symlink (including dangling symlinks), and atomically renames into place.
 */
export async function writeWorkspacePreviewFileSafe(
  workspaceRoot: string,
  previewSubdirRel: string,
  fileName: string,
  bytes: Buffer,
): Promise<{ readonly relativePath: string; readonly absolutePath: string }> {
  const canonicalRoot = await NodeFSP.realpath(NodePath.resolve(workspaceRoot));
  if (
    fileName.length === 0 ||
    fileName === "." ||
    fileName === ".." ||
    fileName.startsWith(".") ||
    fileName.includes("/") ||
    fileName.includes("\\") ||
    fileName.includes("\0")
  ) {
    throw new Error(`Invalid preview filename: ${fileName}`);
  }
  const segments = previewSubdirRel
    .replace(/\\/gu, "/")
    .split("/")
    .filter((segment) => segment.length > 0);
  if (
    segments.length === 0 ||
    segments[0] !== ".work-previews" ||
    segments.some((segment) => segment === "." || segment === ".." || segment.includes("\0"))
  ) {
    throw new Error(`Preview directory must stay under .work-previews: ${previewSubdirRel}`);
  }

  let currentDir = canonicalRoot;
  for (const segment of segments) {
    const nextDir = NodePath.join(currentDir, segment);
    let existing: NodeFS.Stats | undefined;
    try {
      existing = await NodeFSP.lstat(nextDir);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    if (existing === undefined) {
      try {
        await NodeFSP.mkdir(nextDir, { mode: 0o700 });
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== "EEXIST") {
          throw error;
        }
      }
      existing = await NodeFSP.lstat(nextDir);
    }
    if (existing.isSymbolicLink() || !existing.isDirectory()) {
      throw new Error(`Refusing to write previews through non-directory or symlink: ${segment}`);
    }
    const realDir = await NodeFSP.realpath(nextDir);
    if (realDir !== nextDir || !isWithinCanonicalRoot(canonicalRoot, realDir)) {
      throw new Error(`Preview directory resolves outside workspace root: ${previewSubdirRel}`);
    }
    currentDir = nextDir;
  }

  const tmpPath = NodePath.join(
    currentDir,
    `.tmp-preview-${NodeCrypto.randomBytes(12).toString("hex")}`,
  );
  const handle = await NodeFSP.open(
    tmpPath,
    NodeFS.constants.O_WRONLY |
      NodeFS.constants.O_CREAT |
      NodeFS.constants.O_EXCL |
      NodeFS.constants.O_NOFOLLOW,
    0o600,
  );
  try {
    await handle.writeFile(bytes);
  } catch (error) {
    await handle.close().catch(() => undefined);
    await NodeFSP.unlink(tmpPath).catch(() => undefined);
    throw error;
  }
  await handle.close();

  const destPath = NodePath.join(currentDir, fileName);
  try {
    let destStat: NodeFS.Stats | undefined;
    try {
      destStat = await NodeFSP.lstat(destPath);
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") {
        throw error;
      }
    }
    if (destStat !== undefined && (destStat.isSymbolicLink() || !destStat.isFile())) {
      throw new Error(`Refusing to overwrite symlink or non-regular file at ${fileName}`);
    }
    const verifiedDir = await NodeFSP.realpath(currentDir);
    if (verifiedDir !== currentDir || !isWithinCanonicalRoot(canonicalRoot, verifiedDir)) {
      throw new Error(`Preview directory changed outside workspace root: ${previewSubdirRel}`);
    }
    await NodeFSP.rename(tmpPath, destPath);
  } catch (error) {
    await NodeFSP.unlink(tmpPath).catch(() => undefined);
    throw error;
  }

  return {
    relativePath: NodePath.posix.join(...segments, fileName),
    absolutePath: destPath,
  };
}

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

const WORK_ACTIVE_PANEL_MAX_JOURNAL_LINES = 10;
const WORK_ACTIVE_PANEL_MAX_JOURNAL_BYTES = 1_536;

export function formatUserEditSummaryLine(entry: WorkUserEditEntry): string {
  const raw = entry.summary;
  if (typeof raw !== "object" || raw === null || Array.isArray(raw)) {
    return `[#${entry.seq}] ${entry.path}: changed`;
  }
  const summary = raw as Partial<WorkUserEditSummary>;
  switch (summary.kind) {
    case "text": {
      const anchor = summary.anchor ? ` @ ${summary.anchor}` : "";
      const diff = (summary.diff ?? "").trim().replace(/\s+/gu, " ");
      return `[#${entry.seq}] ${entry.path} (text${anchor}): ${diff || "updated"}`;
    }
    case "cells": {
      const sampleText =
        summary.samples && summary.samples.length > 0
          ? ` (${summary.samples
              .slice(0, 3)
              .map((s) => `${s.cell}: ${s.before ?? ""} -> ${s.after ?? ""}`)
              .join("; ")})`
          : "";
      return `[#${entry.seq}] ${entry.path} (cells ${summary.sheet}!${summary.range}, ${summary.count} ${summary.valueKind ?? "value"} edits)${sampleText}`;
    }
    case "format": {
      const props = (summary.properties ?? []).join(", ");
      return `[#${entry.seq}] ${entry.path} (format ${summary.target}): ${props || "updated"}`;
    }
    case "layout": {
      const move =
        summary.from || summary.to ? ` (${summary.from ?? "?"} -> ${summary.to ?? "?"})` : "";
      return `[#${entry.seq}] ${entry.path} (layout ${summary.action} ${summary.target})${move}`;
    }
    case "structure": {
      const detail = summary.detail ? `: ${summary.detail}` : "";
      return `[#${entry.seq}] ${entry.path} (structure ${summary.change})${detail}`;
    }
    case "collapsed":
      return `[#${entry.seq}] ${summary.text ?? `${summary.count} earlier edits to ${entry.path}`}`;
    case "opaque":
      return `[#${entry.seq}] ${entry.path}: ${summary.note ?? "changed, details unavailable"}`;
    default:
      return `[#${entry.seq}] ${entry.path}: changed`;
  }
}

export function formatActivePanelAppContext(
  panel: ActivePanelContext | undefined,
  cwd: string | null,
  options?: {
    readonly pendingUserEdits?: ReadonlyArray<WorkUserEditEntry> | undefined;
    readonly onIncluded?: (seq: number) => void;
  },
): { readonly key: "work_active_panel"; readonly text: string } | undefined {
  const pendingUserEdits = options?.pendingUserEdits ?? [];
  // The cursor describes a contiguous prefix. Reserve space before adding
  // optional tabs so a full panel cannot starve the journal indefinitely.
  const journal: string[] = [];
  if (pendingUserEdits.length > 0) {
    journal.push("Recent manual edits since last turn:");
    for (const entry of pendingUserEdits.slice(0, WORK_ACTIVE_PANEL_MAX_JOURNAL_LINES)) {
      const line = `- ${truncateUtf8Bytes(formatUserEditSummaryLine(entry), 240)}`;
      if (utf8ByteLength([...journal, line].join("\n")) > WORK_ACTIVE_PANEL_MAX_JOURNAL_BYTES)
        break;
      journal.push(line);
      options?.onIncluded?.(entry.seq);
    }
  }
  const panelBudget =
    WORK_APP_CONTEXT_MAX_BYTES - (journal.length ? utf8ByteLength(journal.join("\n")) + 1 : 0);
  const resolvedRoot = cwd ? NodePath.resolve(cwd) : null;
  const canonicalRoot = resolvedRoot === null ? undefined : canonicalRealPath(resolvedRoot);
  const resolvedActive =
    panel?.activeFile === undefined
      ? undefined
      : resolvePanelFileWithinWorkspace(resolvedRoot, canonicalRoot, panel.activeFile.relativePath);
  const seenTabs = new Set<string>(
    resolvedActive === undefined ? [] : [resolvedActive.relativePath],
  );
  const otherFiles: ResolvedPanelFilePath[] = [];
  for (const filePath of panel?.openFilePaths ?? []) {
    const resolvedTab = resolvePanelFileWithinWorkspace(resolvedRoot, canonicalRoot, filePath);
    if (resolvedTab === undefined || seenTabs.has(resolvedTab.relativePath)) continue;
    seenTabs.add(resolvedTab.relativePath);
    otherFiles.push(resolvedTab);
  }
  if (resolvedActive === undefined && otherFiles.length === 0 && pendingUserEdits.length === 0) {
    return undefined;
  }

  const headerParts = [`Right-hand side panel: ${panel?.isOpen ? "open" : "closed"}`];
  if (panel?.windowId) headerParts.push(`window: ${panel.windowId}`);
  if (panel?.panelRevision !== undefined) headerParts.push(`revision: ${panel.panelRevision}`);
  const headerLine = headerParts.join(" | ");
  const lines: string[] = [headerLine];
  if (resolvedActive !== undefined && panel?.activeFile !== undefined) {
    const detailLines: string[] = [];
    if (panel.activeFile.slideIndex !== undefined) {
      detailLines.push(
        panel.activeFile.slideCount !== undefined
          ? `Current slide: ${panel.activeFile.slideIndex} / ${panel.activeFile.slideCount}`
          : `Current slide: ${panel.activeFile.slideIndex}`,
      );
    }
    if (panel.activeFile.pageNumber !== undefined) {
      detailLines.push(`Current page: ${panel.activeFile.pageNumber}`);
    }
    const sheetName = panel.activeFile.sheetName?.trim();
    if (sheetName) {
      detailLines.push(truncateUtf8Bytes(`Current sheet: ${sheetName}`, 300));
    }
    const format = fileExtensionFormat(resolvedActive.relativePath);
    const details = [
      ...(format === undefined ? [] : [`format: ${format}`]),
      ...(resolvedActive.absolutePath === undefined
        ? []
        : [`absolute path: ${resolvedActive.absolutePath}`]),
    ];
    const activeLine = `Active file: ${resolvedActive.relativePath}${details.length > 0 ? ` (${details.join(", ")})` : ""}`;
    const reservedDetailBytes = detailLines.reduce(
      (total, line) => total + utf8ByteLength(line) + 1,
      0,
    );
    const reservedOtherBytes = utf8ByteLength(headerLine) + 1 + reservedDetailBytes;
    const activeLineBudget = Math.max(0, panelBudget - reservedOtherBytes);
    lines.push(truncateUtf8Bytes(activeLine, activeLineBudget));
    for (const detailLine of detailLines) {
      const currentBytes = utf8ByteLength(lines.join("\n"));
      if (currentBytes + 1 + utf8ByteLength(detailLine) <= panelBudget) {
        lines.push(detailLine);
      }
    }
    const rawSelection = panel.selection ?? panel.activeFile.selection;
    const normalizedSelection = rawSelection?.trim().replace(/\s+/gu, " ");
    if (normalizedSelection) {
      const currentBytes = utf8ByteLength(lines.join("\n"));
      const remainingSelectionBytes = panelBudget - currentBytes - 1;
      const selectionCap =
        otherFiles.length > 0 || pendingUserEdits.length > 0
          ? Math.min(remainingSelectionBytes, 1_024)
          : remainingSelectionBytes;
      if (selectionCap > utf8ByteLength("Selection: …")) {
        lines.push(truncateUtf8Bytes(`Selection: ${normalizedSelection}`, selectionCap));
      }
    }
  } else if (panel?.selection) {
    const normalizedSelection = panel.selection.trim().replace(/\s+/gu, " ");
    if (normalizedSelection) {
      lines.push(truncateUtf8Bytes(`Selection: ${normalizedSelection}`, 1_024));
    }
  }
  if (otherFiles.length > 0) {
    const baseBytes = utf8ByteLength(lines.join("\n"));
    const tabsPrefix = "\nOther open file tabs: ";
    const remainingTabBudget = panelBudget - baseBytes - utf8ByteLength(tabsPrefix);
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
      if (baseBytes + 1 + utf8ByteLength(summary) <= panelBudget) {
        lines.push(summary);
      }
    }
  }
  return {
    key: "work_active_panel",
    text: [truncateUtf8Bytes(lines.join("\n"), panelBudget), ...journal].join("\n"),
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
    readonly existingOutputKey?:
      | "work_document_output"
      | "work_design_output"
      | "work_slides_output"
      | "work_spreadsheet_output"
      | undefined;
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
    if (detected.has("pptx") || detected.has("xlsx") || detected.has("docx")) {
      guidanceLines.push(
        "- Office editing workflow (preferred): use the BetterOffice MCP tools (`office_open`, `office_outline`, `office_read`, `office_cells`, `docx_edit`, `xlsx_*`, `pptx_edit`, `office_verify`, `office_export`) to inspect and produce an exported revision, then commit it into the workspace with `work_commit_file` using the file's current `baseSha256` from `work_panel_state` and a unique `requestId`. Direct shell or generic provider file writes bypass the hash-bound write contract and are not atomic or hash-guarded.",
      );
    }
    if (detected.has("pptx")) {
      guidanceLines.push(
        "- Slides (.pptx): author editable PowerPoint text and shapes, preserve any existing slide master or theme, keep every element cleanly within slide bounds, and validate/render slides (`pptx_preview` / `work_office_render_preview`) before finishing. When the deck is open in the live Slides studio, prefer `work_live_edit` (`readSlides` -> `applyEdits` or `proposeChanges`, targeting the user's selected shape) for text, formatting and notes.",
      );
    }
    if (detected.has("xlsx")) {
      guidanceLines.push(
        "- Spreadsheets (.xlsx): use live Excel formulas for derived values (never hardcode computed totals), use native charts and clean number formatting/column widths, and recalculate (`office_verify` / `xlsx_preview`) to confirm zero formula errors (#REF!, #DIV/0!, #VALUE!, #NAME?). When the workbook is open in the live Sheets studio, prefer `work_live_edit` (`readCells` -> `applyEdits` or `proposeChanges`, targeting the user's selected range) over full-file rewrites.",
      );
    }
    if (detected.has("docx")) {
      guidanceLines.push(
        "- Word documents (.docx): use native Word headings, paragraphs, lists, and tables, keep all text editable, and verify structure and pagination (`office_verify` / `office_render`) before committing. When the `.docx` file is already open in the live Docs studio, prefer `work_live_edit` (`readParagraphs`/`findText` -> `validateEdits` -> `applyEdits` or `proposeChanges`) over full-file rewrites.",
      );
    }
    if (detected.has("design")) {
      guidanceLines.push(
        "- Designs (.html / .svg): keep markup editable and self-contained with clean typography, visual hierarchy, and system fonts; avoid external scripts or remote assets unless requested.",
      );
    }
    if (detected.has("pptx") || detected.has("design")) {
      guidanceLines.push(
        "- HTML decks (.html): build 16:9 `.slide` frames with `container-type: size` and an inner `.f-fit` shrink-to-fit wrapper, use fluid `clamp()` sizing on `.s-mega`/`.s-title`/`.s-lede` with no headline line-clamping or clipped funnel/pill labels; HTML decks are automatically layout-QA checked.",
      );
    }
    lines.push("Authoring standards:", ...guidanceLines);
    lines.push(
      "File naming & delivery: when modifying an already-open or existing workspace file, edit that file in place via `work_commit_file` unless asked for a new copy. When creating a new deliverable, choose a short, human-readable filename with spaces matching the topic (for example `Q4 Investor Pitch.pptx`, `Q4 Budget Model.xlsx`, `Product Brief.docx`, or `Q4 Launch Deck.html`) rather than generic names (`Untitled`, `output`, `Deck`, `Document`, `Workbook`) or random IDs (`work_deliverable_save` rejects generic names). Link the saved file by its absolute path in Markdown so it opens cleanly in the right-hand side panel.",
    );

    return {
      key: "work_authoring_runtime" as const,
      text: truncateUtf8Bytes(lines.join("\n"), WORK_APP_CONTEXT_MAX_BYTES),
    };
  },
);
