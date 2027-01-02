import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeURL from "node:url";

import { afterAll, describe, expect, it } from "vite-plus/test";

interface GraphModule {
  readonly path: string;
  readonly source?: string;
}
interface GraphResult {
  readonly ok: boolean;
  readonly moduleCount: number;
  readonly forbidden: ReadonlyArray<{ module: string; rule: string }>;
  readonly contentHits: ReadonlyArray<{ module: string; rule: string }>;
  readonly missingRequired: ReadonlyArray<string>;
  readonly aliasTargets: {
    readonly targetCount: number;
    readonly missingTargets: ReadonlyArray<string>;
    readonly missingUpstream: ReadonlyArray<unknown>;
  };
}
interface VerifyModule {
  readonly verifyArtifact: (file: string, bundle: boolean) => void;
  readonly DEFAULT_PROJECT_ROOT: string;
  readonly DEFAULT_WORKSPACE_ROOT: string;
  readonly verifyModuleGraph: (options: {
    modules: ReadonlyArray<GraphModule>;
    readSource?: (file: string) => string;
  }) => GraphResult;
  readonly checkAliasTargets: () => GraphResult["aliasTargets"];
  readonly loadModulesFromSourceMap: (mapFile: string, serverRoot?: string) => GraphModule[];
}

const projectRoot = NodePath.resolve(NodePath.dirname(new URL(import.meta.url).pathname), "../..");
const scriptUrl = NodeURL.pathToFileURL(
  NodePath.join(projectRoot, "../../scripts/atum-work/mobile/verify-module-graph.mjs"),
).href;
const verify = (await import(scriptUrl)) as VerifyModule;

const at = (file: string) => NodePath.join(projectRoot, file);
const baseline: GraphModule[] = [
  { path: at("index.atum.ts"), source: "registerRootComponent(AtumGraftRoot);" },
  { path: at("src/atum/openExternalUrl.ts"), source: "opener.send(message);" },
  {
    path: at(".generated/atum/third-party-licenses/index.js"),
    source: 'module.exports = {"schemaVersion":1,"entries":[]};\n',
  },
  {
    path: at("src/features/threads/ThreadScreen.tsx"),
    source: "export function ThreadScreen() {}",
  },
  {
    path: at("node_modules/mock-audio/build/index.js"),
    source: "export async function setAudioModeAsync(mode) { return setAudioModeAsync(mode); }",
  },
];
const run = (modules: GraphModule[]) => verify.verifyModuleGraph({ modules, readSource: () => "" });

const scratch = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-graph-"));
afterAll(() => NodeFS.rmSync(scratch, { recursive: true, force: true }));

describe("verify-module-graph", () => {
  it("scans the embedded bytes including split and UTF-16 strings without a baseline", () => {
    const file = NodePath.join(scratch, "main.jsbundle");
    for (const marker of ["uppgift", "checkout.stripe.com", "T3VoiceTranscription"]) {
      NodeFS.writeFileSync(
        file,
        Buffer.concat([Buffer.alloc(1024 * 1024 - 7), Buffer.from(marker, "utf16le")]),
      );
      expect(() => verify.verifyArtifact(file, true)).toThrow("Forbidden");
    }
    NodeFS.writeFileSync(file, "main");
    expect(() => verify.verifyArtifact(file, true)).not.toThrow();
  });

  it("defaults to this workspace", () => {
    expect(verify.DEFAULT_PROJECT_ROOT).toBe(projectRoot);
  });

  it("finds every alias target and aliased upstream module on disk", () => {
    const result = verify.checkAliasTargets();
    expect(result.missingTargets).toEqual([]);
    expect(result.missingUpstream).toEqual([]);
    expect(result.targetCount).toBeGreaterThan(20);
  });

  it("passes a clean graph; dependency-internal audio calls are not app call sites", () => {
    const result = run(baseline);
    expect(result).toMatchObject({ ok: true, forbidden: [], contentHits: [], missingRequired: [] });
  });

  it.each([
    ["node_modules/@clerk/expo/dist/index.js", "package @clerk/expo"],
    ["node_modules/@clerk/shared/dist/index.js", "package @clerk/shared"],
    [
      "node_modules/.pnpm/expo-updates@1.0.0/node_modules/expo-updates/build/index.js",
      "package expo-updates",
    ],
    ["node_modules/expo-notifications/build/index.js", "package expo-notifications"],
    ["src/lib/appLinking.ts", "real lib/appLinking (aliased)"],
    ["src/lib/openExternalUrl.ts", "real lib/openExternalUrl (aliased)"],
    ["src/lib/audioSession.ios.ts", "real lib/audioSession (aliased)"],
    [
      "src/features/connection/WelcomeRouteScreen.tsx",
      "real features/connection/WelcomeRouteScreen (aliased)",
    ],
    ["src/features/voice-input/voiceGrantStorage.ts", "real features/voice-input/*"],
    ["modules/t3-preview-tunnel/src/index.ts", "real ../modules/t3-preview-tunnel/*"],
    ["src/i18n/translations/vi.json", "non-English catalog"],
  ])("fails on %s", (file, rule) => {
    const result = run([...baseline, { path: at(file), source: "" }]);
    expect(result.ok).toBe(false);
    expect(result.forbidden.map((hit) => hit.rule)).toContain(rule);
  });

  it("requires wrappers whenever their native packages are reachable", () => {
    expect(
      run([...baseline, { path: at("node_modules/expo-secure-store/build/index.js"), source: "" }])
        .ok,
    ).toBe(false);
  });

  it("keeps the wrapped real packages", () => {
    const result = run([
      ...baseline,
      { path: at("src/atum/stubs/incognitoWebView.tsx"), source: "" },
      { path: at("src/atum/stubs/scopedSecureStore.ts"), source: "" },
      { path: at("node_modules/react-native-webview/index.js"), source: "" },
      { path: at("node_modules/expo-secure-store/build/index.js"), source: "" },
      { path: at("src/i18n/translations/en.json"), source: "{}" },
    ]);
    expect(result.ok).toBe(true);
  });

  it.each([
    ["src/features/x.ts", "void Linking.openURL(url);", "Linking.openURL("],
    ["node_modules/some-lib/index.js", "RN.Linking.openURL(url)", "Linking.openURL("],
    [
      "src/features/y.ts",
      "await setAudioModeAsync({ playsInSilentMode: true });",
      "setAudioModeAsync(",
    ],
    ["src/features/z.ts", "await Audio.setIsAudioActiveAsync(true);", "setIsAudioActiveAsync("],
  ])("fails on a forbidden call site in %s", (file, source, rule) => {
    const result = run([...baseline, { path: at(file), source }]);
    expect(result.ok).toBe(false);
    expect(result.contentHits).toEqual([{ module: `apps/mobile/${file}`, rule }]);
  });

  it.each([
    "NativeModules.LinkingManager.openURL(url)",
    "TurboModuleRegistry.get('LinkingManager').openURL(url)",
    "const {openURL} = LinkingIOS",
    "Linking?.openURL?.(url)",
    "requireNativeModule('T3VoiceTranscription')",
    "T3PreviewTunnel",
    "CMMotionActivityManager",
    "CMPedometer",
    "checkout.stripe.com",
  ])("rejects bypass %s", (source) => {
    expect(run([...baseline, { path: at("src/lazy.ts"), source }]).ok).toBe(false);
  });

  it("allows only the reviewed dependency fallback for Linking.openURL(", () => {
    const result = run([
      ...baseline,
      { path: at("src/atum/stubs/incognitoWebView.tsx"), source: "" },
      {
        path: at(
          "../../node_modules/.pnpm/react-native-webview@14.0.1/node_modules/react-native-webview/src/WebViewShared.tsx",
        ),
        source: "return Linking.openURL(url);",
      },
    ]);
    expect(result).toMatchObject({ ok: true, contentHits: [] });
  });

  it("fails when the graft entry or the link replacement is missing", () => {
    const result = run(baseline.slice(1));
    expect(result.ok).toBe(false);
    expect(result.missingRequired).toEqual(["apps/mobile/index.atum.ts"]);
  });

  it("requires the graft third-party license manifest and rejects the upstream one", () => {
    const graftPath = at(".generated/atum/third-party-licenses/index.js");
    const upstreamModule = {
      path: at(".generated/third-party-licenses/index.js"),
      source: 'module.exports = {"schemaVersion":1,"entries":[]};\n',
    };
    const withoutGraft = baseline.filter((entry) => entry.path !== graftPath);

    const missing = run(withoutGraft);
    expect(missing.ok).toBe(false);
    expect(missing.missingRequired).toEqual([
      "apps/mobile/.generated/atum/third-party-licenses/index.js",
    ]);

    const replaced = run([...withoutGraft, upstreamModule]);
    expect(replaced.ok).toBe(false);
    expect(replaced.missingRequired).toEqual([
      "apps/mobile/.generated/atum/third-party-licenses/index.js",
    ]);
    expect(replaced.forbidden).toContainEqual({
      module: "apps/mobile/.generated/third-party-licenses/index.js",
      rule: "real ../.generated/third-party-licenses/*",
    });

    const alongside = run([...baseline, upstreamModule]);
    expect(alongside.ok).toBe(false);
    expect(alongside.missingRequired).toEqual([]);
    expect(alongside.forbidden).toContainEqual({
      module: "apps/mobile/.generated/third-party-licenses/index.js",
      rule: "real ../.generated/third-party-licenses/*",
    });
  });

  it("reads Metro source maps, plain and sectioned, and skips virtual modules", () => {
    const workspaceRoot = verify.DEFAULT_WORKSPACE_ROOT;
    const plain = NodePath.join(scratch, "plain.map");
    NodeFS.writeFileSync(
      plain,
      JSON.stringify({
        version: 3,
        // Expo writes server-root-relative sources with a leading slash.
        sources: [
          "__prelude__",
          "/apps/mobile/index.atum.ts",
          at("src/atum/openExternalUrl.ts"),
          "rel/x.js",
        ],
        sourcesContent: [null, "entry", null, null],
      }),
    );
    expect(verify.loadModulesFromSourceMap(plain, workspaceRoot)).toEqual([
      { path: at("index.atum.ts"), source: "entry" },
      { path: at("src/atum/openExternalUrl.ts"), source: undefined },
      { path: NodePath.join(scratch, "rel/x.js"), source: undefined },
    ]);
    const sectioned = NodePath.join(scratch, "sectioned.map");
    NodeFS.writeFileSync(
      sectioned,
      JSON.stringify({
        version: 3,
        sections: [
          { offset: { line: 0, column: 0 }, map: { sources: ["/node_modules/a/index.js"] } },
        ],
      }),
    );
    expect(verify.loadModulesFromSourceMap(sectioned, workspaceRoot)).toEqual([
      { path: NodePath.join(workspaceRoot, "node_modules/a/index.js"), source: undefined },
    ]);
  });
});
