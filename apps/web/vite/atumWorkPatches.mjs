/**
 * Strict anchor-verified seam patches for upstream `apps/web/src/*` files whose exported TypeScript
 * signatures are unchanged from `v0.1.17`. Every `[target, replacement]` pair is checked at transform
 * time and throws immediately if an upstream anchor ever drifts.
 */
export const TRANSFORM_PATCHES = {
  "cloud/managedAuth.tsx": [
    [
      `  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
  });`,
      `  setManagedRelaySession(appAtomRegistry, {
    accountId,
    readClerkToken,
    cacheToken: import.meta.env.VITE_ATUM_WORK_BUILD !== "1",
  });`,
    ],
  ],

  "cloud/publicConfig.ts": [
    [
      `    relayUrl: normalizeSecureRelayUrl(relayUrl ?? ""),`,
      `    relayUrl: normalizeSecureRelayUrl(
      relayUrl ??
        (import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? "https://relay.atumplatform.com" : ""),
    ),`,
    ],
    [
      `export function relayTelemetryEnabled(): boolean | null {`,
      `export function relayTelemetryEnabled(): boolean | null {
  if (import.meta.env.VITE_ATUM_WORK_BUILD === "1") return false;`,
    ],
    [
      `export function hasCloudPublicConfig(config = resolveCloudPublicConfig()): boolean {`,
      `export function hasCloudPublicConfig(config = resolveCloudPublicConfig()): boolean {
  if (import.meta.env.VITE_ATUM_WORK_BUILD === "1") return config.relayUrl !== null;`,
    ],
    [
      `export function resolveRelayClerkTokenOptions() {`,
      `export function resolveRelayClerkTokenOptions() {
  if (import.meta.env.VITE_ATUM_WORK_BUILD === "1") {
    return undefined as unknown as ReturnType<typeof relayClerkTokenOptions>;
  }`,
    ],
  ],

  "keybindings.ts": [
    [
      `    previewOpen: false,
    isWeb: !isElectron,`,
      `    previewOpen: false,
    atumWorkBuild: import.meta.env.VITE_ATUM_WORK_BUILD === "1",
    isWeb: !isElectron,`,
    ],
  ],

  "lib/composerContextRecords.ts": [
    [
      `  ["File comment", msg("File comment")],`,
      `  ["File comment", msg("File comment")],
  ["Slide feedback", msg("Slide feedback")],`,
    ],
  ],

  "lib/bootError.ts": [
    [
      `  void resolveTriageCommand(bridge).then((value) => (command.textContent = value));`,
      `  const workBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1";
  if (!workBuild) void resolveTriageCommand(bridge).then((value) => (command.textContent = value));`,
    ],
    [
      `    ...(bridge
      ? [
          link(
            nightly ? \`\${DOWNLOAD_URL}?channel=nightly\` : DOWNLOAD_URL,
            nightly
              ? "Download and reinstall the latest nightly build"
              : "Download and reinstall T3 Code",
          ),
        ]
      : []),
    element("div", {}, [
      element("p", {
        textContent:
          "Run this on the computer that runs T3 Code. Your agent can check the local logs and help you file a bug report.",
      }),
      element("div", { id: "boot-error-command" }, [command, copyCommand]),
    ]),`,
      `    ...(bridge
      ? [
          link(
            nightly && !workBuild ? \`\${DOWNLOAD_URL}?channel=nightly\` : DOWNLOAD_URL,
            nightly && !workBuild
              ? "Download and reinstall the latest nightly build"
              : "Download and reinstall T3 Code",
          ),
        ]
      : []),
    ...(!workBuild
      ? [
          element("div", {}, [
            element("p", {
              textContent:
                "Run this on the computer that runs T3 Code. Your agent can check the local logs and help you file a bug report.",
            }),
            element("div", { id: "boot-error-command" }, [command, copyCommand]),
          ]),
        ]
      : []),`,
    ],
    [
      `        link(issue.href, "File a bug report on GitHub"),`,
      `        workBuild
          ? link("mailto:support@atumplatform.com", "Contact Atum support")
          : link(issue.href, "File a bug report on GitHub"),`,
    ],
  ],

  "modelSelection.ts": [
    [
      `import {
  DEFAULT_TEXT_GENERATION_MODEL,`,
      `import { atumModelDisplayName, atumProviderName } from "@t3tools/shared/atumModels";
import {
  DEFAULT_TEXT_GENERATION_MODEL,`,
    ],
    [
      `function appendUnavailableDynamicModelSelection(
  options: AppModelOption[],
  rawModels: ReadonlyArray<ServerProvider["models"][number]>,
  provider: ProviderDriverKind,
  selectedModel: string | null | undefined,
  hiddenModels: ReadonlyArray<string>,
): AppModelOption[] {
  if (!hasRuntimeModelCatalog(provider)) return options;
  const slug = normalizeCustomModelSlug(selectedModel);
  if (!slug) return options;
  if (isRuntimeModelDefaultAlias(provider, slug)) return options;

  if (resolveSelectableModel(provider, slug, rawModels) !== null) return options;
  if (hiddenModels.includes(slug)) return options;
  if (options.some((option) => option.slug === slug)) return options;

  return [...options, { slug, name: slug, isCustom: false, isUnavailable: true }];
}`,
      `function appendUnavailableDynamicModelSelection(
  options: AppModelOption[],
  rawModels: ReadonlyArray<ServerProvider["models"][number]>,
  provider: ProviderDriverKind,
  selectedModel: string | null | undefined,
  hiddenModels: ReadonlyArray<string>,
  instanceId?: ProviderInstanceId,
): AppModelOption[] {
  if (!hasRuntimeModelCatalog(provider)) return options;
  const slug = normalizeCustomModelSlug(selectedModel);
  if (!slug) return options;
  const isAtum = instanceId !== undefined && atumProviderName(instanceId, provider) !== undefined;
  if (!isAtum && isRuntimeModelDefaultAlias(provider, slug)) return options;

  if (resolveSelectableModel(provider, slug, rawModels) !== null) return options;
  if (hiddenModels.includes(slug)) return options;
  if (options.some((option) => option.slug === slug)) return options;

  const name = isAtum ? (atumModelDisplayName(slug) ?? "Atum") : slug;
  return [...options, { slug, name, isCustom: false, isUnavailable: true }];
}`,
    ],
    [
      `    entry.driverKind,
    selectedModel,
    preferences.hiddenModels,
  );`,
      `    entry.driverKind,
    selectedModel,
    preferences.hiddenModels,
    entry.instanceId,
  );`,
    ],
  ],

  "themePalette.ts": [
    [
      `import { themeServerEnvironmentThemesAtom } from "./state/server";`,
      `import { themeServerEnvironmentThemesAtom } from "./state/server";
import { atumPaletteTheme } from "./atum/atumPalette";`,
    ],
    [
      `export function applyThemePalette(theme: ThemePreference, appearance?: ThemeAppearance): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  if (!root?.style) return;

  setThemePreviewAppearance(null);
  const palette = getThemeDefinition(theme);`,
      `let atumFallbackDefinition: ThemeDefinition | null | undefined;
function atumFallbackTheme(): ThemeDefinition | null {
  if (atumFallbackDefinition === undefined) {
    atumFallbackDefinition = atumPaletteTheme
      ? (publishedThemeDefinitions([atumPaletteTheme])[0] ?? null)
      : null;
  }
  return atumFallbackDefinition;
}

export function applyThemePalette(theme: ThemePreference, appearance?: ThemeAppearance): void {
  if (typeof document === "undefined") return;

  const root = document.documentElement;
  if (!root?.style) return;

  setThemePreviewAppearance(null);
  const palette = getThemeDefinition(theme) ?? atumFallbackTheme();`,
    ],
  ],

  "routes/_chat.settings.providers.tsx": [
    [
      `import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";`,
      `import { hostsSettingsFrame } from "../atum/hostSettings";
import { ProviderSettingsPanel } from "../components/settings/ProviderSettingsPanel";`,
    ],
    [
      `      scoped
    />`,
      `      scoped
      focused={hostsSettingsFrame() && target.instanceId !== undefined}
    />`,
    ],
  ],

  "routes/_chat.settings.tsx": [
    [
      `import { Outlet, createFileRoute, useLocation, useRouter } from "@tanstack/react-router";`,
      `import { Outlet, createFileRoute, useLocation, useNavigate, useRouter } from "@tanstack/react-router";`,
    ],
    [
      `import { RotateCcwIcon } from "lucide-react";`,
      `import { ArrowLeftIcon, RotateCcwIcon } from "lucide-react";
import { hostsSettingsFrame, isFocusedProviderSetup } from "../atum/hostSettings";`,
    ],
    [
      `function SettingsContentLayout() {
  const gt = useGT();
  const contentArea = workspaceAreaProps("settings", 1, gt\`Settings content\`);
  const navPathname = useLocation({ select: (location) => location.pathname });
  const pathname = useRenderedSettingsPathname();
  const { search, environment } = useSettingsScope();`,
      `function AllWorkPreferencesLink() {
  const navigate = useNavigate();
  return (
    <Button
      size="xs"
      variant="ghost"
      onClick={() =>
        void navigate({
          to: "/settings/providers",
          search: (previous: Record<string, unknown>) => {
            const { instanceId: _instanceId, ...rest } = previous;
            return rest;
          },
          hash: "",
        })
      }
    >
      <ArrowLeftIcon className="mx-0.5 size-3.5" />
      <T>All Work preferences</T>
    </Button>
  );
}

function SettingsContentLayout() {
  const gt = useGT();
  const hosted = hostsSettingsFrame();
  const contentArea = workspaceAreaProps(
    "settings",
    1,
    hosted ? gt\`Work preferences content\` : gt\`Settings content\`,
  );
  const location = useLocation();
  const navPathname = location.pathname;
  const pathname = useRenderedSettingsPathname();
  const { search, environment } = useSettingsScope();
  const focused = isFocusedProviderSetup(
    hosted,
    pathname,
    location.search as { readonly instanceId?: unknown },
  );`,
    ],
    [
      `  return (
    <AppRouteModal label={gt\`Settings\`}>
      <div className="relative flex min-h-0 flex-1">
        <SettingsSidebarNav pathname={navPathname} />
        <div {...contentArea} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
            <SettingsBreadcrumb pathname={pathname} />
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {pathname === "/settings/general" ? (
                <RestoreDeviceDefaultsButton
                  onRestored={() => setRestoreSignal((value) => value + 1)}
                />
              ) : null}
              <AppRouteModalClose />`,
      `  return (
    <AppRouteModal label={hosted ? gt\`Work preferences\` : gt\`Settings\`} settings hosted={hosted}>
      <div className="relative flex min-h-0 flex-1">
        {focused ? null : <SettingsSidebarNav pathname={navPathname} />}
        <div {...contentArea} className="flex min-h-0 min-w-0 flex-1 flex-col">
          <header className="flex h-12 shrink-0 items-center gap-3 border-b ps-5 pe-2">
            <SettingsBreadcrumb pathname={pathname} />
            <div className="ms-auto flex shrink-0 items-center gap-1">
              {focused ? <AllWorkPreferencesLink /> : null}
              {pathname === "/settings/general" ? (
                <RestoreDeviceDefaultsButton
                  onRestored={() => setRestoreSignal((value) => value + 1)}
                />
              ) : null}
              {hosted ? null : <AppRouteModalClose />}`,
    ],
  ],

  "components/CommandPalette.tsx": [
    [
      `import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";`,
      `import { useThreadRouteTarget } from "../hooks/useThreadRouteTarget";
import { openHostSettings } from "../atum/hostSettings";`,
    ],
    [
      `    title: gt\`Open settings\`,
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      await navigate({ to: "/settings" });
    },`,
      `    title: gt\`Open settings\`,
    icon: <SettingsIcon className={ITEM_ICON_CLASS} />,
    run: async () => {
      if (await openHostSettings("work")) return;
      await navigate({ to: "/settings" });
    },`,
    ],
  ],

  "components/Sidebar.tsx": [
    [
      `import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
      `import { useWorkLanguage } from "../atum/workProjects";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
    ],
    [
      `  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);`,
      `  const [renamingThreadRef, setRenamingThreadRef] = useState<ScopedThreadRef | null>(null);
  const workLanguage = useWorkLanguage();`,
    ],
    [
      `                    <T>Show all projects</T>
                  </button>
                </>
              ) : (
                <T>No threads yet</T>
              )}`,
      `                    <T>Show all projects</T>
                  </button>
                </>
              ) : workLanguage ? (
                <T>No sessions yet</T>
              ) : (
                <T>No threads yet</T>
              )}`,
    ],
  ],

  "components/ServerUpdateAction.tsx": [
    [
      `      target.selfUpdate !== null &&
      (target.selfUpdate !== "desktop-managed" || target.desktopAppUpdate) &&`,
      `      target.selfUpdate !== null &&
      (import.meta.env.VITE_ATUM_WORK_BUILD !== "1" || target.selfUpdate === "desktop-managed") &&
      (target.selfUpdate !== "desktop-managed" || target.desktopAppUpdate) &&`,
    ],
    [
      `  const manualCommand =
    selfUpdate === null ? manualServerUpdateCommand(targetVersion, installation) : null;`,
      `  if (import.meta.env.VITE_ATUM_WORK_BUILD === "1" && selfUpdate !== "desktop-managed") {
    return appearance === "icon" ? null : (
      <span className="text-muted-foreground text-xs">
        <T>Update the Work installation on the host.</T>
      </span>
    );
  }

  const manualCommand =
    selfUpdate === null ? manualServerUpdateCommand(targetVersion, installation) : null;`,
    ],
    [
      `  if (fromVersion !== undefined && crossesReleaseTrack(fromVersion, targetVersion)) {
    return <CrossTrackNote />;
  }`,
      `  if (import.meta.env.VITE_ATUM_WORK_BUILD === "1") return null;
  if (fromVersion !== undefined && crossesReleaseTrack(fromVersion, targetVersion)) {
    return <CrossTrackNote />;
  }`,
    ],
  ],

  "components/AppSidebarLayout.tsx": [
    [
      `import { HistorySwipeNavigation } from "./HistorySwipeNavigation";`,
      `import { HistorySwipeNavigation } from "./HistorySwipeNavigation";
import { AtumAttentionReport } from "../atum/AttentionReport";
import { AtumSidebarReport } from "../atum/SidebarReport";
import { openHostSettings } from "../atum/hostSettings";`,
    ],
    [
      `    registerMenuAction("open-settings", () => {
      if (!/^\\/settings(\\/|$)/.test(router.state.location.pathname))
        void router.navigate({ to: "/settings" });
    }),`,
      `    registerMenuAction("open-settings", () => {
      if (/^\\/settings(\\/|$)/.test(router.state.location.pathname)) return;
      void openHostSettings("work").then((opened) => {
        if (!opened) void router.navigate({ to: "/settings" });
      });
    }),`,
    ],
    [
      `    const unsubscribe = window.desktopBridge?.onMenuAction((action) => {
      if (action === "sidebar.toggle") toggleSidebar();
    });
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe?.();
    };`,
      `    const unsubscribe = registerMenuAction("sidebar.toggle", toggleSidebar);
    return () => {
      window.removeEventListener("keydown", onKeyDown, true);
      unsubscribe();
    };`,
    ],
    [
      `      {showSidebar ? (
        <SharedTooltipTrigger`,
      `      {showSidebar && import.meta.env.VITE_ATUM_WORK_BUILD !== "1" ? (
        <SharedTooltipTrigger`,
    ],
    [
      `            <Sidebar
              side="left"
              collapsible="offcanvas"
              data-app-sidebar=""`,
      `            <Sidebar
              side="left"
              collapsible="offcanvas"
              variant={import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? "panels" : "sidebar"}
              data-app-sidebar=""`,
    ],
    [
      `              <ThreadSidebar routeReveal={sidebarRouteReveal} />
              <SidebarRail onDoubleClick={resetSidebarWidth} />
            </Sidebar>`,
      `              <ThreadSidebar routeReveal={sidebarRouteReveal} />
              <SidebarRail onDoubleClick={resetSidebarWidth} />
            </Sidebar>
            {import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? (
              <>
                <AtumSidebarReport />
                <AtumAttentionReport />
              </>
            ) : null}`,
    ],
  ],

  "components/ui/sidebar.tsx": [
    [
      `  variant?: "sidebar" | "floating" | "inset";`,
      `  variant?: "sidebar" | "floating" | "inset" | "panels";`,
    ],
    [
      `            variant === "floating" || variant === "inset"
              ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
              : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",`,
      `            variant === "floating" || variant === "inset"
              ? "p-2 group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+(--spacing(4))+2px)]"
              : variant === "panels"
                ? "group-data-[side=left]:pe-(--atum-panel-gap) group-data-[side=right]:ps-(--atum-panel-gap) group-data-[collapsible=icon]:w-[calc(var(--sidebar-width-icon)+var(--atum-panel-gap))]"
                : "group-data-[collapsible=icon]:w-(--sidebar-width-icon) group-data-[side=left]:border-r group-data-[side=right]:border-l",`,
    ],
    [
      `            className="flex h-full w-full flex-col bg-sidebar surface-grain group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm/5"`,
      `            className={cn(
              "flex h-full w-full flex-col bg-sidebar group-data-[variant=floating]:rounded-lg group-data-[variant=floating]:border group-data-[variant=floating]:border-sidebar-border group-data-[variant=floating]:shadow-sm/5 group-data-[variant=panels]:overflow-hidden group-data-[variant=panels]:rounded-(--atum-r-panel) group-data-[variant=panels]:shadow-(--atum-roster-rim)",
              variant !== "panels" && "surface-grain",
            )}`,
    ],
    [
      `        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",`,
      `        "[[data-side=left][data-collapsible=offcanvas]_&]:-right-2",
        "group-data-[variant=panels]:group-data-[side=left]:-right-3",`,
    ],
    [
      `        "md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ms-2 md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ms-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm/5",`,
      `        "md:peer-data-[variant=inset]:peer-data-[state=collapsed]:ms-2 md:peer-data-[variant=inset]:m-2 md:peer-data-[variant=inset]:ms-0 md:peer-data-[variant=inset]:rounded-xl md:peer-data-[variant=inset]:shadow-sm/5",
        "md:peer-data-[variant=panels]:h-dvh md:peer-data-[variant=panels]:overflow-hidden md:peer-data-[variant=panels]:rounded-(--atum-r-panel) md:peer-data-[variant=panels]:shadow-(--atum-main-edge)",`,
    ],
  ],

  "components/ThreadChipHoverCard.tsx": [
    [
      `import { getTriggerDisplayModelName } from "./chat/providerIconUtils";`,
      `import { getThreadModelLabel } from "~/atum/threadModelLabel";`,
    ],
    [
      `  const model = shell
    ? provider?.models.find((entry) => entry.slug === shell.modelSelection.model)
    : undefined;
  const modelLabel = model
    ? getTriggerDisplayModelName(model, provider?.driver)
    : shell?.modelSelection.model.trim();`,
      `  const modelLabel =
    shell && instanceId
      ? getThreadModelLabel({
          model: shell.modelSelection.model,
          instanceId,
          models: provider?.models,
          driverKind: provider?.driver,
        })
      : undefined;`,
    ],
  ],

  "components/auth/ConnectAgentSurface.tsx": [
    [
      `        {errorMessage ? (
          <Alert variant="error">`,
      `        {approveLevel !== null && approveLevel !== "read-only" ? (
          <p className="text-xs text-muted-foreground">
            <T>
              In Atum Work, threads this app starts or messages may read your connected Google
              account and Atum chats.
            </T>
          </p>
        ) : null}

        {errorMessage ? (
          <Alert variant="error">`,
    ],
  ],

  "components/chat/ProviderStatusBanner.tsx": [
    [
      `    status.driver === "antigravity" ||`,
      `    status.driver === "antigravity" ||
    (status.driver === "claudeAgent" && Boolean(globalThis.window?.atumWork)) ||`,
    ],
  ],

  "components/chat/ProviderInstanceIcon.tsx": [
    [
      `      {isAcpRegistry ? (`,
      `      {import.meta.env.VITE_ATUM_WORK_BUILD === "1" &&
      isAcpRegistry &&
      (props.displayName === "Atum" || props.displayName === "Atum (delegated)") ? (
        <img src="/atum-provider-mark.svg" alt="" className={cn("size-5", iconClassName)} />
      ) : isAcpRegistry ? (`,
    ],
  ],

  "components/chat/useComposerMenuItems.ts": [
    [
      `import type { ComposerCommandItem } from "./ComposerCommandMenu";`,
      `import type { ComposerCommandItem } from "./ComposerCommandMenu";
import { useActiveAtumSurfaceMode } from "../../atum/surfaceMode";`,
    ],
    [
      `  const gt = useGT();
  const messages = useMessages();`,
      `  const gt = useGT();
  const providerCommandsSuggested = useActiveAtumSurfaceMode() === "code";
  const messages = useMessages();`,
    ],
    [
      `      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>`,
      `      const visibleProviderSlashCommandItems = providerSlashCommandItems.filter(
        (item) =>
          providerCommandsSuggested &&`,
    ],
  ],

  "components/chat/ComposerAttachmentStrip.tsx": [
    [
      `  PlayIcon,
  XIcon,`,
      `  PlayIcon,
  Plus,
  XIcon,`,
    ],
    [
      `  const icon = <PaperclipIcon className="translate-y-px" />;`,
      `  const usePlusIcon = import.meta.env.VITE_ATUM_WORK_BUILD === "1";
  const icon = usePlusIcon ? (
    <Plus data-composer-attach-icon="plus" />
  ) : (
    <PaperclipIcon className="translate-y-px" data-composer-attach-icon="paperclip" />
  );`,
    ],
  ],

  "components/chat/ThreadErrorBanner.tsx": [
    [
      `import { ExpandableText } from "../settings/ExpandableText";`,
      `import { ExpandableText } from "../settings/ExpandableText";
import { readWorkProtonsAction, WORK_ADD_PROTONS_LABEL } from "./workSubmitAccess";`,
    ],
    [
      `  const variant = errorClass === "usage_limit" || chatGptLimit ? "warning" : "error";`,
      `  const openProtons = readWorkProtonsAction(error);
  const variant = errorClass === "usage_limit" || chatGptLimit || openProtons ? "warning" : "error";`,
    ],
    [
      `        {(chatGptLimit || onDismiss) && (`,
      `        {(chatGptLimit || openProtons || onDismiss) && (`,
    ],
    [
      `            ) : chatGptLimit ? (
              <ChatGptUsageButton variant="default" size="sm" />
            ) : null}`,
      `            ) : chatGptLimit ? (
              <ChatGptUsageButton variant="default" size="sm" />
            ) : openProtons ? (
              <Button variant="default" size="sm" onClick={openProtons}>
                {WORK_ADD_PROTONS_LABEL}
              </Button>
            ) : null}`,
    ],
  ],

  "components/chat/UsageLimitRecoveryBanner.tsx": [
    [
      `import { GaugeIcon } from "lucide-react";`,
      `import { GaugeIcon } from "lucide-react";
import { openRouterDailyLimitBannerItem } from "../../atum/openRouterLimitBanner";`,
    ],
    [
      `  if (!chatGptLimit) {`,
      `  const openRouterBanner = openRouterDailyLimitBannerItem(
    { runId, errorCode, resetAt, actions: recoveryActions },
    resolve,
  );
  if (openRouterBanner) return openRouterBanner;
  if (!chatGptLimit) {`,
    ],
  ],

  "components/chat/V2LifecycleRow.tsx": [
    [
      `import { T, Var, msg, useGT, useMessages, type Msg } from "gt-react";`,
      `import { atumModelDisplayName, atumProviderName } from "@t3tools/shared/atumModels";
import { T, Var, msg, useGT, useMessages, type Msg } from "gt-react";`,
    ],
    [
      `        icon={<T3Wordmark className="size-4 text-icon-muted" aria-hidden />}`,
      `        icon={<T3Wordmark className="size-4 text-icon-muted" data-work-tool-mark="" aria-hidden />}`,
    ],
    [
      `    const modelName = model ? getTriggerDisplayModelName(model, provider?.driver) : selection.model;`,
      `    const atum = atumProviderName(selection.instanceId, provider?.driver ?? "acpRegistry");
    const modelName =
      atum && !model?.isCustom
        ? (atumModelDisplayName(selection.model) ?? atum)
        : model
          ? getTriggerDisplayModelName(model, provider?.driver)
          : selection.model;`,
    ],
    [
      `  const label =
    providerModel !== undefined
      ? getTriggerDisplayModelName(providerModel, entry?.driverKind)
      : model !== undefined && model.length > 0
        ? model
        : (entry?.displayName ?? props.instanceId);`,
      `  const atum = atumProviderName(props.instanceId, entry?.driverKind ?? "acpRegistry");
  const label =
    providerModel !== undefined
      ? getTriggerDisplayModelName(providerModel, entry?.driverKind)
      : model !== undefined && model.length > 0
        ? atum
          ? (atumModelDisplayName(model) ?? atum)
          : model
        : (entry?.displayName ?? props.instanceId);`,
    ],
  ],

  "components/chat/TimelineWorkEntryRow.tsx": [
    [
      `          <p className="ms-7.5 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
            {item.failure.message}
          </p>`,
      `          <p className="ms-7.5 whitespace-pre-wrap break-words py-1 text-sm leading-relaxed text-foreground/80">
            {item.failure.message?.endsWith("https://openrouter.ai/settings/privacy") ? (
              <>
                {item.failure.message
                  .replace(/\\s+https:\\/\\/openrouter\\.ai\\/settings\\/privacy$/u, "")
                  .trimEnd()}{" "}
                <a
                  className="underline"
                  href="https://openrouter.ai/settings/privacy"
                  rel="noreferrer"
                  target="_blank"
                >
                  {gt\`Open settings\`}
                </a>
              </>
            ) : (
              item.failure.message
            )}
          </p>`,
    ],
  ],

  "components/chat/TimelineWorkGroupRows.tsx": [
    [
      `import { memo, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";`,
      `import { isValidElement, memo, use, useLayoutEffect, useRef, useState, type ReactNode } from "react";`,
    ],
    [
      `import { Spinner } from "../ui/spinner";`,
      `import { Spinner } from "../ui/spinner";
import { AtumAtom } from "../../atum/AtumAtom";
import { timelineRowRenderer } from "../../atum/seams";
import { isAtumWorkBuild, useActiveAtumSurfaceMode } from "../../atum/surfaceMode";`,
    ],
    [
      `  const shimmer = isPreparingWorktree || compacting;`,
      `  const shimmer = isPreparingWorktree || compacting;
  const showAtom = isAtumWorkBuild && compacting && !isPreparingWorktree;`,
    ],
    [
      `          agents ? "min-h-6 items-center" : "h-6 items-baseline px-1",
        )}
      >`,
      `          agents ? "min-h-6 items-center" : "h-6 items-baseline px-1",
        )}
      >
        {showAtom ? <AtumAtom className="self-center" /> : null}`,
    ],
    [
      `      iconNode={
        providerStarting === null ? undefined : (`,
      `      iconNode={
        providerStarting === null ? (
          isAtumWorkBuild ? (
            <AtumAtom />
          ) : undefined
        ) : (`,
    ],
    [
      `              <span className={cn("flex", !highlighted && "opacity-70")}>{iconNode}</span>`,
      `              <span
                className={cn(
                  "flex",
                  !highlighted &&
                    !(isValidElement(iconNode) && iconNode.type === AtumAtom) &&
                    "opacity-70",
                )}
              >
                {iconNode}
              </span>`,
    ],
    [
      `  const ctx = use(TimelineRowCtx);
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  return (
    <WorkGroupHeader
      label={row.summary}`,
      `  const ctx = use(TimelineRowCtx);
  const gt = useGT();
  const mode = useActiveAtumSurfaceMode();
  const serverIcon = useMcpServerIcon(row.toolSourceKey);
  const workLabel = timelineRowRenderer(
    {
      kind: "work-toggle-label",
      summary: row.summary,
      hiddenCount: row.hiddenCount,
      formatLabel: (summary, count) =>
        gt\`\${{ summary }} · \${plural({ count }, { one: part\`\${{ count }} step\`, other: part\`\${{ count }} steps\` })}\`,
    },
    mode,
  );
  return (
    <WorkGroupHeader
      label={typeof workLabel === "string" ? workLabel : row.summary}`,
    ],
  ],

  "components/chat/ProviderModelPicker.tsx": [
    [
      `import {
  ANTIGRAVITY_DEFAULT_MODEL,`,
      `import { atumModelDisplayName, atumProviderName } from "@t3tools/shared/atumModels";
import {
  ANTIGRAVITY_DEFAULT_MODEL,`,
    ],
    [
      `  const activeInstanceId = props.activeInstanceId;
  const selectedInstanceOptions = props.modelOptionsByInstance.get(activeInstanceId) ?? [];
  const selectedModel =
    resolveModelPickerSelectedModel({
      driverKind: activeEntry?.driverKind,
      model: props.model,
      options: selectedInstanceOptions,
    }) ??`,
      `  const activeInstanceId = props.activeInstanceId;
  const activeAtumName = atumProviderName(
    activeInstanceId,
    activeEntry?.driverKind ?? "acpRegistry",
  );
  const reportedAtumModel = activeAtumName
    ? activeEntry?.models.find(
        (model) =>
          model.slug === props.model ||
          model.aliases?.some((alias) => alias.toLowerCase() === props.model.toLowerCase()),
      )
    : undefined;
  const retainedAtumModel =
    activeAtumName && props.model
      ? {
          slug: props.model,
          name: reportedAtumModel?.name ?? atumModelDisplayName(props.model) ?? activeAtumName,
          isUnavailable: !reportedAtumModel || !activeEntry?.enabled || !activeEntry.isAvailable,
        }
      : undefined;
  const selectedInstanceOptions = props.modelOptionsByInstance.get(activeInstanceId) ?? [];
  const selectedModel =
    resolveModelPickerSelectedModel({
      driverKind: activeEntry?.driverKind,
      model: props.model,
      options: selectedInstanceOptions,
    }) ??
    retainedAtumModel ??`,
    ],
    [
      `    return {
      ...selection,
      entry,
      label: model
        ? withUnavailable(getTriggerDisplayModelName(model, entry?.driverKind), model.isUnavailable)
        : selection.model,
      fullLabel: model
        ? withUnavailable(getDisplayModelName(model), model.isUnavailable)
        : selection.model,
    };`,
      `    const managedName = atumProviderName(selection.instanceId, entry?.driverKind ?? "acpRegistry");
    const fallbackLabel = managedName
      ? withUnavailable(atumModelDisplayName(selection.model) ?? managedName, true)
      : selection.model;
    return {
      ...selection,
      entry,
      label: model
        ? withUnavailable(getTriggerDisplayModelName(model, entry?.driverKind), model.isUnavailable)
        : fallbackLabel,
      fullLabel: model
        ? withUnavailable(getDisplayModelName(model), model.isUnavailable)
        : fallbackLabel,
    };`,
    ],
  ],

  "components/mcp/mcpApps.ts": [
    [
      `  {
    id: "hermes-agent",
    name: "Hermes Agent",
    logo: hermesLogo,
    handoff: {
      kind: "commands",
      commands: (url) => [
        // \`add\` signs in on its first connection (30 s by default, too short to get a code);
        // \`login\` would clear that sign-in and need a second code.
        \`hermes mcp add t3code --url \${url} --auth oauth --connect-timeout 315\`,
      ],
    },
    steps: [
      msg("Add t3code under mcp_servers in ~/.hermes/config.yaml, with the URL and auth: oauth."),
      msg("Run hermes mcp login t3code."),
    ],
    note: msg("On a remote host, paste the final URL back when asked."),
    docs: "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp",
  },`,
      `  ...(import.meta.env.VITE_ATUM_WORK_BUILD === "1"
    ? []
    : [
        {
          id: "hermes-agent",
          name: "Hermes Agent",
          logo: hermesLogo,
          handoff: {
            kind: "commands",
            commands: (url) => [
              \`hermes mcp add t3code --url \${url} --auth oauth --connect-timeout 315\`,
            ],
          },
          steps: [
            msg(
              "Add t3code under mcp_servers in ~/.hermes/config.yaml, with the URL and auth: oauth.",
            ),
            msg("Run hermes mcp login t3code."),
          ],
          note: msg("On a remote host, paste the final URL back when asked."),
          docs: "https://hermes-agent.nousresearch.com/docs/user-guide/features/mcp",
        } satisfies McpApp,
      ]),`,
    ],
  ],

  "components/settings/ProviderInstanceCard.tsx": [
    [
      `import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
      `import { atumProviderName } from "@t3tools/shared/atumModels";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
    ],
    [
      `  const displayName =
    instance.displayName?.trim() || driverOption?.label || String(instance.driver);`,
      `  const managedName = atumProviderName(instanceId, instance.driver);
  const displayName =
    managedName ?? (instance.displayName?.trim() || driverOption?.label || String(instance.driver));`,
    ],
    [
      `                value={instance.displayName ?? ""}
                onCommit={updateDisplayName}`,
      `                value={managedName ?? instance.displayName ?? ""}
                readOnly={managedName !== undefined}
                onCommit={updateDisplayName}`,
    ],
  ],

  "components/settings/AuthorizedClientsSettings.tsx": [
    [
      `  AuthDiagnosticsReadScope,
  AuthOrchestrationReadScope,`,
      `  AuthDiagnosticsReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,`,
    ],
    [
      `                  <T>This client can create or revoke access for other devices.</T>
                </p>
              ) : null}`,
      `                  <T>This client can create or revoke access for other devices.</T>
                </p>
              ) : null}
              {selectedScopes.includes(AuthOrchestrationOperateScope) ? (
                <p className="text-xs text-muted-foreground">
                  <T>
                    In Atum Work, threads this client starts or messages may read your connected
                    Google account and Atum chats.
                  </T>
                </p>
              ) : null}`,
    ],
  ],

  "components/settings/SourceControlAppSignInSettings.tsx": [
    [
      `  const m = useMessages();
  const gt = useGT();`,
      `  const m = useMessages();
  const gt = useGT();
  const workBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1";
  const appName = workBuild ? gt\`GitHub app account\` : appSignIn.appName;`,
    ],
    [
      `    label: \`sign out of \${appSignIn.appName}\`,`,
      `    label: \`sign out of \${appName}\`,`,
    ],
    [
      `  const [state, setState] = useState<SignInState>({ status: "idle" });`,
      `  const [state, setState] = useState<SignInState>({ status: "idle" });
  if (workBuild && !signedIn) return null;`,
    ],
    [
      `        <AppMark signedIn={signedIn} />
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-medium text-foreground">{appSignIn.appName}</p>`,
      `        {workBuild ? null : <AppMark signedIn={signedIn} />}
        <div className="min-w-0 flex-1 space-y-0.5">
          <p className="text-sm font-medium text-foreground">{appName}</p>`,
    ],
    [
      `      {signedIn ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">`,
      `      {signedIn && !workBuild ? (
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1 border-t border-border bg-muted/40 px-3 py-2 text-xs text-muted-foreground">`,
    ],
  ],

  "components/settings/CodexSetupSection.tsx": [
    [
      `import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
      `import { openProviderSignIn, prepareWorkCodexSignIn } from "./workProviderSignIn";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
    ],
    [
      `        if (receivingCallback.current === authorizationUrl) {
          await ensureLocalApi().shell.openExternal(authorizationUrl);
          return;
        }`,
      `        if (receivingCallback.current === authorizationUrl) {
          await openProviderSignIn("codex", authorizationUrl);
          return;
        }`,
    ],
    [
      `      } else {
        await ensureLocalApi().shell.openExternal(authorizationUrl);
      }`,
      `      } else {
        await openProviderSignIn("codex", authorizationUrl);
      }`,
    ],
    [
      `  const signIn = async (methodId: string, signal: AbortSignal) => {
    if (pendingRef.current) return;`,
      `  const signIn = async (methodId: string, signal: AbortSignal) => {
    if (pendingRef.current) return;
    if (!(await prepareWorkCodexSignIn()) || signal.aborted) {
      if (!signal.aborted) setError(gt\`ChatGPT is not ready to connect in Work. Try again.\`);
      return;
    }`,
    ],
    [
      `              onClick={() => void ensureLocalApi().shell.openExternal(url)}`,
      `              onClick={() => void openPage(url, auth?.flowId ?? null, false)}`,
    ],
  ],

  "components/settings/SettingsSidebarNav.tsx": [
    [
      `import { workspaceAreaProps } from "../../lib/workspaceFocus";`,
      `import { workspaceAreaProps } from "../../lib/workspaceFocus";
import { hostsSettingsFrame } from "../../atum/hostSettings";`,
    ],
    [
      `  const navArea = workspaceAreaProps("settings-nav", 0, gt\`Settings sections\`);`,
      `  const hosted = hostsSettingsFrame();
  const navArea = workspaceAreaProps(
    "settings-nav",
    0,
    hosted ? gt\`Work preferences sections\` : gt\`Settings sections\`,
  );`,
    ],
    [
      `                placeholder={gt\`Search\`}
                aria-label={gt\`Search settings\`}`,
      `                placeholder={hosted ? gt\`Search Work preferences\` : gt\`Search\`}
                aria-label={hosted ? gt\`Search Work preferences\` : gt\`Search settings\`}`,
    ],
    [
      `                        ref={compactSearchButtonRef}
                        aria-label={gt\`Search settings\`}`,
      `                        ref={compactSearchButtonRef}
                        aria-label={hosted ? gt\`Search Work preferences\` : gt\`Search settings\`}`,
    ],
  ],

  "components/settings/ProviderModelsSection.tsx": [
    [
      `import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";`,
      `import { type CustomModelDefinition, normalizeCustomModelSlug } from "@t3tools/shared/model";
import {
  atumModelDisplayName,
  atumProviderName,
  atumUpstreamModelId,
  projectAtumModels,
} from "@t3tools/shared/atumModels";`,
    ],
    [
      `export function ProviderModelsSection({
  instanceId,
  driverKind,
  models,`,
      `export function ProviderModelsSection({
  instanceId,
  driverKind,
  models: reportedModels,`,
    ],
    [
      `  const gt = useGT();
  const [input, setInput] = useState("");`,
      `  const gt = useGT();
  const managedName = atumProviderName(instanceId, driverKind);
  const models = managedName ? projectAtumModels(reportedModels) : reportedModels;
  const [input, setInput] = useState("");`,
    ],
    [
      `  const unreportedFavoriteModels = favoriteModels.flatMap((slug): ServerProviderModel[] =>
    reportedSlugs.has(slug) ? [] : [{ slug, name: slug, isCustom: false, capabilities: null }],
  );`,
      `  const unreportedFavoriteModels = favoriteModels.flatMap((slug): ServerProviderModel[] =>
    reportedSlugs.has(slug)
      ? []
      : [
          {
            slug,
            name: managedName ? (atumModelDisplayName(slug) ?? managedName) : slug,
            isCustom: false,
            capabilities: null,
          },
        ],
  );`,
    ],
    [
      `      <ProviderModelRow
        key={\`\${instanceId}:\${model.slug}\`}
        model={model}`,
      `      <ProviderModelRow
        key={\`\${instanceId}:\${model.slug}\`}
        model={model}
        displayId={managedName && !model.isCustom ? atumUpstreamModelId(model.slug) : model.slug}`,
    ],
    [
      `const ProviderModelRow = memo(function ProviderModelRow({
  model,
  isHidden,`,
      `const ProviderModelRow = memo(function ProviderModelRow({
  model,
  displayId,
  isHidden,`,
    ],
    [
      `}: {
  readonly model: ServerProviderModel;
  readonly isHidden: boolean;`,
      `}: {
  readonly model: ServerProviderModel;
  readonly displayId: string | undefined;
  readonly isHidden: boolean;`,
    ],
    [
      `              {model.name !== model.slug ? (
                <code className="font-mono text-2xs text-muted-foreground">{model.slug}</code>
              ) : null}`,
      `              {displayId && model.name !== displayId ? (
                <code className="font-mono text-2xs text-muted-foreground">{displayId}</code>
              ) : null}`,
    ],
    [
      `          {model.name !== model.slug ? (
            <code className="truncate font-mono text-2xs text-muted-foreground/70">
              {model.slug}
            </code>
          ) : null}`,
      `          {displayId && model.name !== displayId ? (
            <code className="truncate font-mono text-2xs text-muted-foreground/70">
              {displayId}
            </code>
          ) : null}`,
    ],
  ],

  "components/settings/ThemeSettings.tsx": [
    [
      `import { ThemeWireframe } from "./ThemeWireframe";`,
      `import { ThemeWireframe } from "./ThemeWireframe";
import { appearanceModeCopy } from "~/atum/appearanceModeCopy";
import { hostGovernsAppearance } from "~/atum/shellMaterial";`,
    ],
    [
      `            aria-label={
              mode === "system"
                ? gt\`Follow the system appearance\`
                : mode === "light"
                  ? gt\`Use light mode\`
                  : gt\`Use dark mode\`
            }`,
      `            aria-label={appearanceModeCopy(mode, gt).ariaLabel}`,
    ],
    [
      `              {mode === "system" ? gt\`System\` : mode === "light" ? gt\`Light\` : gt\`Dark\`}`,
      `              {appearanceModeCopy(mode, gt).label}`,
    ],
    [
      `      <h3 className="flex min-h-7 items-center px-3 text-base font-semibold text-foreground sm:px-4">
        {setting("color-scheme").title}
      </h3>
      {renderModeTiles()}`,
      `      {import.meta.env.VITE_ATUM_WORK_BUILD === "1" && hostGovernsAppearance() ? null : (
        <>
          <h3 className="flex min-h-7 items-center px-3 text-base font-semibold text-foreground sm:px-4">
            {setting("color-scheme").title}
          </h3>
          {renderModeTiles()}
        </>
      )}`,
    ],
  ],

  "components/settings/settingsSearch.ts": [
    [
      `/** Sidebar order. A group with a hidden heading is set apart on screen by space alone. */`,
      `const CONNECTIONS_GROUP_HEADING = msg("Connections");
const ATUM_CONNECTIONS_GROUP_HEADING = msg("Machines & access");

/** Sidebar order. A group with a hidden heading is set apart on screen by space alone. */`,
    ],
    [
      `    heading: msg("Connections"),
    paths: ["/settings/connections", "/settings/access", "/settings/secrets"],`,
      `    heading: CONNECTIONS_GROUP_HEADING,
    paths: ["/settings/connections", "/settings/access", "/settings/secrets"],`,
    ],
    [
      `export function settingsNavGroups(
  hasSecretProvidersEnvironment: boolean,
  hasMcpGatewayEnvironment: boolean,
) {
  return NAV_GROUPS_BY_AVAILABILITY[
    \`\${hasSecretProvidersEnvironment ? 1 : 0}\${hasMcpGatewayEnvironment ? 1 : 0}\`
  ]!;
}`,
      `export function settingsNavGroups(
  hasSecretProvidersEnvironment: boolean,
  hasMcpGatewayEnvironment: boolean,
  atumWorkBuild = import.meta.env.VITE_ATUM_WORK_BUILD === "1",
) {
  const key = \`\${hasSecretProvidersEnvironment ? 1 : 0}\${hasMcpGatewayEnvironment ? 1 : 0}\`;
  return (atumWorkBuild ? ATUM_NAV_GROUPS_BY_AVAILABILITY : NAV_GROUPS_BY_AVAILABILITY)[key]!;
}`,
    ],
    [
      `  "00": navGroupsWithout(new Set(["/settings/secrets", "/settings/tools"])),
};`,
      `  "00": navGroupsWithout(new Set(["/settings/secrets", "/settings/tools"])),
};
const withAtumGroupHeadings = (groups: ReturnType<typeof navGroupsWithout>) =>
  groups.map((group) =>
    group.heading === CONNECTIONS_GROUP_HEADING
      ? { ...group, heading: ATUM_CONNECTIONS_GROUP_HEADING }
      : group,
  );
const ATUM_NAV_GROUPS_BY_AVAILABILITY: Readonly<
  Record<string, ReturnType<typeof navGroupsWithout>>
> = {
  "11": withAtumGroupHeadings(NAV_GROUPS_BY_AVAILABILITY["11"]!),
  "10": withAtumGroupHeadings(NAV_GROUPS_BY_AVAILABILITY["10"]!),
  "01": withAtumGroupHeadings(NAV_GROUPS_BY_AVAILABILITY["01"]!),
  "00": withAtumGroupHeadings(NAV_GROUPS_BY_AVAILABILITY["00"]!),
};`,
    ],
    [
      `  {
    id: "usage-providers",`,
      `  {
    id: "provider-fallback",
    title: msg("When a plan runs out"),
    to: "/settings/providers",
    searchTerms: [
      msg("switch provider fallback order usage limit plan runs out automatic chatgpt claude"),
    ],
  },
  {
    id: "usage-providers",`,
    ],
    [
      `  return items.filter(
    (item) =>
      (isElectron || item.desktopOnly !== true) &&`,
      `  return items.filter(
    (item) =>
      (import.meta.env.VITE_ATUM_WORK_BUILD !== "1" ||
        (item.id !== "mobile-app" && item.id !== "cli-command")) &&
      (isElectron || item.desktopOnly !== true) &&`,
    ],
  ],

  "components/settings/ProviderAuthTerminal.tsx": [
    [
      `import { ensureLocalApi } from "../../localApi";`,
      `import { openProviderSignIn } from "./workProviderSignIn";`,
    ],
    [
      `export default function ProviderAuthTerminal({
  output,
  outputOffset,
  onResponse,
}: {
  readonly output: string;`,
      `export default function ProviderAuthTerminal({
  driver,
  output,
  outputOffset,
  onResponse,
}: {
  readonly driver: string;
  readonly output: string;`,
    ],
    [
      `        if (/^https?:\\/\\//i.test(url))
          void ensureLocalApi()
            .shell.openExternal(url)
            .catch(() => setError(gt\`Could not open the provider link.\`));`,
      `        if (/^https?:\\/\\//i.test(url))
          void openProviderSignIn(driver, url).catch(() =>
            setError(gt\`Could not open the provider link.\`),
          );`,
    ],
  ],

  "components/settings/ProviderAuthenticationSection.tsx": [
    [
      `import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
      `import { copyProviderSignIn, openProviderSignIn } from "./workProviderSignIn";
import { thrownErrorMessage } from "@t3tools/client-runtime/errors";`,
    ],
    [
      `    const pending = requiresConsent && !window.desktopBridge ? window.open("", "_blank") : null;`,
      `    const pending =
      requiresConsent && !window.desktopBridge && !window.atumWork
        ? window.open("", "_blank")
        : null;`,
    ],
    [
      `      else await ensureLocalApi().shell.openExternal(url);`,
      `      else await openProviderSignIn(provider.driver, url);`,
    ],
    [
      `                      // Copy during the click to retain clipboard activation; consent must still be
                      // recorded before use.
                      const copied = writeTextToClipboard(url, {
                        target: "Provider sign-in link",
                        unavailableMessage: msg(
                          "Clipboard API is unavailable while copying Provider sign-in link.",
                        ),
                        failureMessage: msg(
                          "Failed to copy Provider sign-in link to the clipboard.",
                        ),
                      });
                      void (async () => {
                        await copied;
                        if (interaction?.type === "browser" && interaction.requiresConsent)
                          await send({ type: "browser", action: "accept" });
                      })().catch(() => setError(gt\`Could not copy the sign-in link.\`));`,
      `                      void copyProviderSignIn(provider.driver, url)
                        .then(async () => {
                          setError(null);
                          if (interaction?.type === "browser" && interaction.requiresConsent)
                            await send({ type: "browser", action: "accept" });
                        })
                        .catch(() => setError(gt\`Could not copy the sign-in link.\`));`,
    ],
    [
      `                <ProviderAuthTerminal
                  key={\`\${auth?.flowId}:\${interaction.id}\`}`,
      `                <ProviderAuthTerminal
                  driver={provider.driver}
                  key={\`\${auth?.flowId}:\${interaction.id}\`}`,
    ],
  ],

  "components/sidebar/updateEverything.logic.ts": [
    [
      `    // Service launchers only accept newer versions, so leaving for an older release is manual.`,
      `    if (import.meta.env.VITE_ATUM_WORK_BUILD === "1" && move.selfUpdate === "boot-service") {
      skip(resolve(msg("update the Work installation on that host")));
      continue;
    }
    // Service launchers only accept newer versions, so leaving for an older release is manual.`,
    ],
  ],

  "components/sidebar/SidebarProjectFolderHeader.tsx": [
    [
      `import { cn } from "~/lib/utils";`,
      `import { cn } from "~/lib/utils";
import { useWorkLanguage } from "../../atum/workProjects";`,
    ],
    [
      `  const { group, collapsed, hiddenThreads } = props;`,
      `  const { group, collapsed, hiddenThreads } = props;
  const work = useWorkLanguage();
  const newLabel = work
    ? gt\`New session in \${{ project: group.displayName }}\`
    : gt\`New thread in \${{ project: group.displayName }}\`;`,
    ],
    [
      `              aria-label={gt\`New thread in \${{ project: group.displayName }}\`}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={
            <>
              <T>
                New thread in <Var>{group.displayName}</Var>
              </T>
            </>
          }`,
      `              aria-label={newLabel}
              onClick={() => props.onNewThread(group)}
            />
          }
          label={newLabel}`,
    ],
  ],

  "components/sidebar/SidebarProjectScopeMenu.tsx": [
    [
      `import { CheckIcon, FolderIcon, FolderPlusIcon, ListFilterIcon, SettingsIcon } from "lucide-react";`,
      `import { cn } from "~/lib/utils";
import { isAtumWorkBuild } from "~/atum/surfaceMode";
import {
  CheckIcon,
  FolderIcon,
  FolderPlusIcon,
  FunnelIcon,
  ListFilterIcon,
  SettingsIcon,
} from "lucide-react";`,
    ],
    [
      `        {scopedProjectGroups.length > 1 ? (`,
      `        {isAtumWorkBuild ? (
          <FunnelIcon
            className={cn("size-4", scopedProjectGroups.length > 0 && "fill-current")}
            data-atum-project-filter={scopedProjectGroups.length > 0 ? "on" : "off"}
          />
        ) : scopedProjectGroups.length > 1 ? (`,
    ],
  ],

  "components/sidebar/SidebarThreadRow.tsx": [
    [
      `import { getTriggerDisplayModelName } from "../chat/providerIconUtils";`,
      `import { getThreadModelLabel } from "~/atum/threadModelLabel";
import { sidebarRowFilter } from "~/atum/seams";
import { isAtumWorkBuild, useActiveAtumSurfaceMode } from "~/atum/surfaceMode";`,
    ],
    [
      `  const driverKind = providerEntry?.driverKind ?? null;
  const worktreePath = thread.worktreePath?.trim();`,
      `  const driverKind = providerEntry?.driverKind ?? null;
  const atumSurfaceMode = useActiveAtumSurfaceMode();
  const codeDetails = !(isAtumWorkBuild && sidebarRowFilter(atumSurfaceMode)?.hideCodeBadges);
  const worktreePath = codeDetails ? thread.worktreePath?.trim() : undefined;`,
    ],
    [
      `          supportsMultiplePullRequests && thread.pullRequests.length > 0 ? (`,
      `          codeDetails && supportsMultiplePullRequests && thread.pullRequests.length > 0 ? (`,
    ],
    [
      `        {thread.branch ? (
          <div className="flex min-w-0 items-center gap-2">`,
      `        {codeDetails && thread.branch ? (
          <div className="flex min-w-0 items-center gap-2">`,
    ],
    [`        {branchMismatch ? (`, `        {codeDetails && branchMismatch ? (`],
    [`        {terminalStatus ? (`, `        {codeDetails && terminalStatus ? (`],
    [
      `export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const gt = useGT();
  const messages = useMessages();`,
      `export const SidebarThreadRow = memo(function SidebarThreadRow(props: SidebarThreadRowProps) {
  const gt = useGT();
  const messages = useMessages();
  const atumSurfaceMode = useActiveAtumSurfaceMode();
  const codeBadges = !(isAtumWorkBuild && sidebarRowFilter(atumSurfaceMode)?.hideCodeBadges);`,
    ],
    [
      `  const linkedPullRequestStatus = useLinkedThreadPullRequestWithSupport(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus,`,
      `  const linkedPullRequestStatus = useLinkedThreadPullRequestWithSupport(
    thread.environmentId,
    thread.linkedPullRequest,
    leaseLiveStatus && codeBadges,`,
    ],
    [
      `  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : formatModelSlugName(thread.modelSelection.model);`,
      `  const modelLabel = getThreadModelLabel({
    model: thread.modelSelection.model,
    instanceId: modelInstanceId,
    models: providerEntry?.models,
    driverKind: providerEntry?.driverKind,
  });`,
    ],
    [
      `  const prBadge =
    prBadgeShape?.kind === "stack" || pr || currentLinkedPr ? (`,
      `  const prBadge =
    codeBadges && (prBadgeShape?.kind === "stack" || pr || currentLinkedPr) ? (`,
    ],
    [
      `  const issueBadge =
    (thread.issues?.length ?? 0) > 0 ? (`,
      `  const issueBadge =
    codeBadges && (thread.issues?.length ?? 0) > 0 ? (`,
    ],
    [
      `      case "branch":
        if (!checkoutThread.branch) return null;`,
      `      case "branch":
        if (!codeBadges || !checkoutThread.branch) return null;`,
    ],
    [
      `      case "terminals":
        return runningTerminalIds.length > 0 ? terminalStatusIcon : null;`,
      `      case "terminals":
        return codeBadges && runningTerminalIds.length > 0 ? terminalStatusIcon : null;`,
    ],
    [
      `  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
}) {
  const messages = useMessages();`,
      `  onFileDropThreads: (threadRef: ScopedThreadRef, files: File[]) => void;
}) {
  const messages = useMessages();
  const atumSurfaceMode = useActiveAtumSurfaceMode();
  const codeBadges = !(isAtumWorkBuild && sidebarRowFilter(atumSurfaceMode)?.hideCodeBadges);`,
    ],
    [
      `  const selectedModel = providerEntry?.models.find(
    (model) => model.slug === thread.modelSelection.model,
  );
  const modelLabel = selectedModel
    ? getTriggerDisplayModelName(selectedModel, providerEntry?.driverKind)
    : thread.modelSelection.model;`,
      `  const modelLabel = getThreadModelLabel({
    model: thread.modelSelection.model,
    instanceId: modelInstanceId,
    models: providerEntry?.models,
    driverKind: providerEntry?.driverKind,
  });`,
    ],
    [
      `            aria-describedby={\`\${props.resultId}-pr\`}`,
      `            aria-describedby={codeBadges ? \`\${props.resultId}-pr\` : undefined}`,
    ],
    [
      `            <span id={\`\${props.resultId}-pr\`} className="contents">
              <ThreadSearchPullRequestNumber
                thread={thread}
                query={props.searchQuery}
                enabled={leaseLiveStatus}
                settled={props.isSettled}
              />
            </span>`,
      `            {codeBadges ? (
              <span id={\`\${props.resultId}-pr\`} className="contents">
                <ThreadSearchPullRequestNumber
                  thread={thread}
                  query={props.searchQuery}
                  enabled={leaseLiveStatus}
                  settled={props.isSettled}
                />
              </span>
            ) : null}`,
    ],
  ],

  "components/workflows/WorkflowInbox.tsx": [
    [
      `          description={
            <T>
              A workflow ties agents, code, schedules and questions to you into one run that
              survives restarts. Write one under{" "}
              <button
                type="button"
                className="underline underline-offset-2 hover:text-foreground"
                onClick={onOpenDefinitions}
              >
                Definitions
              </button>
              , or ask an agent to.{" "}
              <a
                href={WORKFLOWS_GUIDE_URL}
                target="_blank"
                rel="noreferrer"
                className="underline underline-offset-2 hover:text-foreground"
              >
                Read the guide
              </a>
            </T>
          }`,
      `          description={
            import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? (
              <T>
                A workflow ties agents, code, schedules and questions to you into one run that
                survives restarts. Write one under{" "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={onOpenDefinitions}
                >
                  Definitions
                </button>
                , or ask an agent to.
              </T>
            ) : (
              <T>
                A workflow ties agents, code, schedules and questions to you into one run that
                survives restarts. Write one under{" "}
                <button
                  type="button"
                  className="underline underline-offset-2 hover:text-foreground"
                  onClick={onOpenDefinitions}
                >
                  Definitions
                </button>
                , or ask an agent to.{" "}
                <a
                  href={WORKFLOWS_GUIDE_URL}
                  target="_blank"
                  rel="noreferrer"
                  className="underline underline-offset-2 hover:text-foreground"
                >
                  Read the guide
                </a>
              </T>
            )
          }`,
    ],
  ],

  "hooks/useTheme.ts": [
    [
      `} from "../themePalette";`,
      `} from "../themePalette";
import { resolveHostGovernedThemeHalf } from "../atum/hostGovernedTheme";
import { hostGovernsAppearance } from "../atum/shellMaterial";`,
    ],
    [
      `let lastAppliedTheme: ThemeSnapshot | null = null;`,
      `let lastAppliedTheme: (ThemeSnapshot & { hostGoverned: boolean }) | null = null;`,
    ],
    [
      `function isThemePreferenceMode(value: string | null): value is ThemePreferenceMode {`,
      `function isHostGovernedAppearance(): boolean {
  return import.meta.env.VITE_ATUM_WORK_BUILD === "1" && hostGovernsAppearance();
}

function isThemePreferenceMode(value: string | null): value is ThemePreferenceMode {`,
    ],
    [
      `  const { theme, resolvedTheme, themeHalves } = snapshot;
  if (lastAppliedTheme === snapshot) {
    syncDesktopTheme(snapshot);
    return;
  }

  if (suppressTransitions) {
    document.documentElement.classList.add("no-transitions");
  }
  applyThemePalette(resolveThemeHalf(theme, themeHalves, resolvedTheme), resolvedTheme);
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  lastAppliedTheme = snapshot;`,
      `  const hostGoverned = isHostGovernedAppearance();
  const { theme, resolvedTheme, themeHalves } = snapshot;
  if (
    lastAppliedTheme?.theme === theme &&
    lastAppliedTheme.resolvedTheme === resolvedTheme &&
    lastAppliedTheme.systemDark === snapshot.systemDark &&
    lastAppliedTheme.followSystem === snapshot.followSystem &&
    lastAppliedTheme.appearanceMode === snapshot.appearanceMode &&
    lastAppliedTheme.hostGoverned === hostGoverned &&
    themeHalvesSignature(lastAppliedTheme.themeHalves) === themeHalvesSignature(themeHalves)
  ) {
    syncDesktopTheme(snapshot);
    return;
  }

  if (suppressTransitions) {
    document.documentElement.classList.add("no-transitions");
  }
  const paletteTheme = hostGoverned
    ? resolveHostGovernedThemeHalf(theme, themeHalves, resolvedTheme)
    : resolveThemeHalf(theme, themeHalves, resolvedTheme);
  applyThemePalette(paletteTheme, resolvedTheme);
  document.documentElement.classList.toggle("dark", resolvedTheme === "dark");
  lastAppliedTheme = { ...snapshot, hostGoverned };`,
    ],
    [
      `  const appearanceMode = readAppearanceModePreference(theme, onReadFailure);
  const followSystem = appearanceMode === "system";
  const systemDark = followSystem ? getSystemDark() : false;
  const themeHalves = readStoredThemeHalves(onReadFailure);

  const resolvedTheme = resolveThemeAppearance(
    theme,
    systemDark,
    followSystem,
    appearanceMode,
    themeHalves,
  );`,
      `  const hostGoverned = isHostGovernedAppearance();
  const appearanceMode = hostGoverned
    ? "system"
    : readAppearanceModePreference(theme, onReadFailure);
  const followSystem = appearanceMode === "system";
  const systemDark = followSystem ? getSystemDark() : false;
  const themeHalves = readStoredThemeHalves(onReadFailure);

  const resolvedTheme: ThemeAppearance = hostGoverned
    ? systemDark
      ? "dark"
      : "light"
    : resolveThemeAppearance(theme, systemDark, followSystem, appearanceMode, themeHalves);`,
    ],
  ],
};
