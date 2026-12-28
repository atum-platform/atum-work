import {
  type ThreadId,
  WorkDesignEditError,
  WorkFilesHistoryError,
  WorkPanelBrokerRpcError,
  WorkPanelReportError,
} from "@t3tools/contracts";
import {
  WORK_WS_METHODS,
  WorkFilesWriteError,
  WorkWsRpcGroup,
} from "@t3tools/shared/workRpc";
import {
  AtumWorkSettingsError,
  DEFAULT_ATUM_WORK_SETTINGS,
  resolveAtumWorkProjectSettings,
} from "@t3tools/shared/workSettings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import * as Stream from "effect/Stream";

import { mintWorkDesignEditGrant } from "../assets/WorkDesignEdit.ts";
import * as RpcInstrumentation from "../observability/RpcInstrumentation.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import { isUntitledThreadTitle } from "../orchestration-v2/workUntitledThreadTitle.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as WorkFileWriter from "../project/WorkFileWriter.ts";
import * as WorkPanelBroker from "../project/WorkPanelBroker.ts";
import * as WorkPanelService from "../project/WorkPanelService.ts";
import {
  mapWorkFileWriteErrorToHistoryError,
  writeWorkFileViaRpc,
} from "../project/workRpcHelpers.ts";
import { renameWorkStarterForTitle } from "../project/workStarterRename.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import {
  AtumWorkSettingsService,
  getAtumWorkSettingsOrDefault,
} from "./atumWorkSettingsService.ts";
import { readProviderFreshnessMap } from "./providerRegistryFreshnessWrapper.ts";
import { ATUM_SERVER_CAPABILITIES } from "./serverEnvironmentWrapper.ts";
import {
  mapStandaloneWorkWriteError,
  writeWorkFileStandalone,
} from "./workspaceFileSystemWrapper.ts";

export const WORK_WS_RPC_TAGS = [
  WORK_WS_METHODS.workPanelReport,
  WORK_WS_METHODS.workPanelSubscribe,
  WORK_WS_METHODS.workPanelBrokerConnect,
  WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles,
  WORK_WS_METHODS.workPanelBrokerRespond,
  WORK_WS_METHODS.workFilesWrite,
  WORK_WS_METHODS.workFilesListHistory,
  WORK_WS_METHODS.workFilesRestoreHistory,
  WORK_WS_METHODS.workDesignEditGrant,
  WORK_WS_METHODS.workEnvironmentCapabilities,
  WORK_WS_METHODS.workProvidersFreshness,
  WORK_WS_METHODS.workSettingsGet,
  WORK_WS_METHODS.workSettingsUpdate,
  WORK_WS_METHODS.workSettingsSubscribe,
] as const;

export type WorkWsRpcTag = (typeof WORK_WS_RPC_TAGS)[number];

const ServerWorkWsRpcGroup = WorkWsRpcGroup.middleware(RpcInstrumentation.RpcInstrumentation);

const checkedWorkStarterRenameThreadsByWriter = new WeakMap<
  WorkFileWriter.WorkFileWriter["Service"],
  { readonly pending: Set<ThreadId>; readonly checked: Set<ThreadId> }
>();

/**
 * Isolated Atum Work WS RPC layer for panel sync, Work file writes/history, Work settings,
 * design edit grants, Work capabilities, and provider freshness.
 */
export const layerWorkWsRpc = (options: { readonly workPanelConnectionPrefix: string }) =>
  ServerWorkWsRpcGroup.toLayer(
    Effect.gen(function* () {
      const workPanelService = yield* Effect.serviceOption(WorkPanelService.WorkPanelService);
      const workPanelBroker = yield* Effect.serviceOption(WorkPanelBroker.WorkPanelBroker);
      const workFileWriter = yield* Effect.serviceOption(WorkFileWriter.WorkFileWriter);
      const knownWorkspaces = yield* Effect.serviceOption(KnownWorkspaces.KnownWorkspaces);
      const workspaceFileSystem = yield* Effect.serviceOption(
        WorkspaceFileSystem.WorkspaceFileSystem,
      );
      const workspacePaths = yield* Effect.serviceOption(WorkspacePaths.WorkspacePaths);
      const workspaceEntries = yield* Effect.serviceOption(WorkspaceEntries.WorkspaceEntries);
      const fileSystem = yield* Effect.serviceOption(FileSystem.FileSystem);
      const pathService = yield* Effect.serviceOption(Path.Path);
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projectService = yield* ProjectService.ProjectService;
      const workSettingsService = yield* Effect.serviceOption(AtumWorkSettingsService);
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;

      const workPanelConnectionId = (metadata: { readonly client: { readonly id: number } }) =>
        `${options.workPanelConnectionPrefix}:${metadata.client.id}`;
      const workPanelConnectionIds = yield* Ref.make(new Set<string>());
      const trackWorkPanelConnection = (connectionId: string) =>
        Ref.update(workPanelConnectionIds, (ids) => {
          if (ids.has(connectionId)) return ids;
          const next = new Set(ids);
          next.add(connectionId);
          return next;
        });

      const disconnectWorkPanelConnection = (connectionId: string) =>
        Ref.update(workPanelConnectionIds, (ids) => {
          if (!ids.has(connectionId)) return ids;
          const next = new Set(ids);
          next.delete(connectionId);
          return next;
        }).pipe(
          Effect.andThen(
            Effect.all(
              [
                Option.isSome(workPanelService)
                  ? workPanelService.value.disconnectConnection(connectionId)
                  : Effect.void,
                Option.isSome(workPanelBroker)
                  ? workPanelBroker.value.disconnectConnection(connectionId)
                  : Effect.void,
              ],
              { discard: true },
            ),
          ),
          Effect.ignore,
        );

      yield* Effect.addFinalizer(() =>
        Ref.get(workPanelConnectionIds).pipe(
          Effect.flatMap((connectionIds) =>
            Effect.forEach(connectionIds, disconnectWorkPanelConnection, { discard: true }),
          ),
          Effect.ignore,
        ),
      );

      return ServerWorkWsRpcGroup.of({
        [WORK_WS_METHODS.workPanelReport]: (input, metadata) => {
          if (Option.isNone(workPanelService)) {
            return Effect.fail(
              new WorkPanelReportError({
                code: "unavailable",
                message: "Work panel service is unavailable.",
              }),
            );
          }
          const connectionId = workPanelConnectionId(metadata);
          return trackWorkPanelConnection(connectionId).pipe(
            Effect.andThen(workPanelService.value.reportState(connectionId, input)),
            Effect.map((result) => ({ ...result, connectionId })),
          );
        },
        [WORK_WS_METHODS.workPanelSubscribe]: (input, metadata) => {
          if (Option.isNone(workPanelService)) {
            return Stream.fail(
              new WorkPanelReportError({
                code: "unavailable",
                message: "Work panel service is unavailable.",
              }),
            );
          }
          const panel = workPanelService.value;
          const connectionId = workPanelConnectionId(metadata);
          const startRename = Effect.gen(function* () {
            if (Option.isNone(workFileWriter)) return;
            const writer = workFileWriter.value;
            const checks = checkedWorkStarterRenameThreadsByWriter.get(writer) ?? {
              pending: new Set<ThreadId>(),
              checked: new Set<ThreadId>(),
            };
            checkedWorkStarterRenameThreadsByWriter.set(writer, checks);
            const { pending, checked } = checks;
            if (pending.has(input.threadId) || checked.has(input.threadId)) return;
            pending.add(input.threadId);
            yield* Effect.gen(function* () {
              const shell = yield* threadManagement.getThreadShell(input.threadId);
              if (
                shell === null ||
                shell.deletedAt !== null ||
                isUntitledThreadTitle(shell.title)
              ) {
                return;
              }
              const workSettings = yield* getAtumWorkSettingsOrDefault.pipe(
                Option.isSome(workSettingsService)
                  ? Effect.provideService(AtumWorkSettingsService, workSettingsService.value)
                  : (eff) => eff,
              );
              if (resolveAtumWorkProjectSettings(workSettings, shell.projectId).atumSurfaceMode !== "work") {
                return;
              }
              let workspaceRoot = shell.worktreePath;
              if (workspaceRoot === null) {
                const project = yield* projectService.getById(shell.projectId);
                workspaceRoot = Option.isSome(project) ? project.value.workspaceRoot : null;
              }
              if (workspaceRoot === null) return;
              yield* renameWorkStarterForTitle({
                threadId: input.threadId,
                workspaceRoot,
                sessionTitle: shell.title,
                workFileWriter: writer,
                workPanel: panel,
              });
              if (checked.size >= 512) checked.clear();
              checked.add(input.threadId);
            }).pipe(
              Effect.catchCause(() =>
                Effect.logWarning("Work starter rename failed. The next open will retry.", {
                  threadId: input.threadId,
                }),
              ),
              Effect.ensuring(Effect.sync(() => pending.delete(input.threadId))),
            );
          }).pipe(Effect.forkDetach, Effect.asVoid);

          return Stream.unwrap(
            trackWorkPanelConnection(connectionId).pipe(
              Effect.as(
                panel
                  .subscribeStream(input.threadId, startRename)
                  .pipe(Stream.ensuring(disconnectWorkPanelConnection(connectionId))),
              ),
            ),
          );
        },
        [WORK_WS_METHODS.workPanelBrokerConnect]: (input, metadata) => {
          if (Option.isNone(workPanelBroker)) {
            return Stream.fail(
              new WorkPanelBrokerRpcError({
                code: "unavailable",
                message: "Work panel broker is unavailable.",
              }),
            );
          }
          const connectionId = workPanelConnectionId(metadata);
          return Stream.unwrap(
            trackWorkPanelConnection(connectionId).pipe(
              Effect.andThen(workPanelBroker.value.connect(connectionId, input)),
              Effect.map((stream) =>
                stream.pipe(Stream.ensuring(disconnectWorkPanelConnection(connectionId))),
              ),
            ),
          );
        },
        [WORK_WS_METHODS.workPanelBrokerUpdateOpenFiles]: (input, metadata) => {
          if (Option.isNone(workPanelBroker)) {
            return Effect.fail(
              new WorkPanelBrokerRpcError({
                code: "unavailable",
                message: "Work panel broker is unavailable.",
              }),
            );
          }
          const connectionId = workPanelConnectionId(metadata);
          return trackWorkPanelConnection(connectionId).pipe(
            Effect.andThen(
              workPanelBroker.value.updateOpenFiles(connectionId, input.threadId, input.openFiles),
            ),
          );
        },
        [WORK_WS_METHODS.workPanelBrokerRespond]: (input, metadata) => {
          if (Option.isNone(workPanelBroker)) {
            return Effect.fail(
              new WorkPanelBrokerRpcError({
                code: "unavailable",
                message: "Work panel broker is unavailable.",
              }),
            );
          }
          const connectionId = workPanelConnectionId(metadata);
          return workPanelBroker.value.respond(connectionId, input).pipe(
            Effect.mapError(
              (cause) =>
                new WorkPanelBrokerRpcError({
                  code: "not_found",
                  message: cause.message,
                }),
            ),
          );
        },
        [WORK_WS_METHODS.workFilesWrite]: (input) => {
          if (input.threadId !== undefined) {
            if (Option.isNone(workFileWriter)) {
              return Effect.fail(
                new WorkFilesWriteError({
                  cwd: input.cwd,
                  relativePath: input.relativePath,
                  failure: "operation_failed",
                  message: "Work file writer is unavailable.",
                }),
              );
            }
            return writeWorkFileViaRpc(
              Option.getOrUndefined(knownWorkspaces),
              workFileWriter.value,
              {
                ...input,
                threadId: input.threadId,
              },
              Option.getOrUndefined(workPanelService),
            );
          }
          if (
            Option.isNone(workspaceFileSystem) ||
            Option.isNone(workspacePaths) ||
            Option.isNone(knownWorkspaces) ||
            Option.isNone(workspaceEntries) ||
            Option.isNone(fileSystem) ||
            Option.isNone(pathService)
          ) {
            return Effect.fail(
              new WorkFilesWriteError({
                cwd: input.cwd,
                relativePath: input.relativePath,
                failure: "operation_failed",
                message: "Workspace filesystem is unavailable.",
              }),
            );
          }
          return writeWorkFileStandalone(input).pipe(
            Effect.provideService(
              WorkspaceFileSystem.WorkspaceFileSystem,
              workspaceFileSystem.value,
            ),
            Effect.provideService(WorkspacePaths.WorkspacePaths, workspacePaths.value),
            Effect.provideService(KnownWorkspaces.KnownWorkspaces, knownWorkspaces.value),
            Effect.provideService(WorkspaceEntries.WorkspaceEntries, workspaceEntries.value),
            Effect.provideService(FileSystem.FileSystem, fileSystem.value),
            Effect.provideService(Path.Path, pathService.value),
            Effect.mapError((cause) => mapStandaloneWorkWriteError(input, cause)),
          );
        },
        [WORK_WS_METHODS.workFilesListHistory]: (input) => {
          if (Option.isNone(workFileWriter)) {
            return Effect.fail(
              new WorkFilesHistoryError({
                code: "unavailable",
                message: "Work file writer is unavailable.",
              }),
            );
          }
          const verifyWorkspace = Option.isSome(knownWorkspaces)
            ? knownWorkspaces.value
                .assertContains(input.cwd)
                .pipe(Effect.mapError(mapWorkFileWriteErrorToHistoryError))
            : Effect.void;
          if (input.holdOnly) {
            return verifyWorkspace.pipe(
              Effect.andThen(
                Option.isSome(workPanelBroker)
                  ? workPanelBroker.value.getHeldPath(input.threadId, input.relativePath)
                  : Effect.undefined,
              ),
              Effect.map((hold) => ({
                relativePath: input.relativePath,
                entries: [],
                held: hold
                  ? { requestId: hold.requestId, reconciliationOutcome: hold.state }
                  : null,
              })),
            );
          }
          return verifyWorkspace.pipe(
            Effect.andThen(
              Effect.all([
                workFileWriter.value.listHistory({
                  threadId: input.threadId,
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                }),
                workFileWriter.value.readCurrentSha256({
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                }),
                Option.isSome(workPanelBroker)
                  ? workPanelBroker.value.listHeldPathsWithOutcomes(input.threadId, input.cwd)
                  : Effect.succeed([]),
              ]).pipe(Effect.mapError(mapWorkFileWriteErrorToHistoryError)),
            ),
            Effect.map(([entries, current, holds]) => {
              const hold = holds.find((entry) => entry.path === current.relativePath);
              return {
                relativePath: input.relativePath,
                entries,
                currentSha256: current.currentSha256,
                held:
                  hold === undefined
                    ? null
                    : {
                        requestId: hold.requestId,
                        reconciliationOutcome: hold.reconciliationOutcome,
                      },
              };
            }),
          );
        },
        [WORK_WS_METHODS.workFilesRestoreHistory]: (input) => {
          if (Option.isNone(workFileWriter)) {
            return Effect.fail(
              new WorkFilesHistoryError({
                code: "unavailable",
                message: "Work file writer is unavailable.",
              }),
            );
          }
          const verifyWorkspace = Option.isSome(knownWorkspaces)
            ? knownWorkspaces.value
                .assertContains(input.cwd)
                .pipe(Effect.mapError(mapWorkFileWriteErrorToHistoryError))
            : Effect.void;
          return verifyWorkspace.pipe(
            Effect.andThen(
              workFileWriter.value
                .restoreHistory({
                  threadId: input.threadId,
                  workspaceRoot: input.cwd,
                  relativePath: input.relativePath,
                  entryId: input.entryId,
                  baseSha256: input.baseSha256,
                  requestId: input.requestId,
                })
                .pipe(Effect.mapError(mapWorkFileWriteErrorToHistoryError)),
            ),
            Effect.map((result) =>
              result.status === "already_committed"
                ? {
                    relativePath: result.relativePath,
                    resultSha256: result.resultSha256,
                    alreadyCommitted: true,
                    currentSha256: result.currentSha256,
                  }
                : {
                    relativePath: result.relativePath,
                    resultSha256: result.resultSha256,
                    alreadyCommitted: false,
                    currentSha256: result.resultSha256,
                  },
            ),
          );
        },
        [WORK_WS_METHODS.workDesignEditGrant]: (input) =>
          mintWorkDesignEditGrant(input.src).pipe(
            Effect.orElseSucceed(() => ({ ok: false as const, refusal: "unavailable" as const })),
            Effect.flatMap((result) =>
              result.ok
                ? Effect.succeed({
                    grant: result.grant,
                    sourceSha256: result.sourceSha256,
                    contentsBase64: result.contentsBase64,
                  })
                : Effect.fail(
                    new WorkDesignEditError({
                      code: result.refusal,
                      message: "This page cannot be opened for editing.",
                    }),
                  ),
            ),
          ),
        [WORK_WS_METHODS.workEnvironmentCapabilities]: () =>
          Effect.succeed(ATUM_SERVER_CAPABILITIES),
        [WORK_WS_METHODS.workProvidersFreshness]: () =>
          Effect.map(providerRegistry.getProviders, (providers) => ({
            freshnessByInstanceId: readProviderFreshnessMap(providers),
          })),
        [WORK_WS_METHODS.workSettingsGet]: () =>
          Option.isSome(workSettingsService)
            ? workSettingsService.value.getSettings
            : Effect.succeed(DEFAULT_ATUM_WORK_SETTINGS),
        [WORK_WS_METHODS.workSettingsUpdate]: (input) =>
          Option.isSome(workSettingsService)
            ? workSettingsService.value.updateSettings(input.patch)
            : Effect.fail(
                new AtumWorkSettingsError({
                  settingsPath: "<unavailable>",
                  operation: "update",
                  message: "Atum Work settings service is unavailable.",
                }),
              ),
        [WORK_WS_METHODS.workSettingsSubscribe]: () =>
          Option.isSome(workSettingsService)
            ? workSettingsService.value.streamChanges
            : Stream.make(DEFAULT_ATUM_WORK_SETTINGS),
      });
    }),
  );
