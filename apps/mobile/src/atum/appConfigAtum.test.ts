import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { afterAll, describe, expect, it, vi } from "vite-plus/test";

import {
  ATUM_IOS_AUTOLINK_EXCLUDE,
  ATUM_REQUIRED_PLUGINS,
  ATUM_STRIPPED_PLUGINS,
  EXPO_BROWNFIELD_VERSION,
  pluginName,
  toAtumGraftConfig,
  toAtumGraftPackageJson,
} from "../../app.config.atum";

// Pin the inputs that change the plugin list; process env wins over any local .env file.
vi.stubEnv("APP_VARIANT", "production");
vi.stubEnv("T3CODE_IOS_PERSONAL_TEAM", "0");
afterAll(() => {
  vi.unstubAllEnvs();
});

const projectRoot = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../..");
const upstream = (await import("../../app.config.ts")).default;
const graft = toAtumGraftConfig(upstream);
const pkg = JSON.parse(NodeFS.readFileSync(NodePath.join(projectRoot, "package.json"), "utf8"));

function pluginOptions(name: string): Record<string, unknown> | undefined {
  const entry = graft.plugins?.find((candidate) => pluginName(candidate) === name);
  return Array.isArray(entry) ? (entry[1] as Record<string, unknown>) : undefined;
}

describe("staged graft Expo config", () => {
  it("strips the standalone-only plugins and keeps everything else", () => {
    const names = (graft.plugins ?? []).map(pluginName);
    for (const name of ATUM_STRIPPED_PLUGINS) expect(names).not.toContain(name);
    for (const name of ATUM_REQUIRED_PLUGINS) expect(names).toContain(name);
    const kept = (upstream.plugins ?? [])
      .map(pluginName)
      .filter((name) => !ATUM_STRIPPED_PLUGINS.includes(name));
    // The Podfile repair is order-independent (withAtumBrownfieldPodfile.test.ts); it is appended last.
    expect(names).toEqual([...kept, "expo-brownfield", "./src/atum/withAtumBrownfieldPodfile.cjs"]);
  });

  it("strips only plugins that upstream still declares (a stale name would hide a rename)", () => {
    const upstreamNames = (upstream.plugins ?? []).map(pluginName);
    // Not declared upstream (prebuild applies them from the installed package), stripped defensively
    // and excluded from autolinking.
    expect(ATUM_STRIPPED_PLUGINS.filter((name) => !upstreamNames.includes(name))).toEqual([
      "expo-dev-client",
      "expo-observe",
      "expo-updates",
      "expo-speech-recognition",
    ]);
  });

  it("drops standalone URL handlers, background modes and signing capabilities", () => {
    const config = toAtumGraftConfig({
      ...upstream,
      ios: {
        ...upstream.ios,
        infoPlist: {
          ...upstream.ios?.infoPlist,
          CFBundleURLTypes: [{ CFBundleURLSchemes: ["t3"] }],
        },
      },
    });
    expect(config.scheme).toBeUndefined();
    expect(config.ios?.entitlements).toBeUndefined();
    expect(config.ios?.infoPlist).not.toHaveProperty("CFBundleURLTypes");
    expect(config.ios?.infoPlist).not.toHaveProperty("UIBackgroundModes");
  });

  it("preserves the iOS 18 deployment target and the sensors motion opt-out", () => {
    const buildProperties = pluginOptions("expo-build-properties") as {
      ios?: { deploymentTarget?: string };
    };
    expect(buildProperties.ios?.deploymentTarget).toBe("18.0");
    expect(pluginOptions("expo-sensors")).toMatchObject({ motionPermission: false });
  });

  it("adds the brownfield target and disables downloaded code", () => {
    expect(pluginOptions("expo-brownfield")).toEqual({
      ios: { targetName: "AtumWorkMobile", bundleIdentifier: "com.atum.mobile.WorkMobile" },
    });
    expect(graft.updates).toEqual({ enabled: false });
    expect(graft.runtimeVersion).toBeUndefined();
    expect(graft.ios?.associatedDomains).toBeUndefined();
    for (const key of ["eas", "clerk", "relay", "observability"])
      expect(graft.extra).not.toHaveProperty(key);
    expect(Object.keys(graft.extra ?? {}).filter((key) => key.includes("CLERK"))).toEqual([]);
  });

  it("refuses an upstream config that lost a required plugin", () => {
    const broken = {
      ...upstream,
      plugins: (upstream.plugins ?? []).filter((entry) => pluginName(entry) !== "expo-sensors"),
    };
    expect(() => toAtumGraftConfig(broken)).toThrow("expo-sensors");
  });
});

describe("staged graft package.json", () => {
  it("pins expo-brownfield exactly", () => {
    expect(pkg.dependencies["expo-brownfield"]).toBe(EXPO_BROWNFIELD_VERSION);
    expect(() =>
      toAtumGraftPackageJson({
        ...pkg,
        dependencies: { ...pkg.dependencies, "expo-brownfield": "^58.0.20" },
      }),
    ).toThrow("exactly 58.0.20");
  });

  it("points at the graft entry and extends upstream's autolinking", () => {
    const staged = toAtumGraftPackageJson(pkg);
    expect(staged.main).toBe("index.atum.ts");
    const autolinking = staged.expo.autolinking;
    const upstreamExclude: string[] = pkg.expo.autolinking.ios.exclude;
    expect(upstreamExclude).toContain("react-native-pdf-jsi");
    expect(autolinking.ios.exclude).toEqual([
      ...upstreamExclude,
      ...ATUM_IOS_AUTOLINK_EXCLUDE.filter((name) => !upstreamExclude.includes(name)),
    ]);
    const upstreamBuildFromSource: string[] = pkg.expo.autolinking.buildFromSource;
    expect(autolinking.buildFromSource).toEqual(
      upstreamBuildFromSource.filter((name) => !ATUM_IOS_AUTOLINK_EXCLUDE.includes(name)),
    );
    // The input is left alone; build-apple.mjs restores the original bytes anyway.
    expect(pkg.main).not.toBe("index.atum.ts");
  });

  it("excludes only packages or local modules that exist", () => {
    // expo-dev-menu and expo-dev-launcher are dependencies of expo-dev-client, which autolinking follows.
    const fromDevClient = NodeModule.createRequire(
      NodePath.join(projectRoot, "node_modules/expo-dev-client/package.json"),
    );
    const installed = (name: string) => {
      try {
        fromDevClient.resolve(`${name}/package.json`);
        return true;
      } catch {
        return false;
      }
    };
    const missing = ATUM_IOS_AUTOLINK_EXCLUDE.filter(
      (name) =>
        !NodeFS.existsSync(NodePath.join(projectRoot, "node_modules", name)) &&
        !NodeFS.existsSync(NodePath.join(projectRoot, "modules", name)) &&
        !installed(name),
    );
    expect(missing).toEqual([]);
  });
});
