import {
  type EnvironmentId,
  type MessageId,
  type OrchestratorMcpThreadReadResult,
  type OrchestratorMcpThreadTimelineItem,
  type ProjectId,
  type ThreadId,
  type TurnItemId,
} from "@t3tools/contracts";
import type {
  AtumOrchestratorMcpThreadWaitResult,
  OrchestratorMcpThreadWaitFinalMessage,
} from "@t3tools/shared/atumOrchestratorMcp";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import {
  markdownDestinationHostPath,
  normalizeMarkdownLinkDestination,
} from "@t3tools/shared/markdownLinks";
import type * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as PlatformError from "effect/PlatformError";
import * as Schema from "effect/Schema";

import * as AssetAccess from "../assets/AssetAccess.ts";
import * as AssetSigner from "../assets/AssetSigner.ts";
import { mediaFileRevision, openMediaFile } from "../assets/MediaFile.ts";
import { makeIsServerInternalPath } from "../auth/serverInternalPaths.ts";
import * as ServerConfig from "../config.ts";
import { guestHostImageType, matchesImageSignature } from "../guest/guestAttachments.ts";
import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import { toHostDrivePath } from "../workspace/hostDrivePath.ts";
import * as CompanyMode from "./company/companyMode.ts";
import { isPathInsideCompanyRoot } from "./company/companyProjectGuard.ts";

export const MCP_THREAD_MEDIA_MAX_ITEMS_PER_MESSAGE = 8;
export const MCP_THREAD_MEDIA_MAX_BYTES = 10 * 1024 * 1024;
export const MCP_THREAD_MEDIA_HEADER_BYTES = 16;

export const McpThreadMessageMediaMimeType = Schema.Literals([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);
export type McpThreadMessageMediaMimeType = typeof McpThreadMessageMediaMimeType.Type;

export const McpThreadMessageMediaSchema = Schema.Struct({
  source: Schema.String,
  alt: Schema.optional(Schema.String),
  mimeType: McpThreadMessageMediaMimeType,
  sizeBytes: Schema.Int.check(
    Schema.isGreaterThan(0),
    Schema.isLessThanOrEqualTo(MCP_THREAD_MEDIA_MAX_BYTES),
  ),
  filename: Schema.String,
  relativeUrl: Schema.String,
});
export type McpThreadMessageMedia = typeof McpThreadMessageMediaSchema.Type;

export type McpThreadTimelineItemWithMedia = OrchestratorMcpThreadTimelineItem & {
  readonly media?: ReadonlyArray<McpThreadMessageMedia> | undefined;
};

export type McpThreadWaitFinalMessageWithMedia = OrchestratorMcpThreadWaitFinalMessage & {
  readonly media?: ReadonlyArray<McpThreadMessageMedia> | undefined;
};

export type McpThreadReadResultWithMedia = Omit<OrchestratorMcpThreadReadResult, "items"> & {
  readonly items: ReadonlyArray<McpThreadTimelineItemWithMedia>;
};

export type McpThreadWaitResultWithMedia = Omit<
  AtumOrchestratorMcpThreadWaitResult,
  "interims" | "finalMessage"
> & {
  readonly interims?: ReadonlyArray<McpThreadTimelineItemWithMedia> | undefined;
  readonly finalMessage?: McpThreadWaitFinalMessageWithMedia | null | undefined;
};

let cachedMarkdownPipelinePromise:
  | Promise<typeof import("@t3tools/shared/markdownPipeline") | null>
  | undefined;

const loadMarkdownPipeline = () => {
  cachedMarkdownPipelinePromise ??= import("@t3tools/shared/markdownPipeline").catch(() => null);
  return cachedMarkdownPipelinePromise;
};

const QUICK_IMAGE_HINT_PATTERN = /!\[|<img\b/i;

/**
 * Ultra-fast substring pre-check so text-only assistant turns skip regex, markdown masking,
 * and dynamic pipeline imports with zero allocations.
 */
function hasQuickImageHint(text: string): boolean {
  if (text.length < 4) return false;
  if (text.includes("![")) return true;
  if (text.includes("<img") || text.includes("<IMG")) {
    return QUICK_IMAGE_HINT_PATTERN.test(text);
  }
  return text.includes("<") && QUICK_IMAGE_HINT_PATTERN.test(text);
}

const SUPPORTED_IMAGE_MIME_TYPES = new Set<McpThreadMessageMediaMimeType>([
  "image/png",
  "image/jpeg",
  "image/gif",
  "image/webp",
]);

function narrowSupportedImageMimeType(
  mimeType: string | null,
): McpThreadMessageMediaMimeType | null {
  return mimeType !== null &&
    SUPPORTED_IMAGE_MIME_TYPES.has(mimeType as McpThreadMessageMediaMimeType)
    ? (mimeType as McpThreadMessageMediaMimeType)
    : null;
}

/**
 * Strips control characters, path separators, and bidi overrides so the basename is safe in
 * headers and downstream messaging clients.
 */
function sanitizeMediaFilename(rawName: string): string {
  const cleaned = rawName
    .replace(/[\p{Cc}\\/\u061C\u200E\u200F\u202A-\u202E\u2066-\u2069]/gu, "_")
    .trim();
  const bounded = cleaned.slice(0, splitsSurrogatePair(cleaned, 255) ? 254 : 255);
  return bounded || "image";
}

function decodeHtmlEntities(value: string): string {
  return value.replace(
    /&(?:#x([0-9a-fA-F]+)|#(\d+)|amp|lt|gt|quot|apos|#39);/g,
    (match, hex: string | undefined, dec: string | undefined) => {
      if (hex !== undefined) {
        const code = Number.parseInt(hex, 16);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      if (dec !== undefined) {
        const code = Number.parseInt(dec, 10);
        return Number.isFinite(code) && code > 0 && code <= 0x10ffff
          ? String.fromCodePoint(code)
          : match;
      }
      switch (match) {
        case "&amp;":
          return "&";
        case "&lt;":
          return "<";
        case "&gt;":
          return ">";
        case "&quot;":
          return '"';
        case "&apos;":
        case "&#39;":
          return "'";
        default:
          return match;
      }
    },
  );
}

/**
 * Replaces fenced code blocks and inline code spans with spaces of equal length so metadata
 * scanning ignores code examples (which `chatMarkdownImageSources` already excludes).
 */
function maskMarkdownCode(markdown: string): string {
  const lines = markdown.split(/\r\n|\r|\n/);
  const keptLines: Array<string> = [];
  let fenceChar: string | null = null;
  let fenceLength = 0;

  for (const line of lines) {
    if (fenceChar !== null) {
      const closeMatch = /^ {0,3}(`{3,}|~{3,})[ \t]*$/.exec(line);
      if (
        closeMatch !== null &&
        closeMatch[1]![0] === fenceChar &&
        closeMatch[1]!.length >= fenceLength
      ) {
        fenceChar = null;
        fenceLength = 0;
      }
      keptLines.push("");
      continue;
    }
    const openMatch = /^ {0,3}(`{3,}(?![^`]*`)|~{3,})/.exec(line);
    if (openMatch !== null) {
      fenceChar = openMatch[1]![0]!;
      fenceLength = openMatch[1]!.length;
      keptLines.push("");
      continue;
    }
    keptLines.push(line);
  }

  const withoutFences = keptLines.join("\n");
  // Mask inline code spans (`...`, ``...``, etc.).
  let result = "";
  let index = 0;
  while (index < withoutFences.length) {
    if (withoutFences[index] === "`") {
      let ticks = 1;
      while (withoutFences[index + ticks] === "`") ticks += 1;
      const closeIndex = withoutFences.indexOf("`".repeat(ticks), index + ticks);
      if (closeIndex !== -1) {
        result += " ".repeat(closeIndex + ticks - index);
        index = closeIndex + ticks;
        continue;
      }
    }
    result += withoutFences[index];
    index += 1;
  }
  return result;
}

interface MarkdownImageMetadata {
  readonly rawDestination: string;
  readonly alt?: string;
}

function unescapeMarkdownAlt(rawAlt: string): string {
  return rawAlt.replace(/\\([!"#$%&'()*+,\-./:;<=>?@[\\\]^_`{|}~])/g, "$1");
}

function parseReferenceDefinitions(maskedMarkdown: string): Map<string, string> {
  const definitions = new Map<string, string>();
  const lines = maskedMarkdown.split("\n");
  for (const line of lines) {
    const match = /^ {0,3}\[([^\]]+)\]:[ \t]*(?:<([^>\r\n]+)>|([^\s]+))/.exec(line);
    if (!match) continue;
    const label = match[1]!.trim().replace(/\s+/g, " ").toLowerCase();
    const dest = (match[2] ?? match[3] ?? "").trim();
    if (label && dest && !definitions.has(label)) {
      definitions.set(label, dest);
    }
  }
  return definitions;
}

/**
 * Extracts authored destination + alt text hints from non-code Markdown image embeds and HTML
 * `<img>` tags, keyed by decoded host path. This helper NEVER admits image paths on its own;
 * `chatMarkdownImageSources` remains the sole authoritative parser for which images exist.
 */
function collectMarkdownImageMetadata(
  markdown: string,
  decodeLinkEscapes: (href: string) => string,
): Map<string, Array<MarkdownImageMetadata>> {
  const byHostPath = new Map<string, Array<MarkdownImageMetadata>>();
  const masked = maskMarkdownCode(markdown);
  const definitions = parseReferenceDefinitions(masked);

  const record = (rawDestination: string, rawAlt: string | undefined, fromHtml: boolean) => {
    const normalized = normalizeMarkdownLinkDestination(rawDestination);
    if (!normalized) return;
    const decodedForLookup = fromHtml
      ? decodeHtmlEntities(normalized)
      : decodeLinkEscapes(normalized);
    const hostPath = markdownDestinationHostPath(decodedForLookup);
    if (!hostPath) return;
    const trimmedAlt = rawAlt?.trim();
    const entry: MarkdownImageMetadata = {
      rawDestination: fromHtml ? decodedForLookup : normalized,
      ...(trimmedAlt ? { alt: trimmedAlt } : {}),
    };
    const bucket = byHostPath.get(hostPath);
    if (bucket) bucket.push(entry);
    else byHostPath.set(hostPath, [entry]);
  };

  let index = 0;
  while (index < masked.length) {
    // Escaped `!` or `<`
    if (masked[index] === "\\" && index + 1 < masked.length) {
      index += 2;
      continue;
    }

    // Markdown image: ![alt](...) or ![alt][ref]
    if (masked[index] === "!" && masked[index + 1] === "[") {
      let cursor = index + 2;
      let bracketDepth = 1;
      while (cursor < masked.length && bracketDepth > 0) {
        const ch = masked[cursor];
        if (ch === "\\" && cursor + 1 < masked.length) {
          cursor += 2;
          continue;
        }
        if (ch === "[") bracketDepth += 1;
        else if (ch === "]") bracketDepth -= 1;
        cursor += 1;
      }
      if (bracketDepth === 0) {
        const rawAlt = unescapeMarkdownAlt(masked.slice(index + 2, cursor - 1));
        if (masked[cursor] === "(") {
          let destCursor = cursor + 1;
          while (destCursor < masked.length && /[ \t\r\n]/.test(masked[destCursor]!)) {
            destCursor += 1;
          }
          if (masked[destCursor] === "<") {
            let endAngle = destCursor + 1;
            while (endAngle < masked.length) {
              const ch = masked[endAngle];
              if (ch === "\\" && endAngle + 1 < masked.length) {
                endAngle += 2;
                continue;
              }
              if (ch === ">" || ch === "\n" || ch === "\r") break;
              endAngle += 1;
            }
            if (masked[endAngle] === ">") {
              const rawDest = masked.slice(destCursor + 1, endAngle);
              let closeParen = endAngle + 1;
              while (closeParen < masked.length && masked[closeParen] !== ")") {
                if (masked[closeParen] === "\\" && closeParen + 1 < masked.length) {
                  closeParen += 2;
                  continue;
                }
                closeParen += 1;
              }
              if (masked[closeParen] === ")") {
                record(rawDest, rawAlt, false);
                index = closeParen + 1;
                continue;
              }
            }
          } else {
            let endDest = destCursor;
            let parenDepth = 0;
            while (endDest < masked.length) {
              const ch = masked[endDest]!;
              if (ch === "\\" && endDest + 1 < masked.length) {
                endDest += 2;
                continue;
              }
              if (/[ \t\r\n]/.test(ch)) break;
              if (ch === "(") {
                parenDepth += 1;
              } else if (ch === ")") {
                if (parenDepth === 0) break;
                parenDepth -= 1;
              }
              endDest += 1;
            }
            const rawDest = masked.slice(destCursor, endDest);
            let closeParen = endDest;
            while (closeParen < masked.length && masked[closeParen] !== ")") {
              if (masked[closeParen] === "\\" && closeParen + 1 < masked.length) {
                closeParen += 2;
                continue;
              }
              closeParen += 1;
            }
            if (rawDest.length > 0 && masked[closeParen] === ")") {
              record(rawDest, rawAlt, false);
              index = closeParen + 1;
              continue;
            }
          }
        } else if (masked[cursor] === "[") {
          const closeRef = masked.indexOf("]", cursor + 1);
          if (closeRef !== -1) {
            const refLabel = (masked.slice(cursor + 1, closeRef) || rawAlt)
              .trim()
              .replace(/\s+/g, " ")
              .toLowerCase();
            const defDest = definitions.get(refLabel);
            if (defDest !== undefined) {
              record(defDest, rawAlt, false);
              index = closeRef + 1;
              continue;
            }
          }
        }
      }
    }

    // HTML <img ...>
    if (masked[index] === "<" && /^<img(?=[\s/>])/i.test(masked.slice(index, index + 6))) {
      let tagEnd = index + 4;
      let quote: string | null = null;
      while (tagEnd < masked.length) {
        const ch = masked[tagEnd]!;
        if (quote !== null) {
          if (ch === quote) quote = null;
        } else if (ch === '"' || ch === "'") {
          quote = ch;
        } else if (ch === ">") {
          break;
        }
        tagEnd += 1;
      }
      if (masked[tagEnd] === ">") {
        const attrs = masked.slice(index + 4, tagEnd);
        let src: string | undefined;
        let alt: string | undefined;
        const attrPattern = /\b(src|alt)\s*=\s*(?:"([^"]*)"|'([^']*)'|([^\s"'=<>`]+))/gi;
        for (const match of attrs.matchAll(attrPattern)) {
          const attrName = match[1]!.toLowerCase();
          const attrValue = match[2] ?? match[3] ?? match[4] ?? "";
          if (attrName === "src" && src === undefined) src = attrValue;
          else if (attrName === "alt" && alt === undefined) alt = decodeHtmlEntities(attrValue);
        }
        if (src !== undefined) {
          record(src, alt, true);
        }
        index = tagEnd + 1;
        continue;
      }
    }

    index += 1;
  }

  return byHostPath;
}

/**
 * Extracts validated local image attachments from an assistant message's full untruncated markdown,
 * minting short-lived HMAC-signed `/api/assets/...` URLs via `AssetAccess.issueAssetUrl`.
 *
 * Fail-soft: missing, unreadable, oversized, spoofed, non-image, or rejected entries are skipped
 * silently so MCP read/wait calls never fail.
 */
interface MediaInspectionSharedContext {
  readonly isServerInternalPath: (filePath: string) => Effect.Effect<boolean>;
  readonly cachedCompanyRoot: string | null;
}

export const extractMcpThreadMessageMedia = Effect.fn("McpThreadMedia.extract")(function* (input: {
  readonly markdown: string;
  readonly threadId: ThreadId;
  readonly workspaceRoot?: string;
  readonly rootRealPathCache?: Map<string, string | null>;
  readonly shared?: MediaInspectionSharedContext;
}) {
  if (!hasQuickImageHint(input.markdown)) {
    return [] as ReadonlyArray<McpThreadMessageMedia>;
  }

  const [
    fileSystemOpt,
    pathOpt,
    workspacePathsOpt,
    serverConfigOpt,
    assetSignerOpt,
    companyModeOpt,
  ] = yield* Effect.all([
    Effect.serviceOption(FileSystem.FileSystem),
    Effect.serviceOption(Path.Path),
    Effect.serviceOption(WorkspacePaths.WorkspacePaths),
    Effect.serviceOption(ServerConfig.ServerConfig),
    Effect.serviceOption(AssetSigner.AssetSigner),
    Effect.serviceOption(CompanyMode.CompanyMode),
  ]);
  if (
    Option.isNone(fileSystemOpt) ||
    Option.isNone(pathOpt) ||
    Option.isNone(workspacePathsOpt) ||
    Option.isNone(serverConfigOpt) ||
    Option.isNone(assetSignerOpt)
  ) {
    return [] as ReadonlyArray<McpThreadMessageMedia>;
  }

  const fileSystem = fileSystemOpt.value;
  const path = pathOpt.value;
  const companyMode = Option.getOrUndefined(companyModeOpt);
  const currentContext = yield* Effect.context<never>();
  const isServerInternalPath =
    input.shared?.isServerInternalPath ??
    (yield* makeIsServerInternalPath.pipe(
      Effect.provideService(ServerConfig.ServerConfig, serverConfigOpt.value),
      Effect.provideService(Path.Path, path),
    ));

  const pipeline = yield* Effect.promise(loadMarkdownPipeline).pipe(
    Effect.catchCause(() => Effect.succeed(null)),
  );
  if (pipeline === null) return [] as ReadonlyArray<McpThreadMessageMedia>;

  const sources = pipeline.chatMarkdownImageSources(input.markdown);
  if (sources.length === 0) return [] as ReadonlyArray<McpThreadMessageMedia>;

  const metadataByHostPath = collectMarkdownImageMetadata(
    input.markdown,
    pipeline.decodeMarkdownLinkEscapes,
  );
  const seenHostPaths = new Set<string>();
  const rootRealPathCache = input.rootRealPathCache ?? new Map<string, string | null>();
  const resolveStaticRoot = Effect.fnUntraced(function* (rawRoot: string) {
    if (rootRealPathCache.has(rawRoot)) {
      return rootRealPathCache.get(rawRoot) ?? rawRoot;
    }
    const resolved = yield* fileSystem
      .realPath(rawRoot)
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    rootRealPathCache.set(rawRoot, resolved);
    return resolved ?? rawRoot;
  });
  const cachedCompanyRoot =
    input.shared !== undefined
      ? input.shared.cachedCompanyRoot
      : companyMode?.isCompanyMode && companyMode.active !== null
        ? companyMode.active.canonicalWorkspaceRoot ??
          (yield* resolveStaticRoot(companyMode.active.workspaceRoot))
        : null;

  interface CandidateImage {
    readonly pipelineSource: string;
    readonly hostPath: string;
    readonly meta: MarkdownImageMetadata | undefined;
  }
  const candidates: Array<CandidateImage> = [];
  for (const pipelineSource of sources) {
    const hostPath = markdownDestinationHostPath(pipelineSource);
    if (hostPath === null) continue;
    const meta = metadataByHostPath.get(hostPath)?.shift();
    if (seenHostPaths.has(hostPath)) continue;
    seenHostPaths.add(hostPath);
    if (narrowSupportedImageMimeType(guestHostImageType(hostPath)) === null) continue;
    candidates.push({ pipelineSource, hostPath, meta });
  }

  // S6: Inspect up to 4 candidate images concurrently while preserving document order and
  // canonical-path deduplication below.
  const inspectedList = yield* Effect.forEach(
    candidates,
    ({ pipelineSource, hostPath, meta }) =>
      Effect.gen(function* () {
        const hostDrivePath = yield* toHostDrivePath(hostPath).pipe(
          Effect.provide(
            currentContext as Context.Context<Effect.Services<ReturnType<typeof toHostDrivePath>>>,
          ),
          Effect.catchCause(() => Effect.succeed(hostPath)),
        );
        const canonicalPath = yield* fileSystem
          .realPath(hostDrivePath)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (canonicalPath === null) return null;

        const canonicalMimeType = narrowSupportedImageMimeType(guestHostImageType(canonicalPath));
        if (canonicalMimeType === null) return null;

        if (companyMode?.isCompanyMode) {
          if (companyMode.active === null || cachedCompanyRoot === null) return null;
          const insideCompanyRoot = isPathInsideCompanyRoot(canonicalPath, cachedCompanyRoot, {
            rootAlreadyCanonical: true,
          });
          if (!insideCompanyRoot) return null;
        }
        if (yield* isServerInternalPath(canonicalPath)) return null;

        const inspected = yield* openMediaFile(canonicalPath).pipe(
          Effect.flatMap((file) => {
            if (file === null) return Effect.succeed(null);
            const rawSize = file.info.size;
            if (rawSize <= 0n || rawSize > BigInt(MCP_THREAD_MEDIA_MAX_BYTES)) {
              return Effect.succeed(null);
            }
            const sizeBytes = Number(rawSize);
            return Effect.tryPromise({
              try: async () => {
                const header = new Uint8Array(MCP_THREAD_MEDIA_HEADER_BYTES);
                const { bytesRead } = await file.handle.read(
                  header,
                  0,
                  MCP_THREAD_MEDIA_HEADER_BYTES,
                  0,
                );
                return matchesImageSignature(canonicalMimeType, header.subarray(0, bytesRead))
                  ? { sizeBytes, revision: mediaFileRevision(file.info) }
                  : null;
              },
              catch: () => null,
            }).pipe(Effect.orElseSucceed(() => null));
          }),
          Effect.scoped,
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (inspected === null) return null;

        const issued = yield* AssetAccess.issueAssetUrl({
          resource: {
            _tag: "media-file",
            threadId: input.threadId,
            path: canonicalPath,
          },
          ...(input.workspaceRoot ? { workspaceRoot: input.workspaceRoot } : {}),
        }).pipe(
          Effect.updateService(FileSystem.FileSystem, (fs) => ({
            ...fs,
            stat: (file) =>
              file === canonicalPath
                ? fs.stat(file)
                : Effect.fail(
                    PlatformError.systemError({
                      _tag: "NotFound",
                      module: "FileSystem",
                      method: "stat",
                      pathOrDescriptor: file,
                    }),
                  ),
          })),
          Effect.provide(
            currentContext as Context.Context<
              Effect.Services<ReturnType<typeof AssetAccess.issueAssetUrl>>
            >,
          ),
          Effect.catchCause(() => Effect.succeed(null)),
        );
        if (issued === null || issued.fileRevision !== inspected.revision) return null;

        const filename = sanitizeMediaFilename(path.basename(canonicalPath));
        return {
          canonicalPath,
          entry: {
            source: meta?.rawDestination ?? pipelineSource,
            ...(meta?.alt ? { alt: meta.alt } : {}),
            mimeType: canonicalMimeType,
            sizeBytes: inspected.sizeBytes,
            filename,
            relativeUrl: issued.relativeUrl,
          } satisfies McpThreadMessageMedia,
        };
      }).pipe(Effect.catchCause(() => Effect.succeed(null))),
    { concurrency: 4 },
  );

  const seenCanonicalPaths = new Set<string>();
  const media: Array<McpThreadMessageMedia> = [];
  for (const item of inspectedList) {
    if (media.length >= MCP_THREAD_MEDIA_MAX_ITEMS_PER_MESSAGE) break;
    if (item === null || seenCanonicalPaths.has(item.canonicalPath)) continue;
    seenCanonicalPaths.add(item.canonicalPath);
    media.push(item.entry);
  }

  return media as ReadonlyArray<McpThreadMessageMedia>;
});

interface AssistantMessageLookupTarget {
  readonly sourceThreadId: ThreadId;
  readonly itemId: TurnItemId;
  readonly messageId: MessageId | null;
  readonly fallbackText: string;
  readonly needsFullLookup: boolean;
}

/**
 * P1-MM-1: Resolves authoritative untruncated assistant item text via `getTurnItem({ threadId, itemId })`
 * first (preventing cross-phase image leakage when commentary + final_answer share a `messageId`),
 * falling back to the `messages` table only when `getTurnItem` returns `null`.
 */
const resolveFullAssistantTexts = Effect.fn("McpThreadMedia.resolveFullAssistantTexts")(function* (
  targets: ReadonlyArray<AssistantMessageLookupTarget>,
) {
  const fullTexts = targets.map((target) => target.fallbackText);
  const lookupIndices: Array<number> = [];
  for (let i = 0; i < targets.length; i += 1) {
    if (targets[i]!.needsFullLookup) lookupIndices.push(i);
  }
  if (lookupIndices.length === 0) return fullTexts;

  const threadManagementOpt = yield* Effect.serviceOption(
    ThreadManagementService.ThreadManagementService,
  );
  if (Option.isNone(threadManagementOpt)) return fullTexts;
  const threadManagement = threadManagementOpt.value;

  // 1. Authoritative per-item lookup via getTurnItem first.
  const unresolvedForMessages: Array<number> = [];
  yield* Effect.forEach(
    lookupIndices,
    (index) => {
      const target = targets[index]!;
      return threadManagement
        .getTurnItem({ threadId: target.sourceThreadId, itemId: target.itemId })
        .pipe(
          Effect.catchCause(() => Effect.succeed(null)),
          Effect.tap((turnItem) =>
            Effect.sync(() => {
              const itemText =
                turnItem?.item?.type === "assistant_message" &&
                typeof turnItem.item.text === "string"
                  ? turnItem.item.text
                  : undefined;
              if (itemText !== undefined) {
                if (itemText.length > target.fallbackText.length || target.fallbackText.length === 0) {
                  fullTexts[index] = itemText;
                }
              } else {
                unresolvedForMessages.push(index);
              }
            }),
          ),
        );
    },
    { concurrency: 4, discard: true },
  );

  if (unresolvedForMessages.length === 0) return fullTexts;

  // 2. Fallback to messages table only when getTurnItem returned null.
  const messageIdsByThread = new Map<ThreadId, Set<MessageId>>();
  for (const index of unresolvedForMessages) {
    const target = targets[index]!;
    if (target.messageId === null) continue;
    const ids = messageIdsByThread.get(target.sourceThreadId) ?? new Set<MessageId>();
    ids.add(target.messageId);
    messageIdsByThread.set(target.sourceThreadId, ids);
  }

  const messagesByKey = new Map<string, string>();
  for (const [threadId, messageIds] of messageIdsByThread) {
    const records = yield* threadManagement
      .getThreadRecords(threadId, ["messages"], { messageIds: [...messageIds] })
      .pipe(Effect.catchCause(() => Effect.succeed(null)));
    if (records === null) continue;
    for (const message of records.messages) {
      if (message.role === "assistant" && typeof message.text === "string") {
        messagesByKey.set(`${threadId}\0${message.id}`, message.text);
      }
    }
  }

  for (const index of unresolvedForMessages) {
    const target = targets[index]!;
    const storedText =
      target.messageId !== null
        ? messagesByKey.get(`${target.sourceThreadId}\0${target.messageId}`)
        : undefined;
    if (
      storedText !== undefined &&
      (storedText.length > target.fallbackText.length || target.fallbackText.length === 0)
    ) {
      fullTexts[index] = storedText;
    }
  }

  return fullTexts;
});

const prepareSharedMediaContext = Effect.fn("McpThreadMedia.prepareSharedMediaContext")(
  function* (rootRealPathCache: Map<string, string | null>) {
    const [fileSystemOpt, pathOpt, serverConfigOpt, companyModeOpt] = yield* Effect.all([
      Effect.serviceOption(FileSystem.FileSystem),
      Effect.serviceOption(Path.Path),
      Effect.serviceOption(ServerConfig.ServerConfig),
      Effect.serviceOption(CompanyMode.CompanyMode),
    ]);
    if (Option.isNone(fileSystemOpt) || Option.isNone(pathOpt) || Option.isNone(serverConfigOpt)) {
      return undefined;
    }
    const isServerInternalPath = yield* makeIsServerInternalPath.pipe(
      Effect.provideService(ServerConfig.ServerConfig, serverConfigOpt.value),
      Effect.provideService(Path.Path, pathOpt.value),
    );
    const companyMode = Option.getOrUndefined(companyModeOpt);
    let cachedCompanyRoot: string | null = null;
    if (companyMode?.isCompanyMode && companyMode.active !== null) {
      if (companyMode.active.canonicalWorkspaceRoot !== undefined) {
        cachedCompanyRoot = companyMode.active.canonicalWorkspaceRoot;
      } else {
        const rawRoot = companyMode.active.workspaceRoot;
        const resolved = yield* fileSystemOpt.value
          .realPath(rawRoot)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        rootRealPathCache.set(rawRoot, resolved);
        cachedCompanyRoot = resolved ?? rawRoot;
      }
    }
    return { isServerInternalPath, cachedCompanyRoot } satisfies MediaInspectionSharedContext;
  },
);

const resolveWorkspaceRootForThread = Effect.fn("McpThreadMedia.resolveWorkspaceRoot")(
  function* (input: {
    readonly threadId: ThreadId;
    readonly worktreePath?: string | null;
    readonly projectId?: ProjectId;
  }) {
    if (typeof input.worktreePath === "string" && input.worktreePath.trim().length > 0) {
      return input.worktreePath;
    }
    let projectId = input.projectId;
    if (projectId === undefined) {
      const threadManagementOpt = yield* Effect.serviceOption(
        ThreadManagementService.ThreadManagementService,
      );
      if (Option.isSome(threadManagementOpt)) {
        const shell = yield* threadManagementOpt.value
          .getThreadShell(input.threadId)
          .pipe(Effect.catchCause(() => Effect.succeed(null)));
        if (shell !== null) {
          if (typeof shell.worktreePath === "string" && shell.worktreePath.trim().length > 0) {
            return shell.worktreePath;
          }
          projectId = shell.projectId;
        }
      }
    }
    if (projectId === undefined) return undefined;
    const projectServiceOpt = yield* Effect.serviceOption(ProjectService.ProjectService);
    if (Option.isNone(projectServiceOpt)) return undefined;
    const projectOption = yield* projectServiceOpt.value
      .getById(projectId)
      .pipe(Effect.catchCause(() => Effect.succeedNone));
    const project = Option.getOrUndefined(projectOption);
    return typeof project?.workspaceRoot === "string" && project.workspaceRoot.trim().length > 0
      ? project.workspaceRoot
      : undefined;
  },
);

function isRemoteForwardedCall(
  scope: McpInvocationContext.McpInvocationScope,
  params: unknown,
): boolean {
  if (typeof params !== "object" || params === null) return false;
  const environmentId = (params as { readonly environmentId?: unknown }).environmentId;
  if (typeof environmentId !== "string") return false;
  return PeerForwarding.remoteTarget(scope, environmentId as EnvironmentId) !== undefined;
}

function isThreadReadResultShape(value: unknown): value is OrchestratorMcpThreadReadResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.thread === "object" &&
    record.thread !== null &&
    typeof (record.thread as Record<string, unknown>).threadId === "string" &&
    Array.isArray(record.items)
  );
}

function isThreadWaitResultShape(value: unknown): value is AtumOrchestratorMcpThreadWaitResult {
  if (typeof value !== "object" || value === null) return false;
  const record = value as Record<string, unknown>;
  return typeof record.threadId === "string" && typeof record.timedOut === "boolean";
}

/**
 * Enriches a `t3_thread_read` result with optional `media[]` on assistant message items.
 * Never inspects user messages or tool outputs, never emits empty `media`, and fails soft.
 */
export const enrichThreadReadResultMedia = Effect.fn("McpThreadMedia.enrichThreadRead")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  params: unknown,
  result: unknown,
) {
  if (!isThreadReadResultShape(result) || isRemoteForwardedCall(scope, params)) {
    return result;
  }

  const textOffset =
    typeof params === "object" &&
    params !== null &&
    typeof (params as { readonly textOffset?: unknown }).textOffset === "number"
      ? (params as { readonly textOffset: number }).textOffset
      : 0;

  const assistantIndices: Array<number> = [];
  const lookupTargets: Array<AssistantMessageLookupTarget> = [];
  let anyCandidate = false;

  for (let i = 0; i < result.items.length; i += 1) {
    const item = result.items[i]!;
    if (item.type !== "assistant_message") continue;
    const fallbackText = item.text ?? "";
    const needsFullLookup = item.textTruncated === true || textOffset > 0 || item.text === null;
    if (needsFullLookup || hasQuickImageHint(fallbackText)) {
      anyCandidate = true;
    }
    assistantIndices.push(i);
    lookupTargets.push({
      sourceThreadId: item.sourceThreadId,
      itemId: item.itemId,
      messageId: item.messageId,
      fallbackText,
      needsFullLookup,
    });
  }

  if (!anyCandidate) return result;

  const fullTexts = yield* resolveFullAssistantTexts(lookupTargets);
  if (!fullTexts.some((text) => hasQuickImageHint(text))) {
    return result;
  }

  const workspaceRoot = yield* resolveWorkspaceRootForThread({
    threadId: result.thread.threadId,
    worktreePath: result.thread.worktreePath,
    projectId: result.thread.projectId,
  });
  const rootRealPathCache = new Map<string, string | null>();
  const shared = yield* prepareSharedMediaContext(rootRealPathCache);

  let changed = false;
  const nextItems: Array<McpThreadTimelineItemWithMedia> = [...result.items];

  for (let j = 0; j < assistantIndices.length; j += 1) {
    const itemIndex = assistantIndices[j]!;
    const markdown = fullTexts[j]!;
    if (!hasQuickImageHint(markdown)) continue;
    const media = yield* extractMcpThreadMessageMedia({
      markdown,
      rootRealPathCache,
      threadId: result.thread.threadId,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(shared ? { shared } : {}),
    });
    if (media.length > 0) {
      nextItems[itemIndex] = { ...result.items[itemIndex]!, media };
      changed = true;
    }
  }

  return changed
    ? ({ ...result, items: nextItems } satisfies McpThreadReadResultWithMedia)
    : result;
});

/**
 * Enriches a `t3_thread_wait` result with optional `media[]` on `finalMessage` and assistant
 * `interims[]`. Never inspects user messages or tool outputs, never emits empty `media`, and
 * fails soft.
 */
export const enrichThreadWaitResultMedia = Effect.fn("McpThreadMedia.enrichThreadWait")(function* (
  scope: McpInvocationContext.McpInvocationScope,
  params: unknown,
  result: unknown,
) {
  if (!isThreadWaitResultShape(result) || isRemoteForwardedCall(scope, params)) {
    return result;
  }

  const interims = result.interims;
  const finalMessage = result.finalMessage;

  const interimIndices: Array<number> = [];
  const lookupTargets: Array<AssistantMessageLookupTarget> = [];
  let anyCandidate = false;

  if (Array.isArray(interims)) {
    for (let i = 0; i < interims.length; i += 1) {
      const item = interims[i]!;
      if (item.type !== "assistant_message") continue;
      const fallbackText = item.text ?? "";
      const needsFullLookup = item.textTruncated === true || item.text === null;
      if (needsFullLookup || hasQuickImageHint(fallbackText)) {
        anyCandidate = true;
      }
      interimIndices.push(i);
      lookupTargets.push({
        sourceThreadId: item.sourceThreadId,
        itemId: item.itemId,
        messageId: item.messageId,
        fallbackText,
        needsFullLookup,
      });
    }
  }

  let finalTargetIndex: number | undefined;
  if (finalMessage !== undefined && finalMessage !== null) {
    const needsFullLookup = finalMessage.textTruncated === true;
    if (needsFullLookup || hasQuickImageHint(finalMessage.text)) {
      anyCandidate = true;
    }
    finalTargetIndex = lookupTargets.length;
    lookupTargets.push({
      sourceThreadId: result.threadId,
      itemId: finalMessage.itemId,
      messageId: finalMessage.messageId,
      fallbackText: finalMessage.text,
      needsFullLookup,
    });
  }

  if (!anyCandidate) return result;

  const fullTexts = yield* resolveFullAssistantTexts(lookupTargets);
  if (!fullTexts.some((text) => hasQuickImageHint(text))) {
    return result;
  }

  const workspaceRoot = yield* resolveWorkspaceRootForThread({
    threadId: result.threadId,
  });
  const rootRealPathCache = new Map<string, string | null>();
  const shared = yield* prepareSharedMediaContext(rootRealPathCache);

  let interimsChanged = false;
  const nextInterims: Array<McpThreadTimelineItemWithMedia> | undefined = Array.isArray(interims)
    ? [...interims]
    : undefined;

  for (let j = 0; j < interimIndices.length; j += 1) {
    const interimIndex = interimIndices[j]!;
    const markdown = fullTexts[j]!;
    if (!hasQuickImageHint(markdown)) continue;
    const media = yield* extractMcpThreadMessageMedia({
      markdown,
      rootRealPathCache,
      threadId: result.threadId,
      ...(workspaceRoot ? { workspaceRoot } : {}),
      ...(shared ? { shared } : {}),
    });
    if (media.length > 0 && nextInterims !== undefined) {
      nextInterims[interimIndex] = { ...interims![interimIndex]!, media };
      interimsChanged = true;
    }
  }

  let nextFinalMessage: McpThreadWaitFinalMessageWithMedia | null | undefined = finalMessage;
  let finalChanged = false;
  if (finalTargetIndex !== undefined && finalMessage !== undefined && finalMessage !== null) {
    const markdown = fullTexts[finalTargetIndex]!;
    if (hasQuickImageHint(markdown)) {
      const media = yield* extractMcpThreadMessageMedia({
        markdown,
        rootRealPathCache,
        threadId: result.threadId,
        ...(workspaceRoot ? { workspaceRoot } : {}),
        ...(shared ? { shared } : {}),
      });
      if (media.length > 0) {
        nextFinalMessage = { ...finalMessage, media };
        finalChanged = true;
      }
    }
  }

  if (!interimsChanged && !finalChanged) return result;

  return {
    ...result,
    ...(interimsChanged && nextInterims !== undefined ? { interims: nextInterims } : {}),
    ...(finalChanged ? { finalMessage: nextFinalMessage } : {}),
  } satisfies McpThreadWaitResultWithMedia;
});
