// oxlint-disable effecttsgo/node-builtin-import -- Standalone archive staging and node:test use the same Node filesystem helper.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const NON_RUNTIME_NODE_MODULES_SUFFIXES = [
  ".d.ts",
  ".d.mts",
  ".d.cts",
  ".map",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hh",
  ".gyp",
  ".gypi",
] as const;
// Playwright installs Markdown skills and references at runtime. Prune only known package docs.
const NON_RUNTIME_DOC = /^(?:readme|changelog|history|contributing)\.(?:md|markdown)$/iu;

/**
 * Speech cleanup and math narration fall back to word lists and TeX. The Voice settings still
 * offer local dictation and read-aloud, so their transcription and MP3 workers must stay staged.
 */
export const ATUM_WORK_SLIM_OMITTED_EXTERNALS = [
  "onnxruntime-node",
  "onnxruntime-common",
  "speech-rule-engine",
  "@xmldom/xmldom",
  "commander",
  "wicked-good-xpath",
  "@clerk/electron-passkeys",
] as const;

/** Windows-only FFI externals omitted from macOS Atum Work slim runtime archives. */
export const ATUM_WORK_MAC_SLIM_OMITTED_EXTERNALS = ["ffi-rs", "koffi"] as const;
const ATUM_WORK_MAC_SLIM_OMITTED_SCOPES = ["@yuuang/", "@koromix/"] as const;

export interface FilterAtumWorkExternalsOptions {
  readonly platform?: "mac" | "linux" | "win" | undefined;
}

export function filterAtumWorkRuntimeExternals(
  dependencies: Readonly<Record<string, string>>,
  options?: FilterAtumWorkExternalsOptions,
): Record<string, string> {
  const omitMacWindowsFfi = options?.platform === "mac";
  return Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => {
      if (ATUM_WORK_SLIM_OMITTED_EXTERNALS.some((omitted) => name === omitted)) {
        return false;
      }
      if (
        omitMacWindowsFfi &&
        (ATUM_WORK_MAC_SLIM_OMITTED_EXTERNALS.some((omitted) => name === omitted) ||
          ATUM_WORK_MAC_SLIM_OMITTED_SCOPES.some((prefix) => name.startsWith(prefix)))
      ) {
        return false;
      }
      return true;
    }),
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

export interface PruneServerDuplicatesOptions {
  readonly linkClientFonts?: boolean | undefined;
  readonly platform?: "mac" | "linux" | "win" | undefined;
  readonly atumWorkSlim?: boolean | undefined;
}

/** Non-runtime package subtrees pruned from every staged CLI runtime archive. */
const PRUNABLE_SUBTREES: ReadonlyArray<string> = [
  // @cursor/sdk is loaded via NodeModule.createRequire (packages/provider-cursor/src/server/sdk.ts)
  // which resolves the `"require": "./dist/cjs/..."` export; bun-only bundled and ESM trees are dead.
  "@cursor/sdk/dist/bundled",
  "@cursor/sdk/dist/esm",
  // Playwright UI/dev bundles; coreBundle.js, utilsBundle.js, browsers.json, and skills/** stay intact.
  "playwright-core/lib/vite/traceViewer",
  "playwright-core/lib/vite/dashboard",
  "playwright-core/lib/vite/recorder",
  "playwright-core/lib/vite/htmlReport",
  // TypeScript sources shipped alongside compiled JS in zod.
  "zod/src",
];

const MAC_ONLY_PRUNABLE_SUBTREES: ReadonlyArray<string> = [
  "node-pty/third_party/conpty",
  "node-pty/src",
];

const MAC_SLIM_PRUNABLE_SUBTREES: ReadonlyArray<string> = [
  "ffi-rs",
  "@yuuang",
  "koffi",
  "@koromix",
];

async function isDirectory(path: string) {
  return (await NodeFSP.lstat(path).catch(() => undefined))?.isDirectory() === true;
}

function isPrunableNonRuntimeFile(name: string, insideBetterOffice: boolean): boolean {
  const lower = name.toLowerCase();
  if (NON_RUNTIME_NODE_MODULES_SUFFIXES.some((suffix) => lower.endsWith(suffix))) {
    return true;
  }
  if (NON_RUNTIME_DOC.test(name)) return true;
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
  options: PruneServerDuplicatesOptions = { linkClientFonts: false },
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

  async function removeTree(relPath: string): Promise<void> {
    const full = NodePath.join(nodeModulesDir, relPath);
    if (!(await isDirectory(full))) return;
    async function countTree(dir: string): Promise<void> {
      for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
        const child = NodePath.join(dir, entry.name);
        if (entry.isSymbolicLink()) {
          await NodeFSP.rm(child, { force: true });
          removedFiles += 1;
        } else if (entry.isDirectory()) {
          await countTree(child);
        } else if (entry.isFile()) {
          await removeFile(child);
        }
      }
    }
    await countTree(full);
    await NodeFSP.rm(full, { recursive: true, force: true });
    removedDirs.push(relPath);
  }

  // Only the standalone Mac tar preserves hardlinks. npm and Windows ZIP need regular files.
  // Native engines probe package-relative paths even when the browser ships identical fonts.
  if (hasBetterOffice) {
    // In Atum Work slim mode, drop NotoSansKR (ko is not a shipped locale) and alias
    // NotoSerifSC -> NotoSansSC (hardlink) while keeping NotoSans{SC,TC,JP} 100% intact.
    if (options.atumWorkSlim) {
      const cjkAssets = NodePath.join(scopeDir, "fonts-cjk", "assets");
      if (await isDirectory(cjkAssets)) {
        const sansSC = NodePath.join(cjkAssets, "NotoSansSC-Regular.otf.zst");
        const serifSC = NodePath.join(cjkAssets, "NotoSerifSC-Regular.otf.zst");
        const sansKR = NodePath.join(cjkAssets, "NotoSansKR-Regular.otf.zst");
        const krStat = await NodeFSP.lstat(sansKR).catch(() => undefined);
        if (krStat?.isFile()) {
          await removeFile(sansKR);
        }
        const [sansStat, serifStat] = await Promise.all([
          NodeFSP.lstat(sansSC).catch(() => undefined),
          NodeFSP.lstat(serifSC).catch(() => undefined),
        ]);
        if (
          sansStat?.isFile() &&
          serifStat?.isFile() &&
          (sansStat.ino !== serifStat.ino || sansStat.dev !== serifStat.dev)
        ) {
          await removeFile(serifSC);
          await NodeFSP.link(sansSC, serifSC);
        }
      }
    }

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
          (entries.some((face) => face.isFile() && face.name === `${entry.name}.otf.zst`) ||
            (options.atumWorkSlim && entry.name === "NotoSansKR-Regular"))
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

  for (const subtree of PRUNABLE_SUBTREES) {
    await removeTree(subtree);
  }
  if (options.platform === "mac") {
    for (const subtree of MAC_ONLY_PRUNABLE_SUBTREES) {
      await removeTree(subtree);
    }
    if (options.atumWorkSlim) {
      for (const subtree of MAC_SLIM_PRUNABLE_SUBTREES) {
        await removeTree(subtree);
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
