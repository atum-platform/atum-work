# Work unified shell, slice S1, Work half (2026-12-08): one Kit shell sheet for Chats and Work

REQ-WORK-CHATS-UNIFIED-SHELL-01, slice S1 of Plan V2 with Astra's P1 amendment #2. The Kit and desktop half is
atum-desktop#303 (`4aee1903f420c7ec8fd09bba4b2fcaee12457d2d`). This half vendors the Kit's generated shell sheet,
loads it in the Atum build only, and paints Work's list card, search row, foot and row states from it.

## Changes

| Item                     | Change                                                                                                                                                                                                                                                                                                         | Where                                                                                                |
| ------------------------ | -------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ---------------------------------------------------------------------------------------------------- |
| Vendored sheet           | `atum-shell.css` (SHA-256 `0ee03d7e…`, 9920 bytes) and `atum-shell.json` (`92eeb103…`) copied byte for byte from the merged Kit with `provenance.json`. `--check` verifies sizes, digests and the Kit manifest's own digest of the sheet; CI runs it.                                                          | `apps/web/src/atum/shell-kit/`, `scripts/atum-work/shell-kit.mjs`, `.github/workflows/atum-work.yml` |
| Atum-only loading        | `main.tsx` dynamically imports `atum/shellKit.ts` under `VITE_ATUM_WORK_BUILD === "1"` and awaits it before the first render, so the sheet and the material are in place on the first paint. The standalone build drops the branch; `--check-bundle` proves its output carries no shell sheet.                 | `main.tsx`, `atum/shellKit.ts`                                                                       |
| Material                 | `window.atumWork.shell = { version, material }` (static preload field). A matching contract `version` with `material: "sidebar"` sets `html[data-atum-vibrancy="sidebar"]`; opaque, unknown, older hosts (no `shell`) and other versions leave it off, because the sheet keys its tints on its presence.       | `atum/shellMaterial.ts`                                                                              |
| Bridge scope at boot     | Boot sets `data-atum-mode="work"` when absent, so the bridge (`:root[data-atum-mode]`) applies before any chat opens; an open chat still sets its own mode.                                                                                                                                                    | `atum/shellKit.ts`                                                                                   |
| Host governs appearance  | In a host that sends a matching `shell`, light and dark follow the host (this view's color scheme, which the host's native theme drives), whatever Work saved, and switch live. Work's own mode tiles are hidden there; older hosts keep Work's choice. The saved preference is not overwritten.               | `hooks/useTheme.ts` (`effectiveAppearanceMode`), `settings/ThemeSettings.tsx`                        |
| Bridge shadowing         | T3 redeclares the sidebar variables on `[data-app-sidebar]`, one element inside the Kit bridge's target, which hid the bridge from every row and field. Work's sheet makes them `inherit` there. Floating list surfaces (dragged row, folder drop sheet) take the opaque roster shade under vibrancy, no blur. | `atum/workShell.css`                                                                                 |
| Search row, buttons      | Search row 10px into the card like Chats'; the filter and plus are the shell's `.atum-icon-btn` at 32px with 18px glyphs, 6px apart.                                                                                                                                                                           | `sidebar/SidebarThreadHeader.tsx`                                                                    |
| Panel foot               | The gear row is the Kit's `.atum-panel-foot`; the gear is `.atum-icon-btn` at 26px, 8px from the corner.                                                                                                                                                                                                       | `sidebar/SidebarChrome.tsx`                                                                          |
| Deleted from `index.css` | The hand-copied `--atum-*` panel tokens (now from the bridge), and the panel split, Kit spinner and atom blocks, moved to `atum/workShell.css` so standalone T3 no longer carries them. `index.css` is 176 lines shorter.                                                                                      | `index.css`, `atum/workShell.css`                                                                    |

Unchanged: the composer `+` (D4), T3's row layout and transcript (D1, D3), the grain and width rules from S0.

## Tests

- `atum/shellMaterial.browser.test.ts` (new): material attribute for every host shape; boot scope; the list card,
  nested surfaces, search fill, selected row and floating surfaces in light and dark, vibrancy on and off, and
  Reduce Transparency (CDP-emulated); host appearance over a saved conflicting mode, including a live switch.
  Removing the `[data-app-sidebar]` inherit block fails it (nested surfaces paint opaque).
- `atum/WorkPanels.browser.test.tsx`: the real app with the three sheets: card shade opaque and under vibrancy,
  search row geometry and fill, 32px buttons, the foot gear.
- `scripts/atum-work/shell-kit.test.mjs` (new): pinned commit and digests, a flipped byte fails, a hand edit with
  rewritten provenance still fails against the Kit manifest, the bundle guard catches leaked tokens.
- `KitSpinner` and `AtumAtom` browser tests read the moved rules from `workShell.css`.

## Not done here

- Astra P1·S1 acceptance inside the real Electron `<webview transparent>` with live appearance switches and
  Reduce Transparency needs the staged runtime in Desktop; this slice verified computed styles in headless
  Chromium only. S2's parity gate on the pinned archive covers the pair.
- The Kit's shell sheet has no spinner, atom, search field (`ak-field--search`) or `ak-iconbtn`; Work keeps its
  spinner and atom values in `workShell.css` and builds the search field from Tailwind plus the bridged fill.
  Moving those into the Kit sheet would make them shared code too.
- Settings search still lists the colour-scheme entry inside a shell-sharing host, where the tiles are hidden.
- T3's selected row keeps its light-mode inset ring, which Chats does not draw.
