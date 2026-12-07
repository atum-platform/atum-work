# Work unified shell, slice S0 (2026-12-08): subtract duplicate chrome, match Chats' geometry, drop grain

REQ-WORK-CHATS-UNIFIED-SHELL-01, slice S0 of Plan V2 with Astra's P1 amendment #1. Branch
`t3/work-unified-shell-s0` on `feat/work-runtime-0.1.16` @ `f52f4bf2e3`. Desktop needs only the runtime pin bump.
Everything is gated on the Atum build (`isAtumWorkBuild`, `VITE_ATUM_WORK_BUILD`, `html[data-atum-mode]`, the
`panels` sidebar variant). Standalone T3 is unchanged: its bundle has no `hostsThreadTitle` and nothing that sets
`data-atum-mode`, so the new CSS rules never match.

## Changes

| Item                     | Change                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                    | Where                                                                                                              |
| ------------------------ | --------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------ |
| One thread title         | A host that declares `hostsThreadTitle: true` names the open thread in its title band (Desktop already ships this flag: `electron/work/sidecar/preload.ts`). In **Work mode** ChatView then leaves out the in-card `ChatHeader` breadcrumb. The `<header data-chat-header>` row itself stays: it holds the Summary toggle in both right-panel states and is the Summary popover's anchor (amendment #1). Code mode keeps the breadcrumb and its thread actions. When the flag is absent or false (older hosts, plain web), Work keeps the breadcrumb too. | `components/ChatView.tsx` (`hostNamesThread`), `components/chat/workSubmitAccess.ts` (optional `hostsThreadTitle`) |
| "No project" in the band | The open-thread report says "No project" for a scratch project, as the breadcrumb does.                                                                                                                                                                                                                                                                                                                                                                                                                                                                   | `ChatView.tsx` (`atumOpenThreadRepo`)                                                                              |
| List width               | The Atum build's default and reset width is 268 (was 256). The `panels` container keeps its 8px gutter inside that width, so the list card is Chats' 260px and the main card starts 8px later, the same as Chats. A dragged width is stored and is still used.                                                                                                                                                                                                                                                                                            | `components/threadSidebarWidth.ts`                                                                                 |
| Grain                    | `:root[data-atum-mode] { --surface-grain: none }` removes the noise from the body and from every `surface-grain` surface. The `panels` list card no longer uses `surface-grain`, so it is flat from the first frame. The Atum-only panel-split block no longer paints grain on the thread and right-panel cards.                                                                                                                                                                                                                                          | `index.css`, `components/ui/sidebar.tsx`                                                                           |
| Content width (D2)       | In Work mode with the Comfortable setting, `--chat-content-max-width` is 38.75rem, Chats' `--composer-width`. Code mode stays at 46rem. Wide (72rem) and Full (100%) are unchanged.                                                                                                                                                                                                                                                                                                                                                                       | `index.css`                                                                                                        |
| Canvas probe             | ChatCanvas's width probe had a hard `min-w-[40rem]`, so at 38.75rem the canvas measured a 640px lane around a 620px column. It now reads `--chat-content-min-width`: 40rem everywhere (no change) and 38.75rem only in Work mode with Comfortable. Inline vs popover Summary, and the room kept beside a preview, then use the real column.                                                                                                                                                                                                               | `components/chat/ChatCanvas.tsx`, `index.css`                                                                      |

`reportSidebar.edge` follows the list card, so it is now 260 within the guest, or 312 in Desktop coordinates
with the 52px rail. That moves the band's arrows and title to Chats' positions (V4, V5, V6).

## Tests

- `atum/WorkHostThreadTitle.browser.test.tsx` (new). Host flag in Work mode: no breadcrumb, the band report says
  "No project". The Summary toggle sits in the header, is not inert, and opens and closes by pointer, Enter
  and Space/Escape. This runs with the right panel closed (inline card) and open (popover card, checked to hang
  from the header). Code mode under the same host keeps the breadcrumb and "Thread actions". Older host,
  declining host and no host all keep the breadcrumb.
- `atum/WorkPanels.browser.test.tsx`: the list card is 260px with an 8px gutter to the main card. List, thread
  card, right-panel card and body have no background image. The composer is 620px.
- `atum/atumShellCss.browser.test.ts` (new): CSS tokens. Standalone keeps the grain, 46rem and 40rem. Atum Work
  gives `none`, 38.75rem and 38.75rem. Wide is 72rem and Full is 100%. Code is 46rem. The branded t3-chat grain
  also gives way.
- `components/threadSidebarWidth.test.ts`: the default is 256 standalone and 268 Atum. Dragged widths are kept,
  with the floor at 208.

## Follow-ups (S1 and later)

- In hosted Work mode the header row is now an empty band with only the Summary toggle at its right. S3 can
  move that toggle into the host band through one band command and then collapse the row.
- The breadcrumb's title menu (rename, find in thread) and the guest-share indicator are not in hosted Work
  mode. Rename and other thread actions remain in the sidebar row's menu. If find-in-thread needs a visible
  entry, add one in S3.
- The body grain is removed when the root effect stamps `data-atum-mode`, after the first React commit. Before
  that, a 3.5%-opacity grain can show for one frame on a body the host frame already covers. The `panels` list
  card is flat from the first frame.
- With the right panel open, closing the inline Summary flips it to an open popover. This is upstream T3
  canvas behaviour: it reproduces on `f52f4bf2e3` with the breadcrumb present and with the width change turned
  off. It is not caused by this slice.
