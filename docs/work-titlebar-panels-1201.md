# Work title bar and right panel (2026-12-01)

Owner, 2026-12-01, on the Work screen: "i think we remove the redundant Work from the titlebar here, move the
no project/ untitled... line to the title bar. Also see how we might be able to clean up the top part of the
right side panel here. Right now it's titlebar separate, then a tab bar row, then a file path row, then the
toolbar and actual page - quite clunky. Perhaps move tabs into the titlebar? be careful to work with the
existing elements like the work/code toggle of course. Also at least in work should the panel width sizing be
more dynamic - like i just hid the left side panel in Work, but right side panel stays around 1/3 screen, so i
ended up with a weirdly large chat panel."

Branch `feat/work-titlebar-panels` on `feat/work-runtime-0.1.16`. Everything is gated on the Atum build
(`VITE_ATUM_WORK_BUILD`), the Work mode, or the host's new capability; the upstream build is unchanged except
for the panel width rule, which applies to every right panel.

## Where each row lives

The title bar ("Work", the Work · Code switch, the panel toggle) is the Atum desktop's band, drawn by
atum-desktop in the window's own page. This runtime is a native view placed below it. T3's own title row (the
chat breadcrumb, and the right panel's tab row) is the view's first row. So the stack was: the host's band,
then T3's title row, then the file path row, then the editor's toolbar.

## Changes

| Ask | Change | Where |
| --- | --- | --- |
| No "Work" label; breadcrumb in the title bar | The view already reports the open thread on its sidebar report. A host that draws it sets `window.atumWork.hostsThreadTitle`; the view then drops its own breadcrumb: in Work mode the whole header row goes, in Code mode the row keeps only T3's panel controls. A scratch project is reported as "No project", as the header named it. Older hosts leave the flag unset and keep the row. | `ChatView.tsx`, `chat/workSubmitAccess.ts` |
| Fewer rows above the document | In Work mode the right panel's tab row carries the open file's actions (open in, save, file explorer, copy, view toggles) at its end, and a file shows no path row of its own. The file tab's tooltip names the path (all modes). A folder keeps its path row, because its crumbs navigate. Code mode keeps the row. | `RightPanelTabs.tsx`, `files/fileSurfaceChrome.tsx` (`FileSurfaceSubheader`, `SurfaceHeaderSlotContext`), `FilePreviewPanel.tsx`, `AttachmentFilePreview.tsx` |
| Dynamic panel width | The right panel's width is a share of the row it splits with the chat (below). | `hooks/panelWidth.logic.ts`, `useResizableWidth.ts`, `usePreviewPanelInlineSize.ts` |

The desktop half (show "project / thread" in the band instead of "Work", expose `hostsThreadTitle: true` in the
Work view's preload, update its title band tests) is atum-desktop work. It reuses the parser from atum-desktop's
unmerged `feat/work-thread-title`, renders the breadcrumb in the view's header style, and keeps "Work" as an
`sr-only` heading when no thread is named. Until it ships, this runtime behaves as before for the title bar and
header row; the right panel fold and the widths work on their own. That half is atum-desktop
`feat/work-title-breadcrumb`.

Owner round 2 (2026-12-01): the Atum mark and name stay as on every screen, and the breadcrumb aligns to the
thread's card the way Chats names the agent over its main card. The host places it from the `edge` this view
already reports (the thread list's right edge): the thread card starts one 8 px panel gap past it (the `panels`
sidebar's `pe-2`), which matches the host's `--atum-panel-gap`, so nothing in this runtime changes for the
placement. If the `panels` gap ever changes, the host's alignment moves with it only if the report does too.

## Width rule

- **row**: the width of the content row the chat column and the panel split (it grows when the left panel hides
  and when the window widens).
- **share**: remembered per thread, written on drag release as width ÷ row. Default 0.5. Widths saved in pixels
  by older builds (values above 1) read as unset, so every panel starts following its row; the next drag
  stores a share. An older build reading a share sees a tiny width and clamps it to the minimum.
- **width** = clamp(share × row, 360, max(360, min(0.7 × view width, row − 360))): the same floors and caps as
  before (the chat column keeps 360 px; the panel never passes 70% of the view).
- It is recomputed on every row resize (left panel toggled, window resized), and the drag still moves in
  pixels, live.

## Not done, and why

- **Tabs inside the desktop's title bar.** The band is another process's page; the view is a native layer under
  it. Putting T3's tab strip there means mirroring drag-to-reorder, context menus, rename, the add menu and
  overflow across the bridge, or moving the band's controls into this view. Both are large cross-repo glue for
  one row. The tab row now sits directly under the band and holds the path row's actions, so the stack is the
  band, the tab row, the toolbar.
- **Code mode path row.** Its breadcrumbs navigate folders in the file browser, so folding them into a tooltip
  would lose a feature.

## Verification (2026-12-01, Asia/Ho_Chi_Minh)

The worktree had no installed dependencies and installs were out of scope (disk), so the repo's `vp` checks did
not run. What ran, against borrowed toolchains in a scratch directory:

| Check | Command | Result |
| --- | --- | --- |
| width logic | `vitest run` on `panelWidth.logic.test.ts` (vitest 4.1) | 8 passed |
| hooks typecheck | `tsc` 6.0 strict, `exactOptionalPropertyTypes`, `noUncheckedIndexedAccess` on `panelWidth.logic.ts`, `useResizableWidth.ts`, `usePreviewPanelInlineSize.ts`, `useResizeDrag.ts`, `useStableCallback.ts` (stubbed storage and Schema) | 0 errors |
| fold | `fileSurfaceChrome.browser.test.tsx` under jsdom with UI stubs | 3 passed |
| still to run | `vp run typecheck`, `vp lint`, `vp fmt --check`, `vp test run` (unit + browser: `fileSurfaceChrome`, `RightPanelTabs`, `FilePreviewPanel`, `useResizableWidth`, `ChatView`) | not run here |
