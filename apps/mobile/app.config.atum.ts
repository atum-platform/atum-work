// Atum Work graft Expo config (plan §2.2): pure filters over upstream's config and package.json.
// build-apple.mjs stages them behind shims and restores upstream byte-for-byte afterwards.
// Anything not named here passes through unchanged. See docs/atum/mobile-graft.md.
import type { ExpoConfig } from "expo/config";

/** The SwiftPM product the host links (`AtumMobile` target only, plan §2.2 consumer). */
export const ATUM_WORK_MOBILE_TARGET = "AtumWorkMobile";
export const ATUM_WORK_MOBILE_BUNDLE_IDENTIFIER = "com.atum.mobile.WorkMobile";
export const EXPO_BROWNFIELD_VERSION = "58.0.20";
export const ATUM_GRAFT_ENTRY = "index.atum.ts";

/** Strip standalone plugins. Photo selection and outbound sharing still use native modules. */
export const ATUM_STRIPPED_PLUGINS: ReadonlyArray<string> = [
  "@clerk/expo",
  "expo-dev-client",
  "expo-notifications",
  "expo-camera",
  "expo-observe",
  "expo-splash-screen",
  "expo-audio",
  "expo-quick-actions",
  "expo-widgets",
  "expo-updates",
  "expo-image-picker",
  "expo-speech-recognition",
  "expo-web-browser",
  // The share extension: Atum has AtumShare; the inbox is never fed inside the graft.
  "expo-sharing",
  "./plugins/withShareExtensionDisplayName.cjs",
  "./plugins/withWidgetLogoAsset.cjs",
];

/** Must survive every staged build (unit-tested, G0.1). */
export const ATUM_REQUIRED_PLUGINS: ReadonlyArray<string> = [
  "expo-build-properties",
  "./plugins/withIosCocoaPodsUuidCache.cjs",
  "expo-sensors",
];

/**
 * Autolinking exclusions appended to upstream's iOS list (§1.3, §1.4). Local modules in `modules/`
 * autolink under their directory name. `react-native-pdf-jsi` is upstream's own exclusion.
 */
export const ATUM_IOS_AUTOLINK_EXCLUDE: ReadonlyArray<string> = [
  "@clerk/expo",
  "@clerk/expo-native-components",
  "expo-updates",
  "expo-dev-client",
  "expo-dev-menu",
  "expo-dev-launcher",
  "expo-notifications",
  "expo-camera",
  "expo-observe",
  "expo-splash-screen",
  "expo-audio",
  "expo-quick-actions",
  "expo-widgets",
  "expo-video",
  "expo-auth-session",
  "expo-web-browser",
  "t3-preview-tunnel",
  "t3-voice-transcription",
  "t3-agent-notifications",
  "t3-subscription-widget",
  "t3-widget-expiry",
];

type PluginEntry = NonNullable<ExpoConfig["plugins"]>[number];

export function pluginName(entry: PluginEntry): string {
  return typeof entry === "string" ? entry : String(entry[0]);
}

function withoutKeys<T extends object>(value: T | undefined, keys: ReadonlyArray<string>) {
  if (value === undefined) return undefined;
  return Object.fromEntries(Object.entries(value).filter(([key]) => !keys.includes(key))) as T;
}

export function toAtumGraftConfig(upstream: ExpoConfig): ExpoConfig {
  const plugins = (upstream.plugins ?? []).filter(
    (entry) =>
      !pluginName(entry).startsWith("@clerk/") &&
      !ATUM_STRIPPED_PLUGINS.includes(pluginName(entry)),
  );
  const missing = ATUM_REQUIRED_PLUGINS.filter(
    (name) => !plugins.some((entry) => pluginName(entry) === name),
  );
  if (missing.length > 0) {
    throw new Error(`Upstream config lost required plugins: ${missing.join(", ")}`);
  }
  const sensors = plugins.find((entry) => pluginName(entry) === "expo-sensors");
  const properties = plugins.find((entry) => pluginName(entry) === "expo-build-properties");
  if (
    !Array.isArray(sensors) ||
    sensors[1]?.motionPermission !== false ||
    !Array.isArray(properties) ||
    properties[1]?.ios?.deploymentTarget !== "18.0"
  )
    throw new Error("Expected iOS 18.0 and expo-sensors motionPermission:false");
  const {
    updates: _updates,
    runtimeVersion: _runtimeVersion,
    scheme: _scheme,
    ios: upstreamIos,
    ...rest
  } = upstream;
  const ios = withoutKeys(upstreamIos, [
    "associatedDomains",
    "scheme",
    "entitlements",
    "appleTeamId",
    "usesAppleSignIn",
    "runtimeVersion",
    "infoPlist",
  ]);
  const infoPlist = withoutKeys(upstreamIos?.infoPlist, [
    "CFBundleURLTypes",
    "UIBackgroundModes",
    "BGTaskSchedulerPermittedIdentifiers",
    "NSCameraUsageDescription",
    "NSMicrophoneUsageDescription",
    "NSSpeechRecognitionUsageDescription",
  ]);
  return {
    ...rest,
    // Guideline 2.5.2: no downloaded code. `updates.url` and `runtimeVersion` are dropped.
    updates: { enabled: false },
    ...(ios === undefined ? {} : { ios: { ...ios, ...(infoPlist ? { infoPlist } : {}) } }),
    // No EAS project, Clerk keys, relay or trace sink inside Atum.
    extra: withoutKeys(upstream.extra, [
      "eas",
      "clerk",
      "relay",
      "observability",
      "EXPO_PUBLIC_CLERK_GOOGLE_WEB_CLIENT_ID",
      "EXPO_PUBLIC_CLERK_GOOGLE_IOS_CLIENT_ID",
      "EXPO_PUBLIC_CLERK_GOOGLE_ANDROID_CLIENT_ID",
      "EXPO_PUBLIC_CLERK_GOOGLE_IOS_URL_SCHEME",
    ]),
    plugins: [
      ...plugins,
      [
        "expo-brownfield",
        {
          ios: {
            targetName: ATUM_WORK_MOBILE_TARGET,
            bundleIdentifier: ATUM_WORK_MOBILE_BUNDLE_IDENTIFIER,
          },
        },
      ],
      "./src/atum/withAtumBrownfieldPodfile.cjs",
    ],
  };
}

interface MobilePackageJson {
  readonly main?: string;
  readonly dependencies?: Readonly<Record<string, string>>;
  readonly expo?: {
    readonly autolinking?: {
      readonly buildFromSource?: ReadonlyArray<string>;
      readonly ios?: { readonly exclude?: ReadonlyArray<string> };
      readonly [key: string]: unknown;
    };
    readonly [key: string]: unknown;
  };
  readonly [key: string]: unknown;
}

/** The staged `package.json`: graft entry plus the autolinking exclusions. */
export function toAtumGraftPackageJson<T extends MobilePackageJson>(pkg: T): T {
  const pinned = pkg.dependencies?.["expo-brownfield"];
  if (pinned !== EXPO_BROWNFIELD_VERSION) {
    throw new Error(
      `expo-brownfield must be pinned to exactly ${EXPO_BROWNFIELD_VERSION} (found ${String(pinned)}).`,
    );
  }
  const autolinking = pkg.expo?.autolinking ?? {};
  const upstreamExclude = autolinking.ios?.exclude ?? [];
  const exclude = [...new Set([...upstreamExclude, ...ATUM_IOS_AUTOLINK_EXCLUDE])];
  return {
    ...pkg,
    main: ATUM_GRAFT_ENTRY,
    expo: {
      ...pkg.expo,
      autolinking: {
        ...autolinking,
        // Upstream's list, minus modules that are no longer linked at all.
        buildFromSource: (autolinking.buildFromSource ?? []).filter(
          (name) => !ATUM_IOS_AUTOLINK_EXCLUDE.includes(name),
        ),
        ios: { ...autolinking.ios, exclude },
      },
    },
  };
}
