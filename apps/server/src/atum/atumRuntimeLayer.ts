import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";

import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as OrchestrationCommandReceipts from "../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import { layerAtumInstallationGate } from "./providerInstallationGateWrapper.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import { layerThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";

import * as BackgroundCompactionService from "../orchestration-v2/BackgroundCompactionService.ts";
import * as CheckpointCaptureService from "../orchestration-v2/CheckpointCaptureService.ts";
import * as CheckpointRollbackService from "../orchestration-v2/CheckpointRollbackService.ts";
import * as CheckpointService from "../orchestration-v2/CheckpointService.ts";
import * as CommandOutputHub from "../orchestration-v2/CommandOutputHub.ts";
import * as CommandPolicy from "../orchestration-v2/CommandPolicy.ts";
import * as CommandReceiptStore from "../orchestration-v2/CommandReceiptStore.ts";
import * as ContextHandoffService from "../orchestration-v2/ContextHandoffService.ts";
import * as DelegateLaunches from "../orchestration-v2/DelegateLaunches.ts";
import * as EffectOutbox from "../orchestration-v2/EffectOutbox.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as EventStore from "../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionMaintenance from "../orchestration-v2/ProjectionMaintenance.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderContinuationService from "../orchestration-v2/ProviderContinuationService.ts";
import * as ProviderEventIngestor from "../orchestration-v2/ProviderEventIngestor.ts";
import * as ProviderRuntimeRecoveryService from "../orchestration-v2/ProviderRuntimeRecoveryService.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderSwitchService from "../orchestration-v2/ProviderSwitchService.ts";
import * as ProviderTurnControlService from "../orchestration-v2/ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "../orchestration-v2/ProviderTurnStartService.ts";
import * as ResourceCleanupService from "../orchestration-v2/ResourceCleanupService.ts";
import * as RunExecutionService from "../orchestration-v2/RunExecutionService.ts";
import * as RunFinalizationService from "../orchestration-v2/RunFinalizationService.ts";
import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import * as RuntimeRequestService from "../orchestration-v2/RuntimeRequestService.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadForkService from "../orchestration-v2/ThreadForkService.ts";
import * as ThreadImportService from "../orchestration-v2/ThreadImportService.ts";
import * as ThreadIssueService from "../orchestration-v2/ThreadIssueService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadViewers from "../orchestration-v2/ThreadViewers.ts";
import * as TurnItemPositionStore from "../orchestration-v2/TurnItemPositionStore.ts";
import * as UsageLimitRecoveryWorker from "../orchestration-v2/UsageLimitRecoveryWorker.ts";
import * as WorktreeBranchSync from "../orchestration-v2/WorktreeBranchSync.ts";

import { wrapProviderAdapterRegistryForCompanyMode } from "./company/companyAdapterRegistryWrapper.ts";
import { wrapProjectServiceForCompanyMode } from "./company/companyProjectServiceWrapper.ts";
import { wrapProjectStoreForCompanyMode } from "./company/companyProjectStoreWrapper.ts";
import * as AtumHiddenThreadCache from "./hiddenThreadCache.ts";
import { wrapMcpProviderSessionsForAtum } from "./mcpProviderSessionsWrapper.ts";
import { wrapProjectionStoreForAtum } from "./projectionStoreWrapper.ts";
import {
  wrapProviderAdapterRegistryForAtum,
  wrapProviderSessionManagerForAtum,
} from "./providerSessionManagerWrapper.ts";
import { wrapRuntimePolicyForAtum } from "./runtimePolicyWrapper.ts";
import { wrapThreadForkService } from "./threadForkWrapper.ts";
import { wrapProviderTurnControlForWork } from "./workAppContextWrapper.ts";
import { wrapRunExecutionServiceForAtum } from "./workRunExecutionWrapper.ts";
import {
  WorkArtifactRetitler,
  wrapRunFinalizationForWorkDeliverables,
} from "./workRunFinalizationWrapper.ts";
import { wrapThreadLaunchServiceForAtum } from "./workThreadLaunchWrapper.ts";
import { wrapThreadManagementServiceForAtum } from "./workThreadManagementWrapper.ts";
import {
  layerAtumThreadTitleRegeneration,
  retitleForFirstArtifact,
} from "./workThreadTitleWrapper.ts";
import {
  withPortableResumeSessions,
  wrapProviderTurnStartForAtum,
} from "./workTurnStartWrapper.ts";

export const layerProjectStore = wrapProjectStoreForCompanyMode(ProjectStore.layer);
const layerThreadForkService = wrapThreadForkService(ThreadForkService.layer);
export const layerProjectionStore = wrapProjectionStoreForAtum(ProjectionStore.layer).pipe(
  Layer.provideMerge(AtumHiddenThreadCache.layer),
);

export const layerEventInfrastructure = Layer.mergeAll(
  OrchestrationEventStore.layer,
  OrchestrationCommandReceipts.layer,
);

const layerWorkspaceFoldersProvided = WorkspaceFolders.layer.pipe(
  Layer.provide(Layer.mergeAll(layerProjectStore, TaskFolderStore.layer, GitVcsDriver.layer)),
);

const layerRuntimePolicy = wrapRuntimePolicyForAtum(
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(layerWorkspaceFoldersProvided),
    Layer.provide(layerProjectStore),
  ),
);

const layerRuntimePolicyProvided = layerRuntimePolicy.pipe(
  Layer.provide(AgentSourceControlEnvironment.layer),
);

const layerEventStoreProvided = EventStore.layerFromOrchestrationEventStore.pipe(
  Layer.provide(layerEventInfrastructure),
);

const layerCommandReceiptStoreProvided = CommandReceiptStore.layerFromApplicationReceipts.pipe(
  Layer.provide(layerEventInfrastructure),
);

const layerStores = Layer.mergeAll(
  layerEventInfrastructure,
  layerEventStoreProvided,
  layerProjectStore,
  layerCommandReceiptStoreProvided,
  EffectOutbox.layer,
  TurnItemPositionStore.layer,
);

export const layerEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(Layer.mergeAll(layerStores, layerProjectionStore, ThreadViewers.layer)),
);

const layerProjectionMaintenanceProvided = ProjectionMaintenance.layer.pipe(
  Layer.provide(layerStores),
);

const layerLegacyV1ThreadImporterProvided = LegacyV1ThreadImporter.layer.pipe(
  Layer.provide(layerEventSink),
);

export const layerProjectService = wrapProjectServiceForCompanyMode(
  ProjectService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProjectStore,
        layerProjectionStore,
        layerEventSink,
        IdAllocator.layer,
        layerLegacyV1ThreadImporterProvided,
      ),
    ),
  ),
).pipe(Layer.provide(layerProjectStore));

const layerProviderEventIngestorProvided = ProviderEventIngestor.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      IdAllocator.layer,
      ThreadCommandExecutor.layer,
      GitVcsDriver.layer,
    ),
  ),
);

const layerCheckpointServiceProvided = CheckpointService.layer.pipe(
  Layer.provide(Layer.merge(IdAllocator.layer, layerWorkspaceFoldersProvided)),
);

const layerContextHandoffServiceProvided = ContextHandoffService.layer.pipe(
  Layer.provide(IdAllocator.layer),
);

const layerAtumMcpSessionsForManager = wrapMcpProviderSessionsForAtum(
  Layer.effect(McpSessionRegistry.McpSessionRegistry, McpSessionRegistry.McpSessionRegistry),
  Layer.effect(McpProviderSessions.McpProviderSessions, McpProviderSessions.McpProviderSessions),
);

const layerProviderSessionManagerProvided = wrapProviderSessionManagerForAtum(
  ProviderSessionManager.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerEventSink,
        IdAllocator.layer,
        layerProviderEventIngestorProvided,
        layerAtumInstallationGate,
        ThreadCommandExecutor.layer,
        ThreadViewers.layer,
        layerAtumMcpSessionsForManager,
      ),
    ),
  ),
);

const layerProviderAuthServiceProvided = ProviderAuthService.layer.pipe(
  Layer.provide(layerProviderSessionManagerProvided),
);

const layerRunExecutionServiceProvided = wrapRunExecutionServiceForAtum(
  RunExecutionService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        DelegateLaunches.layer,
        McpAppModelContext.layer,
        PreviewAgentActivity.layer,
        layerCheckpointServiceProvided,
        layerEventSink,
        ThreadViewers.layer,
        IdAllocator.layer,
        layerProviderEventIngestorProvided,
        TurnItemPositionStore.layer,
        ThreadCommandExecutor.layer,
      ),
    ),
  ),
);

const layerProviderTurnStartServiceProvided = wrapProviderTurnStartForAtum(
  ProviderTurnStartService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        DelegateLaunches.layer,
        BackgroundCompactionService.layer,
        layerContextHandoffServiceProvided,
        layerEventSink,
        IdAllocator.layer,
        layerProjectStore,
        withPortableResumeSessions(layerProviderSessionManagerProvided),
        layerProviderAuthServiceProvided,
        layerRunExecutionServiceProvided,
        TurnItemPositionStore.layer,
      ),
    ),
  ),
).pipe(Layer.provide(Layer.mergeAll(layerEventSink, IdAllocator.layer)));

const layerProviderTurnControlServiceProvided = wrapProviderTurnControlForWork(
  ProviderTurnControlService.layer,
).pipe(
  Layer.provide(
    Layer.mergeAll(layerEventSink, McpAppModelContext.layer, layerProviderSessionManagerProvided),
  ),
);

const layerRuntimeRequestServiceProvided = RuntimeRequestService.layer.pipe(
  Layer.provide(layerProviderSessionManagerProvided),
);

const layerCheckpointRollbackServiceProvided = CheckpointRollbackService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerProjectStore,
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      layerProviderSessionManagerProvided,
      ThreadCommandExecutor.layer,
    ),
  ),
);

const layerCheckpointCaptureServiceProvided = CheckpointCaptureService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerCheckpointServiceProvided,
      layerEventSink,
      IdAllocator.layer,
      ThreadCommandExecutor.layer,
    ),
  ),
);

const layerRunFinalizationServiceProvided = wrapRunFinalizationForWorkDeliverables(
  RunFinalizationService.layer.pipe(Layer.provide(layerCheckpointCaptureServiceProvided)),
).pipe(Layer.provide(Layer.mergeAll(layerEventSink, IdAllocator.layer)));

const layerOrchestratorProvided = Orchestrator.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      BackgroundCompactionService.layer,
      layerCheckpointServiceProvided,
      CommandPolicy.layer,
      layerStores,
      layerEventSink,
      layerCommandReceiptStoreProvided,
      layerContextHandoffServiceProvided,
      IdAllocator.layer,
      layerProjectStore,
      TaskFolderStore.layer,
      layerProviderEventIngestorProvided,
      layerProviderSessionManagerProvided,
      ProviderSwitchService.layer,
      layerRunExecutionServiceProvided,
      layerThreadForkService,
    ),
  ),
);

const layerAgentSessionScannerProvided = AgentSessionScanner.layer.pipe(
  Layer.provide(ProviderSessionRuntime.layer),
);

const layerAgentSessionImporterProvided = AgentSessionImporter.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerAgentSessionScannerProvided,
      layerProjectService,
      layerOrchestratorProvided,
      layerEventSink,
      IdAllocator.layer,
      ProviderSessionRuntime.layer,
      ThreadCommandExecutor.layer,
      layerProjectionMaintenanceProvided,
    ),
  ),
);

const layerThreadManagementProvided = wrapThreadManagementServiceForAtum(
  ThreadManagementService.layerWithLegacyImporter.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerOrchestratorProvided,
        layerLegacyV1ThreadImporterProvided,
        layerCommandReceiptStoreProvided,
        layerProviderSessionManagerProvided,
      ),
    ),
  ),
).pipe(Layer.provide(layerOrchestratorProvided));

export const layerProjectSetupScriptRunner = ProjectSetupScriptRunner.layer.pipe(
  Layer.provide(layerProjectService),
  Layer.provide(layerProjectionStore),
);

const layerManagedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(layerProjectService),
);

const layerThreadLaunch = wrapThreadLaunchServiceForAtum(
  ThreadLaunchService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerManagedProjectFoldersProvided,
        layerThreadManagementProvided,
        layerCommandReceiptStoreProvided,
        layerEventSink,
        IdAllocator.layer,
      ).pipe(Layer.provideMerge(layerProjectService)),
    ),
  ),
).pipe(Layer.provide(layerManagedProjectFoldersProvided));

const layerThreadLaunchProvided = layerThreadLaunch.pipe(
  Layer.provide(layerProjectSetupScriptRunner),
);

const layerThreadImportProvided = ThreadImportService.layer.pipe(
  Layer.provide(Layer.merge(layerEventSink, layerThreadManagementProvided)),
);

const layerWorkflowsProvided = WorkflowRuntime.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      ThreadIssueService.layer.pipe(Layer.provide(layerOrchestratorProvided)),
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
);

const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);

const layerFeedbackStoreProvided = FeedbackStore.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);

const layerScheduledTaskProvided = ScheduledTaskService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadLaunchProvided,
      layerThreadManagementProvided,
      layerManagedProjectFoldersProvided,
      layerSecretRequestsProvided,
      ProcessRunner.layer,
    ),
  ),
);

const layerThreadWorkspaceServiceProvided = ThreadWorkspaceService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerManagedProjectFoldersProvided,
      layerThreadManagementProvided,
      layerScheduledTaskProvided,
    ).pipe(Layer.provideMerge(layerProjectService)),
  ),
);

const layerProviderContinuationWorkerProvided = ProviderContinuationService.layer.pipe(
  Layer.provide(Layer.merge(layerThreadManagementProvided, IdAllocator.layer)),
);

const layerThreadTitleRegenerationProvided = layerAtumThreadTitleRegeneration.pipe(
  Layer.provide(Layer.merge(layerThreadManagementProvided, layerProjectStore)),
);

const layerWorkArtifactRetitler = Layer.effect(
  WorkArtifactRetitler,
  Effect.map(ThreadManagementService.ThreadManagementService, (threads) => ({
    retitle: (input) =>
      retitleForFirstArtifact(threads, input).pipe(Effect.orElseSucceed(() => false)),
  })),
).pipe(Layer.provide(layerThreadManagementProvided));

const layerEffectExecutorProvided = EffectWorker.layerExecutor.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerRunFinalizationServiceProvided.pipe(Layer.provide(layerWorkArtifactRetitler)),
      layerCheckpointRollbackServiceProvided,
      layerProviderSessionManagerProvided,
      layerProviderTurnControlServiceProvided,
      layerProviderTurnStartServiceProvided,
      layerRuntimeRequestServiceProvided,
      layerThreadTitleRegenerationProvided,
      layerThreadManagementProvided,
      layerProjectionMaintenanceProvided,
    ),
  ),
);

const layerEffectWorkerProvided = EffectWorker.layer.pipe(
  Layer.provide(Layer.merge(layerStores, layerEffectExecutorProvided)),
);

const layerProviderRuntimeRecoveryProvided = ProviderRuntimeRecoveryService.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      DelegateLaunches.layer,
      layerEffectWorkerProvided,
      layerStores,
      layerEventSink,
      IdAllocator.layer,
    ),
  ),
);

const layerMcpAppRequestsProvided = McpAppRequests.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      McpAppModelContext.layer,
      layerOrchestratorProvided,
      layerThreadManagementProvided,
      layerProviderSessionManagerProvided,
    ),
  ),
);

const layerMcpSignInProvided = McpSignIn.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerThreadManagementProvided,
      layerProviderSessionManagerProvided,
      McpSignInNotices.layer.pipe(Layer.provide(Layer.merge(layerEventSink, IdAllocator.layer))),
    ),
  ),
);

export const layerCore = Layer.mergeAll(
  DelegateLaunches.layer,
  BackgroundCompactionService.layer,
  layerOrchestratorProvided,
  layerMcpAppRequestsProvided,
  layerMcpSignInProvided,
  layerThreadManagementProvided,
  layerEffectWorkerProvided,
  layerProviderSessionManagerProvided,
  layerProviderAuthServiceProvided,
  layerProviderRuntimeRecoveryProvided,
  layerProjectionMaintenanceProvided,
  layerLegacyV1ThreadImporterProvided,
  layerProviderContinuationWorkerProvided,
  layerThreadTitleRegenerationProvided,
);

const layerCommandOutput = CommandOutputHub.layer.pipe(
  Layer.provide(Layer.merge(layerEventSink, layerProjectionStore)),
);

// A private profile supplies its own adapter, no script runner or forge environment.
// Keep the same Work launch, session, projection, and effect layers as the server.
export const layerPersonalDocumentExecution = Layer.mergeAll(
  layerThreadLaunch,
  layerManagedProjectFoldersProvided,
  layerThreadManagementProvided,
  layerEffectWorkerProvided,
).pipe(
  Layer.provide(
    Layer.mergeAll(
      layerRuntimePolicy.pipe(Layer.provide(AgentSourceControlEnvironment.layerNone)),
      layerCommandOutput,
      layerThreadWorktreeRestore,
      layerProjectionStore,
      ProviderContinuationRequests.layer,
    ),
  ),
  Layer.provide(layerProjectService),
);

const layerLeaves = Layer.mergeAll(
  wrapProviderAdapterRegistryForAtum(
    wrapProviderAdapterRegistryForCompanyMode(
      ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
    ),
  ).pipe(Layer.provide(layerAtumInstallationGate)),
  ProviderContinuationRequests.layer,
  layerRuntimePolicyProvided,
  layerProjectionStore,
  layerCommandOutput,
  TextGeneration.layer.pipe(Layer.provide(layerAtumInstallationGate)),
  layerThreadWorktreeRestore,
);

export const layer = layerCore.pipe(Layer.provideMerge(layerLeaves));

export const layerScheduledTask = layerScheduledTaskProvided.pipe(Layer.provide(layerLeaves));

export const layerProduction = Layer.mergeAll(
  WorktreeBranchSync.layer.pipe(Layer.provide(layerThreadManagementProvided)),
  layerCore,
  layerManagedProjectFoldersProvided,
  layerThreadLaunchProvided,
  layerThreadImportProvided,
  layerScheduledTaskProvided,
  layerWorkflowsProvided,
  layerThreadWorkspaceServiceProvided,
  layerSecretRequestsProvided,
  layerFeedbackStoreProvided,
  GuestShareService.layer.pipe(Layer.provide(layerOrchestratorProvided)),
  UsageLimitRecoveryWorker.layer.pipe(
    Layer.provide(Layer.merge(layerThreadManagementProvided, layerOrchestratorProvided)),
  ),
  layerAgentSessionScannerProvided,
  layerAgentSessionImporterProvided,
  EffectOutbox.layerPruneWorker.pipe(Layer.provide(EffectOutbox.layer)),
).pipe(
  Layer.provide(ResourceCleanupService.layer.pipe(Layer.provide(layerScheduledTaskProvided))),
  Layer.provideMerge(layerLeaves),
  Layer.provideMerge(layerProjectService),
  Layer.provide(Scheduler.layer),
  Layer.provideMerge(layerEventInfrastructure),
);
