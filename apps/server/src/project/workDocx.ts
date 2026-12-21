import * as Effect from "effect/Effect";
import type { SaxesTagNS } from "saxes";
import { parseOoxmlXmlNS, scanOoxmlZipBuffer } from "../ooxml.ts";

export const WORK_DOCX_MAX_BYTES = 8 * 1024 * 1024;
const WORD = "http://schemas.openxmlformats.org/wordprocessingml/2006/main";
const TYPES = "http://schemas.openxmlformats.org/package/2006/content-types";
const RELS = "http://schemas.openxmlformats.org/package/2006/relationships";
const OFFICE_DOCUMENT =
  "http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument";
const MAIN_PART =
  "application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml";

const isTag = (tag: SaxesTagNS, uri: string, local: string) =>
  tag.uri === uri && tag.local === local;

const attr = (tag: SaxesTagNS, name: string) => tag.attributes[name]?.value;

export const validateWorkDocx = Effect.fn("Work.validateDocx")(function* (bytes: Buffer) {
  if (bytes.length === 0 || bytes.length > WORK_DOCX_MAX_BYTES) return false;
  let contentType = false;
  let documentRelationship = false;
  let editable = false;
  const isXmlOrRels = (name: string) => name.endsWith(".xml") || name.endsWith(".rels");

  const scanned = yield* Effect.promise(() =>
    scanOoxmlZipBuffer(bytes, {
      maxEntries: 24,
      maxTotalUncompressedBytes: 8 * WORK_DOCX_MAX_BYTES,
      maxEntryBytes: () => WORK_DOCX_MAX_BYTES,
      collectEntry: isXmlOrRels,
      validateEntryName: (name) =>
        /(?:vbaProject|activeX|embeddings)\b/iu.test(name) ? `Disallowed entry ${name}` : undefined,
      onEntry: ({ name, bytes: xml }) => {
        if (xml === undefined || !isXmlOrRels(name)) return undefined;
        let body = false;
        let text = false;
        const parsed = parseOoxmlXmlNS(xml, {
          onOpenTag: (tag, depth) => {
            if (name === "[Content_Types].xml") {
              if (depth === 1 && !isTag(tag, TYPES, "Types")) throw new Error("Invalid types root");
              if (depth === 2 && isTag(tag, TYPES, "Override")) {
                contentType ||=
                  attr(tag, "PartName") === "/word/document.xml" &&
                  attr(tag, "ContentType") === MAIN_PART;
              }
            } else if (name.endsWith(".rels")) {
              if (depth === 1 && !isTag(tag, RELS, "Relationships"))
                throw new Error("Invalid rels root");
              if (isTag(tag, RELS, "Relationship")) {
                if (
                  (attr(tag, "TargetMode") ?? "Internal") !== "Internal" ||
                  /[:\\%]/u.test(attr(tag, "Target") ?? "")
                ) {
                  throw new Error("Disallowed relationship");
                }
                if (name === "_rels/.rels" && attr(tag, "Type") === OFFICE_DOCUMENT) {
                  if (documentRelationship || attr(tag, "Target") !== "word/document.xml") {
                    throw new Error("Invalid officeDocument relationship");
                  }
                  documentRelationship = true;
                }
              }
            } else if (name === "word/document.xml") {
              if (depth === 1 && !isTag(tag, WORD, "document"))
                throw new Error("Invalid document root");
              if (
                tag.uri === WORD &&
                ["fldSimple", "instrText", "delInstrText", "object", "altChunk"].includes(tag.local)
              ) {
                throw new Error("Disallowed Word element");
              }
              if (depth === 2) body = isTag(tag, WORD, "body");
              text = body && isTag(tag, WORD, "t");
            }
          },
          onText: (value) => {
            editable ||= text && value.trim().length > 0;
          },
          onCloseTag: (depth) => {
            if (depth === 2) body = false;
            text = false;
          },
        });
        return parsed.ok ? undefined : parsed.reason;
      },
    }),
  );

  return scanned.ok && contentType && documentRelationship && editable;
});
