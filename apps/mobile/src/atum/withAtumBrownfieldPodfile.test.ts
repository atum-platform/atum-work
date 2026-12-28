// The Podfile repair runs against upstream's real UUID-cache plugin and expo-brownfield's real
// `addPrebuiltSettings`, in both plugin orders (plan Phase 0 cleanup; G0.1 build fix).
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const withAtumBrownfieldPodfile = require("./withAtumBrownfieldPodfile.cjs") as ((
  config: Record<string, unknown>,
) => ModConfig) & {
  applyAtumBrownfieldPodfile: (contents: string) => string;
  PREBUILT_BLOCK: string;
};
const withIosCocoaPodsUuidCache = require("../../plugins/withIosCocoaPodsUuidCache.cjs") as (
  config: Record<string, unknown>,
) => ModConfig;
const brownfieldRoot = NodePath.dirname(require.resolve("expo-brownfield/package.json"));
const { addPrebuiltSettings } = require(
  NodePath.join(brownfieldRoot, "plugin/build/ios/utils/podfile.js"),
) as { addPrebuiltSettings: (podfile: string) => string };

type Mod = (config: Record<string, unknown>) => Promise<Record<string, unknown>>;
interface ModConfig {
  readonly mods: { readonly ios: Readonly<Record<string, Mod>> };
}

const BASE_PODFILE = `platform :ios, '18.0'

target 'T3Code' do
  use_expo_modules!

  post_install do |installer|
    react_native_post_install(installer)
  end
end
`;

const scratch: string[] = [];
afterEach(() => {
  for (const dir of scratch.splice(0)) NodeFS.rmSync(dir, { recursive: true, force: true });
});

/** Runs upstream's dangerous mod for real against a scratch `ios/Podfile`. */
async function withUuidRepair(podfile: string): Promise<string> {
  const root = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-podfile-"));
  scratch.push(root);
  NodeFS.writeFileSync(NodePath.join(root, "Podfile"), podfile);
  const config = withIosCocoaPodsUuidCache({ name: "t", slug: "t" });
  await config.mods.ios.dangerous!({
    name: "t",
    slug: "t",
    modRequest: { platform: "ios", platformProjectRoot: root, projectRoot: root },
    modResults: {},
  });
  return NodeFS.readFileSync(NodePath.join(root, "Podfile"), "utf8");
}

/** Runs the Atum plugin through `withPodfile`, exactly as prebuild calls it. */
async function withAtumPlugin(contents: string): Promise<string> {
  const config = withAtumBrownfieldPodfile({ name: "t", slug: "t" });
  const result = await config.mods.ios.podfile!({
    name: "t",
    slug: "t",
    modRequest: { platform: "ios" },
    modResults: { contents },
  });
  return (result.modResults as { contents: string }).contents;
}

function postInstallBody(podfile: string): string {
  const start = podfile.indexOf("post_install do |installer|\n");
  return podfile.slice(start);
}

describe("withAtumBrownfieldPodfile", () => {
  it("reproduces the upstream defect it repairs (splice lands inside filter_map)", async () => {
    const spliced = addPrebuiltSettings(await withUuidRepair(BASE_PODFILE));
    expect(spliced).toContain(`\n\n${withAtumBrownfieldPodfile.PREBUILT_BLOCK}\n    end.max || -1`);
  });

  it("before expo-brownfield: inserts the block first and expo-brownfield skips", async () => {
    const repaired = await withUuidRepair(BASE_PODFILE);
    const ours = await withAtumPlugin(repaired);
    const final = addPrebuiltSettings(ours);
    expect(final).toBe(ours);
    expect(
      postInstallBody(final).startsWith(
        `post_install do |installer|\n${withAtumBrownfieldPodfile.PREBUILT_BLOCK}\n`,
      ),
    ).toBe(true);
    expect(final).toContain("      match && match[1].to_i(16)\n    end.max || -1");
  });

  it("after expo-brownfield: lifts the misplaced splice out of filter_map", async () => {
    const spliced = addPrebuiltSettings(await withUuidRepair(BASE_PODFILE));
    const final = await withAtumPlugin(spliced);
    expect(final).toContain("      match && match[1].to_i(16)\n    end.max || -1");
    expect(final.split("-no-verify-emitted-module-interface").length - 1).toBe(1);
    expect(
      postInstallBody(final).startsWith(
        `post_install do |installer|\n${withAtumBrownfieldPodfile.PREBUILT_BLOCK}\n`,
      ),
    ).toBe(true);
  });

  it("produces the same Podfile in either order and is idempotent", async () => {
    const repaired = await withUuidRepair(BASE_PODFILE);
    const before = addPrebuiltSettings(await withAtumPlugin(repaired));
    const after = await withAtumPlugin(addPrebuiltSettings(repaired));
    expect(after).toBe(before);
    expect(await withAtumPlugin(after)).toBe(after);
  });

  it("leaves a correctly placed upstream splice alone (no UUID repair present)", async () => {
    const spliced = addPrebuiltSettings(BASE_PODFILE);
    expect(withAtumBrownfieldPodfile.applyAtumBrownfieldPodfile(spliced)).toBe(spliced);
  });

  it("refuses a Podfile without post_install", () => {
    expect(() =>
      withAtumBrownfieldPodfile.applyAtumBrownfieldPodfile("target 'x' do\nend\n"),
    ).toThrow("post_install block not found");
  });
});
