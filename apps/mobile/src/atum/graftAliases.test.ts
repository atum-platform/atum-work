import * as NodeModule from "node:module";
import * as NodePath from "node:path";

import { describe, expect, it } from "vite-plus/test";

const require = NodeModule.createRequire(import.meta.url);
const aliases: {
  readonly ATUM_SOURCE_ALIASES: Readonly<Record<string, string>>;
  readonly ATUM_WRAPPED_SOURCES: Readonly<Record<string, string>>;
  readonly ATUM_ROUTE_ALIASES: Readonly<Record<string, string>>;
  readonly createAtumResolveRequest: (options: {
    projectRoot: string;
    upstreamResolveRequest?: ResolveRequest | null;
  }) => ResolveRequest;
  readonly listAtumAliasTargets: (projectRoot: string) => {
    readonly targets: readonly string[];
    readonly aliasedSources: ReadonlyArray<{ readonly key: string; readonly tier: number }>;
  };
  readonly sourceKeyOf: (srcRoot: string, file: string) => string | null;
} = require("./graftAliases.cjs");

type Resolution = { type: "sourceFile"; filePath: string } | { type: "empty" };
interface Context {
  readonly originModulePath: string;
  readonly resolveRequest: ResolveRequest;
}
type ResolveRequest = (context: Context, moduleName: string, platform: string | null) => Resolution;

const projectRoot = "/repo/apps/mobile";
const src = (file: string) => NodePath.join(projectRoot, "src", file);
const stub = (file: string) => NodePath.join(projectRoot, "src/atum", file);

/** Fake Metro: relative requests resolve beside the origin with `.ios.ts`, packages into node_modules. */
const fakeResolve: ResolveRequest = (context, moduleName) => {
  if (moduleName.startsWith(".")) {
    return {
      type: "sourceFile",
      filePath: `${NodePath.resolve(NodePath.dirname(context.originModulePath), moduleName)}.ios.ts`,
    };
  }
  if (moduleName === "empty") return { type: "empty" };
  return {
    type: "sourceFile",
    filePath: NodePath.join(projectRoot, "node_modules", moduleName, "index.js"),
  };
};

function resolveFrom(origin: string, moduleName: string, upstream: ResolveRequest | null = null) {
  const resolve = aliases.createAtumResolveRequest({
    projectRoot,
    upstreamResolveRequest: upstream,
  });
  return resolve({ originModulePath: origin, resolveRequest: fakeResolve }, moduleName, "ios");
}

describe("graft alias resolver", () => {
  const appFile = src("features/threads/ThreadScreen.tsx");

  it("answers stripped packages and their deep imports with stubs", () => {
    expect(resolveFrom(appFile, "@clerk/expo")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/clerk.tsx"),
    });
    expect(resolveFrom(appFile, "@clerk/expo/token-cache")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/clerk.tsx"),
    });
    expect(resolveFrom(appFile, "@clerk/shared")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/clerk.tsx"),
    });
    expect(resolveFrom(appFile, "expo-updates")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/expoUpdates.ts"),
    });
    expect(resolveFrom(appFile, "expo-notifications/build/x")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/expoNotifications.ts"),
    });
    // A package that merely shares a prefix is not stripped.
    expect(resolveFrom(appFile, "expo-updates-extra")).toEqual({
      type: "sourceFile",
      filePath: NodePath.join(projectRoot, "node_modules/expo-updates-extra/index.js"),
    });
  });

  it("wraps both deep and bare webview and secure-store specifiers", () => {
    expect(resolveFrom(appFile, "react-native-webview")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/incognitoWebView.tsx"),
    });
    expect(resolveFrom(appFile, "expo-secure-store")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/scopedSecureStore.ts"),
    });
    expect(resolveFrom(appFile, "react-native-webview/lib/WebViewTypes")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/incognitoWebView.tsx"),
    });
  });

  it("lets stubs reach the real modules they wrap", () => {
    expect(resolveFrom(stub("stubs/scopedSecureStore.ts"), "expo-secure-store")).toEqual({
      type: "sourceFile",
      filePath: NodePath.join(projectRoot, "node_modules/expo-secure-store/index.js"),
    });
    expect(resolveFrom(stub("stubs/appLinking.ts"), "../../lib/appLinking")).toEqual({
      type: "sourceFile",
      filePath: NodePath.join(projectRoot, ".generated/atum/navigationHelpers.ts"),
    });
  });

  it("keeps host appearance writes out of the graft provider without aliasing its wrapper", () => {
    const provider = src("features/settings/appearance/AppearancePreferencesProvider.tsx");
    expect(resolveFrom(provider, "../../../lib/mobileThemeRuntime")).toEqual({
      type: "sourceFile",
      filePath: stub("ui/mobileThemeRuntime.ts"),
    });
    expect(resolveFrom(stub("ui/mobileThemeRuntime.ts"), "../../lib/mobileThemeRuntime")).toEqual({
      type: "sourceFile",
      filePath: src("lib/mobileThemeRuntime.ios.ts"),
    });
  });

  it("maps aliased sources after resolution, whatever the platform extension", () => {
    expect(resolveFrom(appFile, "../../lib/openExternalUrl")).toEqual({
      type: "sourceFile",
      filePath: stub("openExternalUrl.ts"),
    });
    expect(resolveFrom(appFile, "../../lib/audioSession")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/audioSession.ts"),
    });
    expect(resolveFrom(appFile, "../connection/WelcomeRouteScreen")).toEqual({
      type: "sourceFile",
      filePath: stub("routes/AtumMacsRoute.tsx"),
    });
    expect(resolveFrom(appFile, "../../lib/mobileTheme")).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/mobileTheme.ts"),
    });
    for (const key of [
      "../layout/workspace/WorkspaceTabDock",
      "../settings/EnvironmentRoutesSection",
    ]) {
      expect(resolveFrom(appFile, key)).toEqual({
        type: "sourceFile",
        filePath: stub("stubs/emptyModule.ts"),
      });
    }
    // Not aliased: untouched.
    expect(resolveFrom(appFile, "./ThreadComposer")).toEqual({
      type: "sourceFile",
      filePath: src("features/threads/ThreadComposer.ios.ts"),
    });
  });

  it("answers a wrapped source with its wrapper, and only the wrapper with the real module", () => {
    const wrapped = Object.entries(aliases.ATUM_WRAPPED_SOURCES);
    expect(Object.keys(aliases.ATUM_WRAPPED_SOURCES)).toEqual([
      "native/V5StackHeader",
      "native/NativeColumnContent",
      "features/layout/workspace/WorkspaceNativeTabs",
      "features/layout/workspace/workspace-list-insets",
      "features/home/HomeScreen",
      "features/layout/WorkspaceEmptyDetail",
    ]);
    const presence = aliases.listAtumAliasTargets(projectRoot);
    for (const [key, target] of wrapped) {
      const request = (origin: string) =>
        NodePath.relative(NodePath.dirname(origin), src(key)).replace(/^(?!\.)/, "./");
      const real = { type: "sourceFile", filePath: src(`${key}.ios.ts`) };
      expect(resolveFrom(src("Stack.tsx"), request(src("Stack.tsx")))).toEqual({
        type: "sourceFile",
        filePath: stub(target),
      });
      expect(resolveFrom(stub(target), request(stub(target)))).toEqual(real);
      // Another overlay file, even another wrapper, gets no private access.
      expect(resolveFrom(stub("ui/rootCard.ts"), request(stub("ui/rootCard.ts")))).toEqual({
        type: "sourceFile",
        filePath: stub(target),
      });
      expect(presence.targets).toContain(stub(target));
      expect(presence.aliasedSources).toContainEqual({ key, target, tier: 1 });
    }
  });

  it("draws every icon from the Atum catalog, the two direct Tabler imports included", () => {
    expect(resolveFrom(appFile, "../../components/ui/AppSymbol")).toEqual({
      type: "sourceFile",
      filePath: stub("ui/AppSymbol.tsx"),
    });
    for (const icon of ["IconAlertTriangle", "IconGitCommit"])
      expect(resolveFrom(appFile, `@tabler/icons-react-native/${icon}`)).toEqual({
        type: "sourceFile",
        filePath: stub(`ui/tabler/${icon}.tsx`),
      });
  });

  it("empties every non-English catalog and keeps English", () => {
    const upstream: ResolveRequest = (_context, moduleName) => ({
      type: "sourceFile",
      filePath: src(`i18n/translations/${moduleName}.json`),
    });
    expect(resolveFrom(src("i18n/catalogs.ts"), "vi", upstream)).toEqual({
      type: "sourceFile",
      filePath: stub("stubs/emptyCatalog.json"),
    });
    expect(resolveFrom(src("i18n/catalogs.ts"), "en", upstream)).toEqual({
      type: "sourceFile",
      filePath: src("i18n/translations/en.json"),
    });
  });

  it("chains a custom upstream resolver and passes non-file resolutions through", () => {
    const seen: string[] = [];
    const upstream: ResolveRequest = (context, moduleName, platform) => {
      seen.push(moduleName);
      return fakeResolve(context, moduleName, platform);
    };
    expect(resolveFrom(appFile, "empty", upstream)).toEqual({ type: "empty" });
    expect(resolveFrom(appFile, "@clerk/expo", upstream).type).toBe("sourceFile");
    // Stripped packages never reach the upstream resolver (the real package may be uninstalled).
    expect(seen).toEqual(["empty"]);
  });

  it("derives source keys only inside src/", () => {
    expect(aliases.sourceKeyOf(src(""), src("lib/audioSession.ios.ts"))).toBe("lib/audioSession");
    expect(aliases.sourceKeyOf(src(""), src("i18n/locales.native.js"))).toBe("i18n/locales");
    expect(aliases.sourceKeyOf(src(""), NodePath.join(projectRoot, "index.ts"))).toBeNull();
  });

  it("keeps tier-1 and tier-2 keys disjoint", () => {
    const tier1 = Object.keys(aliases.ATUM_SOURCE_ALIASES);
    expect(Object.keys(aliases.ATUM_ROUTE_ALIASES).filter((key) => tier1.includes(key))).toEqual(
      [],
    );
    // A wrapped module stays in the bundle, so it must not also be listed as absent.
    const wrapped = Object.keys(aliases.ATUM_WRAPPED_SOURCES);
    expect(wrapped.filter((key) => tier1.includes(key))).toEqual([]);
  });
});
