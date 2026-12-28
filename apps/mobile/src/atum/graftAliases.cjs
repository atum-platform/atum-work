// Atum Work graft: the tier-1 (module) and tier-2 (route) alias table (plan §3.1, §3.4-3.6, §4.4).
//
// Installed by `metro.config.atum.js`, checked by `scripts/atum-work/mobile/verify-module-graph.mjs`
// and by `src/atum/graftAliases.test.ts`. Plain CommonJS so Metro, Node scripts and Vitest all load
// the same table. Upstream files are never edited: a request is answered with an Atum stub instead.
"use strict";

const path = require("node:path");

/** Stripped packages: the request and any deep import of it resolve to an inert stub. */
const ATUM_PACKAGE_ALIASES = Object.freeze({
  "@clerk/expo": "stubs/clerk.tsx",
  "@clerk/expo-native-components": "stubs/clerk.tsx",
  "expo-updates": "stubs/expoUpdates.ts",
  "expo-dev-client": "stubs/emptyModule.ts",
  "expo-dev-menu": "stubs/emptyModule.ts",
  "expo-dev-launcher": "stubs/emptyModule.ts",
  "expo-notifications": "stubs/expoNotifications.ts",
  "expo-splash-screen": "stubs/emptyModule.ts",
  "expo-linking": "stubs/appLinking.ts",
  "expo-audio": "stubs/voiceInput.tsx",
  "expo-speech-recognition": "stubs/emptyModule.ts",
  "expo-camera": "stubs/expoCamera.tsx",
  "expo-observe": "stubs/expoObserve.ts",
  "expo-quick-actions": "stubs/expoQuickActions.ts",
  "expo-widgets": "stubs/expoWidgets.ts",
  // The two Tabler glyphs iOS screens import directly; every other icon goes through `AppSymbol`.
  "@tabler/icons-react-native/IconAlertTriangle": "ui/tabler/IconAlertTriangle.tsx",
  "@tabler/icons-react-native/IconGitCommit": "ui/tabler/IconGitCommit.tsx",
});

/** Every package under these scopes is stripped (`@clerk/expo/token-cache`, …). */
const ATUM_PACKAGE_SCOPE_ALIASES = Object.freeze({
  "@clerk/": "stubs/clerk.tsx",
});

/**
 * Kept packages wrapped by Atum. Subpaths are also redirected. The wrapper itself
 * still reaches the real package (only the named wrapper can reach its bare package).
 */
const ATUM_WRAPPED_PACKAGES = Object.freeze({
  "expo-sharing": "stubs/sharing.ts",
  // §3.4: every graft WebView is incognito, uncached and without shared cookies.
  "react-native-webview": "stubs/incognitoWebView.tsx",
  // §3.4: every Keychain item lives under one dedicated service the native wiper deletes.
  "expo-secure-store": "stubs/scopedSecureStore.ts",
});

/** Tier 1: whole upstream modules (path under `src/`, no extension) replaced by inert stubs. */
const ATUM_SOURCE_ALIASES = Object.freeze({
  // Local preview tunnel (§3.1 row 1-2): no SOCKS proxy, no loopback page inside Atum.
  "features/browser/LocalPreviewRouteScreen": "stubs/localPreview.tsx",
  "features/browser/TunnelWebView": "stubs/localPreview.tsx",
  "features/browser/useOpenLocalPreview": "stubs/useOpenLocalPreview.ts",
  "state/previewTunnel": "stubs/localPreview.tsx",
  // Camera capture in the composer (§3.1 camera row).
  "features/threads/ComposerCamera": "stubs/composerCamera.ts",
  // Subscription usage (§3.1 usage row).
  "widgets/SubscriptionUsageCoordinator": "stubs/subscriptionUsage.ts",
  "widgets/useSubscriptionUsage": "stubs/subscriptionUsage.ts",
  // Voice input and dictation (§3.6): Atum owns the microphone and AVAudioSession.
  "features/voice-input/GlobalVoiceInputControl": "stubs/voiceInput.tsx",
  "features/voice-input/ComposerDictationControl": "stubs/voiceInput.tsx",
  "features/voice-input/useVoiceInputController": "stubs/voiceInput.tsx",
  "features/voice-input/voiceInputPresentation": "stubs/voiceInput.tsx",
  "features/voice-input/VoiceInputProvider": "stubs/voiceInput.tsx",
  "features/voice-input/usePlaybackAudioPlayer": "stubs/voiceInput.tsx",
  "native/voiceRecorder": "stubs/voiceInput.tsx",
  // Read-aloud (§3.6).
  "features/read-aloud/playback": "stubs/readAloud.tsx",
  "features/read-aloud/ReadAloudBar": "stubs/readAloud.tsx",
  "features/read-aloud/ReadAloudButton": "stubs/readAloud.tsx",
  "features/read-aloud/ReadAloudMarkdownText": "stubs/readAloud.tsx",
  "features/read-aloud/useReadAloudSettings": "stubs/readAloud.tsx",
  // Media playback and the shared audio session (§3.6 decision 7).
  "lib/videoThumbnails": "stubs/mediaPlaceholder.tsx",
  "lib/audioSession": "stubs/audioSession.ts",
  "lib/videoAudioSession": "stubs/audioSession.ts",
  "components/MediaVideoPlayer": "stubs/mediaPlaceholder.tsx",
  "features/files/AudioFilePreview": "stubs/mediaPlaceholder.tsx",
  // Not in the plan's list: presents native fullscreen AVKit video (T3NativeVideoPresentation).
  "components/ui/VideoPreviewModal": "stubs/mediaPlaceholder.tsx",
  // Standalone deep linking: the host never forwards URLs to React Native (§3.1).
  "lib/appLinking": "stubs/appLinking.ts",
  // External links go to the native Atum LinkPolicy (§4.2 "Links").
  "lib/openExternalUrl": "openExternalUrl.ts",
  // Development tooling (§4.2).
  "features/development/behavior-probe": "stubs/emptyModule.ts",
  // English only in Phase 1 (§3.5).
  "i18n/locales": "stubs/locales.ts",
  // Theme mode pinned to `system`: the host's appearance drives both apps (§3.5).
  "lib/mobileTheme": "stubs/mobileTheme.ts",
  // UI assimilation (REQ-T3-MOBILE-UI-ASSIMILATION-01): Atum's palette on every surface, whatever
  // theme stock T3 saved, and the Atum Eclipse wherever T3 drew its logo or wordmark. The Work root
  // header has neither a logo nor a title (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01).
  "lib/mobileThemeVariables": "ui/mobileThemeVariables.ts",
  "components/T3Wordmark": "ui/T3Wordmark.tsx",
  "components/BrandMark": "ui/BrandMark.tsx",
  "components/CompactBrandTitle": "ui/CompactBrandTitle.tsx",
  "components/brandAssets": "ui/brandAssets.ts",
  // Every in-app icon is drawn from Atum Mobile's own Phosphor catalog, not SF Symbols or Tabler.
  "components/ui/AppSymbol": "ui/AppSymbol.tsx",
  "features/settings/EnvironmentRoutesSection": "stubs/emptyModule.ts",
  // Medium-width layouts and iPad mount the dock independently of the compact tabs hook.
  "features/layout/workspace/WorkspaceTabDock": "stubs/emptyModule.ts",
});

/**
 * Tier 1 wrappers: upstream modules that stay in the bundle behind an Atum wrapper of the same
 * shape. Everyone reaches the wrapper; only the wrapper itself reaches the real module. Kept apart
 * from `ATUM_SOURCE_ALIASES`, whose real modules must be absent from the bundle.
 */
const ATUM_WRAPPED_SOURCES = Object.freeze({
  // The host's `PhoneRootHeader` replaces T3's root header, search field and toolbar, and T3's root
  // lists scroll beneath it (REQ-WORK-NATIVE-CHROME-NORMALIZATION-01).
  "native/V5StackHeader": "ui/V5StackHeader.tsx",
  "native/NativeColumnContent": "ui/NativeColumnContent.tsx",
  "features/layout/workspace/WorkspaceNativeTabs": "ui/WorkspaceNativeTabs.tsx",
  "features/layout/workspace/workspace-list-insets": "ui/workspaceListInsets.ts",
  // With no Mac connected, T3 asks for an environment address. Atum pairs the account's Macs itself,
  // so both empty states show that pairing, then the Macs (REQ-MOBILE-WORK-AUTO-CONNECT-UX-01).
  "features/home/HomeScreen": "ui/AtumHomeScreen.tsx",
  "features/layout/WorkspaceEmptyDetail": "ui/AtumWorkspaceEmptyDetail.tsx",
});

/**
 * Tier 2: route screen modules. The route names stay registered in `Stack.tsx`, so every existing
 * `navigate(...)` lands on an Atum screen: the pairing routes on the account's Macs, the
 * standalone-only pages on a screen that pops itself. `routeWalk.test.ts` classifies every screen
 * module `Stack.tsx` imports, so a new upstream route fails until it is kept or replaced here.
 */
const ATUM_ROUTE_ALIASES = Object.freeze({
  "features/connection/ConnectionsNewRouteScreen": "routes/AtumMacsRoute.tsx",
  "features/connection/WelcomeRouteScreen": "routes/AtumMacsRoute.tsx",
  "features/cloud/ConnectOnboardingRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsVoiceRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsVoiceModelsRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsAppearanceRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsNavigationRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsNotificationsRouteScreen": "routes/ExcludedRoute.tsx",
  "features/settings/SettingsAuthRouteScreen": "routes/ExcludedRoute.tsx",
  "features/usage/UsageRouteScreen": "routes/ExcludedRoute.tsx",
  "features/usage/UsageLimitsPooled": "routes/ExcludedRoute.tsx",
});

/** Every non-English catalog resolves to an empty catalog; the files stay so `require`s resolve. */
const ATUM_TRANSLATIONS_DIRECTORY = "i18n/translations";
const ATUM_SOURCE_LOCALE_CATALOG = "en.json";
const ATUM_EMPTY_CATALOG = "stubs/emptyCatalog.json";

const ATUM_OVERLAY_DIRECTORY = "atum";
const ATUM_STUBS_DIRECTORY = "atum/stubs";

const PLATFORM_EXTENSION = /(?:\.(?:ios|android|native|web))?\.(?:[cm]?[jt]sx?|json)$/;

function toPosix(value) {
  return value.split(path.sep).join("/");
}

/** `/…/src/lib/audioSession.ios.ts` → `lib/audioSession`; null outside `src/`. */
function sourceKeyOf(srcRoot, filePath) {
  const relative = path.relative(srcRoot, filePath);
  if (relative.startsWith("..") || path.isAbsolute(relative)) return null;
  return toPosix(relative).replace(PLATFORM_EXTENSION, "");
}

function isNonEnglishCatalog(srcRoot, filePath) {
  const relative = toPosix(path.relative(srcRoot, filePath));
  const prefix = `${ATUM_TRANSLATIONS_DIRECTORY}/`;
  return (
    relative.startsWith(prefix) &&
    relative.endsWith(".json") &&
    !relative.slice(prefix.length).includes("/") &&
    relative.slice(prefix.length) !== ATUM_SOURCE_LOCALE_CATALOG
  );
}

function packageAliasOf(moduleName) {
  for (const [name, target] of Object.entries(ATUM_PACKAGE_ALIASES)) {
    if (moduleName === name || moduleName.startsWith(`${name}/`)) return target;
  }
  for (const [scope, target] of Object.entries(ATUM_PACKAGE_SCOPE_ALIASES)) {
    if (moduleName.startsWith(scope)) return target;
  }
  for (const [name, target] of Object.entries(ATUM_WRAPPED_PACKAGES)) {
    if (moduleName === name || moduleName.startsWith(`${name}/`)) return target;
  }
  return null;
}

function sourceAliasOf(key) {
  if (key === null) return null;
  if (Object.hasOwn(ATUM_SOURCE_ALIASES, key)) return ATUM_SOURCE_ALIASES[key];
  if (Object.hasOwn(ATUM_WRAPPED_SOURCES, key)) return ATUM_WRAPPED_SOURCES[key];
  if (Object.hasOwn(ATUM_ROUTE_ALIASES, key)) return ATUM_ROUTE_ALIASES[key];
  return null;
}

function overlayPaths(projectRoot) {
  const srcRoot = path.join(projectRoot, "src");
  return {
    srcRoot,
    overlayRoot: path.join(srcRoot, ATUM_OVERLAY_DIRECTORY),
    stubsRoot: path.join(srcRoot, ATUM_STUBS_DIRECTORY),
  };
}

/**
 * Wraps Metro's `resolveRequest`. Pure apart from the upstream resolver, so tests drive it with a
 * fake resolver and the graph check reuses the same decisions.
 *
 * @param {{ projectRoot: string, upstreamResolveRequest?: Function | null }} options
 */
function createAtumResolveRequest(options) {
  const { srcRoot, overlayRoot, stubsRoot } = overlayPaths(options.projectRoot);
  const stubResult = (target) => ({ type: "sourceFile", filePath: path.join(overlayRoot, target) });

  return function atumResolveRequest(context, moduleName, platform) {
    const resolveUpstream = () =>
      typeof options.upstreamResolveRequest === "function"
        ? options.upstreamResolveRequest(context, moduleName, platform)
        : context.resolveRequest(context, moduleName, platform);

    // Stubs and wrappers reach the real modules they stand in front of.
    const origin = context.originModulePath ?? "";
    // Only the graft's provider drops process-wide appearance writes. Its wrapper imports
    // the original runtime for upstream's font updates and Uniwind theme names.
    if (
      sourceKeyOf(srcRoot, origin) ===
        "features/settings/appearance/AppearancePreferencesProvider" &&
      moduleName === "../../../lib/mobileThemeRuntime"
    )
      return stubResult("ui/mobileThemeRuntime.ts");
    if (origin === path.join(stubsRoot, "appLinking.ts") && moduleName === "../../lib/appLinking") {
      return {
        type: "sourceFile",
        filePath: path.join(options.projectRoot, ".generated/atum/navigationHelpers.ts"),
      };
    }
    if (
      Object.hasOwn(ATUM_WRAPPED_PACKAGES, moduleName) &&
      origin === path.join(overlayRoot, ATUM_WRAPPED_PACKAGES[moduleName])
    )
      return resolveUpstream();

    // The legacy multi-byte table contains a case-insensitive hard-ban hit in its base64 data.
    if (moduleName === "@exodus/bytes/encoding.js") moduleName = "@exodus/bytes/encoding-lite.js";
    // Read-aloud is disabled, so its lazy emoji name catalog is unnecessary.
    if (moduleName === "emojibase-data/en/shortcodes/cldr.json")
      return stubResult(ATUM_EMPTY_CATALOG);
    if (!moduleName.startsWith(".") && !path.isAbsolute(moduleName)) {
      const target = packageAliasOf(moduleName);
      if (target !== null) return stubResult(target);
    }

    const resolution = resolveUpstream();
    if (resolution?.type !== "sourceFile") return resolution;
    if (
      resolution.filePath ===
      path.resolve(options.projectRoot, "../../packages/client-runtime/src/githubEmojiAliases.ts")
    ) {
      return {
        type: "sourceFile",
        filePath: path.join(options.projectRoot, ".generated/atum/githubEmojiAliases.ts"),
      };
    }
    if (isNonEnglishCatalog(srcRoot, resolution.filePath)) return stubResult(ATUM_EMPTY_CATALOG);
    const key = sourceKeyOf(srcRoot, resolution.filePath);
    const target = sourceAliasOf(key);
    if (target === null) return resolution;
    if (Object.hasOwn(ATUM_WRAPPED_SOURCES, key) && origin === path.join(overlayRoot, target))
      return resolution;
    return stubResult(target);
  };
}

/** Every alias target and every aliased upstream module, as absolute paths, for presence checks. */
function listAtumAliasTargets(projectRoot) {
  const { srcRoot, overlayRoot } = overlayPaths(projectRoot);
  const targets = new Set(
    [
      ...Object.values(ATUM_PACKAGE_ALIASES),
      ...Object.values(ATUM_PACKAGE_SCOPE_ALIASES),
      ...Object.values(ATUM_WRAPPED_PACKAGES),
      ...Object.values(ATUM_SOURCE_ALIASES),
      ...Object.values(ATUM_WRAPPED_SOURCES),
      ...Object.values(ATUM_ROUTE_ALIASES),
      ATUM_EMPTY_CATALOG,
    ].map((target) => path.join(overlayRoot, target)),
  );
  const aliasedSources = [
    ...Object.entries(ATUM_SOURCE_ALIASES).map(([key, target]) => ({ key, target, tier: 1 })),
    ...Object.entries(ATUM_WRAPPED_SOURCES).map(([key, target]) => ({ key, target, tier: 1 })),
    ...Object.entries(ATUM_ROUTE_ALIASES).map(([key, target]) => ({ key, target, tier: 2 })),
  ];
  return { srcRoot, overlayRoot, targets: [...targets].sort(), aliasedSources };
}

module.exports = {
  ATUM_PACKAGE_ALIASES,
  ATUM_PACKAGE_SCOPE_ALIASES,
  ATUM_WRAPPED_PACKAGES,
  ATUM_SOURCE_ALIASES,
  ATUM_WRAPPED_SOURCES,
  ATUM_ROUTE_ALIASES,
  ATUM_TRANSLATIONS_DIRECTORY,
  ATUM_SOURCE_LOCALE_CATALOG,
  ATUM_EMPTY_CATALOG,
  createAtumResolveRequest,
  listAtumAliasTargets,
  sourceKeyOf,
  isNonEnglishCatalog,
};
