import {
  isProviderAvailable,
  isProviderTextGenerationCapable,
  resolveProjectProviderInstanceEnabled,
  TextGenerationError,
  type ModelSelection,
  type ProjectId,
} from "@t3tools/contracts";
import type { ThreadTitleGenerationInput as BaseThreadTitleGenerationInput } from "@t3tools/provider-core/server/textGeneration";
import { fallbackTextGenerationModelSelection } from "@t3tools/shared/serverSettings";
import { exhaustedUsageWindow } from "@t3tools/shared/usageLimits";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import * as TextGenerators from "../textGeneration/TextGenerators.ts";

export interface AtumThreadTitleGenerationInput extends BaseThreadTitleGenerationInput {
  readonly threadModelSelection?: ModelSelection | undefined;
}

/**
 * Optional preferred fallback model selection for thread title generation, carried via
 * Effect context so upstream `TextGeneration` keeps its exact upstream service shape.
 */
export const AtumPreferredTextGenModel = Context.Reference<ModelSelection | undefined>(
  "t3/atum/AtumPreferredTextGenModel",
  { defaultValue: () => undefined },
);

export const generateAtumThreadTitle = (
  textGeneration: TextGeneration.TextGeneration["Service"],
  input: AtumThreadTitleGenerationInput,
) => {
  const { threadModelSelection, ...request } = input;
  return textGeneration
    .generateThreadTitle(request)
    .pipe(Effect.provideService(AtumPreferredTextGenModel, threadModelSelection));
};

type TextGenerationOp =
  | "generateCommitMessage"
  | "generatePrContent"
  | "generateBranchName"
  | "generateThreadTitle"
  | "generateReviewGuide"
  | "generateTranscriptionPostProcessing";

/**
 * Wraps upstream `TextGeneration.layer` with Atum-specific fallback routing:
 * - treats unregistered provider instances (`selected === undefined`) as unusable,
 * - treats OpenCode catalogs missing the requested slug as unusable,
 * - passes `listedModels`, `isModelListed`, and `preferredModelSelections` (including the thread's
 *   own model selection) into `fallbackTextGenerationModelSelection`.
 */
export const makeAtumTextGeneration = Effect.gen(function* () {
  const base = yield* TextGeneration.make;
  const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGenerators = yield* TextGenerators.TextGenerators;

  const resolveAtumModelSelection = Effect.fn("TextGeneration.atum.resolveModelSelection")(
    function* (
      operation: TextGenerationOp,
      selection: ModelSelection,
      projectId: ProjectId | null | undefined,
      preferredFallback: ModelSelection | undefined,
    ) {
      const textGenerator = yield* textGenerators.runner(selection.instanceId);
      if (textGenerator !== undefined && operation !== "generateReviewGuide") {
        return selection;
      }
      const instances = yield* registry.listInstances;
      const snapshots = yield* Effect.forEach(
        instances,
        (instance) => instance.snapshot.getSnapshot,
      );
      const investigates = (instanceId: string) =>
        instances.some(
          (instance) =>
            instance.instanceId === instanceId && instance.investigatesCheckout === true,
        );
      const now = DateTime.toEpochMillis(yield* DateTime.now);
      const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
      const selectedDisabled = selected?.enabled === false;
      const selectedModel = selected?.models.find((model) => model.slug === selection.model);
      const selectedModelMissing =
        selected !== undefined &&
        selected.driver === "opencode" &&
        selected.models.length > 0 &&
        selectedModel === undefined;
      const cannotInvestigate =
        operation === "generateReviewGuide" &&
        (textGenerator !== undefined ||
          (selected !== undefined && !investigates(selected.instanceId)));
      const unusable =
        cannotInvestigate ||
        selected === undefined ||
        selectedDisabled ||
        (selected?.enabled === true &&
          (!isProviderTextGenerationCapable(selected) ||
            selectedModel?.supportsTextGeneration === false ||
            selectedModelMissing ||
            (selected.status === "error" &&
              (!selected.installed || selected.auth.status === "unauthenticated"))));
      if (!unusable && !exhaustedUsageWindow(selected, now, selection.model)) {
        return selection;
      }
      const settings = yield* serverSettings.getSettings.pipe(
        Effect.mapError(
          (cause) =>
            new TextGenerationError({
              operation,
              detail: "Could not read fallback model settings.",
              cause,
            }),
        ),
      );
      const rejected = selection;
      const fallbackWhere = (sameInstance: boolean) =>
        fallbackTextGenerationModelSelection(
          settings.providerInstances,
          (instanceId, _driver, model) => {
            const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
            return (
              (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
              provider?.enabled === true &&
              resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
              provider.installed &&
              provider.auth.status !== "unauthenticated" &&
              provider.status !== "error" &&
              isProviderAvailable(provider) &&
              isProviderTextGenerationCapable(provider) &&
              provider.models.find((candidate) => candidate.slug === model)
                ?.supportsTextGeneration !== false &&
              (operation !== "generateReviewGuide" || investigates(instanceId)) &&
              !exhaustedUsageWindow(provider, now, model)
            );
          },
          {
            defaultModelSelection: settings.defaultModelSelection,
            listedModels: (instanceId) =>
              snapshots
                .find((candidate) => candidate.instanceId === instanceId)
                ?.models.map((model) => model.slug),
            isModelListed: (instanceId, model) => {
              const provider = snapshots.find(
                (candidate) => candidate.instanceId === instanceId,
              );
              if (
                provider === undefined ||
                provider.driver !== "opencode" ||
                provider.models.length === 0
              ) {
                return true;
              }
              return provider.models.some((candidate) => candidate.slug === model);
            },
            preferredModelSelections: [preferredFallback, settings.defaultModelSelection],
          },
        );
      return fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
    },
  );

  return TextGeneration.TextGeneration.of({
    generateCommitMessage: (input) =>
      resolveAtumModelSelection(
        "generateCommitMessage",
        input.modelSelection,
        input.projectId,
        undefined,
      ).pipe(
        Effect.flatMap((modelSelection) =>
          base.generateCommitMessage({ ...input, modelSelection }),
        ),
      ),
    generatePrContent: (input) =>
      resolveAtumModelSelection(
        "generatePrContent",
        input.modelSelection,
        input.projectId,
        undefined,
      ).pipe(
        Effect.flatMap((modelSelection) =>
          base.generatePrContent({ ...input, modelSelection }),
        ),
      ),
    generateBranchName: (input) =>
      resolveAtumModelSelection(
        "generateBranchName",
        input.modelSelection,
        input.projectId,
        undefined,
      ).pipe(
        Effect.flatMap((modelSelection) =>
          base.generateBranchName({ ...input, modelSelection }),
        ),
      ),
    generateReviewGuide: (input) =>
      resolveAtumModelSelection(
        "generateReviewGuide",
        input.modelSelection,
        input.projectId,
        undefined,
      ).pipe(
        Effect.flatMap((modelSelection) =>
          base.generateReviewGuide({ ...input, modelSelection }),
        ),
      ),
    generateTranscriptionPostProcessing: (input) =>
      resolveAtumModelSelection(
        "generateTranscriptionPostProcessing",
        input.modelSelection,
        null,
        undefined,
      ).pipe(
        Effect.flatMap((modelSelection) =>
          base.generateTranscriptionPostProcessing({ ...input, modelSelection }),
        ),
      ),
    generateThreadTitle: (input) =>
      Effect.gen(function* () {
        const preferred = yield* AtumPreferredTextGenModel;
        const modelSelection = yield* resolveAtumModelSelection(
          "generateThreadTitle",
          input.modelSelection,
          input.projectId,
          preferred,
        );
        return yield* base.generateThreadTitle({ ...input, modelSelection });
      }),
  });
});

export const wrapTextGenerationForAtum = <E, R>(
  baseLayer: Layer.Layer<TextGeneration.TextGeneration, E, R>,
) =>
  Layer.effect(
    TextGeneration.TextGeneration,
    Effect.gen(function* () {
      const base = yield* TextGeneration.TextGeneration;
      const registry = yield* ProviderInstanceRegistry.ProviderInstanceRegistry;
      const serverSettings = yield* ServerSettings.ServerSettingsService;
      const textGenerators = yield* TextGenerators.TextGenerators;

      const resolveAtumModelSelection = Effect.fn("TextGeneration.atum.resolveModelSelection")(
        function* (
          operation: TextGenerationOp,
          selection: ModelSelection,
          projectId: ProjectId | null | undefined,
          preferredFallback: ModelSelection | undefined,
        ) {
          const textGenerator = yield* textGenerators.runner(selection.instanceId);
          if (textGenerator !== undefined && operation !== "generateReviewGuide") {
            return selection;
          }
          const instances = yield* registry.listInstances;
          const snapshots = yield* Effect.forEach(
            instances,
            (instance) => instance.snapshot.getSnapshot,
          );
          const investigates = (instanceId: string) =>
            instances.some(
              (instance) =>
                instance.instanceId === instanceId && instance.investigatesCheckout === true,
            );
          const now = DateTime.toEpochMillis(yield* DateTime.now);
          const selected = snapshots.find((provider) => provider.instanceId === selection.instanceId);
          const selectedDisabled = selected?.enabled === false;
          const selectedModel = selected?.models.find((model) => model.slug === selection.model);
          const selectedModelMissing =
            selected !== undefined &&
            selected.driver === "opencode" &&
            selected.models.length > 0 &&
            selectedModel === undefined;
          const cannotInvestigate =
            operation === "generateReviewGuide" &&
            (textGenerator !== undefined ||
              (selected !== undefined && !investigates(selected.instanceId)));
          const unusable =
            cannotInvestigate ||
            selected === undefined ||
            selectedDisabled ||
            (selected?.enabled === true &&
              (!isProviderTextGenerationCapable(selected) ||
                selectedModel?.supportsTextGeneration === false ||
                selectedModelMissing ||
                (selected.status === "error" &&
                  (!selected.installed || selected.auth.status === "unauthenticated"))));
          if (!unusable && !exhaustedUsageWindow(selected, now, selection.model)) {
            return selection;
          }
          const settings = yield* serverSettings.getSettings.pipe(
            Effect.mapError(
              (cause) =>
                new TextGenerationError({
                  operation,
                  detail: "Could not read fallback model settings.",
                  cause,
                }),
            ),
          );
          const rejected = selection;
          const fallbackWhere = (sameInstance: boolean) =>
            fallbackTextGenerationModelSelection(
              settings.providerInstances,
              (instanceId, _driver, model) => {
                const provider = snapshots.find((candidate) => candidate.instanceId === instanceId);
                return (
                  (sameInstance ? model !== rejected.model : instanceId !== rejected.instanceId) &&
                  provider?.enabled === true &&
                  resolveProjectProviderInstanceEnabled(settings, projectId ?? null, instanceId) &&
                  provider.installed &&
                  provider.auth.status !== "unauthenticated" &&
                  provider.status !== "error" &&
                  isProviderAvailable(provider) &&
                  isProviderTextGenerationCapable(provider) &&
                  provider.models.find((candidate) => candidate.slug === model)
                    ?.supportsTextGeneration !== false &&
                  (operation !== "generateReviewGuide" || investigates(instanceId)) &&
                  !exhaustedUsageWindow(provider, now, model)
                );
              },
              {
                defaultModelSelection: settings.defaultModelSelection,
                listedModels: (instanceId) =>
                  snapshots
                    .find((candidate) => candidate.instanceId === instanceId)
                    ?.models.map((model) => model.slug),
                isModelListed: (instanceId, model) => {
                  const provider = snapshots.find(
                    (candidate) => candidate.instanceId === instanceId,
                  );
                  if (
                    provider === undefined ||
                    provider.driver !== "opencode" ||
                    provider.models.length === 0
                  ) {
                    return true;
                  }
                  return provider.models.some((candidate) => candidate.slug === model);
                },
                preferredModelSelections: [preferredFallback, settings.defaultModelSelection],
              },
            );
          return fallbackWhere(false) ?? fallbackWhere(true) ?? selection;
        },
      );

      return TextGeneration.TextGeneration.of({
        generateCommitMessage: (input) =>
          resolveAtumModelSelection(
            "generateCommitMessage",
            input.modelSelection,
            input.projectId,
            undefined,
          ).pipe(
            Effect.flatMap((modelSelection) =>
              base.generateCommitMessage({ ...input, modelSelection }),
            ),
          ),
        generatePrContent: (input) =>
          resolveAtumModelSelection(
            "generatePrContent",
            input.modelSelection,
            input.projectId,
            undefined,
          ).pipe(
            Effect.flatMap((modelSelection) =>
              base.generatePrContent({ ...input, modelSelection }),
            ),
          ),
        generateBranchName: (input) =>
          resolveAtumModelSelection(
            "generateBranchName",
            input.modelSelection,
            input.projectId,
            undefined,
          ).pipe(
            Effect.flatMap((modelSelection) =>
              base.generateBranchName({ ...input, modelSelection }),
            ),
          ),
        generateReviewGuide: (input) =>
          resolveAtumModelSelection(
            "generateReviewGuide",
            input.modelSelection,
            input.projectId,
            undefined,
          ).pipe(
            Effect.flatMap((modelSelection) =>
              base.generateReviewGuide({ ...input, modelSelection }),
            ),
          ),
        generateTranscriptionPostProcessing: (input) =>
          resolveAtumModelSelection(
            "generateTranscriptionPostProcessing",
            input.modelSelection,
            null,
            undefined,
          ).pipe(
            Effect.flatMap((modelSelection) =>
              base.generateTranscriptionPostProcessing({ ...input, modelSelection }),
            ),
          ),
        generateThreadTitle: (input) =>
          Effect.gen(function* () {
            const preferred = yield* AtumPreferredTextGenModel;
            const modelSelection = yield* resolveAtumModelSelection(
              "generateThreadTitle",
              input.modelSelection,
              input.projectId,
              preferred,
            );
            return yield* base.generateThreadTitle({ ...input, modelSelection });
          }),
      });
    }),
  ).pipe(Layer.provide(baseLayer), Layer.provide(TextGenerators.layer));
