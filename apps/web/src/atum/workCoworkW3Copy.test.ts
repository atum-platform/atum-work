// @effect-diagnostics nodeBuiltinImport:off - compares the vendored copy lock file on disk.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import {
  countedW3Copy,
  formatWorkCoworkW3Copy,
  shortcutChord,
  WORK_COWORK_W3_COPY_TABLE,
  WORK_COWORK_W3_LOCALES,
  type WorkCoworkW3Key,
} from "./workCoworkW3Copy.logic";

const LOCK_PATH = NodePath.join(
  import.meta.dirname,
  "../../../../docs/atum/copy/work-cowork-w3-copy-lock-20261214.md",
);
// The owner's session-memory original; present on the authoring Macs, absent in CI.
const SESSION_MEMORY_LOCK = NodePath.join(
  NodeOS.homedir(),
  ".config/t3-code/session-memory/copy-work-cowork-w3-20261214.md",
);

function parseLockedTable(markdown: string): Map<string, ReadonlyArray<string>> {
  const rows = new Map<string, ReadonlyArray<string>>();
  for (const line of markdown.split("\n")) {
    const match =
      /^\| `(work\.cowork\.w3\.(?:common|docs|sheets|slides|design)\.[A-Za-z.]+)` \| (.*) \|\s*$/.exec(
        line,
      );
    if (!match) continue;
    const cells = match[2]!.split(" | ").map((cell) => cell.trim());
    expect(cells, match[1]).toHaveLength(6);
    rows.set(match[1]!, cells.slice(1));
  }
  return rows;
}

const lockMarkdown = NodeFS.readFileSync(LOCK_PATH, "utf8");
const locked = parseLockedTable(lockMarkdown);
const keys = Object.keys(WORK_COWORK_W3_COPY_TABLE) as WorkCoworkW3Key[];
const allStrings = keys.flatMap((key) =>
  WORK_COWORK_W3_LOCALES.map((locale) => WORK_COWORK_W3_COPY_TABLE[key][locale]),
);
// The lock binds "Undo" to these two live-editor keys only (plan 5.5).
const LIVE_UNDO_KEYS = new Set<WorkCoworkW3Key>([
  "work.cowork.w3.common.shortcutUndoLive",
  "work.cowork.w3.common.liveUndoHint",
]);

describe("Work cowork W3 copy lock (shared studio + Docs + Sheets + Slides + Design)", () => {
  it("vendors the owner's locked copy file byte for byte", () => {
    if (!NodeFS.existsSync(SESSION_MEMORY_LOCK)) return;
    expect(lockMarkdown).toBe(NodeFS.readFileSync(SESSION_MEMORY_LOCK, "utf8"));
  });

  it("matches all 198 keys x 5 locales = 990 strings verbatim, byte for byte in NFC", () => {
    expect(locked.size).toBe(198);
    expect(keys).toHaveLength(198);
    expect(new Set(keys)).toEqual(new Set(locked.keys()));
    let compared = 0;
    for (const key of keys) {
      const row = locked.get(key)!;
      WORK_COWORK_W3_LOCALES.forEach((locale, index) => {
        const value = WORK_COWORK_W3_COPY_TABLE[key][locale];
        expect(value, `${key} ${locale}`).toBe(row[index]);
        expect(new TextEncoder().encode(value), `${key} ${locale} bytes`).toEqual(
          new TextEncoder().encode(row[index]!.normalize("NFC")),
        );
        compared += 1;
      });
    }
    expect(compared).toBe(990);
    expect(allStrings).toHaveLength(990);
  });

  it("keeps the section totals from the lock", () => {
    const count = (prefix: string) => keys.filter((key) => key.startsWith(prefix)).length;
    expect(count("work.cowork.w3.common.")).toBe(29);
    expect(count("work.cowork.w3.docs.")).toBe(38);
    expect(count("work.cowork.w3.sheets.")).toBe(43);
    expect(count("work.cowork.w3.slides.")).toBe(37);
    expect(count("work.cowork.w3.design.")).toBe(51);
  });

  it("says Undo only on the two live-editor keys, never on a replacement or restore", () => {
    const undo = /undo|hoàn tác|元に戻す|取り消す|撤销|復原|撤銷/i;
    const misuse = keys
      .filter((key) => !LIVE_UNDO_KEYS.has(key))
      .flatMap((key) =>
        WORK_COWORK_W3_LOCALES.map((locale) => WORK_COWORK_W3_COPY_TABLE[key][locale]),
      )
      .filter((value) => undo.test(value));
    expect(misuse).toEqual([]);
    for (const key of LIVE_UNDO_KEYS) {
      for (const locale of WORK_COWORK_W3_LOCALES) {
        expect(WORK_COWORK_W3_COPY_TABLE[key][locale], `${key} ${locale}`).toMatch(undo);
      }
    }
    expect(WORK_COWORK_W3_COPY_TABLE["work.cowork.w3.common.restorePreviousVersionAction"]).toEqual(
      {
        en: "Restore previous version",
        vi: "Khôi phục phiên bản trước",
        ja: "前のバージョンを復元",
        zh: "恢复上一版本",
        "zh-Hant": "還原上一個版本",
      },
    );
  });

  it("uses no vendor or internal jargon in any locale", () => {
    const jargon =
      /OOXML|BetterOffice|EigenPal|OpenDesign|PptxGenJS|dom-to-pptx|TipTap|IronCalc|Univer|WASM|WebAssembly|\bCSP\b|iframe|srcdoc|DOMParser|XMLSerializer|SHA-256|sha256|baseSha256|expectedSha256|sourceSha256|STALE_TARGET|STALE_BASE|RECONCILE_REQUIRED|\bMCP\b|parse5|data-od-|WorkFileWriter|WorkPanelBroker|ArtifactFileSync|BrowserDocumentFrame|Web Worker|nonce|sandbox|postMessage|patcher|settlement|allow-list|BO-PROOF|\bG-[678]\b|\bW3[abc]\b|\bAPI\b|\bRPC\b|requestId|editorInstanceId|docx-react|xlsx-react|pptx-react|@docx-editor/i;
    expect(allStrings.filter((value) => jargon.test(value))).toEqual([]);
  });

  it("uses positional placeholders only, NFC text, and the house voice", () => {
    for (const key of keys) {
      const placeholders = WORK_COWORK_W3_LOCALES.map((locale) =>
        (WORK_COWORK_W3_COPY_TABLE[key][locale].match(/%\d+\$(?:@|lld)/g) ?? []).toSorted(),
      );
      for (const set of placeholders) expect(set, key).toEqual(placeholders[0]);
    }
    expect(allStrings.filter((value) => /[{}!！]/.test(value))).toEqual([]);
    expect(allStrings.filter((value) => value !== value.normalize("NFC"))).toEqual([]);
    const english = keys.map((key) => WORK_COWORK_W3_COPY_TABLE[key].en);
    expect(english.filter((value) => /please|'|\.\.\./i.test(value))).toEqual([]);
  });

  it("fills placeholders and picks the singular for a count of one", () => {
    expect(formatWorkCoworkW3Copy("work.cowork.w3.common.liveUndoHint", "en", "⌘Z")).toBe(
      "Applied in place. Press ⌘Z to undo.",
    );
    expect(
      formatWorkCoworkW3Copy("work.cowork.w3.common.loadingNamedFile", "vi", "Báo cáo.docx"),
    ).toBe("Đang mở Báo cáo.docx…");
    expect(
      countedW3Copy(
        "ja",
        1,
        "work.cowork.w3.docs.pendingSuggestionsSingle",
        "work.cowork.w3.docs.pendingSuggestionsCount",
      ),
    ).toBe("保留中の提案 1 件");
    expect(
      countedW3Copy(
        "zh-Hant",
        3,
        "work.cowork.w3.docs.pendingSuggestionsSingle",
        "work.cowork.w3.docs.pendingSuggestionsCount",
      ),
    ).toBe("3 則待處理建議");
    expect(
      formatWorkCoworkW3Copy("work.cowork.w3.sheets.selectionRangeBadge", "vi", "Doanh thu!B2:D9"),
    ).toBe("Đang chọn: Doanh thu!B2:D9");
    expect(
      countedW3Copy(
        "zh",
        8,
        "work.cowork.w3.sheets.proposalCellsSingle",
        "work.cowork.w3.sheets.proposalCellsCount",
      ),
    ).toBe("已更新 8 个单元格");
    expect(
      countedW3Copy(
        "en",
        1,
        "work.cowork.w3.sheets.proposalCellsSingle",
        "work.cowork.w3.sheets.proposalCellsCount",
      ),
    ).toBe("1 cell updated");
    expect(formatWorkCoworkW3Copy("work.cowork.w3.slides.slideCounter", "en", 3, 12)).toBe(
      "Slide 3 of 12",
    );
    expect(formatWorkCoworkW3Copy("work.cowork.w3.slides.slideCounter", "zh", 3, 12)).toBe(
      "第 3 张幻灯片，共 12 张",
    );
    expect(
      formatWorkCoworkW3Copy("work.cowork.w3.slides.selectionShapeBadge", "ja", "タイトル"),
    ).toBe("選択中：タイトル");
    expect(formatWorkCoworkW3Copy("work.cowork.w3.slides.deleteSlideConfirmTitle", "vi", 4)).toBe(
      "Xóa trang trình bày 4?",
    );
    expect(formatWorkCoworkW3Copy("work.cowork.w3.slides.slideshowExitHint", "en", "Esc")).toBe(
      "Press Esc to exit slideshow",
    );
    expect(
      formatWorkCoworkW3Copy("work.cowork.w3.design.selectionElementBadge", "vi", "Tiêu đề"),
    ).toBe("Đang chọn: Tiêu đề");
    expect(
      formatWorkCoworkW3Copy("work.cowork.w3.design.exportSuccessToast", "zh-Hant", "提案.pptx"),
    ).toBe("已匯出 提案.pptx。");
    expect(WORK_COWORK_W3_COPY_TABLE["work.cowork.w3.design.assistantUpdatedBanner"].en).toBe(
      "The assistant updated this design. Use Restore previous version to go back.",
    );
    expect(shortcutChord("Z", "MacIntel")).toBe("⌘Z");
    expect(shortcutChord("Z", "Win32")).toBe("Ctrl+Z");
  });
});
