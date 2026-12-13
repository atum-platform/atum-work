// @effect-diagnostics nodeBuiltinImport:off - compares the vendored copy lock file on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  formatWorkCoworkCopy,
  resolveWorkCoworkLocale,
  WORK_COWORK_W2B_COPY_TABLE,
  WORK_COWORK_W2B_LOCALES,
  type WorkCoworkW2bKey,
} from "./workCoworkW2bCopy.logic";

const LOCK_PATH = NodePath.join(
  import.meta.dirname,
  "../../../../docs/atum/copy/work-cowork-w2b-copy-lock-20261214.md",
);
// The owner's session-memory original; present on the authoring Macs, absent in CI.
const SESSION_MEMORY_LOCK = NodePath.join(
  NodeOS.homedir(),
  ".config/t3-code/session-memory/copy-work-cowork-w2b-20261214.md",
);

function parseLockedTable(markdown: string): Map<string, ReadonlyArray<string>> {
  const rows = new Map<string, ReadonlyArray<string>>();
  for (const line of markdown.split("\n")) {
    const match = /^\| `(work\.cowork\.w2b\.[A-Za-z.]+)` \| (.*) \|\s*$/.exec(line);
    if (!match) continue;
    const cells = match[2]!.split(" | ").map((cell) => cell.trim());
    expect(cells, match[1]).toHaveLength(6);
    rows.set(match[1]!, cells.slice(1));
  }
  return rows;
}

const lockMarkdown = NodeFS.readFileSync(LOCK_PATH, "utf8");
const locked = parseLockedTable(lockMarkdown);
const keys = Object.keys(WORK_COWORK_W2B_COPY_TABLE) as WorkCoworkW2bKey[];
const allStrings = keys.flatMap((key) =>
  WORK_COWORK_W2B_LOCALES.map((locale) => WORK_COWORK_W2B_COPY_TABLE[key][locale]),
);

describe("Work cowork W2b copy lock", () => {
  it("vendors the owner's locked copy file byte for byte", () => {
    if (!NodeFS.existsSync(SESSION_MEMORY_LOCK)) return;
    expect(lockMarkdown).toBe(NodeFS.readFileSync(SESSION_MEMORY_LOCK, "utf8"));
  });

  it("matches all 83 keys x 5 locales = 415 strings verbatim", () => {
    expect(locked.size).toBe(83);
    expect(keys).toHaveLength(83);
    expect(new Set(keys)).toEqual(new Set(locked.keys()));
    let compared = 0;
    for (const key of keys) {
      const row = locked.get(key)!;
      WORK_COWORK_W2B_LOCALES.forEach((locale, index) => {
        expect(WORK_COWORK_W2B_COPY_TABLE[key][locale], `${key} ${locale}`).toBe(row[index]);
        compared += 1;
      });
    }
    expect(compared).toBe(415);
    expect(allStrings).toHaveLength(415);
  });

  it("keeps the section totals from the lock", () => {
    const count = (prefix: string) => keys.filter((key) => key.startsWith(prefix)).length;
    expect(count("work.cowork.w2b.history.")).toBe(30);
    expect(count("work.cowork.w2b.replaced.")).toBe(9);
    expect(count("work.cowork.w2b.conflict.")).toBe(21);
    expect(count("work.cowork.w2b.reconcile.")).toBe(10);
    expect(count("work.cowork.w2b.naming.")).toBe(13);
  });

  it("never says Undo on a replacement or restore, in any locale", () => {
    const undo = /undo|cmd\+z|⌘z|hoàn tác|元に戻す|取り消す|撤销|復原|撤銷/i;
    expect(allStrings.filter((value) => undo.test(value))).toEqual([]);
    for (const key of [
      "work.cowork.w2b.history.restoreAction",
      "work.cowork.w2b.replaced.restoreAction",
    ] as const) {
      expect(WORK_COWORK_W2B_COPY_TABLE[key]).toEqual({
        en: "Restore previous version",
        vi: "Khôi phục phiên bản trước",
        ja: "前のバージョンを復元",
        zh: "恢复上一版本",
        "zh-Hant": "還原上一個版本",
      });
    }
  });

  it("makes no safety claims about outside writes and uses no technical terms", () => {
    const safety =
      /\bsafe(ly)?\b|atomic(ally)?|hash-guarded|guaranteed|lossless|an toàn|nguyên tử|安全|アトミック|原子|保证|保證/i;
    const jargon =
      /\bCAS\b|SHA-256|sha256|WorkFileWriter|WorkPanelBroker|ArtifactFileSync|DocxFileSync|RECONCILE_REQUIRED|STALE_BASE|STALE_TARGET|\bMCP\b|requestId|editorInstanceId|unknown_outcome|already_committed|fsync|inode|symlink|SQLite|\bWAL\b|\bbuffer\b|UUID|\bhex\b|regex|basename|payload|socket|\bRPC\b|\bAPI\b|ETag|If-Match|\bC[1-7]\b|W2b|work_commit_file|work_deliverable_save|work_panel_state/;
    expect(allStrings.filter((value) => safety.test(value))).toEqual([]);
    expect(allStrings.filter((value) => jargon.test(value))).toEqual([]);
  });

  it("uses positional placeholders only, NFC text, and the house voice", () => {
    for (const key of keys) {
      const placeholders = WORK_COWORK_W2B_LOCALES.map((locale) =>
        (WORK_COWORK_W2B_COPY_TABLE[key][locale].match(/%\d+\$(?:@|lld)/g) ?? []).toSorted(),
      );
      for (const set of placeholders) expect(set, key).toEqual(placeholders[0]);
    }
    expect(allStrings.filter((value) => /[{}!！]/.test(value))).toEqual([]);
    expect(allStrings.filter((value) => value !== value.normalize("NFC"))).toEqual([]);
    const english = keys.map((key) => WORK_COWORK_W2B_COPY_TABLE[key].en);
    expect(english.filter((value) => /please|'|\.\.\./i.test(value))).toEqual([]);
  });

  it("fills positional placeholders in order", () => {
    expect(
      formatWorkCoworkCopy("work.cowork.w2b.history.entryMeta", "en", "Saved by you", "14:08"),
    ).toBe("Saved by you · 14:08");
    expect(formatWorkCoworkCopy("work.cowork.w2b.history.retentionNote", "vi", 20)).toBe(
      "Lưu tối đa 20 phiên bản gần đây cho tệp này.",
    );
    expect(
      formatWorkCoworkCopy(
        "work.cowork.w2b.history.restoreSuccessNamed",
        "ja",
        "Brief.docx",
        "14:08",
      ),
    ).toBe("Brief.docx を 14:08 のバージョンに復元しました。");
  });

  it("follows the app language, then the system languages for 'system'", () => {
    expect(resolveWorkCoworkLocale("ja", ["vi-VN"])).toBe("ja");
    expect(resolveWorkCoworkLocale("system", ["vi-VN", "en-US"])).toBe("vi");
    expect(resolveWorkCoworkLocale("system", ["zh-TW"])).toBe("zh-Hant");
    expect(resolveWorkCoworkLocale("system", ["zh-CN"])).toBe("zh");
    expect(resolveWorkCoworkLocale("system", ["fr-FR"])).toBe("en");
    expect(resolveWorkCoworkLocale("de", ["vi-VN"])).toBe("en");
  });
});
