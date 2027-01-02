#!/usr/bin/env node
// Post-build verification for `build-apple.mjs` output. Reuses producer, module-graph, shared
// license decoder, and native Apple tools; logs only non-sensitive counts, sizes, archs, digests.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";
import * as NodeUtil from "node:util";

import { PACKAGE_NAME, WORKSPACE_ROOT, inspectSwiftPackage } from "./build-apple.mjs";
import { verifyArtifact } from "./verify-module-graph.mjs";

const require = NodeModule.createRequire(import.meta.url);
const sha256 = (file) =>
  NodeCrypto.createHash("sha256").update(NodeFS.readFileSync(file)).digest("hex");
const hasText = (bytes, needles) =>
  needles.some((s) => s && (bytes.includes(s) || bytes.includes(Buffer.from(s, "utf16le"))));

function exec(cmd, args) {
  const res = NodeChildProcess.spawnSync(cmd, args, {
    encoding: "utf8",
    maxBuffer: 16 * 1024 * 1024,
  });
  if (res.error) throw res.error;
  if (res.status !== 0) {
    throw new Error(
      `${cmd} ${args[0] ?? ""} failed (${res.status}): ${(res.stderr || res.stdout || "").trim().slice(0, 240)}`,
    );
  }
  return res.stdout.trim();
}

export async function verifyNotices(workspaceRoot, expectedGraftSha, bundlePaths, decoder) {
  const mobile = NodePath.join(workspaceRoot, "apps/mobile");
  const upPath = NodePath.join(mobile, ".generated/third-party-licenses/index.js");
  const grPath = NodePath.join(mobile, ".generated/atum/third-party-licenses/index.js");
  const graftSha256 = sha256(grPath);
  if (expectedGraftSha && graftSha256 !== expectedGraftSha)
    throw new Error("License SHA-256 mismatch.");
  const { ATUM_PAYMENT_HOST_PATTERN, loadGraftLicenseEntries } = require(
    NodePath.join(mobile, "src/atum/paymentHosts.cjs"),
  );
  const readMod = (file) => {
    const raw = NodeFS.readFileSync(file, "utf8");
    if (!raw.startsWith("module.exports = "))
      throw new Error(`Bad manifest: ${NodePath.basename(file)}`);
    return { raw, data: JSON.parse(raw.slice(17).replace(/;\s*$/, "")) };
  };
  const upMod = readMod(upPath);
  const grMod = readMod(grPath);
  if (ATUM_PAYMENT_HOST_PATTERN.test(grMod.raw)) throw new Error("Payment host in graft notices.");
  const shared = decoder
    ? decoder
    : await import(
        NodeURL.pathToFileURL(
          NodePath.join(workspaceRoot, "packages/shared/src/thirdPartyLicenses.ts"),
        ).href
      );
  const up = shared.decodeThirdPartyLicenseManifest(upMod.data);
  const gr = shared.decodeThirdPartyLicenseManifest(grMod.data);
  const extraEntries = await loadGraftLicenseEntries(workspaceRoot);
  if (!up.entries.length || !extraEntries.length) throw new Error("Missing license entries.");
  let suppressedUrls = 0;
  const expected = [
    ...up.entries.map((u) => {
      if (typeof u.sourceUrl === "string" && ATUM_PAYMENT_HOST_PATTERN.test(u.sourceUrl)) {
        suppressedUrls++;
        return { ...u, sourceUrl: null };
      }
      return u;
    }),
    ...extraEntries,
  ];
  if (gr.entries.length !== expected.length) throw new Error("License entry count mismatch.");
  for (let i = 0; i < expected.length; i++) {
    if (!NodeUtil.isDeepStrictEqual(expected[i], gr.entries[i])) {
      throw new Error(`Notice text or attribution drift at ${expected[i].name}.`);
    }
  }
  // A Metro map identifies the module path, even if a different payload was packaged.
  // Hermes stores literal strings, while a JavaScript bundle can contain escaped JSON.
  for (const platform of ["iphoneos", "iphonesimulator"]) {
    const bytes = NodeFS.readFileSync(bundlePaths[platform]);
    for (const { name, noticeText } of extraEntries) {
      if (!hasText(bytes, [noticeText, JSON.stringify(noticeText)])) {
        throw new Error(`Missing graft notice in ${platform}: ${name}.`);
      }
    }
  }
  return {
    entries: gr.entries.length,
    upstreamEntries: up.entries.length,
    addedEntries: extraEntries.length,
    suppressedUrls,
    upstreamSha256: sha256(upPath),
    graftSha256,
  };
}

export function verifyOutput({
  workspaceRoot = WORKSPACE_ROOT,
  outDir,
  expectedCommit = null,
  simulatorArm64Only = false,
  forbidPaths = [],
  remappedRoots = [],
  smokeSwift = true,
  tools = {},
}) {
  const readPlist =
    tools.readPlist ?? ((p) => JSON.parse(exec("plutil", ["-convert", "json", "-o", "-", p])));
  const lintPlist = tools.lintPlist ?? ((p) => exec("plutil", ["-lint", "-s", p]));
  const readArchs =
    tools.readArchs ?? ((p) => exec("lipo", ["-archs", p]).split(/\s+/).filter(Boolean).sort());
  const readUuids =
    tools.readUuids ??
    ((p) =>
      [...exec("dwarfdump", ["--uuid", p]).matchAll(/UUID:\s+([0-9A-F-]+)/gi)].map((m) =>
        m[1].toUpperCase(),
      ));

  const receiptPath = NodePath.join(outDir, "receipt.json");
  const receiptSha256 = sha256(receiptPath);
  if (
    NodeFS.readFileSync(`${receiptPath}.sha256`, "utf8").trim().split(/\s+/)[0] !== receiptSha256
  ) {
    throw new Error("receipt.json.sha256 mismatch.");
  }
  const receipt = JSON.parse(NodeFS.readFileSync(receiptPath, "utf8"));
  if (
    receipt.schema !== "atum-work-mobile-build-receipt/1" ||
    receipt.versions?.expoBrownfield !== "58.0.20"
  ) {
    throw new Error("Invalid receipt schema or expo-brownfield version.");
  }
  if (expectedCommit && receipt.atumWorkCommit !== expectedCommit)
    throw new Error("Receipt commit mismatch.");
  if (simulatorArm64Only && JSON.stringify(receipt.simulatorArchs) !== '["arm64"]') {
    throw new Error("Receipt simulatorArchs mismatch.");
  }
  for (const label of ["preflight", "iphoneos", "iphonesimulator"]) {
    const g = JSON.parse(
      NodeFS.readFileSync(NodePath.join(outDir, `module-graph.${label}.json`), "utf8"),
    );
    if (!g.ok || g.forbidden?.length || g.contentHits?.length)
      throw new Error(`Graph check failed: ${label}`);
  }
  const artifactsDir = NodePath.join(outDir, "artifacts-release");
  const artifact = inspectSwiftPackage(artifactsDir);
  const manifestSha = sha256(NodePath.join(outDir, "storageManifest.json"));
  if (receipt.t3StorageManifest?.sha256 !== manifestSha)
    throw new Error("storageManifest SHA-256 mismatch.");
  const bundles = {};
  for (const [plat, file] of Object.entries(artifact.bundles)) {
    verifyArtifact(file, true);
    if (sha256(NodePath.join(NodePath.dirname(file), "storageManifest.json")) !== manifestSha) {
      throw new Error(`Shipped storageManifest mismatch: ${plat}`);
    }
    const digest = sha256(file);
    const recorded = receipt.jsBundleSha256?.find(
      (b) => b.path === NodePath.relative(outDir, file),
    );
    if (recorded?.sha256 !== digest) throw new Error(`Bundle receipt mismatch: ${plat}`);
    bundles[plat] = { sizeBytes: NodeFS.statSync(file).size, sha256: digest };
  }
  const xcfRoot = NodePath.join(artifact.packageDir, "xcframeworks");
  const frameworks = [];
  for (const entry of NodeFS.readdirSync(xcfRoot, { withFileTypes: true })
    .filter((e) => e.isDirectory() && e.name.endsWith(".xcframework"))
    .sort((a, b) => a.name.localeCompare(b.name))) {
    const name = entry.name.slice(0, -12);
    const dir = NodePath.join(xcfRoot, entry.name);
    const libs = readPlist(NodePath.join(dir, "Info.plist")).AvailableLibraries ?? [];
    const dev = libs.filter((l) => l.SupportedPlatform === "ios" && !l.SupportedPlatformVariant);
    const sim = libs.filter(
      (l) => l.SupportedPlatform === "ios" && l.SupportedPlatformVariant === "simulator",
    );
    if (dev.length !== 1 || sim.length !== 1 || (name === PACKAGE_NAME && libs.length !== 2)) {
      throw new Error(`Unexpected iOS slices in ${name}.`);
    }
    const slices = {};
    for (const [plat, lib] of [
      ["iphoneos", dev[0]],
      ["iphonesimulator", sim[0]],
    ]) {
      const relBin =
        lib.BinaryPath ??
        (lib.LibraryPath.endsWith(".framework")
          ? NodePath.join(lib.LibraryPath, NodePath.basename(lib.LibraryPath, ".framework"))
          : lib.LibraryPath);
      const bin = NodePath.join(dir, lib.LibraryIdentifier, relBin);
      const archs = readArchs(bin);
      if (!lib.SupportedArchitectures?.includes("arm64") || !archs.includes("arm64")) {
        throw new Error(`Missing arm64: ${name}/${plat}`);
      }
      if (
        name === PACKAGE_NAME &&
        (plat === "iphoneos" || simulatorArm64Only) &&
        (archs.join(",") !== "arm64" || lib.SupportedArchitectures.join(",") !== "arm64")
      ) {
        throw new Error(`Expected arm64-only ${PACKAGE_NAME}/${plat}, got ${archs.join(",")}`);
      }
      slices[plat] = { id: lib.LibraryIdentifier, archs, sizeBytes: NodeFS.statSync(bin).size };
    }
    frameworks.push({ name, slices });
  }
  let privacyCount = 0;
  let dsymFiles = 0;
  let dsymUnremapped = 0;
  for (const entry of NodeFS.readdirSync(artifactsDir, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const file = NodePath.join(entry.parentPath, entry.name);
    const bytes = NodeFS.readFileSync(file);
    if (file.includes(".dSYM/")) {
      dsymFiles++;
      if (hasText(bytes, forbidPaths))
        throw new Error(`Forbidden path in dSYM: ${NodePath.relative(artifactsDir, file)}`);
      if (hasText(bytes, remappedRoots)) dsymUnremapped++;
      continue;
    }
    const rel = NodePath.relative(artifact.packageDir, file);
    if (rel.startsWith("..")) continue;
    if (hasText(bytes, forbidPaths)) throw new Error(`Forbidden path in shipped file: ${rel}`);
    if (
      rel.startsWith(`xcframeworks/${PACKAGE_NAME}.xcframework/`) &&
      hasText(bytes, remappedRoots)
    ) {
      throw new Error(`Unremapped build root in ${rel}`);
    }
    if (entry.name === "PrivacyInfo.xcprivacy") {
      lintPlist(file);
      if (readPlist(file).NSPrivacyTracking === true)
        throw new Error(`NSPrivacyTracking enabled in ${rel}`);
      privacyCount++;
    }
  }
  const dsymUuidSlices = [];
  for (const [plat, s] of Object.entries(frameworks.find((f) => f.name === PACKAGE_NAME).slices)) {
    const sliceDir = NodePath.join(xcfRoot, `${PACKAGE_NAME}.xcframework`, s.id);
    const dsym = NodePath.join(sliceDir, "dSYMs", `${PACKAGE_NAME}.framework.dSYM`);
    if (!NodeFS.existsSync(dsym)) continue;
    const binUuids = readUuids(NodePath.join(sliceDir, `${PACKAGE_NAME}.framework`, PACKAGE_NAME));
    const dsymUuids = new Set(readUuids(dsym));
    if (!binUuids.length || !binUuids.every((u) => dsymUuids.has(u)))
      throw new Error(`dSYM UUID mismatch: ${plat}`);
    dsymUuidSlices.push(plat);
  }
  let swiftPackage = { skipped: true };
  if (smokeSwift) {
    const dump = JSON.parse(
      exec("swift", ["package", "dump-package", "--package-path", artifact.packageDir]),
    );
    const targets = (dump.targets ?? []).filter((t) => t.type === "binary");
    for (const t of targets) {
      if (!t.path || !NodeFS.existsSync(NodePath.resolve(artifact.packageDir, t.path)))
        throw new Error(`Missing binaryTarget: ${t.name}`);
    }
    const product = dump.products.find((p) => p.targets.includes(PACKAGE_NAME))?.name;
    if (!product) throw new Error(`No product exposes ${PACKAGE_NAME}`);
    const probe = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-spm-"));
    try {
      NodeFS.mkdirSync(NodePath.join(probe, "Sources/P"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(probe, "Package.swift"),
        `// swift-tools-version: 6.0\nimport PackageDescription\nlet package = Package(name: "P", platforms: [.iOS(.v18)], dependencies: [.package(path: ${JSON.stringify(NodeFS.realpathSync(artifact.packageDir))})], targets: [.target(name: "P", dependencies: [.product(name: ${JSON.stringify(product)}, package: ${JSON.stringify(NodePath.basename(artifact.packageDir))})])])\n`,
      );
      const src = NodePath.join(probe, "Sources/P/P.swift");
      NodeFS.writeFileSync(src, `import ${PACKAGE_NAME}\n`);
      exec("swift", ["package", "resolve", "--package-path", probe]);
      for (const [sdk, triple] of [
        ["iphoneos", "arm64-apple-ios18.0"],
        ["iphonesimulator", "arm64-apple-ios18.0-simulator"],
      ]) {
        const sdkPath = exec("xcrun", ["--sdk", sdk, "--show-sdk-path"]);
        const fFlags = frameworks.flatMap((f) => [
          "-F",
          NodePath.join(xcfRoot, `${f.name}.xcframework`, f.slices[sdk].id),
        ]);
        exec("xcrun", ["swiftc", "-typecheck", "-sdk", sdkPath, "-target", triple, ...fFlags, src]);
      }
      swiftPackage = { name: dump.name, product, binaryTargets: targets.length, ok: true };
    } finally {
      NodeFS.rmSync(probe, { recursive: true, force: true });
    }
  }
  const podLock = NodePath.join(workspaceRoot, "apps/mobile/ios/Podfile.lock");
  const podLockSha256 = NodeFS.existsSync(podLock) ? sha256(podLock) : null;
  return {
    receipt,
    receiptSha256,
    bundlePaths: artifact.bundles,
    bundles,
    frameworks,
    privacyCount,
    dsymFiles,
    dsymUnremapped,
    dsymUuidSlices,
    swiftPackage,
    podLockSha256,
  };
}

if (
  process.argv[1] &&
  NodePath.resolve(process.argv[1]) === NodeURL.fileURLToPath(import.meta.url)
) {
  const { values } = NodeUtil.parseArgs({
    options: {
      workspace: { type: "string", default: WORKSPACE_ROOT },
      out: { type: "string" },
      "expected-commit": { type: "string" },
      "simulator-arm64-only": { type: "boolean", default: false },
      "forbid-path": { type: "string", multiple: true, default: [] },
      "remapped-root": { type: "string", multiple: true, default: [] },
    },
  });
  if (!values.out) throw new Error("Pass --out <dir>.");
  const workspaceRoot = NodePath.resolve(values.workspace);
  const out = verifyOutput({
    workspaceRoot,
    outDir: NodePath.resolve(values.out),
    expectedCommit: values["expected-commit"] ?? null,
    simulatorArm64Only: values["simulator-arm64-only"],
    forbidPaths: values["forbid-path"],
    remappedRoots: values["remapped-root"],
  });
  const { receipt, bundlePaths, ...summary } = out;
  const notices = await verifyNotices(workspaceRoot, receipt.licenseManifestSha256, bundlePaths);
  console.log(
    JSON.stringify(
      {
        ok: true,
        commit: receipt.atumWorkCommit,
        xcode: receipt.xcode,
        sdkBuild: receipt.iphoneosSdkBuild,
        versions: receipt.versions,
        simulatorArchs: receipt.simulatorArchs,
        notices,
        ...summary,
      },
      null,
      2,
    ),
  );
}
