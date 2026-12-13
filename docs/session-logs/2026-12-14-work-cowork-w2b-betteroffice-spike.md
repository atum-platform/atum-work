# BetterOffice MCP Integration Spike — `REQ-WORK-COWORK-UPGRADE-01` Wave W2b-Core

- **Date:** 2026-12-14 ICT
- **Target Package:** `@betteroffice/agents@0.4.0` (`Apache-2.0`, 577,795 bytes unpacked)
- **Plan Authority:** `plan-work-cowork-upgrade-20261208.md` Rev 4 FINAL — §§3.5, 5.3, 6.1 (BO-4, BO-6, BO-7), 6.4, 6.5

## 1. Hosting Decision: In-Process Behind Work's Existing MCP HTTP Endpoint

**Decision:** Host `@betteroffice/agents@0.4.0`'s `createOfficeMcpServer` (with `renderDocxPage` from `@betteroffice/agents/render`) **in-process** behind Atum Work's existing `/mcp/agent` HTTP endpoint via `layerBetterOfficeToolkit` (`apps/server/src/mcp/toolkits/work/betterOfficeMcp.ts`), loaded through `createRequire` (`packages/shared/src/workBetterOffice.ts`).

### Why In-Process Beat Per-Thread Stdio Subprocess (`betteroffice-mcp`)

1. **Zero subprocess / `PATH` / Node-host fragility:** Packaged `t3` single-executable builds (`apps/server/scripts/cli.ts build-exe`) run without a host Node binary or npm `.bin` shims. Hosting `createOfficeMcpServer` in-process via `createRequire` (supported natively under Node 24 `--require-module`) works identically in dev, Vitest, remote providers, and packaged single-binary `t3` archives where `scripts/build-cli-archive.ts` stages `@betteroffice/agents@0.4.0` beside `node-pty` and `@ff-labs/fff-node`.
2. **Works uniformly across every provider:** Claude Code, Codex, OpenCode, Cursor, Pi, and ACP providers all already connect to `/mcp/agent`; zero provider-specific stdio attachment plumbing is required.
3. **Strict per-thread root scoping and fork MCP guard (§3.5):**
   - Each Work thread gets an isolated `createOfficeMcpServer({ root: canonicalWorkspaceRoot, renderer: renderDocxPage })` session serialized by `KeyedLock` and bounded to 64 active sessions with clean scope finalization.
   - All 39 unmodified BetterOffice tools (`office_open`, `office_outline`, `office_grep`, `office_read`, `office_cells`, `office_propose`, `office_propose_cells`, `office_review`, `office_accept`, `office_reject`, `office_render`, `office_verify`, `office_export`, `docx_edit`, `docx_read_runs`, `xlsx_*`, `pptx_edit`, `pptx_preview`, etc.) are registered ONLY on Work's `/mcp/agent` endpoint with `McpSchema.EnabledWhen = McpInvocationContext.hiddenOutsideWorkThreads`.
   - Every tool invocation passes through `admitBetterOfficeWorkCaller`, enforcing active Work-thread presentation (`workPresentation === true`), `toolAllowList`, and `read-only` access denial on mutating/export tools.
   - Code-mode `/mcp` never mounts `layerBetterOfficeToolkit` (`0` changes to Code mode).
4. **Optional peer `@napi-rs/canvas` is NOT needed:** Tested all three preview renderers in Node 24 (`v24.21.0`, `darwin-arm64`) **without** `@napi-rs/canvas`:
   - DOCX: `office_render` (with `renderDocxPage`) returned valid PNG (`816×1056`) via `@betteroffice/docx-native-darwin-arm64`.
   - XLSX: `xlsx_preview` returned valid PNG (`128×20`) via `@betteroffice/xlsx-native-darwin-arm64`.
   - PPTX: `pptx_preview` returned valid PNG (`960×720`) via `@betteroffice/pptx-native-darwin-arm64`.
   - Omitting `@napi-rs/canvas` avoids unnecessary native binary bloat.

## 2. Transitive License Audit (BO-6 / §6.5)

Audited all **122** installed packages in a clean `@betteroffice/agents@0.4.0` install tree:

| License                                                 | Package Count | Representative Packages                                                                                                                     | Verdict                                                         |
| ------------------------------------------------------- | ------------: | ------------------------------------------------------------------------------------------------------------------------------------------- | --------------------------------------------------------------- |
| `MIT`                                                   |            96 | `@modelcontextprotocol/sdk@1.32.2`, `zod`, `image-size`, `hono`, `ajv`, `jose`                                                              | Allowed                                                         |
| `Apache-2.0`                                            |            10 | `@betteroffice/agents@0.4.0`, `@betteroffice/{docx,pptx,xlsx}@0.6.1`, `@betteroffice/{docx,pptx,xlsx}-native@0.6.1`, `*-darwin-arm64@0.6.1` | Allowed                                                         |
| `(Apache-2.0 AND OFL-1.1)`                              |             4 | `@betteroffice/fonts@0.5.0`, `@betteroffice/fonts-{latin,intl,cjk}@0.5.0` (already shipped in `apps/web`)                                   | Allowed (OFL notice recorded in `NOTICE`)                       |
| `ISC`                                                   |             7 | `inherits`, `isexe`, `once`, `which`, `wrappy`, etc.                                                                                        | Allowed                                                         |
| `BSD-3-Clause`                                          |             2 | `fast-uri@3.1.9`, `qs@6.17.2`                                                                                                               | Allowed                                                         |
| `BSD-2-Clause`                                          |             1 | `json-schema-typed@8.0.2`                                                                                                                   | Allowed                                                         |
| `(MIT AND Zlib)`                                        |             1 | `pako@1.0.11`                                                                                                                               | Allowed                                                         |
| `(MIT OR GPL-3.0-or-later)`                             |             1 | `jszip@3.10.1` (already shipped in `apps/web` and `scripts`)                                                                                | Allowed — **MIT license option explicitly elected in `NOTICE`** |
| AGPL / GPL-only / Proprietary / Unknown / `NOASSERTION` |         **0** | None                                                                                                                                        | Clean                                                           |

## 3. Exact Footprint Measurement (BO-7 / §6.4)

Measured on `darwin-arm64` (packages already shipped in `apps/web` such as `@betteroffice/{docx,pptx,xlsx}`, `@betteroffice/fonts*`, and `jszip` add `0` net web bundle delta; `apps/web` does not import `@t3tools/shared/workBetterOffice`):

| New Server Package                             | Unpacked Size |  Gzipped Size |
| ---------------------------------------------- | ------------: | ------------: |
| `@betteroffice/agents@0.4.0`                   |      0.61 MiB |      0.13 MiB |
| `@betteroffice/docx-native@0.6.1`              |      3.14 MiB |      0.84 MiB |
| `@betteroffice/docx-native-darwin-arm64@0.6.1` |     41.57 MiB |     17.74 MiB |
| `@betteroffice/pptx-native@0.6.1`              |      0.84 MiB |      0.23 MiB |
| `@betteroffice/pptx-native-darwin-arm64@0.6.1` |     17.85 MiB |      7.69 MiB |
| `@betteroffice/xlsx-native@0.6.1`              |      0.74 MiB |      0.19 MiB |
| `@betteroffice/xlsx-native-darwin-arm64@0.6.1` |     16.65 MiB |      6.94 MiB |
| `@modelcontextprotocol/sdk@1.32.2`             |      6.10 MiB |      0.87 MiB |
| `image-size@2.0.2`                             |      0.53 MiB |      0.04 MiB |
| **Total new server runtime delta**             | **88.03 MiB** | **34.66 MiB** |

- **BO-7 Gate Check:** `34.66 MiB` gzipped (and smaller under DMG UDZO/ULFO compression) is within the **+40 MiB compressed DMG budget**. Final DMG delta verification still runs on the signed release artifact during W3a `BO-PROOF`.
- **Web Bundle Delta:** `0 bytes` (BetterOffice agent tools run strictly server-side).
- **Fork Surface Impact:** `+0` new modified upstream files (`packages/shared/package.json`, `pnpm-lock.yaml`, `apps/server/src/mcp/McpHttpServer.ts`, and `scripts/build-cli-archive.ts` were already fork-modified; `NOTICE`, `packages/shared/src/workBetterOffice.ts`, and `apps/server/src/mcp/toolkits/work/betterOfficeMcp.ts` are fork-added).
