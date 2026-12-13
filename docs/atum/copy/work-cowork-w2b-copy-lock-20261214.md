# Atum Work Cowork Upgrade (`REQ-WORK-COWORK-UPGRADE-01`) — Wave `W2b` — 5-Locale Copy Lock

- **Status:** LOCKED (`2026-12-14 ICT`) — Design Copywriting Authority lock for `REQ-WORK-COWORK-UPGRADE-01` Wave `W2b` (Version history drawer & tab menu, post-replacement banner/toast, dirty-editor conflict resolution dialog, live-edit reconcile/hold notice, and generic filename naming gate feedback).
- **Locales:** `en`, `vi`, `ja`, `zh` (Simplified Chinese), `zh-Hant` (Traditional Chinese).
- **Key Prefix:** `work.cowork.w2b.*`
- **Source Plan:** [plan-work-cowork-upgrade-20261208.md](file:///Users/NM/.config/t3-code/session-memory/plan-work-cowork-upgrade-20261208.md) Rev 4 FINAL — §§4.3 (items 1–2 & 5: atomic starter rename, generic filename gate, human naming), 5.4 (C3/C4/C5/C7: history preservation, dirty-editor conflict choices, honest shell/provider write boundary), and 5.5–5.6 (Undo vs. "Restore previous version" distinction, live-edit hold/reconcile status).
- **Hard Wording Rules Enforced:**
  1. **Never "Undo" on file replacements or history restores (§5.5):** Every file replacement (`work_commit_file`, file-backed writes, provider/shell writes, or reloaded buffers) and history restore action uses plain **"Restore previous version"** (`vi`: `Khôi phục phiên bản trước`, `ja`: `前のバージョンを復元`, `zh`: `恢复上一版本`, `zh-Hant`: `還原上一個版本`). Zero occurrences of `Undo` / `Hoàn tác` / `元に戻す` / `取り消す` / `撤销` / `復原` / `撤銷` in any user-facing string.
  2. **Honest C7 external/shell/provider write wording (§5.4 C7):** No user-facing string claims that a modification made directly on disk outside the participating editor contract was safe, atomic, hash-guarded, or automatically merged.
  3. **Plain human product language:** Zero internal, storage, or protocol jargon (`CAS`, `SHA-256`, `baseSha256`, `expectedSha256`, `currentSha256`, `diskSha256`, `O_NOFOLLOW`, `O_TRUNC`, `COPYFILE_FICLONE`, `WorkFileWriter`, `WorkPanelBroker`, `ArtifactFileSync`, `DocxFileSync`, `RECONCILE_REQUIRED`, `STALE_BASE`, `STALE_TARGET`, `MCP`, `requestId`, `editorInstanceId`, `unknown_outcome`, `already_committed`, `fsync`, `inode`, `symlink`, `SQLite`, `WAL`, `buffer`, `UUID`, `hex`, `regex`, `basename`, `payload`, `socket`, `RPC`, `API`, `ETag`, `If-Match`, `C1`–`C7`, `W2b`) in any localized string.
  4. **Positional placeholders only:** All parameterized strings use clean positional specifiers (`%1$@`, `%2$@`, `%1$lld`) with zero raw ICU curly braces across all 5 locales.
  5. **Voice, typography & encoding:** Calm, understated, direct; zero exclamation marks (`!`, `！`); zero `"please"` in `en`; curly apostrophes (`’`), middle dots (`·`), and proper ellipses (`…`) in `en`; Unicode NFC-normalized across all 5 locales.

---

## 1. Tab Menu & Version History Drawer/Popover (`work.cowork.w2b.history.*`)

- Covers the file tab menu entry (**Version history**), the version history drawer/popover header and retention note (20-version ring buffer), entry origin labels (`Saved by you`, `Saved by assistant`, `Before assistant turn`, `Restored`), loading and empty states, preview/compare controls, restore confirmation (clean and unsaved-edits variants), restoring progress, restore success confirmation, and restore/load error and retry states.
- All restore labels use **Restore previous version** / **Restore this version** — never "Undo".

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w2b.history.menuItem` | None | Version history | Lịch sử phiên bản | バージョン履歴 | 版本历史 | 版本紀錄 |
| `work.cowork.w2b.history.drawerTitle` | None | Version history | Lịch sử phiên bản | バージョン履歴 | 版本历史 | 版本紀錄 |
| `work.cowork.w2b.history.drawerSubtitle` | `%1$@` | Recent versions of %1$@ | Các phiên bản gần đây của %1$@ | %1$@ の最近のバージョン | %1$@ 的近期版本 | %1$@ 的近期版本 |
| `work.cowork.w2b.history.retentionNote` | `%1$lld` | Keeps up to %1$lld recent versions for this file. | Lưu tối đa %1$lld phiên bản gần đây cho tệp này. | このファイルの最近のバージョンを最大 %1$lld 件保持します。 | 此文件最多保留 %1$lld 个近期版本。 | 此檔案最多保留 %1$lld 個近期版本。 |
| `work.cowork.w2b.history.currentBadge` | None | Current | Hiện tại | 現在 | 当前 | 目前 |
| `work.cowork.w2b.history.sourceYou` | None | Saved by you | Bạn đã lưu | あなたが保存 | 由你保存 | 由你儲存 |
| `work.cowork.w2b.history.sourceAssistant` | None | Saved by assistant | Trợ lý đã lưu | アシスタントが保存 | 由助手保存 | 由助理儲存 |
| `work.cowork.w2b.history.sourceBeforeTurn` | None | Before assistant turn | Trước lượt của trợ lý | アシスタントのターン前 | 助手处理前 | 助理處理前 |
| `work.cowork.w2b.history.sourceRestored` | None | Restored | Đã khôi phục | 復元済み | 已恢复 | 已還原 |
| `work.cowork.w2b.history.entryMeta` | `%1$@`, `%2$@` | %1$@ · %2$@ | %1$@ · %2$@ | %1$@ · %2$@ | %1$@ · %2$@ | %1$@ · %2$@ |
| `work.cowork.w2b.history.loading` | None | Loading version history… | Đang tải lịch sử phiên bản… | バージョン履歴を読み込み中… | 正在加载版本历史… | 正在載入版本紀錄… |
| `work.cowork.w2b.history.emptyTitle` | None | No earlier versions yet | Chưa có phiên bản trước nào | 以前のバージョンはまだありません | 暂无早期版本 | 尚無先前版本 |
| `work.cowork.w2b.history.emptyBody` | None | Earlier versions appear here after you or the assistant save changes to this file. | Các phiên bản trước sẽ xuất hiện tại đây sau khi bạn hoặc trợ lý lưu thay đổi cho tệp này. | あなたまたはアシスタントがこのファイルに変更を保存すると、以前のバージョンがここに表示されます。 | 当你或助手保存对此文件的更改后，早期版本将显示在此处。 | 當你或助理儲存對此檔案的變更後，先前版本會顯示在這裡。 |
| `work.cowork.w2b.history.previewAction` | None | Preview | Xem trước | プレビュー | 预览 | 預覽 |
| `work.cowork.w2b.history.compareAction` | None | Compare with current | So sánh với bản hiện tại | 現在と比較 | 与当前版本比较 | 與目前版本比較 |
| `work.cowork.w2b.history.previewHeading` | `%1$@` | Previewing version from %1$@ | Đang xem trước phiên bản lúc %1$@ | %1$@ のバージョンをプレビュー中 | 正在预览 %1$@ 的版本 | 正在預覽 %1$@ 的版本 |
| `work.cowork.w2b.history.compareHeading` | `%1$@` | Comparing %1$@ with current file | Đang so sánh bản %1$@ với tệp hiện tại | %1$@ と現在のファイルを比較中 | 正在比较 %1$@ 与当前文件 | 正在比較 %1$@ 與目前檔案 |
| `work.cowork.w2b.history.restoreAction` | None | Restore previous version | Khôi phục phiên bản trước | 前のバージョンを復元 | 恢复上一版本 | 還原上一個版本 |
| `work.cowork.w2b.history.restoreSelectedAction` | None | Restore this version | Khôi phục phiên bản này | このバージョンを復元 | 恢复此版本 | 還原此版本 |
| `work.cowork.w2b.history.restoreConfirmTitle` | `%1$@` | Restore version from %1$@? | Khôi phục phiên bản lúc %1$@? | %1$@ のバージョンを復元しますか？ | 恢复 %1$@ 的版本？ | 要還原 %1$@ 的版本嗎？ |
| `work.cowork.w2b.history.restoreConfirmBody` | None | The current file will be replaced with this version. Your current version will still be kept in version history. | Tệp hiện tại sẽ được thay bằng phiên bản này. Phiên bản hiện tại của bạn vẫn được giữ trong lịch sử phiên bản. | 現在のファイルはこのバージョンに置き換えられます。現在のバージョンもバージョン履歴に保持されます。 | 当前文件将替换为此版本。你当前的版本仍会保留在版本历史中。 | 目前檔案將替換為此版本。你目前的版本仍會保留在版本紀錄中。 |
| `work.cowork.w2b.history.restoreConfirmDirtyBody` | None | You have unsaved edits in this file. Restoring replaces the file with this version, and the last saved file stays in version history. | Bạn đang có các chỉnh sửa chưa lưu trong tệp này. Việc khôi phục sẽ thay tệp bằng phiên bản này, còn tệp đã lưu gần nhất vẫn nằm trong lịch sử phiên bản. | このファイルには未保存の編集があります。復元するとファイルはこのバージョンに置き換わり、最後に保存されたファイルはバージョン履歴に残ります。 | 此文件中还有未保存的编辑。恢复后文件将替换为此版本，上次保存的文件仍保留在版本历史中。 | 此檔案中還有未儲存的編輯。還原後檔案將替換為此版本，上次儲存的檔案仍會保留在版本紀錄中。 |
| `work.cowork.w2b.history.restoring` | None | Restoring previous version… | Đang khôi phục phiên bản trước… | 前のバージョンを復元中… | 正在恢复上一版本… | 正在還原上一個版本… |
| `work.cowork.w2b.history.restoreSuccess` | `%1$@` | Restored a previous version of %1$@. | Đã khôi phục một phiên bản trước của %1$@. | %1$@ の前のバージョンを復元しました。 | 已恢复 %1$@ 的上一版本。 | 已還原 %1$@ 的上一個版本。 |
| `work.cowork.w2b.history.restoreSuccessNamed` | `%1$@`, `%2$@` | Restored %1$@ to the version from %2$@. | Đã khôi phục %1$@ về phiên bản lúc %2$@. | %1$@ を %2$@ のバージョンに復元しました。 | 已将 %1$@ 恢复到 %2$@ 的版本。 | 已將 %1$@ 還原至 %2$@ 的版本。 |
| `work.cowork.w2b.history.restoreError` | None | Couldn’t restore that version. Your current file wasn’t changed. | Chưa thể khôi phục phiên bản đó. Tệp hiện tại của bạn chưa bị thay đổi. | そのバージョンを復元できませんでした。現在のファイルは変更されていません。 | 无法恢复该版本。当前文件未作更改。 | 無法還原該版本。目前檔案並未變更。 |
| `work.cowork.w2b.history.restoreConflictError` | None | This file changed before the restore finished. Review the latest version and try again. | Tệp này đã thay đổi trước khi quá trình khôi phục hoàn tất. Hãy xem phiên bản mới nhất rồi thử lại. | 復元が完了する前にこのファイルが変更されました。最新バージョンを確認してからもう一度お試しください。 | 恢复完成前此文件发生了更改。查看最新版本后再试。 | 還原完成前此檔案發生了變更。檢視最新版本後再試一次。 |
| `work.cowork.w2b.history.loadError` | None | Couldn’t load version history right now. | Hiện chưa tải được lịch sử phiên bản. | 現在バージョン履歴を読み込めませんでした。 | 暂时无法加载版本历史。 | 暫時無法載入版本紀錄。 |
| `work.cowork.w2b.history.retryAction` | None | Try again | Thử lại | 再試行 | 重试 | 重試 |
| `work.cowork.w2b.history.closeAction` | None | Close | Đóng | 閉じる | 关闭 | 關閉 |

---

## 2. Post-Replacement Banner / Toast (`work.cowork.w2b.replaced.*`)

- Shown after an assistant file replacement or clean-editor reload from disk.
- Action is plainly **Restore previous version** (never "Undo"), with secondary access to **Version history** and **Dismiss**.
- External/disk reload strings (`diskReloadedBanner`, `diskReloadedBannerGeneric`, `externalDetailNote`) remain strictly honest under §5.4 C7 with zero claims of atomicity or write protection.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w2b.replaced.assistantBanner` | `%1$@` | %1$@ was updated by the assistant. | Trợ lý vừa cập nhật %1$@. | アシスタントが %1$@ を更新しました。 | 助手已更新 %1$@。 | 助理已更新 %1$@。 |
| `work.cowork.w2b.replaced.assistantBannerGeneric` | None | This file was updated by the assistant. | Trợ lý vừa cập nhật tệp này. | アシスタントがこのファイルを更新しました。 | 助手已更新此文件。 | 助理已更新此檔案。 |
| `work.cowork.w2b.replaced.diskReloadedBanner` | `%1$@` | %1$@ changed on disk and was reloaded. | %1$@ đã thay đổi trên ổ đĩa và vừa được tải lại. | %1$@ がディスク上で変更されたため再読み込みしました。 | %1$@ 在磁盘上已更改并已重新加载。 | %1$@ 在磁碟上已變更並已重新載入。 |
| `work.cowork.w2b.replaced.diskReloadedBannerGeneric` | None | This file changed on disk and was reloaded. | Tệp này đã thay đổi trên ổ đĩa và vừa được tải lại. | このファイルはディスク上で変更されたため再読み込みしました。 | 此文件在磁盘上已更改并已重新加载。 | 此檔案在磁碟上已變更並已重新載入。 |
| `work.cowork.w2b.replaced.detailNote` | None | The earlier version is kept in version history. | Phiên bản trước được giữ trong lịch sử phiên bản. | 以前のバージョンはバージョン履歴に保持されています。 | 之前的版本已保留在版本历史中。 | 先前的版本已保留在版本紀錄中。 |
| `work.cowork.w2b.replaced.externalDetailNote` | None | If a copy was saved before this turn, you can restore it from version history. | Nếu có bản lưu trước lượt này, bạn có thể khôi phục từ lịch sử phiên bản. | このターン開始前に保存されたコピーがある場合は、バージョン履歴から復元できます。 | 如果在本轮开始前保存了副本，你可以从版本历史中恢复。 | 如果在本輪開始前儲存了副本，你可以從版本紀錄中還原。 |
| `work.cowork.w2b.replaced.restoreAction` | None | Restore previous version | Khôi phục phiên bản trước | 前のバージョンを復元 | 恢复上一版本 | 還原上一個版本 |
| `work.cowork.w2b.replaced.viewHistoryAction` | None | Version history | Lịch sử phiên bản | バージョン履歴 | 版本历史 | 版本紀錄 |
| `work.cowork.w2b.replaced.dismissAction` | None | Dismiss | Đóng | 閉じる | 关闭 | 關閉 |

---

## 3. External / Conflict Resolution Dialog (`work.cowork.w2b.conflict.*`)

- Shown when an open editor has unsaved edits and the underlying file on disk changed (either from an assistant write or an external/shell/provider write under §5.4 C7).
- Exposes the three explicit choices from §5.4 C7: **Keep mine**, **Take the assistant’s** (or **Use the newer file** when the external writer isn’t specifically identified as the assistant), and **See changes**, plus **Cancel**, progress states, compare labels, confirmation toasts, and error states.
- Never claims shell/provider writes were atomic, hash-guarded, or automatically merged.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w2b.conflict.title` | None | This file changed while you were editing | Tệp này đã thay đổi trong lúc bạn đang chỉnh sửa | 編集中にこのファイルが変更されました | 你编辑期间此文件发生了更改 | 你編輯期間此檔案發生了變更 |
| `work.cowork.w2b.conflict.namedTitle` | `%1$@` | %1$@ changed while you were editing | %1$@ đã thay đổi trong lúc bạn đang chỉnh sửa | 編集中に %1$@ が変更されました | 你编辑期间 %1$@ 发生了更改 | 你編輯期間 %1$@ 發生了變更 |
| `work.cowork.w2b.conflict.assistantBody` | None | The assistant updated this file on disk while you had unsaved edits open. Your unsaved edits haven’t been overwritten. Choose which version to keep. | Trợ lý đã cập nhật tệp này trên ổ đĩa trong khi bạn có các chỉnh sửa chưa lưu đang mở. Các chỉnh sửa chưa lưu của bạn chưa bị ghi đè. Hãy chọn phiên bản muốn giữ. | 未保存の編集を開いている間に、アシスタントがディスク上のこのファイルを更新しました。未保存の編集は上書きされていません。残すバージョンを選んでください。 | 在你还有未保存的编辑时，助手更新了磁盘上的此文件。你未保存的编辑未被覆盖。请选择要保留的版本。 | 在你還有未儲存的編輯時，助理更新了磁碟上的此檔案。你未儲存的編輯並未被覆寫。請選擇要保留的版本。 |
| `work.cowork.w2b.conflict.externalBody` | None | This file was modified directly on disk while you had unsaved edits open. Your unsaved edits are still here, and nothing was merged automatically. Choose how to continue. | Tệp này đã bị chỉnh sửa trực tiếp trên ổ đĩa trong khi bạn có các chỉnh sửa chưa lưu đang mở. Các chỉnh sửa chưa lưu của bạn vẫn còn nguyên và không có gì bị gộp tự động. Hãy chọn cách tiếp tục. | 未保存の編集を開いている間に、このファイルがディスク上で直接変更されました。未保存の編集はそのまま残っており、自動マージは行われていません。続行方法を選んでください。 | 在你还有未保存的编辑时，此文件已在磁盘上被直接修改。你未保存的编辑仍保留在当前视图中，未进行自动合并。请选择如何继续。 | 在你還有未儲存的編輯時，此檔案已在磁碟上被直接修改。你未儲存的編輯仍保留在目前畫面中，未進行自動合併。請選擇如何繼續。 |
| `work.cowork.w2b.conflict.preservationNote` | None | Choosing Keep mine saves the newer file on disk in version history. You can compare both versions first with See changes. | Chọn Giữ bản của tôi sẽ lưu tệp mới hơn trên ổ đĩa vào lịch sử phiên bản. Bạn có thể so sánh hai phiên bản trước bằng Xem thay đổi. | 「自分の編集を残す」を選ぶと、ディスク上の新しいファイルはバージョン履歴に保存されます。先に「変更を確認」で両方を見比べることもできます。 | 选择“保留我的版本”会将磁盘上较新的文件保存到版本历史中。你也可以先点击“查看更改”对比两个版本。 | 選擇「保留我的版本」會將磁碟上較新的檔案儲存在版本紀錄中。你也可以先點選「檢視變更」比對兩個版本。 |
| `work.cowork.w2b.conflict.keepMineAction` | None | Keep mine | Giữ bản của tôi | 自分の編集を残す | 保留我的版本 | 保留我的版本 |
| `work.cowork.w2b.conflict.takeAssistantsAction` | None | Take the assistant’s | Dùng bản của trợ lý | アシスタントのバージョンを使う | 采用助手的版本 | 採用助理的版本 |
| `work.cowork.w2b.conflict.useNewerFileAction` | None | Use the newer file | Dùng tệp mới hơn | 新しいファイルを使う | 使用较新的文件 | 使用較新的檔案 |
| `work.cowork.w2b.conflict.seeChangesAction` | None | See changes | Xem thay đổi | 変更を確認 | 查看更改 | 檢視變更 |
| `work.cowork.w2b.conflict.cancelAction` | None | Cancel | Hủy | キャンセル | 取消 | 取消 |
| `work.cowork.w2b.conflict.savingMineStatus` | None | Saving your version… | Đang lưu bản của bạn… | 自分のバージョンを保存中… | 正在保存你的版本… | 正在儲存你的版本… |
| `work.cowork.w2b.conflict.loadingNewerStatus` | None | Loading newer version… | Đang tải phiên bản mới hơn… | 新しいバージョンを読み込み中… | 正在加载较新版本… | 正在載入較新版本… |
| `work.cowork.w2b.conflict.keptMineSuccess` | `%1$@` | Saved your version of %1$@. The replaced file was kept in version history. | Đã lưu bản của bạn cho %1$@. Tệp bị thay thế đã được giữ trong lịch sử phiên bản. | %1$@ について自分のバージョンを保存しました。置き換えられたファイルはバージョン履歴に保持されています。 | 已保存你的 %1$@ 版本。被替换的文件已保留在版本历史中。 | 已儲存你的 %1$@ 版本。被替換的檔案已保留在版本紀錄中。 |
| `work.cowork.w2b.conflict.tookAssistantsSuccess` | `%1$@` | Loaded the assistant’s version of %1$@. | Đã tải bản của trợ lý cho %1$@. | %1$@ のアシスタントのバージョンを読み込みました。 | 已加载助手的 %1$@ 版本。 | 已載入助理的 %1$@ 版本。 |
| `work.cowork.w2b.conflict.usedNewerSuccess` | `%1$@` | Loaded the newer file for %1$@. | Đã tải tệp mới hơn cho %1$@. | %1$@ の新しいファイルを読み込みました。 | 已加载 %1$@ 的较新文件。 | 已載入 %1$@ 的較新檔案。 |
| `work.cowork.w2b.conflict.seeChangesTitle` | `%1$@` | Changes in %1$@ | Thay đổi trong %1$@ | %1$@ の変更内容 | %1$@ 中的更改 | %1$@ 中的變更 |
| `work.cowork.w2b.conflict.seeChangesMineLabel` | None | Your edits | Chỉnh sửa của bạn | あなたの編集 | 你的编辑 | 你的編輯 |
| `work.cowork.w2b.conflict.seeChangesDiskLabel` | None | File on disk | Tệp trên ổ đĩa | ディスク上のファイル | 磁盘上的文件 | 磁碟上的檔案 |
| `work.cowork.w2b.conflict.seeChangesAssistantLabel` | None | Assistant’s version | Bản của trợ lý | アシスタントのバージョン | 助手的版本 | 助理的版本 |
| `work.cowork.w2b.conflict.saveError` | None | Couldn’t save your version because the file changed again. Review the changes and try again. | Chưa lưu được bản của bạn vì tệp lại vừa thay đổi. Xem lại thay đổi rồi thử lại. | ファイルが再び変更されたため、自分のバージョンを保存できませんでした。変更内容を確認してからもう一度お試しください。 | 由于文件再次发生更改，无法保存你的版本。查看更改后再试。 | 由於檔案再次發生變更，無法儲存你的版本。檢視變更後再試一次。 |
| `work.cowork.w2b.conflict.loadError` | None | Couldn’t load the newer file right now. Your open edits are still here. | Hiện chưa tải được tệp mới hơn. Các chỉnh sửa đang mở của bạn vẫn còn nguyên. | 現在新しいファイルを読み込めませんでした。開いている編集はそのまま残っています。 | 暂时无法加载较新的文件。你打开的编辑内容仍保留在此。 | 暫時無法載入較新的檔案。你開啟的編輯內容仍保留在此。 |

---

## 4. Live-Edit Reconcile / Pending Status Notice (`work.cowork.w2b.reconcile.*`)

- Shown when an earlier live edit lost its acknowledgement and the file is temporarily held from further assistant edits until Atum confirms whether that edit finished (§5.5–§5.6).
- Explicitly reassures the user that their own editing, saving, and version history restore keep working normally throughout.

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w2b.reconcile.badge` | None | Confirming edit | Đang xác nhận chỉnh sửa | 編集を確認中 | 正在确认编辑 | 正在確認編輯 |
| `work.cowork.w2b.reconcile.title` | None | Waiting to confirm an earlier assistant edit | Đang chờ xác nhận một chỉnh sửa trước đó của trợ lý | 前のアシスタント編集の確認待ち | 正在等待确认之前的助手编辑 | 正在等待確認先前的助理編輯 |
| `work.cowork.w2b.reconcile.body` | None | Assistant edits to this file are paused until Atum confirms whether the previous edit finished. Your own saves and version history restore still work normally. | Các chỉnh sửa của trợ lý trên tệp này đang tạm dừng cho đến khi Atum xác nhận chỉnh sửa trước đó đã hoàn tất hay chưa. Thao tác lưu và khôi phục lịch sử phiên bản của bạn vẫn hoạt động bình thường. | 前の編集が完了したか Atum が確認できるまで、アシスタントによるこのファイルへの編集は一時停止しています。あなた自身の保存とバージョン履歴からの復元は通常どおり利用できます。 | 在 Atum 确认上一次编辑是否完成前，助手对此文件的编辑会暂时暂停。你自己的保存和版本历史恢复仍可正常使用。 | 在 Atum 確認上一次編輯是否完成前，助理對此檔案的編輯會暫時暫停。你自己的儲存與版本紀錄還原仍可正常使用。 |
| `work.cowork.w2b.reconcile.namedBody` | `%1$@` | Assistant edits to %1$@ are paused until Atum confirms whether the previous edit finished. Your own saves and version history restore still work normally. | Các chỉnh sửa của trợ lý trên %1$@ đang tạm dừng cho đến khi Atum xác nhận chỉnh sửa trước đó đã hoàn tất hay chưa. Thao tác lưu và khôi phục lịch sử phiên bản của bạn vẫn hoạt động bình thường. | 前の編集が完了したか Atum が確認できるまで、アシスタントによる %1$@ への編集は一時停止しています。あなた自身の保存とバージョン履歴からの復元は通常どおり利用できます。 | 在 Atum 确认上一次编辑是否完成前，助手对 %1$@ 的编辑会暂时暂停。你自己的保存和版本历史恢复仍可正常使用。 | 在 Atum 確認上一次編輯是否完成前，助理對 %1$@ 的編輯會暫時暫停。你自己的儲存與版本紀錄還原仍可正常使用。 |
| `work.cowork.w2b.reconcile.userActionsNote` | None | You can keep editing, saving, and restoring earlier versions as usual. | Bạn vẫn có thể tiếp tục chỉnh sửa, lưu và khôi phục phiên bản trước như bình thường. | 通常どおり編集、保存、以前のバージョンの復元を続けられます。 | 你仍可照常继续编辑、保存和恢复早期版本。 | 你仍可照常繼續編輯、儲存與還原先前的版本。 |
| `work.cowork.w2b.reconcile.checkingStatus` | None | Checking whether the earlier edit finished… | Đang kiểm tra xem chỉnh sửa trước đó đã hoàn tất chưa… | 前の編集が完了したか確認中… | 正在检查之前的编辑是否完成… | 正在檢查先前的編輯是否完成… |
| `work.cowork.w2b.reconcile.resolvedAppliedToast` | `%1$@` | Confirmed the earlier edit to %1$@. Assistant edits can continue. | Đã xác nhận chỉnh sửa trước đó trên %1$@. Trợ lý có thể tiếp tục chỉnh sửa. | %1$@ への前の編集を確認しました。アシスタントの編集を続行できます。 | 已确认之前对 %1$@ 的编辑。助手可以继续编辑。 | 已確認先前對 %1$@ 的編輯。助理可以繼續編輯。 |
| `work.cowork.w2b.reconcile.resolvedClearToast` | `%1$@` | Confirmed the earlier edit wasn’t applied to %1$@. Assistant edits can continue. | Đã xác nhận chỉnh sửa trước đó chưa được áp dụng lên %1$@. Trợ lý có thể tiếp tục chỉnh sửa. | 前の編集が %1$@ に適用されていないことを確認しました。アシスタントの編集を続行できます。 | 已确认之前的编辑未应用到 %1$@。助手可以继续编辑。 | 已確認先前的編輯未套用到 %1$@。助理可以繼續編輯。 |
| `work.cowork.w2b.reconcile.checkAgainAction` | None | Check status | Kiểm tra trạng thái | 状態を確認 | 检查状态 | 檢查狀態 |
| `work.cowork.w2b.reconcile.viewHistoryAction` | None | Version history | Lịch sử phiên bản | バージョン履歴 | 版本历史 | 版本紀錄 |

---

## 5. Generic Filename Naming Gate Feedback (`work.cowork.w2b.naming.*`)

- Shown when settling a deliverable is blocked by the generic filename gate (§4.3 item 2: generic names like `output.docx`, `untitled`, `Deck.pptx`, or bare random ID names) and presents the suggested human filename (`%1$@`) following §4.3 item 5 (human names with spaces).
- Includes a subtle confirmation toast for the atomic starter rename (§4.3 item 1).

| Key | Placeholders | `en` | `vi` | `ja` | `zh` | `zh-Hant` |
| --- | --- | --- | --- | --- | --- | --- |
| `work.cowork.w2b.naming.gateTitle` | None | Choose a clearer file name | Chọn tên tệp rõ ràng hơn | 分かりやすいファイル名を選択 | 选择更清晰的文件名 | 選擇更清楚的檔案名稱 |
| `work.cowork.w2b.naming.gateRejectedBody` | `%1$@` | This file still has a generic name. Save it with a descriptive name such as %1$@ so it’s easy to find later. | Tệp này vẫn đang dùng tên chung chung. Hãy lưu bằng một tên cụ thể hơn như %1$@ để dễ tìm lại sau này. | このファイルはまだ一般的な名前のままです。あとで見つけやすいように、%1$@ のような分かりやすい名前で保存してください。 | 此文件仍在使用通用名称。请改用更具描述性的名称（例如 %1$@）保存，以便日后查找。 | 此檔案仍在使用通用名稱。請改用更具描述性的名稱（例如 %1$@）儲存，方便日後尋找。 |
| `work.cowork.w2b.naming.gateRejectedNamedBody` | `%1$@`, `%2$@` | %1$@ is too generic to save as a finished file. Try a clearer name such as %2$@. | %1$@ quá chung chung để lưu làm tệp hoàn chỉnh. Thử đặt một tên rõ ràng hơn như %2$@. | %1$@ は完成ファイルとして保存するには一般的すぎます。%2$@ のような分かりやすい名前にしてみてください。 | %1$@ 作为成品文件名称过于宽泛。请尝试更清晰的名称，例如 %2$@。 | %1$@ 作為成品檔案名稱過於籠統。請嘗試更清楚的名稱，例如 %2$@。 |
| `work.cowork.w2b.naming.gateIdRejectedBody` | `%1$@` | This file name looks like an automatic code rather than a title. Save it with a clearer name such as %1$@. | Tên tệp này trông giống mã tự động hơn là một tiêu đề. Hãy lưu bằng tên rõ ràng hơn như %1$@. | このファイル名はタイトルではなく自動コードのように見えます。%1$@ のような分かりやすい名前で保存してください。 | 此文件名看起来像是自动生成的编号而非标题。请改用更清晰的名称保存，例如 %1$@。 | 此檔案名稱看起來像是自動產生的代碼而非標題。請改用更清楚的名稱儲存，例如 %1$@。 |
| `work.cowork.w2b.naming.suggestionLabel` | `%1$@` | Suggested name: %1$@ | Tên gợi ý: %1$@ | おすすめの名前：%1$@ | 建议名称：%1$@ | 建議名稱：%1$@ |
| `work.cowork.w2b.naming.useSuggestionAction` | `%1$@` | Use %1$@ | Dùng %1$@ | %1$@ を使う | 使用 %1$@ | 使用 %1$@ |
| `work.cowork.w2b.naming.useSuggestionShortAction` | None | Use suggested name | Dùng tên gợi ý | おすすめの名前を使う | 使用建议名称 | 使用建議名稱 |
| `work.cowork.w2b.naming.renameAndSaveAction` | None | Rename and save | Đổi tên và lưu | 名前を変更して保存 | 重命名并保存 | 重新命名並儲存 |
| `work.cowork.w2b.naming.inputLabel` | None | File name | Tên tệp | ファイル名 | 文件名 | 檔案名稱 |
| `work.cowork.w2b.naming.inputPlaceholder` | `%1$@` | e.g. %1$@ | VD: %1$@ | 例：%1$@ | 例如：%1$@ | 例如：%1$@ |
| `work.cowork.w2b.naming.inputHelper` | None | Use a clear name with spaces, like how you want it to appear in Drive. | Dùng tên rõ ràng có dấu cách, giống cách bạn muốn tệp hiển thị trong Drive. | Drive に表示させたいような、スペース入りの分かりやすい名前を使ってください。 | 请使用带空格的清晰名称，与希望在 Drive 中显示的样式一致。 | 請使用含空格的清楚名稱，與希望在 Drive 中顯示的樣式一致。 |
| `work.cowork.w2b.naming.cancelAction` | None | Cancel | Hủy | キャンセル | 取消 | 取消 |
| `work.cowork.w2b.naming.starterRenamedToast` | `%1$@` | Renamed file to %1$@. | Đã đổi tên tệp thành %1$@. | ファイル名を %1$@ に変更しました。 | 已将文件重命名为 %1$@。 | 已將檔案重新命名為 %1$@。 |

---

## 6. Placeholder Manifest

Every parameterized key uses positional format specifiers (`%1$@`, `%2$@`, `%1$lld`) with identical placeholder sets across all 5 locales and zero raw ICU `{...}` braces.

| # | Key | Position 1 | Position 2 | Formatting Notes |
| --- | --- | --- | --- | --- |
| 1 | `work.cowork.w2b.history.drawerSubtitle` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Use human display filename, never full filesystem path |
| 2 | `work.cowork.w2b.history.retentionNote` | `%1$lld` — integer (ring-buffer cap, e.g. `20`) | — | Always >= 2 in production (default `20`) |
| 3 | `work.cowork.w2b.history.entryMeta` | `%1$@` — string (localized entry source label from `sourceYou` / `sourceAssistant` / `sourceBeforeTurn` / `sourceRestored`) | `%2$@` — string (localized relative or short timestamp, e.g. `2m ago`, `14:08`) | Separated by middle dot `·` |
| 4 | `work.cowork.w2b.history.previewHeading` | `%1$@` — string (localized timestamp, e.g. `14:08` or `Yesterday, 18:20`) | — | Short locale-formatted timestamp |
| 5 | `work.cowork.w2b.history.compareHeading` | `%1$@` — string (localized timestamp, e.g. `14:08`) | — | Short locale-formatted timestamp |
| 6 | `work.cowork.w2b.history.restoreConfirmTitle` | `%1$@` — string (localized timestamp, e.g. `14:08`) | — | Short locale-formatted timestamp |
| 7 | `work.cowork.w2b.history.restoreSuccess` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Toast confirmation after restoring latest prior version |
| 8 | `work.cowork.w2b.history.restoreSuccessNamed` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | `%2$@` — string (localized timestamp, e.g. `14:08`) | Toast confirmation after restoring a chosen historical entry |
| 9 | `work.cowork.w2b.replaced.assistantBanner` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Shown in workspace-level toast or banner |
| 10 | `work.cowork.w2b.replaced.diskReloadedBanner` | `%1$@` — string (display filename, e.g. `Landing Page.html`) | — | Shown after clean reload from an external/disk modification |
| 11 | `work.cowork.w2b.conflict.namedTitle` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Dialog title when filename is emphasized |
| 12 | `work.cowork.w2b.conflict.keptMineSuccess` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Confirmation after user explicitly chose **Keep mine** |
| 13 | `work.cowork.w2b.conflict.tookAssistantsSuccess` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Confirmation after user chose **Take the assistant’s** |
| 14 | `work.cowork.w2b.conflict.usedNewerSuccess` | `%1$@` — string (display filename, e.g. `Landing Page.html`) | — | Confirmation after user chose **Use the newer file** |
| 15 | `work.cowork.w2b.conflict.seeChangesTitle` | `%1$@` — string (display filename, e.g. `Q4 Investor Pitch.pptx`) | — | Header for side-by-side comparison modal |
| 16 | `work.cowork.w2b.reconcile.namedBody` | `%1$@` — string (display filename, e.g. `Project Brief.docx`) | — | Reconcile hold notice naming the held file |
| 17 | `work.cowork.w2b.reconcile.resolvedAppliedToast` | `%1$@` — string (display filename, e.g. `Project Brief.docx`) | — | Hold lifted after confirming prior live edit applied |
| 18 | `work.cowork.w2b.reconcile.resolvedClearToast` | `%1$@` — string (display filename, e.g. `Project Brief.docx`) | — | Hold lifted after confirming prior live edit did not apply |
| 19 | `work.cowork.w2b.naming.gateRejectedBody` | `%1$@` — string (suggested human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Generic filename rejection (default message) |
| 20 | `work.cowork.w2b.naming.gateRejectedNamedBody` | `%1$@` — string (rejected generic filename, e.g. `output.docx`) | `%2$@` — string (suggested human filename, e.g. `Q4 Financial Summary.docx`) | Generic filename rejection showing both rejected and suggested names |
| 21 | `work.cowork.w2b.naming.gateIdRejectedBody` | `%1$@` — string (suggested human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Bare random-ID filename rejection |
| 22 | `work.cowork.w2b.naming.suggestionLabel` | `%1$@` — string (suggested human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Inline suggestion caption |
| 23 | `work.cowork.w2b.naming.useSuggestionAction` | `%1$@` — string (suggested human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Action button accepting the suggested name |
| 24 | `work.cowork.w2b.naming.inputPlaceholder` | `%1$@` — string (suggested human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Input field placeholder |
| 25 | `work.cowork.w2b.naming.starterRenamedToast` | `%1$@` — string (new human filename, e.g. `Q4 Investor Pitch.pptx`) | — | Subtle toast after atomic starter rename |

---

## 7. Summary & Verification Checklist

### Key Totals
- **Key prefix:** `work.cowork.w2b.*`
- **Total locked keys:** `83` keys
  - Section 1 — Tab Menu & Version History Drawer/Popover (`work.cowork.w2b.history.*`): `30` keys
  - Section 2 — Post-Replacement Banner / Toast (`work.cowork.w2b.replaced.*`): `9` keys
  - Section 3 — External / Conflict Resolution Dialog (`work.cowork.w2b.conflict.*`): `21` keys
  - Section 4 — Live-Edit Reconcile / Pending Status Notice (`work.cowork.w2b.reconcile.*`): `10` keys
  - Section 5 — Generic Filename Naming Gate Feedback (`work.cowork.w2b.naming.*`): `13` keys
- **Total localized strings:** `83 × 5 = 415` strings
- **Parameterized keys:** `25` keys (`100%` positional specifiers, `0` raw `{name}` ICU braces)

### Verification Checklist
- [x] **Zero "Undo" on file replacement or history restore (all 5 locales):** Verified `0` occurrences of `Undo`, `undo`, `Cmd+Z`, `⌘Z`, `Hoàn tác`, `元に戻す`, `取り消す`, `撤销`, `復原`, or `撤銷` in any copy value. Both `work.cowork.w2b.history.restoreAction` and `work.cowork.w2b.replaced.restoreAction` use plain **Restore previous version** (`Khôi phục phiên bản trước` / `前のバージョンを復元` / `恢复上一版本` / `還原上一個版本`).
- [x] **Zero false safety claims on C7 shell/provider/external writes:** Verified `0` occurrences of `safe`, `safely`, `atomic`, `atomically`, `hash-guarded`, `guaranteed`, `lossless`, `an toàn`, `nguyên tử`, `安全`, `アトミック`, `原子`, or `保证`/`保證` in any copy value. `work.cowork.w2b.conflict.externalBody`, `work.cowork.w2b.replaced.diskReloadedBanner`, and `work.cowork.w2b.replaced.externalDetailNote` truthfully state that the file changed directly on disk and was not merged automatically.
- [x] **Zero internal/technical jargon:** Verified `0` occurrences of `CAS`, `SHA-256`, `baseSha256`, `expectedSha256`, `currentSha256`, `diskSha256`, `O_NOFOLLOW`, `O_TRUNC`, `COPYFILE_FICLONE`, `WorkFileWriter`, `WorkPanelBroker`, `ArtifactFileSync`, `DocxFileSync`, `RECONCILE_REQUIRED`, `STALE_BASE`, `STALE_TARGET`, `MCP`, `requestId`, `editorInstanceId`, `unknown_outcome`, `already_committed`, `fsync`, `inode`, `symlink`, `SQLite`, `WAL`, `buffer`, `UUID`, `hex`, `regex`, `basename`, `payload`, `socket`, `RPC`, `API`, `ETag`, `If-Match`, `work_commit_file`, `work_deliverable_save`, or `work_panel_state` in any copy value.
- [x] **Explicit 3 conflict choices covered (§5.4 C7):** **Keep mine** (`work.cowork.w2b.conflict.keepMineAction`), **Take the assistant’s** (`work.cowork.w2b.conflict.takeAssistantsAction`) + **Use the newer file** (`work.cowork.w2b.conflict.useNewerFileAction`), and **See changes** (`work.cowork.w2b.conflict.seeChangesAction`), plus cancel and saving/loading states.
- [x] **Live-edit reconcile notice covers both hold and user-write continuity (§5.5–§5.6):** Explains pause on assistant edits until prior edit confirmation while explicitly noting that the user’s own saves and version history restore still work normally.
- [x] **Generic filename gate feedback includes suggested human filename (`%1$@`) (§4.3 item 2):** Covers generic filenames, explicit rejected+suggested pair, bare random-ID filenames, human spacing helper, and atomic starter rename feedback.
- [x] **Placeholder & encoding integrity:** All `83` keys have unique `work.cowork.w2b.*` identifiers, all `5` locales non-empty, identical positional placeholders (`%1$@`, `%2$@`, `%1$lld`) across all `5` locales, `0` raw `{...}` braces, `0` exclamation marks (`!`, `！`), `0` `"please"` in `en`, and Unicode NFC-normalized across all `415` strings.
