// @effect-diagnostics nodeBuiltinImport:off -- Verify ZIP entry CRC32 and normalize OOXML part paths.
import * as NodePath from "node:path";
import * as NodeZlib from "node:zlib";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import { SaxesParser, type SaxesTagNS } from "saxes";

import { openZipArchive } from "../../../zipArchive.ts";

export const OFFICE_INSPECT_MAX_OUTPUT_BYTES = 24_000;
const MAX_ZIP_ENTRIES = 512;
const MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_XML_BYTES = 32 * 1024 * 1024;
const MAX_SLIDES_DEFAULT = 50;
const MAX_TEXT_BLOCKS_PER_SLIDE = 40;
const MAX_DOCX_HEADINGS = 100;
const MAX_DOCX_PARAGRAPHS = 120;
const MAX_DOCX_TABLES = 20;
const MAX_DOCX_TABLE_ROWS = 12;
const MAX_XLSX_SHEETS = 32;
const MAX_XLSX_SAMPLE_ROWS = 10;
const MAX_XLSX_COLS = 30;
const MAX_CELL_CHARS = 240;

const FORMULA_ERROR_TOKENS = new Set([
  "#REF!",
  "#DIV/0!",
  "#VALUE!",
  "#NAME?",
  "#N/A",
  "#NUM!",
  "#NULL!",
]);

export type OfficeInspectFormat = "pptx" | "docx" | "xlsx";

export interface PptxSlideSummary {
  readonly index: number;
  readonly title?: string;
  readonly layout?: string;
  readonly text: ReadonlyArray<string>;
  readonly notes?: string;
}

export interface PptxInspectResult {
  readonly format: "pptx";
  readonly relativePath: string;
  readonly slideCount: number;
  readonly slides: ReadonlyArray<PptxSlideSummary>;
  readonly truncated: boolean;
}

export interface DocxHeadingSummary {
  readonly level?: number;
  readonly text: string;
}

export interface DocxTableSummary {
  readonly rowCount: number;
  readonly columnCount: number;
  readonly headers: ReadonlyArray<string>;
  readonly sampleRows: ReadonlyArray<ReadonlyArray<string>>;
}

export interface DocxInspectResult {
  readonly format: "docx";
  readonly relativePath: string;
  readonly headingCount: number;
  readonly paragraphCount: number;
  readonly tableCount: number;
  readonly headings: ReadonlyArray<DocxHeadingSummary>;
  readonly paragraphs: ReadonlyArray<string>;
  readonly tables: ReadonlyArray<DocxTableSummary>;
  readonly truncated: boolean;
}

export interface XlsxSheetSummary {
  readonly index: number;
  readonly name: string;
  readonly dimension?: string;
  readonly rowCount: number;
  readonly columnCount: number;
  readonly headers: ReadonlyArray<string>;
  readonly sampleRows: ReadonlyArray<ReadonlyArray<string>>;
  readonly formulaErrors: ReadonlyArray<string>;
}

export interface XlsxInspectResult {
  readonly format: "xlsx";
  readonly relativePath: string;
  readonly sheetCount: number;
  readonly sheets: ReadonlyArray<XlsxSheetSummary>;
  readonly truncated: boolean;
}

export type OfficeInspectResult = PptxInspectResult | DocxInspectResult | XlsxInspectResult;

export class OfficeInspectError extends Schema.TaggedError<OfficeInspectError>()(
  "OfficeInspectError",
  { message: Schema.String },
) {}

const utf8Bytes = (value: string) => Buffer.byteLength(value, "utf8");

const truncateChars = (
  value: string,
  max: number,
): { readonly text: string; readonly cut: boolean } => {
  if (value.length <= max) return { text: value, cut: false };
  const last = value.charCodeAt(max - 1);
  const safeMax = last >= 0xd800 && last <= 0xdbff ? max - 1 : max;
  return { text: `${value.slice(0, Math.max(0, safeMax))}…`, cut: true };
};

const normalizeZipPath = (baseDir: string, target: string): string => {
  const cleaned = target.replace(/^\/+/u, "");
  if (target.startsWith("/")) return cleaned;
  return NodePath.posix.normalize(NodePath.posix.join(baseDir, target)).replace(/^\/+/u, "");
};

function parseXml(bytes: Buffer, configure: (parser: SaxesParser<{ xmlns: true }>) => void): void {
  const parser = new SaxesParser({ xmlns: true });
  parser.on("doctype", () => {
    throw new Error("XML DTD declarations are not permitted.");
  });
  configure(parser);
  parser.write(new TextDecoder("utf-8", { fatal: true }).decode(bytes)).close();
}

const attr = (tag: SaxesTagNS, name: string): string | undefined => {
  const direct = tag.attributes[name]?.value;
  if (direct !== undefined) return direct;
  for (const entry of Object.values(tag.attributes)) {
    if (entry.local === name) return entry.value;
  }
  return undefined;
};

const readXmlParts = Effect.fn("Work.officeInspect.readXmlParts")(function* (
  bytes: Buffer,
  filterEntry: (name: string) => boolean,
) {
  const makeError = (detail: string) => new OfficeInspectError({ message: detail });
  return yield* Effect.scoped(
    Effect.gen(function* () {
      const archive = yield* openZipArchive(bytes, (detail) => makeError(detail));
      if (archive.entryCount > MAX_ZIP_ENTRIES) {
        return yield* makeError(
          `Archive contains ${archive.entryCount} entries, exceeding the ${MAX_ZIP_ENTRIES} entry limit.`,
        );
      }
      const parts = new Map<string, Buffer>();
      let totalRead = 0;
      for (let entry = yield* archive.next; entry !== null; entry = yield* archive.next) {
        const name = entry.fileName;
        if (!filterEntry(name)) continue;
        if (entry.uncompressedSize > MAX_XML_PART_BYTES) {
          return yield* makeError(`Archive part ${name} exceeds ${MAX_XML_PART_BYTES} bytes.`);
        }
        totalRead += entry.uncompressedSize;
        if (totalRead > MAX_TOTAL_XML_BYTES) {
          return yield* makeError("Expanded XML archive content exceeds safety limit.");
        }
        const data = yield* Effect.scoped(
          Effect.gen(function* () {
            const stream = yield* archive.streamEntry(entry);
            return yield* Effect.tryPromise({
              try: async () => {
                const chunks: Buffer[] = [];
                for await (const chunk of stream) chunks.push(Buffer.from(chunk));
                return Buffer.concat(chunks, entry.uncompressedSize);
              },
              catch: () => makeError(`Failed to read archive entry ${name}.`),
            });
          }),
        );
        if (NodeZlib.crc32(data) !== entry.crc32) {
          return yield* makeError(`Archive entry ${name} failed CRC32 verification.`);
        }
        parts.set(name, data);
      }
      return parts;
    }),
  );
});

function parseRels(
  bytes: Buffer | undefined,
): Map<string, { readonly type: string; readonly target: string }> {
  const rels = new Map<string, { readonly type: string; readonly target: string }>();
  if (bytes === undefined) return rels;
  parseXml(bytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local !== "Relationship") return;
      const id = attr(tag, "Id");
      const type = attr(tag, "Type");
      const target = attr(tag, "Target");
      const targetMode = attr(tag, "TargetMode") ?? "Internal";
      if (id && type && target && targetMode === "Internal") {
        rels.set(id, { type, target });
      }
    });
  });
  return rels;
}

function extractPptxSlidePaths(parts: Map<string, Buffer>): ReadonlyArray<string> {
  const presentationBytes = parts.get("ppt/presentation.xml");
  const rels = parseRels(parts.get("ppt/_rels/presentation.xml.rels"));
  const ordered: string[] = [];
  if (presentationBytes !== undefined) {
    parseXml(presentationBytes, (parser) => {
      parser.on("opentag", (tag) => {
        if (tag.local !== "sldId") return;
        const rId = attr(tag, "id");
        if (!rId) return;
        const rel = rels.get(rId);
        if (!rel) return;
        const resolved = normalizeZipPath("ppt", rel.target);
        if (parts.has(resolved) && !ordered.includes(resolved)) {
          ordered.push(resolved);
        }
      });
    });
  }
  if (ordered.length > 0) return ordered;
  return [...parts.keys()]
    .filter((name) => /^ppt\/slides\/slide\d+\.xml$/u.test(name))
    .sort((a, b) => {
      const aNum = Number.parseInt(a.match(/slide(\d+)\.xml$/u)?.[1] ?? "0", 10);
      const bNum = Number.parseInt(b.match(/slide(\d+)\.xml$/u)?.[1] ?? "0", 10);
      return aNum - bNum;
    });
}

function parsePptxLayoutName(bytes: Buffer | undefined): string | undefined {
  if (bytes === undefined) return undefined;
  let name: string | undefined;
  parseXml(bytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === "cSld" && name === undefined) {
        const candidate = attr(tag, "name")?.trim();
        if (candidate) name = candidate;
      }
    });
  });
  return name;
}

function extractPlainXmlText(
  bytes: Buffer,
  textTagLocal: string,
  paragraphTagLocal: string,
): string[] {
  const paragraphs: string[] = [];
  let inParagraph = false;
  let inText = false;
  let current = "";
  parseXml(bytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === paragraphTagLocal) {
        inParagraph = true;
        current = "";
      } else if (inParagraph && tag.local === textTagLocal) {
        inText = true;
      }
    });
    parser.on("text", (value) => {
      if (inText) current += value;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === textTagLocal) {
        inText = false;
      } else if (tag.local === paragraphTagLocal) {
        const trimmed = current.trim();
        if (trimmed.length > 0) paragraphs.push(trimmed);
        inParagraph = false;
        current = "";
      }
    });
  });
  return paragraphs;
}

function inspectPptxSlide(
  slideBytes: Buffer,
  index: number,
  layoutName: string | undefined,
  notesBytes: Buffer | undefined,
): { readonly slide: PptxSlideSummary; readonly truncated: boolean } {
  let truncated = false;
  let inShape = false;
  let shapeIsTitle = false;
  let inParagraph = false;
  let inText = false;
  let currentParagraph = "";
  const titleParts: string[] = [];
  const textBlocks: string[] = [];

  parseXml(slideBytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === "sp") {
        inShape = true;
        shapeIsTitle = false;
      } else if (inShape && tag.local === "ph") {
        const phType = (attr(tag, "type") ?? "").toLowerCase();
        if (phType === "title" || phType === "ctrtitle") {
          shapeIsTitle = true;
        }
      } else if (tag.local === "p") {
        inParagraph = true;
        currentParagraph = "";
      } else if (inParagraph && tag.local === "t") {
        inText = true;
      }
    });
    parser.on("text", (value) => {
      if (inText) currentParagraph += value;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === "t") {
        inText = false;
      } else if (tag.local === "p") {
        const trimmed = currentParagraph.trim();
        if (trimmed.length > 0) {
          if (shapeIsTitle) {
            titleParts.push(trimmed);
          }
          if (textBlocks.length < MAX_TEXT_BLOCKS_PER_SLIDE) {
            const cut = truncateChars(trimmed, 400);
            if (cut.cut) truncated = true;
            textBlocks.push(cut.text);
          } else {
            truncated = true;
          }
        }
        inParagraph = false;
        currentParagraph = "";
      } else if (tag.local === "sp") {
        inShape = false;
        shapeIsTitle = false;
      }
    });
  });

  const rawTitle = titleParts.join(" ").trim();
  const title = rawTitle.length > 0 ? truncateChars(rawTitle, 240).text : undefined;
  let notes: string | undefined;
  if (notesBytes !== undefined) {
    const rawNotes = extractPlainXmlText(notesBytes, "t", "p").join("\n").trim();
    if (rawNotes.length > 0) {
      const cutNotes = truncateChars(rawNotes, 600);
      if (cutNotes.cut) truncated = true;
      notes = cutNotes.text;
    }
  }
  return {
    truncated,
    slide: {
      index,
      ...(title === undefined ? {} : { title }),
      ...(layoutName === undefined ? {} : { layout: layoutName }),
      text: textBlocks,
      ...(notes === undefined ? {} : { notes }),
    },
  };
}

function inspectDocxDocument(relativePath: string, documentBytes: Buffer): DocxInspectResult {
  let truncated = false;
  const headings: DocxHeadingSummary[] = [];
  const paragraphs: string[] = [];
  const tables: DocxTableSummary[] = [];
  let headingCount = 0;
  let paragraphCount = 0;
  let tableCount = 0;

  let inTable = false;
  let tableRows: string[][] = [];
  let currentRow: string[] = [];
  let inCell = false;
  let cellParagraphs: string[] = [];
  let inParagraph = false;
  let paragraphStyle: string | undefined;
  let paragraphText = "";
  let inText = false;

  parseXml(documentBytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === "tbl" && !inTable) {
        inTable = true;
        tableRows = [];
      } else if (inTable && tag.local === "tr") {
        currentRow = [];
      } else if (inTable && tag.local === "tc") {
        inCell = true;
        cellParagraphs = [];
      } else if (tag.local === "p") {
        inParagraph = true;
        paragraphStyle = undefined;
        paragraphText = "";
      } else if (inParagraph && tag.local === "pStyle") {
        paragraphStyle = attr(tag, "val");
      } else if (inParagraph && tag.local === "t") {
        inText = true;
      } else if (inParagraph && tag.local === "tab") {
        paragraphText += "\t";
      } else if (inParagraph && tag.local === "br") {
        paragraphText += "\n";
      }
    });
    parser.on("text", (value) => {
      if (inText) paragraphText += value;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === "t") {
        inText = false;
      } else if (tag.local === "p") {
        const text = paragraphText.trim();
        if (inCell) {
          if (text.length > 0) cellParagraphs.push(text);
        } else if (text.length > 0) {
          const style = paragraphStyle ?? "";
          const headingMatch = /^(?:heading|title|subtitle)\s*(\d*)$/iu.exec(style);
          if (headingMatch !== null) {
            headingCount += 1;
            if (headings.length < MAX_DOCX_HEADINGS) {
              const levelNum = headingMatch[1] ? Number.parseInt(headingMatch[1], 10) : undefined;
              const cut = truncateChars(text, 240);
              if (cut.cut) truncated = true;
              headings.push({
                ...(levelNum !== undefined && Number.isFinite(levelNum) ? { level: levelNum } : {}),
                text: cut.text,
              });
            } else {
              truncated = true;
            }
          } else {
            paragraphCount += 1;
            if (paragraphs.length < MAX_DOCX_PARAGRAPHS) {
              const cut = truncateChars(text, 500);
              if (cut.cut) truncated = true;
              paragraphs.push(cut.text);
            } else {
              truncated = true;
            }
          }
        }
        inParagraph = false;
        paragraphStyle = undefined;
        paragraphText = "";
      } else if (inTable && tag.local === "tc") {
        const cellText = truncateChars(cellParagraphs.join(" ").trim(), MAX_CELL_CHARS);
        if (cellText.cut) truncated = true;
        if (currentRow.length < MAX_XLSX_COLS) {
          currentRow.push(cellText.text);
        } else {
          truncated = true;
        }
        inCell = false;
        cellParagraphs = [];
      } else if (inTable && tag.local === "tr") {
        tableRows.push(currentRow);
        currentRow = [];
      } else if (inTable && tag.local === "tbl") {
        tableCount += 1;
        if (tables.length < MAX_DOCX_TABLES) {
          const rowCount = tableRows.length;
          const columnCount = tableRows.reduce((max, row) => Math.max(max, row.length), 0);
          const headers = tableRows[0] ?? [];
          const sampleRows = tableRows.slice(1, 1 + MAX_DOCX_TABLE_ROWS);
          if (tableRows.length > 1 + MAX_DOCX_TABLE_ROWS) truncated = true;
          tables.push({ rowCount, columnCount, headers, sampleRows });
        } else {
          truncated = true;
        }
        inTable = false;
        tableRows = [];
      }
    });
  });

  return {
    format: "docx",
    relativePath,
    headingCount,
    paragraphCount,
    tableCount,
    headings,
    paragraphs,
    tables,
    truncated,
  };
}

function parseSharedStrings(bytes: Buffer | undefined): ReadonlyArray<string> {
  if (bytes === undefined) return [];
  const strings: string[] = [];
  let inSi = false;
  let inT = false;
  let current = "";
  parseXml(bytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === "si") {
        inSi = true;
        current = "";
      } else if (inSi && tag.local === "t") {
        inT = true;
      }
    });
    parser.on("text", (value) => {
      if (inT) current += value;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === "t") {
        inT = false;
      } else if (tag.local === "si") {
        strings.push(current);
        inSi = false;
        current = "";
      }
    });
  });
  return strings;
}

function cellColumnIndex(cellRef: string | undefined): number {
  if (!cellRef) return -1;
  const letters = /^([A-Z]+)/iu.exec(cellRef)?.[1]?.toUpperCase();
  if (!letters) return -1;
  let col = 0;
  for (let i = 0; i < letters.length; i += 1) {
    col = col * 26 + (letters.charCodeAt(i) - 64);
  }
  return col - 1;
}

function inspectXlsxSheet(
  sheetBytes: Buffer,
  index: number,
  name: string,
  sharedStrings: ReadonlyArray<string>,
): { readonly sheet: XlsxSheetSummary; readonly truncated: boolean } {
  let truncated = false;
  let dimension: string | undefined;
  let rowCount = 0;
  let columnCount = 0;
  const capturedRows: string[][] = [];
  const formulaErrors: string[] = [];

  let inRow = false;
  let rowCells: string[] = [];
  let inCell = false;
  let cellRef: string | undefined;
  let cellType: string | undefined;
  let inValue = false;
  let inInlineText = false;
  let valueText = "";

  parseXml(sheetBytes, (parser) => {
    parser.on("opentag", (tag) => {
      if (tag.local === "dimension" && dimension === undefined) {
        dimension = attr(tag, "ref")?.trim() || undefined;
      } else if (tag.local === "row") {
        inRow = true;
        rowCount += 1;
        rowCells = [];
      } else if (inRow && tag.local === "c") {
        inCell = true;
        cellRef = attr(tag, "r");
        cellType = attr(tag, "t");
        valueText = "";
      } else if (inCell && tag.local === "v") {
        inValue = true;
      } else if (inCell && tag.local === "t") {
        inInlineText = true;
      }
    });
    parser.on("text", (value) => {
      if (inValue || inInlineText) valueText += value;
    });
    parser.on("closetag", (tag) => {
      if (tag.local === "v") {
        inValue = false;
      } else if (tag.local === "t") {
        inInlineText = false;
      } else if (inCell && tag.local === "c") {
        let resolved = valueText;
        if (cellType === "s") {
          const idx = Number.parseInt(valueText.trim(), 10);
          resolved = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
        } else if (cellType === "b") {
          resolved = valueText.trim() === "1" ? "TRUE" : "FALSE";
        }
        const trimmed = resolved.trim();
        if (
          (cellType === "e" || FORMULA_ERROR_TOKENS.has(trimmed)) &&
          trimmed.length > 0 &&
          formulaErrors.length < 25
        ) {
          formulaErrors.push(cellRef ? `${cellRef}: ${trimmed}` : trimmed);
        }
        const colIdx = cellColumnIndex(cellRef);
        const effectiveCol = colIdx >= 0 ? colIdx : rowCells.length;
        if (effectiveCol + 1 > columnCount) columnCount = effectiveCol + 1;
        if (capturedRows.length < MAX_XLSX_SAMPLE_ROWS + 1) {
          if (effectiveCol < MAX_XLSX_COLS) {
            while (rowCells.length < effectiveCol) rowCells.push("");
            const cut = truncateChars(trimmed, MAX_CELL_CHARS);
            if (cut.cut) truncated = true;
            rowCells[effectiveCol] = cut.text;
          } else {
            truncated = true;
          }
        }
        inCell = false;
        cellRef = undefined;
        cellType = undefined;
        valueText = "";
      } else if (inRow && tag.local === "row") {
        if (capturedRows.length < MAX_XLSX_SAMPLE_ROWS + 1) {
          capturedRows.push(rowCells);
        } else {
          truncated = true;
        }
        inRow = false;
        rowCells = [];
      }
    });
  });

  const headers = capturedRows[0] ?? [];
  const sampleRows = capturedRows.slice(1, 1 + MAX_XLSX_SAMPLE_ROWS);
  return {
    truncated,
    sheet: {
      index,
      name,
      ...(dimension === undefined ? {} : { dimension }),
      rowCount,
      columnCount,
      headers,
      sampleRows,
      formulaErrors,
    },
  };
}

function capInspectResult(result: OfficeInspectResult, maxBytes: number): OfficeInspectResult {
  if (utf8Bytes(JSON.stringify(result)) <= maxBytes) return result;
  if (result.format === "pptx") {
    let slides = [...result.slides];
    while (
      slides.length > 1 &&
      utf8Bytes(JSON.stringify({ ...result, slides, truncated: true })) > maxBytes
    ) {
      slides = slides.slice(0, Math.max(1, Math.floor(slides.length / 2)));
    }
    if (
      utf8Bytes(JSON.stringify({ ...result, slides, truncated: true })) > maxBytes &&
      slides.length === 1
    ) {
      const { notes: _notes, ...rest } = slides[0]!;
      slides = [{ ...rest, text: rest.text.slice(0, 5) }];
    }
    return { ...result, slides, truncated: true };
  }
  if (result.format === "docx") {
    let paragraphs = [...result.paragraphs];
    let tables = [...result.tables];
    let headings = [...result.headings];
    while (
      utf8Bytes(JSON.stringify({ ...result, headings, paragraphs, tables, truncated: true })) >
      maxBytes
    ) {
      if (paragraphs.length > 0) {
        paragraphs = paragraphs.slice(0, Math.floor(paragraphs.length / 2));
      } else if (tables.length > 0) {
        tables = tables.slice(0, Math.floor(tables.length / 2));
      } else if (headings.length > 1) {
        headings = headings.slice(0, Math.floor(headings.length / 2));
      } else {
        break;
      }
    }
    return { ...result, headings, paragraphs, tables, truncated: true };
  }
  let sheets = [...result.sheets];
  while (
    sheets.length > 1 &&
    utf8Bytes(JSON.stringify({ ...result, sheets, truncated: true })) > maxBytes
  ) {
    sheets = sheets.slice(0, Math.max(1, Math.floor(sheets.length / 2)));
  }
  if (utf8Bytes(JSON.stringify({ ...result, sheets, truncated: true })) > maxBytes) {
    sheets = sheets.map((sheet) => ({ ...sheet, sampleRows: sheet.sampleRows.slice(0, 2) }));
  }
  return { ...result, sheets, truncated: true };
}

export const inspectOfficeFileBytes = Effect.fn("Work.inspectOfficeFileBytes")(function* (input: {
  readonly relativePath: string;
  readonly format: OfficeInspectFormat;
  readonly bytes: Buffer;
  readonly slide?: number | undefined;
  readonly sheet?: string | undefined;
  readonly maxOutputBytes?: number | undefined;
}): Effect.fn.Return<OfficeInspectResult, OfficeInspectError> {
  const maxBytes = input.maxOutputBytes ?? OFFICE_INSPECT_MAX_OUTPUT_BYTES;
  const parts = yield* readXmlParts(
    input.bytes,
    (name) => name.endsWith(".xml") || name.endsWith(".rels"),
  );

  return yield* Effect.try({
    try: () => {
      if (input.format === "pptx") {
        const slidePaths = extractPptxSlidePaths(parts);
        let truncated = false;
        const selectedEntries =
          input.slide !== undefined
            ? slidePaths
                .map((path, idx) => ({ path, index: idx + 1 }))
                .filter((entry) => entry.index === input.slide)
            : slidePaths
                .slice(0, MAX_SLIDES_DEFAULT)
                .map((path, idx) => ({ path, index: idx + 1 }));
        if (input.slide === undefined && slidePaths.length > MAX_SLIDES_DEFAULT) {
          truncated = true;
        }
        const slides: PptxSlideSummary[] = [];
        for (const entry of selectedEntries) {
          const slideBytes = parts.get(entry.path);
          if (!slideBytes) continue;
          const slideDir = NodePath.posix.dirname(entry.path);
          const slideBase = NodePath.posix.basename(entry.path);
          const slideRels = parseRels(parts.get(`${slideDir}/_rels/${slideBase}.rels`));
          let layoutName: string | undefined;
          let notesBytes: Buffer | undefined;
          for (const rel of slideRels.values()) {
            if (rel.type.endsWith("/slideLayout")) {
              layoutName = parsePptxLayoutName(parts.get(normalizeZipPath(slideDir, rel.target)));
            } else if (rel.type.endsWith("/notesSlide")) {
              notesBytes = parts.get(normalizeZipPath(slideDir, rel.target));
            }
          }
          const inspected = inspectPptxSlide(slideBytes, entry.index, layoutName, notesBytes);
          if (inspected.truncated) truncated = true;
          slides.push(inspected.slide);
        }
        return capInspectResult(
          {
            format: "pptx",
            relativePath: input.relativePath,
            slideCount: slidePaths.length,
            slides,
            truncated,
          },
          maxBytes,
        );
      }

      if (input.format === "docx") {
        const documentBytes = parts.get("word/document.xml");
        if (documentBytes === undefined) {
          throw new Error("DOCX archive is missing word/document.xml.");
        }
        return capInspectResult(inspectDocxDocument(input.relativePath, documentBytes), maxBytes);
      }

      const workbookBytes = parts.get("xl/workbook.xml");
      if (workbookBytes === undefined) {
        throw new Error("XLSX archive is missing xl/workbook.xml.");
      }
      const workbookRels = parseRels(parts.get("xl/_rels/workbook.xml.rels"));
      const sharedStrings = parseSharedStrings(parts.get("xl/sharedStrings.xml"));
      const sheetDefs: Array<{ readonly name: string; readonly path: string }> = [];
      parseXml(workbookBytes, (parser) => {
        parser.on("opentag", (tag) => {
          if (tag.local !== "sheet") return;
          const name = attr(tag, "name") ?? `Sheet${sheetDefs.length + 1}`;
          const rId = attr(tag, "id");
          const rel = rId ? workbookRels.get(rId) : undefined;
          const resolved = rel
            ? normalizeZipPath("xl", rel.target)
            : `xl/worksheets/sheet${sheetDefs.length + 1}.xml`;
          if (parts.has(resolved)) {
            sheetDefs.push({ name, path: resolved });
          }
        });
      });

      let truncated = false;
      const filtered =
        input.sheet !== undefined
          ? sheetDefs
              .map((def, idx) => ({ ...def, index: idx + 1 }))
              .filter((def) => def.name.toLowerCase() === input.sheet!.toLowerCase())
          : sheetDefs.slice(0, MAX_XLSX_SHEETS).map((def, idx) => ({ ...def, index: idx + 1 }));
      if (input.sheet === undefined && sheetDefs.length > MAX_XLSX_SHEETS) {
        truncated = true;
      }
      const sheets: XlsxSheetSummary[] = [];
      for (const def of filtered) {
        const sheetBytes = parts.get(def.path);
        if (!sheetBytes) continue;
        const inspected = inspectXlsxSheet(sheetBytes, def.index, def.name, sharedStrings);
        if (inspected.truncated) truncated = true;
        sheets.push(inspected.sheet);
      }
      return capInspectResult(
        {
          format: "xlsx",
          relativePath: input.relativePath,
          sheetCount: sheetDefs.length,
          sheets,
          truncated,
        },
        maxBytes,
      );
    },
    catch: (cause) =>
      new OfficeInspectError({
        message: cause instanceof Error ? cause.message : "Failed to inspect office document.",
      }),
  });
});
