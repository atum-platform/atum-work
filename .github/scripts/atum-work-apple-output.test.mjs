import * as NodeAssert from "node:assert/strict";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeTest from "node:test";

import { verifyLinkedSources } from "../../scripts/atum-work/mobile/apple-provenance.mjs";
import {
  ARM64_SIMULATOR_XCCONFIG,
  composeSimulatorXcconfig,
  restoreHermesLinks,
} from "../../scripts/atum-work/mobile/build-apple.mjs";
import {
  verifyNotices,
  verifyOutput,
} from "../../scripts/atum-work/mobile/verify-apple-output.mjs";

const require = NodeModule.createRequire(import.meta.url);
const {
  loadGraftLicenseEntries,
  serializeLicenseManifest,
} = require("../../apps/mobile/src/atum/paymentHosts.cjs");
const sha256 = (s) => NodeCrypto.createHash("sha256").update(s).digest("hex");

function withTmp(fn) {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-apple-verify-"));
  return Promise.resolve()
    .then(() => fn(dir))
    .finally(() => NodeFS.rmSync(dir, { recursive: true, force: true }));
}

NodeTest.test("composeSimulatorXcconfig includes base xcconfig and fails if missing", () =>
  withTmp((dir) => {
    const base = NodePath.join(dir, "prefix.xcconfig");
    NodeFS.writeFileSync(base, "OTHER_CFLAGS = $(inherited) -ffile-prefix-map=/a=/src\n");
    NodeAssert.equal(composeSimulatorXcconfig(undefined), ARM64_SIMULATOR_XCCONFIG);
    NodeAssert.equal(
      composeSimulatorXcconfig(base),
      `#include "${NodeFS.realpathSync(base)}"\n${ARM64_SIMULATOR_XCCONFIG}`,
    );
    NodeAssert.throws(() => composeSimulatorXcconfig(NodePath.join(dir, "missing.xcconfig")));
  }),
);

NodeTest.test("verifyNotices preserves notice texts and suppresses payment-host sourceUrls", () =>
  withTmp(async (ws) => {
    const up = NodePath.join(ws, "apps/mobile/.generated/third-party-licenses/index.js");
    const gr = NodePath.join(ws, "apps/mobile/.generated/atum/third-party-licenses/index.js");
    for (const rel of [
      "apps/mobile/src/atum/paymentHosts.cjs",
      "scripts/lib/third-party-licenses.ts",
    ]) {
      const dst = NodePath.join(ws, rel);
      NodeFS.mkdirSync(NodePath.dirname(dst), { recursive: true });
      NodeFS.copyFileSync(new URL(`../../${rel}`, import.meta.url), dst);
    }
    for (const p of [up, gr, NodePath.join(ws, "apps/server/src/device/deviceToolVersions.json")]) {
      NodeFS.mkdirSync(NodePath.dirname(p), { recursive: true });
    }
    NodeFS.writeFileSync(
      NodePath.join(ws, "apps/server/src/device/deviceToolVersions.json"),
      "{}\n",
    );
    NodeFS.writeFileSync(NodePath.join(ws, "EXTRA-LICENSE"), "MIT Extra\nCopyright © Test\n");
    const graftConfig = NodePath.join(ws, "third-party-licenses.mobile-graft.config.json");
    NodeFS.writeFileSync(
      graftConfig,
      '{"customNotices":[{"bundles":["mobile"],"license":"MIT","name":"Extra","noticeFile":"EXTRA-LICENSE"}]}\n',
    );
    const manifest = {
      schemaVersion: 1,
      entries: [
        {
          bundles: ["mobile"],
          kind: "package",
          license: "MIT",
          name: "@stripe/stripe-js",
          noticeText: "MIT Stripe",
          sourceUrl: "https://stripe.com/docs",
          version: "5.6.0",
        },
        {
          bundles: ["mobile"],
          kind: "package",
          license: "MIT",
          name: "react",
          noticeText: "MIT Meta",
          sourceUrl: "https://react.dev",
          version: "19.3.0",
        },
      ],
    };
    for (const name of ["libghostty-vt", "RaTeX", "KaTeX mathematical fonts"]) {
      const noticeText = name.startsWith("KaTeX")
        ? "KaTeX — fonts\nLicense"
        : name + " native notice";
      manifest.entries.push({ ...manifest.entries[1], name, noticeText });
    }
    const extraEntries = await loadGraftLicenseEntries(ws);
    const graftJson = serializeLicenseManifest({
      ...manifest,
      entries: [...manifest.entries, ...extraEntries],
    });
    NodeFS.writeFileSync(up, `module.exports = ${JSON.stringify(manifest)};\n`);
    NodeFS.writeFileSync(gr, `module.exports = ${graftJson};\n`);
    const decoder = { decodeThirdPartyLicenseManifest: (v) => v };
    const bundles = {
      iphoneos: NodePath.join(ws, "device.jsbundle"),
      iphonesimulator: NodePath.join(ws, "simulator.jsbundle"),
    };
    NodeFS.writeFileSync(bundles.iphoneos, graftJson);
    NodeFS.writeFileSync(bundles.iphonesimulator, graftJson, "utf16le");
    const verify = (digest = null) => verifyNotices(ws, digest, bundles, decoder);
    const digest = sha256(NodeFS.readFileSync(gr));
    const res = await verify(digest);
    NodeAssert.deepEqual(
      [res.entries, res.upstreamEntries, res.addedEntries, res.suppressedUrls],
      [6, 5, 1, 1],
    );

    for (const [platform, file] of Object.entries(bundles)) {
      const original = NodeFS.readFileSync(file);
      NodeFS.writeFileSync(file, serializeLicenseManifest(manifest));
      const missing = new RegExp(`Missing graft notice in ${platform}`);
      await NodeAssert.rejects(() => verify(digest), missing);
      NodeFS.writeFileSync(file, graftJson.replace("RaTeX native notice", "other"));
      await NodeAssert.rejects(() => verify(digest), /Missing graft notice.*RaTeX/);
      NodeFS.writeFileSync(file, graftJson.replace("—", "\\u2014"));
      await verify(digest);
      NodeFS.writeFileSync(file, graftJson.replace("—", "\\u2013"));
      await NodeAssert.rejects(() => verify(digest), /Missing graft notice.*KaTeX/);
      NodeFS.writeFileSync(file, original);
    }

    const mutated = JSON.parse(graftJson);
    mutated.entries[1].noticeText = "altered";
    NodeFS.writeFileSync(gr, `module.exports = ${JSON.stringify(mutated)};\n`);
    await NodeAssert.rejects(() => verify(), /Notice text/);

    NodeFS.writeFileSync(gr, `module.exports = ${serializeLicenseManifest(manifest)};\n`);
    await NodeAssert.rejects(() => verify(), /entry count mismatch/);

    NodeFS.unlinkSync(graftConfig);
    await NodeAssert.rejects(() => verify(), /ENOENT/);
  }),
);

NodeTest.test("verifyOutput checks receipt, slices, privacy, and UTF-8/UTF-16LE path leaks", () =>
  withTmp((root) => {
    const out = NodePath.join(root, "out");
    const pkg = NodePath.join(out, "artifacts-release/AtumWorkMobile");
    const xcf = NodePath.join(pkg, "xcframeworks");
    const manifest = '{"keychainKeys":["k"]}';
    NodeFS.mkdirSync(out, { recursive: true });
    NodeFS.writeFileSync(NodePath.join(out, "storageManifest.json"), manifest);
    const plists = new Map();
    for (const [name, simArchs] of [
      ["AtumWorkMobile", ["arm64"]],
      ["hermesvm", ["arm64", "x86_64"]],
    ]) {
      const fRoot = NodePath.join(xcf, `${name}.xcframework`);
      const simId = simArchs.length > 1 ? "ios-arm64_x86_64-simulator" : "ios-arm64-simulator";
      plists.set(NodePath.join(fRoot, "Info.plist"), {
        AvailableLibraries: [
          {
            LibraryIdentifier: "ios-arm64",
            LibraryPath: `${name}.framework`,
            SupportedArchitectures: ["arm64"],
            SupportedPlatform: "ios",
          },
          {
            LibraryIdentifier: simId,
            LibraryPath: `${name}.framework`,
            SupportedArchitectures: simArchs,
            SupportedPlatform: "ios",
            SupportedPlatformVariant: "simulator",
          },
        ],
      });
      for (const s of ["ios-arm64", simId]) {
        const b = NodePath.join(fRoot, s, `${name}.framework`);
        NodeFS.mkdirSync(b, { recursive: true });
        NodeFS.writeFileSync(NodePath.join(b, name), `bin-${name}-${s}`);
        if (name === "AtumWorkMobile") {
          NodeFS.writeFileSync(NodePath.join(b, "main.jsbundle"), "ok");
          NodeFS.writeFileSync(NodePath.join(b, "storageManifest.json"), manifest);
          const priv = NodePath.join(b, "PrivacyInfo.xcprivacy");
          NodeFS.writeFileSync(priv, "plist");
          plists.set(priv, { NSPrivacyTracking: false });
        }
      }
      NodeFS.writeFileSync(NodePath.join(fRoot, "Info.plist"), "plist");
    }
    NodeFS.writeFileSync(
      NodePath.join(pkg, "Package.swift"),
      "xcframeworks/AtumWorkMobile.xcframework xcframeworks/hermesvm.xcframework\n",
    );
    for (const l of ["preflight", "iphoneos", "iphonesimulator"]) {
      NodeFS.writeFileSync(
        NodePath.join(out, `module-graph.${l}.json`),
        '{"ok":true,"forbidden":[],"contentHits":[]}',
      );
    }
    const receipt = JSON.stringify({
      schema: "atum-work-mobile-build-receipt/1",
      atumWorkCommit: "a89d40412a0c5bba21c500be380db2475b6d03a0",
      versions: { expoBrownfield: "58.0.20", hermes: "0.88.1" },
      simulatorArchs: ["arm64"],
      t3StorageManifest: { sha256: sha256(manifest) },
      jsBundleSha256: ["ios-arm64", "ios-arm64-simulator"].map((slice) => ({
        path: NodePath.relative(
          out,
          NodePath.join(
            xcf,
            "AtumWorkMobile.xcframework",
            slice,
            "AtumWorkMobile.framework",
            "main.jsbundle",
          ),
        ),
        sha256: sha256("ok"),
      })),
      xcode: "Xcode 26",
      iphoneosSdkBuild: "23A",
      licenseManifestSha256: "abc",
    });
    NodeFS.writeFileSync(NodePath.join(out, "receipt.json"), receipt);
    NodeFS.writeFileSync(
      NodePath.join(out, "receipt.json.sha256"),
      `${sha256(receipt)}  receipt.json\n`,
    );

    const opts = {
      workspaceRoot: root,
      outDir: out,
      expectedCommit: "a89d40412a0c5bba21c500be380db2475b6d03a0",
      simulatorArm64Only: true,
      forbidPaths: ["/Users/private"],
      remappedRoots: ["/private/tmp/neutral"],
      smokeSwift: false,
      tools: {
        readPlist: (p) => plists.get(p),
        lintPlist: () => {},
        readArchs: (p) => (p.includes("x86_64") ? ["arm64", "x86_64"] : ["arm64"]),
      },
    };
    NodeAssert.equal(verifyOutput(opts).privacyCount, 2);
    const link = NodePath.join(xcf, "hermesvm.xcframework/link");
    for (const target of [pkg, "../AtumWorkMobile.xcframework"]) {
      NodeFS.symlinkSync(target, link);
      NodeAssert.throws(() => verifyOutput(opts), /Invalid link/);
      NodeFS.unlinkSync(link);
    }

    const bin = NodePath.join(
      xcf,
      "AtumWorkMobile.xcframework/ios-arm64/AtumWorkMobile.framework/AtumWorkMobile",
    );
    const bundle = NodePath.join(NodePath.dirname(bin), "main.jsbundle");
    NodeFS.writeFileSync(bundle, "stale");
    NodeAssert.throws(() => verifyOutput(opts), /Bundle receipt mismatch/);
    NodeFS.writeFileSync(bundle, "ok");
    NodeFS.writeFileSync(bin, Buffer.from("/Users/private/a.mm", "utf16le"));
    NodeAssert.throws(() => verifyOutput(opts), /Forbidden path/);

    NodeFS.writeFileSync(bin, Buffer.from("/tmp/neutral/source.swift", "utf16le"));
    NodeAssert.throws(() => verifyOutput(opts), /Unremapped build root/);
    NodeFS.writeFileSync(bin, Buffer.from("/private/tmp/neutral/a.mm", "utf8"));
    NodeAssert.throws(() => verifyOutput(opts), /Unremapped build root/);
  }),
);

NodeTest.test(
  "linked Rust locations must match one complete input string inside __TEXT,__cstring",
  () => {
    const path = "/Users/runner/.cargo/registry/src/example/src/lib.rs";
    const strings = new Set([path + "\0"]);
    const verify = (data, offset = 1, size = data.length - offset) =>
      verifyLinkedSources(
        Buffer.from(data),
        `Section\n  sectname __cstring\n   segname __TEXT\n      addr 0x200\n      size 0x${size.toString(16)}\n    offset ${offset}\n`,
        strings,
      );
    const valid = "!" + path + "\0";
    NodeAssert.equal(verify(valid), 1);
    for (const bytes of [
      valid + path + "\0",
      valid + "/Users/runner/local\0",
      "!more" + path + "\0",
      "!" + path + "X\0",
      "!" + path,
      valid.replace(".rs", ".js"),
    ]) {
      NodeAssert.throws(() => verify(bytes), /Unrecognized/);
    }
    NodeAssert.throws(() => verify(valid, 2), /Unrecognized/);
    NodeAssert.throws(() => verify(valid, 1, valid.length - 2), /Unrecognized/);
    NodeAssert.throws(() => verify(valid, 1, 999), /bounds/);
  },
);

NodeTest.test("the CocoaPods copy can be removed after packaging Hermes links", () =>
  withTmp((project) => {
    const rel = "hermesvm.xcframework/ios-arm64_x86_64-maccatalyst/hermesvm.framework";
    const src = NodePath.join(
      project,
      "ios/Pods/hermes-engine/destroot/Library/Frameworks/universal",
      rel,
    );
    const dest = NodePath.join(project, "xcframeworks", rel);
    NodeFS.mkdirSync(NodePath.join(src, "Versions/1/Resources"), { recursive: true });
    NodeFS.writeFileSync(NodePath.join(src, "Versions/1/hermesvm"), "library");
    NodeFS.symlinkSync("1", NodePath.join(src, "Versions/Current"));
    NodeFS.symlinkSync("Versions/Current/Resources", NodePath.join(src, "Resources"));
    NodeFS.symlinkSync("Versions/Current/hermesvm", NodePath.join(src, "hermesvm"));
    NodeFS.cpSync(src, dest, { recursive: true });
    restoreHermesLinks(project, project);
    NodeFS.rmSync(src, { recursive: true });
    NodeAssert.equal(NodeFS.readFileSync(NodePath.join(dest, "hermesvm"), "utf8"), "library");
    NodeAssert.ok(NodeFS.statSync(NodePath.join(dest, "Resources")).isDirectory());
  }),
);
