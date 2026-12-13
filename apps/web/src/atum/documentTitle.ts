import JSZip from "jszip";
import { checkZipDirectory } from "@t3tools/client-runtime/zip/directory";

const MAX_TITLE_LENGTH = 120;

const GENERIC_TITLES = new Set([
  "untitled",
  "document",
  "presentation",
  "powerpoint presentation",
  "workbook",
  "spreadsheet",
  "slide 1",
  "new thread",
  "output",
  "memo",
  "deck",
  "design",
  "file",
  "new",
  "tmp",
  "temp",
]);

function decodeXmlEntities(value: string): string {
  return value
    .replaceAll("&amp;", "&")
    .replaceAll("&lt;", "<")
    .replaceAll("&gt;", ">")
    .replaceAll("&quot;", '"')
    .replaceAll("&apos;", "'")
    .replace(/&#x([0-9a-fA-F]+);/gu, (_, hex: string) => {
      const code = Number.parseInt(hex, 16);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    })
    .replace(/&#(\d+);/gu, (_, dec: string) => {
      const code = Number.parseInt(dec, 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : "";
    });
}

function stripTags(value: string): string {
  return decodeXmlEntities(value.replace(/<[^<>]*>/gu, " "));
}

export function cleanDocumentTitle(raw: string | null | undefined): string | null {
  if (raw === null || raw === undefined) return null;
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (collapsed.length === 0) return null;
  if (GENERIC_TITLES.has(collapsed.toLowerCase())) return null;
  if (collapsed.length <= MAX_TITLE_LENGTH) return collapsed;
  const slice = collapsed.slice(0, MAX_TITLE_LENGTH);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = lastSpace >= 20 ? slice.slice(0, lastSpace) : slice;
  return trimmed.trim() || null;
}

export function extractDocumentTitleFromText(relativePath: string, source: string): string | null {
  const text = source.slice(0, 32 * 1024);
  const lower = relativePath.toLowerCase();
  if (lower.endsWith(".html") || lower.endsWith(".htm")) {
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(text);
    const fromTitle = cleanDocumentTitle(titleMatch?.[1] ? stripTags(titleMatch[1]) : null);
    if (fromTitle !== null) return fromTitle;
    const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu.exec(text);
    return cleanDocumentTitle(h1Match?.[1] ? stripTags(h1Match[1]) : null);
  }
  if (lower.endsWith(".svg")) {
    const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(text);
    const fromTitle = cleanDocumentTitle(titleMatch?.[1] ? stripTags(titleMatch[1]) : null);
    if (fromTitle !== null) return fromTitle;
    const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text>/iu.exec(text);
    return cleanDocumentTitle(textMatch?.[1] ? stripTags(textMatch[1]) : null);
  }
  if (lower.endsWith(".md") || lower.endsWith(".mdx")) {
    let body = text.replace(/^\uFEFF/u, "");
    if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
      const endIdx = body.indexOf("\n---", 3);
      if (endIdx !== -1) {
        const frontmatter = body.slice(4, endIdx);
        const fmTitle = /^\s*title\s*:\s*(.+)$/imu.exec(frontmatter)?.[1]?.trim();
        if (fmTitle !== undefined) {
          const cleaned = cleanDocumentTitle(fmTitle.replace(/^["']|["']$/gu, ""));
          if (cleaned !== null) return cleaned;
        }
        body = body.slice(endIdx + 4);
      }
    }
    const lines = body.split(/\r?\n/u);
    for (let i = 0; i < lines.length; i += 1) {
      const line = lines[i]?.trim() ?? "";
      if (line.length === 0) continue;
      const atx = /^#\s+(.+?)\s*#*$/u.exec(line);
      if (atx?.[1] !== undefined) {
        const cleaned = cleanDocumentTitle(atx[1]);
        if (cleaned !== null) return cleaned;
      }
      const nextLine = lines[i + 1]?.trim() ?? "";
      if (/^={3,}$/u.test(nextLine)) {
        const cleaned = cleanDocumentTitle(line);
        if (cleaned !== null) return cleaned;
      }
    }
  }
  return null;
}

function extractCoreXmlTitle(xml: string): string | null {
  const match = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/iu.exec(xml);
  return match?.[1] ? cleanDocumentTitle(stripTags(match[1])) : null;
}

function extractPptxSlide1Title(xml: string): string | null {
  let fallback: string | null = null;
  for (const match of xml.matchAll(/<p:sp\b[\s\S]*?<\/p:sp>/giu)) {
    const shape = match[0];
    const texts = [...shape.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/giu)]
      .map((m) => decodeXmlEntities(m[1] ?? ""))
      .join(" ");
    const cleaned = cleanDocumentTitle(texts);
    if (cleaned === null) continue;
    if (/<p:ph\b[^>]*\btype="(?:title|ctrTitle)"/iu.test(shape)) {
      return cleaned;
    }
    fallback ??= cleaned;
  }
  return fallback;
}

function extractDocxFirstHeading(xml: string): string | null {
  let fallback: string | null = null;
  for (const match of xml.matchAll(/<w:p\b[\s\S]*?<\/w:p>/giu)) {
    const para = match[0];
    const texts = [...para.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/giu)]
      .map((m) => decodeXmlEntities(m[1] ?? ""))
      .join("");
    const cleaned = cleanDocumentTitle(texts);
    if (cleaned === null) continue;
    if (/<w:pStyle\b[^>]*w:val="(?:Title|Heading1|Heading 1)"/iu.test(para)) {
      return cleaned;
    }
    fallback ??= cleaned;
  }
  return fallback;
}

function extractXlsxFirstSheetTitle(xml: string): string | null {
  for (const match of xml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/giu)) {
    const name = decodeXmlEntities(match[1] ?? "").trim();
    if (name.length === 0 || /^sheet\s*\d+$/iu.test(name)) continue;
    const cleaned = cleanDocumentTitle(name);
    if (cleaned !== null) return cleaned;
  }
  return null;
}

export const TITLE_ARCHIVE_MAX_BYTES = 16 * 1024 * 1024;

// Use the same streaming JSZip API as officeArchive, reading only the two title candidates.
function titleXml(entry: JSZip.JSZipObject): Promise<string> {
  return new Promise((resolve, reject) => {
    const stream = (
      entry as JSZip.JSZipObject & {
        internalStream(type: "uint8array"): JSZip.JSZipStreamHelper<Uint8Array>;
      }
    ).internalStream("uint8array");
    const decoder = new TextDecoder();
    let text = "";
    let size = 0;
    stream
      .on("data", (chunk: Uint8Array) => {
        size += chunk.length;
        if (size > 2 * 1024 * 1024) {
          stream.pause();
          resolve("");
          return;
        }
        if (text.length < 64 * 1024) text += decoder.decode(chunk, { stream: true });
      })
      .on("error", reject)
      .on("end", () => resolve(text + decoder.decode()))
      .resume();
  });
}

export async function extractDocumentTitleFromOoxmlBytes(
  relativePath: string,
  bytes: ArrayBuffer | Uint8Array,
): Promise<string | null> {
  const lower = relativePath.toLowerCase();
  const kind = lower.endsWith(".pptx")
    ? "pptx"
    : lower.endsWith(".docx")
      ? "docx"
      : lower.endsWith(".xlsx")
        ? "xlsx"
        : null;
  if (kind === null) return null;
  try {
    if (bytes.byteLength > TITLE_ARCHIVE_MAX_BYTES) return null;
    const input = bytes instanceof Uint8Array ? bytes.slice().buffer : bytes;
    if (checkZipDirectory(input, 2048).encrypted) return null;
    const zip = await JSZip.loadAsync(input);
    const coreFile = zip.file("docProps/core.xml");
    if (coreFile) {
      const coreTitle = extractCoreXmlTitle(await titleXml(coreFile));
      if (coreTitle !== null) return coreTitle;
    }
    const fallbackPath =
      kind === "pptx"
        ? "ppt/slides/slide1.xml"
        : kind === "docx"
          ? "word/document.xml"
          : "xl/workbook.xml";
    const fallbackFile = zip.file(fallbackPath);
    if (!fallbackFile) return null;
    const xml = await titleXml(fallbackFile);
    if (kind === "pptx") return extractPptxSlide1Title(xml);
    if (kind === "docx") return extractDocxFirstHeading(xml);
    return extractXlsxFirstSheetTitle(xml);
  } catch {
    return null;
  }
}
