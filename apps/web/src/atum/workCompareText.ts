/**
 * Read-only comparison for the conflict dialog's "See changes": a Word file compares by
 * paragraph text, a workbook by stored cell (`Sheet!A1: value`), anything else by line. Uses the `diff` package the app already ships.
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
