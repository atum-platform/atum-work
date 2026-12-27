import { scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ProjectId,
  ServerLifecycleWelcomePayload,
  ThreadId,
} from "@t3tools/contracts";
import { useNavigate, useRouter } from "@tanstack/react-router";
import { useEffect, useEffectEvent, useRef, useState } from "react";

import { readThreadShell, readThreadShells, useQuietThreadShell } from "../state/entities";
import { useEnvironmentShellStatus } from "../state/shell";
import { isThreadRoutePathname, isThreadRouteSnapshotAuthoritative } from "../threadRoutes";
import {
  type ColdOpenAutoLandedTarget,
  resolveColdOpenBootstrapThreadId,
  stepColdOpenAutoLandedTarget,
} from "./coldOpenBootstrap";
import { AtumPeerEnvironmentSync } from "./peerEnvironments";
import { AtumStartupReport } from "./StartupReport";
import { installAtumWorkCommands } from "./workCommands";

export function useAtumRootCommands(): void {
  const router = useRouter();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Gives the native theme a mode and the Atum host its band commands.
  useEffect(() => {
    if (import.meta.env.VITE_ATUM_WORK_BUILD !== "1") return;
    if (!document.documentElement.dataset.atumMode) {
      document.documentElement.dataset.atumMode = "work";
    }
    return installAtumWorkCommands(router);
  }, [router]);
}

export function AtumRootOverlays() {
  if (import.meta.env.VITE_ATUM_WORK_BUILD !== "1") return null;
  return (
    <>
      <AtumStartupReport />
      <AtumPeerEnvironmentSync />
    </>
  );
}

export function useAtumColdOpenBootstrap(input: {
  readonly pathname: string;
  readonly serverWelcome: ServerLifecycleWelcomePayload | null;
}) {
  const navigate = useNavigate();
  const { pathname, serverWelcome } = input;
  const handledAutoLandedSettledKeyRef = useRef<string | null>(null);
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

  const navigateBootstrapThread = useEffectEvent(
    async (args: {
      readonly environmentId: EnvironmentId;
      readonly projectId: ProjectId;
      readonly bootstrapThreadId: ThreadId;
    }) => {
      const bootstrapShellWasAuthoritative = readWelcomeShellAuthoritative();
      const bootstrapThread = readThreadShell(
        scopeThreadRef(args.environmentId, args.bootstrapThreadId),
      );
      const targetThreadId = resolveColdOpenBootstrapThreadId({
        environmentId: args.environmentId,
        projectId: args.projectId,
        bootstrapThreadId: args.bootstrapThreadId,
        bootstrapThread,
        threads: readThreadShells(),
      });
      if (targetThreadId === null) {
        return;
      }
      await navigate({
        to: "/$environmentId/$threadId",
        params: {
          environmentId: args.environmentId,
          threadId: targetThreadId,
        },
        replace: true,
      });
      if (bootstrapThread === null || !bootstrapShellWasAuthoritative) {
        setAutoLandedBootstrapTarget({
          environmentId: args.environmentId,
          projectId: args.projectId,
          threadId: targetThreadId,
        });
      }
    },
  );

  return { navigateBootstrapThread };
}
