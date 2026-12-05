// @effect-diagnostics nodeBuiltinImport:off -- Pure Node OOXML/ZIP/XML helpers shared by isolated CLI workers and Work inspection tools.
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import { SaxesParser } from "saxes";
import * as Yauzl from "yauzl";

// @effect-diagnostics-next-line extendsNativeError:off -- Shared with isolated CLI worker that loads no Effect runtime.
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
