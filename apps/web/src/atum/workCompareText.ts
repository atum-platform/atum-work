/**
 * Read-only comparison for the conflict dialog's "See changes": a Word file compares by
 * paragraph text, anything else by line. Uses the `diff` package the app already ships.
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

export async function comparableLines(
  relativePath: string,
  bytes: Uint8Array,
): Promise<ReadonlyArray<string>> {
  if (/\.docx$/i.test(relativePath)) {
    return wordParagraphs(bytes).catch(() => []);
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
