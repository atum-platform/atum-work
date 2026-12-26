# Atum Work 0.1.54 Wave 3 integration review

Reviewed `22a4c956aa..6d57c331ce` against the v0.1.17 fork pin. The changes here keep the 215-file modified-upstream budget.

## Release runtime

The macOS slim installer needs both native bridges. Koffi drives local synthesis and Metal transcription. The checkout cache calls macOS clonefile through ffi-rs. Only foreign prebuilds of these bridges can be removed. The Cursor provider uses CommonJS, but the SDK also advertises ESM and Bun entry points. Pruning their directories left published exports unresolved. Keep those entries in the archive.

Whole CJK font faces must match the manifest's encoded size, decoded size and digest. With the font CDN disabled, substituting Sans for Serif or dropping Korean cannot be repaired at runtime. Retain the five distinct faces and deduplicate identical client and server bytes. These choices trade some archive size for working offline features.

A staged Node 26.14 arm64 executable using the server's SEA module loader resolved Cursor via require and import, exercised clonefile, loaded Koffi and Metal transcription, encoded MP3, and decoded the five fonts. The staged native addons and helpers retained their exported symbols after strip and ad hoc signing. The main executable stays outside the strip loop. The release owner still needs the signed archive smoke test and model-backed speech check.

## Web and server

The Work entry imports the startup wrapper directly so saved views are imported. A wrapper marks its own upstream module URL explicitly. Vite can replay a cached URL with the HTML entry as importer, which previously resolved the sidebar wrapper to itself and overflowed the stack. Verify both cold and warm runs. The boot error patch now matches code around branded copy. Both branded and stock inputs must match each anchor exactly once. The branded build linked the auth bridge, all seven overrides and the synchronous shell, with no GLB or lean WASM assets.

Restored strict plain records in nested company actions. The shared editor session retains cleanup on failure and reads current dirty and version state through getters. Compiler coverage, the exact browser storage key inventory and the provider settings typecheck exposed integration failures. The Work scripts now register their tests and cleanup with both Node and Vitest.

A stalled Claude MCP registration previously returned a successful result with every user server marked as failed, leaving the CLI unable to accept the resumed prompt. Ordinary sessions now reopen with all servers once and then use the existing reduced retry. Strict attachments still fail on timeout and never open an unbound query.

## Local checks

The review exercised the Work workflow's Effect-aware typecheck and lint, fork and license gates, Code-mode comparisons, Chromium shell and studio tests, affected server and package suites, scripts, web unit tests and production builds. The scripts suite needs a temporary directory without an ancestor node_modules for its archive self-containment checks. For the detached-job fixture on this Mac, use GNU sleep on the test PATH. The system sleep hides the process marker from ps. The staging probe used local package files and ad hoc signatures. Hosted CI and publication are separate release steps.
