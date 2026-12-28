// Atum Work graft entry (plan §2.2, §3.4). Graft mode is on before anything else loads, and
// `src/startup.ts` (storage, saved connections) is required only after the host's owner token
// matches the saved one. See docs/atum/mobile-graft.md.
import "./src/i18n/intl-polyfills";
import "./src/features/files/text-decoder-polyfill";
import { registerRootComponent } from "expo";
import { addMessageListener, sendMessage } from "expo-brownfield";
import { createElement, useEffect, useState, type ComponentType } from "react";
import { disposeGraftFoundation } from "./src/lib/foundation-fast-refresh";

import { checkLaunchOwnerFence } from "./src/atum/accountFence";
import { createAtumHostChrome, type AtumHostChrome } from "./src/atum/chrome";
import { AtumHostChromeFrame } from "./src/atum/chromeFrame";
import { createAtumHostBridge, type AtumHostBridge } from "./src/atum/hostBridge";
import { bindAtumLinkOpener } from "./src/atum/openExternalUrl";
import { createSecureOwnerTokenStorage } from "./src/atum/ownerTokenStore";
import { setAtumGraftMode } from "./src/atum/peers.logic";

setAtumGraftMode(true);

/** What the host passes to `ReactNativeViewController(moduleName: "main", initialProps:)`. */
export interface AtumGraftInitialProps {
  readonly generation?: number;
  readonly ownerToken?: string;
  /** Height of the host's bottom tab bar in points; later changes arrive as `chrome.update`. */
  readonly bottomTabBarInset?: number;
  /** Height of the host's native root header below the system safe area; updated the same way. */
  readonly topHeaderInset?: number;
  /** The host draws the root header, so T3's own root header stays hidden. Fixed per launch. */
  readonly nativeRootHeader?: boolean;
}

// Native must dispose this runtime before starting a different owner or generation.
let runtimeIdentity: { generation: number; ownerToken: string } | null = null;
let retired = false;
let bridge: AtumHostBridge | null = null;
let chrome: AtumHostChrome | null = null;
let stopSession: (() => void) | null = null;
let retireRuntime: (() => Promise<void>) | null = null;

interface InitialChrome {
  readonly bottomTabBarInset: unknown;
  readonly topHeaderInset: unknown;
  readonly nativeRootHeader: unknown;
}

function hostBridge(generation: number, initialChrome: InitialChrome): AtumHostBridge {
  if (bridge === null) {
    bridge = createAtumHostBridge({
      transport: {
        sendMessage: (message) => sendMessage(message),
        addMessageListener: (listener) => {
          const subscription = addMessageListener(listener);
          return () => subscription.remove();
        },
      },
      initialGeneration: generation,
    });
    const current = bridge;
    const unbind = bindAtumLinkOpener({
      send: (message) => sendMessage({ ...message }),
      getGeneration: () => current.getGeneration(),
    });
    const currentChrome = createAtumHostChrome({
      send: (message) => sendMessage({ ...message }),
      getGeneration: () => current.getGeneration(),
      initialBottomTabBarInset: initialChrome.bottomTabBarInset,
      initialTopHeaderInset: initialChrome.topHeaderInset,
      initialNativeRootHeader: initialChrome.nativeRootHeader,
    });
    chrome = currentChrome;
    const chromeMessages = addMessageListener((message) =>
      currentChrome.handleHostMessage(message),
    );
    retireRuntime = async () => {
      if (retired) return;
      retired = true;
      unbind();
      chromeMessages.remove();
      currentChrome.dispose();
      try {
        stopSession?.();
      } finally {
        stopSession = null;
        await disposeGraftFoundation();
      }
    };
    current.onAccountTeardown(retireRuntime);
  }
  return bridge;
}

/** Peer snapshots, credentials and chrome reporting start once, after the owner fence passes. */
function startGraftSession(host: AtumHostBridge): void {
  if (stopSession !== null || retired || chrome === null) return;
  const { startAtumGraftSession } =
    require("./src/atum/graftSession") as typeof import("./src/atum/graftSession");
  stopSession = startAtumGraftSession({ bridge: host });
}

let loadedApp: ComponentType | null = null;
let loadAppPromise: Promise<ComponentType> | null = null;

function loadApp(): ComponentType {
  if (retired) throw new Error("Graft runtime retired");
  if (loadedApp !== null) return loadedApp;
  require("react-native-gesture-handler");
  const { featureFlags } = require("react-native-screens") as typeof import("react-native-screens");
  featureFlags.experiment.synchronousScreenUpdatesEnabled = true;
  loadedApp = (require("./src/App") as typeof import("./src/App")).default;
  return loadedApp;
}

function startAppLoad(): Promise<ComponentType> {
  loadAppPromise ??= (require("./src/startup") as typeof import("./src/startup"))
    .waitForEarlyStartup()
    .then(loadApp);
  return loadAppPromise;
}

type RootState =
  | { readonly kind: "checking" }
  | { readonly kind: "blocked" }
  | { readonly kind: "ready"; readonly App: ComponentType };

function AtumGraftRoot(props: AtumGraftInitialProps) {
  // Always "checking" first: every mount re-runs the fence, even when the app is already loaded.
  const [state, setState] = useState<RootState>({ kind: "checking" });
  const generation =
    typeof props.generation === "number" &&
    Number.isSafeInteger(props.generation) &&
    props.generation >= 0
      ? props.generation
      : -1;
  const { ownerToken, bottomTabBarInset, topHeaderInset, nativeRootHeader } = props;

  useEffect(() => {
    if (retired) return;
    if (
      runtimeIdentity &&
      (generation !== runtimeIdentity.generation || ownerToken !== runtimeIdentity.ownerToken)
    ) {
      void retireRuntime?.().catch(() => undefined);
      bridge?.dispose();
      if (generation >= 0)
        sendMessage({ op: "account.cleanupRequired", generation, reason: "owner_mismatch" });
      return;
    }
    if (generation < 0 || !ownerToken) return;
    const host = hostBridge(generation, { bottomTabBarInset, topHeaderInset, nativeRootHeader });
    runtimeIdentity ??= { generation, ownerToken };
    let active = true;
    const unsubscribe = host.onAccountTeardown(() => {
      active = false;
      setState({ kind: "blocked" });
    });
    void checkLaunchOwnerFence({
      incomingOwnerToken: ownerToken,
      storage: createSecureOwnerTokenStorage(),
      isCurrent: () => active && !retired,
      onCleanupRequired: (reason) => {
        void retireRuntime?.().catch(() => undefined);
        host.requestAccountCleanup(reason);
        host.dispose();
      },
    })
      .then(async (fence) => {
        if (!active || retired) return;
        if (fence.status !== "allowed") {
          if (active) setState({ kind: "blocked" });
          return;
        }
        const App = await startAppLoad();
        if (!active || retired) return;
        startGraftSession(host);
        setState({ kind: "ready", App });
      })
      // An unreadable fence (for example a locked Keychain) must never look like a first launch.
      .catch(() => {
        if (active) setState({ kind: "blocked" });
      });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [generation, ownerToken, bottomTabBarInset, topHeaderInset, nativeRootHeader]);

  if (retired) return null;
  if (
    state.kind === "ready" &&
    chrome !== null &&
    runtimeIdentity?.ownerToken === ownerToken &&
    runtimeIdentity?.generation === generation
  )
    return createElement(AtumHostChromeFrame, { chrome }, createElement(state.App));
  return null;
}

registerRootComponent(AtumGraftRoot);
