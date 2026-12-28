/**
 * Wave 4 strict anchor-verified seam patches for upstream `apps/web/src/*` files.
 * Every anchor is verified unique against both stock `v0.1.17` and branded (`brand.json`) inputs.
 */
export const TRANSFORM_PATCHES_WAVE4 = {
  "components/chat/RightPanelSurfaceContent.tsx": [
    [
      '            revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}\n            onOpenFile={files.onOpenFile}\n',
      '            revealRequestId={surface.kind === "file" ? surface.revealRequestId : 0}\n            revealTarget={surface.kind === "file" ? surface.revealTarget : undefined}\n            refreshRevision={surface.kind === "file" ? (surface.refreshRevision ?? 0) : 0}\n            onOpenFile={files.onOpenFile}\n',
    ],
  ],
  "components/chat/ThreadTimeline.tsx": [
    [
      "  return (\n    <MessagesTimeline {...timelineProps} syncing={syncing} timelineEntries={displayedEntries} />\n  );\n",
      "  return (\n    <MessagesTimeline\n      {...timelineProps}\n      syncing={syncing}\n      detailLoading={detailLoading}\n      timelineEntries={displayedEntries}\n    />\n  );\n",
    ],
  ],
  "components/chat/ComposerControlsBar.tsx": [
    [
      'import { resolveComposerControlsOwnership } from "./composerControlsOwnership";\n\n',
      'import { resolveComposerControlsOwnership } from "./composerControlsOwnership";\nimport { useActiveAtumSurfaceMode } from "../../atum/surfaceMode";\nimport { ComposerAutoswitchStatus, ComposerSessionAutoswitchRow } from "./ComposerAutoswitch";\n\n',
    ],
    [
      '  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];\n}) {\n',
      '  getModelDisabledReason: ChatComposerProps["getModelDisabledReason"];\n  /** The native resume, offered as Continue when a plan ran out mid-run. */\n  canResume: boolean;\n  onResume: () => void;\n}) {\n',
    ],
    [
      "  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode;\n  const {\n",
      '  const accessMatchesDefault = compatibleRuntimeMode === defaultRuntimeMode;\n  const workMode = useActiveAtumSurfaceMode() === "work";\n  const {\n',
    ],
    [
      "  } = resolveComposerControlsOwnership({\n    matchesDefault: accessMatchesDefault || props.permissionsShownInStrip,\n    collapsed: composerControlsCollapsed,\n",
      "  } = resolveComposerControlsOwnership({\n    matchesDefault: (accessMatchesDefault && !workMode) || props.permissionsShownInStrip,\n    collapsed: composerControlsCollapsed,\n",
    ],
    [
      "    : [];\n  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.\n",
      '    : [];\n  const autoswitchThreadRef = routeKind === "server" ? routeThreadRef : null;\n  // Its own element, so typing (which rebuilds the controls around it) leaves it cached.\n',
    ],
    [
      "      footer={\n        <ComposerPickerFooter\n          traits={traitsInput}\n          runtimeMode={compatibleRuntimeMode}\n          runtimeModeOptions={compatibleRuntimeModeOptions}\n          onRuntimeModeChange={handleRuntimeModeChange}\n        />\n      }\n",
      "      footer={\n        <>\n          <ComposerPickerFooter\n            traits={traitsInput}\n            runtimeMode={compatibleRuntimeMode}\n            runtimeModeOptions={compatibleRuntimeModeOptions}\n            onRuntimeModeChange={handleRuntimeModeChange}\n          />\n          <ComposerSessionAutoswitchRow\n            environmentId={environmentId}\n            threadRef={autoswitchThreadRef}\n            instanceEntries={providerInstanceEntries}\n            activeInstanceId={selectedInstanceId}\n          />\n        </>\n      }\n",
    ],
    [
      "    <>\n      {composerModelPicker}\n",
      "    <>\n      {composerControlsCollapsed ? null : (\n        <ComposerAutoswitchStatus\n          environmentId={environmentId}\n          threadRef={autoswitchThreadRef}\n          instanceEntries={providerInstanceEntries}\n          canResume={props.canResume}\n          onResume={props.onResume}\n        />\n      )}\n      {composerModelPicker}\n",
    ],
  ],
  "components/chat/ChatComposer.tsx": [
    [
      'import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";\nimport {\n',
      'import { useProviderWorkspaceSnapshotRefresh } from "./useProviderWorkspaceSnapshotRefresh";\nimport { useWorkColdOpenProviderRefresh } from "../../atum/workProviderReadiness";\nimport { useWorkLanguage } from "../../atum/workProjects";\nimport {\n',
    ],
    [
      "export interface ChatComposerProps {\n  composerDraftTarget: ScopedThreadRef | DraftId;\n",
      "export interface ChatComposerProps {\n  workProjectPicker?: React.ReactNode;\n  composerDraftTarget: ScopedThreadRef | DraftId;\n",
    ],
    [
      "  runtimeMode: RuntimeMode;\n  defaultRuntimeMode?: RuntimeMode;\n",
      "  runtimeMode: RuntimeMode;\n  runtimeModeLocked?: boolean;\n  relayReview?: boolean;\n  defaultRuntimeMode?: RuntimeMode;\n",
    ],
    [
      "  const m = useMessages();\n  const {\n",
      "  const m = useMessages();\n  const workLanguage = useWorkLanguage();\n  const {\n",
    ],
    [
      "  // stay listed, disabled with the reason.\n  const compatibleRuntimeModeOptions = resolveRuntimeModeOptions(\n    compatibleRuntimeModes,\n",
      "  // stay listed, disabled with the reason.\n  const runtimeModeOptions = resolveRuntimeModeOptions(\n    compatibleRuntimeModes,\n",
    ],
    [
      "  );\n  // A thread or draft already above the ceiling would be refused; offer the broadest mode left.\n",
      "  );\n  const compatibleRuntimeModeOptions = props.runtimeModeLocked\n    ? runtimeModeOptions.map((option) => ({\n        ...option,\n        disabledReason: option.disabledReason ?? gt`Permissions are fixed for this session.`,\n      }))\n    : runtimeModeOptions;\n  // A thread or draft already above the ceiling would be refused; offer the broadest mode left.\n",
    ],
    [
      "      instanceId: selectedProviderEntry?.instanceId,\n    });\n\n  const selectedPromptEffort = composerProviderState.promptEffort;\n",
      '      instanceId: selectedProviderEntry?.instanceId,\n    });\n  useWorkColdOpenProviderRefresh({\n    enabled: import.meta.env.VITE_ATUM_WORK_BUILD === "1" && providerCatalogKnown,\n    environmentId,\n    providers: providerCatalogKnown ? providerStatuses : null,\n    activeInstanceId:\n      activeThreadModelSelection?.instanceId ?? selectedProviderEntry?.instanceId ?? null,\n  });\n\n  const selectedPromptEffort = composerProviderState.promptEffort;\n',
    ],
    [
      "  } = useRestingComposerControlsLayout(null, true);\n  const hasMessageToSend = composerSendState.hasSendableContent || messageHasPreparingImages;\n  const showResumeAction =\n",
      "  } = useRestingComposerControlsLayout(null, true);\n  const hasMessageToSend =\n    !props.relayReview && (composerSendState.hasSendableContent || messageHasPreparingImages);\n  const showResumeAction =\n",
    ],
    [
      "        getModelDisabledReason={getModelDisabledReason}\n      />\n",
      "        getModelDisabledReason={getModelDisabledReason}\n        canResume={showResumeAction}\n        onResume={onResume}\n      />\n",
    ],
    [
      "            title: runtimeModeCeilingDenial,\n            ...(runtimeModeCeilingFallback === undefined\n              ? {}\n",
      "            title: runtimeModeCeilingDenial,\n            ...(runtimeModeCeilingFallback === undefined || props.runtimeModeLocked\n              ? {}\n",
    ],
    [
      "                    isPathQueryActive={isPathQueryActiveStable}\n                    value={activePendingProgress ? activePendingProgress.customAnswer : prompt}\n                    cursor={composerCursor}\n",
      '                    isPathQueryActive={isPathQueryActiveStable}\n                    value={\n                      props.relayReview\n                        ? ""\n                        : activePendingProgress\n                          ? activePendingProgress.customAnswer\n                          : prompt\n                    }\n                    cursor={composerCursor}\n',
    ],
    [
      "                    placeholder={\n                      isComposerApprovalState\n                        ? activePendingApproval?.supportsFeedback\n",
      "                    placeholder={\n                      props.relayReview\n                        ? gt`Continue this conversation in the assistant chat.`\n                        : isComposerApprovalState\n                        ? activePendingApproval?.supportsFeedback\n",
    ],
    [
      "                          : projectSelectionRequired\n                            ? gt`Choose a project above to start a thread`\n                            : showProviderUnavailable\n                              ? gt`Enable a provider in Settings to send a message`\n                              : (offeredPromptSuggestion ?? m(DEFAULT_COMPOSER_PLACEHOLDER))\n                    }\n                    placeholderSuffix={\n                      offeredPromptSuggestion !== null ? (\n                        // The placeholder ignores pointer events so clicks reach the editor; only this hint opts back in.\n",
      "                          : projectSelectionRequired\n                            ? workLanguage\n                              ? gt`Choose a project or folder to start`\n                              : gt`Choose a project above to start a thread`\n                            : showProviderUnavailable\n                              ? gt`Enable a provider in Settings to send a message`\n                              : (offeredPromptSuggestion ??\n                                (workLanguage\n                                  ? gt`How can I help today?`\n                                  : m(DEFAULT_COMPOSER_PLACEHOLDER)))\n                    }\n                    placeholderSuffix={\n                      !props.relayReview && offeredPromptSuggestion !== null ? (\n                        // The placeholder ignores pointer events so clicks reach the editor; only this hint opts back in.\n",
    ],
    [
      "                    disabled={\n                      projectSelectionRequired ||\n",
      "                    disabled={\n                      props.relayReview ||\n                      projectSelectionRequired ||\n",
    ],
    [
      '                  "flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2",\n                  pendingUserInputs.length > 0 && "pt-2",\n',
      '                  "flex min-w-0 flex-nowrap items-center overflow-visible px-2 pb-2",\n                  props.workProjectPicker && "gap-y-1 @max-[26rem]/composer-surface:flex-wrap",\n                  pendingUserInputs.length > 0 && "pt-2",\n',
    ],
    [
      '                {composerAttachButton ? <div className="me-2">{composerAttachButton}</div> : null}\n                {keys.length > 0 ? (\n',
      '                {composerAttachButton ? <div className="me-2">{composerAttachButton}</div> : null}\n                {props.workProjectPicker}\n                {keys.length > 0 ? (\n',
    ],
    [
      '                  }\n                  className="relative flex min-w-0 flex-1 flex-nowrap items-center justify-end gap-2"\n                >\n',
      '                  }\n                  className={cn(\n                    "relative flex min-w-0 flex-nowrap items-center justify-end gap-2",\n                    props.workProjectPicker\n                      ? "flex-[1_1_auto] @max-[26rem]/composer-surface:basis-full"\n                      : "flex-1",\n                  )}\n                >\n',
    ],
  ],
  "components/chat/DraftHeroHeadline.tsx": [
    [
      'import { T, useGT, Var } from "gt-react";\nimport { FolderPlusIcon, ListTreeIcon } from "lucide-react";\nimport { useAtomValue } from "@effect/atom-react";\nimport { useRef, useState } from "react";\n\n',
      'import { T, useGT, Var } from "gt-react";\nimport {\n  ChevronDownIcon,\n  FolderIcon,\n  FolderOpenIcon,\n  FolderPlusIcon,\n  ListTreeIcon,\n} from "lucide-react";\nimport { useAtomValue } from "@effect/atom-react";\nimport { useRef, useState } from "react";\nimport { createPortal } from "react-dom";\n\n',
    ],
    [
      'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { InlineButton } from "../ui/button";\nimport { DraftProjectName } from "./DraftProjectName";\n',
      'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { Button, InlineButton } from "../ui/button";\nimport { DraftProjectName } from "./DraftProjectName";\n',
    ],
    [
      'import { TriageDraftHero } from "./TriageDraftHero";\n\nconst ADD_PROJECT_VALUE = "add-project";\n\n',
      'import { TriageDraftHero } from "./TriageDraftHero";\nimport { composerExtras } from "../../atum/seams";\nimport { useActiveAtumSurfaceMode } from "../../atum/surfaceMode";\nimport { WorkDraftHero } from "../../atum/WorkPresentation";\n\nconst ADD_PROJECT_VALUE = "add-project";\nconst NO_PROJECT_VALUE = "no-project";\n\n',
    ],
    [
      "  readonly activeProjectTitle: string | null;\n}\n",
      "  readonly activeProjectTitle: string | null;\n  /** Work mode draws the project chip under the composer, in this element. */\n  readonly workProjectSlot?: HTMLElement | null;\n}\n",
    ],
    [
      "  activeProjectTitle,\n}: DraftHeroHeadlineProps) {\n",
      "  activeProjectTitle,\n  workProjectSlot = null,\n}: DraftHeroHeadlineProps) {\n",
    ],
    [
      "  const keybindings = useAtomValue(primaryServerKeybindingsAtom);\n\n",
      "  const keybindings = useAtomValue(primaryServerKeybindingsAtom);\n  const workMode = composerExtras(useActiveAtumSurfaceMode())?.showFolderPickerChip === true;\n\n",
    ],
    [
      "  );\n  const shouldShowProjectMenu = canChooseProject;\n  const activeProject =\n",
      "  );\n  const shouldShowProjectMenu = canChooseProject || workMode;\n  const activeProject =\n",
    ],
    [
      "      onOpenAddProject={openAddProject}\n    />\n",
      "      onOpenAddProject={openAddProject}\n      activeProjectGroup={activeProjectGroup}\n      workMode={workMode}\n      onStartScratch={scratchWorkspaceRoot !== null && !isScratchDraft ? startScratch : undefined}\n    />\n",
    ],
    [
      "      />\n    );\n",
      "      />\n    );\n  }\n\n  if (workMode) {\n    return (\n      <>\n        <WorkDraftHero draftId={draftId} />\n        {workProjectSlot ? createPortal(projectSelector, workProjectSlot) : null}\n      </>\n    );\n",
    ],
    [
      "  onOpenAddProject,\n}: {\n",
      "  onOpenAddProject,\n  activeProjectGroup,\n  workMode,\n  onStartScratch,\n}: {\n",
    ],
    [
      '  readonly onSelectProject: (project: SidebarProjectPickerEntry["targetProject"]) => void;\n  readonly onOpenAddProject: () => void;\n',
      '  readonly onSelectProject: (project: SidebarProjectPickerEntry["targetProject"]) => void;\n  readonly activeProjectGroup: SidebarProjectSnapshot | null;\n  readonly workMode: boolean;\n  readonly onStartScratch: (() => Promise<boolean>) | undefined;\n  readonly onOpenAddProject: () => void;\n',
    ],
    [
      "  const baseKeys: readonly string[] = hasPopupContent\n    ? [...menuEntries.map(({ group }) => group.projectKey), ADD_PROJECT_VALUE]\n    : activeProjectKey.length > 0\n",
      "  const baseKeys: readonly string[] = hasPopupContent\n    ? [\n        ...menuEntries.map(({ group }) => group.projectKey),\n        ...(workMode && onStartScratch ? [NO_PROJECT_VALUE] : []),\n        ADD_PROJECT_VALUE,\n      ]\n    : activeProjectKey.length > 0\n",
    ],
    [
      "      : orderedKeys.filter((key) => {\n          if (key === ADD_PROJECT_VALUE) return false;\n          const entry = projectEntryByKey.get(key);\n",
      "      : orderedKeys.filter((key) => {\n          if (key === ADD_PROJECT_VALUE || key === NO_PROJECT_VALUE) return false;\n          const entry = projectEntryByKey.get(key);\n",
    ],
    [
      "    key === ADD_PROJECT_VALUE\n      ? gt`Add project`\n      : (projectEntryByKey.get(key)?.group.displayName ?? key);\n  const selectedKey =\n",
      "    key === ADD_PROJECT_VALUE\n      ? workMode\n        ? gt`Choose a folder…`\n        : gt`Add project`\n      : key === NO_PROJECT_VALUE\n        ? gt`No project`\n        : (projectEntryByKey.get(key)?.group.displayName ?? key);\n  const selectedKey =\n",
    ],
    [
      "    combobox.clearHighlight();\n    if (key === ADD_PROJECT_VALUE) {\n",
      "    combobox.clearHighlight();\n    if (key === NO_PROJECT_VALUE) {\n      void onStartScratch?.();\n      return;\n    }\n    if (key === ADD_PROJECT_VALUE) {\n",
    ],
    [
      '    >\n      <Tooltip>\n        <TooltipTrigger\n          render={\n            <ComboboxTrigger\n              render={<InlineButton tone="picker" />}\n              // A combobox is named only by attributes, never by the project name inside it.\n              aria-label={triggerLabel}\n              data-draft-project-trigger=""\n              className="pointer-events-auto min-w-0 max-w-full align-baseline"\n            />\n          }\n        >\n          <DraftProjectName value={triggerLabel} singleLine />\n        </TooltipTrigger>\n        {resolvedProjectTitle && !isScratchDraft ? (\n          <TooltipPopup side="top" dir={textDirection(resolvedProjectTitle)}>\n            {resolvedProjectTitle}\n          </TooltipPopup>\n        ) : null}\n      </Tooltip>\n      <ComboboxPopup\n        align="center"\n        className="w-72 overflow-hidden"\n',
      '    >\n      {workMode ? (\n        <ComboboxTrigger\n          render={<Button type="button" size="sm-pill" variant="ghost" />}\n          data-draft-project-trigger=""\n          data-atum-work-project-chip=""\n          className="pointer-events-auto min-w-0 max-w-full"\n        >\n          {activeProjectGroup && !isScratchDraft ? (\n            <ProjectFavicon\n              project={activeProjectGroup}\n              fallbackProjects={groupIconFallbacks(\n                activeProjectGroup.memberProjects,\n                activeProjectGroup,\n              )}\n              className="size-4 shrink-0"\n            />\n          ) : (\n            <FolderIcon aria-hidden />\n          )}\n          <DraftProjectName\n            value={\n              resolvedProjectTitle && !isScratchDraft ? resolvedProjectTitle : gt`Project or folder`\n            }\n            singleLine\n          />\n          <ChevronDownIcon aria-hidden />\n        </ComboboxTrigger>\n      ) : (\n        <Tooltip>\n          <TooltipTrigger\n            render={\n              <ComboboxTrigger\n                render={<InlineButton tone="picker" />}\n                // A combobox is named only by attributes, never by the project name inside it.\n                aria-label={triggerLabel}\n                data-draft-project-trigger=""\n                className="pointer-events-auto min-w-0 max-w-full align-baseline"\n              />\n            }\n          >\n            <DraftProjectName value={triggerLabel} singleLine />\n          </TooltipTrigger>\n          {resolvedProjectTitle && !isScratchDraft ? (\n            <TooltipPopup side="top" dir={textDirection(resolvedProjectTitle)}>\n              {resolvedProjectTitle}\n            </TooltipPopup>\n          ) : null}\n        </Tooltip>\n      )}\n      <ComboboxPopup\n        align={workMode ? "start" : "center"}\n        className="w-72 overflow-hidden"\n',
    ],
    [
      '                {key === ADD_PROJECT_VALUE ? (\n                  <FolderPlusIcon className="size-4 shrink-0" />\n                ) : entry ? (\n',
      '                {key === ADD_PROJECT_VALUE ? (\n                  workMode ? (\n                    <FolderOpenIcon className="size-4 shrink-0" />\n                  ) : (\n                    <FolderPlusIcon className="size-4 shrink-0" />\n                  )\n                ) : key === NO_PROJECT_VALUE ? (\n                  <FolderIcon className="size-4 shrink-0" />\n                ) : entry ? (\n',
    ],
  ],
  "components/chat/ModelPickerContent.tsx": [
    [
      '} from "@t3tools/contracts";\nimport { resolveSelectableModel } from "@t3tools/shared/model";\n',
      '} from "@t3tools/contracts";\nimport { resolveModelFavoriteSlug } from "@t3tools/shared/serverSettings";\nimport { resolveSelectableModel } from "@t3tools/shared/model";\n',
    ],
    [
      '} from "../ui/combobox";\nimport { ModelEsque } from "./providerIconUtils";\nimport { isCommandPaletteOpen } from "../../commandPaletteBus";\n',
      '} from "../ui/combobox";\nimport { getTriggerDisplayModelName, ModelEsque } from "./providerIconUtils";\nimport { isCommandPaletteOpen } from "../../commandPaletteBus";\n',
    ],
    [
      'import { TooltipProvider } from "../ui/tooltip";\nimport { InlineButton } from "../ui/button";\nimport { Badge } from "../ui/badge";\n',
      'import { TooltipProvider } from "../ui/tooltip";\nimport { Button, InlineButton } from "../ui/button";\nimport { isAtumWorkBuild } from "../../atum/surfaceMode";\nimport { atumPickerRail } from "../../atum/pickerRail.logic";\nimport { Badge } from "../ui/badge";\n',
    ],
    [
      '} from "../../providerInstances";\nimport { providerModelKey, sortProviderModelItems } from "../../modelOrdering";\n',
      '} from "../../providerInstances";\nimport { prepareWorkCodexSignIn } from "../settings/workProviderSignIn";\nimport { providerModelKey, sortProviderModelItems } from "../../modelOrdering";\n',
    ],
    [
      "  }\n  return input.options.find((option) => option.slug === input.model);\n}\n",
      "  }\n  return (\n    input.options.find((option) => option.slug === input.model) ??\n    input.options.find((option) =>\n      option.aliases?.some((alias) => alias.toLowerCase() === input.model.toLowerCase()),\n    )\n  );\n}\n",
    ],
    ["  emptyLabel,\n  onRequestClose,\n", "  emptyLabel,\n  environmentId,\n  onRequestClose,\n"],
    [
      "  setupEntries: ReadonlyArray<ProviderInstanceEntry>;\n  emptyLabel: string;\n",
      "  setupEntries: ReadonlyArray<ProviderInstanceEntry>;\n  /** The thread's machine, so Provider settings never inherits a machine picked in an earlier visit. */\n  environmentId: EnvironmentId | null;\n  emptyLabel: string;\n",
    ],
    [
      "  const navigate = useNavigate();\n  return (\n",
      '  const navigate = useNavigate();\n  const [preparing, setPreparing] = useState(false);\n  const [error, setError] = useState(false);\n  const opening = useRef(false);\n\n  async function openSetup(entry: ProviderInstanceEntry) {\n    if (opening.current) return;\n    if (entry.driverKind === "codex" && window.atumWork) {\n      opening.current = true;\n      setPreparing(true);\n      setError(false);\n      const ready = await prepareWorkCodexSignIn();\n      opening.current = false;\n      setPreparing(false);\n      if (!ready) {\n        setError(true);\n        return;\n      }\n    }\n    onRequestClose?.();\n    onOpenProviderSetup?.(entry.instanceId);\n  }\n\n  if (isAtumWorkBuild && setupEntries.length > 0) {\n    // One line, one capsule: the plan\'s own sign-in does the rest.\n    return (\n      <div className="flex shrink-0 flex-col items-center gap-3 border-t border-border/70 px-3 py-5 text-center">\n        {setupEntries.map((entry) => (\n          <div key={entry.instanceId} className="flex flex-col items-center gap-2">\n            <p className="text-sm font-medium text-foreground">\n              {gt`Use your ${{ provider: entry.displayName }} plan`}\n            </p>\n            <Button\n              type="button"\n              size="sm-pill"\n              disabled={preparing}\n              onClick={() => void openSetup(entry)}\n            >\n              {gt`Connect`}\n            </Button>\n          </div>\n        ))}\n        {error ? (\n          <p role="alert" className="text-xs text-destructive">\n            <T>ChatGPT is not ready to connect in Work. Try again.</T>\n          </p>\n        ) : null}\n      </div>\n    );\n  }\n\n  return (\n',
    ],
    [
      '                className="mt-1"\n                onClick={() => {\n                  onRequestClose?.();\n                  onOpenProviderSetup?.(entry.instanceId);\n                }}\n              >\n',
      '                className="mt-1"\n                disabled={preparing}\n                onClick={() => void openSetup(entry)}\n              >\n',
    ],
    [
      "          ))}\n        </div>\n",
      '          ))}\n          {error ? (\n            <p role="alert" className="px-1 text-xs text-destructive">\n              <T>ChatGPT is not ready to connect in Work. Try again.</T>\n            </p>\n          ) : null}\n        </div>\n',
    ],
    [
      '                  onRequestClose?.();\n                  void navigate({ to: "/settings/providers" });\n                }}\n',
      '                  onRequestClose?.();\n                  void navigate({\n                    to: "/settings/providers",\n                    ...(import.meta.env.VITE_ATUM_WORK_BUILD === "1" && environmentId\n                      ? { search: { environmentId } }\n                      : {}),\n                  });\n                }}\n',
    ],
    [
      "    modelOptionsByInstance,\n    instanceEntries,\n    getModelDisabledReason,\n",
      "    modelOptionsByInstance,\n    getModelDisabledReason,\n",
    ],
    [
      '  } = props;\n  const [searchQuery, setSearchQuery] = useState("");\n',
      '  } = props;\n  const instanceEntries = props.instanceEntries.filter((entry) => entry.showInPicker !== false);\n  const [searchQuery, setSearchQuery] = useState("");\n',
    ],
    [
      "  const { favorites } = useEnvironmentModelPreferences(props.environmentId);\n  const activeEntry = props.instanceEntries.find(\n    (entry) => entry.instanceId === props.activeInstanceId,\n  );\n  const activeModel = resolveModelPickerSelectedModel({\n",
      "  const { favorites } = useEnvironmentModelPreferences(props.environmentId);\n  const activeEntry = instanceEntries.find((entry) => entry.instanceId === props.activeInstanceId);\n  const activeModel = resolveModelPickerSelectedModel({\n",
    ],
    [
      '    );\n  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(\n',
      '    );\n  const catalog = Array.from(modelOptionsByInstance, ([instanceId, models]) => ({\n    instanceId,\n    models,\n  }));\n  const resolvedFavorites = favorites.map((favorite) => ({\n    provider: favorite.provider,\n    model: resolveModelFavoriteSlug(catalog, favorite),\n  }));\n  const [selectedInstanceId, setSelectedInstanceId] = useState<ProviderInstanceId | "favorites">(\n',
    ],
    [
      "      }\n      const hasPickableFavorite = favorites.some((favorite) => {\n        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);\n",
      "      }\n      const hasPickableFavorite = resolvedFavorites.some((favorite) => {\n        const entry = instanceEntries.find((entry) => entry.instanceId === favorite.provider);\n",
    ],
    [
      "  });\n  const favoritesSet = new Set(favorites.map((fav) => providerModelKey(fav.provider, fav.model)));\n  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(\n",
      "  });\n  const favoritesSet = new Set(\n    resolvedFavorites.map((fav) => providerModelKey(fav.provider, fav.model)),\n  );\n  const canFold = (model: ModelPickerItem) =>\n    model.isLegacy &&\n    !selectedModelKeySet.has(modelPickerModelKey(model.instanceId, model.slug)) &&\n    !favoritesSet.has(providerModelKey(model.instanceId, model.slug));\n  const [expandedLegacyInstances, setExpandedLegacyInstances] = useState(\n",
    ],
    [
      "  const [searchHeight, setSearchHeight] = useState(0);\n  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId);\n\n",
      "  const [searchHeight, setSearchHeight] = useState(0);\n  const toggleFavorite = useToggleEnvironmentModelFavorite(props.environmentId, catalog);\n\n",
    ],
    [
      '      if (isFavorite) addRow("favorites");\n      if (model.isLegacy && !isFavorite) {\n        tabsWithLegacyRow.add(model.instanceId);\n',
      '      if (isFavorite) addRow("favorites");\n      if (canFold(model)) {\n        tabsWithLegacyRow.add(model.instanceId);\n',
    ],
    [
      "  const sidebarInstanceEntries = (() => {\n    const enabledEntries = instanceEntries.filter(isProviderInstancePickerVisible);\n    if (!isLocked) {\n",
      "  const sidebarInstanceEntries = (() => {\n    const visibleEntries = instanceEntries.filter(isProviderInstancePickerVisible);\n    const enabledEntries = isAtumWorkBuild\n      ? atumPickerRail(visibleEntries, props.activeInstanceId)\n      : visibleEntries;\n    if (!isLocked) {\n",
    ],
    [
      "    for (const model of filteredModels) {\n      const isLegacy =\n        model.isLegacy && !favoritesSet.has(providerModelKey(model.instanceId, model.slug));\n      (isLegacy ? legacyModels : currentModels).push(model);\n    }\n",
      "    for (const model of filteredModels) {\n      (canFold(model) ? legacyModels : currentModels).push(model);\n    }\n",
    ],
    [
      "            )}\n          >\n",
      '            )}\n            {...(isAtumWorkBuild ? { "data-model-picker-list": true } : {})}\n          >\n',
    ],
    [
      "                    slug={model.slug}\n                    name={model.name}\n                    subProvider={model.subProvider}\n",
      "                    slug={model.slug}\n                    name={\n                      isAtumWorkBuild\n                        ? getTriggerDisplayModelName(model, model.driverKind)\n                        : model.name\n                    }\n                    subProvider={model.subProvider}\n",
    ],
    [
      "              updateRequiredNotices={updateRequiredNotices}\n              emptyLabel={\n",
      "              updateRequiredNotices={updateRequiredNotices}\n              environmentId={props.environmentId}\n              emptyLabel={\n",
    ],
  ],
  "components/chat/useComposerSend.ts": [
    [
      'import { readWorktreeBaseBranch } from "../../worktreeRepositoryChoiceStore";\nimport { armFreshSession, disarmFreshSession, readFreshSessionArm } from "./freshSessionArms";\n',
      'import { readWorktreeBaseBranch } from "../../worktreeRepositoryChoiceStore";\nimport { readActivePanelContext } from "../../atum/workPanel";\nimport { armFreshSession, disarmFreshSession, readFreshSessionArm } from "./freshSessionArms";\n',
    ],
    [
      "  type ThreadContextRecord,\n  type ThreadId,\n  ProviderInteractionMode,\n",
      "  type ThreadContextRecord,\n  ThreadId,\n  ProviderInteractionMode,\n",
    ],
    [
      '} from "./chatViewSend";\nimport type {\n',
      '} from "./chatViewSend";\nimport { checkWorkSubmitAccess } from "./workSubmitAccess";\nimport type {\n',
    ],
    [
      "  readonly activeProjectIsScratch: boolean;\n  readonly activeProjectDefaultModelSelection: ModelSelection | null;\n",
      "  readonly activeProjectIsScratch: boolean;\n  readonly relayReview?: boolean;\n  readonly activeProjectDefaultModelSelection: ModelSelection | null;\n",
    ],
    [
      "    activeProjectIsScratch,\n    activeProjectDefaultModelSelection,\n",
      "    activeProjectIsScratch,\n    relayReview = false,\n    activeProjectDefaultModelSelection,\n",
    ],
    [
      "    e?.preventDefault();\n    // What the user pressed send on; uploads below can take a while, and a redirect must not\n",
      "    e?.preventDefault();\n    if (relayReview) return;\n    // What the user pressed send on; uploads below can take a while, and a redirect must not\n",
    ],
    [
      "    }\n    const composerHoldsOnlyText =\n      composerImages.length === 0 &&\n      composerFiles.length === 0 &&\n      sendableComposerTerminalContexts.length === 0 &&\n",
      "    }\n    const composerHasNoExtraContext =\n      sendableComposerTerminalContexts.length === 0 &&\n",
    ],
    [
      "      replyTo === null;\n    if (freshSessionAvailable && composerHoldsOnlyText && isClearComposerCommand(trimmed)) {\n",
      "      replyTo === null;\n    const composerHoldsOnlyText =\n      composerImages.length === 0 && composerFiles.length === 0 && composerHasNoExtraContext;\n    if (freshSessionAvailable && composerHoldsOnlyText && isClearComposerCommand(trimmed)) {\n",
    ],
    [
      "    const sendGeneration = ++composerSendGenerationRef.current;\n    const attachmentCapabilitiesBeforeUpload = readLiveAttachmentCapabilities();\n",
      "    const sendGeneration = ++composerSendGenerationRef.current;\n    const accessCheck =\n      approvalFeedbackTarget === undefined\n        ? checkWorkSubmitAccess(\n            multipleModelSelections === null\n              ? [ctxSelectedModelSelection.instanceId]\n              : multipleTargets.map(({ selection }) => selection.instanceId),\n          )\n        : undefined;\n    if (accessCheck) {\n      const refusal = await accessCheck;\n      if (composerSendGenerationRef.current !== sendGeneration) return;\n      const routeChanged = currentRouteThreadKeyRef.current !== routeThreadKey;\n      if (refusal !== null || routeChanged) {\n        sendInFlightRef.current = false;\n        if (refusal !== null && !routeChanged) setThreadError(threadIdForSend, refusal);\n        return;\n      }\n    }\n    const attachmentCapabilitiesBeforeUpload = readLiveAttachmentCapabilities();\n",
    ],
    [
      "        : null;\n      if (backgroundThreadRef) beginBackgroundDraftSubmissionByRef(backgroundThreadRef);\n",
      "        : null;\n      const activePanelContext =\n        readActivePanelContext(scopeThreadRef(environmentId, activeThread.id)) ??\n        (activeThread.id === threadIdForSend\n          ? undefined\n          : readActivePanelContext(scopeThreadRef(environmentId, threadIdForSend)));\n      if (backgroundThreadRef) beginBackgroundDraftSubmissionByRef(backgroundThreadRef);\n",
    ],
    [
      "            }),\n          },\n",
      "            }),\n            ...(activePanelContext === undefined ? {} : { activePanelContext }),\n          },\n",
    ],
  ],
  "components/chat/usePendingThreadRequests.ts": [
    [
      "  type ProviderApprovalDecision,\n  type RuntimeRequestId,\n",
      "  type ProviderApprovalDecision,\n  type RunId,\n  type RuntimeRequestId,\n",
    ],
    [
      "  readonly serverProjection: ThreadStructure | null;\n  readonly supportsQuestionAttachments: boolean;\n",
      "  readonly serverProjection: ThreadStructure | null;\n  readonly relayRunId?: RunId | undefined;\n  readonly supportsQuestionAttachments: boolean;\n",
    ],
    [
      "    serverProjection,\n    supportsQuestionAttachments,\n",
      "    serverProjection,\n    relayRunId,\n    supportsQuestionAttachments,\n",
    ],
    [
      "  const setPendingUserInputQuestionIndexByRequestId = usePendingUserInputQuestionIndex.setState;\n  const pendingRequests =\n    serverProjection !== null && serverProjection.thread.id === activeThreadId\n      ? derivePendingThreadRequests(serverProjection)\n      : NO_PENDING_REQUESTS;\n  // The projection changes on every streamed event, so shared empties keep the\n",
      '  const setPendingUserInputQuestionIndexByRequestId = usePendingUserInputQuestionIndex.setState;\n  const pendingRequests = (() => {\n    if (serverProjection === null || serverProjection.thread.id !== activeThreadId) {\n      return NO_PENDING_REQUESTS;\n    }\n    if (relayRunId === undefined) return derivePendingThreadRequests(serverProjection);\n    const runRequests = new Set(\n      serverProjection.turnItems.flatMap((item) =>\n        item.runId === relayRunId &&\n        (item.type === "approval_request" || item.type === "user_input_request")\n          ? [item.requestId]\n          : [],\n      ),\n    );\n    return derivePendingThreadRequests({\n      runtimeRequests: serverProjection.runtimeRequests.filter((request) =>\n        runRequests.has(request.id),\n      ),\n      turnItems: serverProjection.turnItems,\n    });\n  })();\n  // The projection changes on every streamed event, so shared empties keep the\n',
    ],
  ],
  "components/ThreadRouteView.tsx": [
    [
      '} from "@t3tools/client-runtime/state/threads";\nimport type { ScopedThreadRef } from "@t3tools/contracts";\nimport * as Option from "effect/Option";\n',
      '} from "@t3tools/client-runtime/state/threads";\nimport { AuthOrchestrationOperateScope, type ScopedThreadRef } from "@t3tools/contracts";\nimport * as Option from "effect/Option";\n',
    ],
    [
      'import ChatView from "./ChatView";\nimport { PoppedOutThreadState } from "./ThreadPopoutHost";\n',
      'import ChatView from "./ChatView";\nimport { relayApprovalRun, relayApprovalTargetAtom } from "../atum/relayApproval";\nimport { PoppedOutThreadState } from "./ThreadPopoutHost";\n',
    ],
    [
      'import { appAtomRegistry } from "../rpc/atomRegistry";\nimport { useEnvironmentShellStatus } from "../state/shell";\n',
      'import { appAtomRegistry } from "../rpc/atomRegistry";\nimport { useEnvironmentScope } from "../state/session";\nimport { useEnvironmentShellStatus } from "../state/shell";\n',
    ],
    [
      "  const serverThreadShell = useQuietThreadShell(serverThreadRef);\n  // One view per thread: its own window has the chat, so this one offers the way back.\n",
      "  const serverThreadShell = useQuietThreadShell(serverThreadRef);\n  const relayTarget = useAtomValue(relayApprovalTargetAtom);\n  const canReviewRelay = useEnvironmentScope(\n    relayTarget ? (serverThreadRef?.environmentId ?? null) : null,\n    AuthOrchestrationOperateScope,\n  );\n  const relayRunId = canReviewRelay ? relayApprovalRun(serverThreadShell, relayTarget) : undefined;\n  // One view per thread: its own window has the chat, so this one offers the way back.\n",
    ],
    [
      '    view = <UnreachableEnvironmentState />;\n  } else if (hiddenByTagFilter) {\n    redirect = <Navigate to="/" replace />;\n',
      '    view = <UnreachableEnvironmentState />;\n  } else if (hiddenByTagFilter && relayRunId === undefined) {\n    redirect = <Navigate to="/" replace />;\n',
    ],
    [
      '        routeKind="server"\n      />\n',
      '        routeKind="server"\n        relayRunId={relayRunId}\n      />\n',
    ],
  ],
  "components/onboarding/WelcomePage.tsx": [
    [
      'import { useAuth } from "@clerk/react";\nimport { useAtomValue } from "@effect/atom-react";\n',
      'import { useConnectAuth as useAuth } from "~/cloud/connectAuth";\nimport { useAtomValue } from "@effect/atom-react";\n',
    ],
    [
      '            ) : null}\n            {projectsOpen && showPhone ? <PhoneSection environmentId={environmentId} /> : null}\n            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">\n',
      '            ) : null}\n            {projectsOpen && showPhone && import.meta.env.VITE_ATUM_WORK_BUILD !== "1" ? (\n              <PhoneSection environmentId={environmentId} />\n            ) : null}\n            <div className="mt-6 flex flex-wrap items-center justify-between gap-3">\n',
    ],
    [
      "\ninterface AgentTerminalSession {\n  readonly environmentId: EnvironmentId;\n",
      "\nexport interface AgentTerminalSession {\n  readonly environmentId: EnvironmentId;\n",
    ],
    [
      "\nfunction AgentInstallTerminal({\n  session,\n  onCommandFinished,\n",
      "\nexport function AgentInstallTerminal({\n  session,\n  openWebLink,\n  onCommandFinished,\n",
    ],
    [
      "  readonly session: AgentTerminalSession;\n  readonly onCommandFinished: () => void;\n",
      "  readonly session: AgentTerminalSession;\n  readonly openWebLink?: ((url: string) => Promise<void>) | undefined;\n  readonly onCommandFinished: () => void;\n",
    ],
    [
      "            advancedTypography={advancedTypography}\n            onSessionExited={onClose}\n",
      "            advancedTypography={advancedTypography}\n            openWebLink={openWebLink}\n            onSessionExited={onClose}\n",
    ],
  ],
  "components/sidebar/SidebarChrome.tsx": [
    [
      'import { ArrowLeftIcon, ArrowRightIcon, ChartNoAxesColumnIcon, SettingsIcon } from "lucide-react";\nimport type { ReactNode } from "react";\n',
      'import {\n  ArrowLeftIcon,\n  ArrowRightIcon,\n  ChartNoAxesColumnIcon,\n  SettingsIcon,\n  SlidersHorizontalIcon,\n} from "lucide-react";\nimport type { ReactNode } from "react";\n',
    ],
    [
      'import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";\nimport { T3Wordmark } from "../T3Wordmark";\n',
      'import { useIssuesSupported, usePullRequestsSupported } from "../../state/environments";\nimport { openHostSettings } from "../../atum/hostSettings";\nimport { isAtumWorkBuild, useActiveAtumSurfaceMode } from "../../atum/surfaceMode";\nimport { T3Wordmark } from "../T3Wordmark";\n',
    ],
    [
      "\n  return (\n    <div\n      className={cn(\n",
      '\n  // Atum\'s title bar carries the mark, the hide button and ← →; its left panels start with their content.\n  if (isAtumWorkBuild) return null;\n\n  return (\n    <div\n      data-sidebar-brand-row=""\n      className={cn(\n',
    ],
    ["  onClick,\n}: {\n", "  onClick,\n  className,\n  buttonProps,\n}: {\n"],
    [
      '  onClick: () => void;\n}) {\n  return (\n    <SidebarMenuItem className="shrink-0">\n      <SharedTooltipTrigger\n        render={\n          <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">\n            {icon}\n          </SidebarMenuButton>\n        }\n',
      '  onClick: () => void;\n  className?: string;\n  buttonProps?: Record<`data-${string}`, string>;\n}) {\n  return (\n    <SidebarMenuItem className={cn("shrink-0", className)}>\n      <SharedTooltipTrigger\n        render={\n          isAtumWorkBuild ? (\n            <button\n              aria-label={label}\n              className="atum-icon-btn size-[26px] [&>svg]:size-[18px]"\n              onClick={onClick}\n              type="button"\n              {...buttonProps}\n            >\n              {icon}\n            </button>\n          ) : (\n            <SidebarMenuButton aria-label={label} onClick={onClick} size="icon">\n              {icon}\n            </SidebarMenuButton>\n          )\n        }\n',
    ],
    [
      "  });\n  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);\n  const pullRequestsSupported = usePullRequestsSupported();\n  const issuesSupported = useIssuesSupported();\n  const [hiddenEntries] = useHiddenNavigationEntries();\n",
      '  });\n  const codeMode = useActiveAtumSurfaceMode() === "code";\n  const hasMcpFailures = useAtomValue(hasMcpFailuresAtom);\n  const pullRequestsSupported = usePullRequestsSupported() && codeMode;\n  const issuesSupported = useIssuesSupported() && codeMode;\n  const [hiddenEntries] = useHiddenNavigationEntries();\n',
    ],
    [
      "\n  const handleUsageClick = () => {\n",
      "\n  // Work's own preferences (Atum's Settings › Work, else Work's Settings), as the desktop's\n  // MatrixScreenPreferencesButton: sliders, bottom-right in the panel foot.\n  const handleScreenPreferencesClick = () => {\n    closeMobileSidebar();\n    void openHostSettings(\"work\").then((opened) => {\n      if (!opened) void navigate({ to: \"/settings\" });\n    });\n  };\n\n  const handleUsageClick = () => {\n",
    ],
    [
      '\n  return (\n    // Keep room for undo and updates at the minimum sidebar width.\n    <SidebarMenu className="flex-row items-center @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">\n      {isOnUtilityPage ? (\n',
      "\n  const items = (\n    <>\n      {isOnUtilityPage ? (\n",
    ],
    [
      '        <>\n          <SidebarUtilityItem\n            icon={\n              <>\n                <SettingsIcon />\n                {hasMcpFailures ? (\n                  <span\n                    aria-hidden\n                    className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"\n                  />\n                ) : null}\n              </>\n            }\n            label={gt`Settings`}\n            onClick={handleSettingsClick}\n          />\n          {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (\n',
      '        <>\n          {isAtumWorkBuild ? null : (\n            <SidebarUtilityItem\n              icon={\n                <>\n                  <SettingsIcon />\n                  {hasMcpFailures ? (\n                    <span\n                      aria-hidden\n                      className="absolute right-1 top-1 size-2 rounded-full bg-warning ring-2 ring-sidebar"\n                    />\n                  ) : null}\n                </>\n              }\n              label={gt`Settings`}\n              onClick={handleSettingsClick}\n            />\n          )}\n          {pullRequestsSupported && !hiddenEntries.includes("pullRequests") ? (\n',
    ],
    [
      '          ) : null}\n          {!hiddenEntries.includes("usage") ? (\n            <SidebarUtilityItem\n',
      '          ) : null}\n          {!isAtumWorkBuild && !hiddenEntries.includes("usage") ? (\n            <SidebarUtilityItem\n',
    ],
    [
      "      <SidebarHostPressureWarning />\n    </SidebarMenu>\n",
      '      <SidebarHostPressureWarning />\n      {isAtumWorkBuild && !isOnUtilityPage ? (\n        <SidebarUtilityItem\n          buttonProps={{ "data-atum-screen-preferences": "" }}\n          className="ms-auto"\n          icon={<SlidersHorizontalIcon aria-hidden />}\n          label={gt`Settings`}\n          onClick={handleScreenPreferencesClick}\n        />\n      ) : null}\n    </>\n  );\n  return isAtumWorkBuild ? (\n    <ul className="atum-panel-foot" data-atum-panel-foot="">\n      {items}\n    </ul>\n  ) : (\n    // Keep room for undo and updates at the minimum sidebar width.\n    <SidebarMenu className="flex-row items-center @max-[14.5rem]:has-[[data-host-pressure]]:[&_[data-size=icon]]:max-w-6">\n      {items}\n    </SidebarMenu>\n',
    ],
    [
      '}) {\n  return (\n    <SidebarFooter className="@container">\n',
      '}) {\n  return isAtumWorkBuild ? (\n    <div className="flex shrink-0 flex-col" data-sidebar="footer">\n      <div className="flex flex-col gap-2 px-(--sidebar-content-inset) pt-1 empty:hidden">\n        <SidebarProviderUpdatePill />\n        <SidebarUpdateArchitectureWarning />\n      </div>\n      <SidebarUtilityMenu />\n    </div>\n  ) : (\n    <SidebarFooter className="@container">\n',
    ],
  ],
  "components/sidebar/SidebarThreadHeader.tsx": [
    [
      'import { useGT } from "gt-react";\nimport { SearchIcon, SquarePenIcon, XIcon } from "lucide-react";\nimport {\n',
      'import { useGT } from "gt-react";\nimport {\n  FolderPlusIcon,\n  GitBranchIcon,\n  HistoryIcon,\n  PlusIcon,\n  SearchIcon,\n  SquarePenIcon,\n  XIcon,\n} from "lucide-react";\nimport {\n',
    ],
    [
      '\nimport { cn } from "~/lib/utils";\n',
      '\nimport { isAtumWorkBuild } from "~/atum/surfaceMode";\nimport { runAtumBandCommand } from "~/atum/workCommands";\nimport { useWorkLanguage } from "~/atum/workProjects";\nimport { cn } from "~/lib/utils";\n',
    ],
    [
      'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport { textDirection } from "~/textDirection";\n',
      'import { SharedTooltipTrigger } from "../ui/shared-tooltip";\nimport {\n  Menu,\n  MenuTrigger,\n  MenuPopup,\n  MenuItem,\n  MenuItemLabel,\n  MenuSeparator,\n  MenuShortcut,\n} from "../ui/menu";\nimport { useSearchQueryHistoryStore } from "../../searchQueryHistoryStore";\nimport { textDirection } from "~/textDirection";\n',
    ],
    [
      "  const gt = useGT();\n  const resultsVisible = searchResultCount > 0;\n",
      "  const gt = useGT();\n  const showProjectScope = hasProjects;\n  const history = useSearchQueryHistoryStore();\n  const resultsVisible = searchResultCount > 0;\n",
    ],
    [
      '  return (\n    <div className="isolate flex items-center gap-1">\n      <div className="flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70">\n        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />\n',
      '  return (\n    <div className={cn("isolate flex items-center", isAtumWorkBuild ? "mt-0.5 gap-1.5" : "gap-1")}>\n      <div\n        className={\n          isAtumWorkBuild\n            ? ATUM_PANEL_SEARCH_CLASS\n            : "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-md px-2 py-1.5 text-sm font-medium text-sidebar-muted-foreground hover:bg-sidebar-row-hover hover:text-sidebar-foreground focus-within:bg-sidebar-row-hover focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70"\n        }\n        {...(isAtumWorkBuild ? { "data-atum-panel-search": "" } : {})}\n      >\n        <SearchIcon className="size-4 shrink-0 text-(--sidebar-icon-color)" />\n',
    ],
    [
      '        ) : null}\n      </div>\n      <div className="flex shrink-0 items-center">\n        {hasProjects ? projectScope : null}\n        <SidebarHeaderIconButton\n          label={gt`New thread`}\n          tooltip={\n            showNewThreadInProjectHint ? (\n              <span className="flex flex-col gap-0.5">\n                <span>{newThreadLabel}</span>\n                <span className="text-muted-foreground">\n                  {newThreadInProjectShortcutLabel\n                    ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`\n                    : gt`New thread in current project: Shift+click`}\n                </span>\n              </span>\n            ) : (\n              newThreadLabel\n            )\n          }\n          disabled={newThreadDisabled}\n          onClick={onNewThread}\n        >\n          <SquarePenIcon />\n        </SidebarHeaderIconButton>\n      </div>\n    </div>\n  );\n',
      '        ) : null}\n        {isAtumWorkBuild && showProjectScope ? projectScope : null}\n      </div>\n      <div className={cn("flex shrink-0 items-center", isAtumWorkBuild && "gap-1.5")}>\n        {/* Work\'s search row is the search and its plus alone; its preferences sit in the panel foot. */}\n        {isAtumWorkBuild ? null : showProjectScope ? projectScope : null}\n        {isAtumWorkBuild ? (\n          <AtumNewMenu\n            newThreadShortcutLabel={newThreadShortcutLabel}\n            disabled={newThreadDisabled}\n          />\n        ) : (\n          <SidebarHeaderIconButton\n            data-sidebar-new-thread=""\n            label={gt`New thread`}\n            tooltip={\n              showNewThreadInProjectHint ? (\n                <span className="flex flex-col gap-0.5">\n                  <span>{newThreadLabel}</span>\n                  <span className="text-muted-foreground">\n                    {newThreadInProjectShortcutLabel\n                      ? gt`New thread in current project: Shift+click (${{ shortcut: newThreadInProjectShortcutLabel }})`\n                      : gt`New thread in current project: Shift+click`}\n                  </span>\n                </span>\n              ) : (\n                newThreadLabel\n              )\n            }\n            disabled={newThreadDisabled}\n            onClick={onNewThread}\n          >\n            <SquarePenIcon />\n          </SidebarHeaderIconButton>\n        )}\n      </div>\n    </div>\n  );\n}\n\nconst ATUM_PANEL_SEARCH_CLASS =\n  "flex h-8 min-w-0 flex-1 items-center gap-2 rounded-lg bg-sidebar-control-surface px-2.5 text-sm text-sidebar-muted-foreground focus-within:text-sidebar-foreground focus-within:ring-1 focus-within:ring-inset focus-within:ring-ring/70";\n\nfunction AtumNewMenu({\n  newThreadShortcutLabel,\n  disabled,\n}: {\n  newThreadShortcutLabel: string | null | undefined;\n  disabled: boolean;\n}) {\n  const gt = useGT();\n  const work = useWorkLanguage();\n  return (\n    <Menu>\n      <MenuTrigger render={<SidebarHeaderIconButton data-atum-new-menu="" label={gt`New`} />}>\n        <PlusIcon />\n      </MenuTrigger>\n      <MenuPopup align="end" side="bottom">\n        <MenuItem disabled={disabled} onClick={() => void runAtumBandCommand("chat.new")}>\n          <SquarePenIcon />\n          {work ? gt`New session` : gt`New thread`}\n          {newThreadShortcutLabel ? <MenuShortcut>{newThreadShortcutLabel}</MenuShortcut> : null}\n        </MenuItem>\n        {work ? null : (\n          <MenuItem disabled={disabled} onClick={() => void runAtumBandCommand("chat.newWorktree")}>\n            <GitBranchIcon />\n            {gt`New thread in a worktree`}\n          </MenuItem>\n        )}\n        <MenuItem onClick={() => void runAtumBandCommand("project.add")}>\n          <FolderPlusIcon />\n          {gt`Add project`}\n        </MenuItem>\n      </MenuPopup>\n    </Menu>\n  );\n',
    ],
    [
      '      render={\n        <SidebarMenuButton\n          size="icon"\n          type="button"\n          aria-label={label}\n          {...rest}\n          className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}\n        />\n      }\n',
      '      render={\n        isAtumWorkBuild ? (\n          <button\n            type="button"\n            aria-label={label}\n            {...(rest as ComponentProps<"button">)}\n            className={cn("atum-icon-btn relative size-8 shrink-0 [&>svg]:size-[18px]", className)}\n          />\n        ) : (\n          <SidebarMenuButton\n            size="icon"\n            type="button"\n            aria-label={label}\n            {...rest}\n            className={cn("relative size-7 shrink-0 not-pointer-fine:overflow-visible", className)}\n          />\n        )\n      }\n',
    ],
  ],
  "providerInstances.ts": [
    [
      'import { pipe } from "effect/Function";\n',
      'import { atumProviderName, projectAtumModels, readAtumShowInPicker } from "@t3tools/shared/atumModels";\nimport { pipe } from "effect/Function";\n',
    ],
    [
      "  readonly enabled: boolean;\n  readonly installed: boolean;\n",
      "  readonly enabled: boolean;\n  readonly showInPicker?: boolean;\n  readonly installed: boolean;\n",
    ],
    [
      "export function isProviderInstancePickerVisible(entry: ProviderInstanceEntry): boolean {\n  return entry.enabled;\n}\n",
      "export function isProviderInstancePickerVisible(entry: ProviderInstanceEntry): boolean {\n  return entry.enabled && entry.showInPicker !== false;\n}\n",
    ],
    [
      "      snapshot,\n      models: snapshot.models,\n    } satisfies ProviderInstanceEntry;\n",
      "      snapshot,\n      models: atumProviderName(instanceId, driverKind)\n        ? projectAtumModels(snapshot.models)\n        : snapshot.models,\n    } satisfies ProviderInstanceEntry;\n",
    ],
    [
      '    : undefined;\n  if (entry.driverKind !== "acpRegistry" || explicitInstance === undefined) return entry;\n  const config =\n',
      '    : undefined;\n  if (explicitInstance === undefined) return entry;\n  if (readAtumShowInPicker(explicitInstance) === false) entry = { ...entry, showInPicker: false };\n  if (entry.driverKind !== "acpRegistry") return entry;\n  const config =\n',
    ],
  ],
  "shortcuts/dispatcher.ts": [
    [
      "}\n\n/**\n * Runs this page's handler for an app-wide command whose key was pressed in a thread pop-out.\n",
      '}\n\nexport function runCommand(command: KeybindingCommand): boolean {\n  return runRegisteredCommand(command, new KeyboardEvent("keydown", { cancelable: true }), window);\n}\n\n/**\n * Runs this page\'s handler for an app-wide command whose key was pressed in a thread pop-out.\n',
    ],
    [
      "export function runMainWindowCommand(command: KeybindingCommand, event: KeyboardEvent): boolean {\n  for (let index = globalScopes.length - 1; index >= 0; index -= 1) {\n    const scope = globalScopes[index];\n    const handler = scope?.options.view === undefined ? scope?.commands[command] : undefined;\n    if (!handler || (scope?.options.when && !scope.options.when(event))) continue;\n",
      "export function runMainWindowCommand(command: KeybindingCommand, event: KeyboardEvent): boolean {\n  return runRegisteredCommand(command, event);\n}\n\nfunction runRegisteredCommand(\n  command: KeybindingCommand,\n  event: KeyboardEvent,\n  view?: Window,\n): boolean {\n  for (let index = globalScopes.length - 1; index >= 0; index -= 1) {\n    const scope = globalScopes[index];\n    if (!scope || (view ? !hears(scope, view) : scope.options.view !== undefined)) continue;\n    const handler = scope.commands[command];\n    if (!handler || (scope?.options.when && !scope.options.when(event))) continue;\n",
    ],
  ],
  "hooks/useSettings.ts": [
    [
      "import {\n  modelPreferencesMigrationPatch,\n",
      "import {\n  type FavoriteCatalog,\n  modelFavoriteChanges,\n  resolveModelFavoriteSlug,\n  modelPreferencesMigrationPatch,\n",
    ],
    [
      "/** Send the desired state so two clients adding a favorite do not cancel each other. */\nexport function useToggleEnvironmentModelFavorite(environmentId: EnvironmentId | null) {\n  const m = useMessages();\n",
      "/** Send the desired state so two clients adding a favorite do not cancel each other. */\nexport function useToggleEnvironmentModelFavorite(\n  environmentId: EnvironmentId | null,\n  catalog: FavoriteCatalog = [],\n) {\n  const m = useMessages();\n",
    ],
    [
      "        ? previous.favorite\n        : favorites.some((favorite) => favorite.provider === provider && favorite.model === model);\n    const pending = {\n",
      "        ? previous.favorite\n        : favorites.some(\n            (favorite) =>\n              favorite.provider === provider &&\n              resolveModelFavoriteSlug(catalog, favorite) === model,\n          );\n    const pending = {\n",
    ],
    [
      "    const result = await save({\n      setModelFavorites: [{ provider, model, favorite: pending.favorite }],\n    });\n",
      "    const result = await save({\n      setModelFavorites: modelFavoriteChanges(\n        catalog,\n        favorites,\n        { provider, model },\n        pending.favorite,\n      ),\n    });\n",
    ],
  ],
  "components/RightPanelTabs.tsx": [
    [
      "import type {\n  ContextMenuItem,\n",
      'import type { AtumSurfaceMode } from "@t3tools/shared/workSettings";\nimport type {\n  ContextMenuItem,\n',
    ],
    [
      "  ResolvedKeybindingsConfig,\n  ThreadId,\n",
      "  ResolvedKeybindingsConfig,\n  ScopedThreadRef,\n  ThreadId,\n",
    ],
    [
      'import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";\n\n',
      'import { SharedTooltipTrigger } from "~/components/ui/shared-tooltip";\nimport { fileTabTitle, openWorkFileVersionHistory, workFileTabMenuItem } from "~/atum/seams";\nimport { selectWorkFileDocumentTitle, useWorkFileViewStore } from "~/atum/workPanel";\n\n',
    ],
    [
      "  environmentId: EnvironmentId | null;\n  activeSurfaceId: string | null;\n",
      "  environmentId: EnvironmentId | null;\n  threadRef?: ScopedThreadRef | null;\n  surfaceMode?: AtumSurfaceMode;\n  activeSurfaceId: string | null;\n",
    ],
    [
      '  | "close-to-right"\n  | "close-all";\n\n',
      '  | "close-to-right"\n  | "close-all"\n  | "work-version-history";\n\n',
    ],
    [
      "    environmentId: EnvironmentId | null;\n    pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;\n",
      "    environmentId: EnvironmentId | null;\n    threadRef: ScopedThreadRef | null | undefined;\n    surfaceMode: AtumSurfaceMode;\n    pullRequestStatusSeed: PullRequestTabStatusSeed | undefined;\n",
    ],
    [
      "  const sideChatTitle = useAtomValue(sideChatShellAtom, selectSideChatTabTitle);\n  const title = sideChatTitle ?? props.title;\n  const sideChatState = useAtomValue(sideChatShellAtom, sideChatTabState);\n",
      '  const sideChatTitle = useAtomValue(sideChatShellAtom, selectSideChatTabTitle);\n  const workDocumentTitle = useWorkFileViewStore((state) =>\n    props.surfaceMode === "work" && surface.kind === "file"\n      ? selectWorkFileDocumentTitle(state.byFileKey, props.threadRef, surface.relativePath)\n      : undefined,\n  );\n  const workFileTab =\n    surface.kind === "file"\n      ? fileTabTitle(\n          {\n            threadRef: props.threadRef,\n            relativePath: surface.relativePath,\n            documentTitle: workDocumentTitle,\n          },\n          props.surfaceMode,\n        )\n      : null;\n  const title = workFileTab?.title ?? sideChatTitle ?? props.title;\n  const tabTooltip = workFileTab?.tooltip ?? title;\n  const sideChatState = useAtomValue(sideChatShellAtom, sideChatTabState);\n',
    ],
    [
      "            ) : sideChatTitle === null ? (\n              title\n            ) : (\n",
      "            ) : sideChatTitle === null ? (\n              tabTooltip\n            ) : (\n",
    ],
    [
      "    }\n    const menuPreviewTabId = previewTabIdOf(surface, props.previewSessions);\n",
      '    }\n    const workHistoryItem = workFileTabMenuItem(\n      { threadRef: props.threadRef, surface },\n      props.surfaceMode ?? "code",\n    );\n    if (workHistoryItem) items.push(workHistoryItem);\n    const menuPreviewTabId = previewTabIdOf(surface, props.previewSessions);\n',
    ],
    [
      "        props.onCloseAllSurfaces();\n        break;\n",
      '        props.onCloseAllSurfaces();\n        break;\n      case "work-version-history":\n        props.onActivate(surface);\n        openWorkFileVersionHistory(props.threadRef, surface);\n        break;\n',
    ],
    [
      "                      environmentId={props.environmentId}\n                      pullRequestStatusSeed={props.pullRequestStatusSeeds?.[surface.id]}\n",
      '                      environmentId={props.environmentId}\n                      threadRef={props.threadRef}\n                      surfaceMode={props.surfaceMode ?? "code"}\n                      pullRequestStatusSeed={props.pullRequestStatusSeeds?.[surface.id]}\n',
    ],
  ],
  "components/ThreadTerminalDrawer.tsx": [
    [
      "  onAddTerminalContext?: (selection: TerminalContextSelection) => void;\n  /** Focuses the viewport when it mounts; otherwise focus arrives through `focusTerminal`. */\n",
      "  onAddTerminalContext?: (selection: TerminalContextSelection) => void;\n  openWebLink?: ((url: string) => Promise<void>) | undefined;\n  /** Focuses the viewport when it mounts; otherwise focus arrives through `focusTerminal`. */\n",
    ],
    [
      "  onAddTerminalContext,\n  autoFocus = false,\n",
      "  onAddTerminalContext,\n  openWebLink,\n  autoFocus = false,\n",
    ],
    [
      "  const environmentId = threadRef.environmentId;\n  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);\n",
      "  const environmentId = threadRef.environmentId;\n  const launchWebLink = useEffectEvent((url: string) => openWebLink?.(url));\n  const canOperateTerminal = useEnvironmentScope(environmentId, AuthTerminalOperateScope);\n",
    ],
    [
      "        if (isTerminalUrl(text)) {\n          if (!localApi) {\n",
      '        if (isTerminalUrl(text)) {\n          const handoff = launchWebLink(text);\n          if (handoff) {\n            void handoff.catch(() =>\n              writeSystemMessage(latestTerminal, m(msg("Unable to open link"))),\n            );\n            return;\n          }\n          if (!localApi) {\n',
    ],
  ],
  "components/chat/TimelineOverlays.tsx": [
    [
      "  readonly bottom: number;\n  readonly summary: string | null;\n",
      "  readonly bottom: number;\n  /** Atum Work: the pet walks around the button instead of standing over it (kit `data-pet-avoid`). */\n  readonly petAvoid?: boolean;\n  readonly summary: string | null;\n",
    ],
    [
      '        data-scroll-to-end="true"\n        onPointerDown={(event) => event.preventDefault()}\n',
      '        data-scroll-to-end="true"\n        {...(props.petAvoid ? { "data-pet-avoid": "" } : {})}\n        onPointerDown={(event) => event.preventDefault()}\n',
    ],
  ],
  "components/chat/ThreadDetailsItemsMenu.tsx": [
    [
      "  isDefaultThreadDetailsOrder,\n  isDefaultThreadDetailsVisibility,\n  resolveThreadDetailsOrder,\n",
      "  isDefaultThreadDetailsOrder,\n  resolveThreadDetailsOrder,\n",
    ],
    [
      '} from "./threadDetailsItems";\n\n/** Menu body that shows and hides thread details items. The card\'s context menu and Settings share it. */\nexport function ThreadDetailsItemsMenuItems() {\n  const visibility = useClientSettings(resolveThreadDetailsVisibility);\n',
      '} from "./threadDetailsItems";\nimport { isDefaultThreadDetailsVisibilityForItems } from "../../atum/workThreadDetails";\n\n/** Menu body that shows and hides thread details items. The card\'s context menu and Settings share it. */\nexport function ThreadDetailsItemsMenuItems({\n  items = THREAD_DETAILS_ITEMS,\n}: {\n  items?: ReadonlyArray<(typeof THREAD_DETAILS_ITEMS)[number]>;\n} = {}) {\n  const visibility = useClientSettings(resolveThreadDetailsVisibility);\n',
    ],
    [
      "  const m = useMessages();\n  return (\n",
      '  const m = useMessages();\n  const resetItems = () => {\n    if (items === THREAD_DETAILS_ITEMS) {\n      updateClientSettings(RESET_THREAD_DETAILS_ITEMS);\n      return;\n    }\n    const current = getClientSettings();\n    const clearsUsageFlag = items.some((item) => item.id === "usage" || item.id === "context");\n    const nextSettings = clearsUsageFlag\n      ? { ...current, threadDetailsUsageEnabled: false }\n      : current;\n    const threadDetailsItems = items.reduce(\n      (next, item) =>\n        setThreadDetailsItem(\n          { ...nextSettings, threadDetailsItems: next },\n          item,\n          item.defaultVisible,\n        ),\n      current.threadDetailsItems,\n    );\n    updateClientSettings({\n      threadDetailsItems,\n      ...(clearsUsageFlag ? { threadDetailsUsageEnabled: false } : {}),\n    });\n  };\n  return (\n',
    ],
    [
      "        </MenuGroupLabel>\n        {THREAD_DETAILS_ITEMS.map((item) => (\n          <MenuCheckboxItem\n",
      "        </MenuGroupLabel>\n        {items.map((item) => (\n          <MenuCheckboxItem\n",
    ],
    [
      "        disabled={\n          isDefaultThreadDetailsVisibility(visibility) && isDefaultThreadDetailsOrder(order)\n        }\n        onClick={() => updateClientSettings(RESET_THREAD_DETAILS_ITEMS)}\n      >\n",
      "        disabled={\n          isDefaultThreadDetailsVisibilityForItems(visibility, items) &&\n          (items !== THREAD_DETAILS_ITEMS || isDefaultThreadDetailsOrder(order))\n        }\n        onClick={resetItems}\n      >\n",
    ],
  ],
  "components/chat/MessagesTimeline.tsx": [
    [
      'import { TimelineMinimap } from "./TimelineMinimap";\nimport {\n',
      'import { TimelineMinimap } from "./TimelineMinimap";\nimport { useActiveAtumSurfaceMode } from "../../atum/surfaceMode";\nimport { WorkThreadSkeleton } from "../../atum/WorkPresentation";\nimport {\n',
    ],
    [
      "  hideEmptyPlaceholder?: boolean;\n  /** Composer space to center the empty state against; held steady through collapse. */\n",
      "  hideEmptyPlaceholder?: boolean;\n  /** The thread's detail is still loading; Work mode shows a quiet skeleton meanwhile. */\n  detailLoading?: boolean;\n  /** Composer space to center the empty state against; held steady through collapse. */\n",
    ],
    [
      "  hideEmptyPlaceholder = false,\n  emptyPlaceholderInset,\n",
      "  hideEmptyPlaceholder = false,\n  detailLoading = false,\n  emptyPlaceholderInset,\n",
    ],
    [
      "  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());\n  const visibleMinimapStrips = useRef(new Set<HTMLSpanElement>());\n",
      '  const [minimapStripMap] = useState(() => new Map<string, HTMLSpanElement>());\n  const atumWorkMode = useActiveAtumSurfaceMode() === "work";\n  const visibleMinimapStrips = useRef(new Set<HTMLSpanElement>());\n',
    ],
    [
      '          )}\n          {hideEmptyPlaceholder ? null : (\n            <Empty size="compact">\n',
      '          )}\n          {hideEmptyPlaceholder ? (\n            atumWorkMode && detailLoading ? (\n              <WorkThreadSkeleton />\n            ) : null\n          ) : (\n            <Empty size="compact">\n',
    ],
    [
      '            />\n            <TimelineMinimap\n              ref={minimapRef}\n              items={minimapItems}\n              hasPersistentGutter={minimapHasPersistentGutter}\n              hitStrip={minimapHitStrip}\n              stripMap={minimapStripMap}\n              onWheel={forwardMinimapWheel}\n              onSelect={(item) => {\n                navigateTimeline();\n                void listRef.current?.scrollToIndex({\n                  index: item.rowIndex,\n                  animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,\n                  viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,\n                });\n              }}\n            />\n          </TooltipScrollDismissArea>\n',
      '            />\n            {atumWorkMode ? null : (\n              <TimelineMinimap\n                ref={minimapRef}\n                items={minimapItems}\n                hasPersistentGutter={minimapHasPersistentGutter}\n                hitStrip={minimapHitStrip}\n                stripMap={minimapStripMap}\n                onWheel={forwardMinimapWheel}\n                onSelect={(item) => {\n                  navigateTimeline();\n                  void listRef.current?.scrollToIndex({\n                    index: item.rowIndex,\n                    animated: !window.matchMedia("(prefers-reduced-motion: reduce)").matches,\n                    viewOffset: TIMELINE_MINIMAP_TARGET_OFFSET,\n                  });\n                }}\n              />\n            )}\n          </TooltipScrollDismissArea>\n',
    ],
  ],
  "components/chat/ThreadDetailsCard.tsx": [
    [
      "  contentKey,\n  onContextMenu,\n",
      "  contentKey,\n  hideWhenEmpty = false,\n  onContextMenu,\n",
    ],
    [
      "  contentKey: string;\n  onContextMenu?: MouseEventHandler<HTMLDivElement>;\n",
      "  contentKey: string;\n  /** Collapses the inline card and releases its canvas lane when no section has height. */\n  hideWhenEmpty?: boolean;\n  onContextMenu?: MouseEventHandler<HTMLDivElement>;\n",
    ],
    [
      "    heights: { full: 0, compact: 0 },\n  });\n  const contentHeights =\n    measurements.key === measurementKey ? measurements.heights : { full: 0, compact: 0 };\n  const height = placement?.height ?? Math.max(0, (canvas?.container.height ?? 0) - 52);\n",
      "    heights: { full: 0, compact: 0 },\n    empty: true,\n    measured: false,\n  });\n  const currentMeasurements =\n    measurements.key === measurementKey\n      ? measurements\n      : { key: measurementKey, heights: { full: 0, compact: 0 }, empty: true, measured: false };\n  const contentHeights = currentMeasurements.heights;\n  const hiddenEmpty = hideWhenEmpty && (!currentMeasurements.measured || currentMeasurements.empty);\n  const height = placement?.height ?? Math.max(0, (canvas?.container.height ?? 0) - 52);\n",
    ],
    [
      "      const next = element.offsetHeight + (frame ? frame.offsetHeight - frame.clientHeight : 0);\n      // PR and issue lists, servers, repositories, tasks, lineage, side chats and automations scroll as they grow.\n",
      '      const next = element.offsetHeight + (frame ? frame.offsetHeight - frame.clientHeight : 0);\n      const empty = !Array.from(element.querySelectorAll("section")).some(\n        (section) => section.offsetHeight > 0,\n      );\n      // PR and issue lists, servers, repositories, tasks, lineage, side chats and automations scroll as they grow.\n',
    ],
    [
      "      const fittingHeight =\n        next - Array.from(lists).reduce((sum, list) => sum + list.offsetHeight, 0);\n      setMeasurements((current) => {\n        const heights = current.key === measurementKey ? current.heights : { full: 0, compact: 0 };\n        return current.key === measurementKey && heights[density] === fittingHeight\n          ? current\n          : { key: measurementKey, heights: { ...heights, [density]: fittingHeight } };\n      });\n",
      "      const fittingHeight =\n        hideWhenEmpty && empty\n          ? 0\n          : next - Array.from(lists).reduce((sum, list) => sum + list.offsetHeight, 0);\n      setMeasurements((current) => {\n        const heights = current.key === measurementKey ? current.heights : { full: 0, compact: 0 };\n        return current.key === measurementKey &&\n          current.measured &&\n          current.empty === empty &&\n          heights[density] === fittingHeight\n          ? current\n          : {\n              key: measurementKey,\n              heights: { ...heights, [density]: fittingHeight },\n              empty,\n              measured: true,\n            };\n      });\n",
    ],
    [
      "          width: cardWidth,\n          fullContentHeight: next,\n        });\n",
      "          width: cardWidth,\n          fullContentHeight: hideWhenEmpty && empty ? 0 : next,\n        });\n",
    ],
    [
      "    measure();\n    return observeResize(element, measure);\n  }, [\n",
      "    measure();\n    const stopResize = observeResize(element, measure);\n    if (!hideWhenEmpty) return stopResize;\n    const observer = new MutationObserver(measure);\n    observer.observe(element, { childList: true, subtree: true });\n    return () => {\n      stopResize();\n      observer.disconnect();\n    };\n  }, [\n",
    ],
    [
      "    measurementKey,\n    cardWidth,\n",
      "    measurementKey,\n    hideWhenEmpty,\n    cardWidth,\n",
    ],
    [
      '            topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",\n          )}\n',
      '            topInset > 0 && "transition-[top] duration-150 ease-out motion-reduce:transition-none",\n            hiddenEmpty && "pointer-events-none invisible",\n          )}\n',
    ],
    [
      "          }}\n          data-density={density}\n",
      '          }}\n          inert={hiddenEmpty}\n          data-empty={hiddenEmpty ? "true" : undefined}\n          data-density={density}\n',
    ],
  ],
  "components/files/office/OfficePages.tsx": [
    [
      '  pages: readonly PageSize[];\n  paint: PaintPage;\n  kind: "slide" | "page";\n  overlay?: (index: number) => ReactNode;\n  footer?: (index: number) => ReactNode;\n  scrollRef?: RefObject<((index: number, y?: number) => void) | null>;\n',
      '  pages: readonly PageSize[];\n  paint: PaintPage;\n  kind: "slide" | "page";\n  initialPage?: number | undefined;\n  overlay?: (index: number) => ReactNode;\n  footer?: (index: number) => ReactNode;\n  scrollRef?: RefObject<((index: number, y?: number) => void) | null>;\n',
    ],
    [
      "  const [settledWidth, setSettledWidth] = useState(0);\n  const [mounted, setMounted] = useState(6);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the scroll container before paint and observe its width, debouncing raster resizing and releasing the observer and timer on unmount.\n",
      "  const [settledWidth, setSettledWidth] = useState(0);\n  const [mounted, setMounted] = useState(() => Math.max(6, (props.initialPage ?? 0) + 1));\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Measure the scroll container before paint and observe its width, debouncing raster resizing and releasing the observer and timer on unmount.\n",
    ],
    [
      '  kind: "slide" | "page";\n  overlay?: (index: number) => ReactNode;\n',
      '  kind: "slide" | "page";\n  initialPage?: number | undefined;\n  overlay?: (index: number) => ReactNode;\n',
    ],
    [
      "        pendingScroll.current =\n          row && page ? undefined : { index, y, top: scroller.current?.scrollTop ?? 0 };\n        if (row && page) scrollToRow(row, page, y);\n      },\n    [props.pages, width],\n  );\n",
      "        pendingScroll.current =\n          row && page && width > 0 ? undefined : { index, y, top: scroller.current?.scrollTop ?? 0 };\n        if (row && page && width > 0) scrollToRow(row, page, y);\n      },\n    [props.pages, width],\n  );\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Flush a deferred jump once the scroller width and target page row are laid out.\n  useEffect(() => {\n    const pending = pendingScroll.current;\n    if (!pending || width <= 0) return;\n    const row = rows.current.get(pending.index);\n    const page = props.pages[pending.index];\n    if (!row || !page) return;\n    pendingScroll.current = undefined;\n    if (scroller.current?.scrollTop === pending.top) scrollToRow(row, page, pending.y);\n  }, [mounted, props.pages, width]);\n",
    ],
  ],
  "components/AppRouteModal.tsx": [
    [
      '\nimport { getCommandPaletteOpener } from "../commandPaletteStore";\nimport { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";\nimport { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../lib/workspaceFocus";\nimport { useCloseAppModal } from "./sidebar/mainAppLocation";\nimport { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";\n',
      '\nimport { registerSettingsCloseRequest } from "../atum/hostSettings";\nimport { getCommandPaletteOpener } from "../commandPaletteStore";\nimport { isConfirmDialogActive } from "../confirmDialog";\nimport { useStableCallback } from "../hooks/useStableCallback";\nimport { cn } from "../lib/utils";\nimport { useNativeTitlebarHeight } from "../lib/windowControlsOverlay";\nimport { requestWorkspaceContentFocus, requestWorkspaceFocus } from "../lib/workspaceFocus";\nimport { clearPendingSettingsCloseReport, useCloseAppModal } from "./sidebar/mainAppLocation";\nimport { GlobalVoiceInputIndicator } from "./chat/GlobalVoiceInputIndicator";\n',
    ],
    [
      'import { SharedTooltipTrigger } from "./ui/shared-tooltip";\n\n',
      'import { SharedTooltipTrigger } from "./ui/shared-tooltip";\n\nfunction findLayerAbove(popup: HTMLElement): { readonly layer: HTMLElement | null } | null {\n  const focused = document.activeElement;\n  const foreignFocus =\n    focused instanceof HTMLElement &&\n    focused !== document.body &&\n    !popup.contains(focused) &&\n    focused.closest(\n      \'[role="dialog"], [role="alertdialog"], [aria-modal="true"], [role="listbox"], [role="menu"]\',\n    ) !== null;\n  const above =\n    popup.hasAttribute("data-nested-dialog-open") ||\n    popup.closest("[inert], [data-base-ui-inert]") !== null ||\n    isConfirmDialogActive() ||\n    foreignFocus;\n  if (!above) return null;\n  const layers = [\n    ...document.querySelectorAll<HTMLElement>(\n      \'[role="dialog"], [role="alertdialog"], [role="listbox"], [role="menu"]\',\n    ),\n  ].filter(\n    (element) =>\n      element !== popup && !popup.contains(element) && !element.hasAttribute("data-ending-style"),\n  );\n  return { layer: layers.at(-1) ?? null };\n}\n\nfunction focusLayer(layer: HTMLElement): void {\n  if (layer.contains(document.activeElement)) return;\n  const focusTarget =\n    layer.querySelector<HTMLElement>(\n      \'[data-highlighted], [aria-selected="true"], [tabindex="0"], [role="option"], [role="menuitem"]\',\n    ) ??\n    (layer.tabIndex >= 0 || layer.hasAttribute("tabindex")\n      ? layer\n      : layer.closest<HTMLElement>("[tabindex]")) ??\n    layer;\n  focusTarget.focus();\n}\n\n',
    ],
    ["  children,\n}: {\n", "  children,\n  settings = false,\n  hosted = false,\n}: {\n"],
    [
      "  children: ReactNode;\n}) {\n",
      "  children: ReactNode;\n  /** Work's Settings: Atum's Back asks this dialog to close, and hears once the close has landed. */\n  settings?: boolean;\n  /** Atum draws the frame around it, so it fills the view instead of floating as a window. */\n  hosted?: boolean;\n}) {\n",
    ],
    [
      "  );\n\n  return (\n    <DialogPrimitive.Root\n",
      '  );\n\n  const dismiss = () => {\n    blurFocusedWithin(popupRef.current);\n    setOpen(false);\n  };\n  const requestClose = useStableCallback((): "closing" | "declined" => {\n    if (!open) return "closing";\n    const popup = popupRef.current;\n    if (!popup) return "declined";\n    const above = findLayerAbove(popup);\n    if (above) {\n      if (above.layer) focusLayer(above.layer);\n      return "declined";\n    }\n    dismiss();\n    return "closing";\n  });\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Registers this dialog\'s dismissal with the Atum host bridge while mounted.\n  useEffect(() => {\n    if (!settings) return;\n    clearPendingSettingsCloseReport();\n    return registerSettingsCloseRequest(requestClose);\n  }, [requestClose, settings]);\n\n  return (\n    <DialogPrimitive.Root\n',
    ],
    [
      '          eventDetails.reason === "escape-key" &&\n          target !== document.body &&\n          target instanceof Node &&\n          !popupRef.current?.contains(target)\n        ) {\n',
      '          eventDetails.reason === "escape-key" &&\n          ((popupRef.current && findLayerAbove(popupRef.current) !== null) ||\n            (target !== document.body &&\n              target instanceof Node &&\n              !popupRef.current?.contains(target)))\n        ) {\n',
    ],
    [
      "        }\n        // Closing unmounts a focused field without a blur, so commit-on-blur rows would\n        // drop what was typed. Blur first so they commit.\n        blurFocusedWithin(popupRef.current);\n        closeReasonRef.current = eventDetails.reason;\n        setOpen(false);\n      }}\n      onOpenChangeComplete={(nextOpen) => {\n        if (!nextOpen) void closeAppModal();\n      }}\n",
      "        }\n        closeReasonRef.current = eventDetails.reason;\n        dismiss();\n      }}\n      onOpenChangeComplete={(nextOpen) => {\n        if (!nextOpen) void closeAppModal({ reportClose: settings });\n      }}\n",
    ],
    [
      '          // this, presses above the modal move the window instead of dismissing it.\n          className="fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag] sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10"\n          onPointerDown={(event) => {\n',
      '          // this, presses above the modal move the window instead of dismissing it.\n          className={cn(\n            "fixed inset-0 z-50 flex items-center justify-center [-webkit-app-region:no-drag]",\n            !hosted && "sm:p-6 sm:pt-(--app-modal-sm-top) lg:p-10",\n          )}\n          onPointerDown={(event) => {\n',
    ],
    [
      "          onClick={(event) => {\n            if (backdropPressRef.current && event.target === event.currentTarget) setOpen(false);\n            backdropPressRef.current = false;\n",
      "          onClick={(event) => {\n            if (backdropPressRef.current && event.target === event.currentTarget) dismiss();\n            backdropPressRef.current = false;\n",
    ],
    [
      '            data-app-modal=""\n            className="relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:scale-[0.985] data-ending-style:opacity-0 data-starting-style:scale-[0.985] data-starting-style:opacity-0 sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40"\n          >\n',
      '            data-app-modal=""\n            data-host-framed={hosted ? "" : undefined}\n            className={cn(\n              "relative flex size-full min-h-0 min-w-0 flex-col overflow-hidden bg-background text-foreground outline-none transition-[opacity,scale] duration-150 ease-out [-webkit-app-region:no-drag] data-ending-style:opacity-0 data-starting-style:opacity-0",\n              !hosted &&\n                "max-sm:pt-(--app-modal-top-inset) max-sm:pb-safe data-ending-style:scale-[0.985] data-starting-style:scale-[0.985] sm:max-h-[60rem] sm:max-w-[80rem] sm:rounded-2xl sm:border sm:shadow-2xl/40",\n            )}\n          >\n',
    ],
  ],
  "components/chat/ThreadRelationshipsControl.tsx": [
    [
      '} from "@t3tools/client-runtime/state/subagentRuntime";\nimport { formatSubagentDisplayTitle } from "@t3tools/client-runtime/state/subagent-display";\nimport { deriveProviderSubagentStatus } from "@t3tools/client-runtime/state/thread-execution";\n',
      '} from "@t3tools/client-runtime/state/subagentRuntime";\nimport {\n  formatSubagentDisplayTitle,\n  resolveSubagentMetadata,\n} from "@t3tools/client-runtime/state/subagent-display";\nimport { deriveProviderSubagentStatus } from "@t3tools/client-runtime/state/thread-execution";\n',
    ],
    [
      "const THREAD_LINEAGE_PAGE_COUNT = 12;\n\n",
      'const THREAD_LINEAGE_PAGE_COUNT = 12;\nconst WORK_LEAD_LABEL = msg({ context: "work helpers: the model running this chat" })`Lead`;\n\n',
    ],
    [
      "  readonly provider: ServerProvider | undefined;\n  readonly anyInstanceBadge: boolean;\n}) {\n  const gt = useGT();\n",
      '  readonly provider: ServerProvider | undefined;\n  readonly anyInstanceBadge: boolean;\n  readonly presentation?: "code" | "work" | undefined;\n}) {\n  const gt = useGT();\n',
    ],
    [
      "  });\n  const opener = useLinkedThreadOpener(props.parentRef, remoteChild, title);\n",
      '  });\n  const isWork = (props.presentation ?? "code") === "work";\n  const rawHelperModel = props.agent.model?.trim() || props.agent.modelSelection?.model?.trim();\n  const helperModelLabel =\n    isWork && rawHelperModel\n      ? resolveSubagentMetadata(\n          {\n            model: props.agent.model,\n            modelSelection: props.agent.modelSelection,\n            provider: props.provider,\n          },\n          m,\n        ).modelLabel\n      : null;\n  const opener = useLinkedThreadOpener(props.parentRef, remoteChild, title);\n',
    ],
    [
      "          </span>\n          <span\n",
      '          </span>\n          {helperModelLabel ? (\n            <span className="max-w-[45%] shrink-0 truncate text-2xs text-muted-foreground">\n              {helperModelLabel}\n            </span>\n          ) : null}\n          <span\n',
    ],
    [
      "  readonly showSideChats: boolean;\n}) {\n  const gt = useGT();\n",
      '  readonly showSideChats: boolean;\n  readonly presentation?: "code" | "work";\n}) {\n  const isWork = (props.presentation ?? "code") === "work";\n  const gt = useGT();\n',
    ],
    [
      "  );\n  const canDetach = projection ? canDetachThreadProviderSession(projection) : false;\n\n",
      "  );\n  const canDetach = !isWork && (projection ? canDetachThreadProviderSession(projection) : false);\n\n",
    ],
    [
      '      id: "previous",\n      label: gt`Previous agents`,\n      rows: [...previous, ...remotePrevious],\n',
      '      id: "previous",\n      label: isWork ? gt`Earlier helpers` : gt`Previous agents`,\n      rows: [...previous, ...remotePrevious],\n',
    ],
    [
      '    active.filter(({ edge }) => edge.status === "running").length +\n    remoteActive.filter(({ remote }) => remote.status === "running").length;\n\n',
      '    active.filter(({ edge }) => edge.status === "running").length +\n    reopened.size +\n    remoteActive.filter(({ remote }) => remote.status === "running").length;\n  const leadProvider = providers?.find(\n    (entry) => entry.instanceId === currentThread?.providerInstanceId,\n  );\n  const leadModelLabel =\n    isWork && currentThread?.modelSelection?.model?.trim()\n      ? resolveSubagentMetadata(\n          { model: null, modelSelection: currentThread.modelSelection, provider: leadProvider },\n          m,\n        ).modelLabel\n      : null;\n\n',
    ],
    [
      "    props.showLineage &&\n    (related.length > 0 ||\n      active.length > 0 ||\n",
      "    props.showLineage &&\n    (leadModelLabel !== null ||\n      related.length > 0 ||\n      active.length > 0 ||\n",
    ],
    [
      "    );\n    const relationshipContent = (\n",
      "    );\n    const helperModelSelection = agent?.modelSelection ?? childSelection;\n    const rawHelperModel = agent?.model?.trim() || helperModelSelection?.model?.trim();\n    const helperModelLabel =\n      isWork && agent && rawHelperModel\n        ? resolveSubagentMetadata(\n            { model: agent.model, modelSelection: helperModelSelection, provider },\n            m,\n          ).modelLabel\n        : null;\n    const relationshipContent = (\n",
    ],
    [
      "        </span>\n        {agent ? null : (\n",
      '        </span>\n        {helperModelLabel ? (\n          <span className="max-w-[45%] shrink-0 truncate text-2xs text-muted-foreground">\n            {helperModelLabel}\n          </span>\n        ) : null}\n        {agent ? null : (\n',
    ],
    [
      '          title={\n            runningCount > 0\n              ? gt`Lineage · ${{ runningCount }} running`\n              : gt({ context: "thread details section: parent and child agents" })`Lineage`\n          }\n',
      '          title={\n            isWork\n              ? runningCount > 0\n                ? gt`Models & helpers · ${{ runningCount }} working`\n                : gt`Models & helpers`\n              : runningCount > 0\n                ? gt`Lineage · ${{ runningCount }} running`\n                : gt({ context: "thread details section: parent and child agents" })`Lineage`\n          }\n',
    ],
    [
      "          showHeading={\n            hasSubagents ||\n",
      "          showHeading={\n            isWork ||\n            hasSubagents ||\n",
    ],
    [
      "        >\n          {delegatedFrom === undefined ? null : (\n",
      '        >\n          {leadModelLabel ? (\n            <ul className="m-0 list-none p-0">\n              <li\n                className={cn(\n                  "flex h-8 min-w-0 items-center rounded-lg border border-transparent",\n                  THREAD_DETAILS_PANEL_ROW_CONTENT_CLASS,\n                )}\n              >\n                <ThreadRelationshipIcon\n                  driver={leadProvider?.driver}\n                  provider={leadProvider}\n                  providerEntries={providerEntries}\n                  status={\n                    (\n                      relationshipShells.find((thread) => thread.id === props.threadId) ??\n                      archivedShells?.find((thread) => thread.id === props.threadId)\n                    )?.activityRunStatus ?? null\n                  }\n                />\n                <span className="min-w-0 flex-1">\n                  <span className="block truncate text-left text-sm font-medium leading-4 text-foreground/85">\n                    {leadModelLabel}\n                  </span>\n                </span>\n                <span className="shrink-0 text-2xs text-muted-foreground">\n                  {m(WORK_LEAD_LABEL)}\n                </span>\n              </li>\n            </ul>\n          ) : null}\n          {delegatedFrom === undefined ? null : (\n',
    ],
    [
      "                      anyInstanceBadge={hasInstanceBadge(providerEntries)}\n                    />\n",
      "                      anyInstanceBadge={hasInstanceBadge(providerEntries)}\n                      presentation={props.presentation}\n                    />\n",
    ],
  ],
  "components/files/AttachmentFilePreview.tsx": [
    [
      'import { cn } from "~/lib/utils";\n\n',
      'import { cn } from "~/lib/utils";\nimport type { WorkFileRevealTarget } from "~/atum/workPanel";\n\n',
    ],
    [
      "  origin?: string;\n  onAttachFile?: AttachPreviewFile | undefined;\n",
      "  origin?: string;\n  revealTarget?: WorkFileRevealTarget | undefined;\n  revealRequestId?: number | undefined;\n  initialSlide?: number | undefined;\n  initialPage?: number | undefined;\n  initialSheet?: string | undefined;\n  onSheetChange?: ((sheetName: string) => void) | undefined;\n  onDocumentTitle?: ((title: string) => void) | undefined;\n  onSlideChange?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;\n  onSlideFeedback?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;\n  onAttachFile?: AttachPreviewFile | undefined;\n",
    ],
    [
      "        isLocalFile={isLocalFile}\n      />\n",
      "        isLocalFile={isLocalFile}\n        revealTarget={props.revealTarget}\n        revealRequestId={props.revealRequestId}\n        initialSlide={props.initialSlide}\n        initialPage={props.initialPage}\n        initialSheet={props.initialSheet}\n        {...(props.onSheetChange === undefined ? {} : { onSheetChange: props.onSheetChange })}\n        {...(props.onDocumentTitle === undefined ? {} : { onDocumentTitle: props.onDocumentTitle })}\n        {...(props.onSlideChange === undefined ? {} : { onSlideChange: props.onSlideChange })}\n        {...(props.onSlideFeedback === undefined ? {} : { onSlideFeedback: props.onSlideFeedback })}\n      />\n",
    ],
    [
      "      threadRef={props.threadRef}\n      // Each mount signs or creates a new URL, so the URL cannot identify the file across visits.\n",
      '      threadRef={props.threadRef}\n      targetPage={props.revealTarget?.page}\n      initialSlide={kind === "html" ? props.initialSlide : undefined}\n      targetSlide={kind === "html" ? props.revealTarget?.slide : undefined}\n      highlight={props.revealTarget?.highlight}\n      navigationRequestId={props.revealRequestId}\n      {...(kind === "html" && props.onSlideChange !== undefined\n        ? { onSlideChange: props.onSlideChange }\n        : {})}\n      // Each mount signs or creates a new URL, so the URL cannot identify the file across visits.\n',
    ],
  ],
  "components/files/OfficeFilePreview.tsx": [
    [
      'import { lazy, Suspense, useState } from "react";\n\n',
      'import { lazy, Suspense, useState } from "react";\nimport type { WorkFileRevealTarget } from "~/atum/workPanel";\n\n',
    ],
    [
      "  readonly isLocalFile?: boolean;\n}) {\n",
      "  readonly isLocalFile?: boolean;\n  readonly revealTarget?: WorkFileRevealTarget | undefined;\n  readonly revealRequestId?: number | undefined;\n  readonly initialSlide?: number | undefined;\n  readonly initialPage?: number | undefined;\n  readonly initialSheet?: string | undefined;\n  readonly onSheetChange?: ((sheetName: string) => void) | undefined;\n  readonly onDocumentTitle?: ((title: string) => void) | undefined;\n  readonly onSlideChange?: (slide: {\n    readonly slideIndex: number;\n    readonly slideCount: number;\n  }) => void;\n  readonly onSlideFeedback?: (slide: {\n    readonly slideIndex: number;\n    readonly slideCount: number;\n  }) => void;\n}) {\n",
    ],
  ],
  "components/files/OfficeViewer.tsx": [
    [
      'import { previewErrorText, previewFailureText } from "./previewFailureMessages";\n\n',
      'import { previewErrorText, previewFailureText } from "./previewFailureMessages";\nimport type { WorkFileRevealTarget } from "~/atum/workPanel";\n\n',
    ],
    [
      "    readonly kind: OfficePreviewKind;\n  },\n",
      "    readonly kind: OfficePreviewKind;\n    readonly revealTarget?: WorkFileRevealTarget | undefined;\n    readonly revealRequestId?: number | undefined;\n    readonly initialSlide?: number | undefined;\n    readonly initialPage?: number | undefined;\n    readonly initialSheet?: string | undefined;\n    readonly onSheetChange?: ((sheetName: string) => void) | undefined;\n    readonly onDocumentTitle?: ((title: string) => void) | undefined;\n    readonly onSlideChange?: (slide: {\n      readonly slideIndex: number;\n      readonly slideCount: number;\n    }) => void;\n    readonly onSlideFeedback?: (slide: {\n      readonly slideIndex: number;\n      readonly slideCount: number;\n    }) => void;\n  },\n",
    ],
    [
      "\nfunction ExtendedOfficeViewer(props: OfficeFileSource & { readonly kind: OfficePreviewKind }) {\n  const gt = useGT();\n",
      "\nfunction ExtendedOfficeViewer(\n  props: OfficeFileSource & {\n    readonly kind: OfficePreviewKind;\n    readonly revealTarget?: WorkFileRevealTarget | undefined;\n    readonly revealRequestId?: number | undefined;\n  },\n) {\n  const gt = useGT();\n",
    ],
    [
      "  );\n  if (error && downloadTooLarge)\n",
      '  );\n  const lastAppliedNavRef = useRef<string | null>(null);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Apply agent-driven sheet/slide/page navigation requests after extended office documents load or while already open.\n  useEffect(() => {\n    const target = props.revealTarget;\n    if (!target) return;\n    const navKey = `${props.revealRequestId ?? 0}:${target.slide ?? ""}:${target.page ?? ""}:${target.sheet ?? ""}`;\n    if (workbook) {\n      if (lastAppliedNavRef.current === navKey) return;\n      if (target.sheet) {\n        const idx = workbook.sheets.findIndex(\n          (item) => item.name?.toLowerCase() === target.sheet!.trim().toLowerCase(),\n        );\n        if (idx >= 0) {\n          // oxlint-disable-next-line react/set-state-in-effect -- Jump to requested sheet index when navigation request arrives.\n          setPage(idx);\n        }\n      }\n      lastAppliedNavRef.current = navKey;\n    } else if (previewDocument && previewDocument.pages.length > 0) {\n      if (lastAppliedNavRef.current === navKey) return;\n      const requested = target.slide ?? target.page;\n      if (requested !== undefined && Number.isFinite(requested)) {\n        const clamped = Math.min(Math.max(1, Math.trunc(requested)), previewDocument.pages.length);\n        setPage(clamped - 1);\n      }\n      lastAppliedNavRef.current = navKey;\n    }\n  }, [workbook, previewDocument, props.revealTarget, props.revealRequestId]);\n  if (error && downloadTooLarge)\n',
    ],
  ],
  "components/files/OpenXmlOfficeViewer.tsx": [
    [
      'import { previewErrorText, previewFailureText } from "./previewFailureMessages";\nconst WordDocument = lazy(() => import("./office/WordDocument"));\n',
      'import { previewErrorText, previewFailureText } from "./previewFailureMessages";\nimport { extractDocumentTitleFromOoxmlBytes, TITLE_ARCHIVE_MAX_BYTES } from "~/atum/documentTitle";\nimport type { WorkFileRevealTarget } from "~/atum/workPanel";\nconst WordDocument = lazy(() => import("./office/WordDocument"));\n',
    ],
    [
      '    readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;\n  },\n',
      '    readonly kind: Extract<OfficePreviewKind, "docx" | "xlsx" | "pptx">;\n    readonly revealTarget?: WorkFileRevealTarget | undefined;\n    readonly revealRequestId?: number | undefined;\n    readonly initialSlide?: number | undefined;\n    readonly initialPage?: number | undefined;\n    readonly initialSheet?: string | undefined;\n    readonly onSheetChange?: ((sheetName: string) => void) | undefined;\n    readonly onDocumentTitle?: ((title: string) => void) | undefined;\n    readonly onSlideChange?: (slide: {\n      readonly slideIndex: number;\n      readonly slideCount: number;\n    }) => void;\n    readonly onSlideFeedback?: (slide: {\n      readonly slideIndex: number;\n      readonly slideCount: number;\n    }) => void;\n  },\n',
    ],
    [
      "  );\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Open XML fetch, preparation worker, and timeout for this source and release them on cleanup.\n",
      "  );\n  const reportDocumentTitle = useStableCallback((title: string) => {\n    props.onDocumentTitle?.(title);\n  });\n  const hasDocumentTitleListener = props.onDocumentTitle !== undefined;\n  const documentName = props.name;\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Own the Open XML fetch, preparation worker, and timeout for this source and release them on cleanup.\n",
    ],
    [
      "        if (!controller.signal.aborted) {\n          if (timer === undefined) timer = startTimeout();\n",
      "        if (!controller.signal.aborted) {\n          if (hasDocumentTitleListener && bytes.byteLength <= TITLE_ARCHIVE_MAX_BYTES) {\n            const copyForTitle = bytes.slice(0);\n            void extractDocumentTitleFromOoxmlBytes(documentName, copyForTitle).then((title) => {\n              if (!controller.signal.aborted && title !== null) {\n                reportDocumentTitle(title);\n              }\n            });\n          }\n          if (timer === undefined) timer = startTimeout();\n",
    ],
    [
      "    };\n  }, [props.src, props.kind, props.sizeBytes, props.allowLargeFile, fail]);\n  if (error && downloadTooLarge)\n",
      "    };\n  }, [\n    props.src,\n    props.kind,\n    props.sizeBytes,\n    props.allowLargeFile,\n    fail,\n    hasDocumentTitleListener,\n    documentName,\n    reportDocumentTitle,\n  ]);\n  if (error && downloadTooLarge)\n",
    ],
    [
      '  if (!prepared) return <FileSurfaceLoading />;\n  const Viewer = props.kind === "docx" ? WordDocument : Presentation;\n  return (\n    <div className="flex min-h-0 flex-1 flex-col">\n      {details ? (\n        <div className={FILE_SURFACE_SUBHEADER_CLASS}>\n',
      '  if (!prepared) return <FileSurfaceLoading />;\n  const paged = props.kind !== "xlsx";\n  return (\n    <div className="relative flex min-h-0 flex-1 flex-col">\n      {details && !paged ? (\n        <div className={FILE_SURFACE_SUBHEADER_CLASS}>\n',
    ],
    [
      '            {details}\n            {props.kind !== "xlsx" ? ` · ${gt`Fit to width`}` : ""}\n          </span>\n        </div>\n      ) : null}\n',
      '            {details}\n          </span>\n        </div>\n      ) : null}\n      {details && paged ? (\n        // Pages float their count over the document, like a reader, instead of adding a header row.\n        <span\n          className="pointer-events-none absolute bottom-3 left-1/2 z-10 -translate-x-1/2 rounded-full border border-border/60 bg-background/90 px-2.5 py-1 text-2xs text-muted-foreground shadow-xs"\n          aria-live="polite"\n        >\n          {details} · {gt`Fit to width`}\n        </span>\n      ) : null}\n',
    ],
    [
      "            onError={fail}\n          />\n        ) : (\n          <Viewer bytes={prepared.bytes} onDetails={setDetails} onError={fail} />\n        )}\n",
      '            onError={fail}\n            initialSheet={props.initialSheet}\n            targetSheet={props.revealTarget?.sheet}\n            highlight={props.revealTarget?.highlight}\n            navigationRequestId={props.revealRequestId}\n            {...(props.onSheetChange === undefined ? {} : { onSheetChange: props.onSheetChange })}\n          />\n        ) : props.kind === "docx" ? (\n          <WordDocument\n            bytes={prepared.bytes}\n            onDetails={setDetails}\n            onError={fail}\n            initialPage={props.initialPage}\n            targetPage={props.revealTarget?.page}\n            highlight={props.revealTarget?.highlight}\n            navigationRequestId={props.revealRequestId}\n          />\n        ) : (\n          <Presentation\n            bytes={prepared.bytes}\n            onDetails={setDetails}\n            onError={fail}\n            initialSlide={props.initialSlide}\n            targetSlide={props.revealTarget?.slide}\n            highlight={props.revealTarget?.highlight}\n            navigationRequestId={props.revealRequestId}\n            {...(props.onSlideChange === undefined ? {} : { onSlideChange: props.onSlideChange })}\n            {...(props.onSlideFeedback === undefined\n              ? {}\n              : { onSlideFeedback: props.onSlideFeedback })}\n          />\n        )}\n',
    ],
  ],
  "components/files/PdfViewer.tsx": [
    [
      'import { useAtomValue } from "@effect/atom-react";\nimport { FilePasswordPrompt } from "./FilePasswordPrompt";\n',
      'import type { WorkPanelHighlightTarget } from "@t3tools/contracts";\nimport { useAtomValue } from "@effect/atom-react";\nimport { findAndFlashTextInContainer, flashWorkHighlightElement } from "~/atum/workHighlight";\nimport { FilePasswordPrompt } from "./FilePasswordPrompt";\n',
    ],
    [
      'import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";\nimport { openPdf } from "./pdfDocument";\n',
      'import { previewDownloadFailure, type PreviewFailure } from "./previewFailure";\nimport { cleanDocumentTitle } from "~/atum/documentTitle";\nimport { useStableCallback } from "~/hooks/useStableCallback";\nimport { openPdf } from "./pdfDocument";\n',
    ],
    [
      "  onViewChange?: (view: PdfViewState) => void;\n  onOpenLink?: (url: string, event: MouseEvent) => void;\n  actions?: ReactNode;\n}) {\n",
      "  onViewChange?: (view: PdfViewState) => void;\n  onDocumentTitle?: ((title: string) => void) | undefined;\n  onOpenLink?: (url: string, event: MouseEvent) => void;\n  actions?: ReactNode;\n  targetPage?: number | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n}) {\n",
    ],
    [
      "  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);\n  const [error, setError] = useState<string | null>(null);\n",
      "  const [pdf, setPdf] = useState<PDFDocumentProxy | null>(null);\n  const reportDocumentTitle = useStableCallback((title: string) => {\n    props.onDocumentTitle?.(title);\n  });\n  const hasDocumentTitleListener = props.onDocumentTitle !== undefined;\n  const [error, setError] = useState<string | null>(null);\n",
    ],
    [
      "        const document = await task.promise;\n        if (document.numPages > MAX_PAGES)\n",
      '        const document = await task.promise;\n        if (hasDocumentTitleListener && typeof document.getMetadata === "function") {\n          void document\n            .getMetadata()\n            .then((meta) => {\n              if (controller.signal.aborted) return;\n              const info = meta?.info as Record<string, unknown> | undefined;\n              const rawTitle = typeof info?.Title === "string" ? info.Title : null;\n              const cleaned = cleanDocumentTitle(rawTitle);\n              if (cleaned !== null) reportDocumentTitle(cleaned);\n            })\n            .catch(() => undefined);\n        }\n        if (document.numPages > MAX_PAGES)\n',
    ],
    [
      "    };\n  }, [src, revision, initialPage, savedPosition, allowLargeFile]);\n  const retry = () => {\n",
      "    };\n  }, [\n    src,\n    revision,\n    initialPage,\n    savedPosition,\n    allowLargeFile,\n    hasDocumentTitleListener,\n    reportDocumentTitle,\n  ]);\n  const retry = () => {\n",
    ],
    [
      "  }, [pdf]);\n  const showPage = (index: number) => {\n",
      '  }, [pdf]);\n  const lastAppliedNavRef = useRef<string | null>(null);\n  const lastAppliedHighlightRef = useRef<string | null>(null);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Jump to requested PDF page whenever a navigation request arrives (including while already open).\n  useLayoutEffect(() => {\n    if (!pdf || props.targetPage === undefined || !Number.isFinite(props.targetPage)) return;\n    const requested = Math.min(Math.max(1, Math.trunc(props.targetPage)), pdf.numPages);\n    const navKey = `${props.navigationRequestId ?? 0}:${requested}`;\n    if (lastAppliedNavRef.current === navKey) return;\n    lastAppliedNavRef.current = navKey;\n    jumpToPage(requested - 1);\n  }, [pdf, props.targetPage, props.navigationRequestId]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to and flash highlighted text when work_open_file supplies highlight.\n  useEffect(() => {\n    if (!pdf || !props.highlight) return;\n    const container = scroll.current;\n    if (!container) return;\n    const key = `${props.navigationRequestId ?? 0}:${JSON.stringify(props.highlight)}`;\n    if (lastAppliedHighlightRef.current === key) return;\n    lastAppliedHighlightRef.current = key;\n    if (props.highlight.kind === "text") {\n      return findAndFlashTextInContainer(container, props.highlight);\n    }\n    return flashWorkHighlightElement(container, { scroll: false });\n  }, [pdf, props.highlight, props.navigationRequestId]);\n  const showPage = (index: number) => {\n',
    ],
  ],
  "components/files/office/Presentation.tsx": [
    [
      'import { useEffectEvent, useEffect, useRef, useState } from "react";\nimport { ChevronLeftIcon, ChevronRightIcon } from "lucide-react";\nimport {\n',
      'import { useEffectEvent, useEffect, useRef, useState } from "react";\nimport { ChevronLeftIcon, ChevronRightIcon, MessageSquarePlusIcon } from "lucide-react";\nimport {\n',
    ],
    [
      'import { rasterize } from "./vector-pictures";\n\n',
      'import { rasterize } from "./vector-pictures";\nimport type { WorkPanelHighlightTarget } from "@t3tools/contracts";\nimport { flashWorkHighlightElement } from "~/atum/workHighlight";\nimport { useStableCallback } from "~/hooks/useStableCallback";\n\n',
    ],
    [
      "  onError: (cause: unknown) => void;\n}) {\n",
      "  onError: (cause: unknown) => void;\n  onSlideChange?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;\n  onSlideFeedback?: (slide: { readonly slideIndex: number; readonly slideCount: number }) => void;\n  initialSlide?: number | undefined;\n  targetSlide?: number | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n}) {\n",
    ],
    [
      "  const readMessages = useEffectEvent(() => m);\n  const { onError, bytes: source, onDetails } = props;\n  const gt = useGT();\n",
      "  const readMessages = useEffectEvent(() => m);\n  const {\n    onError,\n    bytes: source,\n    onDetails,\n    onSlideChange,\n    onSlideFeedback,\n    initialSlide,\n    targetSlide,\n    highlight,\n    navigationRequestId,\n  } = props;\n  const gt = useGT();\n",
    ],
    [
      "  const scroll = useRef<((index: number, y?: number) => void) | null>(null);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open and paint slides through a worker whose requests and lifetime belong to this presentation.\n",
      "  const scroll = useRef<((index: number, y?: number) => void) | null>(null);\n  const containerRef = useRef<HTMLDivElement | null>(null);\n  const lastAppliedHighlightRef = useRef<string | null>(null);\n  const lastAppliedNavigationRef = useRef<string | null>(null);\n  const pendingInitialScrollRef = useRef<number | null>(null);\n  const resolveInitialSlide = useEffectEvent((slideCount: number) => {\n    const hasTargetSlide = targetSlide !== undefined && Number.isFinite(targetSlide);\n    const hasInitialSlide = initialSlide !== undefined && Number.isFinite(initialSlide);\n    const resolvedSlide = hasTargetSlide\n      ? Math.min(Math.max(1, Math.trunc(targetSlide)), slideCount)\n      : hasInitialSlide\n        ? Math.min(Math.max(1, Math.trunc(initialSlide)), slideCount)\n        : 1;\n    if (hasTargetSlide) {\n      lastAppliedNavigationRef.current = `${navigationRequestId ?? 0}:${targetSlide}`;\n    }\n    return resolvedSlide;\n  });\n  const reportSlideChange = useStableCallback(\n    (slide: { readonly slideIndex: number; readonly slideCount: number }) => {\n      onSlideChange?.(slide);\n    },\n  );\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Open and paint slides through a worker whose requests and lifetime belong to this presentation.\n",
    ],
    [
      "          );\n        setOpened({ slides, paint });\n        onDetails(\n",
      "          );\n        const resolvedSlide = resolveInitialSlide(slides.length);\n        const initialPageIndex = resolvedSlide - 1;\n        pendingInitialScrollRef.current = initialPageIndex > 0 ? initialPageIndex : null;\n        setOpened({ slides, paint });\n        setPage(initialPageIndex);\n        reportSlideChange({ slideIndex: resolvedSlide, slideCount: slides.length });\n        onDetails(\n",
    ],
    [
      "    };\n  }, [source, onDetails, onError]);\n  if (!opened) return <FileSurfaceLoading />;\n  const select = (index: number) => {\n    setPage(index);\n    scroll.current?.(index);\n",
      '    };\n  }, [source, onDetails, onError, reportSlideChange]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to the restored or initially requested slide once OfficePages mounts.\n  useEffect(() => {\n    if (!opened || pendingInitialScrollRef.current === null) return;\n    const targetIndex = pendingInitialScrollRef.current;\n    pendingInitialScrollRef.current = null;\n    scroll.current?.(targetIndex);\n  }, [opened]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Jump to requested slide whenever a navigation request arrives (including while already open).\n  useEffect(() => {\n    if (!opened || targetSlide === undefined || !Number.isFinite(targetSlide)) return;\n    const navKey = `${navigationRequestId ?? 0}:${targetSlide}`;\n    if (lastAppliedNavigationRef.current === navKey) return;\n    lastAppliedNavigationRef.current = navKey;\n    const clampedIndex = Math.min(Math.max(1, Math.trunc(targetSlide)), opened.slides.length) - 1;\n    setPage(clampedIndex);\n    reportSlideChange({ slideIndex: clampedIndex + 1, slideCount: opened.slides.length });\n    scroll.current?.(clampedIndex);\n  }, [opened, targetSlide, navigationRequestId, reportSlideChange]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Flash highlighted slide target when work_open_file supplies highlight.\n  useEffect(() => {\n    if (!opened || !highlight) return;\n    const key = `${navigationRequestId ?? 0}:${JSON.stringify(highlight)}`;\n    if (lastAppliedHighlightRef.current === key) return;\n    lastAppliedHighlightRef.current = key;\n    let cancelled = false;\n    if (highlight.kind === "slideShape" && highlight.slide !== undefined) {\n      const clampedIndex =\n        Math.min(Math.max(1, Math.trunc(highlight.slide)), opened.slides.length) - 1;\n      queueMicrotask(() => {\n        if (cancelled) return;\n        setPage(clampedIndex);\n        reportSlideChange({ slideIndex: clampedIndex + 1, slideCount: opened.slides.length });\n        scroll.current?.(clampedIndex);\n      });\n    }\n    const container = containerRef.current;\n    const cleanupFlash = container\n      ? flashWorkHighlightElement(container, { scroll: false })\n      : undefined;\n    return () => {\n      cancelled = true;\n      cleanupFlash?.();\n    };\n  }, [opened, highlight, navigationRequestId, reportSlideChange]);\n  if (!opened) return <FileSurfaceLoading />;\n  const handlePageChange = (index: number) => {\n    setPage(index);\n    reportSlideChange({ slideIndex: index + 1, slideCount: opened.slides.length });\n  };\n  const select = (index: number) => {\n    handlePageChange(index);\n    scroll.current?.(index);\n',
    ],
    [
      '  return (\n    <div className="flex min-h-0 flex-1 flex-col">\n      <div className={FILE_SURFACE_SUBHEADER_CLASS}>\n',
      '  return (\n    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">\n      <div className={FILE_SURFACE_SUBHEADER_CLASS}>\n',
    ],
    [
      "        </FileSurfaceAction>\n      </div>\n",
      '        </FileSurfaceAction>\n        {onSlideFeedback ? (\n          <FileSurfaceAction\n            label={gt`Ask about slide ${{ page: String(page + 1) }}`}\n            onPress={() => {\n              const slide = { slideIndex: page + 1, slideCount: opened.slides.length };\n              reportSlideChange(slide);\n              onSlideFeedback(slide);\n            }}\n          >\n            <MessageSquarePlusIcon className="size-3.5" />\n          </FileSurfaceAction>\n        ) : null}\n      </div>\n',
    ],
    [
      '          kind="slide"\n          scrollRef={scroll}\n          onPageChange={setPage}\n          onError={onError}\n',
      '          kind="slide"\n          initialPage={page}\n          scrollRef={scroll}\n          onPageChange={handlePageChange}\n          onError={onError}\n',
    ],
  ],
  "components/files/office/Spreadsheet.tsx": [
    [
      'import * as Schema from "effect/Schema";\nimport { resolveEventKeys } from "@t3tools/shared/keybindingMatching";\n',
      'import type { WorkPanelHighlightTarget } from "@t3tools/contracts";\nimport * as Schema from "effect/Schema";\nimport { flashWorkHighlightElement, parseA1CellRange } from "~/atum/workHighlight";\nimport { resolveEventKeys } from "@t3tools/shared/keybindingMatching";\n',
    ],
    [
      "  onError: (cause: unknown) => void;\n}) {\n",
      "  onError: (cause: unknown) => void;\n  initialSheet?: string | undefined;\n  targetSheet?: string | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n  onSheetChange?: ((sheetName: string) => void) | undefined;\n}) {\n",
    ],
    [
      "  const readMessages = useEffectEvent(() => m);\n  const { onError, bytes: source, onDetails, view } = props;\n  const gt = useGT();\n",
      "  const readMessages = useEffectEvent(() => m);\n  const {\n    onError,\n    bytes: source,\n    onDetails,\n    view,\n    initialSheet,\n    targetSheet,\n    highlight,\n    navigationRequestId,\n    onSheetChange,\n  } = props;\n  const gt = useGT();\n",
    ],
    [
      "  const picking = useRef<AbortController | null>(null);\n  const sheetView = useRef<HTMLDivElement>(null);\n",
      "  const picking = useRef<AbortController | null>(null);\n  const lastAppliedNavigationRef = useRef<string | null>(null);\n  const lastAppliedHighlightRef = useRef<string | null>(null);\n  const containerRef = useRef<HTMLDivElement>(null);\n  const sheetView = useRef<HTMLDivElement>(null);\n",
    ],
    [
      "          setPreview({ opened: { ...opened, layout, target, selection: undefined, focusGrid } });\n        }\n",
      "          setPreview({ opened: { ...opened, layout, target, selection: undefined, focusGrid } });\n          const nextTab = opened.tabs.find((candidate) => candidate.index === sheet);\n          if (nextTab) onSheetChange?.(nextTab.name);\n        }\n",
    ],
    [
      "  };\n  if (!preview) return <FileSurfaceLoading />;\n",
      '  };\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Switch to the requested or restored sheet tab when a navigation request or initial sheet arrives.\n  useEffect(() => {\n    const effectiveSheet = targetSheet ?? initialSheet;\n    if (!preview || !effectiveSheet) return;\n    const normalized = effectiveSheet.trim().toLowerCase();\n    if (!normalized) return;\n    const navKey = `${targetSheet !== undefined ? (navigationRequestId ?? 0) : "init"}:${normalized}`;\n    if (lastAppliedNavigationRef.current === navKey) return;\n    lastAppliedNavigationRef.current = navKey;\n    const tab = preview.opened.tabs.find(\n      (candidate) => candidate.name.toLowerCase() === normalized,\n    );\n    if (!tab || tab.index === preview.opened.layout.info.activeSheet) return;\n    picking.current?.abort();\n    const controller = new AbortController();\n    picking.current = controller;\n    const { opened } = preview;\n    void opened.engine\n      .call("show", { sheet: tab.index }, { signal: controller.signal })\n      .then((layout) => {\n        if (!controller.signal.aborted) {\n          setPreview({ opened: { ...opened, layout } });\n          onSheetChange?.(tab.name);\n        }\n      })\n      .catch(() => {\n        if (!controller.signal.aborted)\n          setPreview({ opened, error: m(msg("This sheet could not be opened.")) });\n      });\n  }, [preview, initialSheet, targetSheet, navigationRequestId, onSheetChange]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Highlight and select requested A1 cell range when work_open_file supplies highlight.\n  useEffect(() => {\n    if (!preview || !highlight) return;\n    const key = `${navigationRequestId ?? 0}:${JSON.stringify(highlight)}`;\n    if (lastAppliedHighlightRef.current === key) return;\n    lastAppliedHighlightRef.current = key;\n    if (highlight.kind === "cellRange") {\n      const parsed = parseA1CellRange(highlight.range, highlight.sheet);\n      if (parsed !== null) {\n        const rangeSelection: Selection = {\n          anchor: parsed.start,\n          focus: parsed.end,\n        };\n        const targetTab =\n          parsed.sheet !== undefined\n            ? preview.opened.tabs.find(\n                (candidate) => candidate.name.toLowerCase() === parsed.sheet!.toLowerCase(),\n              )\n            : undefined;\n        if (targetTab && targetTab.index !== preview.opened.layout.info.activeSheet) {\n          picking.current?.abort();\n          const controller = new AbortController();\n          picking.current = controller;\n          const { opened } = preview;\n          void opened.engine\n            .call("show", { sheet: targetTab.index }, { signal: controller.signal })\n            .then((layout) => {\n              if (!controller.signal.aborted) {\n                setPreview({\n                  opened: {\n                    ...opened,\n                    layout,\n                    target: parsed.start,\n                    selection: rangeSelection,\n                  },\n                });\n                onSheetChange?.(targetTab.name);\n              }\n            })\n            .catch(() => undefined);\n        } else {\n          const nextStart = parsed.start;\n          queueMicrotask(() => {\n            setPreview((current) =>\n              current\n                ? {\n                    ...current,\n                    opened: {\n                      ...current.opened,\n                      target: nextStart,\n                      selection: rangeSelection,\n                    },\n                  }\n                : current,\n            );\n          });\n        }\n      }\n    }\n    const container = containerRef.current;\n    if (!container) return;\n    return flashWorkHighlightElement(container, { scroll: false });\n  }, [preview, highlight, navigationRequestId, onSheetChange]);\n  if (!preview) return <FileSurfaceLoading />;\n',
    ],
    [
      '  return (\n    <div className="flex min-h-0 flex-1 flex-col">\n      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}\n',
      '  return (\n    <div ref={containerRef} className="flex min-h-0 flex-1 flex-col">\n      {error ? <FileSurfaceNotice>{error}</FileSurfaceNotice> : null}\n',
    ],
  ],
  "components/files/office/WordDocument.tsx": [
    [
      '/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */\nimport { useMessages, msg, plural, part } from "gt-react";\nimport { useEffectEvent, Fragment, useEffect, useRef, useState } from "react";\n\nimport { FileSurfaceLoading, selectRenderedContentOnSelectAll } from "../fileSurfaceChrome";\n',
      '/* oxlint-disable react/no-unstable-nested-components -- These callbacks return overlays, and are invoked as render functions. */\nimport type { WorkPanelHighlightTarget } from "@t3tools/contracts";\nimport { useMessages, msg, plural, part } from "gt-react";\nimport { useEffectEvent, Fragment, useEffect, useRef, useState } from "react";\nimport { findAndFlashTextInContainer, flashWorkHighlightElement } from "~/atum/workHighlight";\nimport { FileSurfaceLoading, selectRenderedContentOnSelectAll } from "../fileSurfaceChrome";\n',
    ],
    [
      "  engine: ReturnType<typeof createWorkerClient<WordMethods>>;\n};\n",
      "  engine: ReturnType<typeof createWorkerClient<WordMethods>>;\n  loading: boolean;\n};\n",
    ],
    [
      "  onError: (cause: unknown) => void;\n}) {\n",
      "  onError: (cause: unknown) => void;\n  initialPage?: number | undefined;\n  targetPage?: number | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n}) {\n",
    ],
    [
      "  const readMessages = useEffectEvent(() => m);\n  const { onError, bytes, onDetails } = props;\n  const [opened, setOpened] = useState<Opened>();\n  const scroll = useRef<((index: number, y?: number) => void) | null>(null);\n  const view = useRef<HTMLDivElement>(null);\n",
      "  const readMessages = useEffectEvent(() => m);\n  const { onError, bytes, onDetails, initialPage, targetPage, highlight, navigationRequestId } =\n    props;\n  const [opened, setOpened] = useState<Opened>();\n  const scroll = useRef<((index: number, y?: number) => void) | null>(null);\n  const lastAppliedNavigationRef = useRef<string | null>(null);\n  const lastAppliedHighlightRef = useRef<string | null>(null);\n  const view = useRef<HTMLDivElement>(null);\n",
    ],
    [
      "        if (controller.signal.aborted) return;\n        setOpened({ pages: first.pages, paint, engine });\n        onDetails(\n",
      "        if (controller.signal.aborted) return;\n        setOpened({ pages: first.pages, paint, engine, loading: first.loading });\n        onDetails(\n",
    ],
    [
      '            throw new Error(readMessages()(msg("Preview limited to 1,000 pages.")));\n          setOpened({ pages: step.pages, paint, engine });\n          onDetails(\n',
      '            throw new Error(readMessages()(msg("Preview limited to 1,000 pages.")));\n          setOpened({ pages: step.pages, paint, engine, loading: false });\n          onDetails(\n',
    ],
    [
      "  }, [bytes, onDetails, onError]);\n  if (!opened) return <FileSurfaceLoading />;\n",
      '  }, [bytes, onDetails, onError]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Scroll to requested or restored page once laid out or whenever a new navigation request arrives while already open.\n  useEffect(() => {\n    const effectivePage =\n      targetPage !== undefined && Number.isFinite(targetPage)\n        ? targetPage\n        : initialPage !== undefined && Number.isFinite(initialPage)\n          ? initialPage\n          : undefined;\n    if (!opened || opened.pages.length === 0 || effectivePage === undefined) return;\n    const requested = Math.max(1, Math.trunc(effectivePage));\n    const navKey = `${targetPage !== undefined ? (navigationRequestId ?? 0) : "init"}:${requested}`;\n    if (lastAppliedNavigationRef.current === navKey) return;\n    const clampedIndex = Math.min(requested, opened.pages.length) - 1;\n    scroll.current?.(clampedIndex);\n    // Keep pending until full layout completes if the requested page has not been laid out yet.\n    if (!opened.loading || opened.pages.length >= requested) {\n      lastAppliedNavigationRef.current = navKey;\n    }\n  }, [opened, initialPage, targetPage, navigationRequestId]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Flash highlighted text target when work_open_file supplies highlight.\n  useEffect(() => {\n    if (!opened || !highlight) return;\n    const container = view.current;\n    if (!container) return;\n    const key = `${navigationRequestId ?? 0}:${JSON.stringify(highlight)}`;\n    if (lastAppliedHighlightRef.current === key) return;\n    lastAppliedHighlightRef.current = key;\n    if (highlight.kind === "text") {\n      return findAndFlashTextInContainer(container, highlight);\n    }\n    return flashWorkHighlightElement(container, { scroll: false });\n  }, [opened, highlight, navigationRequestId]);\n  if (!opened) return <FileSurfaceLoading />;\n',
    ],
  ],
  "components/settings/ProviderSettingsPanel.tsx": [
    [
      'import { SettingsGroup } from "./SettingsGroup";\n',
      'import { atumProviderName } from "@t3tools/shared/atumModels";\nimport { isProviderSettingsVisible } from "./providerSettingsVisibility";\nimport {\n  accountFallbackOrder,\n  accountFallbackOrderPatch,\n  autoswitchProviders,\n  providerAutoswitchAvailable,\n} from "../../atum/providerAutoswitch";\nimport { useAtumSurfaceMode } from "../../atum/surfaceMode";\nimport { useAtumWorkSettings, useUpdateAtumWorkSettings } from "../../atum/workSettings";\nimport { canOpenHostSettings, openHostSettings } from "../../atum/hostSettings";\nimport { providerInstanceEntriesFor } from "../../providerInstances";\nimport { ProviderFallbackSettings } from "./ProviderFallbackSettings";\nimport { SettingsGroup } from "./SettingsGroup";\n',
    ],
    [
      'import { ProviderUpdatesAction } from "../ProviderUpdatesAction";\nimport { Button } from "../ui/button";\nimport {\n',
      'import { ProviderUpdatesAction } from "../ProviderUpdatesAction";\nimport { Button, InlineButton } from "../ui/button";\nimport {\n',
    ],
    [
      'import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";\nimport { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";\n',
      'import { ProviderSetupSection, readAntigravityAuthMethod } from "./ProviderSetupSection";\nimport { WorkClaudeSetupSection } from "./WorkClaudeSetupSection";\nimport { ProviderAuthenticationSection } from "./ProviderAuthenticationSection";\n',
    ],
    [
      "\nfunction providerInstanceName(instance: ProviderInstanceConfig): string {\n  return (\n    instance.displayName?.trim() ||\n",
      "\nfunction providerInstanceName(\n  instanceId: ProviderInstanceId,\n  instance: ProviderInstanceConfig,\n): string {\n  return (\n    atumProviderName(instanceId, instance.driver) ||\n    instance.displayName?.trim() ||\n",
    ],
    [
      "  readonly projectIds?: readonly ProjectId[];\n}\n",
      '  readonly projectIds?: readonly ProjectId[];\n  readonly focused?: boolean;\n}\n\nfunction AccountPlansLink() {\n  if (!canOpenHostSettings()) return null;\n  return (\n    <p className="px-1 text-xs text-muted-foreground">\n      <T>Plans for your account are in Settings › Connections.</T>{" "}\n      <InlineButton onClick={() => void openHostSettings("aiPlans")}>\n        <T>Open AI plans</T>\n      </InlineButton>\n    </p>\n  );\n}\n',
    ],
    [
      '    <SettingsPageContainer className="@container/providers gap-8">\n      <ProviderSettingsPanelContent\n',
      '    <SettingsPageContainer className="@container/providers gap-8">\n      {target.focused ? null : <AccountPlansLink />}\n      <ProviderSettingsPanelContent\n',
    ],
    [
      "      />\n    </SettingsPageContainer>\n",
      "      />\n      {target.focused ? <AccountPlansLink /> : null}\n    </SettingsPageContainer>\n",
    ],
    [
      "          projectIds={target.projectIds ?? []}\n        />\n",
      "          projectIds={target.projectIds ?? []}\n          focused={target.focused === true}\n        />\n",
    ],
    [
      "  deviceTabs,\n  targetInstanceId,\n  projectIds,\n}: {\n  readonly environment: EnvironmentPresentation;\n  readonly deviceTabs?: ReactNode;\n",
      "  deviceTabs,\n  targetInstanceId,\n  projectIds,\n  focused,\n}: {\n  readonly environment: EnvironmentPresentation;\n  readonly deviceTabs?: ReactNode;\n",
    ],
    [
      "  readonly targetInstanceId?: ProviderInstanceId | undefined;\n  readonly projectIds: readonly ProjectId[];\n}) {\n  const sessionState = useEnvironmentSessionState(environment.environmentId);\n",
      "  readonly targetInstanceId?: ProviderInstanceId | undefined;\n  readonly projectIds: readonly ProjectId[];\n  readonly focused: boolean;\n}) {\n  const sessionState = useEnvironmentSessionState(environment.environmentId);\n",
    ],
    [
      "      operateAccess={operateAccess}\n      deviceTabs={deviceTabs}\n      targetInstanceId={targetInstanceId}\n      projectIds={projectIds}\n    />\n  );\n}\n\n",
      "      operateAccess={operateAccess}\n      deviceTabs={deviceTabs}\n      targetInstanceId={targetInstanceId}\n      projectIds={projectIds}\n      focused={focused}\n    />\n  );\n}\n\n",
    ],
    ["  projectIds,\n}: {\n", "  projectIds,\n  focused = false,\n}: {\n"],
    [
      "  readonly projectIds: readonly ProjectId[];\n}) {\n",
      "  readonly projectIds: readonly ProjectId[];\n  readonly focused?: boolean;\n}) {\n",
    ],
    [
      "      projectIds={projectIds}\n    />\n",
      "      projectIds={projectIds}\n      focused={focused}\n    />\n",
    ],
    [
      "  projectIds = NO_PROJECT_IDS,\n}: {\n",
      "  projectIds = NO_PROJECT_IDS,\n  focused = false,\n}: {\n",
    ],
    [
      "  readonly readOnly?: boolean;\n}) {\n",
      "  readonly readOnly?: boolean;\n  readonly focused?: boolean;\n}) {\n",
    ],
    [
      "  const updateSettings = useUpdateEnvironmentSettings(environmentId);\n  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);\n",
      '  const updateSettings = useUpdateEnvironmentSettings(environmentId);\n  const workSettings = useAtumWorkSettings(environmentId);\n  const updateWorkSettings = useUpdateAtumWorkSettings(environmentId);\n  const workSurface = useAtumSurfaceMode(null, environmentId) === "work";\n  const updateModelPreferences = useUpdateEnvironmentModelPreferences(environmentId);\n',
    ],
    [
      "  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {\n    const driver = instance.driver;\n",
      "  for (const [rawId, instance] of Object.entries(settings.providerInstances ?? {})) {\n    if (!isProviderSettingsVisible(instance)) continue;\n    const driver = instance.driver;\n",
    ],
    [
      "      hasDefaultSlot &&\n      !slotTakenByOtherDriver &&\n",
      "      hasDefaultSlot &&\n      isProviderSettingsVisible(explicitInstance ?? {}) &&\n      !slotTakenByOtherDriver &&\n",
    ],
    [
      "      const confirmed = await confirmProviderInstanceRemoval(\n        gt`Remove the ${{ provider: providerInstanceName(instance) }} provider instance?`,\n      );\n",
      "      const confirmed = await confirmProviderInstanceRemoval(\n        gt`Remove the ${{ provider: providerInstanceName(instanceId, instance) }} provider instance?`,\n      );\n",
    ],
    [
      '    const confirmed = await confirmProviderInstanceRemoval(\n      gt`Reset the ${{ provider: providerInstanceName(instance) }} provider to its defaults?`,\n      turnsOff ? ` ${gt`It will also be turned off.`}` : "",\n',
      '    const confirmed = await confirmProviderInstanceRemoval(\n      gt`Reset the ${{ provider: providerInstanceName(instanceId, instance) }} provider to its defaults?`,\n      turnsOff ? ` ${gt`It will also be turned off.`}` : "",\n',
    ],
    [
      "  };\n\n  return (\n    <>\n",
      '  };\n\n  const providerStatusAction = (\n    <div className="-me-2 flex min-w-0 items-center gap-2">\n      <ProviderUpdatesAction />\n      <SharedTooltipTrigger\n        render={\n          <Button\n            size="xs"\n            variant="ghost-muted"\n            disabled={isRefreshingProviders || !canRefreshProviders}\n            aria-busy={isRefreshingProviders}\n            onClick={() => void refreshProviders()}\n          >\n            <RefreshIcon refreshing={isRefreshingProviders} />\n            <span className="sr-only">\n              <T>Refresh provider status</T>\n            </span>\n            <span className="hidden min-w-0 truncate sm:inline">\n              {isRefreshingProviders ? (\n                gt`Refreshing providers`\n              ) : (\n                <ProviderLastChecked environmentId={environmentId} />\n              )}\n            </span>\n          </Button>\n        }\n        label={\n          <>\n            <T>Refresh provider status</T>\n          </>\n        }\n      />\n    </div>\n  );\n  const readOnlyNotice = readOnly ? (\n    <SettingsGroup divided={false} className="overflow-hidden">\n      <SettingsRow\n        title={gt`Limited permissions`}\n        description={gt`This session can view ${{ environment: environmentLabel }}\'s providers but can\'t change their settings.`}\n      />\n    </SettingsGroup>\n  ) : null;\n  const missingProviderMessage = (\n    <div className="p-6 text-sm text-muted-foreground">\n      {targetInstanceMissing\n        ? gt`This provider instance is no longer available on this device.`\n        : gt`No providers configured.`}\n    </div>\n  );\n\n  if (focused) {\n    return (\n      <SettingsSection\n        {...searchableSetting("providers")}\n        variant="plain"\n        headerAction={providerStatusAction}\n      >\n        {readOnlyNotice}\n        <SettingsGroup divided={false} className="overflow-hidden">\n          <div data-provider-detail data-provider-focused="" className="min-w-0">\n            {selectedRow ? (\n              <div className="space-y-6 py-4">{renderProviderInstance(selectedRow, "editor")}</div>\n            ) : (\n              missingProviderMessage\n            )}\n          </div>\n        </SettingsGroup>\n      </SettingsSection>\n    );\n  }\n\n  return (\n    <>\n',
    ],
    [
      '        }\n        headerAction={\n          // The ghost button\'s padding would inset its label, so pull the text to the card edge.\n          <div className="-me-2 flex min-w-0 items-center gap-2">\n            <ProviderUpdatesAction />\n            <SharedTooltipTrigger\n              render={\n                <Button\n                  size="xs"\n                  variant="ghost-muted"\n                  disabled={isRefreshingProviders || !canRefreshProviders}\n                  aria-busy={isRefreshingProviders}\n                  onClick={() => void refreshProviders()}\n                >\n                  <RefreshIcon refreshing={isRefreshingProviders} />\n                  <span className="sr-only">\n                    <T>Refresh provider status</T>\n                  </span>\n                  <span className="hidden min-w-0 truncate sm:inline">\n                    {isRefreshingProviders ? (\n                      gt`Refreshing providers`\n                    ) : (\n                      <ProviderLastChecked environmentId={environmentId} />\n                    )}\n                  </span>\n                </Button>\n              }\n              label={\n                <>\n                  <T>Refresh provider status</T>\n                </>\n              }\n            />\n          </div>\n        }\n      >\n',
      "        }\n        headerAction={providerStatusAction}\n      >\n",
    ],
    [
      "        ) : null}\n        {readOnly ? (\n          <SettingsGroup divided={false} className=\"overflow-hidden\">\n            <SettingsRow\n              title={gt`Limited permissions`}\n              description={gt`This session can view ${{ environment: environmentLabel }}'s providers but can't change their settings.`}\n            />\n          </SettingsGroup>\n        ) : null}\n        <SettingsGroup\n",
      "        ) : null}\n        {readOnlyNotice}\n        <SettingsGroup\n",
    ],
    [
      '            ) : (\n              <div className="p-6 text-sm text-muted-foreground">\n                {targetInstanceMissing\n                  ? gt`This provider instance is no longer available on this device.`\n                  : gt`No providers configured.`}\n              </div>\n            )}\n',
      "            ) : (\n              missingProviderMessage\n            )}\n",
    ],
    [
      "        </SettingsGroup>\n      </SettingsSection>\n\n      <UsageProviderSettings\n",
      "        </SettingsGroup>\n      </SettingsSection>\n\n      {providerAutoswitchAvailable && workSurface ? (\n        <ProviderFallbackSettings\n          order={accountFallbackOrder(workSettings)}\n          providers={autoswitchProviders(\n            providerInstanceEntriesFor(serverProviders, settings, null).filter(\n              isProviderSettingsVisible,\n            ),\n          )}\n          disabled={readOnly || !canWriteSettings}\n          onChange={(order) => void updateWorkSettings(accountFallbackOrderPatch(order))}\n          onSignIn={setSelectedInstanceId}\n        />\n      ) : null}\n\n      <UsageProviderSettings\n",
    ],
    [
      "          !readOnly &&\n          liveProvider &&\n",
      '          !readOnly &&\n          window.atumWork &&\n          driver === "claudeAgent" &&\n          liveProvider ? (\n          <WorkClaudeSetupSection environmentId={environmentId} provider={liveProvider} />\n        ) : mode === "editor" &&\n          !readOnly &&\n          liveProvider &&\n',
    ],
  ],
  "components/sidebar/mainAppLocation.ts": [
    [
      '\nimport { GUEST_PAGE_PATH } from "../../guestPage";\n',
      '\nimport {\n  readStoredSettingsReturnHref,\n  reportSettingsClosedToHost,\n  storeSettingsReturnHref,\n} from "../../atum/hostSettings";\nimport { GUEST_PAGE_PATH } from "../../guestPage";\n',
    ],
    [
      "let appModalEntryKeys: string[] = [];\n// Modal entries left as forward history when a modal closed on the document's first entry. Kept\n",
      'let appModalEntryKeys: string[] = [];\n// An intentional Settings close waiting to land on its target: `href` is that target, or null when\n// the close fell back to the app root (which may redirect), so the first main-app page counts.\nlet pendingSettingsCloseReport: { readonly href: string | null } | null = null;\n\n/** A new Settings dialog supersedes any close report still waiting from an earlier one. */\nexport function clearPendingSettingsCloseReport() {\n  pendingSettingsCloseReport = null;\n}\n\nfunction settlePendingSettingsCloseReport(pathname: string, href: string) {\n  const pending = pendingSettingsCloseReport;\n  if (!pending || isAppModalPage(pathname)) return;\n  if (pending.href !== null && pending.href !== href) return;\n  pendingSettingsCloseReport = null;\n  reportSettingsClosedToHost();\n}\n\nexport function acceptStoredReturnHref(stored: string | null): string | null {\n  if (!stored || !stored.startsWith("/") || stored.startsWith("//") || stored.includes("\\\\"))\n    return null;\n  let pathname: string;\n  try {\n    pathname = new URL(stored, "http://atum.invalid").pathname;\n  } catch {\n    return null;\n  }\n  return isAppModalPage(pathname) || SHELL_LESS_PATHS.has(pathname) ? null : stored;\n}\n// Modal entries left as forward history when a modal closed on the document\'s first entry. Kept\n',
    ],
    [
      "    const { pathname } = router.state.location;\n    if (isShellLessPage(pathname)) return;\n",
      "    const { pathname } = router.state.location;\n    settlePendingSettingsCloseReport(\n      pathname,\n      withoutAssistantCitationHash(router.state.location.href),\n    );\n    if (isShellLessPage(pathname)) return;\n",
    ],
    [
      "    const href = withoutAssistantCitationHash(router.state.location.href);\n    appModalReturnLocations.push({\n",
      "    const href = withoutAssistantCitationHash(router.state.location.href);\n    storeSettingsReturnHref(href);\n    appModalReturnLocations.push({\n",
    ],
    [
      "  record();\n  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.\n",
      '  record();\n  if (appModalReturnLocations.length === 0 && isAppModalPage(router.state.location.pathname)) {\n    const stored = acceptStoredReturnHref(readStoredSettingsReturnHref());\n    if (stored) {\n      appModalReturnLocations.push({\n        href: stored,\n        historyIndex: Number.NaN,\n        isHistoryEntry: false,\n        threadTarget: null,\n        isImporterOverAppModal: false,\n      });\n      const storedPathname = new URL(stored, "http://atum.invalid").pathname;\n      if (!isSidebarUtilityPage(storedPathname)) mainAppHref = stored;\n    }\n  }\n  // Forward onto a dismissed modal returns to the page it closed to instead of reopening it.\n',
    ],
    [
      '  const router = useRouter();\n  return () => {\n    const returnLocation = appModalReturnLocations.at(-1);\n    const href = returnLocation?.href ?? "/";\n    const returnIndex = returnLocation?.isHistoryEntry ? returnLocation.historyIndex : Number.NaN;\n',
      '  const router = useRouter();\n  return (options?: { readonly reportClose?: boolean }) => {\n    const returnLocation = appModalReturnLocations.at(-1);\n    const target = returnLocation?.href ?? mainAppHref;\n    const href = target ?? "/";\n    const arm = () => {\n      if (options?.reportClose) pendingSettingsCloseReport = { href: target };\n    };\n    const returnIndex = returnLocation?.isHistoryEntry ? returnLocation.historyIndex : Number.NaN;\n',
    ],
    [
      "    // client navigation.\n    if (!(returnIndex >= initialHistoryIndex && steps > 0))\n      return navigate({ href, replace: true });\n    // Stepping back past this document's first entry reloads the page, so return to that entry\n",
      "    // client navigation.\n    if (!(returnIndex >= initialHistoryIndex && steps > 0)) {\n      arm();\n      return navigate({ href, replace: true });\n    }\n    // Stepping back past this document's first entry reloads the page, so return to that entry\n",
    ],
    [
      "    if (returnIndex === initialHistoryIndex) {\n      dismissAppModalEntries(appModalEntryKeys);\n",
      "    if (returnIndex === initialHistoryIndex) {\n      arm();\n      dismissAppModalEntries(appModalEntryKeys);\n",
    ],
    [
      "      unsubscribe();\n      void navigate({ href });\n",
      "      unsubscribe();\n      arm();\n      void navigate({ href });\n",
    ],
  ],
  "components/files/BrowserDocumentFrame.tsx": [
    [
      '  THREAD_JUMP_KEYBINDING_COMMANDS,\n} from "@t3tools/contracts";\nimport {\n',
      '  THREAD_JUMP_KEYBINDING_COMMANDS,\n  type WorkPanelHighlightTarget,\n} from "@t3tools/contracts";\nimport { buildWorkHtmlHighlightMessage, flashWorkHighlightElement } from "~/atum/workHighlight";\nimport {\n',
    ],
    [
      '} from "@t3tools/shared/keybindings";\nimport {\n',
      '} from "@t3tools/shared/keybindings";\nimport {\n  ATUM_DECK_MAX_SLIDES,\n  atumDeckGotoMessage,\n  readAtumDeckSlideMessage,\n} from "@t3tools/shared/workDeckTemplate";\nimport {\n',
    ],
    [
      "  actions?: ReactNode;\n}) {\n  const [view, setView] = useState<PdfViewState>({ page: 0, offset: 0, zoom: null, left: 0 });\n  return (\n",
      "  actions?: ReactNode;\n  initialPage?: number | undefined;\n  initialZoom?: number | undefined;\n  initialScroll?: { readonly x: number; readonly y: number } | undefined;\n  onPdfViewChange?:\n    | ((view: {\n        readonly page: number;\n        readonly zoom?: number;\n        readonly scroll?: { readonly x: number; readonly y: number };\n      }) => void)\n    | undefined;\n  onDocumentTitle?: ((title: string) => void) | undefined;\n  targetPage?: number | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n}) {\n  const [view, setView] = useState<PdfViewState>(() => ({\n    page:\n      props.initialPage !== undefined &&\n      Number.isFinite(props.initialPage) &&\n      props.initialPage >= 1\n        ? Math.trunc(props.initialPage) - 1\n        : 0,\n    offset: props.initialScroll?.y ?? 0,\n    zoom:\n      props.initialZoom !== undefined && Number.isFinite(props.initialZoom) && props.initialZoom > 0\n        ? props.initialZoom\n        : null,\n    left: props.initialScroll?.x ?? 0,\n  }));\n  const handleViewChange = (next: PdfViewState) => {\n    setView(next);\n    props.onPdfViewChange?.({\n      page: next.page + 1,\n      ...(next.zoom !== null ? { zoom: next.zoom } : {}),\n      scroll: { x: next.left, y: next.offset },\n    });\n  };\n  return (\n",
    ],
    [
      "      isLocalFile={props.isLocalFile}\n      positionKey={props.documentKey}\n      initialView={view}\n      onViewChange={setView}\n      threadRef={props.threadRef}\n      actions={props.actions}\n    />\n",
      "      isLocalFile={props.isLocalFile}\n      positionKey={props.onPdfViewChange ? undefined : props.documentKey}\n      initialView={view}\n      onViewChange={handleViewChange}\n      onDocumentTitle={props.onDocumentTitle}\n      threadRef={props.threadRef}\n      actions={props.actions}\n      targetPage={props.targetPage}\n      highlight={props.highlight}\n      navigationRequestId={props.navigationRequestId}\n    />\n",
    ],
    [
      "  isLocalFile: boolean;\n  positionKey: string;\n  initialView: PdfViewState;\n  onViewChange: (view: PdfViewState) => void;\n  threadRef: ScopedThreadRef | undefined;\n  actions?: ReactNode;\n}) {\n",
      "  isLocalFile: boolean;\n  positionKey: string | undefined;\n  initialView: PdfViewState;\n  onViewChange: (view: PdfViewState) => void;\n  onDocumentTitle?: ((title: string) => void) | undefined;\n  threadRef: ScopedThreadRef | undefined;\n  actions?: ReactNode;\n  targetPage?: number | undefined;\n  highlight?: WorkPanelHighlightTarget | undefined;\n  navigationRequestId?: number | undefined;\n}) {\n",
    ],
    [
      "    props.isLocalFile &&\n    !isElectron &&\n",
      "    props.isLocalFile &&\n    props.positionKey !== undefined &&\n    !isElectron &&\n",
    ],
    [
      '    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);\n  return native ? (\n',
      '    !(navigator.platform === "MacIntel" && navigator.maxTouchPoints > 1);\n  const nativeHash =\n    props.targetPage !== undefined && Number.isFinite(props.targetPage) && props.targetPage >= 1\n      ? `#page=${Math.trunc(props.targetPage)}&navpanes=0&view=FitH`\n      : "#navpanes=0&view=FitH";\n  return native ? (\n',
    ],
    [
      '    <iframe\n      src={`${src.split("#", 1)[0]}#navpanes=0&view=FitH`}\n      title={props.title}\n',
      '    <iframe\n      key={\n        props.targetPage === undefined\n          ? "default"\n          : `${props.navigationRequestId ?? 0}:${props.targetPage}`\n      }\n      src={`${src.split("#", 1)[0]}${nativeHash}`}\n      title={props.title}\n',
    ],
    [
      "        isLocalFile={props.isLocalFile}\n        positionKey={props.positionKey}\n        initialView={props.initialView}\n        onViewChange={props.onViewChange}\n        onOpenLink={(url, event) => {\n",
      "        isLocalFile={props.isLocalFile}\n        {...(props.positionKey === undefined ? {} : { positionKey: props.positionKey })}\n        initialView={props.initialView}\n        onViewChange={props.onViewChange}\n        onDocumentTitle={props.onDocumentTitle}\n        onOpenLink={(url, event) => {\n",
    ],
    [
      "        actions={props.actions}\n      />\n",
      "        actions={props.actions}\n        targetPage={props.targetPage}\n        highlight={props.highlight}\n        navigationRequestId={props.navigationRequestId}\n      />\n",
    ],
    [
      "  readonly pdfActions?: ReactNode;\n}) {\n",
      "  readonly pdfActions?: ReactNode;\n  readonly initialPage?: number | undefined;\n  readonly initialZoom?: number | undefined;\n  readonly initialScroll?: { readonly x: number; readonly y: number } | undefined;\n  readonly onPdfViewChange?:\n    | ((view: {\n        readonly page: number;\n        readonly zoom?: number;\n        readonly scroll?: { readonly x: number; readonly y: number };\n      }) => void)\n    | undefined;\n  readonly onDocumentTitle?: ((title: string) => void) | undefined;\n  readonly targetPage?: number | undefined;\n  readonly initialSlide?: number | undefined;\n  readonly targetSlide?: number | undefined;\n  readonly highlight?: WorkPanelHighlightTarget | undefined;\n  readonly navigationRequestId?: number | undefined;\n  readonly onSlideChange?:\n    | ((slide: { readonly slideIndex: number; readonly slideCount: number }) => void)\n    | undefined;\n  /** Every message the window receives, with the frame on screen (Work's design editor checks its source). */\n  readonly onShownFrameMessage?:\n    | ((event: MessageEvent, shownFrame: HTMLIFrameElement | null) => void)\n    | undefined;\n}) {\n",
    ],
    [
      "      actions={props.pdfActions}\n    />\n",
      "      actions={props.pdfActions}\n      initialPage={props.initialPage}\n      initialZoom={props.initialZoom}\n      initialScroll={props.initialScroll}\n      onPdfViewChange={props.onPdfViewChange}\n      onDocumentTitle={props.onDocumentTitle}\n      targetPage={props.targetPage}\n      highlight={props.highlight}\n      navigationRequestId={props.navigationRequestId}\n    />\n",
    ],
    [
      "      title={props.title}\n    />\n",
      "      title={props.title}\n      initialSlide={props.initialSlide}\n      targetSlide={props.targetSlide}\n      highlight={props.highlight}\n      navigationRequestId={props.navigationRequestId}\n      onSlideChange={props.onSlideChange}\n      onShownFrameMessage={props.onShownFrameMessage}\n    />\n",
    ],
    [
      "const FILE_DOCUMENT_SWAP_TIMEOUT_MS = 5_000;\n\n",
      'const FILE_DOCUMENT_SWAP_TIMEOUT_MS = 5_000;\n// Unmodified HTML decks can emit a post-goto IntersectionObserver bounce within the first few frames.\nconst HTML_DECK_RESTORE_SETTLE_MS = 250;\nconst HTML_DECK_MAX_RESTORE_RESYNCS = 2;\n\nfunction normalizeHtmlDeckSlide(value: number | undefined): number | undefined {\n  if (value === undefined || !Number.isFinite(value)) return undefined;\n  const normalized = Math.trunc(value);\n  if (normalized < 1 || normalized > ATUM_DECK_MAX_SLIDES) return undefined;\n  return normalized;\n}\n\nfunction postHtmlDeckGoto(\n  targetFrame: HTMLIFrameElement | null,\n  lastSentNavKey: string | null,\n  revisionKey: string,\n  navKind: "initial" | "reveal",\n  targetSlide: number | undefined,\n  navigationRequestId: number | undefined,\n): string | null {\n  const normalized = normalizeHtmlDeckSlide(targetSlide);\n  if (normalized === undefined) return null;\n  const navKey = `${revisionKey}:${navKind}:${navigationRequestId ?? 0}:${normalized}`;\n  if (lastSentNavKey === navKey) return null;\n  if (!targetFrame?.contentWindow) return null;\n  targetFrame.contentWindow.postMessage(atumDeckGotoMessage(normalized), "*");\n  return navKey;\n}\n\n',
    ],
    [
      "  readonly title: string;\n}) {\n",
      "  readonly title: string;\n  readonly initialSlide?: number | undefined;\n  readonly targetSlide?: number | undefined;\n  readonly highlight?: WorkPanelHighlightTarget | undefined;\n  readonly navigationRequestId?: number | undefined;\n  readonly onSlideChange?:\n    | ((slide: { readonly slideIndex: number; readonly slideCount: number }) => void)\n    | undefined;\n  readonly onShownFrameMessage?:\n    | ((event: MessageEvent, shownFrame: HTMLIFrameElement | null) => void)\n    | undefined;\n}) {\n",
    ],
    [
      "  const nextFrame = useRef<HTMLIFrameElement>(null);\n  const positionKey = useContext(PreviewPositionKey);\n",
      '  const nextFrame = useRef<HTMLIFrameElement>(null);\n  const wrapperRef = useRef<HTMLDivElement>(null);\n  const loadedKeysRef = useRef<Set<string>>(new Set());\n  const lastSentNavKeyRef = useRef<string | null>(null);\n  const lastSentHighlightKeyRef = useRef<string | null>(null);\n  const initialRestoreSlide =\n    normalizeHtmlDeckSlide(props.targetSlide) ?? normalizeHtmlDeckSlide(props.initialSlide);\n  const initialRestoreSlideRef = useRef<number | undefined>(initialRestoreSlide);\n  const pendingInitialSlideRef = useRef<number | null>(\n    initialRestoreSlide !== undefined && initialRestoreSlide > 1 ? initialRestoreSlide : null,\n  );\n  const restoreSettleRef = useRef<{\n    expectedSlide: number;\n    until: number;\n    resyncs: number;\n  } | null>(null);\n  const lastReportedSlideRef = useRef<number | null>(null);\n  const sendHtmlDeckGoto = useEffectEvent(\n    (\n      targetFrame: HTMLIFrameElement | null,\n      revisionKey: string,\n      navKind: "initial" | "reveal",\n      targetSlide: number | undefined,\n      navigationRequestId: number | undefined,\n    ) => {\n      const sentKey = postHtmlDeckGoto(\n        targetFrame,\n        lastSentNavKeyRef.current,\n        revisionKey,\n        navKind,\n        targetSlide,\n        navigationRequestId,\n      );\n      if (sentKey !== null) {\n        lastSentNavKeyRef.current = sentKey;\n        if (navKind === "reveal") {\n          restoreSettleRef.current = null;\n          lastReportedSlideRef.current = null;\n        }\n      }\n    },\n  );\n  const positionKey = useContext(PreviewPositionKey);\n',
    ],
    [
      "  const onFrameMessage = useEffectEvent((event: MessageEvent) => {\n    const position = readFilePreviewScroll(event.data);\n",
      "  const onFrameMessage = useEffectEvent((event: MessageEvent) => {\n    props.onShownFrameMessage?.(event, shownFrame.current);\n    const position = readFilePreviewScroll(event.data);\n",
    ],
    [
      "      }\n    } else if (\n      next !== null &&\n",
      '      }\n      return;\n    }\n    const deckSlide = readAtumDeckSlideMessage(event.data);\n    if (deckSlide !== undefined) {\n      if (event.source === shownFrame.current?.contentWindow) {\n        const pendingInitial = pendingInitialSlideRef.current;\n        if (pendingInitial !== null) {\n          const activeReveal = normalizeHtmlDeckSlide(props.targetSlide);\n          const activeTarget = activeReveal ?? pendingInitial;\n          const expectedSlide = Math.min(deckSlide.slideCount, Math.max(1, activeTarget));\n          if (deckSlide.slideIndex !== expectedSlide) {\n            if (deckSlide.slideIndex === 1) {\n              sendHtmlDeckGoto(\n                shownFrame.current,\n                frames.shown.key,\n                activeReveal !== undefined ? "reveal" : "initial",\n                activeTarget,\n                activeReveal !== undefined ? props.navigationRequestId : undefined,\n              );\n              return;\n            }\n            pendingInitialSlideRef.current = null;\n          } else {\n            pendingInitialSlideRef.current = null;\n            if (expectedSlide > 1) {\n              restoreSettleRef.current = {\n                expectedSlide,\n                until: Date.now() + HTML_DECK_RESTORE_SETTLE_MS,\n                resyncs: 0,\n              };\n            }\n          }\n        } else {\n          const settle = restoreSettleRef.current;\n          if (settle !== null) {\n            if (Date.now() >= settle.until) {\n              restoreSettleRef.current = null;\n            } else if (deckSlide.slideIndex === settle.expectedSlide) {\n              if (lastReportedSlideRef.current === deckSlide.slideIndex) return;\n            } else if (deckSlide.slideIndex < settle.expectedSlide) {\n              // Unmodified decks using `block: "nearest"` can briefly bounce back to slide 1 or\n              // an earlier visible slide before layout settles; absorb and re-sync the iframe.\n              if (settle.resyncs < HTML_DECK_MAX_RESTORE_RESYNCS) {\n                settle.resyncs += 1;\n                shownFrame.current?.contentWindow?.postMessage(\n                  atumDeckGotoMessage(settle.expectedSlide),\n                  "*",\n                );\n              }\n              return;\n            } else {\n              // Genuine forward movement (e.g. user scrolled from 7 -> 8) ends settling immediately.\n              restoreSettleRef.current = null;\n            }\n          }\n        }\n        lastReportedSlideRef.current = deckSlide.slideIndex;\n        props.onSlideChange?.(deckSlide);\n      }\n      return;\n    }\n    if (\n      next !== null &&\n',
    ],
    [
      "  });\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the frames' scroll reports\n  useEffect(() => {\n",
      "  });\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- listens for the frames' scroll and HTML deck slide reports\n  useEffect(() => {\n",
    ],
    [
      '  }, [next]);\n  // The shown frame stays last so it paints on top and is never moved, which would reload it.\n  return (\n    <div className="relative min-h-0 flex-1">\n      {[next, frames.shown].map((revision) =>\n',
      '  }, [next]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards HTML deck slide navigation requests to the loaded iframe\n  useEffect(() => {\n    if (!loadedKeysRef.current.has(frames.shown.key)) return;\n    sendHtmlDeckGoto(\n      shownFrame.current,\n      frames.shown.key,\n      "reveal",\n      props.targetSlide,\n      props.navigationRequestId,\n    );\n  }, [frames.shown.key, props.targetSlide, props.navigationRequestId]);\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- forwards highlight requests to the HTML iframe and flashes the frame container\n  useEffect(() => {\n    if (!props.highlight) return;\n    const key = `${frames.shown.key}:${props.navigationRequestId ?? 0}:${JSON.stringify(props.highlight)}`;\n    if (lastSentHighlightKeyRef.current === key) return;\n    lastSentHighlightKeyRef.current = key;\n    const message = buildWorkHtmlHighlightMessage(props.highlight);\n    if (message !== null && loadedKeysRef.current.has(frames.shown.key)) {\n      shownFrame.current?.contentWindow?.postMessage(message, "*");\n    }\n    const wrapper = wrapperRef.current;\n    if (!wrapper) return;\n    return flashWorkHighlightElement(wrapper, { scroll: false });\n  }, [frames.shown.key, props.highlight, props.navigationRequestId]);\n  // The shown frame stays last so it paints on top and is never moved, which would reload it.\n  return (\n    <div ref={wrapperRef} className="relative min-h-0 flex-1">\n      {[next, frames.shown].map((revision) =>\n',
    ],
    [
      "            onLoad={(event) => {\n              const restore = revision === next ? scroll.current : restoreOnLoad.current;\n              restoreOnLoad.current = null;\n              if (restore === null) {\n                if (revision === next) reveal(revision);\n                return;\n              }\n              const page = event.currentTarget.contentWindow;\n              if (page !== null) {\n                postMessageFrom(view, page, filePreviewRestoreScrollMessage(restore));\n              }\n",
      '            onLoad={(event) => {\n              loadedKeysRef.current.add(revision.key);\n              if (loadedKeysRef.current.size > 4) {\n                const oldest = loadedKeysRef.current.values().next().value;\n                if (oldest !== undefined) loadedKeysRef.current.delete(oldest);\n              }\n              const restore = revision === next ? scroll.current : restoreOnLoad.current;\n              restoreOnLoad.current = null;\n              if (revision === next) {\n                if (restore === null) {\n                  reveal(revision);\n                  return;\n                }\n                const page = event.currentTarget.contentWindow;\n                if (page !== null) {\n                  postMessageFrom(view, page, filePreviewRestoreScrollMessage(restore));\n                }\n                return;\n              }\n              if (restore !== null) {\n                const page = event.currentTarget.contentWindow;\n                if (page !== null) {\n                  postMessageFrom(view, page, filePreviewRestoreScrollMessage(restore));\n                }\n              }\n              const revealSlide = normalizeHtmlDeckSlide(props.targetSlide);\n              if (revealSlide !== undefined) {\n                sendHtmlDeckGoto(\n                  event.currentTarget,\n                  revision.key,\n                  "reveal",\n                  revealSlide,\n                  props.navigationRequestId,\n                );\n              } else if (initialRestoreSlideRef.current !== undefined) {\n                sendHtmlDeckGoto(\n                  event.currentTarget,\n                  revision.key,\n                  "initial",\n                  initialRestoreSlideRef.current,\n                  undefined,\n                );\n              }\n              if (props.highlight) {\n                const message = buildWorkHtmlHighlightMessage(props.highlight);\n                if (message !== null) {\n                  event.currentTarget.contentWindow?.postMessage(message, "*");\n                }\n              }\n',
    ],
  ],
  "components/files/FilePreviewPanel.tsx": [
    [
      'import { useTheme } from "~/hooks/useTheme";\nimport { useStableCallback } from "~/hooks/useStableCallback";\n',
      'import { useTheme } from "~/hooks/useTheme";\nimport { RenderErrorBoundary } from "~/components/RenderErrorBoundary";\nimport { useStableCallback } from "~/hooks/useStableCallback";\n',
    ],
    [
      'import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";\nimport { assetEnvironment } from "~/state/assets";\n',
      'import { buildFileReviewComment, type ReviewCommentContext } from "~/reviewCommentContext";\nimport { buildSlideReviewComment } from "~/atum/workSlideReviewComment";\nimport { extractDocumentTitleFromText } from "~/atum/documentTitle";\nimport { filePreviewRenderer, missingFileRenderer, workFileNotices } from "~/atum/seams";\nimport {\n  fileExplorerPreference,\n  workEditableOfficePath,\n  workWorkspaceAssetResource,\n} from "~/atum/workFilePreviewMode";\nimport {\n  isWorkSheetsStudioEnabled,\n  isWorkSlidesStudioEnabled,\n} from "~/atum/studios/workStudioFlag";\nimport { isWorkDesignStudioEnabled } from "~/atum/design-studio/workDesignStudioFlag";\nimport { useActiveAtumSurfaceMode } from "~/atum/surfaceMode";\nimport { useAtumWorkCapabilities } from "~/atum/workCapabilities";\nimport {\n  getWorkEditorMountKey,\n  isWorkPanelHydrated,\n  selectPresentationSlide,\n  selectWorkFileViewState,\n  usePresentationSlideStore,\n  useWorkFileViewStore,\n  type WorkFileRevealTarget,\n} from "~/atum/workPanel";\nimport { assetEnvironment } from "~/state/assets";\n',
    ],
    [
      "  revealRequestId: number;\n  onOpenFile: (relativePath: string, tabMode?: FileTabMode) => void;\n",
      "  revealRequestId: number;\n  revealTarget?: WorkFileRevealTarget | undefined;\n  refreshRevision?: number | undefined;\n  onOpenFile: (relativePath: string, tabMode?: FileTabMode) => void;\n",
    ],
    [
      '\nconst FILE_EXPLORER_STORAGE_KEY = "t3code.fileExplorerOpen";\nconst RENDER_MARKDOWN_STORAGE_KEY = "t3code.renderMarkdown";\n',
      '\nconst RENDER_MARKDOWN_STORAGE_KEY = "t3code.renderMarkdown";\n',
    ],
    [
      "  readonly draft: boolean;\n  readonly absolutePath: string;\n  readonly workspaceRoot: string;\n  readonly title: string;\n",
      "  readonly draft: boolean;\n  readonly absolutePath: string;\n  readonly relativePath?: string | undefined;\n  readonly workspaceRoot: string;\n  readonly title: string;\n",
    ],
    [
      "  readonly refreshRevision?: number;\n}) {\n",
      '  readonly refreshRevision?: number;\n  readonly revealTarget?: WorkFileRevealTarget | undefined;\n  readonly revealRequestId?: number | undefined;\n  readonly surfaceMode?: "work" | "code" | undefined;\n  /** An HTML page Work may edit (the design studio\'s flag is on); null keeps the preview. */\n  readonly editableRelativePath?: string | null | undefined;\n}) {\n',
    ],
    [
      '  const pdf = isPdfPreviewFile(props.absolutePath);\n  const resource = workspaceAssetResource({\n    kind: pdf ? "media-file" : "workspace-file",\n',
      '  const pdf = isPdfPreviewFile(props.absolutePath);\n  const workMode = props.surfaceMode === "work";\n  const resource = workWorkspaceAssetResource({\n    workMode,\n    kind: pdf ? "media-file" : "workspace-file",\n',
    ],
    [
      '  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;\n  const latestRevision = fileRevision ?? assetRevision;\n  // The HTML frame keeps the URL it loaded, so it moves only once a re-minted URL has arrived.\n',
      '  const fileRevision = assetUrl._tag === "Success" ? assetUrl.fileRevision : undefined;\n  const baseRevision = fileRevision ?? props.workspaceMutationId;\n  const latestRevision =\n    (props.refreshRevision ?? 0) > 0\n      ? `${baseRevision ?? ""}:refresh:${props.refreshRevision}`\n      : baseRevision;\n  // The HTML frame keeps the URL it loaded, so it moves only once a re-minted URL has arrived.\n',
    ],
    [
      "  }, [frame]);\n  const revision = pdf ? latestRevision : (frame?.revision ?? latestRevision);\n",
      "  }, [frame]);\n  const slideRelativePath = props.relativePath ?? props.title;\n  const savedFileView = useWorkFileViewStore((state) =>\n    workMode\n      ? selectWorkFileViewState(state.byFileKey, props.threadRef, slideRelativePath)\n      : undefined,\n  );\n  const savedSlide = usePresentationSlideStore((state) =>\n    pdf || !workMode\n      ? undefined\n      : (selectPresentationSlide(state.byFileKey, props.threadRef, slideRelativePath)?.slideIndex ??\n        savedFileView?.slide),\n  );\n  const revision = pdf ? latestRevision : (frame?.revision ?? latestRevision);\n",
    ],
    [
      "  const documentId = `${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}`;\n  return (\n    <BrowserDocumentFrame\n",
      "  const documentId = `${props.environmentId}:${resource._tag}:${props.threadRef.threadId}:${props.absolutePath}`;\n  const viewer = (\n    <BrowserDocumentFrame\n",
    ],
    [
      "      threadRef={props.threadRef}\n      pdfActions={\n",
      '      threadRef={props.threadRef}\n      targetPage={props.revealTarget?.page}\n      initialPage={pdf && workMode ? savedFileView?.page : undefined}\n      initialZoom={pdf && workMode ? savedFileView?.zoom : undefined}\n      initialScroll={\n        pdf && workMode && savedFileView?.scroll && "x" in savedFileView.scroll\n          ? savedFileView.scroll\n          : undefined\n      }\n      {...(pdf && workMode\n        ? {\n            onPdfViewChange: (view: {\n              readonly page: number;\n              readonly zoom?: number;\n              readonly scroll?: { readonly x: number; readonly y: number };\n            }) => {\n              useWorkFileViewStore.getState().updateFileView(props.threadRef, slideRelativePath, {\n                page: view.page,\n                ...(view.zoom === undefined ? {} : { zoom: view.zoom }),\n                ...(view.scroll === undefined ? {} : { scroll: view.scroll }),\n              });\n            },\n            onDocumentTitle: (docTitle: string) => {\n              useWorkFileViewStore\n                .getState()\n                .setDocumentTitle(props.threadRef, slideRelativePath, docTitle);\n            },\n          }\n        : {})}\n      initialSlide={savedSlide}\n      targetSlide={pdf ? undefined : props.revealTarget?.slide}\n      navigationRequestId={props.revealRequestId}\n      {...(pdf || !workMode\n        ? {}\n        : {\n            onSlideChange: (slide: {\n              readonly slideIndex: number;\n              readonly slideCount: number;\n            }) => {\n              if (!isWorkPanelHydrated(props.threadRef)) return;\n              usePresentationSlideStore\n                .getState()\n                .setPresentationSlide(\n                  props.threadRef,\n                  slideRelativePath,\n                  slide.slideIndex,\n                  slide.slideCount,\n                );\n            },\n          })}\n      pdfActions={\n',
    ],
    [
      "      }\n    />\n  );\n}\n\nfunction WorkspacePdfSaveAction(props: {\n",
      '      }\n    />\n  );\n  // Work\'s design studio for an HTML page (plan 6.3), through the S-1 seam; null in Code mode.\n  const designStudio =\n    pdf || props.editableRelativePath == null\n      ? null\n      : filePreviewRenderer(\n          {\n            environmentId: props.environmentId,\n            threadRef: props.threadRef,\n            resource,\n            cwd: props.workspaceRoot,\n            relativePath: props.editableRelativePath,\n            revision: revision ?? null,\n            refreshRevision: props.refreshRevision,\n            highlight: props.revealTarget?.highlight,\n            navigationRequestId: props.revealRequestId,\n            canEdit: true,\n            previewSrc: url === null ? null : `${url}${revisionSuffix}`,\n            documentKey: documentId,\n            title: props.title,\n            fallback: viewer,\n          },\n          props.surfaceMode ?? "code",\n        );\n  if (designStudio !== null) {\n    return <RenderErrorBoundary fallback={viewer}>{designStudio}</RenderErrorBoundary>;\n  }\n  return viewer;\n}\n\nfunction WorkspacePdfSaveAction(props: {\n',
    ],
    [
      "  readonly environmentId: EnvironmentId;\n  readonly threadRef: ScopedThreadRef;\n  readonly draft: boolean;\n  readonly document: boolean;\n",
      "  readonly environmentId: EnvironmentId;\n  readonly threadRef: ScopedThreadRef;\n  readonly composerDraftTarget: ScopedThreadRef | DraftId;\n  readonly draft: boolean;\n  readonly document: boolean;\n",
    ],
    [
      "  readonly sourceOnly: boolean;\n  readonly absolutePath: string;\n  readonly workspaceRoot: string;\n  readonly name: string;\n",
      "  readonly sourceOnly: boolean;\n  readonly absolutePath: string;\n  readonly relativePath: string;\n  readonly workspaceRoot: string;\n  readonly name: string;\n",
    ],
    [
      "  readonly refreshRevision: number;\n  readonly actionsTarget: HTMLElement | null | undefined;\n",
      '  readonly refreshRevision: number;\n  readonly revealTarget?: WorkFileRevealTarget | undefined;\n  readonly revealRequestId?: number | undefined;\n  readonly editableRelativePath: string | null;\n  readonly surfaceMode: "work" | "code";\n  readonly actionsTarget: HTMLElement | null | undefined;\n',
    ],
    [
      '  const revisioned = resource._tag === "media-file";\n  const assetUrl = useAssetUrlState(\n',
      '  const revisioned = resource._tag === "media-file";\n  const assetMutationKey =\n    props.refreshRevision > 0\n      ? `${props.workspaceMutationId ?? ""}:refresh:${props.refreshRevision}`\n      : (props.workspaceMutationId ?? undefined);\n  const assetUrl = useAssetUrlState(\n',
    ],
    [
      "    revisioned ? resource : null,\n    props.workspaceMutationId ?? undefined,\n  );\n",
      "    revisioned ? resource : null,\n    assetMutationKey,\n  );\n",
    ],
    [
      "      : (resolved ?? shown);\n  // Waiting on the first revision keeps the preview from mounting twice when it opens.\n",
      '      : (resolved ?? shown);\n  const workMode = props.surfaceMode === "work";\n  const savedFileView = useWorkFileViewStore((state) =>\n    workMode\n      ? selectWorkFileViewState(state.byFileKey, props.threadRef, props.relativePath)\n      : undefined,\n  );\n  const savedSlide = usePresentationSlideStore((state) =>\n    workMode\n      ? (selectPresentationSlide(state.byFileKey, props.threadRef, props.relativePath)\n          ?.slideIndex ?? savedFileView?.slide)\n      : undefined,\n  );\n  // Waiting on the first revision keeps the preview from mounting twice when it opens.\n',
    ],
    [
      "  }\n  return (\n    <AttachmentFilePreview\n",
      "  }\n  const viewer = (\n    <AttachmentFilePreview\n",
    ],
    [
      "      actionsTarget={props.actionsTarget}\n    />\n  );\n}\n",
      '      actionsTarget={props.actionsTarget}\n      revealTarget={props.revealTarget}\n      revealRequestId={props.revealRequestId}\n      initialSlide={savedSlide}\n      initialPage={workMode ? savedFileView?.page : undefined}\n      initialSheet={workMode ? savedFileView?.sheet : undefined}\n      {...(workMode\n        ? {\n            onSheetChange: (sheet: string) => {\n              useWorkFileViewStore\n                .getState()\n                .updateFileView(props.threadRef, props.relativePath, { sheet });\n            },\n            onDocumentTitle: (docTitle: string) => {\n              useWorkFileViewStore\n                .getState()\n                .setDocumentTitle(props.threadRef, props.relativePath, docTitle);\n            },\n            onSlideChange: (slide: {\n              readonly slideIndex: number;\n              readonly slideCount: number;\n            }) => {\n              if (!isWorkPanelHydrated(props.threadRef)) return;\n              usePresentationSlideStore\n                .getState()\n                .setPresentationSlide(\n                  props.threadRef,\n                  props.relativePath,\n                  slide.slideIndex,\n                  slide.slideCount,\n                );\n            },\n            onSlideFeedback: (slide: {\n              readonly slideIndex: number;\n              readonly slideCount: number;\n            }) => {\n              usePresentationSlideStore\n                .getState()\n                .setPresentationSlide(\n                  props.threadRef,\n                  props.relativePath,\n                  slide.slideIndex,\n                  slide.slideCount,\n                );\n              useComposerDraftStore.getState().addReviewComment(\n                props.composerDraftTarget,\n                buildSlideReviewComment({\n                  id: `slide-feedback:${props.relativePath}:${slide.slideIndex}`,\n                  filePath: props.relativePath,\n                  slideIndex: slide.slideIndex,\n                  slideCount: slide.slideCount,\n                }),\n              );\n              requestWorkspaceFocus({ area: "composer" });\n            },\n          }\n        : {})}\n    />\n  );\n  const atumStudio =\n    props.editableRelativePath === null\n      ? null\n      : filePreviewRenderer(\n          {\n            environmentId: props.environmentId,\n            threadRef: props.threadRef,\n            resource,\n            cwd: props.workspaceRoot,\n            relativePath: props.editableRelativePath,\n            revision: revision ?? null,\n            refreshRevision: props.refreshRevision,\n            initialPage: savedFileView?.page,\n            targetPage: props.revealTarget?.page,\n            targetSlide: props.revealTarget?.slide,\n            highlight: props.revealTarget?.highlight,\n            navigationRequestId: props.revealRequestId,\n            canEdit: true,\n            fallback: viewer,\n            loadingFallback: <FileSurfaceLoading />,\n          },\n          props.surfaceMode,\n        );\n  if (atumStudio !== null) {\n    return <RenderErrorBoundary fallback={viewer}>{atumStudio}</RenderErrorBoundary>;\n  }\n  return viewer;\n}\n',
    ],
    [
      "\nfunction initialExplorerOpen(): boolean {\n  try {\n    return getLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, Schema.Boolean) ?? true;\n  } catch (error) {\n    console.error(error);\n    return true;\n  }\n",
      "\nfunction initialExplorerOpen(preference: ReturnType<typeof fileExplorerPreference>): boolean {\n  try {\n    return getLocalStorageItem(preference.storageKey, Schema.Boolean) ?? preference.openByDefault;\n  } catch (error) {\n    console.error(error);\n    return preference.openByDefault;\n  }\n",
    ],
    [
      "  revealRequestId,\n  onOpenFile,\n",
      "  revealRequestId,\n  revealTarget,\n  refreshRevision = 0,\n  onOpenFile,\n",
    ],
    [
      "  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);\n  const file = useProjectFileQuery(\n",
      "  const canWriteFiles = useEnvironmentScope(environmentId, AuthFilesystemWriteScope);\n  const workServerConfig = useAtomValue(serverEnvironment.configValueAtom(environmentId));\n  const { binaryFileWrites } = useAtumWorkCapabilities(environmentId, workServerConfig);\n  const file = useProjectFileQuery(\n",
    ],
    [
      "  const [fileRefreshRevision, setFileRefreshRevision] = useState(0);\n  const attemptedPath = file.readError?.resolvedPath ?? file.readError?.operationPath;\n",
      "  const [fileRefreshRevision, setFileRefreshRevision] = useState(0);\n  const effectiveRefreshRevision = fileRefreshRevision + refreshRevision;\n  const lastExternalRefreshRef = useRef<{ path: string | null; revision: number }>({\n    path: relativePath,\n    revision: refreshRevision,\n  });\n  const refreshProjectFile = useEffectEvent(() => {\n    file.refresh();\n  });\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Trigger a real file reload when refreshRevision increments on an already-open file.\n  useEffect(() => {\n    const prev = lastExternalRefreshRef.current;\n    if (prev.path !== relativePath) {\n      lastExternalRefreshRef.current = { path: relativePath, revision: refreshRevision };\n      return;\n    }\n    if (refreshRevision > prev.revision) {\n      lastExternalRefreshRef.current = { path: relativePath, revision: refreshRevision };\n      if (relativePath !== null && attachment === undefined && !isMedia && !isPdf && !isDocument) {\n        refreshProjectFile();\n      }\n    }\n  }, [refreshRevision, relativePath, attachment, isMedia, isPdf, isDocument]);\n  const attemptedPath = file.readError?.resolvedPath ?? file.readError?.operationPath;\n",
    ],
    [
      "  const previewPath = isFolder ? null : relativePath;\n  const [explorerOpen, setExplorerOpen] = useState(initialExplorerOpen);\n  const [documentActionsSlot, setDocumentActionsSlot] = useState<HTMLElement | null>(null);\n",
      '  const previewPath = isFolder ? null : relativePath;\n  const surfaceMode = useActiveAtumSurfaceMode();\n  const workMode = surfaceMode === "work";\n  const loadedFileText = file.data?.contents ?? null;\n  // oxlint-disable-next-line t3code/no-unreasoned-state-sync -- Extract human document title from loaded Markdown/HTML/SVG contents in Work mode for tab display.\n  useEffect(() => {\n    if (!workMode || attachment !== undefined || previewPath === null || loadedFileText === null) {\n      return;\n    }\n    const extracted = extractDocumentTitleFromText(previewPath, loadedFileText);\n    if (extracted !== null) {\n      useWorkFileViewStore.getState().setDocumentTitle(threadRef, previewPath, extracted);\n    }\n  }, [workMode, attachment, previewPath, loadedFileText, threadRef]);\n  const workMissingFileNode =\n    attachment === undefined &&\n    relativePath !== null &&\n    file.readError?.failure === "operation_failed" &&\n    file.readError.operation !== "realpath-workspace-root" &&\n    file.data === null\n      ? missingFileRenderer(\n          {\n            relativePath,\n            onFindInDrive: () => {\n              const bridge = window.atumWork as\n                | (typeof window.atumWork & { readonly openDrive?: () => Promise<boolean> })\n                | undefined;\n              if (typeof bridge?.openDrive === "function") {\n                void bridge.openDrive().catch(() => false);\n                return;\n              }\n              useRightPanelStore.getState().open(threadRef, "files");\n            },\n            onClose: () => {\n              useRightPanelStore.getState().closeSurface(threadRef, `file:${relativePath}`);\n            },\n          },\n          surfaceMode,\n        )\n      : null;\n  const explorerPreference = fileExplorerPreference(workMode);\n  const editableOfficePath = workEditableOfficePath({\n    workMode,\n    previewPath,\n    hostFile: isHostFile,\n    canWriteFiles,\n    binaryFileWrites,\n    sheetsStudio: isWorkSheetsStudioEnabled(),\n    slidesStudio: isWorkSlidesStudioEnabled(),\n    designStudio: isWorkDesignStudioEnabled(),\n  });\n  const [explorerOpen, setExplorerOpen] = useState(() => initialExplorerOpen(explorerPreference));\n  const [documentActionsSlot, setDocumentActionsSlot] = useState<HTMLElement | null>(null);\n',
    ],
    [
      "      try {\n        setLocalStorageItem(FILE_EXPLORER_STORAGE_KEY, next, Schema.Boolean);\n      } catch (error) {\n",
      "      try {\n        setLocalStorageItem(explorerPreference.storageKey, next, Schema.Boolean);\n      } catch (error) {\n",
    ],
    [
      "      ) : null}\n      {previewPath &&\n",
      "      ) : null}\n      {previewPath && attachment === undefined && !isHostFile && !draft && !isFolder\n        ? workFileNotices(\n            {\n              environmentId,\n              threadRef,\n              cwd,\n              relativePath: previewPath,\n              changeKey: withRefreshRevision(workspaceMutationId, effectiveRefreshRevision),\n              editorBacked: editableOfficePath !== null,\n              onRestored: () => {\n                setFileRefreshRevision((revision) => revision + 1);\n                if (!isMedia && !isPdf && !isDocument) file.refresh();\n              },\n            },\n            surfaceMode,\n          )\n        : null}\n      {previewPath &&\n",
    ],
    [
      "          ) : null}\n          {isFolder ? null : relativePath && attachment ? (\n            <AttachmentFilePreview\n",
      "          ) : null}\n          {isFolder ? null : workMissingFileNode !== null ? (\n            workMissingFileNode\n          ) : relativePath && attachment ? (\n            <AttachmentFilePreview\n",
    ],
    [
      "              workspaceRoot={cwd}\n              name={relativePath}\n              workspaceMutationId={withRefreshRevision(workspaceMutationId, fileRefreshRevision)}\n            />\n          ) : relativePath && isAudio && absolutePath ? (\n",
      "              workspaceRoot={cwd}\n              name={relativePath}\n              workspaceMutationId={withRefreshRevision(\n                workspaceMutationId,\n                effectiveRefreshRevision,\n              )}\n            />\n          ) : relativePath && isAudio && absolutePath ? (\n",
    ],
    [
      "              name={relativePath}\n              workspaceMutationId={withRefreshRevision(workspaceMutationId, fileRefreshRevision)}\n            />\n",
      "              name={relativePath}\n              workspaceMutationId={withRefreshRevision(\n                workspaceMutationId,\n                effectiveRefreshRevision,\n              )}\n            />\n",
    ],
    [
      "              alt={relativePath}\n              workspaceMutationId={workspaceMutationId}\n              refreshRevision={fileRefreshRevision}\n            />\n          ) : relativePath && renderBrowserFile && absolutePath ? (\n",
      "              alt={relativePath}\n              workspaceMutationId={workspaceMutationId}\n              refreshRevision={effectiveRefreshRevision}\n            />\n          ) : relativePath && renderBrowserFile && absolutePath ? (\n",
    ],
    [
      "              draft={draft}\n              absolutePath={absolutePath}\n              workspaceRoot={cwd}\n              title={relativePath}\n",
      "              draft={draft}\n              absolutePath={absolutePath}\n              relativePath={relativePath}\n              workspaceRoot={cwd}\n              title={relativePath}\n",
    ],
    [
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={fileRefreshRevision}\n            />\n",
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={effectiveRefreshRevision}\n              revealTarget={revealTarget}\n              revealRequestId={revealRequestId}\n              surfaceMode={surfaceMode}\n              editableRelativePath={isHtml ? editableOfficePath : null}\n            />\n",
    ],
    [
      "            <WorkspaceLargeTextPreview\n              key={`${threadRef.threadId}:${absolutePath}:${renderTable}:${renderMarkdown}:${fileRefreshRevision}`}\n              environmentId={environmentId}\n",
      "            <WorkspaceLargeTextPreview\n              key={`${threadRef.threadId}:${absolutePath}:${renderTable}:${renderMarkdown}:${effectiveRefreshRevision}`}\n              environmentId={environmentId}\n",
    ],
    [
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={fileRefreshRevision}\n              revealLine={revealLine}\n",
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={effectiveRefreshRevision}\n              revealLine={revealLine}\n",
    ],
    [
      "            <WorkspaceDocumentPreview\n              key={`${environmentId}:${threadRef.threadId}:${absolutePath}`}\n              environmentId={environmentId}\n              threadRef={threadRef}\n              draft={draft}\n",
      '            <WorkspaceDocumentPreview\n              key={\n                surfaceMode === "work"\n                  ? getWorkEditorMountKey(threadRef, relativePath)\n                  : `${environmentId}:${threadRef.threadId}:${absolutePath}`\n              }\n              environmentId={environmentId}\n              threadRef={threadRef}\n              composerDraftTarget={composerDraftTarget}\n              draft={draft}\n',
    ],
    [
      "              sourceOnly={isHtml}\n              absolutePath={absolutePath}\n              workspaceRoot={cwd}\n              name={relativePath.split(/[\\\\/]/).at(-1) || relativePath}\n",
      "              sourceOnly={isHtml}\n              absolutePath={absolutePath}\n              relativePath={relativePath}\n              workspaceRoot={cwd}\n              name={relativePath.split(/[\\\\/]/).at(-1) || relativePath}\n",
    ],
    [
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={fileRefreshRevision}\n              actionsTarget={showsHeader ? documentActionsSlot : undefined}\n",
      "              workspaceMutationId={workspaceMutationId}\n              refreshRevision={effectiveRefreshRevision}\n              revealTarget={revealTarget}\n              revealRequestId={revealRequestId}\n              editableRelativePath={isHtml ? null : editableOfficePath}\n              surfaceMode={surfaceMode}\n              actionsTarget={showsHeader ? documentActionsSlot : undefined}\n",
    ],
  ],
};
