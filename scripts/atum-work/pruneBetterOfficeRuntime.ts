// oxlint-disable effecttsgo/node-builtin-import -- Standalone archive staging and node:test use the same Node filesystem helper.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const NON_RUNTIME_NODE_MODULES_SUFFIXES = [".d.ts", ".d.mts", ".d.cts", ".map"] as const;
const NON_RUNTIME_DOC_SUFFIXES = [".md", ".markdown"] as const;
const PRESERVED_LEGAL_FILENAME =
  /^(?:licen[sc]e|copying|copyright|notice|patents|unlicense)(?:[._-]|$)/iu;

/**
 * Upstream dictation/speech/Electron-only packages omitted from Atum Work's slim macOS runtime
 * archive (`--atum-work-slim`). Atum Desktop provides dictation natively, and `apps/server/src/speech`
 * handles their absence gracefully. Playwright, native addons (`node-pty`, `@ff-labs/*`, `koffi`,
 * `ffi-rs`, `@napi-rs/keyring`), `@betteroffice/agents`, and provider SDKs stay intact.
 */
export const ATUM_WORK_SLIM_OMITTED_EXTERNALS = [
  "onnxruntime-node",
  "onnxruntime-common",
  "transcribe-cpp",
  "@transcribe-cpp/",
  "speech-rule-engine",
  "@xmldom/xmldom",
  "commander",
  "wicked-good-xpath",
  "@breezystack/lamejs",
  "@clerk/electron-passkeys",
] as const;

export function filterAtumWorkRuntimeExternals(
  dependencies: Readonly<Record<string, string>>,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).filter(
      ([name]) =>
        !ATUM_WORK_SLIM_OMITTED_EXTERNALS.some((omitted) =>
          omitted.endsWith("/") ? name.startsWith(omitted) : name === omitted,
        ),
    ),
  );
}

/**
 * Pin BetterOffice font packages in the standalone CLI runtime stage to the exact version pinned
 * by `apps/web/package.json` / `pnpm-lock.yaml` so open transitive ranges (e.g. `docx-native`)
 * cannot pull a newer minor from npm and nest a second ~65 MB copy of CJK/intl/latin fonts.
 */
export const BETTEROFFICE_RUNTIME_FONT_OVERRIDES: Readonly<Record<string, string>> = {
  "@betteroffice/fonts": "0.5.0",
  "@betteroffice/fonts-latin": "0.5.0",
  "@betteroffice/fonts-cjk": "0.5.0",
  "@betteroffice/fonts-intl": "0.5.0",
};

export interface BetterOfficePruneResult {
  readonly removedDirs: ReadonlyArray<string>;
  readonly removedFiles: number;
  readonly bytesReclaimed: number;
}

async function isDirectory(path: string) {
  return (await NodeFSP.lstat(path).catch(() => undefined))?.isDirectory() === true;
}

function isPrunableNonRuntimeFile(name: string, insideBetterOffice: boolean): boolean {
  const lower = name.toLowerCase();
  if (NON_RUNTIME_NODE_MODULES_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
    return true;
  }
  if (
    NON_RUNTIME_DOC_SUFFIXES.some((suffix) => lower.endsWith(suffix)) &&
    !PRESERVED_LEGAL_FILENAME.test(name)
  ) {
    return true;
  }
  if (insideBetterOffice && lower.endsWith(".wasm") && lower !== "fontpack.wasm") {
    return true;
  }
  return false;
}

async function clientFonts(nodeModulesDir: string) {
  const client = NodePath.join(NodePath.dirname(nodeModulesDir), "client");
  const assets = NodePath.join(client, "assets");
  const bySize = new Map<number, Array<string>>();
  if (!(await isDirectory(client)) || !(await isDirectory(assets))) return bySize;
  for (const entry of await NodeFSP.readdir(assets, { withFileTypes: true })) {
    if (!entry.isFile() || !/^[\w.-]+\.zst$/u.test(entry.name)) continue;
    const path = NodePath.join(assets, entry.name);
    const { size } = await NodeFSP.lstat(path);
    const matches = bySize.get(size) ?? [];
    matches.push(path);
    bySize.set(size, matches);
  }
  return bySize;
}

/** Only the staged hoisted tree is mutable. Other installations may share pnpm store inodes. */
export async function pruneBetterOfficeServerDuplicates(
  nodeModulesDir: string,
  options: { readonly linkClientFonts: boolean } = { linkClientFonts: false },
): Promise<BetterOfficePruneResult> {
  if (!(await isDirectory(nodeModulesDir))) {
    return { removedDirs: [], removedFiles: 0, bytesReclaimed: 0 };
  }

  const scopeDir = NodePath.join(nodeModulesDir, "@betteroffice");
  const hasBetterOffice = await isDirectory(scopeDir);
  const removedDirs: Array<string> = [];
  let removedFiles = 0;
  let bytesReclaimed = 0;

  async function removeFile(path: string) {
    const { size } = await NodeFSP.lstat(path);
    await NodeFSP.rm(path, { force: true });
    bytesReclaimed += size;
    removedFiles += 1;
  }

  // Only the standalone Mac tar preserves hardlinks. npm and Windows ZIP need regular files.
  // Native engines probe package-relative paths even when the browser ships identical fonts.
  if (hasBetterOffice) {
    const fonts = options.linkClientFonts ? await clientFonts(nodeModulesDir) : undefined;
    for (const pkg of ["fonts-cjk", "fonts-intl", "fonts-latin"]) {
      const root = NodePath.join(scopeDir, pkg);
      const assets = NodePath.join(root, "assets");
      if (!(await isDirectory(root)) || !(await isDirectory(assets))) continue;
      const entries = await NodeFSP.readdir(assets, { withFileTypes: true });
      for (const entry of entries) {
        const file = NodePath.join(assets, entry.name);
        // Like wholeCjkFontsOnlyPlugin, the native renderers load whole faces, never slices.
        if (
          pkg === "fonts-cjk" &&
          entry.isDirectory() &&
          entries.some((face) => face.isFile() && face.name === `${entry.name}.otf.zst`)
        ) {
          const slices = await NodeFSP.readdir(file, { withFileTypes: true });
          if (
            !slices.every(
              (slice) =>
                slice.isFile() && (slice.name === "slices.json" || slice.name.endsWith(".zst")),
            )
          )
            continue;
          for (const slice of slices) await removeFile(NodePath.join(file, slice.name));
          await NodeFSP.rmdir(file);
          removedDirs.push(`@betteroffice/${pkg}/assets/${entry.name}`);
        } else if (fonts && entry.isFile() && entry.name.endsWith(".zst")) {
          const stat = await NodeFSP.lstat(file);
          for (const match of fonts.get(stat.size) ?? []) {
            const client = await NodeFSP.lstat(match);
            if (client.ino === stat.ino && client.dev === stat.dev) break;
            if (!(await NodeFSP.readFile(file)).equals(await NodeFSP.readFile(match))) continue;
            await removeFile(file);
            await NodeFSP.link(match, file);
            break;
          }
        }
      }
    }
  }

  async function walkAndPrune(dir: string, insideBetterOffice: boolean): Promise<void> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const child = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkAndPrune(child, insideBetterOffice || child === scopeDir);
      } else if (entry.isFile() && isPrunableNonRuntimeFile(entry.name, insideBetterOffice)) {
        await removeFile(child);
      }
    }
  }

  await walkAndPrune(nodeModulesDir, false);
  return { removedDirs, removedFiles, bytesReclaimed };
}
