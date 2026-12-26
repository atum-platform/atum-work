// oxlint-disable effecttsgo/node-builtin-import -- Uses node:path for basename/extension parsing.
import * as NodePath from "node:path";
import type { WorkDeliverableFormat } from "@t3tools/contracts";

import { isUntitledThreadTitle } from "../orchestration-v2/workUntitledThreadTitle.ts";

/**
 * §4.3 item 2 generic filename blocklist (applied to basename excluding extension).
 */
export const GENERIC_DELIVERABLE_BASENAME_PATTERN =
  /^(?:untitled|output|document|deck|presentation|workbook|file|new|tmp|temp|copy|final)(?:[ _-]?\d+)?$/iu;

/** Bare hex string (8+ hex chars) with no human words. */
export const BARE_HEX_BASENAME_PATTERN = /^[0-9a-f]{8,}$/iu;

/** Canonical UUID v1-v7 / hyphenated UUID string. */
export const UUID_BASENAME_PATTERN =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

/**
 * Default starter filenames eligible for atomic starter rename once the session has a title
 * (§4.3 item 1, workDeliverable.ts + workStarter.ts).
 */
export const DEFAULT_STARTER_FILENAMES: ReadonlySet<string> = new Set([
  "deck.pptx",
  "memo.docx",
  "document.docx",
  "workbook.xlsx",
  "design.html",
  "design.svg",
  "untitled.pptx",
  "untitled.docx",
  "untitled.xlsx",
  "untitled.html",
  "untitled.svg",
]);

const DEFAULT_HUMAN_SUGGESTIONS: Readonly<Record<WorkDeliverableFormat, string>> = {
  pptx: "Q4 Investor Pitch",
  docx: "Project Brief",
  xlsx: "Budget Model",
  html: "Visual Design",
  svg: "Vector Graphic",
};

const MAX_SUGGESTED_STEM_BYTES = 120;
const textEncoder = new TextEncoder();
const utf8ByteLength = (value: string): number => textEncoder.encode(value).length;

export function isDefaultStarterFileName(relativePath: string): boolean {
  const normalized = relativePath
    .trim()
    .replaceAll("\\", "/")
    .replace(/^(?:\.\/)+/u, "");
  if (normalized.includes("/")) return false;
  return DEFAULT_STARTER_FILENAMES.has(normalized.toLowerCase());
}

export function classifyRejectedDeliverableBasename(stem: string): "generic" | "auto_id" | null {
  const trimmed = stem.trim();
  if (trimmed.length === 0) return "generic";
  if (GENERIC_DELIVERABLE_BASENAME_PATTERN.test(trimmed)) return "generic";
  if (UUID_BASENAME_PATTERN.test(trimmed) || BARE_HEX_BASENAME_PATTERN.test(trimmed)) {
    return "auto_id";
  }
  return null;
}

/**
 * Sanitizes a raw human title into a macOS-safe deliverable filename stem (D5 convention:
 * human words with spaces, NFC-normalized, no forbidden path characters or leading dots).
 */
export function sanitizeHumanDeliverableStem(
  rawTitle: string | null | undefined,
): string | undefined {
  if (rawTitle === null || rawTitle === undefined) return undefined;
  let cleaned = rawTitle
    .normalize("NFC")
    .replace(/[\u0000-\u001f\u007f/\\:*?"<>|]/gu, " ")
    .replace(/\s+/gu, " ")
    .trim();
  // Strip leading dots/Office lock prefixes and trailing dots/spaces (macOS/Finder safety).
  cleaned = cleaned
    .replace(/^(?:\.+|~\$)+/u, "")
    .replace(/[. ]+$/u, "")
    .trim();
  if (cleaned.length === 0 || isUntitledThreadTitle(cleaned)) return undefined;

  if (utf8ByteLength(cleaned) > MAX_SUGGESTED_STEM_BYTES) {
    let out = "";
    let bytes = 0;
    for (const ch of cleaned) {
      const chBytes = utf8ByteLength(ch);
      if (bytes + chBytes > MAX_SUGGESTED_STEM_BYTES) break;
      out += ch;
      bytes += chBytes;
    }
    const lastSpace = out.lastIndexOf(" ");
    cleaned = (lastSpace >= 12 ? out.slice(0, lastSpace) : out).replace(/[. ]+$/u, "").trim();
  }
  if (cleaned.length === 0 || isUntitledThreadTitle(cleaned)) return undefined;
  if (classifyRejectedDeliverableBasename(cleaned) !== null) return undefined;
  return cleaned;
}

export function buildStarterRenamedRelativePath(input: {
  readonly starterRelativePath: string;
  readonly sessionTitle: string;
}): string | undefined {
  const trimmedPath = input.starterRelativePath.trim().replaceAll("\\", "/");
  if (!isDefaultStarterFileName(trimmedPath)) return undefined;
  const ext = NodePath.posix.extname(trimmedPath);
  if (ext.length === 0) return undefined;
  const stem = sanitizeHumanDeliverableStem(input.sessionTitle);
  if (stem === undefined) return undefined;
  const candidate = `${stem}${ext}`;
  if (candidate.toLowerCase() === trimmedPath.toLowerCase()) return undefined;
  return candidate;
}

export function suggestHumanDeliverableFileName(input: {
  readonly relativePath: string;
  readonly format: WorkDeliverableFormat;
  readonly documentTitle?: string | undefined;
  readonly sessionTitle?: string | undefined;
}): { readonly fileName: string; readonly relativePath: string } {
  const normalized = input.relativePath.trim().replaceAll("\\", "/");
  const dir = NodePath.posix.dirname(normalized);
  const existingExt = NodePath.posix.extname(normalized);
  const ext = existingExt.length > 0 ? existingExt.toLowerCase() : `.${input.format}`;
  const stem =
    sanitizeHumanDeliverableStem(input.documentTitle) ??
    sanitizeHumanDeliverableStem(input.sessionTitle) ??
    DEFAULT_HUMAN_SUGGESTIONS[input.format];
  const fileName = `${stem}${ext}`.normalize("NFC");
  const relativePath = dir === "." || dir === "" ? fileName : NodePath.posix.join(dir, fileName);
  return { fileName, relativePath };
}

export type DeliverableNamingGateResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly reason: "generic" | "auto_id";
      readonly rejectedFileName: string;
      readonly suggestedFileName: string;
      readonly suggestedRelativePath: string;
      readonly message: string;
    };

export function evaluateDeliverableNamingGate(input: {
  readonly relativePath: string;
  readonly format: WorkDeliverableFormat;
  readonly documentTitle?: string | undefined;
  readonly sessionTitle?: string | undefined;
}): DeliverableNamingGateResult {
  const normalized = input.relativePath.trim().replaceAll("\\", "/");
  const fileName = NodePath.posix.basename(normalized);
  const ext = NodePath.posix.extname(fileName);
  const stem =
    ext.length > 0 && ext.length < fileName.length ? fileName.slice(0, -ext.length) : fileName;
  const rejection = classifyRejectedDeliverableBasename(stem);
  if (rejection === null) {
    return { ok: true };
  }
  const suggestion = suggestHumanDeliverableFileName(input);
  const message =
    rejection === "auto_id"
      ? `This file name looks like an automatic code rather than a title. Save it with a clearer name such as ${suggestion.fileName}.`
      : `${fileName} is too generic to save as a finished file. Try a clearer name such as ${suggestion.fileName}.`;
  return {
    ok: false,
    reason: rejection,
    rejectedFileName: fileName,
    suggestedFileName: suggestion.fileName,
    suggestedRelativePath: suggestion.relativePath,
    message,
  };
}
