/**
 * Wave 7 strict anchor-verified seam patches for:
 * - `apps/web/src/components/ChatView.tsx` (dropping modified upstream files in `apps/web/src/` to 0!)
 * - Repo-relative `packages/client-runtime/src/connection/driver.ts` (preserving `vi.mock` module IDs)
 * - Repo-relative `packages/client-runtime/src/operations/commands.ts` (preserving `vi.mock` module IDs)
 */
export const TRANSFORM_PATCHES_WAVE7 = {
  "state/browserTraceUpload.ts": [
    [
      'import { environmentSession } from "./session";',
      'import { AuthOrchestrationOperateScope } from "@t3tools/contracts";\nimport { environmentSession, sessionHasScope } from "./session";',
    ],
    [
      "  const connection = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);",
      "  if (!sessionHasScope(get(environmentSession.sessionStateAtom(id)), AuthOrchestrationOperateScope)) return null;\n  const connection = AsyncResult.getOrElse(get(environmentCatalog.stateAtom(id)), () => null);",
    ],
  ],
  "components/chat/useProviderWorkspaceSnapshotRefresh.ts": [
    [
      'import { serverEnvironment } from "../../state/server";',
      'import { AuthOrchestrationOperateScope } from "@t3tools/contracts";\nimport { useEnvironmentScope } from "../../state/session";\nimport { serverEnvironment } from "../../state/server";',
    ],
    [
      "  const atom =\n    environmentId && gitCwd && instanceId",
      "  const canOperate = useEnvironmentScope(environmentId, AuthOrchestrationOperateScope);\n  const atom =\n    canOperate && environmentId && gitCwd && instanceId",
    ],
  ],
  "components/ChatView.tsx": [
    [
      'import { ScrollToEndButton, WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";\n',
      'import { WorkspaceFileDropOverlay } from "./chat/TimelineOverlays";\nimport {\n  atumDraftOverlayStyle,\n  filterPanelSurfaces,\n  findAtumDeliverableRun,\n  isAtumWorkBuild,\n  panelSurfaceFilter,\n  resolveAtumModeCommand,\n  useAtumChatModeAndPanelSync,\n  useAtumDraftTitleOverride,\n  useAtumHostChromeOffers,\n  useAtumHostDraftDefaultSync,\n  useAtumWorkPanelSubscription,\n  useAtumWorkStarters,\n  useAutoswitchCoversLimit,\n  useWorkMachinePresence,\n  workModeDisabledShortcuts,\n} from "../atum/overrides/chatViewHooks";\nimport {\n  AtumDeliverableReceiptSlot,\n  AtumHostNamedHeaderSlot,\n  AtumWorkMachinePickerStrip,\n  AtumWorkPetOverlay,\n  AtumWorkProjectSlot,\n  PeerMachineStatus,\n  WorkSessionChips,\n  WorkThreadDetailsPanel,\n} from "../atum/overrides/ChatViewWorkSlots";\nimport {\n  ChatComposer,\n  ChatRightPanel,\n  DraftHeroHeadline,\n  ScrollToEndButton,\n  useComposerSend,\n  usePendingThreadRequests,\n} from "../atum/overrides/patchedExports";\n',
    ],
    ['import { useComposerSend } from "./chat/useComposerSend";\n', ""],
    ['import { usePendingThreadRequests } from "./chat/usePendingThreadRequests";\n', ""],
    [
      'import type { UsageLimitSourceSnapshots } from "@t3tools/contracts";\n',
      'import type { RunId, UsageLimitSourceSnapshots } from "@t3tools/contracts";\n',
    ],
    [
      'import { ChatComposer, type ChatComposerHandle } from "./chat/ChatComposer";\n',
      'import type { ChatComposerHandle } from "./chat/ChatComposer";\n',
    ],
    ['import { DraftHeroHeadline } from "./chat/DraftHeroHeadline";\n', ""],
    ['import { ChatRightPanel } from "./chat/ChatRightPanel";\n', ""],
    [
      '      embedded?: SideChatParentPanel;\n      routeKind: "server";\n      draftId?: never;\n',
      '      embedded?: SideChatParentPanel;\n      routeKind: "server";\n      relayRunId?: RunId | undefined;\n      draftId?: never;\n',
    ],
    [
      '      embedded?: never;\n      routeKind: "draft";\n      draftId: DraftId;\n',
      '      embedded?: never;\n      routeKind: "draft";\n      relayRunId?: never;\n      draftId: DraftId;\n',
    ],
    [
      "    forceExpandedMobileComposer = false,\n    embedded: parentPanel,\n  } = props;\n",
      "    forceExpandedMobileComposer = false,\n    embedded: parentPanel,\n    relayRunId,\n  } = props;\n",
    ],
    [
      "  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);\n  const serverProjection = serverThreadProjection?.projection ?? null;\n",
      "  const serverThreadProjection = useQuietThreadProjection(routeThreadDetailRef);\n  const workPanelRef = canOperateThread ? routeThreadDetailRef : null;\n  useAtumWorkPanelSubscription(workPanelRef);\n  const serverProjection = serverThreadProjection?.projection ?? null;\n",
    ],
    [
      "  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;\n  const localDraftThread = draftThread\n    ? buildLocalDraftThread(\n        threadId,\n        draftThread,\n        (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??\n          NO_PROVIDER_MODEL_SELECTION,\n        messages,\n      )\n    : undefined;\n",
      "  const draftFallback = draftModelResolution?.fallback ? draftModelResolution : null;\n  const atumDraftTitleOverride = useAtumDraftTitleOverride();\n  const localDraftThread = draftThread\n    ? {\n        ...buildLocalDraftThread(\n          threadId,\n          draftThread,\n          (draftFallback ? draftFallback.selection : draftDefaultModelSelection) ??\n            NO_PROVIDER_MODEL_SELECTION,\n          messages,\n        ),\n        ...(atumDraftTitleOverride ? { title: atumDraftTitleOverride } : {}),\n      }\n    : undefined;\n",
    ],
    [
      "  const canResume =\n    serverProjection !== null &&\n    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);\n",
      "  const canResume =\n    relayRunId === undefined &&\n    serverProjection !== null &&\n    canResumeThread(serverProjection, resumableRunId, hasHeldQueuedRuns);\n",
    ],
    [
      "  const runtimeMode =\n    composerRuntimeMode ??\n    (isServerThread ? activeThread?.runtimeMode : undefined) ??\n    defaultRuntimeMode;\n  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;\n",
      "  const runtimeMode =\n    (relayRunId === undefined ? composerRuntimeMode : undefined) ??\n    (isServerThread ? activeThread?.runtimeMode : undefined) ??\n    defaultRuntimeMode;\n  const isLocalDraftThread = !isServerThread && localDraftThread !== undefined;\n  useAtumHostDraftDefaultSync({\n    isLocalDraftThread,\n    draftId,\n    selection: draftFallback ? draftFallback.selection : draftDefaultModelSelection,\n  });\n",
    ],
    [
      "  const logicalProjectEnvironments = useLogicalProjectEnvironments(\n    activeProject,\n    activeProjectIsScratch && draftId !== null,\n  );\n",
      "  const projectMachines = useLogicalProjectEnvironments(\n    activeProject,\n    activeProjectIsScratch && draftId !== null,\n  );\n  const workMachinePresence = useWorkMachinePresence(\n    projectMachines,\n    activeThread?.environmentId ?? null,\n  );\n  const logicalProjectEnvironments = workMachinePresence.environments;\n",
    ],
    [
      "  } = usePendingThreadRequests({\n    environmentId,\n    activeThreadId,\n    serverProjection,\n    supportsQuestionAttachments,\n",
      "  } = usePendingThreadRequests({\n    environmentId,\n    activeThreadId,\n    serverProjection,\n    relayRunId,\n    supportsQuestionAttachments,\n",
    ],
    [
      '  const activeRunPreparing = activeActivityRun?.status === "preparing";\n  const sendQueuesBehindSetup =\n    isServerThread && (activeRunPreparing || activeActivityRun?.status === "starting");\n',
      '  const assistantWorkRunning =\n    activeThreadId?.startsWith("work-learning-") === true &&\n    (phase === "running" || phase === "connecting");\n  const activeRunPreparing = activeActivityRun?.status === "preparing";\n  const sendQueuesBehindSetup =\n    isServerThread &&\n    !assistantWorkRunning &&\n    (activeRunPreparing || activeActivityRun?.status === "starting");\n',
    ],
    [
      "  const keybindings = useAtomValue(primaryServerKeybindingsAtom);\n  const backgroundThread = use(BackgroundThreadContext);\n  const ownerDocument = view.document;\n",
      "  const keybindings = useAtomValue(primaryServerKeybindingsAtom);\n  const backgroundThread = use(BackgroundThreadContext);\n  const {\n    atumMode,\n    atumWork,\n    panelReady: workPanelSynced,\n    hostNamesThread,\n  } = useAtumChatModeAndPanelSync({\n    activeProjectId: activeProject?.id ?? null,\n    environmentId,\n    embedded,\n    backgroundThread,\n    routeThreadDetailRef: workPanelRef,\n  });\n  // Without a sync the Work panel was never hydrated, so it stays closed until access arrives.\n  const panelReady =\n    workPanelSynced && (canOperateThread || !atumWork || routeThreadDetailRef === null);\n  const ownerDocument = view.document;\n",
    ],
    [
      "  const showComposerContextStrip =\n    !embedded &&\n    shouldShowComposerContextStrip({\n      isDraftHeroState,\n      persistInActiveThreads: settings.persistComposerContextStrip,\n      hasActiveProject: activeProject !== null && !showProviderSubagentBar,\n      isGitRepo,\n      showEnvironmentIndicator: showComposerEnvironmentIndicator,\n    });\n",
      "  const composerHasMachineContext =\n    Boolean(activeThread) && activeProject !== null && !showProviderSubagentBar;\n  const showComposerContextStrip =\n    !embedded &&\n    !atumWork &&\n    (shouldShowComposerContextStrip({\n      isDraftHeroState,\n      persistInActiveThreads: settings.persistComposerContextStrip,\n      hasActiveProject: activeProject !== null && !showProviderSubagentBar,\n      isGitRepo,\n      showEnvironmentIndicator: showComposerEnvironmentIndicator,\n    }) ||\n      (composerHasMachineContext && workMachinePresence.hasUnavailablePeers));\n  const showWorkMachinePicker =\n    !embedded && atumWork && composerHasMachineContext && workMachinePresence.pickerVisible;\n",
    ],
    [
      "  const canInterruptRunningThread =\n    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);\n  const onInterrupt = async () => {\n    if (\n      !activeThread ||\n      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)\n    )\n      return;\n    const result = await interruptThreadTurn({\n      environmentId,\n      input: { threadId: activeThread.id },\n    });\n",
      '  const canInterruptRunningThread =\n    canOperateThread && deriveCanInterruptRunningThread(activeThread !== undefined, activeRuntime);\n  const liveWorkRunId = atumWork\n    ? (activeRuntime?.activeRunId ??\n      (activeActivityRun?.status === "waiting" ? activeActivityRun.runId : undefined))\n    : undefined;\n  const onInterrupt = async () => {\n    if (\n      !activeThread ||\n      !readEnvironmentScope(activeThread.environmentId, AuthOrchestrationOperateScope)\n    )\n      return;\n    const runId = relayRunId ?? liveWorkRunId;\n    const result = await interruptThreadTurn({\n      environmentId: activeThread.environmentId,\n      input: {\n        threadId: activeThread.id,\n        ...(runId === undefined ? {} : { runId }),\n      },\n    });\n',
    ],
    [
      "  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(\n    limitRecoveryRun !== null && activeThreadShell !== null\n",
      "  const autoswitchCoversLimit = useAutoswitchCoversLimit({\n    environmentId,\n    threadRef: isServerThread ? routeThreadRef : null,\n    instanceEntries: providerInstanceEntries,\n    canResume,\n  });\n  const limitRecoveryBanner = useUsageLimitRecoveryBannerItem(\n    limitRecoveryRun !== null && activeThreadShell !== null && !autoswitchCoversLimit\n",
    ],
    [
      "    commands: {\n      ...terminalShortcuts,\n      ...rightPanelShortcuts,\n      ...threadLifecycleShortcuts,\n",
      '    commands: {\n      ...(atumWork ? workModeDisabledShortcuts(terminalShortcuts) : terminalShortcuts),\n      "atum.mode.toggle": resolveAtumModeCommand(atumMode),\n      ...rightPanelShortcuts,\n      ...(atumWork ? { "rightPanel.toggleMaximized": () => false } : {}),\n      ...threadLifecycleShortcuts,\n',
    ],
    [
      "  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);\n",
      "  useAtumHostChromeOffers({\n    embedded,\n    backgroundThread,\n    hasActiveProject: activeProject !== null,\n    rightPanelOpen,\n    toggleRightPanel: toggleRightPanelStable,\n    title: activeThread?.title,\n    activeProjectIsScratch,\n    projectTitle: activeProject?.title,\n    branch: activeThreadBranch,\n  });\n  usePasteToFocusComposer(embedded ? null : activeThreadId, composerRef);\n",
    ],
    [
      "  const { onSend, captureDetachedSend } = useComposerSend({\n",
      "  const driveRun = findAtumDeliverableRun(atumWork, serverProjection?.runs);\n  const { onSend, captureDetachedSend } = useComposerSend({\n",
    ],
    [
      "    activeProject,\n    activeProjectIsScratch,\n    activeProjectDefaultModelSelection,\n",
      "    activeProject,\n    activeProjectIsScratch,\n    relayReview: relayRunId !== undefined,\n    activeProjectDefaultModelSelection,\n",
    ],
    [
      "    activeEnvironmentUnavailable,\n    isSendBusy,\n    sendQueuesBehindSetup,\n",
      "    activeEnvironmentUnavailable,\n    isSendBusy: isSendBusy || assistantWorkRunning,\n    sendQueuesBehindSetup,\n",
    ],
    [
      "  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);\n  const onComposerSendStable = useStableCallback(onSend);\n",
      "  const onWorktreeSetupWorkLocallyStable = useStableCallback(onWorktreeSetupWorkLocally);\n  const { showWorkStarters, workProjectSlot, setWorkProjectSlot, workStarter } = useAtumWorkStarters({\n    atumWork,\n    isDraftHeroState,\n    activeProjectIsScratch,\n    embedded,\n    environmentId,\n    serverConfig,\n    canOperate: canOperateThread && !activeEnvironmentUnavailable && !isSendBusy,\n    thread: routeThreadRef,\n    projectId: activeProject?.id,\n    runtimeMode,\n    readModel: () => composerRef.current?.getSendContext().selectedModelSelection,\n    isCurrentThread: () => currentRouteThreadKeyRef.current === routeThreadKey,\n  });\n  const onComposerSendStable = useStableCallback((...args: Parameters<typeof onSend>) => {\n    if (!workStarter.isStarting()) return onSend(...args);\n    return Promise.resolve();\n  });\n",
    ],
    [
      "  const timelineFooter =\n    !hasThreadNow &&\n    threadStatusLine === null &&\n    pendingGuestMessageCount === 0 &&\n    !hasQueuedTurns &&\n    missingWorkspace === null ? (\n      pendingHandoff\n    ) : (\n      <>\n        {pendingHandoff}\n",
      "  const timelineFooter =\n    driveRun === undefined &&\n    !hasThreadNow &&\n    threadStatusLine === null &&\n    pendingGuestMessageCount === 0 &&\n    !hasQueuedTurns &&\n    missingWorkspace === null ? (\n      pendingHandoff\n    ) : (\n      <>\n        <AtumDeliverableReceiptSlot run={driveRun} />\n        {pendingHandoff}\n",
    ],
    [
      "  const rightPanelContent = activeThreadRef ? (\n    <RightPanelSurfaceContent\n      surface={renderedRightPanelSurface}\n",
      "  const rightPanelContent = activeThreadRef ? (\n    <RightPanelSurfaceContent\n      surface={\n        renderedRightPanelSurface && panelSurfaceFilter(renderedRightPanelSurface, atumMode.mode)\n          ? renderedRightPanelSurface\n          : null\n      }\n",
    ],
    [
      "    <PanelLayoutControls\n      {...panelToggleControlProps}\n      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}\n    />\n",
      "    <PanelLayoutControls\n      {...panelToggleControlProps}\n      showThreadPanelControl={!inlineRightPanelOwnsTitleBar}\n      showTerminalControl={!atumWork}\n      showRightPanelControl={!isAtumWorkBuild}\n    />\n",
    ],
    [
      "    <WorkspaceTitlebarControls\n      showMaximizeControl={!shouldUsePlanSidebarSheet}\n",
      "    <WorkspaceTitlebarControls\n      showMaximizeControl={!shouldUsePlanSidebarSheet && !atumWork}\n",
    ],
    [
      '  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);\n\n  const content = (\n    <div\n      ref={setWorkspaceLayoutElement}\n      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"\n    >\n',
      '  const detailsTaskList = embedded ? null : findLatestTaskList(serverProjection);\n  const workPetStage = isAtumWorkBuild && atumWork && !embedded;\n\n  const content = (\n    <div\n      ref={setWorkspaceLayoutElement}\n      className="relative flex min-h-0 min-w-0 flex-1 overflow-hidden bg-background"\n      {...(isAtumWorkBuild && !embedded ? { "data-atum-panel-split": "" } : {})}\n      {...(workPetStage ? { "data-pet-stage-root": "work" } : {})}\n    >\n',
    ],
    [
      "            {inlineRightPanelOwnsTitleBar ? threadPanelHeaderControl : null}\n            <ChatHeader\n",
      "            {inlineRightPanelOwnsTitleBar ? threadPanelHeaderControl : null}\n            {hostNamesThread ? (\n              <AtumHostNamedHeaderSlot\n                isServerThread={isServerThread}\n                activeThreadRef={activeThreadRef}\n              />\n            ) : (\n              <ChatHeader\n",
    ],
    [
      "              {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}\n            />\n          </header>\n",
      "              {...(threadFindEnabled ? { onFindInThread: openThreadFindStable } : {})}\n            />\n            )}\n          </header>\n",
    ],
    [
      "              {showScrollToBottom && !isThreadFindActive && (\n                <ScrollToEndButton\n",
      "              {showScrollToBottom && !isThreadFindActive && (\n                <ScrollToEndButton\n                  petAvoid={workPetStage}\n",
    ],
    [
      '              inert={isRevertingCheckpoint}\n              data-chat-composer-overlay="true"\n              className={\n',
      '              inert={isRevertingCheckpoint}\n              data-chat-composer-overlay="true"\n              style={isDraftHeroState ? atumDraftOverlayStyle : undefined}\n              className={\n',
    ],
    [
      "                          activeProjectRef={activeProjectRef}\n                          activeProjectTitle={activeProject?.title ?? null}\n                        />\n",
      "                          activeProjectRef={activeProjectRef}\n                          activeProjectTitle={activeProject?.title ?? null}\n                          workProjectSlot={workProjectSlot}\n                        />\n",
    ],
    [
      '                  <div\n                    ref={draftHeroComposerAnchorRef}\n                    className="relative z-10"\n',
      '                  <div\n                    ref={draftHeroComposerAnchorRef}\n                    className="relative z-10"\n                    {...(workPetStage ? { "data-matrix-composer-dock": "" } : {})}\n',
    ],
    [
      '                    <ChildThreadApprovals threadRef={activeThreadRef} />\n                    <div className="relative">\n                      <ComposerSurface.Shell contextRow={showComposerContextStrip}>\n                        <ComposerSurface.Host\n                          inert={queuedRunEdit.isSaving}\n                          aria-busy={queuedRunEdit.isSaving}\n                        >\n',
      '                    <ChildThreadApprovals threadRef={activeThreadRef} />\n                    <div className="relative">\n                      <AtumWorkPetOverlay active={workPetStage} openThreadRef={activeThreadRef} />\n                      <ComposerSurface.Shell\n                        contextRow={showComposerContextStrip || showWorkMachinePicker}\n                      >\n                        <ComposerSurface.Host\n                          inert={queuedRunEdit.isSaving}\n                          aria-busy={queuedRunEdit.isSaving}\n                          {...(workPetStage ? { "data-pet-perch": "composer" } : {})}\n                        >\n',
    ],
    [
      "                              <ChatComposer\n                                canOperateThread={canOperateThread}\n",
      "                              <ChatComposer\n                                canOperateThread={canOperateThread && !workStarter.pending}\n                                workProjectPicker={\n                                  atumWork && isDraftHeroState && !embedded ? (\n                                    <AtumWorkProjectSlot setSlot={setWorkProjectSlot} />\n                                  ) : null\n                                }\n",
    ],
    [
      "                                canInterrupt={canInterruptRunningThread}\n                                isSendBusy={\n                                  (isSendBusy && !sendQueuesBehindSetup) ||\n",
      "                                canInterrupt={canInterruptRunningThread}\n                                isSendBusy={\n                                  assistantWorkRunning ||\n                                  (isSendBusy && !sendQueuesBehindSetup) ||\n",
    ],
    [
      "                                sendDisabledReason={\n                                  !canOperateThread\n                                    ? gt`This connection cannot change threads.`\n                                    : ((missingWorkspace && !queuedRunEdit.isEditing\n",
      "                                sendDisabledReason={\n                                  !canOperateThread\n                                    ? gt`This connection cannot change threads.`\n                                    : relayRunId !== undefined\n                                      ? gt`Continue this conversation in the assistant chat.`\n                                      : ((missingWorkspace && !queuedRunEdit.isEditing\n",
    ],
    [
      "                                respondingRequestIds={respondingRequestIds}\n                                runtimeMode={runtimeMode}\n                                defaultRuntimeMode={defaultRuntimeMode}\n",
      "                                respondingRequestIds={respondingRequestIds}\n                                runtimeMode={\n                                  liveWorkRunId === undefined\n                                    ? runtimeMode\n                                    : (activeThread?.runtimeMode ?? runtimeMode)\n                                }\n                                runtimeModeLocked={\n                                  relayRunId !== undefined ||\n                                  liveWorkRunId !== undefined ||\n                                  !canOperateThread\n                                }\n                                relayReview={relayRunId !== undefined}\n                                defaultRuntimeMode={defaultRuntimeMode}\n",
    ],
    [
      "                                  availableEnvironments={logicalProjectEnvironments}\n                                  {...(isServerThread\n                                    ? {}\n                                    : {\n                                        trailing: (\n                                          <ComposerContextPermissions\n                                            environmentId={environmentId}\n                                            runtimeMode={runtimeMode}\n                                            supportedRuntimeModes={draftSupportedRuntimeModes(\n                                              activeProviderStatus?.supportedRuntimeModes,\n                                              multipleModelSelections,\n                                              providerStatuses,\n                                            )}\n                                            instanceId={draftRuntimeModeLimitsInstance(\n                                              activeProviderStatus?.instanceId,\n                                              multipleModelSelections,\n                                            )}\n                                            cwd={gitCwd}\n                                            onRuntimeModeChange={handleRuntimeModeChangeStable}\n                                          />\n                                        ),\n                                      })}\n                                />\n                              </div>\n                            )}\n                          </div>\n                        </div>\n                      </ComposerSurface.Shell>\n",
      "                                  availableEnvironments={logicalProjectEnvironments}\n                                  trailing={\n                                    <>\n                                      {isServerThread || atumWork ? null : (\n                                        <ComposerContextPermissions\n                                          environmentId={environmentId}\n                                          runtimeMode={runtimeMode}\n                                          supportedRuntimeModes={draftSupportedRuntimeModes(\n                                            activeProviderStatus?.supportedRuntimeModes,\n                                            multipleModelSelections,\n                                            providerStatuses,\n                                          )}\n                                          instanceId={draftRuntimeModeLimitsInstance(\n                                            activeProviderStatus?.instanceId,\n                                            multipleModelSelections,\n                                          )}\n                                          cwd={gitCwd}\n                                          onRuntimeModeChange={handleRuntimeModeChangeStable}\n                                        />\n                                      )}\n                                      <PeerMachineStatus\n                                        environments={projectMachines}\n                                        activeEnvironmentId={activeThread.environmentId}\n                                      />\n                                    </>\n                                  }\n                                />\n                              </div>\n                            )}\n                            {showWorkMachinePicker && activeThread ? (\n                              <AtumWorkMachinePickerStrip\n                                environments={projectMachines}\n                                activeEnvironmentId={activeThread.environmentId}\n                                onEnvironmentChange={canChangeEnvironment ? onEnvironmentChangeStable : undefined}\n                              />\n                            ) : null}\n                          </div>\n                        </div>\n                      </ComposerSurface.Shell>\n                      {showWorkStarters ? (\n                        <WorkSessionChips\n                          disabled={workStarter.disabled}\n                          onChoose={workStarter.choose}\n                        />\n                      ) : null}\n",
    ],
    [
      "                <ThreadDetailsPanel\n                  anchor={threadPanelPopoverAnchorRef}\n",
      '                {atumWork ? (\n                  <WorkThreadDetailsPanel\n                    anchor={threadPanelPopoverAnchorRef}\n                    handle={threadPanelPopoverHandle}\n                    environmentId={detailsEnvironmentId}\n                    threadId={detailsThreadId}\n                    {...(draftId ? { draftId } : {})}\n                    usage={{\n                      providerInstanceId: activeProviderInstanceId,\n                      model: activeUsageModel,\n                      sources: serverConfig?.usageLimitSources ?? EMPTY_USAGE_LIMIT_SOURCES,\n                      contextWindow: activeContextWindow,\n                    }}\n                    keybindings={keybindings}\n                    availableEditors={availableEditors}\n                    showOpenInPicker={showOpenInPicker}\n                    openInShortcutEnabled={\n                      !(\n                        rightPanelOpen &&\n                        renderedRightPanelSurface?.kind === "file" &&\n                        renderedRightPanelSurface.attachment === undefined\n                      )\n                    }\n                    openInCwd={gitCwd}\n                  />\n                ) : (\n                <ThreadDetailsPanel\n                  anchor={threadPanelPopoverAnchorRef}\n',
    ],
    [
      "                  taskList={detailsTaskList}\n                />\n\n                <PullRequestThreadDialogHost\n",
      "                  taskList={detailsTaskList}\n                />\n                )}\n\n                <PullRequestThreadDialogHost\n",
    ],
    [
      "        {embedded ? null : (\n          <ChatTerminalDrawers\n",
      "        {embedded || atumWork ? null : (\n          <ChatTerminalDrawers\n",
    ],
    [
      "      {rightPanelPresent && activeThreadRef && !embedded ? (\n        <ChatRightPanel\n          ref={rightPanelTabsRef}\n          threadRef={activeThreadRef}\n",
      "      {panelReady && rightPanelPresent && activeThreadRef && !embedded ? (\n        <ChatRightPanel\n          ref={rightPanelTabsRef}\n          threadRef={activeThreadRef}\n          surfaceMode={atumMode.mode}\n",
    ],
    [
      "          surfaces={renderedRightPanelSurfaces}\n          selectionScope={activeThreadKey}\n",
      "          surfaces={filterPanelSurfaces(renderedRightPanelSurfaces, atumMode.mode)}\n          selectionScope={activeThreadKey}\n",
    ],
    [
      "          terminalAvailable={activeProject !== null && canOperateTerminal}\n          diffAvailable={diffAvailable}\n          filesAvailable={activeProject !== null}\n          pullRequestAvailable={pullRequestSurfaceAvailable}\n          pullRequestsAvailable={linkedItemsSurfaceAvailable}\n",
      "          terminalAvailable={activeProject !== null && canOperateTerminal && !atumWork}\n          diffAvailable={diffAvailable && !atumWork}\n          filesAvailable={activeProject !== null}\n          pullRequestAvailable={pullRequestSurfaceAvailable && !atumWork}\n          pullRequestsAvailable={linkedItemsSurfaceAvailable && !atumWork}\n",
    ],
  ],
};

export const TRANSFORM_REPO_PATCHES_WAVE7 = {
  "packages/client-runtime/src/connection/driver.ts": [
    [
      "const ROUTE_CHECK_HEAD_START_MS = 500;\n",
      "const ROUTE_CHECK_HEAD_START_MS = 500;\nconst NEARBY_ROUTE_GRACE_MS = 100;\n",
    ],
    [
      '      routeOrder === "responsive"\n        ? yield* Effect.forkChild(Effect.sleep(ROUTE_CHECK_HEAD_START_MS))\n        : undefined;\n    const silent: Array<{ readonly route: ConnectionRoute; readonly index: number }> = [];\n',
      '      routeOrder === "responsive"\n        ? yield* Effect.forkChild(Effect.sleep(ROUTE_CHECK_HEAD_START_MS))\n        : undefined;\n    const isNearby = routes.map((route) => {\n      const kind = connectionRouteKind(route);\n      return kind === "loopback" || kind === "lan";\n    });\n    const nearbyHeadStart =\n      headStart === undefined || !isNearby.includes(false)\n        ? headStart\n        : yield* Effect.raceAll(\n            checks\n              .filter((_, index) => !isNearby[index])\n              .map((check) =>\n                Fiber.join(check).pipe(Effect.filterOrFail((answer) => answer === "answered")),\n              ),\n          ).pipe(\n            Effect.andThen(Effect.sleep(NEARBY_ROUTE_GRACE_MS)),\n            Effect.catch(() => Effect.never),\n            Effect.raceFirst(Fiber.join(headStart)),\n            Effect.forkChild,\n          );\n    const silent: Array<{ readonly route: ConnectionRoute; readonly index: number }> = [];\n',
    ],
    [
      '      if (end - start === 1) {\n        const route = routes[start]!;\n        const checked = Fiber.join(checks[start]!);\n        const check = yield* headStart === undefined\n          ? checked\n          : Effect.raceFirst(checked, Fiber.join(headStart).pipe(Effect.as<RouteCheck>("silent")));\n',
      '      const patience = isNearby[start] ? nearbyHeadStart : headStart;\n      if (end - start === 1) {\n        const route = routes[start]!;\n        const checked = Fiber.join(checks[start]!);\n        const check = yield* patience === undefined\n          ? checked\n          : Effect.raceFirst(checked, Fiber.join(patience).pipe(Effect.as<RouteCheck>("silent")));\n',
    ],
    [
      '            Fiber.join(headStart!).pipe(Effect.as({ _tag: "HeadStartExpired" as const })),\n',
      '            Fiber.join(patience!).pipe(Effect.as({ _tag: "HeadStartExpired" as const })),\n',
    ],
  ],
  "packages/client-runtime/src/operations/commands.ts": [
    [
      '      input.regenerateTitle !== undefined ||\n      input.linkedPullRequest !== undefined ||\n      input.limitRecovery !== undefined\n    ) {\n      result = yield* dispatch({\n        type: "thread.metadata.update",\n        ...(input.limitRecovery === undefined ? {} : { limitRecovery: input.limitRecovery }),\n',
      '      input.regenerateTitle !== undefined ||\n      input.linkedPullRequest !== undefined ||\n      (input as { readonly providerFallbackOrder?: unknown }).providerFallbackOrder !== undefined ||\n      input.limitRecovery !== undefined\n    ) {\n      const providerFallbackOrder = (input as { readonly providerFallbackOrder?: ReadonlyArray<import("@t3tools/contracts").ProviderInstanceId> | null }).providerFallbackOrder;\n      result = yield* dispatch({\n        type: "thread.metadata.update",\n        ...(providerFallbackOrder === undefined ? {} : { providerFallbackOrder }),\n        ...(input.limitRecovery === undefined ? {} : { limitRecovery: input.limitRecovery }),\n',
    ],
    [
      "      initialMessage: {\n        messageId: input.message.messageId,\n        text: input.message.text,\n        ...(context ? { context } : {}),\n        attachments,\n      },\n",
      '      initialMessage: {\n        messageId: input.message.messageId,\n        text: input.message.text,\n        ...(context ? { context } : {}),\n        ...((input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext === undefined\n          ? {}\n          : { activePanelContext: (input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext }),\n        attachments,\n      },\n',
    ],
    [
      "            ? MANUAL_CONTINUATION_FALLBACK_TEXT\n            : input.message.text,\n        ...(context ? { context } : {}),\n        ...(input.message.idleCompaction === undefined\n",
      '            ? MANUAL_CONTINUATION_FALLBACK_TEXT\n            : input.message.text,\n        ...(context ? { context } : {}),\n        ...((input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext === undefined\n          ? {}\n          : { activePanelContext: (input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext }),\n        ...(input.message.idleCompaction === undefined\n',
    ],
    [
      "      messageId: input.message.messageId,\n      text: input.message.text,\n      ...(context ? { context } : {}),\n      ...(input.message.idleCompaction === undefined\n",
      '      messageId: input.message.messageId,\n      text: input.message.text,\n      ...(context ? { context } : {}),\n      ...((input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext === undefined\n        ? {}\n        : { activePanelContext: (input.message as { readonly activePanelContext?: import("@t3tools/contracts").ActivePanelContext }).activePanelContext }),\n      ...(input.message.idleCompaction === undefined\n',
    ],
  ],
};
