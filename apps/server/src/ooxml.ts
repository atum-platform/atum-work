// oxlint-disable effecttsgo/node-builtin-import -- Pure Node OOXML/ZIP/XML helpers shared by isolated CLI workers and Work inspection tools.
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { SaxesParser, type SaxesTagNS } from "saxes";
import * as Yauzl from "yauzl";

// oxlint-disable-next-line effecttsgo/extends-native-error -- Shared with isolated CLI worker that loads no Effect runtime.
export class OoxmlLimitError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "OoxmlLimitError";
  }
}

export interface OoxmlXmlNode {
  name: string;
  attrs: Record<string, string>;
  children: Array<OoxmlXmlNode | string>;
  spaceCount?: number;
  hasText?: boolean;
  hasTextChoice?: boolean;
}

interface OoxmlRelationship {
  readonly id: string;
  readonly type: string;
  readonly target: string;
}

interface OoxmlParseOptions {
  readonly maxNodes?: number;
  readonly maxDepth?: number;
  readonly rejectDoctype?: boolean;
  readonly entities?: Readonly<Record<string, string>>;
  readonly onOpenNode?: (node: OoxmlXmlNode, stack: readonly OoxmlXmlNode[]) => void;
  readonly onCloseNode?: (
    node: OoxmlXmlNode,
    parent: OoxmlXmlNode,
    stack: readonly OoxmlXmlNode[],
  ) => void;
}

export const xmlChildren = (node: OoxmlXmlNode | undefined): OoxmlXmlNode[] =>
  node?.children.filter((child): child is OoxmlXmlNode => typeof child !== "string") ?? [];

export function* xmlAll(
  node: OoxmlXmlNode,
  name: string | readonly string[],
): Generator<OoxmlXmlNode, void> {
  for (const child of xmlChildren(node)) {
    if (typeof name === "string" ? child.name === name : name.includes(child.name)) yield child;
    else yield* xmlAll(child, name);
  }
}

/**
 * Resolves the OOXML relationship ID attribute (`r:id`, or any `<prefix>:id` attribute).
 * Never returns a bare numeric `id` ahead of a qualified relationship ID.
 */
function getOoxmlRelationshipId(node: OoxmlXmlNode): string | undefined {
  if (typeof node.attrs["r:id"] === "string" && node.attrs["r:id"].length > 0) {
    return node.attrs["r:id"];
  }
  for (const [key, value] of Object.entries(node.attrs)) {
    const colon = key.indexOf(":");
    if (colon > 0 && key.slice(colon + 1) === "id" && value.length > 0) {
      return value;
    }
  }
  return undefined;
}

function decodeXmlBuffer(data: Buffer): string {
  // XML's BOM and initial '<' bytes distinguish both UTF-16 byte orders.
  const encoding =
    (data[0] === 0xff && data[1] === 0xfe) || (data[0] === 0x3c && data[1] === 0)
      ? "utf-16le"
      : (data[0] === 0xfe && data[1] === 0xff) || (data[0] === 0 && data[1] === 0x3c)
        ? "utf-16be"
        : "utf-8";
  return new TextDecoder(encoding).decode(data);
}

export function parseOoxmlXml(source: string, options: OoxmlParseOptions = {}): OoxmlXmlNode {
  const maxNodes = options.maxNodes ?? 200_000;
  const maxDepth = options.maxDepth ?? 128;
  const root: OoxmlXmlNode = { name: "root", attrs: {}, children: [] };
  const stack: OoxmlXmlNode[] = [root];
  let nodes = 0;
  const parser = new SaxesParser();
  if (options.entities !== undefined) {
    Object.assign(parser.ENTITIES, options.entities);
  }
  if (options.rejectDoctype === true) {
    parser.on("doctype", () => {
      throw new Error("XML DTD declarations are not permitted.");
    });
  }
  parser.on("opentag", (tag) => {
    if (++nodes > maxNodes || stack.length > maxDepth) {
      throw new OoxmlLimitError("XML structure limit");
    }
    const attrs: Record<string, string> = {};
    for (const [key, rawValue] of Object.entries(tag.attributes)) {
      const value = String(rawValue);
      attrs[key] = value;
      const local = key.split(":").at(-1)!;
      if (!(local in attrs)) {
        attrs[local] = value;
      }
    }
    const node: OoxmlXmlNode = {
      name: tag.name.split(":").at(-1)!,
      attrs,
      children: [],
    };
    options.onOpenNode?.(node, stack);
    stack.at(-1)!.children.push(node);
    stack.push(node);
  });
  parser.on("closetag", () => {
    const node = stack.pop()!;
    const parent = stack.at(-1)!;
    options.onCloseNode?.(node, parent, stack);
  });
  const onText = (value: string) => {
    const node = stack.at(-1)!;
    node.children.push(value);
    if (value.trim() !== "") node.hasText = true;
  };
  parser.on("text", onText);
  parser.on("cdata", onText);
  parser.write(source).close();
  return root;
}

interface ReadOoxmlZipOptions {
  readonly maxEntries?: number;
  readonly maxExpandedBytes?: number;
  readonly maxEntryBytes?: number;
  readonly maxCompressionRatio?: number;
  readonly entryFilter?: (fileName: string) => boolean;
  readonly verifyCrc32?: boolean;
  readonly boundAllEntries?: boolean;
}

const DEFAULT_XML_ENTRY_PATTERN = /\.(xml|rels|xhtml|html|htm|opf|svg)$/iu;

export async function readOoxmlZipXmlEntries(
  source: string | Buffer,
  options: ReadOoxmlZipOptions = {},
): Promise<Map<string, string>> {
  const maxEntries = options.maxEntries ?? 2048;
  const maxExpandedBytes = options.maxExpandedBytes ?? 32 * 1024 * 1024;
  const maxEntryBytes = options.maxEntryBytes ?? maxExpandedBytes;
  const maxCompressionRatio = options.maxCompressionRatio;
  const entryFilter =
    options.entryFilter ?? ((fileName: string) => DEFAULT_XML_ENTRY_PATTERN.test(fileName));
  const verifyCrc32 = options.verifyCrc32 === true;
  const boundAllEntries = options.boundAllEntries === true;

  const yauzlOptions = {
    lazyEntries: true,
    validateEntrySizes: true,
    strictFileNames: true,
  } as const;

  const zip = await new Promise<Yauzl.ZipFile>((resolve, reject) => {
    const cb = (error: Error | null, result?: Yauzl.ZipFile) =>
      error || !result ? reject(error ?? new Error("Could not open archive")) : resolve(result);
    if (typeof source === "string") Yauzl.open(source, yauzlOptions, cb);
    else Yauzl.fromBuffer(source, yauzlOptions, cb);
  });

  const files = new Map<string, string>();
  let totalExpanded = 0;
  let count = 0;
  try {
    await new Promise<void>((resolve, reject) => {
      zip.on("error", reject);
      zip.on("end", resolve);
      zip.on("entry", (entry: Yauzl.Entry) => {
        if (++count > maxEntries || zip.entryCount > maxEntries) {
          reject(new OoxmlLimitError("Archive limit"));
          return;
        }
        if (entry.generalPurposeBitFlag & 1) {
          reject(new Error("Encrypted archive"));
          return;
        }
        const include = entryFilter(entry.fileName);
        if (!include && !boundAllEntries) {
          zip.readEntry();
          return;
        }
        const entryCap = include ? maxEntryBytes : maxExpandedBytes;
        if (
          entry.uncompressedSize > entryCap ||
          entry.uncompressedSize > maxExpandedBytes ||
          (maxCompressionRatio !== undefined &&
            entry.uncompressedSize > Math.max(1024, entry.compressedSize * maxCompressionRatio))
        ) {
          reject(new OoxmlLimitError("Archive limit"));
          return;
        }
        if (totalExpanded + entry.uncompressedSize > maxExpandedBytes) {
          reject(new OoxmlLimitError("Expanded byte limit"));
          return;
        }
        if (!include) {
          totalExpanded += entry.uncompressedSize;
          zip.readEntry();
          return;
        }
        totalExpanded += entry.uncompressedSize;
        zip.openReadStream(entry, (error, stream) => {
          if (error || !stream) {
            reject(error ?? new Error(`Failed to read archive entry ${entry.fileName}`));
            return;
          }
          const buffers: Buffer[] = [];
          let size = 0;
          stream.on("error", reject);
          stream.on("data", (chunk: Buffer) => {
            size += chunk.length;
            if (size > entry.uncompressedSize || size > entryCap || size > maxExpandedBytes) {
              stream.destroy(new OoxmlLimitError("Entry byte limit"));
              return;
            }
            buffers.push(chunk);
          });
          stream.on("end", () => {
            const data = Buffer.concat(buffers, size);
            if (verifyCrc32 && NodeZlib.crc32(data) !== entry.crc32) {
              reject(new Error(`Archive entry ${entry.fileName} failed CRC32 verification.`));
              return;
            }
            files.set(entry.fileName, decodeXmlBuffer(data));
            zip.readEntry();
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
  return files;
}

function normalizeOoxmlTarget(baseDir: string, target: string): string | undefined {
  const normalized = target.startsWith("/")
    ? NodePath.posix.normalize(target).replace(/^\/+/u, "")
    : NodePath.posix.normalize(baseDir ? `${baseDir}/${target}` : target).replace(/^\/+/u, "");
  if (
    normalized.length === 0 ||
    normalized === "." ||
    normalized === ".." ||
    normalized.startsWith("../")
  ) {
    return undefined;
  }
  return normalized;
}

function parseOoxmlRelationships(relsRoot: OoxmlXmlNode): Map<string, OoxmlRelationship> {
  const rels = new Map<string, OoxmlRelationship>();
  for (const rel of xmlAll(relsRoot, "Relationship")) {
    if (rel.attrs.TargetMode === "External") continue;
    const id = rel.attrs.Id;
    const type = rel.attrs.Type ?? "";
    const target = rel.attrs.Target;
    if (id && target) {
      rels.set(id, { id, type, target });
    }
  }
  return rels;
}

/**
 * Resolves the main Word document part via `_rels/.rels` (`/officeDocument`),
 * supporting `word/document2.xml` saved by Word for the web.
 */
export function resolveDocxMainPartPath(
  files: ReadonlyMap<string, unknown>,
  readXml: (name: string) => OoxmlXmlNode,
): string {
  const target = files.has("_rels/.rels")
    ? [...xmlAll(readXml("_rels/.rels"), "Relationship")].find(
        (rel) => rel.attrs.Type?.endsWith("/officeDocument") && rel.attrs.TargetMode !== "External",
      )?.attrs.Target
    : undefined;
  const main = target ? normalizeOoxmlTarget("", target) : undefined;
  return main && files.has(main) ? main : "word/document.xml";
}

interface ResolvedXlsxSheetRef {
  readonly name: string;
  readonly rId?: string;
  readonly targetPath?: string;
}

interface ResolvedXlsxWorkbook {
  readonly workbook: OoxmlXmlNode;
  readonly rels: Map<string, OoxmlRelationship>;
  readonly sharedStringsPath: string;
  readonly sheets: ReadonlyArray<ResolvedXlsxSheetRef>;
}

export function resolveXlsxWorkbook(
  files: ReadonlyMap<string, unknown>,
  readXml: (name: string) => OoxmlXmlNode,
): ResolvedXlsxWorkbook {
  const workbook = readXml("xl/workbook.xml");
  const rels = files.has("xl/_rels/workbook.xml.rels")
    ? parseOoxmlRelationships(readXml("xl/_rels/workbook.xml.rels"))
    : new Map<string, OoxmlRelationship>();
  const sharedTarget = [...rels.values()].find((rel) =>
    rel.type.endsWith("/sharedStrings"),
  )?.target;
  const sharedStringsPath =
    (sharedTarget ? normalizeOoxmlTarget("xl", sharedTarget) : undefined) ?? "xl/sharedStrings.xml";
  const sheets: ResolvedXlsxSheetRef[] = [];
  for (const sheet of xmlAll(workbook, "sheet")) {
    const name = sheet.attrs.name ?? `Sheet${sheets.length + 1}`;
    const rId = getOoxmlRelationshipId(sheet) ?? sheet.attrs.id;
    const target = rId ? rels.get(rId)?.target : undefined;
    const targetPath = target ? normalizeOoxmlTarget("xl", target) : undefined;
    sheets.push({
      name,
      ...(rId === undefined ? {} : { rId }),
      ...(targetPath === undefined ? {} : { targetPath }),
    });
  }
  return { workbook, rels, sharedStringsPath, sheets };
}

function decodeXlsxXstring(value: string): string {
  return value.replaceAll(
    /_x005[Ff]_(x[\dA-Fa-f]{4}_)|_x([\dA-Fa-f]{4})_/gu,
    (_, literal?: string, hex?: string) =>
      literal ? `_${literal}` : String.fromCharCode(Number.parseInt(hex!, 16)),
  );
}

export function* xstringText(
  node: OoxmlXmlNode,
  hiddenTags?: ReadonlySet<string>,
): Generator<string, void> {
  if (hiddenTags?.has(node.name)) return;
  if (node.name !== "t" && node.name !== "v") {
    for (const child of xmlChildren(node)) yield* xstringText(child, hiddenTags);
    return;
  }
  yield decodeXlsxXstring(
    node.children.filter((child): child is string => typeof child === "string").join(""),
  );
}

export function xlsxCellColumnIndex(cellRef: string | undefined): number {
  if (!cellRef) return -1;
  const letters = /^([A-Z]+)/iu.exec(cellRef)?.[1]?.toUpperCase();
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

interface ResolvedPptxSlideRef {
  readonly index: number;
  readonly rId?: string;
  readonly targetPath?: string;
}

/**
 * Resolves PowerPoint slides in exact `p:presentation > p:sldIdLst > p:sldId` order
 * using `r:id` via `ppt/_rels/presentation.xml.rels` (never numeric `id` ahead of `r:id`).
 */
export function resolvePptxSlides(
  files: ReadonlyMap<string, unknown>,
  readXml: (name: string) => OoxmlXmlNode,
): ReadonlyArray<ResolvedPptxSlideRef> {
  const rels = files.has("ppt/_rels/presentation.xml.rels")
    ? parseOoxmlRelationships(readXml("ppt/_rels/presentation.xml.rels"))
    : new Map<string, OoxmlRelationship>();
  const [presentation] = xmlChildren(readXml("ppt/presentation.xml"));
  const slideList = xmlChildren(presentation).find((node) => node.name === "sldIdLst");
  const slides: ResolvedPptxSlideRef[] = [];
  let index = 0;
  for (const slide of xmlChildren(slideList).filter((node) => node.name === "sldId")) {
    index += 1;
    const rId = getOoxmlRelationshipId(slide);
    const target = rId ? rels.get(rId)?.target : undefined;
    const targetPath = target ? normalizeOoxmlTarget("ppt", target) : undefined;
    slides.push({
      index,
      ...(rId === undefined ? {} : { rId }),
      ...(targetPath === undefined ? {} : { targetPath }),
    });
  }
  return slides;
}

export function resolvePptxSlideRelations(
  slidePath: string,
  files: ReadonlyMap<string, unknown>,
  readXml: (name: string) => OoxmlXmlNode,
): { readonly layoutPath?: string; readonly notesPaths: ReadonlyArray<string> } {
  const slideDir = NodePath.posix.dirname(slidePath);
  const slideRelsPath = NodePath.posix.join(
    slideDir,
    "_rels",
    `${NodePath.posix.basename(slidePath)}.rels`,
  );
  if (!files.has(slideRelsPath)) {
    return { notesPaths: [] };
  }
  let layoutPath: string | undefined;
  const notesPaths: string[] = [];
  for (const rel of xmlAll(readXml(slideRelsPath), "Relationship")) {
    if (rel.attrs.TargetMode === "External") continue;
    const target = rel.attrs.Target;
    const type = rel.attrs.Type ?? "";
    if (!target) continue;
    const resolved = normalizeOoxmlTarget(slideDir, target);
    if (resolved === undefined) continue;
    if (type.endsWith("/slideLayout") && layoutPath === undefined) {
      layoutPath = resolved;
    } else if (type.endsWith("/notesSlide")) {
      notesPaths.push(resolved);
    }
  }
  return {
    ...(layoutPath === undefined ? {} : { layoutPath }),
    notesPaths,
  };
}

// A notes page also holds the slide image, slide number, date, header and footer placeholders.
const NOTES_PAGE_PLACEHOLDERS = new Set(["sldImg", "sldNum", "dt", "hdr", "ftr"]);
const isNotesPagePlaceholder = (node: OoxmlXmlNode) =>
  node.name === "sp" &&
  NOTES_PAGE_PLACEHOLDERS.has(xmlAll(node, "ph").next().value?.attrs.type ?? "");

export function withoutNotesPagePlaceholders(node: OoxmlXmlNode): OoxmlXmlNode {
  return {
    ...node,
    children: node.children
      .filter((child) => typeof child === "string" || !isNotesPagePlaceholder(child))
      .map((child) => (typeof child === "string" ? child : withoutNotesPagePlaceholders(child))),
  };
}

const ZIP_LOCAL_FILE_HEADER_SIGNATURE = 0x04034b50;
// Bit 0: encrypted, Bit 5: compressed patched data, Bit 6: strong encryption (matches Desktop).
const ZIP_DISALLOWED_FLAG_BITS = 0x61;
const ZIP_INFLATE_CHUNK_BYTES = 64 * 1024;

export function isUnsafeZipEntryPath(name: string): boolean {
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
  return withoutTrailingSlash
    .split("/")
    .some((segment) => segment.length === 0 || segment === "." || segment === "..");
}

function isUnixSymlinkZipEntry(entry: {
  readonly versionMadeBy: number;
  readonly externalFileAttributes: number;
}): boolean {
  const hostOs = entry.versionMadeBy >>> 8;
  const unixMode = (entry.externalFileAttributes >>> 16) & 0o170000;
  return hostOs === 3 && unixMode === 0o120000;
}

function checkZipExtraFieldNoNul(extra: Buffer): string | undefined {
  let pos = 0;
  const end = extra.length;
  while (pos + 4 <= end) {
    const headerId = extra.readUInt16LE(pos);
    const dataLen = extra.readUInt16LE(pos + 2);
    pos += 4;
    if (pos + dataLen > end) return "Malformed ZIP extra field length.";
    if (headerId === 0x7075) {
      if (dataLen < 5) return "Malformed Info-ZIP Unicode Path extra field.";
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
  if (rawName.includes(0) || rawName.includes(0x5c)) return undefined;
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
    return { ok: false, reason: `Encrypted or patched archive entry is not permitted: ${name}` };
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
  if (bytes.readUInt32LE(offset) !== ZIP_LOCAL_FILE_HEADER_SIGNATURE) {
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
  const decodedLocalName = decodeZipRawFileName(
    bytes.subarray(fileNameStart, extraStart),
    localFlags,
  );
  if (decodedLocalName === undefined || decodedLocalName !== name) {
    return {
      ok: false,
      reason: `Local file header filename mismatch or unsafe bytes for ${name}.`,
    };
  }
  const localExtraError = checkZipExtraFieldNoNul(bytes.subarray(extraStart, payloadOffset));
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
    throw new OoxmlLimitError(`Expanded archive entry ${name} exceeds uncompressed safety limit.`);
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
    return {
      bytes: collect ? compressedSlice : undefined,
      entryBytes: compressedSlice.length,
      crc: NodeZlib.crc32(compressedSlice),
    };
  }

  return await new Promise((resolve, reject) => {
    const inflater = NodeZlib.createInflateRaw({ chunkSize: ZIP_INFLATE_CHUNK_BYTES });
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
        fail(
          new OoxmlLimitError(`Expanded archive entry ${name} exceeds uncompressed safety limit.`),
        );
        return;
      }
      crc = NodeZlib.crc32(chunk, crc);
      if (collect) chunks.push(chunk);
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
          offset += ZIP_INFLATE_CHUNK_BYTES
        ) {
          const slice = compressedSlice.subarray(
            offset,
            Math.min(compressedSlice.length, offset + ZIP_INFLATE_CHUNK_BYTES),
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
        if (!settled && !inflater.destroyed) inflater.end();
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

export interface ScanOoxmlZipOptions {
  readonly maxEntries: number;
  readonly maxTotalUncompressedBytes: number;
  readonly maxEntryBytes: (entryName: string) => number;
  readonly collectEntry?: (entryName: string) => boolean;
  readonly validateEntryName?: (entryName: string) => string | undefined;
  readonly onEntry?: (entry: {
    readonly name: string;
    readonly bytes: Buffer | undefined;
  }) => string | undefined;
}

/**
 * Strictly scans and bounds every member of an in-memory OOXML ZIP archive:
 * checks entry count, unsafe paths, Unix symlinks, case-insensitive duplicates,
 * raw local/central header parity, streaming inflate bounds through EOF, and CRC32.
 */
export async function scanOoxmlZipBuffer(
  bytes: Buffer,
  options: ScanOoxmlZipOptions,
): Promise<{ readonly ok: true } | { readonly ok: false; readonly reason: string }> {
  let zip: Yauzl.ZipFile;
  try {
    zip = await new Promise<Yauzl.ZipFile>((resolve, reject) => {
      Yauzl.fromBuffer(
        bytes,
        {
          lazyEntries: true,
          autoClose: false,
          validateEntrySizes: true,
          strictFileNames: true,
        },
        (error, result) =>
          error || !result
            ? reject(error ?? new Error("Could not open the verified archive."))
            : resolve(result),
      );
    });
  } catch (error) {
    return {
      ok: false,
      reason: error instanceof Error && error.message ? error.message : "Could not open archive.",
    };
  }

  if (zip.entryCount > options.maxEntries) {
    zip.close();
    return {
      ok: false,
      reason: `Archive has ${zip.entryCount} entries, exceeding the ${options.maxEntries} entry limit.`,
    };
  }

  const names = new Set<string>();
  let entryCount = 0;
  let totalDeclaredBytes = 0;
  let totalActualBytes = 0;

  try {
    return await new Promise<
      { readonly ok: true } | { readonly ok: false; readonly reason: string }
    >((resolve) => {
      let settled = false;
      const finish = (
        result: { readonly ok: true } | { readonly ok: false; readonly reason: string },
      ) => {
        if (settled) return;
        settled = true;
        resolve(result);
      };

      zip.on("error", (cause: unknown) => {
        finish({
          ok: false,
          reason:
            cause instanceof Error && cause.message
              ? cause.message
              : "The archive could not be read.",
        });
      });
      zip.on("end", () => finish({ ok: true }));
      zip.on("entry", (entry: Yauzl.Entry) => {
        void (async () => {
          entryCount += 1;
          if (entryCount > options.maxEntries) {
            finish({
              ok: false,
              reason: `Archive exceeds the ${options.maxEntries} entry limit.`,
            });
            return;
          }
          const name = entry.fileName;
          if (isUnsafeZipEntryPath(name)) {
            finish({ ok: false, reason: `Unsafe archive entry path: ${name}` });
            return;
          }
          if (isUnixSymlinkZipEntry(entry)) {
            finish({
              ok: false,
              reason: `Symbolic link archive entry is not permitted: ${name}`,
            });
            return;
          }
          const lowerName = name.toLowerCase();
          if (names.has(lowerName)) {
            finish({ ok: false, reason: `Duplicate archive entry: ${name}` });
            return;
          }
          names.add(lowerName);
          const inspectedHeader = inspectRawZipEntryHeader(bytes, entry);
          if (!inspectedHeader.ok) {
            finish({ ok: false, reason: inspectedHeader.reason });
            return;
          }
          if (name.endsWith("/") && (entry.compressedSize !== 0 || entry.uncompressedSize !== 0)) {
            finish({
              ok: false,
              reason: `Directory archive entry must not contain file data: ${name}`,
            });
            return;
          }
          if (entry.compressionMethod === 0 && entry.compressedSize !== entry.uncompressedSize) {
            finish({
              ok: false,
              reason: `Stored archive entry ${name} has mismatched compressed and uncompressed sizes.`,
            });
            return;
          }
          const nameError = options.validateEntryName?.(name);
          if (nameError !== undefined) {
            finish({ ok: false, reason: nameError });
            return;
          }
          const maxEntryBytes = options.maxEntryBytes(name);
          if (entry.uncompressedSize > maxEntryBytes) {
            finish({
              ok: false,
              reason: `Archive entry ${name} exceeds ${maxEntryBytes} bytes.`,
            });
            return;
          }
          totalDeclaredBytes += entry.uncompressedSize;
          if (totalDeclaredBytes > options.maxTotalUncompressedBytes) {
            finish({
              ok: false,
              reason: `Expanded archive content exceeds ${options.maxTotalUncompressedBytes} byte safety limit.`,
            });
            return;
          }
          const remainingTotalBytes = options.maxTotalUncompressedBytes - totalActualBytes;
          const allowedEntryBytes = Math.min(maxEntryBytes, remainingTotalBytes);
          const collect = options.collectEntry?.(name) ?? false;
          const streamed = await readBoundedZipEntryPayload(
            bytes,
            entry,
            inspectedHeader.payloadOffset,
            allowedEntryBytes,
            collect,
          );
          totalActualBytes += streamed.entryBytes;
          if (totalActualBytes > options.maxTotalUncompressedBytes) {
            finish({
              ok: false,
              reason: `Expanded archive content exceeds ${options.maxTotalUncompressedBytes} byte safety limit.`,
            });
            return;
          }
          if (streamed.crc !== entry.crc32) {
            finish({ ok: false, reason: `CRC32 mismatch on archive entry: ${name}` });
            return;
          }
          const entryError = options.onEntry?.({ name, bytes: streamed.bytes });
          if (entryError !== undefined) {
            finish({ ok: false, reason: entryError });
            return;
          }
          if (!settled) zip.readEntry();
        })().catch((cause: unknown) => {
          finish({
            ok: false,
            reason:
              cause instanceof Error && cause.message
                ? cause.message
                : `Could not read archive entry ${entry.fileName}.`,
          });
        });
      });
      zip.readEntry();
    });
  } finally {
    zip.close();
  }
}

export interface ParseOoxmlXmlNSOptions {
  readonly onOpenTag?: (tag: SaxesTagNS, depth: number) => void;
  readonly onCloseTag?: (depth: number) => void;
  readonly onText?: (text: string) => void;
}

/**
 * Strictly validates UTF-8 XML with namespace awareness, rejecting NUL bytes and DTD/ENTITY declarations.
 */
export function parseOoxmlXmlNS(
  bytes: Buffer,
  options: ParseOoxmlXmlNSOptions = {},
):
  | {
      readonly ok: true;
      readonly rootLocal: string | undefined;
      readonly rootUri: string | undefined;
    }
  | { readonly ok: false; readonly reason: string } {
  let rootLocal: string | undefined;
  let rootUri: string | undefined;
  try {
    const text = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    if (text.includes("\0")) return { ok: false, reason: "XML contains NUL bytes." };
    if (/<!(?:DOCTYPE|ENTITY)\b/iu.test(text)) {
      return { ok: false, reason: "XML DTD and entity declarations are not allowed." };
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
      options.onOpenTag?.(tag, depth);
    });
    parser.on("text", (value) => {
      options.onText?.(value);
    });
    parser.on("closetag", () => {
      options.onCloseTag?.(depth);
      depth -= 1;
    });
    parser.write(text).close();
  } catch (error) {
    return { ok: false, reason: error instanceof Error ? error.message : "Malformed XML." };
  }
  return { ok: true, rootLocal, rootUri };
}

export function validateOoxmlXmlWellFormed(
  bytes: Buffer,
  requireRootLocal?: string,
): string | undefined {
  const parsed = parseOoxmlXmlNS(bytes);
  if (!parsed.ok) return parsed.reason;
  if (requireRootLocal !== undefined && parsed.rootLocal !== requireRootLocal) {
    return `Expected root element <${requireRootLocal}>, found <${parsed.rootLocal ?? "none"}>.`;
  }
  return undefined;
}
