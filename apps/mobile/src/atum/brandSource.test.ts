import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

import { brandTitleOffset, CompactBrandTitle } from "./ui/CompactBrandTitle";

const require = NodeModule.createRequire(import.meta.url);
const brandSource = require("./brandSource.cjs") as {
  ATUM_BRAND_EXACT_ROOTS: readonly string[];
  ATUM_BRAND_SCAN_ROOTS: readonly string[];
  ATUM_MOBILE_BRAND_FILES: ReadonlyArray<{ file: string; from: string; to: string; count: number }>;
  BRAND_RULES_PATH: string;
  PROJECT_ROOT: string;
  isAtumBrandSource: (filename: string) => boolean;
  rebrandSource: (filename: string, source: string) => string;
};
const { ATUM_BRAND_SCAN_ROOTS, ATUM_MOBILE_BRAND_FILES, PROJECT_ROOT, rebrandSource } = brandSource;
const { isAtumBrandSource } = brandSource;
const graftAliases = require("./graftAliases.cjs") as {
  ATUM_SOURCE_ALIASES: Readonly<Record<string, string>>;
};

const SRC = NodePath.join(PROJECT_ROOT, "src");
const src = (file: string) => NodePath.join(SRC, file);

/** Legacy product text a user could read: T3's names, and "T3" before a word. */
const LEGACY_PRODUCT_TEXT = /\bT3\s+(?:Code|Connect|Chat|Server|team|Account|home)\b|\bT3 Code\b/;

function walk(directory: string): string[] {
  return NodeFS.readdirSync(directory, { withFileTypes: true }).flatMap((entry) => {
    const path = NodePath.join(directory, entry.name);
    if (entry.isDirectory()) return entry.name === "node_modules" ? [] : walk(path);
    return [path];
  });
}

const brandSources = ATUM_BRAND_SCAN_ROOTS.flatMap(walk).filter((file) => isAtumBrandSource(file));
const exactSources = brandSource.ATUM_BRAND_EXACT_ROOTS.flatMap(walk).filter(
  // Provider packages ship their server half only in the desktop server, never on the phone.
  (file) => /\.tsx?$/.test(file) && !/\.test\./.test(file) && !/[/\\]server[/\\]/.test(file),
);

/**
 * T3 names that stay in bundled packages on purpose: none is phone UI. Agent prompts and MCP tool
 * descriptions (agents read them), the `.t3` project file schema (an on-disk format), the relay
 * API's metadata, and Atum's own tool-name mapper.
 */
const RETAINED_PACKAGE_TEXT: Readonly<Record<string, number>> = {
  "packages/contracts/src/orchestrationV2.ts": 5,
  "packages/contracts/src/orchestratorMcp.ts": 1,
  "packages/contracts/src/t3ProjectFile.ts": 11,
  "packages/contracts/src/relay.ts": 5,
};

/** Product text in code, with `//` and block comments dropped (minified bundles carry none). */
function codeOf(source: string): string {
  return source.replace(/\/\*[\s\S]*?\*\//g, "").replace(/(^|[^:"'`\\])\/\/.*$/gm, "$1");
}

describe("Atum product copy rebrand", () => {
  it("applies Desktop Work's brand tokens, in Desktop's order", () => {
    const rules = JSON.parse(NodeFS.readFileSync(brandSource.BRAND_RULES_PATH, "utf8"));
    expect(rules.tokens.map((token: { from: string }) => token.from)).toEqual([
      "T3 Code",
      "T3 Connect",
      "T3 Chat",
      "T3 Server",
      "T3 thread",
      "T3 desktop",
      "T3 ",
    ]);
    const file = src("features/threads/Example.tsx");
    expect(
      rebrandSource(file, 'gt`Install ${{ product: "T3 Code" }}. Reports go to the T3 team.`'),
    ).toBe('gt`Install ${{ product: "Atum" }}. Reports go to the Atum team.`');
    expect(rebrandSource(file, 'msg("Sent by T3 Code")')).toBe('msg("Sent by Atum")');
    expect(rebrandSource(file, "<T>Sign in to T3 Connect</T>")).toBe("<T>Sign in to Connect</T>");
  });

  it("leaves code, tests, the overlay and other packages alone", () => {
    const text = 'const name = "T3 Code";';
    expect(rebrandSource(src("features/threads/ThreadFeed.test.tsx"), text)).toBe(text);
    expect(rebrandSource(src("atum/copy.ts"), text)).toBe(text);
    expect(rebrandSource(NodePath.join(PROJECT_ROOT, "app.config.ts"), text)).toBe(text);
    expect(rebrandSource(src("assets/data.json"), text)).toBe(text);
    // Identifiers and theme class names carry no space after "T3".
    const code = 'import { T3Wordmark } from "./T3Wordmark"; <Text className="font-t3-bold" />';
    expect(rebrandSource(src("components/Example.tsx"), code)).toBe(code);
  });

  it("leaves syntax, lookup keys, paths, native names and non-display data byte-identical", () => {
    const file = src("features/threads/Example.tsx");
    const source = [
      'import { T3 as localT3 } from "./T3 Code"; // T3 Code',
      "const T3 = localT3 + 1; /* T3 Code */",
      "const re = /T3 Code|T3 Connect/g;",
      "const body = `T3 Code ${T3}`;",
      'const headers = { "T3 Code": "T3 Connect", Authorization: "T3 token" };',
      'const url = "https://example.com/T3 Code"; const file = ".t3/T3 Code";',
      'const native = ["T3NativeControls", "T3HighlightsNative", "T3SourceText", "T3ReviewDiffNative", "T3TerminalNative", "T3NativeVideoPresentation"];',
      '<View key="T3 Code" testID="T3 Code" />;',
      'msg({context: "T3 Code"})`Hello ${{ name: server.get("T3 Code") }}`;',
    ].join("\n");
    expect(rebrandSource(file, source)).toBe(source);
    expect(rebrandSource(file, 'msg("T3 Code says \\"hello\\"")')).toBe(
      'msg("Atum says \\"hello\\"")',
    );
    const preview = NodePath.resolve(
      PROJECT_ROOT,
      "../../packages/client-runtime/src/threadRowPreviewThreads.ts",
    );
    const output = rebrandSource(preview, NodeFS.readFileSync(preview, "utf8"));
    expect(output.match(/https:\/\/github.com\/pingdotgg\/t3code\//g)).toHaveLength(2);
  });

  it("pins every mobile-only rewrite to its upstream occurrence count", () => {
    for (const rule of ATUM_MOBILE_BRAND_FILES) {
      const source = NodeFS.readFileSync(NodePath.join(PROJECT_ROOT, rule.file), "utf8");
      expect(source.split(rule.from).length - 1, rule.file).toBe(rule.count);
      expect(rebrandSource(NodePath.join(PROJECT_ROOT, rule.file), source)).not.toContain(
        rule.from,
      );
    }
  });

  it("scans the mobile app and the shared packages it bundles", () => {
    expect(brandSources.length).toBeGreaterThan(500);
    expect(brandSources).toContain(src("features/threads/ThreadFeed.tsx"));
    expect(brandSources).toContain(src("features/settings/OutdatedServerUpdateSection.tsx"));
  });

  it("allows legacy names only in comments and pinned paths, keys, prompts and metadata", () => {
    const retained = Object.fromEntries(
      brandSources.flatMap((file) => {
        const output = codeOf(rebrandSource(file, NodeFS.readFileSync(file, "utf8")));
        const lines = output.split("\n").filter((line) => LEGACY_PRODUCT_TEXT.test(line));
        return lines.length ? [[NodePath.relative(PROJECT_ROOT, file), lines.length]] : [];
      }),
    );
    expect(retained).toEqual({
      "src/features/threads/useFileChipShare.ts": 1,
      "src/state/mediaActions.ts": 1,
      "../../packages/shared/src/themeCss.ts": 2,
      "../../packages/shared/src/usageLimits.ts": 1,
      "../../packages/client-runtime/src/connection/layer.ts": 1,
      "../../packages/client-runtime/src/relay/managedRelay.ts": 18,
      "../../packages/client-runtime/src/state/peerPairingCode.ts": 1,
    });
  });

  it("rebrands contract messages a phone user can see, and keeps agent and schema text", () => {
    const workspace = NodePath.resolve(PROJECT_ROOT, "../..");
    const remaining = Object.fromEntries(
      exactSources
        .map((file) => {
          const code = codeOf(rebrandSource(file, NodeFS.readFileSync(file, "utf8")));
          return [
            NodePath.relative(workspace, file),
            (code.match(/T3 (?:Code|Connect|Chat)/g) ?? []).length,
          ];
        })
        .filter(([, count]) => count !== 0),
    );
    expect(remaining).toEqual(RETAINED_PACKAGE_TEXT);
    const contract = (file: string) => NodePath.join(workspace, "packages/contracts/src", file);
    const read = (file: string) =>
      rebrandSource(contract(file), NodeFS.readFileSync(contract(file), "utf8"));
    expect(read("browserImport.ts")).toContain("Give Atum Full Disk Access");
    expect(read("managedPolicy.ts")).toContain("manages Atum updates.");
    expect(read("pullRequest.ts")).toContain("No project in Atum is on");
    // Contracts never take the catch-all tokens.
    expect(read("orchestrationV2.ts")).toContain("[T3 Code: the agent in T3 thread");
  });

  it("rebrands the strings the owner can reach in Work", () => {
    const reachable = [
      ["features/threads/ThreadFeed.tsx", "Sent by Atum"],
      ["features/threads/ThreadQueueControl.tsx", "Sent by Atum"],
      ["features/threads/ThreadComposer.tsx", '?? "Atum"'],
      ["features/threads/McpAppWebView.tsx", 'PRODUCT_NAME = "Atum"'],
      ["features/settings/OutdatedServerUpdateSection.tsx", 'title="Atum"'],
      ["features/settings/SettingsEnvironmentDetailRouteScreen.tsx", 'title="Atum"'],
      ["features/settings/SettingsScheduledTasksRouteScreen.tsx", 'product: "Atum"'],
      ["features/layout/workspace/WorkspaceRootScreen.tsx", 'product: "Atum"'],
      ["lib/authClientMetadata.ts", 'label: "Atum Mobile"'],
    ] as const;
    for (const [file, expected] of reachable) {
      const source = NodeFS.readFileSync(src(file), "utf8");
      expect(rebrandSource(src(file), source), file).toContain(expected);
    }
  });
});

describe("Atum brand marks", () => {
  it("replaces T3's logo, wordmark and brand title modules", () => {
    expect(graftAliases.ATUM_SOURCE_ALIASES).toMatchObject({
      "components/T3Wordmark": "ui/T3Wordmark.tsx",
      "components/BrandMark": "ui/BrandMark.tsx",
      "components/CompactBrandTitle": "ui/CompactBrandTitle.tsx",
      "components/brandAssets": "ui/brandAssets.ts",
      "lib/mobileThemeVariables": "ui/mobileThemeVariables.ts",
    });
  });

  it("gives the Work root header no logo and no title", () => {
    expect(CompactBrandTitle()).toBeNull();
    expect(CompactBrandTitle({ accessibilityLabel: "T3 Code, Threads", fit: true })).toBeNull();
    expect(brandTitleOffset()).toBe(0);
    const title = codeOf(NodeFS.readFileSync(src("atum/ui/CompactBrandTitle.tsx"), "utf8"));
    expect(title).not.toMatch(/<|Eclipse|Work|\bimport\b/);
    // The name is gone from the overlay's constants too, so nothing can bring it back by accident.
    const brand = codeOf(NodeFS.readFileSync(src("atum/ui/brand.ts"), "utf8"));
    expect(brand).not.toMatch(/tabTitle|"Work"/);
  });

  it("draws the canonical Atum Eclipse and names Atum, never T3", () => {
    const ui = (file: string) => NodeFS.readFileSync(src(`atum/ui/${file}`), "utf8");
    const mark = ui("AtumEclipseMark.tsx");
    expect(mark).toContain('viewBox: "0 0 64 64"');
    expect(mark).toContain("disc: { cx: 32, cy: 32, r: 28.5 }");
    expect(mark).toContain("shadow: { cx: 29.5, cy: 34.5, r: 25.5 }");
    expect(mark).toContain("moon: { cx: 49.5, cy: 14.5, r: 4.8 }");
    expect(ui("brandAssets.ts")).toContain("export const T3_CODE_BRAND_MARK_SOURCE = null;");
    const brand = ui("brand.ts");
    expect(brand).toContain('productName: "Atum Work"');
    for (const file of [
      "AtumEclipseMark.tsx",
      "BrandMark.tsx",
      "CompactBrandTitle.tsx",
      "T3Wordmark.tsx",
      "brandAssets.ts",
      "brand.ts",
    ]) {
      // Comments may name what they replace; code and rendered strings may not.
      const source = ui(file)
        .replace(/\/\*[\s\S]*?\*\//g, "")
        .replace(/^\s*\/\/.*$/gm, "");
      expect(source, file).not.toMatch(/require\(|\.png|mobileBranding|resolveMobileStageLabel/);
      const strings = source.match(/"[^"\n]*"|`[^`\n]*`|>[^<>{}\n]+</g) ?? [];
      expect(
        strings.filter((value) => /\bT3\b|\bCode\b|Preview|Nightly|\bDev\b/.test(value)),
        file,
      ).toEqual([]);
    }
  });

  it("matches the eclipse in the Atum Mobile design export when present", () => {
    const eclipse = NodePath.join(
      process.env.ATUM_MOBILE_DESIGN_DIR ??
        NodePath.join(
          process.env.HOME ?? "",
          "Projects/atum-mobile-client-agent-screen/ios/Vendor/AtumDesign",
        ),
      "marks/eclipse.json",
    );
    if (!NodeFS.existsSync(eclipse)) return;
    const svg: string = JSON.parse(NodeFS.readFileSync(eclipse, "utf8")).svg;
    expect(svg).toContain('<circle cx="32" cy="32" r="28.5" fill="#EFEEEA" />');
    expect(svg).toContain('<circle cx="29.5" cy="34.5" r="25.5" fill="#141311" />');
    expect(svg).toContain('<circle cx="49.5" cy="14.5" r="4.8" fill="#EFEEEA" />');
  });
});

describe("Atum Metro Babel transformer", () => {
  it("rebrands before upstream's transformer and keys the cache on the rules", () => {
    const pointer = NodePath.join(PROJECT_ROOT, ".generated/atum/upstreamBabelTransformer.cjs");
    const calls: Array<{ filename: string; src: string }> = [];
    const fake = {
      transform: (args: { filename: string; src: string }) => {
        calls.push(args);
        return { ast: null };
      },
      getCacheKey: () => "upstream-key",
    };
    NodeFS.mkdirSync(NodePath.dirname(pointer), { recursive: true });
    const existed = NodeFS.existsSync(pointer);
    if (!existed) NodeFS.writeFileSync(pointer, "module.exports = {};\n");
    const resolved = require.resolve(pointer);
    const previous = require.cache[resolved];
    require.cache[resolved] = { exports: fake } as NodeJS.Module;
    try {
      const transformer = require("./brandTransformer.cjs") as {
        transform: (args: object) => unknown;
        getCacheKey: () => string;
      };
      transformer.transform({
        filename: "src/features/threads/ThreadFeed.tsx",
        src: 'm(msg("Sent by T3 Code"))',
        options: { projectRoot: PROJECT_ROOT },
      });
      expect(calls[0]?.src).toBe('m(msg("Sent by Atum"))');
      expect(calls[0]?.filename).toBe("src/features/threads/ThreadFeed.tsx");
      expect(transformer.getCacheKey()).toMatch(/^[\da-f]{64}$/);
      expect(transformer.getCacheKey()).not.toBe("upstream-key");
    } finally {
      if (previous) require.cache[resolved] = previous;
      else delete require.cache[resolved];
      if (!existed) NodeFS.rmSync(pointer);
    }
  });
});
