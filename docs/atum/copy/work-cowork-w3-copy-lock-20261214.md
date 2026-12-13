# Atum Work Cowork Upgrade (`REQ-WORK-COWORK-UPGRADE-01`) — Wave `W3` Studios (`W3a` Docs, `W3b` Sheets, `W3c` Design & Slides) — 5-Locale Copy Lock

- **Status:** LOCKED (`2026-12-14 ICT`) — Design Copywriting Authority lock for `REQ-WORK-COWORK-UPGRADE-01` Wave `W3` Studios: Shared Studio Shell (`W3` common), `W3a` Docs Studio, `W3b` Sheets Studio, and `W3c` Design & Slides Studio (HTML Design Studio + PowerPoint Slides Studio).
- **Locales:** `en`, `vi`, `ja`, `zh` (Simplified Chinese), `zh-Hant` (Traditional Chinese).
- **Key Prefix:** `work.cowork.w3.*`
- **Source Plan:** [plan-work-cowork-upgrade-20261208.md](file:///Users/NM/.config/t3-code/session-memory/plan-work-cowork-upgrade-20261208.md) Rev 4 FINAL — §§5.5 (Undo vs. "Restore previous version" distinction), 6.1 (`W3a` Docs, tracked-changes review, calm backup-editor fallback), 6.2 (`W3b` Sheets, formula bar, sheet tabs, sort/filter/format, range selection, proposals), and 6.3 (`W3c` Design & Slides, OpenDesign HTML edit/preview & inspector, G-6 dynamically generated element refusal, G-7 linked-assets Work-only edit note, G-8 SVG view-only notice, export to `.pptx`/PDF, and `.pptx` Slides Studio).
- **Hard Wording Rules Enforced:**
  1. **Undo vs. Restore previous version (§5.5):** File replacements and history restores **never** use "Undo" (`Hoàn tác` / `元に戻す` / `撤销` / `復原`); they always use plain **"Restore previous version"** (`vi`: `Khôi phục phiên bản trước`, `ja`: `前のバージョンを復元`, `zh`: `恢复上一版本`, `zh-Hant`: `還原上一個版本`), matching Wave `W2b`. "Undo" appears **only** on the two explicitly scoped live-editor undo keys (`work.cowork.w3.common.shortcutUndoLive`, `work.cowork.w3.common.liveUndoHint`), which are strictly bound to verified in-place live-editor transactions.
  2. **Plain human product language — zero vendor or internal jargon:** Zero occurrences of `OOXML`, `BetterOffice`, `EigenPal`, `OpenDesign`, `PptxGenJS`, `dom-to-pptx`, `TipTap`, `IronCalc`, `Univer`, `WASM`, `WebAssembly`, `CSP`, `iframe`, `srcdoc`, `DOMParser`, `XMLSerializer`, `SHA-256`, `baseSha256`, `expectedSha256`, `sourceSha256`, `STALE_TARGET`, `STALE_BASE`, `RECONCILE_REQUIRED`, `MCP`, `parse5`, `data-od-`, `WorkFileWriter`, `WorkPanelBroker`, `ArtifactFileSync`, `BrowserDocumentFrame`, `Web Worker`, `nonce`, `sandbox`, `postMessage`, `patcher`, `settlement`, `allow-list`, `BO-PROOF`, `G-6`, `G-7`, `G-8`, `W3a`, `W3b`, `W3c`, `API`, or `RPC` in any localized string.
  3. **Positional placeholders only:** All parameterized strings use clean positional specifiers (`%1$@`, `%2$@`, `%1$lld`, `%2$lld`) with 1:1 placeholder parity across all 5 locales and zero raw `{name}` ICU braces.
  4. **Voice, typography & encoding:** Calm, understated, direct; zero exclamation marks (`!`, `！`); zero `"please"` in `en`; curly apostrophes (`’`) and proper ellipses (`…`) in `en`; full Unicode NFC normalization across all 5 locales.

---

## 1. Shared Studio Shell (`work.cowork.w3.common.*`)

- Covers studio loading states, autosave status indicators (`Saved` / `Saving…` / `Unsaved changes` / save error retry), read-only viewer fallback notices, offline local font status and error recovery, keyboard shortcut hints, the per-session **Review assistant changes** toggle (D4), and the explicit boundary between verified in-place live-editor undo (`shortcutUndoLive`, `liveUndoHint`) and file-replacement restore (`restorePreviousVersionAction`, `replacedRestoreHint`) per §5.5.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w3.common.loadingEditor` | None | Loading editor… | Đang tải trình chỉnh sửa… | エディタを読み込み中… | 正在加载编辑器… | 正在載入編輯器… |
| `work.cowork.w3.common.loadingNamedFile` | `%1$@` | Opening %1$@… | Đang mở %1$@… | %1$@ を開いています… | 正在打开 %1$@… | 正在開啟 %1$@… |
| `work.cowork.w3.common.statusSaved` | None | Saved | Đã lưu | 保存済み | 已保存 | 已儲存 |
| `work.cowork.w3.common.statusSaving` | None | Saving… | Đang lưu… | 保存中… | 正在保存… | 正在儲存… |
| `work.cowork.w3.common.statusUnsaved` | None | Unsaved changes | Thay đổi chưa lưu | 未保存の変更 | 未保存的更改 | 未儲存的變更 |
| `work.cowork.w3.common.statusSaveFailed` | None | Couldn’t save changes | Chưa lưu được thay đổi | 変更を保存できませんでした | 无法保存更改 | 無法儲存變更 |
| `work.cowork.w3.common.retrySaveAction` | None | Retry save | Thử lưu lại | 保存を再試行 | 重试保存 | 重試儲存 |
| `work.cowork.w3.common.readOnlyBadge` | None | Read-only | Chỉ đọc | 読み取り専用 | 只读 | 唯讀 |
| `work.cowork.w3.common.readOnlyFallbackTitle` | None | Opened in read-only view | Đã mở ở chế độ chỉ đọc | 読み取り専用で開きました | 已以只读视图打开 | 已以唯讀檢視開啟 |
| `work.cowork.w3.common.readOnlyFallbackBody` | None | This file couldn’t be opened for direct editing. You can still view it here, or ask the assistant to update it. | Chưa thể mở tệp này để chỉnh sửa trực tiếp. Bạn vẫn có thể xem tại đây hoặc nhờ trợ lý cập nhật giúp. | このファイルは直接編集用に開けませんでした。ここで閲覧するか、アシスタントに更新を依頼できます。 | 无法打开此文件进行直接编辑。你仍可在此查看，或让助手帮你更新。 | 無法開啟此檔案進行直接編輯。你仍可在此檢視，或請助理協助更新。 |
| `work.cowork.w3.common.readOnlyFallbackNamedBody` | `%1$@` | %1$@ couldn’t be opened for direct editing. You can still view it here, or ask the assistant to update it. | Chưa thể mở %1$@ để chỉnh sửa trực tiếp. Bạn vẫn có thể xem tại đây hoặc nhờ trợ lý cập nhật giúp. | %1$@ は直接編集用に開けませんでした。ここで閲覧するか、アシスタントに更新を依頼できます。 | 无法打开 %1$@ 进行直接编辑。你仍可在此查看，或让助手帮你更新。 | 無法開啟 %1$@ 進行直接編輯。你仍可在此檢視，或請助理協助更新。 |
| `work.cowork.w3.common.fontsLoading` | None | Loading offline fonts… | Đang tải phông chữ ngoại tuyến… | オフラインフォントを読み込み中… | 正在加载离线字体… | 正在載入離線字型… |
| `work.cowork.w3.common.fontsReady` | None | Offline fonts ready | Phông chữ ngoại tuyến đã sẵn sàng | オフラインフォントの準備完了 | 离线字体已就绪 | 離線字型已就緒 |
| `work.cowork.w3.common.fontsErrorTitle` | None | Couldn’t load offline fonts | Chưa tải được phông chữ ngoại tuyến | オフラインフォントを読み込めませんでした | 无法加载离线字体 | 無法載入離線字型 |
| `work.cowork.w3.common.fontsErrorBody` | None | Text may appear in a substitute font until offline fonts finish loading. | Văn bản có thể hiển thị bằng phông chữ thay thế cho đến khi phông chữ ngoại tuyến tải xong. | オフラインフォントの読み込みが完了するまで、代替フォントで表示される場合があります。 | 在离线字体加载完成前，文本可能会以替代字体显示。 | 在離線字型載入完成前，文字可能會以替代字型顯示。 |
| `work.cowork.w3.common.editorErrorTitle` | None | Couldn’t load the editor | Chưa tải được trình chỉnh sửa | エディタを読み込めませんでした | 无法加载编辑器 | 無法載入編輯器 |
| `work.cowork.w3.common.editorErrorBody` | None | Try reloading the editor. Your file on disk wasn’t changed. | Thử tải lại trình chỉnh sửa. Tệp của bạn trên ổ đĩa chưa bị thay đổi. | エディタの再読み込みをお試しください。ディスク上のファイルは変更されていません。 | 请尝试重新加载编辑器。磁盘上的文件未作更改。 | 請嘗試重新載入編輯器。磁碟上的檔案並未變更。 |
| `work.cowork.w3.common.retryAction` | None | Try again | Thử lại | 再試行 | 重试 | 重試 |
| `work.cowork.w3.common.shortcutSave` | `%1$@` | Save (%1$@) | Lưu (%1$@) | 保存（%1$@） | 保存（%1$@） | 儲存（%1$@） |
| `work.cowork.w3.common.shortcutUndoLive` | `%1$@` | Undo last edit (%1$@) | Hoàn tác chỉnh sửa gần nhất (%1$@) | 直前の編集を元に戻す（%1$@） | 撤销上一步编辑（%1$@） | 復原上一步編輯（%1$@） |
| `work.cowork.w3.common.shortcutRedoLive` | `%1$@` | Redo (%1$@) | Làm lại (%1$@) | やり直す（%1$@） | 重做（%1$@） | 重做（%1$@） |
| `work.cowork.w3.common.shortcutFind` | `%1$@` | Find (%1$@) | Tìm kiếm (%1$@) | 検索（%1$@） | 查找（%1$@） | 尋找（%1$@） |
| `work.cowork.w3.common.shortcutExpandPanel` | `%1$@` | Expand studio (%1$@) | Mở rộng khung chỉnh sửa (%1$@) | スタジオを拡大（%1$@） | 展开工作室（%1$@） | 展開工作室（%1$@） |
| `work.cowork.w3.common.reviewChangesToggle` | None | Review assistant changes | Xem xét thay đổi của trợ lý | アシスタントの変更を確認 | 审阅助手更改 | 檢視助理變更 |
| `work.cowork.w3.common.liveUndoHint` | `%1$@` | Applied in place. Press %1$@ to undo. | Đã áp dụng trực tiếp. Nhấn %1$@ để hoàn tác. | その場で適用しました。元に戻すには %1$@ を押します。 | 已就地应用。按 %1$@ 可撤销。 | 已就地套用。按 %1$@ 即可復原。 |
| `work.cowork.w3.common.restorePreviousVersionAction` | None | Restore previous version | Khôi phục phiên bản trước | 前のバージョンを復元 | 恢复上一版本 | 還原上一個版本 |
| `work.cowork.w3.common.replacedRestoreHint` | None | This file was replaced on disk. Use Restore previous version to go back. | Tệp này đã được thay thế trên ổ đĩa. Dùng Khôi phục phiên bản trước để quay lại. | このファイルはディスク上で置き換えられました。戻るには「前のバージョンを復元」を使います。 | 此文件已在磁盘上替换。使用“恢复上一版本”可返回之前的内容。 | 此檔案已在磁碟上替換。使用「還原上一個版本」可回到先前的內容。 |
| `work.cowork.w3.common.dismissAction` | None | Dismiss | Đóng | 閉じる | 关闭 | 關閉 |
| `work.cowork.w3.common.cancelAction` | None | Cancel | Hủy | キャンセル | 取消 | 取消 |

---

## 2. `W3a` Docs Studio (`work.cowork.w3.docs.*`)

- Covers the document mode switcher (`Editing` / `Suggesting` / `Viewing`), the tracked-changes review bar (`Accept`, `Reject`, `Accept all`, `Reject all`, pending suggestions count `%1$lld` plus singular form, navigation, bulk confirmations), comment actions, and the calm fallback notice when a document opens in the backup Word editor instead of the primary editor (strictly vendor-free per §6.1).

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w3.docs.modeLabel` | None | Document mode | Chế độ tài liệu | ドキュメントモード | 文档模式 | 文件模式 |
| `work.cowork.w3.docs.modeEditing` | None | Editing | Chỉnh sửa | 編集 | 编辑 | 編輯 |
| `work.cowork.w3.docs.modeEditingHint` | None | Make changes directly in the document | Chỉnh sửa trực tiếp trên tài liệu | ドキュメントを直接編集します | 直接在文档中进行更改 | 直接在文件中進行變更 |
| `work.cowork.w3.docs.modeSuggesting` | None | Suggesting | Đề xuất | 提案 | 建议 | 建議 |
| `work.cowork.w3.docs.modeSuggestingHint` | None | Track edits as suggestions for review | Ghi nhận chỉnh sửa dưới dạng đề xuất để xem xét | 編集内容を確認用の提案として記録します | 将编辑记录为建议以供审阅 | 將編輯記錄為建議以供檢視 |
| `work.cowork.w3.docs.modeViewing` | None | Viewing | Chỉ xem | 閲覧 | 查看 | 檢視 |
| `work.cowork.w3.docs.modeViewingHint` | None | Read the document without making changes | Đọc tài liệu mà không làm thay đổi nội dung | 変更を加えずにドキュメントを読みます | 阅读文档而不作更改 | 閱讀文件而不做變更 |
| `work.cowork.w3.docs.reviewBarLabel` | None | Tracked changes | Thay đổi được theo dõi | 変更履歴 | 修订 | 追蹤修訂 |
| `work.cowork.w3.docs.pendingSuggestionsSingle` | None | 1 pending suggestion | 1 đề xuất đang chờ | 保留中の提案 1 件 | 1 条待处理建议 | 1 則待處理建議 |
| `work.cowork.w3.docs.pendingSuggestionsCount` | `%1$lld` | %1$lld pending suggestions | %1$lld đề xuất đang chờ | 保留中の提案 %1$lld 件 | %1$lld 条待处理建议 | %1$lld 則待處理建議 |
| `work.cowork.w3.docs.acceptAction` | None | Accept | Chấp nhận | 承認 | 接受 | 接受 |
| `work.cowork.w3.docs.rejectAction` | None | Reject | Từ chối | 却下 | 拒绝 | 拒絕 |
| `work.cowork.w3.docs.acceptAllAction` | None | Accept all | Chấp nhận tất cả | すべて承認 | 全部接受 | 全部接受 |
| `work.cowork.w3.docs.rejectAllAction` | None | Reject all | Từ chối tất cả | すべて却下 | 全部拒绝 | 全部拒絕 |
| `work.cowork.w3.docs.previousSuggestionAction` | None | Previous suggestion | Đề xuất trước | 前の提案 | 上一条建议 | 上一則建議 |
| `work.cowork.w3.docs.nextSuggestionAction` | None | Next suggestion | Đề xuất tiếp theo | 次の提案 | 下一条建议 | 下一則建議 |
| `work.cowork.w3.docs.allSuggestionsResolved` | None | All suggestions reviewed | Đã xem xét xong mọi đề xuất | すべての提案を確認しました | 所有建议均已处理 | 所有建議均已處理 |
| `work.cowork.w3.docs.acceptAllConfirmTitle` | None | Accept all suggestions? | Chấp nhận tất cả đề xuất? | すべての提案を承認しますか？ | 接受所有建议？ | 要接受所有建議嗎？ |
| `work.cowork.w3.docs.acceptAllConfirmBody` | `%1$lld` | Apply all %1$lld pending suggestions to this document. | Áp dụng toàn bộ %1$lld đề xuất đang chờ vào tài liệu này. | 保留中の提案 %1$lld 件をすべてこのドキュメントに適用します。 | 将全部 %1$lld 条待处理建议应用到此文档。 | 將全部 %1$lld 則待處理建議套用至此文件。 |
| `work.cowork.w3.docs.rejectAllConfirmTitle` | None | Reject all suggestions? | Từ chối tất cả đề xuất? | すべての提案を却下しますか？ | 拒绝所有建议？ | 要拒絕所有建議嗎？ |
| `work.cowork.w3.docs.rejectAllConfirmBody` | `%1$lld` | Discard all %1$lld pending suggestions without changing the document. | Bỏ qua toàn bộ %1$lld đề xuất đang chờ mà không thay đổi tài liệu. | 保留中の提案 %1$lld 件をすべて破棄し、ドキュメントは変更しません。 | 放弃全部 %1$lld 条待处理建议，不更改文档内容。 | 捨棄全部 %1$lld 則待處理建議，不變更文件內容。 |
| `work.cowork.w3.docs.commentsToggle` | None | Comments | Bình luận | コメント | 批注 | 註解 |
| `work.cowork.w3.docs.addCommentAction` | None | Add comment | Thêm bình luận | コメントを追加 | 添加批注 | 新增註解 |
| `work.cowork.w3.docs.commentPlaceholder` | None | Add a comment… | Thêm bình luận… | コメントを入力… | 添加批注… | 輸入註解… |
| `work.cowork.w3.docs.replyPlaceholder` | None | Write a reply… | Viết phản hồi… | 返信を入力… | 输入回复… | 輸入回覆… |
| `work.cowork.w3.docs.postCommentAction` | None | Post | Đăng | 投稿 | 发布 | 張貼 |
| `work.cowork.w3.docs.replyAction` | None | Reply | Trả lời | 返信 | 回复 | 回覆 |
| `work.cowork.w3.docs.resolveCommentAction` | None | Resolve | Giải quyết | 解決済みにする | 解决 | 標示為已解決 |
| `work.cowork.w3.docs.reopenCommentAction` | None | Reopen | Mở lại | 再開 | 重新打开 | 重新開啟 |
| `work.cowork.w3.docs.deleteCommentAction` | None | Delete comment | Xóa bình luận | コメントを削除 | 删除批注 | 刪除註解 |
| `work.cowork.w3.docs.noCommentsEmpty` | None | No comments yet | Chưa có bình luận nào | コメントはまだありません | 暂无批注 | 尚無註解 |
| `work.cowork.w3.docs.commentsSingle` | None | 1 comment | 1 bình luận | コメント 1 件 | 1 条批注 | 1 則註解 |
| `work.cowork.w3.docs.commentsCount` | `%1$lld` | %1$lld comments | %1$lld bình luận | コメント %1$lld 件 | %1$lld 条批注 | %1$lld 則註解 |
| `work.cowork.w3.docs.backupEditorBadge` | None | Backup editor | Trình soạn thảo dự phòng | 予備エディタ | 备用编辑器 | 備用編輯器 |
| `work.cowork.w3.docs.backupEditorNoticeTitle` | None | Opened in the backup Word editor | Đã mở bằng trình soạn thảo Word dự phòng | 予備の Word エディタで開きました | 已在备用 Word 编辑器中打开 | 已於備用 Word 編輯器中開啟 |
| `work.cowork.w3.docs.backupEditorNoticeBody` | None | This document uses formatting that works better in the backup Word editor. You can keep editing and saving as usual. | Tài liệu này có định dạng hoạt động ổn định hơn trong trình soạn thảo Word dự phòng. Bạn vẫn có thể tiếp tục chỉnh sửa và lưu như bình thường. | このドキュメントには予備の Word エディタの方が適した書式が含まれています。通常どおり編集と保存を続けられます。 | 此文档包含更适合在备用 Word 编辑器中处理的格式。你仍可照常继续编辑和保存。 | 此文件包含更適合在備用 Word 編輯器中處理的格式。你仍可照常繼續編輯與儲存。 |
| `work.cowork.w3.docs.backupEditorNoticeShort` | None | Using the backup Word editor. Editing and saving work normally. | Đang dùng trình soạn thảo Word dự phòng. Chỉnh sửa và lưu hoạt động bình thường. | 予備の Word エディタを使用中。編集と保存は通常どおり機能します。 | 正在使用备用 Word 编辑器。编辑和保存可正常使用。 | 正在使用備用 Word 編輯器。編輯與儲存均可正常使用。 |
| `work.cowork.w3.docs.backupEditorTrackedChangesNote` | None | Tracked-change review isn’t available in the backup editor. | Tính năng xem xét thay đổi được theo dõi không khả dụng trong trình soạn thảo dự phòng. | 予備エディタでは変更履歴の確認機能は利用できません。 | 备用编辑器暂不支持修订审阅。 | 備用編輯器不支援追蹤修訂檢視。 |

---

## 3. `W3b` Sheets Studio (`work.cowork.w3.sheets.*`)

- Covers the formula bar, sheet tab management (`Add sheet`, `Rename sheet`, `Delete sheet`, duplicate, validation, confirmation), sort/filter/format toolbar labels, selection range badge (`%1$@`), and assistant proposal review (`Accept changes`, `Reject changes`) per §6.2.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w3.sheets.formulaBarLabel` | None | Formula bar | Thanh công thức | 数式バー | 公式栏 | 公式列 |
| `work.cowork.w3.sheets.formulaBarPlaceholder` | None | Enter a value or formula (e.g. =SUM(A1:A10)) | Nhập giá trị hoặc công thức (VD: =SUM(A1:A10)) | 値または数式を入力（例：=SUM(A1:A10)） | 输入数值或公式（例如 =SUM(A1:A10)） | 輸入數值或公式（例如 =SUM(A1:A10)） |
| `work.cowork.w3.sheets.formulaApplyAction` | None | Apply formula | Áp dụng công thức | 数式を適用 | 应用公式 | 套用公式 |
| `work.cowork.w3.sheets.formulaCancelAction` | None | Cancel edit | Hủy chỉnh sửa | 編集をキャンセル | 取消编辑 | 取消編輯 |
| `work.cowork.w3.sheets.sheetTabsLabel` | None | Sheets | Trang tính | シート | 工作表 | 工作表 |
| `work.cowork.w3.sheets.addSheetAction` | None | Add sheet | Thêm trang tính | シートを追加 | 添加工作表 | 新增工作表 |
| `work.cowork.w3.sheets.renameSheetAction` | None | Rename sheet | Đổi tên trang tính | シート名を変更 | 重命名工作表 | 重新命名工作表 |
| `work.cowork.w3.sheets.deleteSheetAction` | None | Delete sheet | Xóa trang tính | シートを削除 | 删除工作表 | 刪除工作表 |
| `work.cowork.w3.sheets.duplicateSheetAction` | None | Duplicate sheet | Nhân bản trang tính | シートを複製 | 复制工作表 | 複製工作表 |
| `work.cowork.w3.sheets.renameSheetPlaceholder` | None | Sheet name | Tên trang tính | シート名 | 工作表名称 | 工作表名稱 |
| `work.cowork.w3.sheets.deleteSheetConfirmTitle` | `%1$@` | Delete %1$@? | Xóa %1$@? | %1$@ を削除しますか？ | 删除 %1$@？ | 要刪除 %1$@ 嗎？ |
| `work.cowork.w3.sheets.deleteSheetConfirmBody` | None | This removes the sheet and all of its cells from the workbook. | Thao tác này sẽ xóa trang tính cùng toàn bộ ô trong đó khỏi sổ tính. | この操作により、シートとそのすべてのセルがブックから削除されます。 | 这将从工作簿中删除此工作表及其所有单元格。 | 這會從活頁簿中刪除此工作表及其所有儲存格。 |
| `work.cowork.w3.sheets.sheetNameEmptyError` | None | Enter a sheet name. | Nhập tên trang tính. | シート名を入力してください。 | 请输入工作表名称。 | 請輸入工作表名稱。 |
| `work.cowork.w3.sheets.sheetNameDuplicateError` | None | A sheet with that name already exists. | Đã có trang tính mang tên này. | その名前のシートはすでに存在します。 | 已存在同名工作表。 | 已有相同名稱的工作表。 |
| `work.cowork.w3.sheets.lastSheetDeleteError` | None | A workbook needs at least one sheet. | Sổ tính cần có ít nhất một trang tính. | ブックには少なくとも 1 つのシートが必要です。 | 工作簿至少需要保留一个工作表。 | 活頁簿至少需要保留一個工作表。 |
| `work.cowork.w3.sheets.sortAscendingAction` | None | Sort A to Z | Sắp xếp A đến Z | 昇順で並べ替え | 升序排列 | 遞增排序 |
| `work.cowork.w3.sheets.sortDescendingAction` | None | Sort Z to A | Sắp xếp Z đến A | 降順で並べ替え | 降序排列 | 遞減排序 |
| `work.cowork.w3.sheets.filterToggleAction` | None | Filter | Bộ lọc | フィルタ | 筛选 | 篩選 |
| `work.cowork.w3.sheets.clearFiltersAction` | None | Clear filters | Xóa bộ lọc | フィルタをクリア | 清除筛选 | 清除篩選 |
| `work.cowork.w3.sheets.numberFormatLabel` | None | Number format | Định dạng số | 表示形式 | 数字格式 | 數值格式 |
| `work.cowork.w3.sheets.formatNumberAction` | None | Number | Số | 数値 | 数字 | 數值 |
| `work.cowork.w3.sheets.formatCurrencyAction` | None | Currency | Tiền tệ | 通貨 | 货币 | 貨幣 |
| `work.cowork.w3.sheets.formatPercentAction` | None | Percent | Phần trăm | パーセント | 百分比 | 百分比 |
| `work.cowork.w3.sheets.formatDateAction` | None | Date | Ngày | 日付 | 日期 | 日期 |
| `work.cowork.w3.sheets.formatBoldAction` | None | Bold | Đậm | 太字 | 加粗 | 粗體 |
| `work.cowork.w3.sheets.formatItalicAction` | None | Italic | Nghiêng | 斜体 | 斜体 | 斜體 |
| `work.cowork.w3.sheets.formatAlignLabel` | None | Alignment | Căn lề | 配置 | 对齐方式 | 對齊方式 |
| `work.cowork.w3.sheets.formatTextColorAction` | None | Text color | Màu chữ | 文字色 | 字体颜色 | 文字色彩 |
| `work.cowork.w3.sheets.formatFillColorAction` | None | Fill color | Màu nền ô | 塗りつぶしの色 | 填充颜色 | 填滿色彩 |
| `work.cowork.w3.sheets.formatWrapTextAction` | None | Wrap text | Xuống dòng tự động | テキストを折り返す | 自动换行 | 自動換列 |
| `work.cowork.w3.sheets.insertRowAction` | None | Insert row | Chèn hàng | 行を挿入 | 插入行 | 插入列 |
| `work.cowork.w3.sheets.insertColumnAction` | None | Insert column | Chèn cột | 列を挿入 | 插入列 | 插入欄 |
| `work.cowork.w3.sheets.freezePanesAction` | None | Freeze rows or columns | Cố định hàng hoặc cột | 行または列を固定 | 冻结行或列 | 凍結列或欄 |
| `work.cowork.w3.sheets.selectionRangeBadge` | `%1$@` | Selected: %1$@ | Đang chọn: %1$@ | 選択範囲：%1$@ | 已选：%1$@ | 已選取：%1$@ |
| `work.cowork.w3.sheets.selectionRangeAriaLabel` | `%1$@` | Selected cell range %1$@ | Vùng ô đang chọn %1$@ | 選択中のセル範囲 %1$@ | 已选单元格区域 %1$@ | 已選取儲存格範圍 %1$@ |
| `work.cowork.w3.sheets.proposalBannerTitle` | None | Assistant proposed spreadsheet changes | Trợ lý đã đề xuất thay đổi trên bảng tính | アシスタントがスプレッドシートの変更を提案しました | 助手提出了电子表格更改建议 | 助理提出了試算表變更建議 |
| `work.cowork.w3.sheets.proposalBannerRange` | `%1$@` | Proposed edits in %1$@ | Đề xuất chỉnh sửa tại %1$@ | %1$@ への変更案 | 对 %1$@ 的更改建议 | 對 %1$@ 的變更建議 |
| `work.cowork.w3.sheets.proposalCellsSingle` | None | 1 cell updated | 1 ô được cập nhật | 1 セル更新 | 已更新 1 个单元格 | 已更新 1 個儲存格 |
| `work.cowork.w3.sheets.proposalCellsCount` | `%1$lld` | %1$lld cells updated | %1$lld ô được cập nhật | %1$lld セル更新 | 已更新 %1$lld 个单元格 | 已更新 %1$lld 個儲存格 |
| `work.cowork.w3.sheets.acceptChangesAction` | None | Accept changes | Chấp nhận thay đổi | 変更を承認 | 接受更改 | 接受變更 |
| `work.cowork.w3.sheets.rejectChangesAction` | None | Reject changes | Từ chối thay đổi | 変更を却下 | 拒绝更改 | 拒絕變更 |
| `work.cowork.w3.sheets.proposalAcceptedToast` | None | Applied proposed spreadsheet changes. | Đã áp dụng các thay đổi đề xuất trên bảng tính. | 提案されたスプレッドシートの変更を適用しました。 | 已应用建议的电子表格更改。 | 已套用建議的試算表變更。 |
| `work.cowork.w3.sheets.proposalRejectedToast` | None | Discarded proposed spreadsheet changes. | Đã bỏ qua các thay đổi đề xuất trên bảng tính. | 提案されたスプレッドシートの変更を破棄しました。 | 已放弃建议的电子表格更改。 | 已捨棄建議的試算表變更。 |

---

## 4. `W3c` Design & Slides Studio (`work.cowork.w3.design.*` & `work.cowork.w3.slides.*`)

### 4.1 HTML Design Studio (`work.cowork.w3.design.*`)

- Covers the Preview / Edit mode toggle, inspector sections (`Text`, `Typography`, `Colors`, `Spacing`, `Layout`, `Image`, `Link`) and field labels, the §6.3 G-6 dynamically generated element refusal notice, the §6.3 G-8 SVG view-only notice (`Edit by asking the assistant`), Export to PowerPoint (`.pptx`) / PDF labels, the §6.3 G-7 calm note for pages with external or linked assets, and the post-assistant-update banner (file replacement -> **Restore previous version**, never "Undo").

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w3.design.modeToggleLabel` | None | Design mode | Chế độ thiết kế | デザインモード | 设计模式 | 設計模式 |
| `work.cowork.w3.design.modePreview` | None | Preview | Xem trước | プレビュー | 预览 | 預覽 |
| `work.cowork.w3.design.modePreviewHint` | None | View the design as it appears | Xem thiết kế ở dạng hiển thị hoàn chỉnh | デザインの表示を確認します | 以成品效果查看设计 | 以成品效果檢視設計 |
| `work.cowork.w3.design.modeEdit` | None | Edit | Chỉnh sửa | 編集 | 编辑 | 編輯 |
| `work.cowork.w3.design.modeEditHint` | None | Click elements to edit text, layout, and styles | Nhấp vào phần tử để sửa văn bản, bố cục và kiểu dáng | 要素をクリックしてテキスト、レイアウト、スタイルを編集します | 点击元素以编辑文本、布局和样式 | 點選元素以編輯文字、版面與樣式 |
| `work.cowork.w3.design.inspectorTitle` | None | Inspector | Thuộc tính | インスペクタ | 检查器 | 屬性面板 |
| `work.cowork.w3.design.inspectorEmptyState` | None | Select an element on the page to inspect or edit it. | Chọn một phần tử trên trang để xem hoặc chỉnh sửa. | ページ上の要素を選択すると、詳細の確認や編集ができます。 | 选择页面上的元素以查看或编辑。 | 選取頁面上的元素以檢視或編輯。 |
| `work.cowork.w3.design.selectionElementBadge` | `%1$@` | Selected: %1$@ | Đang chọn: %1$@ | 選択中：%1$@ | 已选：%1$@ | 已選取：%1$@ |
| `work.cowork.w3.design.sectionText` | None | Text | Văn bản | テキスト | 文本 | 文字 |
| `work.cowork.w3.design.sectionTypography` | None | Typography | Kiểu chữ | タイポグラフィ | 排版 | 字體排版 |
| `work.cowork.w3.design.sectionColors` | None | Colors | Màu sắc | カラー | 颜色 | 色彩 |
| `work.cowork.w3.design.sectionSpacing` | None | Spacing | Khoảng cách | 間隔 | 间距 | 間距 |
| `work.cowork.w3.design.sectionLayout` | None | Layout | Bố cục | レイアウト | 布局 | 版面 |
| `work.cowork.w3.design.sectionImage` | None | Image | Hình ảnh | 画像 | 图片 | 圖片 |
| `work.cowork.w3.design.sectionLink` | None | Link | Liên kết | リンク | 链接 | 連結 |
| `work.cowork.w3.design.fieldTextContent` | None | Content | Nội dung | 内容 | 内容 | 內容 |
| `work.cowork.w3.design.fieldFontFamily` | None | Font | Phông chữ | フォント | 字体 | 字型 |
| `work.cowork.w3.design.fieldFontSize` | None | Size | Cỡ chữ | サイズ | 字号 | 字體大小 |
| `work.cowork.w3.design.fieldFontWeight` | None | Weight | Độ đậm | 太さ | 字重 | 字重 |
| `work.cowork.w3.design.fieldLineHeight` | None | Line height | Chiều cao dòng | 行の高さ | 行高 | 行高 |
| `work.cowork.w3.design.fieldTextColor` | None | Text color | Màu chữ | 文字色 | 文字颜色 | 文字色彩 |
| `work.cowork.w3.design.fieldBackgroundColor` | None | Background | Màu nền | 背景 | 背景色 | 背景色彩 |
| `work.cowork.w3.design.fieldPadding` | None | Padding | Đệm trong | 内側の余白 | 内边距 | 內距 |
| `work.cowork.w3.design.fieldMargin` | None | Margin | Lề ngoài | 外側の余白 | 外边距 | 外距 |
| `work.cowork.w3.design.fieldWidth` | None | Width | Chiều rộng | 幅 | 宽度 | 寬度 |
| `work.cowork.w3.design.fieldHeight` | None | Height | Chiều cao | 高さ | 高度 | 高度 |
| `work.cowork.w3.design.fieldAlignment` | None | Alignment | Căn chỉnh | 配置 | 对齐方式 | 對齊方式 |
| `work.cowork.w3.design.fieldImageSource` | None | Image source | Nguồn ảnh | 画像ソース | 图片来源 | 圖片來源 |
| `work.cowork.w3.design.fieldImageReplaceAction` | None | Replace image | Thay hình ảnh | 画像を置き換え | 替换图片 | 取代圖片 |
| `work.cowork.w3.design.fieldImageAltText` | None | Alt text | Văn bản thay thế | 代替テキスト | 替代文本 | 替代文字 |
| `work.cowork.w3.design.fieldLinkUrl` | None | Link URL | Địa chỉ liên kết | リンク URL | 链接地址 | 連結網址 |
| `work.cowork.w3.design.fieldLinkPlaceholder` | None | https://example.com | https://example.com | https://example.com | https://example.com | https://example.com |
| `work.cowork.w3.design.fieldLinkInvalidError` | None | Enter a valid web, email, or relative link. | Nhập liên kết web, email hoặc đường dẫn tương đối hợp lệ. | 有効な Web リンク、メールアドレス、または相対リンクを入力してください。 | 请输入有效的网页、邮箱或相对链接。 | 請輸入有效的網頁、電子郵件或相對連結。 |
| `work.cowork.w3.design.runtimeElementTitle` | None | This element can’t be edited directly | Không thể chỉnh sửa trực tiếp phần tử này | この要素は直接編集できません | 此元素无法直接编辑 | 無法直接編輯此元素 |
| `work.cowork.w3.design.runtimeElementBody` | None | This part of the page is generated dynamically when the page runs, so it can’t be edited directly here. Ask the assistant to change it instead. | Phần này của trang được tạo động khi trang chạy nên không thể chỉnh sửa trực tiếp tại đây. Hãy nhờ trợ lý thay đổi giúp bạn. | ページのこの部分は実行時に動的に生成されるため、ここでは直接編集できません。代わりにアシスタントに変更を依頼してください。 | 页面的这一部分在页面运行时动态生成，因此无法在此直接编辑。请改由助手为你修改。 | 頁面的這一部分會在頁面執行時動態產生，因此無法在此直接編輯。請改由助理為你修改。 |
| `work.cowork.w3.design.runtimeElementShort` | None | Generated dynamically when the page runs. Ask the assistant to edit it. | Được tạo động khi trang chạy. Hãy nhờ trợ lý chỉnh sửa. | 実行時に動的に生成されます。編集はアシスタントに依頼してください。 | 页面运行时动态生成。请让助手帮你编辑。 | 頁面執行時動態產生。請由助理協助編輯。 |
| `work.cowork.w3.design.editNotAllowedError` | None | That edit couldn’t be applied to this page. Your file wasn’t changed. | Không thể áp dụng chỉnh sửa đó cho trang này. Tệp của bạn chưa bị thay đổi. | その編集はこのページに適用できませんでした。ファイルは変更されていません。 | 无法将该编辑应用到此页面。你的文件未作更改。 | 無法將該編輯套用至此頁面。你的檔案並未變更。 |
| `work.cowork.w3.design.svgViewOnlyBadge` | None | View only | Chỉ xem | 閲覧専用 | 只读 | 唯讀 |
| `work.cowork.w3.design.svgViewOnlyTitle` | None | Edit by asking the assistant | Nhờ trợ lý chỉnh sửa | アシスタントに編集を依頼 | 让助手为你编辑 | 請助理為你編輯 |
| `work.cowork.w3.design.svgViewOnlyBody` | None | Vector graphics open in view-only mode here. Describe the change you want in chat and the assistant will update the file. | Đồ họa vector hiện mở ở chế độ chỉ xem tại đây. Hãy mô tả thay đổi bạn muốn trong khung trò chuyện để trợ lý cập nhật tệp. | ベクター画像はここでは閲覧専用で開かれます。チャットで希望の変更を伝えると、アシスタントがファイルを更新します。 | 矢量图形在此以只读模式打开。在对话中说明你想要的修改，助手会更新此文件。 | 向量圖形在此以唯讀模式開啟。在對話中說明你想要的變更，助理會更新此檔案。 |
| `work.cowork.w3.design.exportMenuAction` | None | Export | Xuất | 書き出し | 导出 | 匯出 |
| `work.cowork.w3.design.exportPptxAction` | None | Export to PowerPoint (.pptx) | Xuất sang PowerPoint (.pptx) | PowerPoint（.pptx）に書き出し | 导出为 PowerPoint（.pptx） | 匯出為 PowerPoint（.pptx） |
| `work.cowork.w3.design.exportPdfAction` | None | Export to PDF | Xuất sang PDF | PDF に書き出し | 导出为 PDF | 匯出為 PDF |
| `work.cowork.w3.design.exportingPptxStatus` | None | Exporting to PowerPoint… | Đang xuất sang PowerPoint… | PowerPoint に書き出し中… | 正在导出为 PowerPoint… | 正在匯出為 PowerPoint… |
| `work.cowork.w3.design.exportingPdfStatus` | None | Exporting to PDF… | Đang xuất sang PDF… | PDF に書き出し中… | 正在导出为 PDF… | 正在匯出為 PDF… |
| `work.cowork.w3.design.exportSuccessToast` | `%1$@` | Exported %1$@. | Đã xuất %1$@. | %1$@ を書き出しました。 | 已导出 %1$@。 | 已匯出 %1$@。 |
| `work.cowork.w3.design.exportErrorToast` | None | Couldn’t export this design right now. | Hiện chưa thể xuất thiết kế này. | 現在このデザインを書き出せませんでした。 | 暂时无法导出此设计。 | 暫時無法匯出此設計。 |
| `work.cowork.w3.design.linkedAssetsNoticeTitle` | None | Editable in Work only | Chỉ chỉnh sửa trong Work | Work 内でのみ編集可能 | 仅限在 Work 中编辑 | 僅限於 Work 中編輯 |
| `work.cowork.w3.design.linkedAssetsNoticeBody` | None | This page uses external or linked assets, so you can edit and preview it in Work, but it can’t be saved to Drive as a standalone page. Export to PowerPoint or PDF to share it. | Trang này có dùng tài nguyên bên ngoài hoặc tài nguyên liên kết nên bạn có thể chỉnh sửa và xem trước trong Work, nhưng chưa thể lưu vào Drive dưới dạng trang độc lập. Hãy xuất sang PowerPoint hoặc PDF để chia sẻ. | このページは外部またはリンクされた素材を使用しているため、Work 内で編集とプレビューはできますが、単体ページとして Drive に保存することはできません。共有するには PowerPoint または PDF に書き出してください。 | 此页面使用了外部或关联资源，因此可以在 Work 中编辑和预览，但无法作为独立页面保存到 Drive。你可以导出为 PowerPoint 或 PDF 来分享。 | 此頁面使用了外部或連結資源，因此可以在 Work 中編輯與預覽，但無法以獨立頁面形式儲存至 Drive。你可以匯出為 PowerPoint 或 PDF 來分享。 |
| `work.cowork.w3.design.linkedAssetsNoticeShort` | None | Uses linked assets. Editable in Work, not available to save to Drive as a standalone page. | Có dùng tài nguyên liên kết. Chỉnh sửa được trong Work, không thể lưu vào Drive dưới dạng trang độc lập. | リンク素材を使用。Work で編集できますが、単体ページとして Drive には保存できません。 | 包含关联资源。可在 Work 中编辑，无法作为独立页面保存到 Drive。 | 包含連結資源。可在 Work 中編輯，無法以獨立頁面形式儲存至 Drive。 |
| `work.cowork.w3.design.assistantUpdatedBanner` | None | The assistant updated this design. Use Restore previous version to go back. | Trợ lý vừa cập nhật thiết kế này. Dùng Khôi phục phiên bản trước để quay lại. | アシスタントがこのデザインを更新しました。戻るには「前のバージョンを復元」を使います。 | 助手已更新此设计。使用“恢复上一版本”可返回之前的内容。 | 助理已更新此設計。使用「還原上一個版本」可回到先前的內容。 |

### 4.2 Slides Studio (`.pptx`) (`work.cowork.w3.slides.*`)

- Covers the slide rail aria/labels (`Slide %1$lld of %2$lld`), slide navigation and slide actions (Level 2 actions marked in manifest), speaker notes placeholder and toggle, slideshow start/exit, text and shape formatting toolbar labels, selected shape badge, and proposal accept/reject controls per §6.3.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w3.slides.slideRailAriaLabel` | None | Slide list | Danh sách trang trình bày | スライド一覧 | 幻灯片列表 | 投影片清單 |
| `work.cowork.w3.slides.slideCounter` | `%1$lld`, `%2$lld` | Slide %1$lld of %2$lld | Trang trình bày %1$lld / %2$lld | スライド %1$lld / %2$lld | 第 %1$lld 张幻灯片，共 %2$lld 张 | 第 %1$lld 張投影片，共 %2$lld 張 |
| `work.cowork.w3.slides.slideThumbnailAriaLabel` | `%1$lld`, `%2$lld` | Go to slide %1$lld of %2$lld | Chuyển đến trang trình bày %1$lld / %2$lld | スライド %1$lld / %2$lld に移動 | 转到第 %1$lld 张幻灯片（共 %2$lld 张） | 前往第 %1$lld 張投影片（共 %2$lld 張） |
| `work.cowork.w3.slides.previousSlideAction` | None | Previous slide | Trang trước | 前のスライド | 上一张幻灯片 | 上一張投影片 |
| `work.cowork.w3.slides.nextSlideAction` | None | Next slide | Trang tiếp theo | 次のスライド | 下一张幻灯片 | 下一張投影片 |
| `work.cowork.w3.slides.addSlideAction` | None | Add slide | Thêm trang trình bày | スライドを追加 | 添加幻灯片 | 新增投影片 |
| `work.cowork.w3.slides.duplicateSlideAction` | None | Duplicate slide | Nhân bản trang trình bày | スライドを複製 | 复制幻灯片 | 複製投影片 |
| `work.cowork.w3.slides.deleteSlideAction` | None | Delete slide | Xóa trang trình bày | スライドを削除 | 删除幻灯片 | 刪除投影片 |
| `work.cowork.w3.slides.deleteSlideConfirmTitle` | `%1$lld` | Delete slide %1$lld? | Xóa trang trình bày %1$lld? | スライド %1$lld を削除しますか？ | 删除第 %1$lld 张幻灯片？ | 要刪除第 %1$lld 張投影片嗎？ |
| `work.cowork.w3.slides.deleteSlideConfirmBody` | None | This removes the slide and its speaker notes from the presentation. | Thao tác này sẽ xóa trang trình bày cùng ghi chú diễn giả của trang đó khỏi bài thuyết trình. | この操作により、スライドとその発表者ノートがプレゼンテーションから削除されます。 | 这将从演示文稿中删除此幻灯片及其演讲者备注。 | 這會從簡報中刪除此投影片及其演講者備忘稿。 |
| `work.cowork.w3.slides.speakerNotesLabel` | None | Speaker notes | Ghi chú diễn giả | 発表者ノート | 演讲者备注 | 演講者備忘稿 |
| `work.cowork.w3.slides.speakerNotesPlaceholder` | None | Add speaker notes for this slide… | Thêm ghi chú diễn giả cho trang này… | このスライドの発表者ノートを追加… | 为此幻灯片添加演讲者备注… | 為此投影片新增演講者備忘稿… |
| `work.cowork.w3.slides.speakerNotesToggle` | None | Notes | Ghi chú | ノート | 备注 | 備忘稿 |
| `work.cowork.w3.slides.startSlideshowAction` | None | Start slideshow | Bắt đầu trình chiếu | スライドショーを開始 | 开始放映幻灯片 | 開始播放投影片 |
| `work.cowork.w3.slides.presentFromCurrentAction` | None | Present from current slide | Trình chiếu từ trang hiện tại | 現在のスライドから開始 | 从当前幻灯片开始放映 | 從目前投影片開始播放 |
| `work.cowork.w3.slides.exitSlideshowAction` | None | Exit slideshow | Thoát trình chiếu | スライドショーを終了 | 退出幻灯片放映 | 結束投影片播放 |
| `work.cowork.w3.slides.slideshowExitHint` | `%1$@` | Press %1$@ to exit slideshow | Nhấn %1$@ để thoát trình chiếu | %1$@ を押してスライドショーを終了 | 按 %1$@ 退出幻灯片放映 | 按 %1$@ 結束投影片播放 |
| `work.cowork.w3.slides.toolbarFontFamily` | None | Font | Phông chữ | フォント | 字体 | 字型 |
| `work.cowork.w3.slides.toolbarFontSize` | None | Font size | Cỡ chữ | フォントサイズ | 字号 | 字體大小 |
| `work.cowork.w3.slides.toolbarBold` | None | Bold | Đậm | 太字 | 加粗 | 粗體 |
| `work.cowork.w3.slides.toolbarItalic` | None | Italic | Nghiêng | 斜体 | 斜体 | 斜體 |
| `work.cowork.w3.slides.toolbarUnderline` | None | Underline | Gạch chân | 下線 | 下划线 | 底線 |
| `work.cowork.w3.slides.toolbarTextColor` | None | Text color | Màu chữ | 文字色 | 文字颜色 | 文字色彩 |
| `work.cowork.w3.slides.toolbarAlignment` | None | Alignment | Căn lề | 配置 | 对齐方式 | 對齊方式 |
| `work.cowork.w3.slides.toolbarList` | None | List | Danh sách | 箇条書き | 列表 | 清單 |
| `work.cowork.w3.slides.toolbarShapeFill` | None | Shape fill | Màu nền hình khối | 図形の塗りつぶし | 形状填充 | 圖案填滿 |
| `work.cowork.w3.slides.toolbarShapeOutline` | None | Shape outline | Viền hình khối | 図形の枠線 | 形状轮廓 | 圖案外框 |
| `work.cowork.w3.slides.toolbarInsertTextBox` | None | Text box | Hộp văn bản | テキストボックス | 文本框 | 文字方塊 |
| `work.cowork.w3.slides.toolbarInsertShape` | None | Shape | Hình khối | 図形 | 形状 | 圖案 |
| `work.cowork.w3.slides.toolbarInsertImage` | None | Image | Hình ảnh | 画像 | 图片 | 圖片 |
| `work.cowork.w3.slides.selectionShapeBadge` | `%1$@` | Selected: %1$@ | Đang chọn: %1$@ | 選択中：%1$@ | 已选：%1$@ | 已選取：%1$@ |
| `work.cowork.w3.slides.proposalBannerTitle` | None | Assistant proposed slide changes | Trợ lý đã đề xuất thay đổi trên trang trình bày | アシスタントがスライドの変更を提案しました | 助手提出了幻灯片更改建议 | 助理提出了投影片變更建議 |
| `work.cowork.w3.slides.proposalBannerSlide` | `%1$lld` | Proposed edits on slide %1$lld | Đề xuất chỉnh sửa trên trang %1$lld | スライド %1$lld への変更案 | 第 %1$lld 张幻灯片的更改建议 | 第 %1$lld 張投影片的變更建議 |
| `work.cowork.w3.slides.acceptProposalAction` | None | Accept changes | Chấp nhận thay đổi | 変更を承認 | 接受更改 | 接受變更 |
| `work.cowork.w3.slides.rejectProposalAction` | None | Reject changes | Từ chối thay đổi | 変更を却下 | 拒绝更改 | 拒絕變更 |
| `work.cowork.w3.slides.proposalAcceptedToast` | None | Applied proposed slide changes. | Đã áp dụng các thay đổi đề xuất trên trang trình bày. | 提案されたスライドの変更を適用しました。 | 已应用建议的幻灯片更改。 | 已套用建議的投影片變更。 |
| `work.cowork.w3.slides.proposalRejectedToast` | None | Discarded proposed slide changes. | Đã bỏ qua các thay đổi đề xuất trên trang trình bày. | 提案されたスライドの変更を破棄しました。 | 已放弃建议的幻灯片更改。 | 已捨棄建議的投影片變更。 |

---

## 5. Placeholder Manifest

Every parameterized key uses clean positional format specifiers (`%1$@`, `%2$@`, `%1$lld`, `%2$lld`) with 1:1 placeholder parity across all 5 locales and zero raw ICU `{...}` braces.

| # | Key | Position 1 | Position 2 | Formatting Notes |
| --- | --- | --- | --- | --- |
| 1 | `work.cowork.w3.common.loadingNamedFile` | `%1$@` — string (display filename, e.g. `Project Brief.docx`) | — | Use human display filename, never full filesystem path |
| 2 | `work.cowork.w3.common.readOnlyFallbackNamedBody` | `%1$@` — string (display filename, e.g. `Budget Forecast.xlsx`) | — | Shown when neither primary nor backup editor can open the file |
| 3 | `work.cowork.w3.common.shortcutSave` | `%1$@` — string (platform key chord, e.g. `⌘S` or `Ctrl+S`) | — | Tooltip / menu shortcut hint |
| 4 | `work.cowork.w3.common.shortcutUndoLive` | `%1$@` — string (platform key chord, e.g. `⌘Z` or `Ctrl+Z`) | — | Strictly bound to verified in-place live-editor transactions (§5.5) |
| 5 | `work.cowork.w3.common.shortcutRedoLive` | `%1$@` — string (platform key chord, e.g. `⇧⌘Z` or `Ctrl+Y`) | — | Strictly bound to verified in-place live-editor transactions (§5.5) |
| 6 | `work.cowork.w3.common.shortcutFind` | `%1$@` — string (platform key chord, e.g. `⌘F` or `Ctrl+F`) | — | Tooltip / menu shortcut hint |
| 7 | `work.cowork.w3.common.shortcutExpandPanel` | `%1$@` — string (platform key chord, e.g. `⌥⌘E` or `Ctrl+Alt+E`) | — | Maximizes the right studio panel for focus editing (§2.2) |
| 8 | `work.cowork.w3.common.liveUndoHint` | `%1$@` — string (platform key chord, e.g. `⌘Z` or `Ctrl+Z`) | — | Shown only after a verified in-place live-editor transaction (§5.5) |
| 9 | `work.cowork.w3.docs.pendingSuggestionsCount` | `%1$lld` — integer (count of pending tracked changes, >= 2 or 0) | — | Use `pendingSuggestionsSingle` when count equals `1` |
| 10 | `work.cowork.w3.docs.acceptAllConfirmBody` | `%1$lld` — integer (count of pending suggestions) | — | Confirmation dialog body for accepting all suggestions |
| 11 | `work.cowork.w3.docs.rejectAllConfirmBody` | `%1$lld` — integer (count of pending suggestions) | — | Confirmation dialog body for rejecting all suggestions |
| 12 | `work.cowork.w3.docs.commentsCount` | `%1$lld` — integer (total open comments, >= 2 or 0) | — | Use `commentsSingle` when count equals `1` |
| 13 | `work.cowork.w3.sheets.deleteSheetConfirmTitle` | `%1$@` — string (sheet name, e.g. `Q4 Revenue`) | — | Confirmation dialog title before deleting a sheet |
| 14 | `work.cowork.w3.sheets.selectionRangeBadge` | `%1$@` — string (A1 selection range, e.g. `Sheet1!B2:D9` or `B2:D9`) | — | Compact badge displaying active spreadsheet selection |
| 15 | `work.cowork.w3.sheets.selectionRangeAriaLabel` | `%1$@` — string (A1 selection range, e.g. `Sheet1!B2:D9` or `B2:D9`) | — | Screen-reader label for selection range badge |
| 16 | `work.cowork.w3.sheets.proposalBannerRange` | `%1$@` — string (affected sheet/range, e.g. `E2:E9` or `Summary!B2:E9`) | — | Proposal review bar scope summary |
| 17 | `work.cowork.w3.sheets.proposalCellsCount` | `%1$lld` — integer (number of proposed cell updates, >= 2) | — | Use `proposalCellsSingle` when count equals `1` |
| 18 | `work.cowork.w3.design.selectionElementBadge` | `%1$@` — string (human element label, e.g. `Heading`, `Button`, `Hero image`) | — | Compact inspector header badge for selected design element |
| 19 | `work.cowork.w3.design.exportSuccessToast` | `%1$@` — string (exported filename, e.g. `Product Launch Deck.pptx`) | — | Toast confirmation after `.pptx` or `.pdf` export |
| 20 | `work.cowork.w3.slides.slideCounter` | `%1$lld` — integer (1-based current slide number) | `%2$lld` — integer (total slide count) | Slide rail / canvas footer counter (`Slide 3 of 12`) |
| 21 | `work.cowork.w3.slides.slideThumbnailAriaLabel` | `%1$lld` — integer (1-based slide number) | `%2$lld` — integer (total slide count) | Accessible button label for each slide thumbnail in the rail |
| 22 | `work.cowork.w3.slides.deleteSlideConfirmTitle` | `%1$lld` — integer (1-based slide number) | — | Level 2 gated confirmation title before deleting a slide (§6.3) |
| 23 | `work.cowork.w3.slides.slideshowExitHint` | `%1$@` — string (exit key label, e.g. `Esc`) | — | Subtle overlay hint during fullscreen slideshow |
| 24 | `work.cowork.w3.slides.selectionShapeBadge` | `%1$@` — string (human shape label, e.g. `Title text`, `Chart box`) | — | Compact badge displaying currently selected shape on the slide |
| 25 | `work.cowork.w3.slides.proposalBannerSlide` | `%1$lld` — integer (1-based slide number) | — | Proposal review bar caption naming the target slide |

---

## 6. Summary & Verification Checklist

### Key Totals
- **Key prefix:** `work.cowork.w3.*`
- **Total locked keys:** `198` keys
  - Section 1 — Shared Studio Shell (`work.cowork.w3.common.*`): `29` keys
  - Section 2 — `W3a` Docs Studio (`work.cowork.w3.docs.*`): `38` keys
  - Section 3 — `W3b` Sheets Studio (`work.cowork.w3.sheets.*`): `43` keys
  - Section 4.1 — `W3c` HTML Design Studio (`work.cowork.w3.design.*`): `51` keys
  - Section 4.2 — `W3c` Slides Studio (`.pptx`) (`work.cowork.w3.slides.*`): `37` keys
- **Total localized strings:** `198 × 5 = 990` strings
- **Parameterized keys:** `25` keys (`100%` positional specifiers, `0` raw `{name}` ICU braces)

### Verification Checklist
- [x] **Zero "Undo" misuse (§5.5):** File-replacement and restore strings (`work.cowork.w3.common.restorePreviousVersionAction`, `work.cowork.w3.common.replacedRestoreHint`, `work.cowork.w3.design.assistantUpdatedBanner`) strictly use **Restore previous version** (`Khôi phục phiên bản trước` / `前のバージョンを復元` / `恢复上一版本` / `還原上一個版本`) with zero occurrences of `Undo` / `Hoàn tác` / `元に戻す` / `撤销` / `復原`. "Undo" appears exclusively on the verified in-place live-editor keys (`shortcutUndoLive`, `liveUndoHint`).
- [x] **Zero vendor or internal jargon across all 990 localized strings:** Verified `0` occurrences of `OOXML`, `BetterOffice`, `EigenPal`, `OpenDesign`, `PptxGenJS`, `dom-to-pptx`, `TipTap`, `IronCalc`, `Univer`, `WASM`, `WebAssembly`, `CSP`, `iframe`, `srcdoc`, `DOMParser`, `XMLSerializer`, `SHA-256`, `baseSha256`, `expectedSha256`, `sourceSha256`, `STALE_TARGET`, `STALE_BASE`, `RECONCILE_REQUIRED`, `MCP`, `parse5`, `data-od-`, `WorkFileWriter`, `WorkPanelBroker`, `ArtifactFileSync`, `BrowserDocumentFrame`, `Web Worker`, `nonce`, `sandbox`, `postMessage`, `patcher`, `settlement`, `allow-list`, `BO-PROOF`, `G-6`, `G-7`, `G-8`, `W3a`, `W3b`, `W3c`, `API`, or `RPC`.
- [x] **Section coverage complete:**
  - Shared Studio Shell (`work.cowork.w3.common.*`): loading, saved/saving/unsaved/retry, read-only fallback, offline fonts ready/loading/error/retry, keyboard shortcut hints, live undo vs. file-replacement restore boundary.
  - `W3a` Docs Studio (`work.cowork.w3.docs.*`): `Editing` / `Suggesting` / `Viewing` switcher, tracked-changes review bar (`Accept`, `Reject`, `Accept all`, `Reject all`, `%1$lld` pending suggestions count), comments, and vendor-free calm backup Word editor fallback notice.
  - `W3b` Sheets Studio (`work.cowork.w3.sheets.*`): formula bar placeholder, sheet tab actions (`Add sheet`, `Rename sheet`, `Delete sheet`), sort/filter/format toolbar labels, `%1$@` selection range badge, and proposal review (`Accept changes`, `Reject changes`).
  - `W3c` HTML Design Studio (`work.cowork.w3.design.*`): Preview / Edit toggle, all 7 inspector sections (`Text`, `Typography`, `Colors`, `Spacing`, `Layout`, `Image`, `Link`), G-6 dynamically generated element refusal notice, G-8 SVG view-only notice (`Edit by asking the assistant`), Export to PowerPoint (`.pptx`) / PDF labels, G-7 linked-assets Work-only edit note, and post-assistant-update file-replacement banner.
  - `W3c` Slides Studio (`work.cowork.w3.slides.*`): slide rail aria & `Slide %1$lld of %2$lld` counter, speaker notes placeholder, slideshow start/exit, text & shape formatting toolbar labels, and proposal accept/reject.
- [x] **1:1 placeholder parity & encoding integrity:** All `198` keys have unique `work.cowork.w3.*` identifiers, all `5` locales non-empty, identical positional placeholder sets across all `5` locales for all `25` parameterized keys, `0` raw `{...}` ICU braces, `0` exclamation marks (`!`, `！`), `0` `"please"` in `en`, and full Unicode NFC normalization across all `990` strings.
