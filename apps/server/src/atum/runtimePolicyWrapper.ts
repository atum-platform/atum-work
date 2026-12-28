import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { tagAtumRuntimePolicyGitRepository } from "@t3tools/shared/workInstructions";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";

import * as RuntimePolicy from "../orchestration-v2/RuntimePolicy.ts";
import { getActiveCompanyMode } from "./company/companyMode.ts";
import {
  assertCompanyBindingMatches,
  assertPathInsideCompanyRoot,
} from "./company/companyProjectGuard.ts";
import { isThreadWorkspaceGitRepository } from "./gitWorkspaceProbe.ts";

/**
 * Wraps `RuntimePolicyV2` with Atum company workspace-root containment / binding checks and
 * `isGitRepository` workspace detection so upstream `RuntimePolicy.ts` stays byte-identical.
 */
export const wrapRuntimePolicyForAtum = <E, R>(
  baseLayer: Layer.Layer<RuntimePolicy.RuntimePolicyV2, E, R>,
) =>
  Layer.effect(
    RuntimePolicy.RuntimePolicyV2,
    Effect.gen(function* () {
      const base = yield* RuntimePolicy.RuntimePolicyV2;
      const companyModeActive = yield* getActiveCompanyMode;
      const fileSystemOpt = yield* Effect.serviceOption(FileSystem.FileSystem);
      const pathOpt = yield* Effect.serviceOption(Path.Path);

      return RuntimePolicy.RuntimePolicyV2.of({
        resolve: Effect.fn("RuntimePolicyV2.atum.resolve")(function* (input) {
          const resolveError = (cause: unknown) =>
            new RuntimePolicy.RuntimePolicyResolveError({
              projectId: input.thread.projectId,
              providerInstanceId: input.modelSelection.instanceId,
              cause,
            });
          if (companyModeActive !== null) {
            yield* assertCompanyBindingMatches(
              companyModeActive,
              input.thread.companyBinding,
              "Thread",
            ).pipe(Effect.mapError(resolveError));
          }

          const policy = yield* base.resolve(input);
          if (companyModeActive !== null) {
            if (policy.cwd === null) {
              return yield* resolveError("Company thread workspace root is missing.");
            }
            yield* assertPathInsideCompanyRoot(
              companyModeActive,
              policy.cwd,
              "Thread workspace",
            ).pipe(Effect.mapError(resolveError));
          }
          if (input.includeWorkspace === false) {
            return policy;
          }
          const isGitRepository =
            Option.isSome(fileSystemOpt) && Option.isSome(pathOpt)
              ? yield* isThreadWorkspaceGitRepository({
                  cwd: policy.cwd,
                  workspace: policy.workspace,
                }).pipe(
                  Effect.provideService(FileSystem.FileSystem, fileSystemOpt.value),
                  Effect.provideService(Path.Path, pathOpt.value),
                )
              : policy.workspace !== undefined && policy.workspace.folders.length > 0
                ? policy.workspace.folders.some((folder) => folder.isGitRepository)
                : undefined;
          const nextPolicy = ProviderAdapter.ProviderAdapterRuntimePolicy.make({
            ...policy,
          });
          return isGitRepository === undefined
            ? nextPolicy
            : tagAtumRuntimePolicyGitRepository(nextPolicy, isGitRepository);
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
