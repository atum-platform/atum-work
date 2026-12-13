/**
 * Builds a small, valid `.xlsx` for browser tests: inline-string and numeric cells, live
 * formulas (cached values left out so the engine recalculates), one sheet per entry.
 */
import JSZip from "jszip";

export type FixtureCell =
  | string
  | number
  | { readonly formula: string }
  /** Text in a named font, such as `Yu Gothic` or `Microsoft YaHei`. */
  | { readonly text: string; readonly font: string };

export interface FixtureSheet {
  readonly name: string;
  /** Row-major from A1. */
  readonly rows: ReadonlyArray<ReadonlyArray<FixtureCell | null>>;
}

function columnName(index: number): string {
  let name = "";
  let value = index + 1;
  while (value > 0) {
    const remainder = (value - 1) % 26;
    name = String.fromCharCode(65 + remainder) + name;
    value = Math.floor((value - 1) / 26);
  }
  return name;
}

function escapeXml(text: string): string {
  return text
    .replaceAll("&", "&amp;")
    .replaceAll("<", "&lt;")
    .replaceAll(">", "&gt;")
    .replaceAll('"', "&quot;");
}

function sheetXml(sheet: FixtureSheet, fontStyle: (font: string) => number): string {
  const rows = sheet.rows
    .map((cells, rowIndex) => {
      const body = cells
        .map((cell, colIndex) => {
          if (cell === null) return "";
          const ref = `${columnName(colIndex)}${rowIndex + 1}`;
          if (typeof cell === "number") return `<c r="${ref}"><v>${cell}</v></c>`;
          if (typeof cell === "string") {
            return `<c r="${ref}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell)}</t></is></c>`;
          }
          if ("text" in cell) {
            return `<c r="${ref}" s="${fontStyle(cell.font)}" t="inlineStr"><is><t xml:space="preserve">${escapeXml(cell.text)}</t></is></c>`;
          }
          return `<c r="${ref}"><f>${escapeXml(cell.formula)}</f></c>`;
        })
        .join("");
      return `<row r="${rowIndex + 1}">${body}</row>`;
    })
    .join("");
  return `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<worksheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><sheetData>${rows}</sheetData></worksheet>`;
}

export async function makeWorkbook(
  sheets: ReadonlyArray<FixtureSheet>,
): Promise<Uint8Array<ArrayBuffer>> {
  const zip = new JSZip();
  const fonts = ["Calibri"];
  const fontStyle = (font: string) => {
    if (!fonts.includes(font)) fonts.push(font);
    return fonts.indexOf(font);
  };
  const sheetParts = sheets.map((sheet) => sheetXml(sheet, fontStyle));
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types"><Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/><Default Extension="xml" ContentType="application/xml"/><Override PartName="/xl/workbook.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.sheet.main+xml"/><Override PartName="/xl/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.styles+xml"/>${sheets
      .map(
        (_sheet, index) =>
          `<Override PartName="/xl/worksheets/sheet${index + 1}.xml" ContentType="application/vnd.openxmlformats-officedocument.spreadsheetml.worksheet+xml"/>`,
      )
      .join("")}</Types>`,
  );
  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships"><Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="xl/workbook.xml"/></Relationships>`,
  );
  zip.file(
    "xl/workbook.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<workbook xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main" xmlns:r="http://schemas.openxmlformats.org/officeDocument/2006/relationships"><sheets>${sheets
      .map(
        (sheet, index) =>
          `<sheet name="${escapeXml(sheet.name)}" sheetId="${index + 1}" r:id="rId${index + 1}"/>`,
      )
      .join("")}</sheets><calcPr calcId="191029" fullCalcOnLoad="1"/></workbook>`,
  );
  zip.file(
    "xl/_rels/workbook.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">${sheets
      .map(
        (_sheet, index) =>
          `<Relationship Id="rId${index + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/worksheet" Target="worksheets/sheet${index + 1}.xml"/>`,
      )
      .join(
        "",
      )}<Relationship Id="rId${sheets.length + 1}" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/></Relationships>`,
  );
  zip.file(
    "xl/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<styleSheet xmlns="http://schemas.openxmlformats.org/spreadsheetml/2006/main"><fonts count="${fonts.length}">${fonts
      .map((font) => `<font><sz val="11"/><name val="${escapeXml(font)}"/></font>`)
      .join(
        "",
      )}</fonts><fills count="2"><fill><patternFill patternType="none"/></fill><fill><patternFill patternType="gray125"/></fill></fills><borders count="1"><border><left/><right/><top/><bottom/><diagonal/></border></borders><cellStyleXfs count="1"><xf numFmtId="0" fontId="0" fillId="0" borderId="0"/></cellStyleXfs><cellXfs count="${fonts.length}">${fonts
      .map(
        (_font, index) =>
          `<xf numFmtId="0" fontId="${index}" fillId="0" borderId="0" xfId="0"${index > 0 ? ' applyFont="1"' : ""}/>`,
      )
      .join(
        "",
      )}</cellXfs><cellStyles count="1"><cellStyle name="Normal" xfId="0" builtinId="0"/></cellStyles></styleSheet>`,
  );
  sheetParts.forEach((xml, index) => {
    zip.file(`xl/worksheets/sheet${index + 1}.xml`, xml);
  });
  return new Uint8Array(await zip.generateAsync({ type: "arraybuffer" }));
}
