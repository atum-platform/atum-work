# BO-7 runtime archive review, 2026-12-15

Removing the optional font packages left all 39 MCP tools discoverable, but
`office_render` produced the same PNG for four different Chinese and Korean
strings. The native engines expect whole faces and manifests at the installed
package paths. Keep the packages, their notices and the shared font decoder.
Drop browser engines, declarations, maps and progressive CJK slices with a
whole-face counterpart.

The standalone Work Mac build passes `--notice-dir` and uses system tar. Only
that archive links byte-identical staged fonts to the client copies. Other
targets keep independent whole files for npm and ZIP compatibility. The tests
register with the active Node or Vitest runner.

With Node 26.14.0 on macOS arm64, the focused scripts typecheck, lint, formatting,
Node and Vitest tests passed. A local Vite build of the font assets plus the
locked BetterOffice package subtree measured 153,604,252 bytes before pruning
and 69,913,304 after gzip packaging. System tar extraction preserved 50 hardlinks.
Runtime notices included both packs. All 39 tools loaded and DOCX, XLSX and PPTX
previews returned PNGs. Five multilingual DOCX images matched unpruned SHA-256
hashes with fetch disabled. Separate fixtures checked symlinks, repeated pruning
and independent files outside hardlink mode.

The signed DMG budget still needs measurement on the complete release artifact.
