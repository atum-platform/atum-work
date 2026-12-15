// @effect-diagnostics nodeBuiltinImport:off -- Prunes browser-only BetterOffice payloads duplicated in server node_modules (BO-7).
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

/**
 * Optional peer font packs installed by pnpm into server `node_modules` even though
 * the web client already ships them in `client/assets` (`BO-3` browser fonts stay intact;
 * `@betteroffice/fonts` + `@betteroffice/fonts-latin` stay for server `renderDocxPage`).
 */
const DUPLICATE_SERVER_FONT_PACKAGES = ["fonts-cjk", "fonts-intl"] as const;

const NON_RUNTIME_SERVER_SUFFIXES = [".wasm", ".d.ts", ".d.mts", ".map"] as const;

export interface BetterOfficePruneResult {
  readonly removedDirs: ReadonlyArray<string>;
  readonly removedFiles: number;
  readonly bytesReclaimed: number;
}

async function measureDirectoryBytes(root: string): Promise<number> {
  let total = 0;
  const entries = await NodeFSP.readdir(root, { withFileTypes: true }).catch(() => []);
  for (const entry of entries) {
    const child = NodePath.join(root, entry.name);
    if (entry.isSymbolicLink()) continue;
    if (entry.isDirectory()) {
      total += await measureDirectoryBytes(child);
    } else if (entry.isFile()) {
      const stat = await NodeFSP.lstat(child).catch(() => null);
      if (stat) total += stat.size;
    }
  }
  return total;
}

/**
 * Removes browser-only `.wasm`, TypeScript declaration/source-map files, and optional
 * duplicate browser font packs under `<nodeModulesDir>/@betteroffice` before
 * `writeRuntimeNotices` runs. Native `.node` engines, JS entrypoints, `@betteroffice/fonts`
 * / `@betteroffice/fonts-latin`, `package.json`, and all `LICENSE`/`NOTICE` files stay intact.
 */
export async function pruneBetterOfficeServerDuplicates(
  nodeModulesDir: string,
): Promise<BetterOfficePruneResult> {
  const scopeDir = NodePath.join(nodeModulesDir, "@betteroffice");
  const scopeStat = await NodeFSP.lstat(scopeDir).catch(() => null);
  if (!scopeStat || !scopeStat.isDirectory() || scopeStat.isSymbolicLink()) {
    return { removedDirs: [], removedFiles: 0, bytesReclaimed: 0 };
  }

  const removedDirs: Array<string> = [];
  let removedFiles = 0;
  let bytesReclaimed = 0;

  for (const pkg of DUPLICATE_SERVER_FONT_PACKAGES) {
    const dir = NodePath.join(scopeDir, pkg);
    const stat = await NodeFSP.lstat(dir).catch(() => null);
    if (!stat || stat.isSymbolicLink() || !stat.isDirectory()) continue;
    bytesReclaimed += await measureDirectoryBytes(dir);
    await NodeFSP.rm(dir, { recursive: true, force: true });
    removedDirs.push(`@betteroffice/${pkg}`);
  }

  async function walkAndPrune(dir: string): Promise<void> {
    const entries = await NodeFSP.readdir(dir, { withFileTypes: true }).catch(() => []);
    for (const entry of entries) {
      const child = NodePath.join(dir, entry.name);
      if (entry.isSymbolicLink()) continue;
      if (entry.isDirectory()) {
        await walkAndPrune(child);
      } else if (
        entry.isFile() &&
        NON_RUNTIME_SERVER_SUFFIXES.some((suffix) => entry.name.endsWith(suffix))
      ) {
        const stat = await NodeFSP.lstat(child).catch(() => null);
        if (stat) bytesReclaimed += stat.size;
        await NodeFSP.rm(child, { force: true });
        removedFiles += 1;
      }
    }
  }

  await walkAndPrune(scopeDir);
  return { removedDirs, removedFiles, bytesReclaimed };
}
