import {
  isDelegatedAppThread,
  type ActivePanelContext,
  type RunId,
  type ThreadId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { ProviderAdapterAppContextEntry } from "@t3tools/shared/workInstructions";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as ServerConfig from "../config.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RunExecutionService from "../orchestration-v2/RunExecutionService.ts";
import * as WorkFileWriter from "../project/WorkFileWriter.ts";
import * as WorkPanelService from "../project/WorkPanelService.ts";
import {
  formatActivePanelAppContext,
  prepareWorkAuthoringContext,
  prepareWorkDeliverable,
} from "../project/workDeliverable.ts";

export type PreparedWorkDeliverable = NonNullable<
  Effect.Success<ReturnType<typeof prepareWorkDeliverable>>
>;
import { isActiveMcpWorkPresentation } from "./mcpSessionRegistryWrapper.ts";
import { AtumTurnExtraAppContext } from "./workAppContextWrapper.ts";

export const RESUME_PROMPT = "Continue where you left off.";

export interface PinnedRunDeliverableContext {
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly cwd: string;
  readonly workOutput: PreparedWorkDeliverable | undefined;
}

/**
 * In-memory registry of run-pinned deliverable contexts (`runId -> { cwd, workOutput }`) so
 * `workRunFinalizationWrapper` always settles deliverables against the run's captured `cwd` and
 * `runId` (Wave 5 safety invariant) without modifying upstream `RunExecutionService.ts`.
 */
const pinnedRunDeliverables = new Map<RunId, PinnedRunDeliverableContext>();

export const recordPinnedRunDeliverable = (entry: PinnedRunDeliverableContext): void => {
  if (pinnedRunDeliverables.size >= 1024) {
    const oldest = pinnedRunDeliverables.keys().next().value;
    if (oldest !== undefined) pinnedRunDeliverables.delete(oldest);
  }
  pinnedRunDeliverables.set(entry.runId, entry);
};

export const getPinnedRunDeliverable = (runId: RunId): PinnedRunDeliverableContext | undefined =>
  pinnedRunDeliverables.get(runId);

export const clearPinnedRunDeliverable = (runId: RunId): void => {
  pinnedRunDeliverables.delete(runId);
};

export const takePinnedRunDeliverable = (runId: RunId): PinnedRunDeliverableContext | undefined => {
  const entry = pinnedRunDeliverables.get(runId);
  if (entry !== undefined) pinnedRunDeliverables.delete(runId);
  return entry;
};

export interface AtumPendingRunStartContext {
  readonly activePanelContext?: ActivePanelContext | undefined;
  readonly portableResume?: boolean | undefined;
  readonly workPresentation?: boolean | undefined;
}

export const AtumPendingRunStart = Context.Reference<AtumPendingRunStartContext | undefined>(
  "t3/atum/AtumPendingRunStart",
  { defaultValue: () => undefined },
);

/**
 * Wraps upstream `RunExecutionServiceV2.layer` to stage Work deliverables (pinned to the run's
 * captured `checkpointScope.cwd` and `run.id`), record `activePanelContext` to `WorkPanelService`,
 * snapshot turn-start open files, inject Work `appContext` entries via `AtumTurnExtraAppContext`,
 * acknowledge delivered user edits, and handle cross-provider `portableResume` prompt swap.
 */
export const wrapRunExecutionServiceForAtum = <E, R>(
  baseLayer: Layer.Layer<RunExecutionService.RunExecutionServiceV2, E, R>,
) =>
  Layer.effect(
    RunExecutionService.RunExecutionServiceV2,
    Effect.gen(function* () {
      const base = yield* RunExecutionService.RunExecutionServiceV2;
      const path = yield* Path.Path;
      const builtConfig = yield* Effect.serviceOption(ServerConfig.ServerConfig);
      const builtProjections = yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
      const builtWorkPanel = yield* Effect.serviceOption(WorkPanelService.WorkPanelService);
      const builtWorkFileWriter = yield* Effect.serviceOption(WorkFileWriter.WorkFileWriter);

      return RunExecutionService.RunExecutionServiceV2.of({
        ...base,
        startRootRun: Effect.fn("RunExecutionServiceV2.atum.startRootRun")(function* (input) {
          const pending = yield* AtumPendingRunStart;
          // These are optional and untracked, so a layer built before they exist would read
          // none. The run's own fiber is asked too, which is where upstream's code read them.
          const configOpt = Option.isSome(builtConfig)
            ? builtConfig
            : yield* Effect.serviceOption(ServerConfig.ServerConfig);
          const projectionsOpt = Option.isSome(builtProjections)
            ? builtProjections
            : yield* Effect.serviceOption(ProjectionStore.ProjectionStoreV2);
          const workPanelService = Option.isSome(builtWorkPanel)
            ? builtWorkPanel
            : yield* Effect.serviceOption(WorkPanelService.WorkPanelService);
          const workFileWriter = Option.isSome(builtWorkFileWriter)
            ? builtWorkFileWriter
            : yield* Effect.serviceOption(WorkFileWriter.WorkFileWriter);
          const workScratchRoot = Option.isSome(configOpt)
            ? path.join(configOpt.value.baseDir, "scratch")
            : undefined;

          // Read activePanelContext from pending turn-start context or persisted message record.
          let activePanelContext = pending?.activePanelContext;
          if (activePanelContext === undefined && Option.isSome(projectionsOpt)) {
            const rec = yield* projectionsOpt.value
              .getThreadRecords(input.run.threadId, ["messages"], {
                messageIds: [input.message.messageId],
              })
              .pipe(Effect.orElseSucceed(() => undefined));
            activePanelContext = rec?.messages.find(
              (m) => m.id === input.message.messageId,
            )?.activePanelContext;
          }

          const effectiveInput =
            pending?.portableResume === true
              ? {
                  ...input,
                  resume: false,
                  message: { ...input.message, text: RESUME_PROMPT },
                }
              : input;

          const isNormalUserTurn =
            effectiveInput.runtimePolicy.interactionMode === "default" &&
            effectiveInput.message.createdBy === "user" &&
            !isDelegatedAppThread(effectiveInput.appThread) &&
            !effectiveInput.message.text.trimStart().startsWith("/") &&
            effectiveInput.resume !== true;

          const workOutput =
            isNormalUserTurn &&
            workScratchRoot !== undefined &&
            effectiveInput.appThread.worktreePath === effectiveInput.checkpointScope.cwd
              ? yield* prepareWorkDeliverable({
                  threadId: effectiveInput.run.threadId,
                  runId: effectiveInput.run.id,
                  workspace: effectiveInput.checkpointScope.cwd,
                  scratchRoot: workScratchRoot,
                  allowMemo: true,
                })
              : undefined;

          // Pin run's captured cwd & runId for finalization (never trust mutable thread state later).
          // Every run is pinned: a tool can save a host-synced deliverable in any turn, and
          // finalization needs the run's folder to record it.
          recordPinnedRunDeliverable({
            threadId: effectiveInput.run.threadId,
            runId: effectiveInput.run.id,
            cwd: effectiveInput.checkpointScope.cwd,
            workOutput,
          });

          if (Option.isSome(workPanelService) && activePanelContext !== undefined) {
            yield* workPanelService.value
              .recordContext(effectiveInput.run.threadId, activePanelContext)
              .pipe(Effect.ignore);
          } else if (Option.isSome(workPanelService) && isNormalUserTurn) {
            yield* workPanelService.value
              .recordTurnConnection(effectiveInput.run.threadId, undefined)
              .pipe(Effect.ignore);
          }

          const turnWorkspaceCwd =
            effectiveInput.checkpointScope.cwd ?? effectiveInput.runtimePolicy.cwd ?? null;
          const workPresentation =
            pending?.workPresentation ??
            (yield* isActiveMcpWorkPresentation(effectiveInput.run.threadId));

          const pendingJournal =
            isNormalUserTurn && workPresentation && Option.isSome(workPanelService)
              ? yield* workPanelService.value
                  .getPendingUserEdits(effectiveInput.run.threadId)
                  .pipe(Effect.orElseSucceed(() => undefined))
              : undefined;
          let deliveredThrough: number | undefined;
          const effectivePanelContext =
            activePanelContext ??
            (isNormalUserTurn && workPresentation && Option.isSome(workPanelService)
              ? yield* workPanelService.value
                  .getContext(effectiveInput.run.threadId)
                  .pipe(Effect.orElseSucceed(() => undefined))
              : undefined);
          const activePanelAppContext =
            isNormalUserTurn &&
            workPresentation &&
            (effectivePanelContext !== undefined || (pendingJournal?.entries.length ?? 0) > 0)
              ? yield* Effect.promise(() =>
                  formatActivePanelAppContext(effectivePanelContext, turnWorkspaceCwd, {
                    pendingUserEdits: pendingJournal?.entries,
                    onIncluded: (seq) => {
                      deliveredThrough = seq;
                    },
                  }),
                )
              : undefined;

          if (
            isNormalUserTurn &&
            workPresentation &&
            turnWorkspaceCwd !== null &&
            Option.isSome(workFileWriter)
          ) {
            const persistedViewState = Option.isSome(workPanelService)
              ? yield* workPanelService.value
                  .getState(effectiveInput.run.threadId)
                  .pipe(Effect.orElseSucceed(() => undefined))
              : undefined;
            const persistedOpenFiles =
              persistedViewState !== undefined
                ? persistedViewState.panel.surfaces.flatMap((surface) =>
                    surface.kind === "file" ? [surface.relativePath] : [],
                  )
                : [];
            const openFilesFromView = Array.from(
              new Set([...persistedOpenFiles, ...(effectivePanelContext?.openFilePaths ?? [])]),
            );
            if (openFilesFromView.length > 0) {
              yield* workFileWriter.value
                .snapshotTurnStart({
                  threadId: effectiveInput.run.threadId,
                  workspaceRoot: turnWorkspaceCwd,
                  openRelativePaths: openFilesFromView,
                })
                .pipe(Effect.ignore);
            }
          }

          const workAuthoringContext =
            isNormalUserTurn && workPresentation
              ? yield* prepareWorkAuthoringContext({
                  workspace: turnWorkspaceCwd,
                  messageText: effectiveInput.message.text,
                  attachmentNames: effectiveInput.message.attachments.map(
                    (attachment) => attachment.name,
                  ),
                  activePanelContext,
                  existingOutputKey: workOutput?.context.key,
                }).pipe(Effect.orElseSucceed(() => undefined))
              : undefined;

          const extraAppContext: Array<ProviderAdapterAppContextEntry> = [
            ...(activePanelAppContext === undefined ? [] : [activePanelAppContext]),
            ...(workOutput === undefined ? [] : [workOutput.context]),
            ...(workAuthoringContext === undefined ? [] : [workAuthoringContext]),
          ];

          // §5.5: advance journalAckedSeq only once the provider accepted the turn. A failed or
          // cancelled dispatch still returns normally from `startRootRun`, so the acknowledgement
          // and the extra entries ride on the session's own `startTurn`.
          const acknowledgeDelivered =
            deliveredThrough !== undefined && Option.isSome(workPanelService)
              ? workPanelService.value
                  .acknowledgeUserEdits(effectiveInput.run.threadId, deliveredThrough)
                  .pipe(Effect.ignore)
              : undefined;
          const session = effectiveInput.session;
          const dispatchInput =
            extraAppContext.length === 0 && acknowledgeDelivered === undefined
              ? effectiveInput
              : {
                  ...effectiveInput,
                  session: {
                    ...session,
                    startTurn: (turnInput: ProviderAdapter.ProviderAdapterTurnInput) =>
                      session
                        .startTurn(
                          extraAppContext.length === 0
                            ? turnInput
                            : {
                                ...turnInput,
                                appContext: [...(turnInput.appContext ?? []), ...extraAppContext],
                              },
                        )
                        .pipe(
                          // Already merged above; keep the session manager from adding them twice.
                          Effect.provideService(AtumTurnExtraAppContext, []),
                          Effect.tap(() => acknowledgeDelivered ?? Effect.void),
                        ),
                  },
                };

          // A recovered native session starts the turn on another runtime; the reference carries
          // the entries to it through `ProviderSessionManager`.
          return yield* base
            .startRootRun(dispatchInput)
            .pipe(
              extraAppContext.length === 0
                ? (effect) => effect
                : Effect.provideService(AtumTurnExtraAppContext, extraAppContext),
            );
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
