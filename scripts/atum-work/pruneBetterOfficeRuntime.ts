// oxlint-disable effecttsgo/node-builtin-import -- Standalone archive staging and node:test use the same Node filesystem helper.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

const NON_RUNTIME_NODE_MODULES_SUFFIXES = [
  ".d.ts",
  ".d.mts",
  ".d.cts",
  ".ts",
  ".map",
  ".c",
  ".cc",
  ".cpp",
  ".h",
  ".hh",
  ".gyp",
  ".gypi",
  ".o",
  ".a",
  ".pdb",
  ".lib",
  ".exp",
  ".tsbuildinfo",
  ".asm",
  ".s",
  ".flow",
] as const;
// Safe top-level package directories that never contain runtime code.
const PRUNABLE_PACKAGE_TOP_DIRS = new Set([
  "test",
  "tests",
  "__tests__",
  "docs",
  "examples",
  "benchmark",
  "benchmarks",
  "coverage",
  ".github",
]);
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
  "node-addon-api",
] as const;

// macOS uses Koffi for speech and ffi-rs for CheckoutCloner's clonefile(2).
const isForeignMacBinding = (name: string, arch?: "arm64" | "x64") => {
  const matchesTarget = (prefix: string) =>
    arch
      ? name === `${prefix}darwin-${arch}` || name.startsWith(`${prefix}darwin-${arch}-`)
      : name.startsWith(`${prefix}darwin-`);
  const prefixes = [
    "@koromix/koffi-",
    "@yuuang/ffi-rs-",
    "@cursor/sdk-",
    "@transcribe-cpp/",
    "@ff-labs/fff-bin-",
    "@napi-rs/keyring-",
  ] as const;
  return prefixes.some((prefix) => name.startsWith(prefix) && !matchesTarget(prefix));
};

export interface FilterAtumWorkExternalsOptions {
  readonly platform?: "mac" | "linux" | "win" | undefined;
  readonly arch?: "arm64" | "x64" | undefined;
}

export function filterAtumWorkRuntimeExternals(
  dependencies: Readonly<Record<string, string>>,
  options?: FilterAtumWorkExternalsOptions,
): Record<string, string> {
  return Object.fromEntries(
    Object.entries(dependencies).filter(([name]) => {
      if (ATUM_WORK_SLIM_OMITTED_EXTERNALS.some((omitted) => name === omitted)) {
        return false;
      }
      if (options?.platform === "mac" && isForeignMacBinding(name, options.arch)) {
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
  readonly arch?: "arm64" | "x64" | undefined;
  readonly atumWorkSlim?: boolean | undefined;
}

/** Non-runtime package subtrees pruned from every staged CLI runtime archive. */
const PRUNABLE_SUBTREES: ReadonlyArray<string> = [
  // Playwright UI/dev/type bundles; coreBundle.js, utilsBundle.js, browsers.json, and skills/** stay intact.
  "playwright-core/bin",
  "playwright-core/types",
  "playwright-core/lib/vite/traceViewer",
  "playwright-core/lib/vite/dashboard",
  "playwright-core/lib/vite/recorder",
  "playwright-core/lib/vite/htmlReport",
  // TypeScript sources shipped alongside compiled JS in zod (zod/v3 and zod/v4/locales stay for @cursor/sdk and zod runtime).
  "zod/src",
  // Pure C++ compile-time headers (never required at runtime).
  "node-addon-api",
  // Koffi C/C++ build headers, build tooling & docs. Runtime JS lives in koffi/index.* -> koffi/src/koffi/index.* -> src/static.*.
  "koffi/vendor",
  "koffi/doc",
  "koffi/src/cnoke",
];

/** Non-runtime individual build/codegen files pruned from every staged CLI runtime archive. */
const PRUNABLE_FILES: ReadonlyArray<string> = [
  "koffi/cnoke.cjs",
  "koffi/src/koffi/CMakeLists.txt",
  "koffi/src/koffi/src/errno.inc",
  "koffi/src/koffi/src/primitives.inc",
  "koffi/src/koffi/src/trampolines.cjs",
  "koffi/src/koffi/src/uv.def",
];

const MAC_ONLY_PRUNABLE_SUBTREES: ReadonlyArray<string> = [
  "node-pty/third_party/conpty",
  "node-pty/src",
  "node-pty/deps",
];

async function isDirectory(path: string) {
  return (await NodeFSP.lstat(path).catch(() => undefined))?.isDirectory() === true;
}

function isPrunableNonRuntimeFile(name: string, insideBetterOffice: boolean): boolean {
  const lower = name.toLowerCase();
  if (lower.startsWith("license")) return false;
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

  // Generic directory names can also contain bundled addon binaries or third-party notices.
  async function hasRuntimeAssets(dir: string): Promise<boolean> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      if (/^(?:license|skills$)|\.(?:node|dylib|wasm|zst)$/iu.test(entry.name)) return true;
      if (entry.isDirectory() && (await hasRuntimeAssets(NodePath.join(dir, entry.name)))) return true;
    }
    return false;
  }

  async function removeTree(relPath: string, preserveRuntimeAssets = false): Promise<void> {
    const full = NodePath.join(nodeModulesDir, relPath);
    if (!(await isDirectory(full))) return;
    if (preserveRuntimeAssets && (await hasRuntimeAssets(full))) return;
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
    // Each whole face has its own encoded length and decoded SHA-256 in @betteroffice/fonts.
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

  for (const subtree of PRUNABLE_SUBTREES) {
    await removeTree(subtree);
  }
  // Remove any remaining non-runtime Playwright Vite UI bundles under playwright-core/lib/vite/*.
  const playwrightViteDir = NodePath.join(nodeModulesDir, "playwright-core", "lib", "vite");
  if (await isDirectory(playwrightViteDir)) {
    for (const entry of await NodeFSP.readdir(playwrightViteDir, { withFileTypes: true })) {
      if (entry.isDirectory()) {
        await removeTree(NodePath.posix.join("playwright-core/lib/vite", entry.name));
      }
    }
  }
  for (const relFile of PRUNABLE_FILES) {
    const full = NodePath.join(nodeModulesDir, relFile);
    const stat = await NodeFSP.lstat(full).catch(() => undefined);
    if (stat?.isFile()) {
      await removeFile(full);
    }
  }
  if (options.platform === "mac") {
    for (const subtree of MAC_ONLY_PRUNABLE_SUBTREES) {
      await removeTree(subtree);
    }
    // Prune foreign node-pty prebuilds (win32-*, linux-*, and non-target darwin arch), and drop
    // duplicate node-pty/build output when the matching darwin prebuild binary is present.
    const nodePtyPrebuilds = NodePath.join(nodeModulesDir, "node-pty", "prebuilds");
    if (await isDirectory(nodePtyPrebuilds)) {
      const keepEntry = options.arch ? `darwin-${options.arch}` : "darwin-";
      let hasMatchingDarwinPrebuild = false;
      for (const entry of await NodeFSP.readdir(nodePtyPrebuilds)) {
        const keep = options.arch ? entry === keepEntry : entry.startsWith(keepEntry);
        if (keep) {
          if (options.arch) {
            const hasFile = (name: string) =>
              NodeFSP.stat(NodePath.join(nodePtyPrebuilds, entry, name)).then(
                (stat) => stat.isFile() && stat.size > 0,
                () => false,
              );
            hasMatchingDarwinPrebuild =
              (await hasFile("pty.node")) && (await hasFile("spawn-helper"));
          }
        } else {
          await removeTree(NodePath.posix.join("node-pty/prebuilds", entry));
        }
      }
      if (hasMatchingDarwinPrebuild) {
        await removeTree("node-pty/build");
      }
    }
    // Prune foreign koffi prebuilt binaries (koffi/build/koffi/*) keeping only matching darwin arch.
    const koffiBuildDir = NodePath.join(nodeModulesDir, "koffi", "build", "koffi");
    if (await isDirectory(koffiBuildDir)) {
      const keepKoffi = options.arch ? `darwin_${options.arch}` : "darwin_";
      for (const entry of await NodeFSP.readdir(koffiBuildDir)) {
        const keep = options.arch ? entry === keepKoffi : entry.startsWith(keepKoffi);
        if (!keep) {
          await removeTree(NodePath.posix.join("koffi/build/koffi", entry));
        }
      }
    }
    if (options.atumWorkSlim) {
      for (const scope of [
        "@yuuang",
        "@koromix",
        "@cursor",
        "@transcribe-cpp",
        "@ff-labs",
        "@napi-rs",
      ]) {
        const dir = NodePath.join(nodeModulesDir, scope);
        if (!(await isDirectory(dir))) continue;
        for (const pkg of await NodeFSP.readdir(dir)) {
          const name = `${scope}/${pkg}`;
          if (isForeignMacBinding(name, options.arch)) await removeTree(name);
        }
      }
    }
  }

  // Prune safe top-level test/docs/examples directories on staged packages (excluding playwright-core & @betteroffice).
  for (const topEntry of await NodeFSP.readdir(nodeModulesDir, { withFileTypes: true })) {
    if (!topEntry.isDirectory() || topEntry.isSymbolicLink()) continue;
    const pkgRoots: Array<string> = [];
    if (topEntry.name.startsWith("@")) {
      if (topEntry.name === "@betteroffice") continue;
      const scopePath = NodePath.join(nodeModulesDir, topEntry.name);
      for (const scoped of await NodeFSP.readdir(scopePath, { withFileTypes: true })) {
        if (scoped.isDirectory() && !scoped.isSymbolicLink()) {
          pkgRoots.push(NodePath.posix.join(topEntry.name, scoped.name));
        }
      }
    } else if (topEntry.name !== "playwright-core" && !topEntry.name.startsWith(".")) {
      pkgRoots.push(topEntry.name);
    }
    for (const pkgRel of pkgRoots) {
      const pkgDir = NodePath.join(nodeModulesDir, pkgRel);
      for (const sub of await NodeFSP.readdir(pkgDir, { withFileTypes: true })) {
        if (
          sub.isDirectory() &&
          !sub.isSymbolicLink() &&
          PRUNABLE_PACKAGE_TOP_DIRS.has(sub.name.toLowerCase())
        ) {
          await removeTree(NodePath.posix.join(pkgRel, sub.name), true);
        }
      }
    }
  }

  async function walkAndPrune(dir: string, insideBetterOffice: boolean): Promise<void> {
    for (const entry of await NodeFSP.readdir(dir, { withFileTypes: true })) {
      if (entry.isSymbolicLink()) continue;
      const child = NodePath.join(dir, entry.name);
      if (entry.isDirectory()) {
        if (entry.name.endsWith(".dSYM")) {
          await removeTree(NodePath.relative(nodeModulesDir, child).split(NodePath.sep).join("/"), true);
          continue;
        }
        if (entry.name === "skills") continue;
        await walkAndPrune(child, insideBetterOffice || child === scopeDir);
      } else if (entry.isFile() && isPrunableNonRuntimeFile(entry.name, insideBetterOffice)) {
        await removeFile(child);
      }
    }
  }

  await walkAndPrune(nodeModulesDir, false);
  return { removedDirs, removedFiles, bytesReclaimed };
}
