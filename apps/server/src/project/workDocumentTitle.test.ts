import { assert, describe, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { prepareWorkAuthoringContext } from "./workDeliverable.ts";
import { extractDocumentTitleFromBytes, humanizeDeliverableBasename } from "./workDocumentTitle.ts";

const crc32Table = (() => {
  const table = new Uint32Array(256);
  for (let i = 0; i < 256; i += 1) {
    let value = i;
    for (let bit = 0; bit < 8; bit += 1) {
      value = (value & 1) !== 0 ? 0xedb88320 ^ (value >>> 1) : value >>> 1;
    }
    table[i] = value >>> 0;
  }
  return table;
})();

const crc32 = (data: Buffer): number => {
  let crc = 0xffffffff;
  for (const byte of data) {
    crc = crc32Table[(crc ^ byte) & 0xff]! ^ (crc >>> 8);
  }
  return (crc ^ 0xffffffff) >>> 0;
};

const makeStoredZip = (files: Readonly<Record<string, string>>): Uint8Array => {
  const localParts: Buffer[] = [];
  const centralParts: Buffer[] = [];
  let offset = 0;
  for (const [entryPath, content] of Object.entries(files)) {
    const name = Buffer.from(entryPath, "utf8");
    const data = Buffer.from(content, "utf8");
    const checksum = crc32(data);

    const localHeader = Buffer.alloc(30);
    localHeader.writeUInt32LE(0x04034b50, 0);
    localHeader.writeUInt16LE(20, 4);
    localHeader.writeUInt16LE(0, 6);
    localHeader.writeUInt16LE(0, 8);
    localHeader.writeUInt16LE(0, 10);
    localHeader.writeUInt16LE(0, 12);
    localHeader.writeUInt32LE(checksum, 14);
    localHeader.writeUInt32LE(data.length, 18);
    localHeader.writeUInt32LE(data.length, 22);
    localHeader.writeUInt16LE(name.length, 26);
    localHeader.writeUInt16LE(0, 28);
    localParts.push(localHeader, name, data);

    const centralHeader = Buffer.alloc(46);
    centralHeader.writeUInt32LE(0x02014b50, 0);
    centralHeader.writeUInt16LE(20, 4);
    centralHeader.writeUInt16LE(20, 6);
    centralHeader.writeUInt16LE(0, 8);
    centralHeader.writeUInt16LE(0, 10);
    centralHeader.writeUInt16LE(0, 12);
    centralHeader.writeUInt16LE(0, 14);
    centralHeader.writeUInt32LE(checksum, 16);
    centralHeader.writeUInt32LE(data.length, 20);
    centralHeader.writeUInt32LE(data.length, 24);
    centralHeader.writeUInt16LE(name.length, 28);
    centralHeader.writeUInt16LE(0, 30);
    centralHeader.writeUInt16LE(0, 32);
    centralHeader.writeUInt16LE(0, 34);
    centralHeader.writeUInt16LE(0, 36);
    centralHeader.writeUInt32LE(0, 38);
    centralHeader.writeUInt32LE(offset, 42);
    centralParts.push(centralHeader, name);

    offset += localHeader.length + name.length + data.length;
  }

  const centralDirectory = Buffer.concat(centralParts);
  const eocd = Buffer.alloc(22);
  eocd.writeUInt32LE(0x06054b50, 0);
  eocd.writeUInt16LE(0, 4);
  eocd.writeUInt16LE(0, 6);
  eocd.writeUInt16LE(Object.keys(files).length, 8);
  eocd.writeUInt16LE(Object.keys(files).length, 10);
  eocd.writeUInt32LE(centralDirectory.length, 12);
  eocd.writeUInt32LE(offset, 16);
  eocd.writeUInt16LE(0, 20);

  return Buffer.concat([...localParts, centralDirectory, eocd]);
};

describe("workDocumentTitle & D5 human naming guidance", () => {
  it.effect("extracts dc:title from OOXML core properties across pptx, docx, and xlsx", () =>
    Effect.gen(function* () {
      const coreXml = `<?xml version="1.0" encoding="UTF-8"?>
        <cp:coreProperties xmlns:cp="http://schemas.openxmlformats.org/package/2006/metadata/core-properties"
          xmlns:dc="http://purl.org/dc/elements/1.1/">
          <dc:title>Q4 Investor Pitch &amp; Outlook</dc:title>
        </cp:coreProperties>`;

      const pptxBytes = makeStoredZip({ "docProps/core.xml": coreXml });
      const docxBytes = makeStoredZip({ "docProps/core.xml": coreXml });
      const xlsxBytes = makeStoredZip({ "docProps/core.xml": coreXml });

      assert.equal(
        yield* extractDocumentTitleFromBytes("Deck.pptx", pptxBytes),
        "Q4 Investor Pitch & Outlook",
      );
      assert.equal(
        yield* extractDocumentTitleFromBytes("Memo.docx", docxBytes),
        "Q4 Investor Pitch & Outlook",
      );
      assert.equal(
        yield* extractDocumentTitleFromBytes("Workbook.xlsx", xlsxBytes),
        "Q4 Investor Pitch & Outlook",
      );
    }),
  );

  it.effect(
    "falls back to first slide title, DOCX heading, or XLSX sheet when core title is absent or generic",
    () =>
      Effect.gen(function* () {
        const genericCore = `<cp:coreProperties xmlns:dc="http://purl.org/dc/elements/1.1/"><dc:title>PowerPoint Presentation</dc:title></cp:coreProperties>`;
        const pptxBytes = makeStoredZip({
          "docProps/core.xml": genericCore,
          "ppt/slides/slide1.xml": `<p:sld><p:cSld><p:spTree>
            <p:sp><p:nvSpPr><p:nvPr><p:ph type="ctrTitle"/></p:nvPr></p:nvSpPr><p:txBody><a:p><a:r><a:t>Series B Roadmap</a:t></a:r></a:p></p:txBody></p:sp>
          </p:spTree></p:cSld></p:sld>`,
        });
        assert.equal(
          yield* extractDocumentTitleFromBytes("Deck.pptx", pptxBytes),
          "Series B Roadmap",
        );

        const docxBytes = makeStoredZip({
          "word/document.xml": `<w:document><w:body>
            <w:p><w:pPr><w:pStyle w:val="Heading1"/></w:pPr><w:r><w:t>Annual Operating Plan</w:t></w:r></w:p>
          </w:body></w:document>`,
        });
        assert.equal(
          yield* extractDocumentTitleFromBytes("Memo.docx", docxBytes),
          "Annual Operating Plan",
        );

        const xlsxBytes = makeStoredZip({
          "xl/workbook.xml": `<workbook><sheets><sheet name="Sheet1" sheetId="1"/><sheet name="Q4 Forecast" sheetId="2"/></sheets></workbook>`,
        });
        assert.equal(
          yield* extractDocumentTitleFromBytes("Workbook.xlsx", xlsxBytes),
          "Q4 Forecast",
        );
      }),
  );

  it.effect("extracts titles from HTML, SVG, Markdown frontmatter/H1, and PDF metadata", () =>
    Effect.gen(function* () {
      const html = new TextEncoder().encode(
        "<html><head><title>Launch Deck</title></head><body><h1>Fallback</h1></body></html>",
      );
      assert.equal(yield* extractDocumentTitleFromBytes("Design.html", html), "Launch Deck");

      const htmlH1 = new TextEncoder().encode(
        "<html><head><title>Document</title></head><body><h1>Product Launch Brief</h1></body></html>",
      );
      assert.equal(
        yield* extractDocumentTitleFromBytes("Design.html", htmlH1),
        "Product Launch Brief",
      );

      const svg = new TextEncoder().encode("<svg><title>Architecture Diagram</title></svg>");
      assert.equal(yield* extractDocumentTitleFromBytes("Design.svg", svg), "Architecture Diagram");

      const mdFrontmatter = new TextEncoder().encode(
        '---\ntitle: "Q4 Strategy Memo"\n---\n# Ignored\n',
      );
      assert.equal(
        yield* extractDocumentTitleFromBytes("notes.md", mdFrontmatter),
        "Q4 Strategy Memo",
      );

      const mdH1 = new TextEncoder().encode("# Engineering Review\n\nDetails...");
      assert.equal(yield* extractDocumentTitleFromBytes("notes.md", mdH1), "Engineering Review");

      const pdf = new TextEncoder().encode(
        "%PDF-1.7\n1 0 obj << /Title (Board Pack Q4) >> endobj\n",
      );
      assert.equal(yield* extractDocumentTitleFromBytes("pack.pdf", pdf), "Board Pack Q4");
    }),
  );

  it.effect("skips malformed and oversized document titles without failing settlement", () =>
    Effect.gen(function* () {
      assert.equal(
        yield* extractDocumentTitleFromBytes(
          "deck.html",
          Buffer.from("<title>Plan&#x110000;</title>"),
        ),
        "Plan",
      );
      assert.isUndefined(
        yield* extractDocumentTitleFromBytes("broken.pptx", Buffer.from("not a zip")),
      );
      assert.isUndefined(
        yield* extractDocumentTitleFromBytes(
          "huge.docx",
          makeStoredZip({ "word/document.xml": "x".repeat(2 * 1024 * 1024 + 1) }),
        ),
      );
    }),
  );

  it("humanizes meaningful basenames and ignores generic starter stems", () => {
    assert.equal(humanizeDeliverableBasename("decks/Q4 Investor Pitch.pptx"), "Q4 Investor Pitch");
    assert.equal(humanizeDeliverableBasename("q4-budget-model.xlsx"), "q4 budget model");
    assert.isUndefined(humanizeDeliverableBasename("Deck.pptx"));
    assert.isUndefined(humanizeDeliverableBasename("Untitled.docx"));
    assert.isUndefined(humanizeDeliverableBasename("Memo.docx"));
  });

  it.effect(
    "guides agents to use human names with spaces (D5) in prepareWorkAuthoringContext",
    () =>
      Effect.gen(function* () {
        const context = yield* prepareWorkAuthoringContext({
          workspace: "/tmp/work-session",
          messageText: "Create a Q4 investor pitch presentation deck in PowerPoint",
        });
        assert.isDefined(context);
        assert.include(context?.text ?? "", "Q4 Investor Pitch.pptx");
        assert.include(context?.text ?? "", "human-readable filename with spaces");
      }),
  );
});
