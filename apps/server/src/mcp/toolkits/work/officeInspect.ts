import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import {
  type OoxmlXmlNode,
  parseOoxmlXml,
  readOoxmlZipXmlEntries,
  resolveDocxMainPartPath,
  resolvePptxSlideRelations,
  resolvePptxSlides,
  resolveXlsxWorkbook,
  withoutNotesPagePlaceholders,
  xlsxCellColumnIndex,
  xmlAll,
  xmlChildren,
  xstringText,
} from "../../../ooxml.ts";

export const OFFICE_INSPECT_MAX_OUTPUT_BYTES = 24_000;
const MAX_ZIP_ENTRIES = 512;
const MAX_XML_PART_BYTES = 8 * 1024 * 1024;
const MAX_TOTAL_EXPANDED_BYTES = 64 * 1024 * 1024;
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

const collectText = (node: OoxmlXmlNode, textTag: string): string => {
  const parts: string[] = [];
  const walk = (current: OoxmlXmlNode) => {
    for (const child of current.children) {
      if (typeof child === "string") continue;
      if (child.name === textTag) {
        for (const inner of child.children) {
          if (typeof inner === "string") parts.push(inner);
        }
      } else if (child.name === "tab") {
        parts.push("\t");
      } else if (child.name === "br") {
        parts.push("\n");
      } else {
        walk(child);
      }
    }
  };
  walk(node);
  return parts.join("");
};

const collectParagraphTexts = (node: OoxmlXmlNode): string[] => {
  const out: string[] = [];
  for (const p of xmlAll(node, "p")) {
    const trimmed = collectText(p, "t").trim();
    if (trimmed.length > 0) out.push(trimmed);
  }
  return out;
};

function inspectPptxSlide(
  slideRoot: OoxmlXmlNode,
  index: number,
  layoutRoot: OoxmlXmlNode | undefined,
  notesRoots: ReadonlyArray<OoxmlXmlNode>,
): { readonly slide: PptxSlideSummary; readonly truncated: boolean } {
  let truncated = false;
  const titleParts: string[] = [];
  const textBlocks: string[] = [];

  const pushParagraph = (paragraph: OoxmlXmlNode, isTitle: boolean) => {
    const trimmed = collectText(paragraph, "t").trim();
    if (trimmed.length === 0) return;
    if (isTitle) {
      titleParts.push(trimmed);
    }
    if (textBlocks.length < MAX_TEXT_BLOCKS_PER_SLIDE) {
      const cut = truncateChars(trimmed, 400);
      if (cut.cut) truncated = true;
      textBlocks.push(cut.text);
    } else {
      truncated = true;
    }
  };

  const walkSlide = (node: OoxmlXmlNode, inTitleShape: boolean) => {
    for (const child of xmlChildren(node)) {
      if (child.name === "sp") {
        const phType = (xmlAll(child, "ph").next().value?.attrs.type ?? "").toLowerCase();
        const isTitle = phType === "title" || phType === "ctrtitle";
        walkSlide(child, isTitle);
      } else if (child.name === "p") {
        pushParagraph(child, inTitleShape);
      } else {
        walkSlide(child, inTitleShape);
      }
    }
  };
  walkSlide(slideRoot, false);

  const layoutName =
    layoutRoot !== undefined
      ? xmlAll(layoutRoot, "cSld").next().value?.attrs.name?.trim() || undefined
      : undefined;

  const rawTitle = titleParts.join(" ").trim();
  const title = rawTitle.length > 0 ? truncateChars(rawTitle, 240).text : undefined;

  const noteLines: string[] = [];
  for (const notesRoot of notesRoots) {
    const cleaned = withoutNotesPagePlaceholders(notesRoot);
    noteLines.push(...collectParagraphTexts(cleaned));
  }
  const rawNotes = noteLines.join("\n").trim();
  let notes: string | undefined;
  if (rawNotes.length > 0) {
    const cutNotes = truncateChars(rawNotes, 600);
    if (cutNotes.cut) truncated = true;
    notes = cutNotes.text;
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

function inspectDocxDocument(relativePath: string, docRoot: OoxmlXmlNode): DocxInspectResult {
  let truncated = false;
  const headings: DocxHeadingSummary[] = [];
  const paragraphs: string[] = [];
  const tables: DocxTableSummary[] = [];
  let headingCount = 0;
  let paragraphCount = 0;
  let tableCount = 0;

  const walkBody = (node: OoxmlXmlNode) => {
    for (const child of xmlChildren(node)) {
      if (child.name === "tbl") {
        tableCount += 1;
        if (tables.length < MAX_DOCX_TABLES) {
          const rows: string[][] = [];
          for (const tr of xmlAll(child, "tr")) {
            const row: string[] = [];
            for (const tc of xmlAll(tr, "tc")) {
              const cellText = truncateChars(
                collectParagraphTexts(tc).join(" ").trim(),
                MAX_CELL_CHARS,
              );
              if (cellText.cut) truncated = true;
              if (row.length < MAX_XLSX_COLS) {
                row.push(cellText.text);
              } else {
                truncated = true;
              }
            }
            rows.push(row);
          }
          const rowCount = rows.length;
          const columnCount = rows.reduce((max, row) => Math.max(max, row.length), 0);
          const headers = rows[0] ?? [];
          const sampleRows = rows.slice(1, 1 + MAX_DOCX_TABLE_ROWS);
          if (rows.length > 1 + MAX_DOCX_TABLE_ROWS) truncated = true;
          tables.push({ rowCount, columnCount, headers, sampleRows });
        } else {
          truncated = true;
        }
      } else if (child.name === "p") {
        const text = collectText(child, "t").trim();
        if (text.length === 0) continue;
        const style = xmlAll(child, "pStyle").next().value?.attrs.val ?? "";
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
      } else {
        walkBody(child);
      }
    }
  };

  walkBody(docRoot);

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

function inspectXlsxSheet(
  sheetRoot: OoxmlXmlNode,
  index: number,
  name: string,
  sharedStrings: ReadonlyArray<string>,
): { readonly sheet: XlsxSheetSummary; readonly truncated: boolean } {
  let truncated = false;
  const dimension = xmlAll(sheetRoot, "dimension").next().value?.attrs.ref?.trim() || undefined;
  let rowCount = 0;
  let columnCount = 0;
  const capturedRows: string[][] = [];
  const formulaErrors: string[] = [];

  for (const row of xmlAll(sheetRoot, "row")) {
    rowCount += 1;
    const rowCells: string[] = [];
    for (const cell of xmlChildren(row).filter((node) => node.name === "c")) {
      const cellRef = cell.attrs.r;
      const cellType = cell.attrs.t;
      const valueNode = xmlAll(cell, "v").next().value;
      let resolved = "";
      if (cellType === "s") {
        const raw = valueNode ? [...xstringText(valueNode)].join("").trim() : "";
        const idx = Number.parseInt(raw, 10);
        resolved = Number.isInteger(idx) && idx >= 0 ? (sharedStrings[idx] ?? "") : "";
      } else if (cellType === "inlineStr") {
        resolved = [...xstringText(cell)].join("");
      } else if (cellType === "b") {
        const raw = valueNode ? [...xstringText(valueNode)].join("").trim() : "";
        resolved = raw === "1" ? "TRUE" : "FALSE";
      } else if (valueNode) {
        resolved = [...xstringText(valueNode)].join("");
      }
      const trimmed = resolved.trim();
      if (
        (cellType === "e" || FORMULA_ERROR_TOKENS.has(trimmed)) &&
        trimmed.length > 0 &&
        formulaErrors.length < 25
      ) {
        formulaErrors.push(cellRef ? `${cellRef}: ${trimmed}` : trimmed);
      }
      const colIdx = xlsxCellColumnIndex(cellRef);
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
    }
    if (capturedRows.length < MAX_XLSX_SAMPLE_ROWS + 1) {
      capturedRows.push(rowCells);
    } else {
      truncated = true;
    }
  }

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
  const files = yield* Effect.tryPromise({
    try: () =>
      readOoxmlZipXmlEntries(input.bytes, {
        maxEntries: MAX_ZIP_ENTRIES,
        maxExpandedBytes: MAX_TOTAL_EXPANDED_BYTES,
        maxEntryBytes: MAX_XML_PART_BYTES,
        entryFilter: (name) => name.endsWith(".xml") || name.endsWith(".rels"),
        verifyCrc32: true,
        boundAllEntries: true,
      }),
    catch: (cause) =>
      new OfficeInspectError({
        message: cause instanceof Error ? cause.message : "Failed to read office archive.",
      }),
  });

  const parsedCache = new Map<string, OoxmlXmlNode>();
  const readXml = (name: string): OoxmlXmlNode => {
    const cached = parsedCache.get(name);
    if (cached !== undefined) return cached;
    const raw = files.get(name);
    if (raw === undefined) {
      throw new Error(`Archive is missing ${name}.`);
    }
    const parsed = parseOoxmlXml(raw, { rejectDoctype: true });
    parsedCache.set(name, parsed);
    return parsed;
  };

  return yield* Effect.try({
    try: () => {
      if (input.format === "pptx") {
        if (!files.has("ppt/presentation.xml")) {
          throw new Error("PPTX archive is missing ppt/presentation.xml.");
        }
        const resolvedSlides = resolvePptxSlides(files, readXml).filter(
          (entry): entry is typeof entry & { readonly targetPath: string } =>
            entry.targetPath !== undefined && files.has(entry.targetPath),
        );
        let truncated = false;
        const selectedEntries =
          input.slide !== undefined
            ? resolvedSlides.filter((entry) => entry.index === input.slide)
            : resolvedSlides.slice(0, MAX_SLIDES_DEFAULT);
        if (input.slide === undefined && resolvedSlides.length > MAX_SLIDES_DEFAULT) {
          truncated = true;
        }
        const slides: PptxSlideSummary[] = [];
        for (const entry of selectedEntries) {
          const slideRoot = readXml(entry.targetPath);
          const slideRels = resolvePptxSlideRelations(entry.targetPath, files, readXml);
          const layoutRoot =
            slideRels.layoutPath !== undefined && files.has(slideRels.layoutPath)
              ? readXml(slideRels.layoutPath)
              : undefined;
          const notesRoots = slideRels.notesPaths
            .filter((notesPath) => files.has(notesPath))
            .map((notesPath) => readXml(notesPath));
          const inspected = inspectPptxSlide(slideRoot, entry.index, layoutRoot, notesRoots);
          if (inspected.truncated) truncated = true;
          slides.push(inspected.slide);
        }
        return capInspectResult(
          {
            format: "pptx",
            relativePath: input.relativePath,
            slideCount: resolvedSlides.length,
            slides,
            truncated,
          },
          maxBytes,
        );
      }

      if (input.format === "docx") {
        const mainPart = resolveDocxMainPartPath(files, readXml);
        if (!files.has(mainPart)) {
          throw new Error(`DOCX archive is missing ${mainPart}.`);
        }
        return capInspectResult(
          inspectDocxDocument(input.relativePath, readXml(mainPart)),
          maxBytes,
        );
      }

      if (!files.has("xl/workbook.xml")) {
        throw new Error("XLSX archive is missing xl/workbook.xml.");
      }
      const workbookInfo = resolveXlsxWorkbook(files, readXml);
      const sharedStrings = files.has(workbookInfo.sharedStringsPath)
        ? [...xmlAll(readXml(workbookInfo.sharedStringsPath), "si")].map((si) =>
            [...xstringText(si)].join(""),
          )
        : [];
      const sheetDefs = workbookInfo.sheets.filter(
        (def): def is typeof def & { readonly targetPath: string } =>
          def.targetPath !== undefined && files.has(def.targetPath),
      );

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
        const inspected = inspectXlsxSheet(
          readXml(def.targetPath),
          def.index,
          def.name,
          sharedStrings,
        );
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
