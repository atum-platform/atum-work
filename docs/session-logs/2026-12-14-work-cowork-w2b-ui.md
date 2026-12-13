# 2026-12-14 — Work cowork W2b-UI: version history, restore banner, conflict choices, hold notice

Owner request `REQ-WORK-COWORK-UPGRADE-01`, wave W2b-UI (plan §5.4–§5.6). Stacked on W2b-Core
(`77fa601d6a`), branch `feat/work-cowork-w2b-1213`. Local commit only: not pushed, no PR, no CI.

## What changed

- **Locked copy.** `docs/atum/copy/work-cowork-w2b-copy-lock-20261214.md` is a byte-for-byte copy
  of the owner's lock (83 keys x 5 locales = 415 strings). `apps/web/src/atum/workCoworkW2bCopyTable.ts`
  carries the strings verbatim; `workCoworkW2bCopy(.logic).ts` picks the locale (the app language
  when it is `en`/`vi`/`ja`/`zh`/`zh-Hant`; "system" follows the host languages, with
  zh-TW/HK/MO/Hant mapped to `zh-Hant`; any other explicit app language uses English) and fills the
  positional placeholders.
- **Version history drawer** (`WorkFileNotices.tsx`, right-side sheet). Opened from a new
  "Version history" item in the Work file tab menu, or from the banner and hold notice. Lists the
  current file and up to 20 earlier versions with who produced each version, a restore
  confirmation (clean and unsaved-edits wording), progress, success, stale ("file changed before
  the restore finished") and error/retry states. A retry after a lost answer reuses the same
  request id, so the server's write log applies it at most once.
- **Post-replacement banner.** After the assistant replaces an open file, or an open file changes on
  disk and reloads, a dismissible bar offers **Restore previous version** (never Undo), Version
  history and Dismiss. "Updated by the assistant" is shown only when the version that was showing
  is the newest history entry and an assistant write preserved it (hash match); every other change
  uses the honest "changed on disk" wording and makes no claim that a copy was kept.
- **Conflict choices** (`WorkConflictResolver.tsx`, used by `WorkDocxEditor`). A dirty editor whose
  file changed opens a dialog: **Keep mine** (writes against the newer file's hash, so the newer
  file goes to version history), **Take the assistant's** / **Use the newer file** (reloads from
  disk), **See changes** (read-only side-by-side comparison of paragraph text for `.docx`, lines
  otherwise, via the `diff` package already shipped), and Cancel. The unsaved edits stay in the
  editor until a choice is made. This replaces the earlier inline Reload / Keep mine bar.
- **Live-edit hold notice.** When the file has an unresolved live-edit hold, a calm status row says
  assistant edits are paused while the person's own saves and restores keep working; it polls
  every 10 s and offers Check status. A confirmed hold shows the applied / not-applied toast.

## Server and contract additions (fork-owned code)

- `WorkFilesListHistoryResult` gains optional `currentSha256` (the base a restore writes against)
  and `held` (`{ requestId, reconciliationOutcome }` for that path). No new RPC.
- `WorkFileWriter.readCurrentSha256` resolves the canonical path and hashes the current bytes
  (no-follow read). The `work.files.listHistory` handler in `ws.ts` returns history, current hash
  and the path's hold from `WorkPanelBroker.listHeldPathsWithOutcomes`.
- `ArtifactFileSync` reports adoptions (`onAdopt { sha256, previousSha256, cause: disk | choice }`),
  exposes `conflictDisk`, and adds `reloadFromDisk()` (used by restore and "take the newer file").

## Upstream touch points (files already in the fork's modified set; fork surface `+0`)

- `RightPanelTabs.tsx`: one action id, one seam call adding the Work-only menu item, one case.
- `FilePreviewPanel.tsx`: one `workFileNotices(...)` seam call above the file content.
- `ws.ts`: the fork's own `work.files.listHistory` handler body.

Code mode: every seam returns `null` outside Work mode (tested), S-4 gate 204/204.

## Decisions and deferred work

- Entry labels: a history entry stores the bytes a write replaced, so each version is labelled by
  the next-older write (who produced it); `turnstart` snapshots read "Before assistant turn"; the
  oldest version's producer is unknown and shows only its time.
- Deferred: the drawer's Preview / Compare with current actions (`history.previewAction`,
  `compareAction`, `previewHeading`, `compareHeading`) need an RPC that reads a history entry's
  bytes; the keys are locked and shipped unused. The `naming.*` keys are locked and shipped for
  the naming gate UI, which this wave does not render (W2b-Core returns the gate result to the
  agent).
- Copy-lock regeneration: if the owner changes the lock, replace the vendored markdown and
  regenerate the table; `workCoworkW2bCopy.test.ts` fails on any drift and, on the authoring
  Macs, also compares the vendored file with the session-memory original.

## Verification

See the commit message for exact counts (web unit + Chromium browser suites, server writer/broker
suites, S-4 Code-mode gate, typecheck 3/3, repo-wide lint, fork-surface check, `git diff --check`).

## Single-pass W2b review and fixes

Reviewed W2b-Core and W2b-UI together from `c006688325` through `db24d5aaa3` against
Rev 4 and the five-locale copy lock. This checkpoint stays local on the requested branch.

- The starter move now fails closed when the filesystem cannot link exclusively or another
  file's history occupies the destination. Under the existing ordered locks it moves history,
  commits the write-log path and panel revision in one SQLite transaction, and rolls back the
  filesystem move on failure. Live panel revisions carry the rename so either stream delivery
  order preserves the mounted editor and its pending edits. Recreating the old filename gets
  a distinct editor identity. Background opens leave the file explorer in place.
- BetterOffice follows the pinned catalogue's own write classifications, including closing a
  document with pending proposals. Eviction skips busy sessions. File commits check durable
  replay before reopening a potentially expired export.
- The history listing matches each predecessor to its committed write by thread, path,
  timestamp, writer and base hash. The optional result hash verifies the producer of the next
  version. Missing or ambiguous evidence leaves authorship unknown. A banner restores only
  the displayed predecessor, even after another turn snapshot. A restore retains the original
  confirmed base and retry ID. A stale answer calls for fresh confirmation.
- The browser reports successful saves as clean, refreshes viewers after restore, and protects
  renewed typing during reload. Unresolved DOCX conflicts retain their serialized draft and
  original base across tab unmounts in this renderer. That temporary draft is memory-only.
  The active file checks for new holds without rehashing history and stops polling on unmount.
- The staged Markdown formatter had altered the locked table. Restored the source byte for
  byte and excluded this single vendored file from formatting. All 83 keys and 415 values pass.
- Focused checks covered real Office calls in two workspaces, read-only close denial, deleted
  export replay, SQLite rejection during rename, state-first delivery, restore retry and stale
  confirmation, conflict remount and timer cleanup. The installed agent dependency tree had
  119 distinct package/version pairs and no AGPL or GPL-only package. JSZip 3.10.1 uses the
  MIT election in NOTICE. The signed DMG size test remains a release-artifact check.
- Run the full requested server, web, S-4, typecheck, lint and surface gates on the resulting
  commit. No changes to the migration ledger, upstream panel store or workspace filesystem.
