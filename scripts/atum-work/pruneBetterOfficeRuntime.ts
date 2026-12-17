// oxlint-disable effecttsgo/node-builtin-import -- Standalone archive staging and node:test use the same Node filesystem helper.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const NON_RUNTIME_SERVER_SUFFIXES = [".d.ts", ".d.mts", ".map"] as const;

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
  const scopeDir = NodePath.join(nodeModulesDir, "@betteroffice");
  if (!(await isDirectory(nodeModulesDir)) || !(await isDirectory(scopeDir))) {
    return { removedDirs: [], removedFiles: 0, bytesReclaimed: 0 };
  }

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
  const fonts = options.linkClientFonts ? await clientFonts(nodeModulesDir) : undefined;
  for (const pkg of ["fonts-cjk", "fonts-intl"]) {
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

  async function walkAndPrune(dir: string): Promise<void> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      const child = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        await walkAndPrune(child);
      } else if (
        entry.isFile() &&
        (NON_RUNTIME_SERVER_SUFFIXES.some((suffix) => entry.name.endsWith(suffix)) ||
          (entry.name.endsWith(".wasm") && entry.name !== "fontpack.wasm"))
      ) {
        await removeFile(child);
      }
    }
  }

  await walkAndPrune(scopeDir);
  return { removedDirs, removedFiles, bytesReclaimed };
}
