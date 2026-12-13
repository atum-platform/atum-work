import type { WorkFileHistoryEntry, WorkFileHistoryWriter } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import {
  describeHistoryEntries,
  displayFileName,
  formatHistoryTime,
  parseHistoryTimestamp,
  replacementKind,
} from "./workVersionHistory.logic";

const entry = (
  minute: number,
  writer: WorkFileHistoryWriter,
  sha: string,
): WorkFileHistoryEntry => {
  const timestamp = `20261214T09${String(minute).padStart(2, "0")}00000Z`;
  return {
    entryId: `${timestamp}-0001-${writer}.docx`,
    relativePath: "Brief.docx",
    timestamp,
    writer,
    sizeBytes: 1,
    sha256: sha.repeat(64).slice(0, 64),
  };
};

describe("Work version history labels", () => {
  it("labels each version by who produced it, not by who replaced it", () => {
    // Oldest first: a user save, a turn snapshot, an assistant commit, a restore.
    const entries = [
      entry(4, "restore", "d"),
      { ...entry(3, "assistant", "c"), resultSha256: "d".repeat(64) },
      entry(2, "turnstart", "c"),
      { ...entry(1, "user", "a"), resultSha256: "c".repeat(64) },
    ];
    const rows = describeHistoryEntries(entries);
    expect(rows.map((row) => row.source)).toEqual(["assistant", "you", "beforeTurn", null]);
    expect(rows[0]!.at?.toISOString()).toBe("2026-12-14T09:03:00.000Z");
    expect(rows[1]!.at?.toISOString()).toBe("2026-12-14T09:01:00.000Z");
    expect(rows[3]!.at?.toISOString()).toBe("2026-12-14T09:01:00.000Z");
  });

  it("calls a change the assistant's only when the shown version is its preserved predecessor", () => {
    const shown = "a".repeat(64);
    const current = "b".repeat(64);
    const assistant = { ...entry(2, "assistant", "a"), resultSha256: current };
    expect(replacementKind(shown, current, [assistant])).toBe("assistant");
    expect(replacementKind(shown, "c".repeat(64), [assistant])).toBe("disk");
    expect(replacementKind(shown, current, [entry(2, "assistant", "a")])).toBe("disk");
    expect(replacementKind(null, current, [assistant])).toBe("disk");
    expect(replacementKind(shown, current, [])).toBe("disk");
    expect(describeHistoryEntries([entry(3, "user", "c"), assistant])[0]?.source).toBeNull();
  });

  it("parses history timestamps and formats them for the locale", () => {
    expect(parseHistoryTimestamp("bad")).toBeNull();
    const date = parseHistoryTimestamp("20261214T090800000Z")!;
    expect(formatHistoryTime(date, "en", new Date(date))).toMatch(/\d/);
    expect(formatHistoryTime(null, "en")).toBe("");
    expect(displayFileName("Folder/Q4 Pitch.pptx")).toBe("Q4 Pitch.pptx");
  });
});
