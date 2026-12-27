import * as WorktreeBranchSync from "./WorktreeBranchSync.ts";
import * as GuestShareService from "../guest/GuestShareService.ts";
import * as UsageLimitRecoveryWorker from "./UsageLimitRecoveryWorker.ts";
import * as Scheduler from "../scheduling/Scheduler.ts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as OrchestrationCommandReceipts from "../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../persistence/OrchestrationEventStore.ts";
import * as McpAppModelContext from "../mcpApps/McpAppModelContext.ts";
import * as PreviewAgentActivity from "../preview/PreviewAgentActivity.ts";
import * as McpAppRequests from "../mcpApps/McpAppRequests.ts";
import * as McpSignInNotices from "../mcp/McpSignInNotices.ts";
import * as McpSignIn from "../mcpApps/McpSignIn.ts";
import * as ProviderSessionRuntime from "../persistence/ProviderSessionRuntime.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as ProviderAuthService from "../provider/ProviderAuthService.ts";
import * as ProviderInstallationGate from "../provider/ProviderInstallationGate.ts";
import * as AgentSessionImporter from "../project/AgentSessionImporter.ts";
import * as AgentSessionScanner from "../project/AgentSessionScanner.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProjectSetupScriptRunner from "../project/ProjectSetupScriptRunner.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as ThreadWorkspaceService from "../project/ThreadWorkspaceService.ts";
import * as BackgroundCompactionService from "./BackgroundCompactionService.ts";
import * as CheckpointCaptureService from "./CheckpointCaptureService.ts";
import * as CheckpointService from "./CheckpointService.ts";
import * as CheckpointRollbackService from "./CheckpointRollbackService.ts";
import * as CommandPolicy from "./CommandPolicy.ts";
import * as CommandReceiptStore from "./CommandReceiptStore.ts";
import * as ContextHandoffService from "./ContextHandoffService.ts";
import * as EffectOutbox from "./EffectOutbox.ts";
import * as DelegateLaunches from "./DelegateLaunches.ts";
import * as EffectWorker from "./EffectWorker.ts";
import * as EventSink from "./EventSink.ts";
import * as ThreadViewers from "./ThreadViewers.ts";
import * as EventStore from "./EventStore.ts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as LegacyV1ThreadImporter from "./legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "./Orchestrator.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectionMaintenance from "./ProjectionMaintenance.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ProviderAdapterRegistry from "./ProviderAdapterRegistry.ts";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderContinuationService from "./ProviderContinuationService.ts";
import * as ThreadTitleRegenerationService from "./ThreadTitleRegenerationService.ts";
import * as ProviderEventIngestor from "./ProviderEventIngestor.ts";
import * as ThreadCommandExecutor from "./ThreadCommandExecutor.ts";
import * as ProviderSessionManager from "./ProviderSessionManager.ts";
import * as CommandOutputHub from "./CommandOutputHub.ts";
import * as ProviderRuntimeRecoveryService from "./ProviderRuntimeRecoveryService.ts";
import * as ProviderSwitchService from "./ProviderSwitchService.ts";
import * as ProviderTurnControlService from "./ProviderTurnControlService.ts";
import * as ProviderTurnStartService from "./ProviderTurnStartService.ts";
import { layerThreadWorktreeRestore } from "../workspace/restoreMissingWorktree.ts";
import * as RunExecutionService from "./RunExecutionService.ts";
import * as RunFinalizationService from "./RunFinalizationService.ts";
import * as ResourceCleanupService from "./ResourceCleanupService.ts";
import * as RuntimePolicy from "./RuntimePolicy.ts";
import * as RuntimeRequestService from "./RuntimeRequestService.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as PeerMcpClient from "../peer/PeerMcpClient.ts";
import * as WorkflowRuntime from "../workflows/WorkflowRuntime.ts";
import * as ThreadIssueService from "./ThreadIssueService.ts";
import * as ThreadImportService from "./ThreadImportService.ts";
import * as ThreadLaunchService from "./ThreadLaunchService.ts";
import * as ThreadForkService from "./ThreadForkService.ts";
import * as TurnItemPositionStore from "./TurnItemPositionStore.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as FeedbackStore from "../feedback/FeedbackStore.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as AgentSourceControlEnvironment from "../sourceControl/AgentSourceControlEnvironment.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import { wrapProviderAdapterRegistryForCompanyMode } from "../atum/company/companyAdapterRegistryWrapper.ts";
import { wrapProjectServiceForCompanyMode } from "../atum/company/companyProjectServiceWrapper.ts";
import { wrapProjectStoreForCompanyMode } from "../atum/company/companyProjectStoreWrapper.ts";
import { wrapRuntimePolicyForAtum } from "../atum/runtimePolicyWrapper.ts";
import { wrapThreadForkService } from "../atum/threadForkWrapper.ts";
import { wrapProviderTurnControlForWork } from "../atum/workAppContextWrapper.ts";
import {
  layerAtumThreadTitleRegeneration,
  retitleForFirstArtifact,
} from "../atum/workThreadTitleWrapper.ts";
import {
  WorkArtifactRetitler,
  wrapRunFinalizationForWorkDeliverables,
} from "../atum/workRunFinalizationWrapper.ts";
import { wrapRunExecutionServiceForAtum } from "../atum/workRunExecutionWrapper.ts";
import { wrapThreadLaunchServiceForAtum } from "../atum/workThreadLaunchWrapper.ts";
import { wrapThreadManagementServiceForAtum } from "../atum/workThreadManagementWrapper.ts";
import { wrapProviderTurnStartForAtum } from "../atum/workTurnStartWrapper.ts";

const layerProjectStore = wrapProjectStoreForCompanyMode(ProjectStore.layer);
const layerThreadForkService = wrapThreadForkService(ThreadForkService.layer);

export const layerEventInfrastructure = Layer.mergeAll(
  OrchestrationEventStore.layer,
  OrchestrationCommandReceipts.layer,
);

const layerWorkspaceFoldersProvided = WorkspaceFolders.layer.pipe(
  Layer.provide(Layer.mergeAll(layerProjectStore, TaskFolderStore.layer, GitVcsDriver.layer)),
);

const layerRuntimePolicyProvided = wrapRuntimePolicyForAtum(
  RuntimePolicy.layerFromProjectStore.pipe(
    Layer.provide(layerWorkspaceFoldersProvided),
    Layer.provide(AgentSourceControlEnvironment.layer),
    Layer.provide(layerProjectStore),
  ),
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

// The server provides this same layer to thread subscriptions; memoized, they share one registry.
export const layerEventSink = EventSink.layerFromStores.pipe(
  Layer.provide(Layer.mergeAll(layerStores, ProjectionStore.layer, ThreadViewers.layer)),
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
        ProjectionStore.layer,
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

const layerProviderSessionManagerProvided = ProviderSessionManager.layer.pipe(
  Layer.provide(
    Layer.mergeAll(
      layerEventSink,
      IdAllocator.layer,
      layerProviderEventIngestorProvided,
      ProviderInstallationGate.layer,
      ThreadCommandExecutor.layer,
      ThreadViewers.layer,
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
        layerProviderSessionManagerProvided,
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

// One scanner serves the wizard's scan and imports, so imports can reuse its candidates.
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
  // Whether a thread came from a linked environment, which skips setup.
  Layer.provide(ProjectionStore.layer),
);
const layerManagedProjectFoldersProvided = ManagedProjectFolders.layer.pipe(
  Layer.provide(layerProjectService),
);
const layerThreadLaunchProvided = wrapThreadLaunchServiceForAtum(
  ThreadLaunchService.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        layerProjectSetupScriptRunner,
        layerManagedProjectFoldersProvided,
        layerThreadManagementProvided,
        layerCommandReceiptStoreProvided,
        layerEventSink,
        IdAllocator.layer,
      ).pipe(Layer.provideMerge(layerProjectService)),
    ),
  ),
).pipe(Layer.provide(layerManagedProjectFoldersProvided));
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
  // Layers memoize by reference, so these are the links Settings and agents use.
  Layer.provide(PeerMcpClient.layer.pipe(Layer.provideMerge(PeerLinks.layer))),
);
const layerSecretRequestsProvided = SecretRequests.layer.pipe(
  Layer.provide(layerThreadManagementProvided),
);
// Cards are shown from /mcp and answered over WebSocket; one instance serializes both.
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
  Layer.provide(Layer.merge(layerThreadManagementProvided, ProjectStore.layer)),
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

/**
 * The orchestration graph over the services it reads and drives but does not own: provider
 * adapters and their continuation queue, runtime policy, projections, command output, text
 * generation, and worktree restore.
 * Production provides them with `layerLeaves`; tests provide their own, so both run this graph.
 */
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

const layerLeaves = Layer.mergeAll(
  wrapProviderAdapterRegistryForCompanyMode(
    ProviderAdapterRegistry.layerFromProviderInstanceRegistry,
  ),
  // The adapters' drivers take this same layer, so memoization shares one queue.
  ProviderContinuationRequests.layer,
  layerRuntimePolicyProvided,
  ProjectionStore.layer,
  CommandOutputHub.layer.pipe(Layer.provide(Layer.merge(layerEventSink, ProjectionStore.layer))),
  TextGeneration.layer.pipe(Layer.provide(ProviderInstallationGate.layer)),
  // Terminal launch restores through it, so turn start still runs setup.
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
