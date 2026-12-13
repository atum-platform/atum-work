/**
 * Read-only comparison for the conflict dialog's "See changes": a Word file compares by
 * paragraph text, a workbook by stored cell (`Sheet!A1: value`), a deck slide by slide
 * (`Slide 2: text`, `Slide 2 notes: text`), anything else by line. Uses the `diff` package the app already ships.
 */
import { diffArrays } from "diff";
import JSZip from "jszip";

const WORD_NS = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";

async function wordParagraphs(bytes: Uint8Array): Promise<ReadonlyArray<string>> {
  const zip = await JSZip.loadAsync(bytes);
  const xml = await zip.file("word/document.xml")?.async("string");
  if (xml === undefined) return [];
  const document = new DOMParser().parseFromString(xml, "application/xml");
  return Array.from(document.getElementsByTagNameNS(WORD_NS, "p"), (paragraph) =>
    Array.from(paragraph.getElementsByTagNameNS(WORD_NS, "*"), (node) =>
      node.localName === "t" ? (node.textContent ?? "") : node.localName === "tab" ? "\t" : "",
    ).join(""),
  );
}

const SHEET_NS = "http://schemas.openxmlformats.org/spreadsheetml/2006/main";
const REL_NS = "http://schemas.openxmlformats.org/officeDocument/2006/relationships";

function xmlChildren(parent: Document | Element, name: string): Element[] {
  return Array.from(parent.getElementsByTagNameNS(SHEET_NS, name));
}

/** One line per stored cell, `Sheet!A1: value` or `Sheet!A1: =formula`, in sheet order. */
async function workbookCells(bytes: Uint8Array): Promise<ReadonlyArray<string>> {
  const zip = await JSZip.loadAsync(bytes);
  const parse = async (path: string) => {
    const xml = await zip.file(path)?.async("string");
    return xml === undefined ? null : new DOMParser().parseFromString(xml, "application/xml");
  };
  const workbook = await parse("xl/workbook.xml");
  const rels = await parse("xl/_rels/workbook.xml.rels");
  if (workbook === null || rels === null) return [];
  const targets = new Map(
    Array.from(rels.getElementsByTagName("Relationship"), (rel) => [
      rel.getAttribute("Id") ?? "",
      rel.getAttribute("Target") ?? "",
    ]),
  );
  const strings = await parse("xl/sharedStrings.xml");
  const shared =
    strings === null
      ? []
      : xmlChildren(strings, "si").map((item) =>
          xmlChildren(item, "t")
            .map((node) => node.textContent ?? "")
            .join(""),
        );
  const lines: string[] = [];
  for (const sheet of xmlChildren(workbook, "sheet")) {
    const target = targets.get(sheet.getAttributeNS(REL_NS, "id") ?? "") ?? "";
    const path = target.startsWith("/") ? target.slice(1) : `xl/${target}`;
    const document = await parse(path);
    if (document === null) continue;
    const name = sheet.getAttribute("name") ?? "";
    for (const cell of xmlChildren(document, "c")) {
      const formula = xmlChildren(cell, "f")[0]?.textContent;
      const value = xmlChildren(cell, "v")[0]?.textContent ?? "";
      const text =
        formula != null && formula.length > 0
          ? `=${formula}`
          : cell.getAttribute("t") === "s"
            ? (shared[Number(value)] ?? "")
            : cell.getAttribute("t") === "inlineStr"
              ? xmlChildren(cell, "t")
                  .map((node) => node.textContent ?? "")
                  .join("")
              : value;
      if (text.length > 0) lines.push(`${name}!${cell.getAttribute("r") ?? ""}: ${text}`);
    }
  }
  return lines;
}

const DRAWING_NS = "http://schemas.openxmlformats.org/drawingml/2006/main";
const PRESENTATION_NS = "http://schemas.openxmlformats.org/presentationml/2006/main";

function partPath(fromPart: string, target: string): string {
  if (target.startsWith("/")) return target.slice(1);
  const parts = fromPart.split("/").slice(0, -1);
  for (const segment of target.split("/")) {
    if (segment === "..") parts.pop();
    else if (segment !== ".") parts.push(segment);
  }
  return parts.join("/");
}

/** One line per text paragraph, `Slide 2: text`, and per notes paragraph, in deck order. */
async function deckLines(bytes: Uint8Array): Promise<ReadonlyArray<string>> {
  const zip = await JSZip.loadAsync(bytes);
  const parse = async (path: string) => {
    const xml = await zip.file(path)?.async("string");
    return xml === undefined ? null : new DOMParser().parseFromString(xml, "application/xml");
  };
  const relsOf = async (part: string) => {
    const slash = part.lastIndexOf("/");
    const rels = await parse(`${part.slice(0, slash)}/_rels/${part.slice(slash + 1)}.rels`);
    return rels === null
      ? []
      : Array.from(rels.getElementsByTagName("Relationship"), (rel) => ({
          id: rel.getAttribute("Id") ?? "",
          type: rel.getAttribute("Type") ?? "",
          target: partPath(part, rel.getAttribute("Target") ?? ""),
        }));
  };
  const paragraphs = (document: Document) =>
    Array.from(document.getElementsByTagNameNS(DRAWING_NS, "p"), (paragraph) =>
      Array.from(
        paragraph.getElementsByTagNameNS(DRAWING_NS, "t"),
        (node) => node.textContent ?? "",
      ).join(""),
    ).filter((text) => text.length > 0);
  const presentation = await parse("ppt/presentation.xml");
  if (presentation === null) return [];
  const rels = await relsOf("ppt/presentation.xml");
  const lines: string[] = [];
  const slideIds = Array.from(presentation.getElementsByTagNameNS(PRESENTATION_NS, "sldId"));
  for (const [index, slideId] of slideIds.entries()) {
    const relId = slideId.getAttributeNS(REL_NS, "id") ?? "";
    const target = rels.find((rel) => rel.id === relId)?.target;
    const slide = target === undefined ? null : await parse(target);
    if (slide === null || target === undefined) continue;
    for (const text of paragraphs(slide)) lines.push(`Slide ${index + 1}: ${text}`);
    const notesPart = (await relsOf(target)).find((rel) => rel.type.endsWith("/notesSlide"));
    const notes = notesPart === undefined ? null : await parse(notesPart.target);
    if (notes !== null) {
      for (const text of paragraphs(notes)) lines.push(`Slide ${index + 1} notes: ${text}`);
    }
  }
  return lines;
}

export async function comparableLines(
  relativePath: string,
  bytes: Uint8Array,
): Promise<ReadonlyArray<string>> {
  if (/\.docx$/i.test(relativePath)) {
    return wordParagraphs(bytes).catch(() => []);
  }
  if (/\.xlsx$/i.test(relativePath)) {
    return workbookCells(bytes).catch(() => []);
  }
  if (/\.pptx$/i.test(relativePath)) {
    return deckLines(bytes).catch(() => []);
  }
  return new TextDecoder().decode(bytes).split(/\r?\n/);
}

export interface WorkCompareLine {
  readonly text: string;
  /** `changed` lines exist only on this side. */
  readonly changed: boolean;
}

export interface WorkComparison {
  readonly mine: ReadonlyArray<WorkCompareLine>;
  readonly disk: ReadonlyArray<WorkCompareLine>;
}

export function compareLines(
  mine: ReadonlyArray<string>,
  disk: ReadonlyArray<string>,
): WorkComparison {
  const left: WorkCompareLine[] = [];
  const right: WorkCompareLine[] = [];
  for (const part of diffArrays([...mine], [...disk])) {
    for (const text of part.value) {
      if (!part.added) left.push({ text, changed: part.removed === true });
      if (!part.removed) right.push({ text, changed: part.added === true });
    }
  }
  return { mine: left, disk: right };
}
