/**
 * Pure helpers for Work's version history UI. A history entry holds the bytes a write REPLACED
 * (`<timestamp>-<writer>`: the writer is who replaced them), except `turnstart`, which is a
 * snapshot taken at the start of an assistant turn. So the version in a write entry was produced
 * by the next-older write; the drawer labels each version by who produced it.
 */
import type { WorkFileHistoryEntry, WorkFileHistoryWriter } from "@t3tools/contracts";

import type { WorkCoworkW2bKey } from "./workCoworkW2bCopy.logic";

export const WORK_HISTORY_RETAINED_VERSIONS = 20;

export type WorkHistorySource = "you" | "assistant" | "beforeTurn" | "restored";

export interface WorkHistoryRow {
  readonly entry: WorkFileHistoryEntry;
  /** Who produced this version; null when it predates the file's history. */
  readonly source: WorkHistorySource | null;
  /** When this version was made (or snapshotted); falls back to when it was preserved. */
  readonly at: Date | null;
}

const TIMESTAMP = /^(\d{4})(\d{2})(\d{2})T(\d{2})(\d{2})(\d{2})(\d{3})Z$/;

export function parseHistoryTimestamp(timestamp: string): Date | null {
  const match = TIMESTAMP.exec(timestamp);
  if (!match) return null;
  const [, year, month, day, hour, minute, second, millisecond] = match.map(Number);
  return new Date(Date.UTC(year!, month! - 1, day!, hour!, minute!, second!, millisecond!));
}

const SOURCE_BY_WRITER: Record<Exclude<WorkFileHistoryWriter, "turnstart">, WorkHistorySource> = {
  user: "you",
  assistant: "assistant",
  restore: "restored",
};

export const WORK_HISTORY_SOURCE_COPY: Record<WorkHistorySource, WorkCoworkW2bKey> = {
  you: "work.cowork.w2b.history.sourceYou",
  assistant: "work.cowork.w2b.history.sourceAssistant",
  beforeTurn: "work.cowork.w2b.history.sourceBeforeTurn",
  restored: "work.cowork.w2b.history.sourceRestored",
};

/** Entries arrive newest first; each write entry's version came from the next-older write. */
export function describeHistoryEntries(
  entries: ReadonlyArray<WorkFileHistoryEntry>,
): ReadonlyArray<WorkHistoryRow> {
  return entries.map((entry, index) => {
    const preservedAt = parseHistoryTimestamp(entry.timestamp);
    if (entry.writer === "turnstart") {
      return { entry, source: "beforeTurn", at: preservedAt };
    }
    const producer = entries.slice(index + 1).find((older) => older.writer !== "turnstart");
    if (producer === undefined || producer.writer === "turnstart") {
      return { entry, source: null, at: preservedAt };
    }
    return {
      entry,
      source: SOURCE_BY_WRITER[producer.writer],
      at: parseHistoryTimestamp(producer.timestamp) ?? preservedAt,
    };
  });
}

/**
 * The assistant replaced the file through Work exactly when the version that was showing
 * (`previousSha256`) is the newest history entry and an assistant write preserved it. Anything
 * else changed the file directly on disk, and the UI must not claim the earlier version was kept.
 */
export function replacementKind(
  previousSha256: string | null,
  entries: ReadonlyArray<WorkFileHistoryEntry>,
): "assistant" | "disk" {
  const newest = entries[0];
  return newest !== undefined &&
    newest.writer === "assistant" &&
    previousSha256 !== null &&
    newest.sha256 === previousSha256
    ? "assistant"
    : "disk";
}

/** Today's versions show the time; older ones add the date. */
export function formatHistoryTime(date: Date | null, locale: string, now = new Date()): string {
  if (date === null) return "";
  const sameDay =
    date.getFullYear() === now.getFullYear() &&
    date.getMonth() === now.getMonth() &&
    date.getDate() === now.getDate();
  return new Intl.DateTimeFormat(
    locale,
    sameDay
      ? { hour: "numeric", minute: "2-digit" }
      : { month: "short", day: "numeric", hour: "numeric", minute: "2-digit" },
  ).format(date);
}

export function displayFileName(relativePath: string): string {
  return relativePath.slice(
    Math.max(relativePath.lastIndexOf("/"), relativePath.lastIndexOf("\\")) + 1,
  );
}
