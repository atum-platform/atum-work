// Apple producer only. The release binaries predate this build. Never trust a digest
// obtained from the package under test or silently ignore a framework directory.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

const digest = (data) => NodeCrypto.createHash("sha256").update(data).digest("hex");
const runner = "/Users/runner";
const wideRunner = Buffer.from(runner, "utf16le");

// SHA-256 over sorted <xcframework relative path> NUL <file SHA-256> LF for
// every regular file containing the runner prefix. See mobile-graft.md for inputs.
const inventories = new Map([
  ["React", "a95aef6db74233329a780630879917cea1b62967382f6900cd41d44a60fc338b"],
  ["ReactNativeDependencies", "27453aaf65b300e371212105587ab367d398b3dbb6a65bbca9ab2fb75e68648d"],
  ["hermesvm", "2be920ae5a34f4487899c1b8e913ec0ced9a1e57956071875f45442d172b9832"],
]);

// RaTeX 0.1.15 links Rust source locations into the Work binary. Both arm64
// inputs contain precisely the same 159 NUL-terminated strings. Pin the inputs
// and use the thin archive as the dictionary, even for the universal simulator.
export function ratexSources(projectRoot) {
  const root = NodePath.join(
    projectRoot,
    "node_modules/react-native-enriched-markdown/ios/vendor/RaTeX.xcframework",
  );
  const read = (slice) => NodeFS.readFileSync(NodePath.join(root, slice, "libratex_ffi.a"));
  const device = read("ios-arm64");
  if (
    digest(device) !== "8372161b37e6083c3469871cd25b8be474c9af8b1307a66a31cc9a0554c18a1f" ||
    digest(read("ios-arm64_x86_64-simulator")) !==
      "8c41abcd8dd4e562e65cf5b88467a3493089c359d0863360dc65a5b88149e837"
  )
    throw new Error("Unrecognized RaTeX input.");
  const sources =
    device.toString("latin1").match(/\/Users\/runner\/\.(?:cargo|rustup)\/[\w./-]+\.rs\0/g) ?? [];
  if (
    sources.length !== 159 ||
    digest(sources.sort().join("")) !==
      "ed92413e57e1b940954ee836d788aac08765f0135883944f37123c5ccd6110ec"
  )
    throw new Error("Unexpected RaTeX source inventory.");
  return new Set(sources);
}

export function verifyLinkedSources(bytes, loadCommands, sources) {
  const sections = [
    ...loadCommands.matchAll(
      /^\s*sectname __cstring\s+segname __TEXT\s+addr 0x[\da-f]+\s+size (0x[\da-f]+)\s+offset (\d+)\s*$/gim,
    ),
  ];
  if (sections.length !== 1) throw new Error("Expected one __TEXT,__cstring section.");
  const start = Number(sections[0][2]);
  const end = start + Number(sections[0][1]);
  if (!Number.isSafeInteger(end) || start <= 0 || end > bytes.length || end <= start)
    throw new Error("Invalid string section bounds.");
  const remaining = new Set(sources);
  for (let at = bytes.indexOf(runner); at !== -1; at = bytes.indexOf(runner, at + 1)) {
    const nul = bytes.indexOf(0, at);
    if (
      at < start ||
      (at !== start && bytes[at - 1] !== 0) ||
      nul < at ||
      nul >= end ||
      !remaining.delete(bytes.toString("latin1", at, nul + 1))
    )
      throw new Error("Unrecognized linked source location.");
  }
  return sources.size - remaining.size;
}

export function publicRunnerCheck(projectRoot, workBinaries, readCommands) {
  const sources = ratexSources(projectRoot);
  const records = new Map(Array.from(inventories.keys(), (name) => [name, []]));
  let linked = 0;
  return {
    inspect(rel, file, bytes) {
      if (bytes.includes(wideRunner)) throw new Error("Unexpected wide runner path.");
      if (!bytes.includes(runner)) return;
      if (workBinaries.has(file)) {
        linked += verifyLinkedSources(bytes, readCommands(file), sources);
        return;
      }
      const item = /^xcframeworks\/([A-Za-z]+)\.xcframework\/[\w./-]+$/.exec(rel);
      const entries = item && records.get(item[1]);
      if (!entries) throw new Error("Unrecognized runner path.");
      entries.push(rel.slice("xcframeworks/".length) + "\0" + digest(bytes) + "\n");
    },
    finish() {
      let files = 0;
      for (const [name, entries] of records) {
        if (digest(entries.sort().join("")) !== inventories.get(name))
          throw new Error("Unverified upstream file set for " + name);
        files += entries.length;
      }
      return { files, linked };
    },
  };
}
