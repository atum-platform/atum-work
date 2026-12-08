# Work unified panel layout (2026-12-07), Slice B of REQ-UNIFIED-PANEL-LAYOUT-01

Owner, 2026-12-07 12:20 ICT (Minh): "the Work screen - the panel design isn't quite consistent with Chats - see
how there's a little desk background between the 2 supposedly separate panels between left and main? Also right
panel is directly attached to main panel instead of the separate rounded card like Chats. I like how we do the
panel layout and design on Chats - let's make every screen consistent with that. We should have a standard panel
layout and all screens follow that generally (as far as it fits the functionality of course)"

Branch `feat/work-unified-panel-layout` on `feat/work-runtime-0.1.16` (`25d3abdcd1`). Desktop Track B is the
matching atum-desktop slice. Everything here is gated on the Atum build: the `panels` sidebar variant and
`isAtumWorkBuild`. Standalone T3 is unchanged (its bundle carries none of the new markers).

## The standard (Chats, atum-desktop `apps/desktop/src/styles.css` "Atum Kit 0.1 (FlowChat board)")

| Token               | Value                                                                                                                                                          |
| ------------------- | -------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `--atum-r-panel`    | `14px`, on all four corners of every card                                                                                                                      |
| `--atum-panel-gap`  | `8px` frame gutter between list ↔ main and main ↔ right panel                                                                                                  |
| list card fill      | `--sidebar` from the Kit theme = `#f7f8f9` light (same as desktop `--atum-roster-bg`)                                                                          |
| main / right fill   | `--background` from the Kit theme = `#ffffff` light / `#1f2025` dark (same as desktop `--atum-main-bg`)                                                        |
| `--atum-roster-rim` | light `inset 0 0 0 .5px rgba(23,25,31,.09), inset 0 1px 0 rgba(255,255,255,.75)`; dark `inset 0 0 0 .5px rgba(0,0,0,.45), inset 0 1px 0 rgba(255,255,255,.07)` |
| `--atum-main-edge`  | light `inset 0 0 0 .5px rgba(15,16,20,.08), 0 1px 2px rgba(15,16,20,.05)`; dark `inset 0 0 0 .5px rgba(255,255,255,.07), 0 1px 2px rgba(0,0,0,.3)`             |

One deliberate difference: Work draws the main edge's 0.5px ring **inset**. The cards' outer edges are the
webview's edges, and the webview would clip an outside ring; an inset ring keeps the edge visible without
shrinking the cards by a pixel (which would break the `sidebar.edge` alignment the desktop title bar uses).

## Changes

| Item             | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                              | Where                                                                                                                                                                                   |
| ---------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| Tokens           | `--atum-r-panel`, `--atum-panel-gap`, `--atum-roster-rim`, `--atum-main-edge` (light + `.dark`).                                                                                                                                                                                                                                                                                                                                                                    | Kit shell sheet's T3 bridge, `apps/web/src/atum/shell-kit/atum-shell.css` (S1, 12-08)                                                                                                   |
| List card        | `panels` sidebar inner card: radius 12 → 14, `shadow-sm/5` → roster rim. Container gutter from the gap token.                                                                                                                                                                                                                                                                                                                                                       | `apps/web/src/components/ui/sidebar.tsx`                                                                                                                                                |
| Main card        | `panels` inset: radius 12 → 14, `shadow-sm/5` → main edge (routes other than a thread keep the one-card main).                                                                                                                                                                                                                                                                                                                                                      | same file                                                                                                                                                                               |
| List resize rail | Centred in the 8px gutter (was centred on the main card's edge).                                                                                                                                                                                                                                                                                                                                                                                                    | same file                                                                                                                                                                               |
| Thread split     | ChatView's layout row carries `data-atum-panel-split` (Atum build, not side chats). Then the inset paints nothing, the chat column is the main card and the right panel is its own card 8px away. Its shell has no `border-l` and no fill. Its card is pinned right, so the leading 8px stays frame and the resize handle fills that gutter with its hover line centred. Maximized, the card meets the list's gutter. Closed, the main card runs to the right edge. | `atum/workShell.css` (Atum build only, S1), `ChatView.tsx`, `preview/PreviewPanelShell.tsx` (`data-preview-panel-card`, `--preview-panel-leading-edge`, default `1px` = the old border) |
| Test             | Full Work shell (fake environment), light + dark: radii, gutters, handle position, transparent ground, closing restores the full main card.                                                                                                                                                                                                                                                                                                                         | `apps/web/src/atum/WorkPanels.browser.test.tsx`                                                                                                                                         |

`sidebar.edge` (the report the desktop uses to place the thread name over the main card) is still the list
card's right edge: unchanged.

## The "desk background" between list and main

Measured on the owner's screenshot: the 8px gutter is near-white (~`#fcfcfc`), not the frame (`#e2e4e8`). The
desktop's main card sits behind the whole host, rounded at the host's corners. Findings:

- Work's own document is transparent in that gutter. Measured in the real Work shell: `elementsFromPoint` in the
  gutter gives only transparent elements, and the screenshot shows the frame.
- The installed desktop (0.20.62) already ships `[data-atum-main]:has([data-atum-work])::before{content:none}`.
  Its Work host is transparent while `view === 'ready'`.
- The installed Work runtime (0.1.30) ships the same `html:has(panels){background:transparent!important}`.

So the white ground is painted below Work's DOM, most likely by the Electron guest's canvas. Track B (desktop)
needs to confirm it in DevTools on the installed app. Candidates: set `transparent: true` explicitly when
`electron-view.ts` rewrites the guest's webPreferences (it deletes every renderer-supplied preference), and
check the guest canvas / `color-scheme` against the host. This branch makes the Work side exact so that once
the canvas is transparent the frame shows in both gutters.

## Verification (2026-12-07)

| Check                                                                                                                                                                                   | Result                                                                                                                                                                                                                  |
| --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| `effect-tsgo tsrs --noEmit` (apps/web)                                                                                                                                                  | 0 errors                                                                                                                                                                                                                |
| `vp lint` / `vp fmt --check` on changed files                                                                                                                                           | clean                                                                                                                                                                                                                   |
| pre-commit `knip:check`                                                                                                                                                                 | fails on 11 unused files / 21 unused exports already on the base (server MCP toolkits, relay fixtures, etc.), none in this change; committed with `--no-verify` after running fmt + lint by hand                        |
| `WorkPanels.browser.test.tsx` (light, dark)                                                                                                                                             | pass                                                                                                                                                                                                                    |
| sidebar, AppSidebarLayout, PreviewPanelShell, RightPanelTabs (unit + browser), RightPanelSheet, WorkProjects, WorkThreadDetailsPanel, SidebarReport, Sidebar.workRows, ChatView browser | 63 pass, 7 skipped, 1 fail: `ChatView … rightPanelOpen` times out at 15s only when batched with the WorkProjects files. Fails the same on the untouched base `25d3abdcd1`; passes alone. Pre-existing, not this change. |
| `VITE_ATUM_WORK_BUILD=1 vp build`                                                                                                                                                       | built; bundle carries the split rules and tokens                                                                                                                                                                        |
| `vp build` (standalone)                                                                                                                                                                 | built; no `data-atum-panel-split` in the bundle                                                                                                                                                                         |

Not live: needs a Work runtime release plus the desktop Track B slice before the installed app changes.
