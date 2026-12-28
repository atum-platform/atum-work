import { scopedThreadKey, scopeThreadRef } from "@t3tools/client-runtime/environment";
import type {
  EnvironmentId,
  ModelSelection,
  ProjectId,
  RunId,
  RuntimeMode,
  ScopedThreadRef,
  ServerConfig,
  ThreadId,
} from "@t3tools/contracts";
import type { AtumSurfaceMode } from "@t3tools/shared/workSettings";
import { useGT } from "gt-react";
import { useEffect, useLayoutEffect, useState } from "react";

import type { DraftId } from "../../composerDraftStore";
import { atumDraftOverlayStyle } from "../bannerAnchor";
import { atumOpenThreadFrom, offerAtumOpenThread } from "../openThread";
import { offerAtumRightPanel } from "../rightPanel";
import { filterPanelSurfaces, panelSurfaceFilter, threadViewStateSync } from "../seams";
import {
  isAtumWorkBuild,
  useAtumSurfaceModeController,
  workModeDisabledShortcuts,
} from "../surfaceMode";
import { useWorkStarter } from "../useWorkStarter";
import { useAtumWorkCapabilities } from "../workCapabilities";
import { syncWorkDraftDefault } from "../workDraftDefault";
import {
  applyWorkPanelOpenRequest,
  applyWorkPanelRenamed,
  useWorkFileViewStore,
} from "../workPanel";
import { subscribeWorkPanelStream } from "../workPanelStreamStore";
import { useWorkLanguage } from "../workProjects";
import { useWorkMachinePresence } from "../WorkMachinePicker";
import { useAutoswitchCoversLimit } from "../../components/chat/ComposerAutoswitch";

export {
  atumDraftOverlayStyle,
  filterPanelSurfaces,
  isAtumWorkBuild,
  panelSurfaceFilter,
  useAtumSurfaceModeController,
  useAutoswitchCoversLimit,
  useWorkMachinePresence,
  workModeDisabledShortcuts,
};

export function useAtumWorkPanelSubscription(routeThreadDetailRef: ScopedThreadRef | null) {
  const workPanelEnvironmentId = routeThreadDetailRef?.environmentId ?? null;
  const workPanelThreadId = routeThreadDetailRef?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Subscribes to the dedicated Work panel stream to forward Work panel open/rename events into the right panel store.
  useLayoutEffect(() => {
    if (workPanelEnvironmentId === null || workPanelThreadId === null) return;
    const targetRef = scopeThreadRef(workPanelEnvironmentId, workPanelThreadId);
    return subscribeWorkPanelStream(targetRef, (state) => {
      if (state.latestWorkPanelOpenRequest !== undefined) {
        applyWorkPanelOpenRequest(targetRef, state.latestWorkPanelOpenRequest);
      }
      if (state.latestWorkPanelRenamedEvent !== undefined) {
        applyWorkPanelRenamed(targetRef, state.latestWorkPanelRenamedEvent);
      }
    });
  }, [workPanelEnvironmentId, workPanelThreadId]);
}

export function useAtumDraftTitleOverride(): string | undefined {
  const gt = useGT();
  const workLanguage = useWorkLanguage();
  return workLanguage ? gt`New session` : undefined;
}

export function useAtumHostDraftDefaultSync(input: {
  readonly isLocalDraftThread: boolean;
  readonly draftId: DraftId | null;
  readonly selection: ModelSelection | null | undefined;
}) {
  const useHostDefault = isAtumWorkBuild && Boolean(globalThis.window?.atumWork);
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- updates an inherited draft seed when the desktop's provider probe changes the default
  useLayoutEffect(() => {
    if (useHostDefault && input.isLocalDraftThread && input.draftId !== null && input.selection) {
      syncWorkDraftDefault(input.draftId, input.selection);
    }
  }, [useHostDefault, input.isLocalDraftThread, input.draftId, input.selection]);
}

export function useAtumChatModeAndPanelSync(input: {
  readonly activeProjectId: ProjectId | null;
  readonly environmentId: EnvironmentId;
  readonly embedded: boolean;
  readonly backgroundThread: boolean;
  readonly routeThreadDetailRef: ScopedThreadRef | null;
}) {
  const atumMode = useAtumSurfaceModeController(
    input.activeProjectId,
    input.environmentId,
    !input.embedded && !input.backgroundThread,
  );
  const atumWork = atumMode.mode === "work";
  const panelReady = useWorkFileViewStore(
    (state) =>
      !atumWork ||
      !input.routeThreadDetailRef ||
      state.hydratedThreads[scopedThreadKey(input.routeThreadDetailRef)] === true,
  );
  const workPanelEnvironmentId = input.routeThreadDetailRef?.environmentId ?? null;
  const workPanelThreadId = input.routeThreadDetailRef?.threadId ?? null;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Attaches W1b server-backed thread view-state sync via the S-1 seam in Work mode (no-op in Code mode).
  useLayoutEffect(() => {
    if (input.embedded || workPanelEnvironmentId === null || workPanelThreadId === null) return;
    return threadViewStateSync(
      scopeThreadRef(workPanelEnvironmentId, workPanelThreadId),
      atumMode.mode,
    )?.attach();
  }, [input.embedded, workPanelEnvironmentId, workPanelThreadId, atumMode.mode]);
  const hostNamesThread =
    isAtumWorkBuild &&
    atumWork &&
    !input.embedded &&
    globalThis.window?.atumWork?.hostsThreadTitle === true;
  return { atumMode, atumWork, panelReady, hostNamesThread };
}

export function useAtumHostChromeOffers(input: {
  readonly embedded: boolean;
  readonly backgroundThread: boolean;
  readonly hasActiveProject: boolean;
  readonly rightPanelOpen: boolean;
  readonly toggleRightPanel: () => void;
  readonly title: string | undefined;
  readonly activeProjectIsScratch: boolean;
  readonly projectTitle: string | undefined;
  readonly branch: string | null;
}) {
  const gt = useGT();
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- offers the right panel to the Atum host's title-bar toggle
  useEffect(() => {
    if (!isAtumWorkBuild || input.embedded || input.backgroundThread || !input.hasActiveProject) {
      return;
    }
    return offerAtumRightPanel({
      open: input.rightPanelOpen,
      toggle: input.toggleRightPanel,
    });
  }, [
    input.embedded,
    input.backgroundThread,
    input.hasActiveProject,
    input.rightPanelOpen,
    input.toggleRightPanel,
  ]);

  const repo = input.activeProjectIsScratch ? gt`No project` : input.projectTitle;
  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- names the open thread in the Atum host's title bar
  useEffect(() => {
    if (!isAtumWorkBuild || input.embedded || input.backgroundThread) return;
    return offerAtumOpenThread(
      atumOpenThreadFrom({
        title: input.title,
        repo,
        branch: input.branch,
      }),
    );
  }, [input.embedded, input.backgroundThread, input.title, repo, input.branch]);
}

export function useAtumWorkStarters(input: {
  readonly atumWork: boolean;
  readonly isDraftHeroState: boolean;
  readonly activeProjectIsScratch: boolean;
  readonly embedded: boolean;
  readonly environmentId: EnvironmentId;
  readonly serverConfig: Pick<ServerConfig, "environment"> | null | undefined;
  readonly canOperate: boolean;
  readonly thread: ScopedThreadRef;
  readonly projectId: ProjectId | undefined;
  readonly runtimeMode: RuntimeMode;
  readonly readModel: () => ModelSelection | null | undefined;
  readonly isCurrentThread: () => boolean;
}) {
  const capabilities = useAtumWorkCapabilities(input.environmentId, input.serverConfig);
  const showWorkStarters =
    input.atumWork &&
    input.isDraftHeroState &&
    input.activeProjectIsScratch &&
    !input.embedded &&
    capabilities.workStarters === true;
  const [workProjectSlot, setWorkProjectSlot] = useState<HTMLElement | null>(null);
  const workStarter = useWorkStarter({
    shown: showWorkStarters,
    canOperate: input.canOperate,
    thread: input.thread,
    projectId: input.projectId,
    runtimeMode: input.runtimeMode,
    readModel: () => input.readModel() ?? undefined,
    isCurrentThread: input.isCurrentThread,
  });
  return { showWorkStarters, workProjectSlot, setWorkProjectSlot, workStarter };
}

export function findAtumDeliverableRun<
  TRun extends {
    readonly id: RunId;
    readonly threadId: ThreadId;
    readonly status: string;
    readonly workDeliverableId?: string | undefined;
  },
>(atumWork: boolean, runs: ReadonlyArray<TRun> | undefined): TRun | undefined {
  if (!atumWork || runs === undefined) return undefined;
  for (let i = runs.length - 1; i >= 0; i -= 1) {
    const run = runs[i];
    if (run && run.status === "completed" && run.workDeliverableId !== undefined) {
      return run;
    }
  }
  return undefined;
}

export function resolveAtumModeCommand(atumMode: {
  readonly mode: AtumSurfaceMode;
  readonly setMode: (mode: AtumSurfaceMode) => Promise<void> | void;
}): () => boolean | void {
  return () => {
    if (!isAtumWorkBuild) return false;
    void atumMode.setMode(atumMode.mode === "work" ? "code" : "work");
  };
}
