import { useBroadcastMode } from "~/hooks/useBroadcastMode";
import { type ServerLifecycleWelcomePayload } from "@t3tools/contracts";
import { installAtumWorkCommands } from "../atum/workCommands";
import {
  scopedProjectKey,
  scopeProjectRef,
  scopeThreadRef,
} from "@t3tools/client-runtime/environment";
import {
  Outlet,
  Link,
  redirect,
  createRootRoute,
  type ErrorComponentProps,
  useLocation,
  useNavigate,
  useRouter,
} from "@tanstack/react-router";
import { errorDisplayMessage } from "@t3tools/client-runtime/errors";
import { type M, msg, T, useGT, useMessages, Var } from "gt-react";
import { CheckIcon, CopyIcon } from "lucide-react";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { APP_DISPLAY_NAME, APP_VERSION } from "../branding";
import { AtumStartupReport } from "../atum/StartupReport";
import { AtumPeerEnvironmentSync } from "../atum/peerEnvironments";
import { AppSidebarLayout } from "../components/AppSidebarLayout";
import { CommandPalette } from "../components/CommandPalette";
import { CustomSnoozeDialogHost, UseInAnotherAppDialogHost } from "../components/LazyRootDialogs";
import { AddProjectToMachineDialogHost } from "../components/AddProjectToMachineDialog";
import { ThreadHandoffDialogHost } from "../components/chat/ThreadHandoffDialog";
import { ThreadGroupDialogHost } from "../components/ThreadGroupDialog";
import { ThreadPopoutHost } from "../components/ThreadPopoutHost";
import { GuestShareDialogHost } from "../components/chat/GuestShareControls";
import { ThreadWorkspaceDialogHost } from "../components/chat/ThreadWorkspaceDialog";
import { ConfirmDialogHost } from "../components/ConfirmDialogHost";
import { WorktreeLayoutApprovalDialogHost } from "../components/WorktreeLayoutApprovalDialogHost";
import { DevReplayHost } from "../components/DevReplayHost";
import { FirstRunGate } from "../components/onboarding/FirstRunGate";
import { ConnectOnboardingDialog } from "../components/cloud/ConnectOnboardingDialog";
import { RelayClientInstallDialog } from "../components/cloud/RelayClientInstallDialog";
import { SshPasswordPromptDialog } from "../components/desktop/SshPasswordPromptDialog";
import { SnapShotCoordinator } from "../components/desktop/SnapShotCoordinator";
import { DesktopAppActivationCoordinator } from "../components/desktop/DesktopAppActivationCoordinator";
import { DesktopWebLinkCoordinator } from "../components/desktop/DesktopWebLinkCoordinator";
import { RunningThreadKeepAlive } from "../components/desktop/RunningThreadKeepAlive";
import { ReopenClosedViewShortcut } from "../components/ReopenClosedViewShortcut";
import { isShellLessPage } from "../components/sidebar/mainAppLocation";
import { ProjectCloneToastCoordinator } from "../components/ProjectCloneToastCoordinator";
import { ConnectDeviceApprovalCoordinator } from "../components/ConnectDeviceApprovalCoordinator";
import { ChatGptWelcomeCoordinator } from "../components/settings/ChatGptWelcomeCoordinator";
import { ThemeEditorHost } from "../components/settings/ThemeEditorHost";
import { useCopyToClipboard } from "../hooks/useCopyToClipboard";
import { Button } from "../components/ui/button";
import { StandalonePage, StandalonePageHeader } from "../components/ui/standalone-page";
import { SharedTooltipProvider } from "../components/ui/shared-tooltip";
import { AnchoredToastProvider, ToastProvider } from "../components/ui/toast";
import { isElectron } from "../env";
import { useClientSettings } from "../hooks/useSettings";
import {
  deriveLogicalProjectKeyFromSettings,
  derivePhysicalProjectKeyFromPath,
  selectProjectGroupingSettings,
} from "@t3tools/client-runtime/state/project-grouping";
import { useUiStateStore } from "../uiStateStore";
import { configureClientTracing } from "../observability/clientTracing";
import { resolveInitialServerAuthGateState } from "../environments/primary";
import { GUEST_PAGE_PATH } from "../guestPage";
import { hasHostedPairingRequest, isHostedStaticApp } from "../hostedPairing";
import { useHostedPromptLinkLanding } from "../components/promptLinks/HostedPromptLinkLanding";
import { isLocalEnvironmentDisabled } from "../localEnvironment";
import { useAtomValue } from "@effect/atom-react";
import { appAtomRegistry } from "../rpc/atomRegistry";
import { primaryServerConfigAtom, primaryServerWelcomeAtom } from "../state/server";
import {
  readProject,
  readThreadShell,
  readThreadShells,
  useQuietThreadShell,
} from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import {
  type ColdOpenAutoLandedTarget,
  isThreadRoutePathname,
  isThreadRouteSnapshotAuthoritative,
  resolveColdOpenBootstrapThreadId,
  stepColdOpenAutoLandedTarget,
} from "../threadRoutes";

import { getDesktopSnapShotBridge } from "../lib/desktopSnapShot";
import { isChunkLoadError } from "../lib/chunkReloadGuard";
import { shouldResumeSnapShotSetupOnStartup } from "../lib/snapShotSetupResume";

// Confirming a hosted pairing link strips its token from the URL, which reloads the routes; the
// page must stay on its result instead of falling through to the hosted app.
let hostedPairingPageOpened = false;

export const Route = createRootRoute({
  beforeLoad: async ({ location }) => {
    if (location.pathname !== "/pair") hostedPairingPageOpened = false;
    // Guest links open on the owner's tunnel host in a browser with no T3 session, and must
    // not trigger pairing or an environment connection.
    if (location.pathname === GUEST_PAGE_PATH) {
      return {
        authGateState: {
          status: "guest",
        } as const,
      };
    }

    if (
      location.pathname === "/pair" &&
      (hostedPairingPageOpened || hasHostedPairingRequest(new URL(window.location.href)))
    ) {
      hostedPairingPageOpened = true;
      return {
        authGateState: {
          status: "hosted-pairing",
        } as const,
      };
    }

    if (isLocalEnvironmentDisabled() || isHostedStaticApp(new URL(window.location.href))) {
      return {
        authGateState: {
          status: "hosted-static",
        } as const,
      };
    }

    const authGateState = await resolveInitialServerAuthGateState();
    if (authGateState.status === "authenticated") {
      // Idempotent, so every navigation can ask for it.
      void configureClientTracing();
    }
    if (
      authGateState.status === "authenticated" &&
      getDesktopSnapShotBridge() &&
      shouldResumeSnapShotSetupOnStartup() &&
      location.pathname !== "/settings/snap-shot"
    ) {
      throw redirect({ to: "/settings/snap-shot", replace: true });
    }
    return {
      authGateState,
    };
  },
  component: RootRouteView,
  errorComponent: RootRouteErrorView,
  notFoundComponent: RootRouteNotFoundView,
  head: () => ({
    meta: [{ name: "title", content: APP_DISPLAY_NAME }],
  }),
});

function RootRouteNotFoundView() {
  return (
    <main className="flex min-h-0 min-w-0 flex-1 items-center justify-center p-6">
      <div className="flex max-w-sm flex-col items-center gap-4 text-center">
        <h1 className="text-lg font-medium text-foreground">
          <T>Page not found</T>
        </h1>
        <p className="text-sm text-muted-foreground">
          <T>
            This link doesn't point to a page in <Var>{APP_DISPLAY_NAME}</Var>. Go home to choose a
            project or start a thread.
          </T>
        </p>
        <Button render={<Link to="/" replace />}>
          <T>Go home</T>
        </Button>
      </div>
    </main>
  );
}

function RootRouteView() {
  useBroadcastMode(window);
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Gives the native theme a mode and the Atum host its band commands.
  useEffect(() => {
    if (import.meta.env.VITE_ATUM_WORK_BUILD !== "1") return;
    if (!document.documentElement.dataset.atumMode) {
      document.documentElement.dataset.atumMode = "work";
    }
    return installAtumWorkCommands(router);
  }, [router]);
  // Above every branch: app services raise toasts for the whole page, so the surface they write to
  // must not unmount when the root switches branches (for example /welcome to the app shell).
  return (
    <ToastProvider>
      <AnchoredToastProvider>
        {/* One tooltip for every trigger in the app: mounting a tooltip per trigger made opening a
            thread, panel or message pay for tooltips nobody hovers. */}
        <SharedTooltipProvider>
          <RootRouteBranch />
        </SharedTooltipProvider>
      </AnchoredToastProvider>
    </ToastProvider>
  );
}

function RootRouteBranch() {
  const pathname = useLocation({ select: (location) => location.pathname });
  const { authGateState } = Route.useRouteContext();
  const primaryEnvironmentAuthenticated = authGateState.status === "authenticated";
  // A sync IPC read; the setting only changes across a relaunch.
  const [localEnvironmentDisabled] = useState(isLocalEnvironmentDisabled);
  const isWelcome = /^\/welcome\/?$/.test(pathname);
  // Once true, stays true: a visit to /welcome means the bootstrap already chose a route.
  const [returningFromWelcome, setReturningFromWelcome] = useState(isWelcome);
  if (isWelcome && !returningFromWelcome) setReturningFromWelcome(true);
  const hostedPromptLinkLanding = useHostedPromptLinkLanding(
    authGateState.status === "hosted-static",
  );

  if (isShellLessPage(pathname)) return <Outlet />;

  // Handle links before onboarding redirects lose them.
  if (hostedPromptLinkLanding !== null) {
    return hostedPromptLinkLanding;
  }

  if (authGateState.status !== "authenticated" && authGateState.status !== "hosted-static") {
    return <Outlet />;
  }

  // Settings can reopen /welcome mid-session, so it mounts everything the app does except the
  // first-run gate and the event router, whose first navigation would leave the page.
  const appHosts = (
    <>
      {/* Pairing links confirm through ConfirmDialogHost, so this mounts alongside it. */}
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <DesktopWebLinkCoordinator />
      ) : null}
      {isElectron ? <RunningThreadKeepAlive /> : null}
      <RelayClientInstallDialog />
      <ConnectOnboardingDialog />
      <SshPasswordPromptDialog />
      <SnapShotCoordinator />
      <ReopenClosedViewShortcut />
      {/* Each of these draws in the window the user works in when it opens: see DialogWindow. */}
      <ConfirmDialogHost />
      <WorktreeLayoutApprovalDialogHost />
      <CustomSnoozeDialogHost />
      <ThreadGroupDialogHost />
      <GuestShareDialogHost />
      <ThreadHandoffDialogHost />
      <ThreadWorkspaceDialogHost />
      <ProjectCloneToastCoordinator />
      <ConnectDeviceApprovalCoordinator />
      <AddProjectToMachineDialogHost />
      <UseInAnotherAppDialogHost />
      {import.meta.env.DEV && primaryEnvironmentAuthenticated ? <DevReplayHost /> : null}
    </>
  );
  const appShell = (
    <CommandPalette>
      {/* Setup starts with an empty workspace, so the Welcome page has no thread list. */}
      <AppSidebarLayout showSidebar={!isWelcome}>
        <Outlet />
      </AppSidebarLayout>
      {/* Beside the layout, so a pop-out does not read the main window's sidebar state. */}
      <ThreadPopoutHost />
    </CommandPalette>
  );

  return (
    <>
      {import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? <AtumStartupReport /> : null}
      {import.meta.env.VITE_ATUM_WORK_BUILD === "1" ? <AtumPeerEnvironmentSync /> : null}
      <ChatGptWelcomeCoordinator />
      {/* Outside the Welcome/app branch: leaving Welcome remounts that subtree, which would drop
          an activation in flight, such as the one that opens a project from Welcome. */}
      {primaryEnvironmentAuthenticated || localEnvironmentDisabled ? (
        <DesktopAppActivationCoordinator />
      ) : null}
      {isWelcome ? (
        <>
          {appHosts}
          {appShell}
        </>
      ) : (
        <FirstRunGate
          enabled={import.meta.env.VITE_ATUM_WORK_BUILD !== "1" && primaryEnvironmentAuthenticated}
          hostedStatic={authGateState.status === "hosted-static"}
        >
          {appHosts}
          {primaryEnvironmentAuthenticated ? (
            <EventRouter skipInitialBootstrapNavigation={returningFromWelcome} />
          ) : null}
          {appShell}
        </FirstRunGate>
      )}
      {/* Above both shells and the router, so drafts survive navigation, including to /welcome. */}
      <ThemeEditorHost />
    </>
  );
}

function RootRouteErrorView({ error }: ErrorComponentProps) {
  useBroadcastMode(window);
  const router = useRouter();
  const gt = useGT();
  const message = errorMessage(error, useMessages()) ?? gt`An unexpected router error occurred.`;
  // Router pathname rather than window.location: desktop uses hash history, where the window path is always "/".
  const pathname = useLocation({ select: (location) => location.pathname });
  const report = errorReport(error, pathname);
  const restoreBundledFrontend = window.desktopBridge?.isCustomFrontend?.()
    ? window.desktopBridge.restoreBundledFrontend
    : undefined;

  return (
    <StandalonePage>
      <StandalonePageHeader title={gt`Something went wrong.`} description={message} />

      <div className="mt-5 flex flex-wrap gap-2">
        <Button
          size="sm"
          onClick={() =>
            isChunkLoadError(error) ? window.location.reload() : void router.invalidate()
          }
        >
          <T>Try again</T>
        </Button>
        <Button size="sm" variant="outline" onClick={() => window.location.reload()}>
          <T>Reload app</T>
        </Button>
        {restoreBundledFrontend ? (
          <Button size="sm" variant="outline" onClick={() => void restoreBundledFrontend()}>
            <T>Use bundled frontend</T>
          </Button>
        ) : null}
        <CopyErrorButton report={report} />
      </div>

      <div className="mt-5 overflow-hidden rounded-lg border border-border/70 bg-background/55">
        <p className="px-3 py-1.5 text-xs font-medium text-muted-foreground">
          <T>Error report</T>
        </p>
        <pre className="max-h-64 overflow-auto border-t border-border/70 bg-background/80 px-3 py-2 text-xs whitespace-pre-wrap text-foreground/85">
          {report}
        </pre>
      </div>
    </StandalonePage>
  );
}

function CopyErrorButton({ report }: { report: string }) {
  const { copyToClipboard, isCopied } = useCopyToClipboard({
    target: {
      target: "error-report",
      unavailableMessage: msg("Clipboard API is unavailable while copying error-report."),
      failureMessage: msg("Failed to copy error-report to the clipboard."),
    },
  });
  const gt = useGT();

  return (
    <Button size="sm" variant="outline" onClick={() => copyToClipboard(report)}>
      {isCopied ? <CheckIcon className="text-success" /> : <CopyIcon />}
      {isCopied ? gt`Copied` : gt`Copy error`}
    </Button>
  );
}

function errorMessage(error: unknown, m: M): string | null {
  const detail = errorDisplayMessage(error, m);
  if (detail !== null) return detail;

  if (typeof error === "string" && error.trim().length > 0) {
    return error;
  }

  return null;
}

function errorDetails(error: unknown): string {
  if (error instanceof Error) {
    return error.stack ?? error.message;
  }

  if (typeof error === "string") {
    return error;
  }

  try {
    return JSON.stringify(error, null, 2);
  } catch {
    // oxlint-disable-next-line t3code/no-untranslated-copy -- error report pasted into bug reports
    return "No additional error details are available.";
  }
}

const MAX_ERROR_CAUSE_DEPTH = 5;

// Use only pathname to keep query tokens off the clipboard.
function errorReport(error: unknown, pathname: string): string {
  const lines = [
    `${APP_DISPLAY_NAME} ${APP_VERSION}`,
    `Path: ${pathname}`,
    `Time: ${new Date().toISOString()}`,
    "",
    errorDetails(error),
  ];
  let cause = error instanceof Error ? error.cause : undefined;
  for (let depth = 0; cause !== undefined && depth < MAX_ERROR_CAUSE_DEPTH; depth += 1) {
    lines.push("", "Caused by:", errorDetails(cause));
    cause = cause instanceof Error ? cause.cause : undefined;
  }
  return lines.join("\n");
}

export function EventRouter({
  skipInitialBootstrapNavigation,
}: {
  readonly skipInitialBootstrapNavigation: boolean;
}) {
  const navigate = useNavigate();
  const pathname = useLocation({ select: (loc) => loc.pathname });
  const projectGroupingSettings = useClientSettings(selectProjectGroupingSettings);
  const serverWelcome = useAtomValue(primaryServerWelcomeAtom);
  const readPathname = useEffectEvent(() => pathname);
  const handledBootstrapThreadIdRef = useRef<string | null>(null);
  const handledAutoLandedSettledKeyRef = useRef<string | null>(null);
  const skipInitialBootstrapNavigationRef = useRef(skipInitialBootstrapNavigation);
  const [autoLandedBootstrapTarget, setAutoLandedBootstrapTarget] =
    useState<ColdOpenAutoLandedTarget | null>(null);
  const [pendingSettledRedirect, setPendingSettledRedirect] = useState<{
    readonly target: ColdOpenAutoLandedTarget;
    readonly shell: NonNullable<ReturnType<typeof useQuietThreadShell>>;
  } | null>(null);
  const autoLandedRef =
    autoLandedBootstrapTarget === null
      ? null
      : scopeThreadRef(autoLandedBootstrapTarget.environmentId, autoLandedBootstrapTarget.threadId);
  const autoLandedShell = useQuietThreadShell(autoLandedRef);
  const autoLandedShellStatus = useEnvironmentShellStatus(
    autoLandedBootstrapTarget?.environmentId ?? null,
  );
  const welcomeShellStatus = useEnvironmentShellStatus(
    serverWelcome?.environment.environmentId ?? null,
  );
  const readWelcomeShellAuthoritative = useEffectEvent(() =>
    isThreadRouteSnapshotAuthoritative(welcomeShellStatus),
  );

  const autoLandedStep = stepColdOpenAutoLandedTarget({
    target: autoLandedBootstrapTarget,
    pathname,
    shellIsAuthoritative: isThreadRouteSnapshotAuthoritative(autoLandedShellStatus),
    shell: autoLandedShell,
  });
  if (autoLandedStep.nextTarget !== autoLandedBootstrapTarget) {
    setAutoLandedBootstrapTarget(autoLandedStep.nextTarget);
  }
  if (autoLandedStep.settledTargetToRedirect !== null && autoLandedShell !== null) {
    setPendingSettledRedirect({
      target: autoLandedStep.settledTargetToRedirect,
      shell: autoLandedShell,
    });
  } else if (
    pendingSettledRedirect !== null &&
    !isThreadRoutePathname(
      pathname,
      scopeThreadRef(
        pendingSettledRedirect.target.environmentId,
        pendingSettledRedirect.target.threadId,
      ),
    )
  ) {
    setPendingSettledRedirect(null);
  }

  const handleWelcome = useEffectEvent((payload: ServerLifecycleWelcomePayload | null) => {
    if (!payload) return;

    void (async () => {
      if (!payload.bootstrapProjectId) {
        return;
      }
      const serverConfig = appAtomRegistry.get(primaryServerConfigAtom);
      const bootstrapProject = readProject(
        scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
      );
      const bootstrapProjectKey =
        (bootstrapProject
          ? deriveLogicalProjectKeyFromSettings(bootstrapProject, projectGroupingSettings)
          : null) ??
        (serverConfig?.cwd
          ? derivePhysicalProjectKeyFromPath(payload.environment.environmentId, serverConfig.cwd)
          : null) ??
        scopedProjectKey(
          scopeProjectRef(payload.environment.environmentId, payload.bootstrapProjectId),
        );
      useUiStateStore.getState().setProjectExpanded(bootstrapProjectKey, true);

      if (!payload.bootstrapThreadId) {
        return;
      }

      if (readPathname() !== "/") {
        return;
      }
      if (skipInitialBootstrapNavigationRef.current) {
        skipInitialBootstrapNavigationRef.current = false;
        handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
        return;
      }
      if (handledBootstrapThreadIdRef.current === payload.bootstrapThreadId) {
        return;
      }
      const environmentId = payload.environment.environmentId;
      const bootstrapShellWasAuthoritative = readWelcomeShellAuthoritative();
      const bootstrapThread = readThreadShell(
        scopeThreadRef(environmentId, payload.bootstrapThreadId),
      );
      const targetThreadId = resolveColdOpenBootstrapThreadId({
        environmentId,
        projectId: payload.bootstrapProjectId,
        bootstrapThreadId: payload.bootstrapThreadId,
        bootstrapThread,
        threads: readThreadShells(),
      });
      handledBootstrapThreadIdRef.current = payload.bootstrapThreadId;
      if (targetThreadId === null) {
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId,
          threadId: targetThreadId,
        },
        replace: true,
      });
      if (bootstrapThread === null || !bootstrapShellWasAuthoritative) {
        setAutoLandedBootstrapTarget({
          environmentId,
          projectId: payload.bootstrapProjectId,
          threadId: targetThreadId,
        });
      }
    })().catch(() => undefined);
  });

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- expands the bootstrap project in the UI store and navigates the router on a server welcome
  useEffect(() => {
    handleWelcome(serverWelcome);
  }, [serverWelcome]);

  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- if an older server's auto-landed bootstrap thread turns out to be settled once its shell hydrates, redirect once to an active thread or clean draft
  useEffect(() => {
    if (pendingSettledRedirect === null) return;
    const { target, shell } = pendingSettledRedirect;
    const key = `${target.environmentId}:${target.threadId}`;
    if (handledAutoLandedSettledKeyRef.current === key) return;
    handledAutoLandedSettledKeyRef.current = key;
    const fallbackThreadId = resolveColdOpenBootstrapThreadId({
      environmentId: target.environmentId,
      projectId: target.projectId,
      bootstrapThreadId: target.threadId,
      bootstrapThread: shell,
      threads: readThreadShells(),
    });
    if (fallbackThreadId !== null) {
      void navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: target.environmentId,
          threadId: fallbackThreadId,
        },
        replace: true,
      });
    } else {
      void navigate({ to: "/", replace: true });
    }
  }, [navigate, pendingSettledRedirect]);

  return null;
}
