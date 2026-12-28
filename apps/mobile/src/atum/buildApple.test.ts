import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

interface StagingStep {
  readonly kind: "move" | "replace";
  readonly file: string;
}
interface BuildAppleModule {
  readonly inspectSwiftPackage: (dir: string) => { bundles: Record<string, string> };
  readonly PROJECT_ROOT: string;
  readonly stagingPlan: (projectRoot: string, stagedPackageJson: string) => StagingStep[];
  readonly stagedPackageJsonText: (projectRoot?: string) => Promise<string>;
  readonly applyStaging: (plan: StagingStep[], projectRoot: string) => void;
  readonly restoreStaging: (projectRoot: string) => boolean;
  readonly parseArgs: (argv: string[]) => {
    out: string | null;
    dryRun: boolean;
    restore: boolean;
    installFilter: boolean;
    simulatorArm64Only: boolean;
  };
  readonly ARM64_SIMULATOR_XCCONFIG: string;
}

const projectRoot = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../..");
const buildApple = (await import(
  NodeURL.pathToFileURL(
    NodePath.join(projectRoot, "../../scripts/atum-work/mobile/build-apple.mjs"),
  ).href
)) as BuildAppleModule;

const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-build-apple-"));
afterAll(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

describe("build-apple staging", () => {
  it("stages the graft package.json from the committed one", async () => {
    const staged = JSON.parse(await buildApple.stagedPackageJsonText(projectRoot));
    expect(staged.main).toBe("index.atum.ts");
    expect(staged.dependencies["expo-brownfield"]).toBe("58.0.20");
    expect(staged.expo.autolinking.ios.exclude).toContain("t3-preview-tunnel");
  });

  it("round-trips: every upstream byte is back after restore, and a second staging is refused until then", () => {
    const root = NodePath.join(scratch, "project");
    NodeFS.mkdirSync(root);
    const originals = {
      "app.config.ts": "export default { name: 'upstream' };\n",
      "metro.config.js": "module.exports = {};\n",
      "package.json": '{ "main": "index.ts" }\n',
    };
    for (const [file, contents] of Object.entries(originals))
      NodeFS.writeFileSync(NodePath.join(root, file), contents);

    const plan = buildApple.stagingPlan(root, '{ "main": "index.atum.ts" }\n');
    buildApple.applyStaging(plan, root);
    expect(NodeFS.readFileSync(NodePath.join(root, "app.config.ts"), "utf8")).toContain(
      "toAtumGraftConfig(upstream)",
    );
    expect(NodeFS.readFileSync(NodePath.join(root, "app.config.upstream.ts"), "utf8")).toBe(
      originals["app.config.ts"],
    );
    expect(NodeFS.readFileSync(NodePath.join(root, "metro.config.js"), "utf8")).toContain(
      "metro.config.atum.js",
    );
    expect(NodeFS.readFileSync(NodePath.join(root, "package.json"), "utf8")).toContain(
      "index.atum.ts",
    );
    expect(() => buildApple.applyStaging(plan, root)).toThrow("--restore");

    expect(buildApple.restoreStaging(root)).toBe(true);
    expect(NodeFS.readdirSync(root).sort()).toEqual(Object.keys(originals).sort());
    for (const [file, contents] of Object.entries(originals)) {
      expect(NodeFS.readFileSync(NodePath.join(root, file), "utf8")).toBe(contents);
    }
    expect(buildApple.restoreStaging(root)).toBe(false);
  });

  it("rolls back a partial staging failure and preserves pre-existing backups", () => {
    const root = NodePath.join(scratch, "partial");
    NodeFS.mkdirSync(root);
    const original = NodePath.join(root, "app.config.ts");
    const aside = NodePath.join(root, "app.config.upstream.ts");
    NodeFS.writeFileSync(original, "upstream");
    const plan = buildApple.stagingPlan(root, "{}");
    expect(() => buildApple.applyStaging(plan, root)).toThrow();
    expect(NodeFS.readdirSync(root)).toEqual(["app.config.ts"]);
    expect(NodeFS.readFileSync(original, "utf8")).toBe("upstream");
    NodeFS.writeFileSync(aside, "unrelated");
    expect(() => buildApple.applyStaging(plan, root)).toThrow("overwrite");
    expect(NodeFS.readFileSync(aside, "utf8")).toBe("unrelated");
  });

  it.each(["AtumWorkMobile", "AtumWorkMobile-release"])(
    "requires both real bundles in %s",
    (name) => {
      const root = NodePath.join(scratch, name);
      const pkg = NodePath.join(root, name);
      const frameworks = NodePath.join(pkg, "xcframeworks");
      NodeFS.mkdirSync(NodePath.join(frameworks, "hermesvm.xcframework"), { recursive: true });
      NodeFS.writeFileSync(
        NodePath.join(pkg, "Package.swift"),
        "xcframeworks/AtumWorkMobile.xcframework xcframeworks/hermesvm.xcframework",
      );
      for (const slice of ["ios-arm64", "ios-arm64_x86_64-simulator"]) {
        const target = NodePath.join(
          frameworks,
          "AtumWorkMobile.xcframework",
          slice,
          "AtumWorkMobile.framework",
        );
        NodeFS.mkdirSync(target, { recursive: true });
        expect(() => buildApple.inspectSwiftPackage(root)).toThrow();
        NodeFS.writeFileSync(NodePath.join(target, "main.jsbundle"), "payload");
      }
      expect(Object.keys(buildApple.inspectSwiftPackage(root).bundles).sort()).toEqual([
        "iphoneos",
        "iphonesimulator",
      ]);
    },
  );

  it("requires an output directory outside the repository", () => {
    expect(() => buildApple.parseArgs([])).toThrow("--out");
    expect(() => buildApple.parseArgs(["--out", NodePath.join(projectRoot, "artifacts")])).toThrow(
      "outside",
    );
    expect(buildApple.parseArgs(["--out", scratch, "--dry-run"])).toMatchObject({
      out: scratch,
      dryRun: true,
    });
    expect(buildApple.parseArgs(["--restore"])).toMatchObject({ restore: true });
  });

  it("keeps the low-disk options opt-in", () => {
    expect(buildApple.parseArgs(["--out", scratch])).toMatchObject({
      installFilter: false,
      simulatorArm64Only: false,
    });
    expect(
      buildApple.parseArgs(["--out", scratch, "--install-filter", "--simulator-arm64-only"]),
    ).toMatchObject({ installFilter: true, simulatorArm64Only: true });
    expect(buildApple.ARM64_SIMULATOR_XCCONFIG).toBe(
      "EXCLUDED_ARCHS[sdk=iphonesimulator*] = x86_64\n",
    );
    expect(() => buildApple.parseArgs(["--out", scratch, "--jobs", "2"])).toThrow("Unknown");
  });
});
