import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderSessionManager from "../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderTurnControlService from "../orchestration-v2/ProviderTurnControlService.ts";
import * as WorkPanelService from "../project/WorkPanelService.ts";
import {
  formatActivePanelAppContext,
  prepareWorkAuthoringContext,
} from "../project/workDeliverable.ts";
import { isActiveMcpWorkPresentation } from "./mcpSessionRegistryWrapper.ts";

/**
 * Extra Work `appContext` entries (active panel state + authoring context) injected into
 * `ProviderSessionManager`'s `startTurn` / `steerTurn` calls via Effect context so upstream
 * `ProviderTurnControlService.ts` and `RunExecutionService.ts` stay byte-identical to `v0.1.17`.
 */
export const AtumTurnExtraAppContext = Context.Reference<
  ReadonlyArray<ProviderAdapter.ProviderAdapterAppContextEntry>
>("t3/atum/AtumTurnExtraAppContext", {
  defaultValue: () => [],
});

/**
 * Wraps upstream `ProviderTurnControlService.layer` so steering normal user messages records
 * `activePanelContext` to `WorkPanelService` and injects `formatActivePanelAppContext` +
 * `prepareWorkAuthoringContext` via `AtumTurnExtraAppContext`.
 */
export const wrapProviderTurnControlForWork = <E, R>(
  baseLayer: Layer.Layer<ProviderTurnControlService.ProviderTurnControlServiceV2, E, R>,
) =>
  Layer.effect(
    ProviderTurnControlService.ProviderTurnControlServiceV2,
    Effect.gen(function* () {
      const base = yield* ProviderTurnControlService.ProviderTurnControlServiceV2;
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
      const builtWorkPanel = yield* Effect.serviceOption(WorkPanelService.WorkPanelService);

      return ProviderTurnControlService.ProviderTurnControlServiceV2.of({
        ...base,
        steer: Effect.fn("ProviderTurnControlService.atum.steer")(function* (input) {
          // Optional and untracked: also ask the steering fiber, where upstream's code read it.
          const workPanelService = Option.isSome(builtWorkPanel)
            ? builtWorkPanel
            : yield* Effect.serviceOption(WorkPanelService.WorkPanelService);
          const extraEntries: Array<ProviderAdapter.ProviderAdapterAppContextEntry> = [];
          yield* Effect.gen(function* () {
            const context = yield* projections.getProviderControlContext(input.threadId, input);
            const storedMessage = context.message;
            if (storedMessage === undefined) return;
            const isNormalUserSteer =
              storedMessage.createdBy === "user" && !storedMessage.text.trimStart().startsWith("/");
            if (Option.isSome(workPanelService) && storedMessage.activePanelContext !== undefined) {
              yield* workPanelService.value.recordContext(
                input.threadId,
                storedMessage.activePanelContext,
              );
            } else if (Option.isSome(workPanelService) && isNormalUserSteer) {
              yield* workPanelService.value.recordTurnConnection(input.threadId, undefined);
            }
            const workPresentation =
              isNormalUserSteer && (yield* isActiveMcpWorkPresentation(input.threadId));
            if (!workPresentation) return;
            // The live session's folder, as upstream's steer resolves it: a Work thread without a
            // worktree runs in its project folder, which the thread shell does not carry.
            const session = yield* sessions.get(input.providerSessionId);
            const steerWorkspaceCwd = Option.getOrUndefined(session)?.providerSession?.cwd ?? null;
            const activePanelAppContext =
              storedMessage.activePanelContext !== undefined
                ? yield* Effect.promise(() =>
                    formatActivePanelAppContext(
                      storedMessage.activePanelContext,
                      steerWorkspaceCwd,
                    ),
                  )
                : undefined;
            if (activePanelAppContext !== undefined) {
              extraEntries.push(activePanelAppContext);
            }
            const workAuthoringContext = yield* prepareWorkAuthoringContext({
              workspace: steerWorkspaceCwd,
              messageText: storedMessage.text,
              attachmentNames: storedMessage.attachments.map((attachment) => attachment.name),
              activePanelContext: storedMessage.activePanelContext,
            });
            if (workAuthoringContext !== undefined) {
              extraEntries.push(workAuthoringContext);
            }
          }).pipe(Effect.ignore);

          return yield* base
            .steer(input)
            .pipe(
              extraEntries.length === 0
                ? (effect) => effect
                : Effect.provideService(AtumTurnExtraAppContext, extraEntries),
            );
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
