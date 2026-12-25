// oxlint-disable effecttsgo/node-builtin-import -- Reads bounded workspace deliverable files to extract human document titles.
import * as NodePath from "node:path";
import type * as NodeStream from "node:stream";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";
import * as Yauzl from "yauzl";

class DocumentTitleReadError extends Schema.TaggedError<DocumentTitleReadError>()(
  "DocumentTitleReadError",
  {
    detail: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {}

const MAX_DOCUMENT_TITLE_READ_BYTES = 16 * 1024 * 1024;
const MAX_XML_ENTRY_BYTES = 2 * 1024 * 1024;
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

const GENERIC_BASENAME_STEM =
  /^(?:untitled|output|document|deck|presentation|workbook|memo|design|file|new|tmp|temp|copy|final)(?:[ _-]?\d+)?$/iu;

const decodeXmlEntities = (value: string): string =>
  value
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

const stripHtmlTags = (value: string): string =>
  decodeXmlEntities(value.replace(/<[^<>]*>/gu, " "));

export function cleanExtractedDocumentTitle(raw: string | null | undefined): string | undefined {
  if (raw === null || raw === undefined) return undefined;
  const collapsed = raw.replace(/\s+/gu, " ").trim();
  if (collapsed.length === 0) return undefined;
  if (GENERIC_TITLES.has(collapsed.toLowerCase())) return undefined;
  if (collapsed.length <= MAX_TITLE_LENGTH) return collapsed;
  const slice = collapsed.slice(0, MAX_TITLE_LENGTH);
  const lastSpace = slice.lastIndexOf(" ");
  const trimmed = lastSpace >= 20 ? slice.slice(0, lastSpace) : slice;
  return trimmed.trim() || undefined;
}

export function humanizeDeliverableBasename(relativePath: string): string | undefined {
  const base = NodePath.basename(relativePath).trim();
  if (base.length === 0) return undefined;
  const ext = NodePath.extname(base);
  const stem = ext.length > 0 && ext.length < base.length ? base.slice(0, -ext.length) : base;
  const normalized = stem.replace(/[_-]+/gu, " ").replace(/\s+/gu, " ").trim();
  if (normalized.length === 0 || GENERIC_BASENAME_STEM.test(normalized)) return undefined;
  return cleanExtractedDocumentTitle(normalized);
}

const extractHtmlTitle = (text: string): string | undefined => {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(text);
  const fromTitle = cleanExtractedDocumentTitle(
    titleMatch?.[1] !== undefined ? stripHtmlTags(titleMatch[1]) : undefined,
  );
  if (fromTitle !== undefined) return fromTitle;
  const h1Match = /<h1\b[^>]*>([\s\S]*?)<\/h1>/iu.exec(text);
  return cleanExtractedDocumentTitle(
    h1Match?.[1] !== undefined ? stripHtmlTags(h1Match[1]) : undefined,
  );
};

const extractSvgTitle = (text: string): string | undefined => {
  const titleMatch = /<title\b[^>]*>([\s\S]*?)<\/title>/iu.exec(text);
  const fromTitle = cleanExtractedDocumentTitle(
    titleMatch?.[1] !== undefined ? stripHtmlTags(titleMatch[1]) : undefined,
  );
  if (fromTitle !== undefined) return fromTitle;
  const textMatch = /<text\b[^>]*>([\s\S]*?)<\/text>/iu.exec(text);
  return cleanExtractedDocumentTitle(
    textMatch?.[1] !== undefined ? stripHtmlTags(textMatch[1]) : undefined,
  );
};

const extractMarkdownTitle = (text: string): string | undefined => {
  let body = text.replace(/^\uFEFF/u, "");
  if (body.startsWith("---\n") || body.startsWith("---\r\n")) {
    const endIdx = body.indexOf("\n---", 3);
    if (endIdx !== -1) {
      const frontmatter = body.slice(4, endIdx);
      const fmTitle = /^\s*title\s*:\s*(.+)$/imu.exec(frontmatter)?.[1]?.trim();
      if (fmTitle !== undefined) {
        const unquoted = fmTitle.replace(/^["']|["']$/gu, "");
        const cleaned = cleanExtractedDocumentTitle(unquoted);
        if (cleaned !== undefined) return cleaned;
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
      const cleaned = cleanExtractedDocumentTitle(atx[1]);
      if (cleaned !== undefined) return cleaned;
    }
    const nextLine = lines[i + 1]?.trim() ?? "";
    if (/^={3,}$/u.test(nextLine)) {
      const cleaned = cleanExtractedDocumentTitle(line);
      if (cleaned !== undefined) return cleaned;
    }
  }
  return undefined;
};

const extractPdfTitle = (bytes: Uint8Array): string | undefined => {
  const sample = Buffer.from(bytes.subarray(0, Math.min(bytes.byteLength, 32 * 1024))).toString(
    "latin1",
  );
  const xmpMatch = /<dc:title\b[^>]*>[\s\S]*?<rdf:li\b[^>]*>([\s\S]*?)<\/rdf:li>/iu.exec(sample);
  if (xmpMatch?.[1] !== undefined) {
    const cleaned = cleanExtractedDocumentTitle(stripHtmlTags(xmpMatch[1]));
    if (cleaned !== undefined) return cleaned;
  }
  const infoMatch = /\/Title\s*\(([^()\\]*(?:\\.[^()\\]*)*)\)/u.exec(sample);
  if (infoMatch?.[1] !== undefined) {
    const unescaped = infoMatch[1].replace(/\\([()\\])/gu, "$1");
    const cleaned = cleanExtractedDocumentTitle(unescaped);
    if (cleaned !== undefined) return cleaned;
  }
  return undefined;
};

const extractCoreXmlTitle = (xml: string): string | undefined => {
  const match = /<dc:title\b[^>]*>([\s\S]*?)<\/dc:title>/iu.exec(xml);
  if (match?.[1] === undefined) return undefined;
  return cleanExtractedDocumentTitle(stripHtmlTags(match[1]));
};

const extractPptxSlide1Title = (xml: string): string | undefined => {
  const shapePattern = /<p:sp\b[\s\S]*?<\/p:sp>/giu;
  let fallback: string | undefined;
  for (const match of xml.matchAll(shapePattern)) {
    const shape = match[0];
    const texts = [...shape.matchAll(/<a:t\b[^>]*>([\s\S]*?)<\/a:t>/giu)]
      .map((m) => decodeXmlEntities(m[1] ?? ""))
      .join(" ");
    const cleaned = cleanExtractedDocumentTitle(texts);
    if (cleaned === undefined) continue;
    if (/<p:ph\b[^>]*\btype="(?:title|ctrTitle)"/iu.test(shape)) {
      return cleaned;
    }
    fallback ??= cleaned;
  }
  return fallback;
};

const extractDocxFirstHeading = (xml: string): string | undefined => {
  const paraPattern = /<w:p\b[\s\S]*?<\/w:p>/giu;
  let fallback: string | undefined;
  for (const match of xml.matchAll(paraPattern)) {
    const para = match[0];
    const texts = [...para.matchAll(/<w:t\b[^>]*>([\s\S]*?)<\/w:t>/giu)]
      .map((m) => decodeXmlEntities(m[1] ?? ""))
      .join("");
    const cleaned = cleanExtractedDocumentTitle(texts);
    if (cleaned === undefined) continue;
    if (/<w:pStyle\b[^>]*w:val="(?:Title|Heading1|Heading 1)"/iu.test(para)) {
      return cleaned;
    }
    fallback ??= cleaned;
  }
  return fallback;
};

const extractXlsxFirstSheetTitle = (xml: string): string | undefined => {
  for (const match of xml.matchAll(/<sheet\b[^>]*\bname="([^"]+)"/giu)) {
    const name = decodeXmlEntities(match[1] ?? "").trim();
    if (name.length === 0 || /^sheet\s*\d+$/iu.test(name)) continue;
    const cleaned = cleanExtractedDocumentTitle(name);
    if (cleaned !== undefined) return cleaned;
  }
  return undefined;
};

const openZipBuffer = Effect.fn("workDocumentTitle.openZipBuffer")(function* <E>(
  source: Buffer,
  makeError: (detail: string, cause: unknown) => E,
) {
  const opened = yield* Effect.acquireRelease(
    Effect.callback<
      {
        readonly zip: Yauzl.ZipFile;
        readonly error: () => E | undefined;
        readonly close: Effect.Effect<void>;
      },
      E
    >((resume) => {
      Yauzl.fromBuffer(
        source,
        {
          lazyEntries: true,
          autoClose: false,
          validateEntrySizes: true,
          strictFileNames: true,
        },
        (error, zip) => {
          if (error || !zip) {
            resume(Effect.fail(makeError("Could not open the verified archive.", error)));
            return;
          }
          let archiveError: E | undefined;
          zip.on("error", (cause: unknown) => {
            archiveError = makeError("The archive could not be read.", cause);
          });
          resume(
            Effect.succeed({
              zip,
              error: () => archiveError,
              close: Effect.sync(() => zip.close()),
            }),
          );
        },
      );
    }),
    (entry) => entry.close,
  );

  const next = Effect.callback<Yauzl.Entry | null, E>((resume) => {
    const existingError = opened.error();
    if (existingError !== undefined) {
      resume(Effect.fail(existingError));
      return;
    }
    const onEntry = (entry: Yauzl.Entry) => {
      cleanup();
      resume(Effect.succeed(entry));
    };
    const onEnd = () => {
      cleanup();
      resume(Effect.succeed(null));
    };
    const onError = (cause: unknown) => {
      cleanup();
      resume(Effect.fail(makeError("The archive could not be read.", cause)));
    };
    const cleanup = () => {
      opened.zip.removeListener("entry", onEntry);
      opened.zip.removeListener("end", onEnd);
      opened.zip.removeListener("error", onError);
    };
    opened.zip.once("entry", onEntry);
    opened.zip.once("end", onEnd);
    opened.zip.once("error", onError);
    opened.zip.readEntry();
  });

  const streamEntry = (entry: Yauzl.Entry) =>
    Effect.callback<NodeStream.Readable, E>((resume) => {
      opened.zip.openReadStream(entry, (error, stream) => {
        if (error || !stream) {
          resume(Effect.fail(makeError(`Could not read ${entry.fileName}.`, error)));
          return;
        }
        resume(Effect.succeed(stream));
      });
    });

  return { next, streamEntry };
});

const readOoxmlTitleEntries = (bytes: Uint8Array, wantedEntries: ReadonlySet<string>) =>
  Effect.scoped(
    Effect.gen(function* () {
      const archive = yield* openZipBuffer(
        Buffer.from(bytes),
        (detail, cause) => new DocumentTitleReadError({ detail, cause }),
      );
      const contents = new Map<string, string>();
      for (let index = 0; index < 2048 && contents.size < wantedEntries.size; index++) {
        const entry = yield* archive.next;
        if (entry === null) break;
        const normalized = entry.fileName.replace(/^\.\//u, "");
        if (
          contents.has(normalized) ||
          !wantedEntries.has(normalized) ||
          entry.uncompressedSize > MAX_XML_ENTRY_BYTES
        ) {
          continue;
        }
        const stream = yield* archive.streamEntry(entry);
        const text = yield* Effect.tryPromise({
          try: () =>
            new Promise<string>((resolve, reject) => {
              const chunks: Buffer[] = [];
              let total = 0;
              stream.on("data", (chunk: Buffer | string) => {
                const buf = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
                total += buf.byteLength;
                if (total > MAX_XML_ENTRY_BYTES) {
                  stream.destroy();
                  reject(new DocumentTitleReadError({ detail: "XML entry exceeds limit" }));
                  return;
                }
                chunks.push(buf);
              });
              stream.on("error", reject);
              stream.on("end", () => resolve(Buffer.concat(chunks).toString("utf8")));
            }),
          catch: (cause) =>
            new DocumentTitleReadError({ detail: "Failed to read OOXML entry", cause }),
        });
        contents.set(normalized, text);
      }
      return contents;
    }),
  ).pipe(Effect.orElseSucceed(() => new Map<string, string>()));

export const extractDocumentTitleFromBytes = Effect.fn("Work.extractDocumentTitleFromBytes")(
  function* (relativePath: string, bytes: Uint8Array): Effect.fn.Return<string | undefined> {
    if (bytes.byteLength === 0 || bytes.byteLength > MAX_DOCUMENT_TITLE_READ_BYTES)
      return undefined;
    const ext = NodePath.extname(relativePath).toLowerCase();
    if (ext === ".pptx" || ext === ".docx" || ext === ".xlsx") {
      const fallbackEntry =
        ext === ".pptx"
          ? "ppt/slides/slide1.xml"
          : ext === ".docx"
            ? "word/document.xml"
            : "xl/workbook.xml";
      const entries = yield* readOoxmlTitleEntries(
        bytes,
        new Set(["docProps/core.xml", fallbackEntry]),
      );
      const coreXml = entries.get("docProps/core.xml");
      const fromCore =
        coreXml !== undefined ? extractCoreXmlTitle(coreXml.slice(0, 32 * 1024)) : undefined;
      if (fromCore !== undefined) return fromCore;
      const bodyXml = entries.get(fallbackEntry);
      if (bodyXml === undefined) return undefined;
      if (ext === ".pptx") return extractPptxSlide1Title(bodyXml.slice(0, 64 * 1024));
      if (ext === ".docx") return extractDocxFirstHeading(bodyXml.slice(0, 64 * 1024));
      return extractXlsxFirstSheetTitle(bodyXml);
    }
    if (ext === ".html" || ext === ".htm") {
      return extractHtmlTitle(Buffer.from(bytes.subarray(0, 32 * 1024)).toString("utf8"));
    }
    if (ext === ".svg") {
      return extractSvgTitle(Buffer.from(bytes.subarray(0, 32 * 1024)).toString("utf8"));
    }
    if (ext === ".md" || ext === ".mdx") {
      return extractMarkdownTitle(Buffer.from(bytes.subarray(0, 32 * 1024)).toString("utf8"));
    }
    if (ext === ".pdf") {
      return extractPdfTitle(bytes);
    }
    return undefined;
  },
);
