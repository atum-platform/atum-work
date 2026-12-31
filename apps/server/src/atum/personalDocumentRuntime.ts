import { ServerSettings, TextGenerationError } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import { fromRunner } from "@t3tools/provider-core/server/textGenerationOperations";
import * as Context from "effect/Context";
import { Digest } from "effect/crypto/Digest";
import { SecureRandom } from "effect/crypto/SecureRandom";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import { ChildProcessSpawner } from "effect/process/ChildProcessSpawner";
import * as Schema from "effect/Schema";
import { Scope } from "effect/Scope";
import * as Stream from "effect/Stream";
import * as CheckpointStore from "../checkpointing/CheckpointStore.ts";
import * as Config from "../config.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import * as GitWorkflow from "../git/GitWorkflowService.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { McpSessionRegistry } from "../mcp/McpSessionRegistry.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Receipts from "../persistence/McpLaunchReceipts.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import * as ProcessRunner from "../processRunner.ts";
import { ProjectCloneTracker } from "../project/ProjectCloneTracker.ts";
import * as ProjectEnrichment from "../project/ProjectEnrichmentService.ts";
import * as ProjectFavicon from "../project/ProjectFaviconResolver.ts";
import { ProjectSetupScriptRunner } from "../project/ProjectSetupScriptRunner.ts";
import { RepositoryIdentityResolver } from "../project/RepositoryIdentityResolver.ts";
import * as ProjectFiles from "../project/T3ProjectFileLoader.ts";
import * as WorktreeSetupTracker from "../project/WorktreeSetupTracker.ts";
import * as ProviderInstanceRegistry from "../provider/ProviderInstanceRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { holdServerOwnershipLock } from "../serverOwnership.ts";
import { ServerSettingsService } from "../serverSettings.ts";
import * as Terminal from "../terminal/Manager.ts";
import { TextGeneration } from "../textGeneration/TextGeneration.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import * as VcsDriverRegistry from "../vcs/VcsDriverRegistry.ts";
import * as VcsProcess from "../vcs/VcsProcess.ts";
import * as LayoutCommandApprovals from "../workspace/LayoutCommandApprovals.ts";
import * as TaskFolders from "../workspace/TaskFolders.ts";
import * as TaskFolderStore from "../workspace/TaskFolderStore.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as Work from "./atumRuntimeLayer.ts";
import * as Db from "./atumSqlitePersistence.ts";
import { CompanyMode } from "./company/companyMode.ts";
import { documentInstance } from "./personalDocumentDriver.ts";
import {
  makePersonalDocumentHost,
  personalDocumentAuthority,
  type PersonalDocumentConnection,
} from "./personalDocumentHost.ts";
import { layerAtumInstallationGate } from "./providerInstallationGateWrapper.ts";
import { wrapProviderAdapterRegistryForAtum } from "./providerSessionManagerWrapper.ts";

// A personal worker must never mint a bearer, run setup or choose a title provider.
const refuse = Effect.fn("PersonalDocument.refuse")(() => Effect.die("personal_document_refused"));
const absent = Effect.fn("PersonalDocument.absent")(() => Effect.succeed(null));
const noop = Effect.fn("PersonalDocument.noop")(() => Effect.void);

// Keep both the adapter and the worker off the account's settings and provider catalog.
const settings = Schema.decodeSync(ServerSettings)({
  promptSuggestionsEnabled: false,
  responseStreamingMode: "turn",
  providerInstances: { [documentInstance]: { driver: "codex", enabled: true } },
});
export const layerPersonalDocumentSettings = Layer.succeed(ServerSettingsService, {
  start: Effect.void,
  ready: Effect.void,
  getSettings: Effect.succeed(settings),
  updateSettings: refuse,
  updateProviderInstance: refuse,
  updateProjectMcpServer: refuse,
  withSettingsSnapshot: Effect.fn("PersonalDocument.settings")(
    <A, E, R>(use: (settings: ServerSettings) => Effect.Effect<A, E, R>) => use(settings),
  ),
  streamChanges: Stream.empty,
  subscribeChanges: Effect.succeed(Stream.empty),
});

const isolated = Layer.mergeAll(
  ProviderRegistry.layerEmpty,
  Layer.effect(
    Terminal.TerminalManager,
    Effect.flatMap(Config.ServerConfig, (config) =>
      Terminal.makeWithOptions({ logsDir: config.terminalLogsDir, ptyAdapter: { spawn: refuse } }),
    ),
  ),
  Layer.succeed(ProjectCloneTracker, {
    start: refuse,
    cancel: refuse,
    retry: refuse,
    discard: refuse,
    get: absent,
    stream: Stream.empty,
  }),
  ProviderInstanceRegistry.layerEmpty,
  McpProviderSessions.layer,
  Layer.succeed(McpSessionRegistry, {
    issue: refuse,
    resolve: Effect.fn("PersonalDocument.noSession")(() => Effect.undefined),
    touch: noop,
    revokeThread: noop,
    revokeProviderSession: noop,
    revokeAll: Effect.void,
  }),
  Layer.succeed(ProjectSetupScriptRunner, {
    runForThread: Effect.fn("PersonalDocument.noScript")(() =>
      Effect.succeed({ status: "no-script" as const }),
    ),
  }),
  Layer.succeed(
    TextGeneration,
    fromRunner("personal-document", ({ operation }) =>
      Effect.fail(new TextGenerationError({ operation, detail: "personal_document_refused" })),
    ),
  ),
  WorktreeSetupTracker.layer,
  ProjectEnrichment.layer.pipe(
    Layer.provide(Layer.succeed(RepositoryIdentityResolver, { resolve: absent })),
    Layer.provide(ProjectFavicon.layer.pipe(Layer.provide(ProjectFiles.layer))),
  ),
  CheckpointStore.layer,
  TaskFolders.layer.pipe(
    Layer.provide(
      Layer.mergeAll(
        TaskFolderStore.layer,
        LayoutCommandApprovals.layer,
        Work.layerProjectionStore,
        Work.layerProjectStore,
      ),
    ),
  ),
).pipe(
  Layer.provideMerge(GitWorkflow.layerGitOnly),
  Layer.provideMerge(layerPersonalDocumentSettings),
  Layer.provideMerge(WorkspacePaths.layer),
  Layer.provideMerge(Layer.mergeAll(GitVcsDriver.layer, VcsDriverRegistry.layer)),
  Layer.provideMerge(Layer.merge(VcsProcess.layer, ProcessRunner.layer)),
);

// A connection owns one new private database. Existing profiles are recovery-only.
// Never attach this worker to the account service's outbox or the server's live registry.
export const layerPersonalDocumentRuntime = (
  connection: Parameters<typeof personalDocumentAuthority>[0],
) =>
  Layer.unwrap(
    Effect.gen(function* () {
      const denied = Effect.fail("personal_document_refused" as const);
      const { connectionId, authenticate, eligible } = yield* personalDocumentAuthority(connection);
      yield* authenticate;
      const config = yield* Config.ServerConfig;
      const path = yield* Path.Path;
      const fs = yield* FileSystem.FileSystem;
      const root = path.join(yield* fs.realPath(config.stateDir), "personal-document");
      const baseDir = path.join(root, connectionId);
      const paths = yield* Config.deriveServerPaths(baseDir, undefined);
      const fresh = !(yield* fs.exists(baseDir));
      let registry = Registry.layerFromAdapters([]);
      if (fresh) {
        registry = Registry.layerSingle((yield* eligible).adapter);
        yield* fs.makeDirectory(root, { recursive: true, mode: 0o700 });
        if ((yield* fs.realPath(root)) !== root) return yield* denied;
        yield* fs.makeDirectory(baseDir, { mode: 0o700 });
        yield* fs.makeDirectory(paths.stateDir, { mode: 0o700 });
      } else {
        if ((yield* fs.realPath(paths.dbPath)) !== paths.dbPath) return yield* denied;
        const database = yield* fs.stat(paths.dbPath);
        if (database.type !== "File" || Option.getOrNull(database.nlink) !== 1n)
          return yield* denied;
      }
      yield* holdServerOwnershipLock(paths.serverRuntimeStatePath);
      const execution = Work.layerPersonalDocumentExecution.pipe(
        Layer.provide(
          wrapProviderAdapterRegistryForAtum(registry).pipe(
            Layer.provide(layerAtumInstallationGate),
          ),
        ),
        Layer.provide(isolated),
      );
      const worker = fresh
        ? Layer.effectDiscard(Effect.forkScoped(EffectWorker.runDaemon)).pipe(
            Layer.provide(execution),
          )
        : Layer.empty;
      return Layer.mergeAll(registry, execution, Receipts.layer, worker).pipe(
        Layer.provide(Db.layerFromPath(paths.dbPath)),
        Layer.provide(Config.layer({ ...config, ...paths, baseDir, cwd: baseDir })),
        // Even inside a running service, never reuse memoized stores or workers.
        Layer.fresh,
      );
    }),
  );

/** Bundle-only. Keep the connection scope open until the owner disconnects or revokes. */
export const openPersonalDocumentRuntime = Effect.fn("PersonalDocument.openRuntime")(function* (
  connection: PersonalDocumentConnection,
) {
  // Keep optional live services (analytics, artifact retitling, MCP configuration)
  // and the enclosing server's memoized stores out of this worker.
  const build = Layer.build(layerPersonalDocumentRuntime(connection));
  const graph = yield* Effect.updateContext(
    build,
    (context: Context.Context<Effect.Services<typeof build>>) =>
      Context.pick(
        Scope,
        Config.ServerConfig,
        ServerEnvironment,
        McpInvocationContext,
        ManagedPolicy,
        CompanyMode,
        FileSystem.FileSystem,
        Path.Path,
        ChildProcessSpawner,
        SecureRandom,
        Digest,
      )(context),
  );
  const host = yield* makePersonalDocumentHost(connection).pipe(Effect.provide(graph));
  const threads = yield* ThreadManagementService.pipe(Effect.provide(graph));
  const waitForTerminal = Effect.fn("PersonalDocument.wait")(function* (id: string) {
    const { threadId, runId } = yield* host.lookup(id);
    const { thread } = yield* threads.getThreadProjection(threadId);
    const result = yield* threads.waitForThread({
      threadId,
      runId,
      projectId: thread.projectId,
      timeoutMs: 10000,
    });
    if (result.timedOut || result.run?.id !== runId)
      return yield* Effect.fail("original_run_unsettled");
    return yield* host.lookup(id);
  });
  return { ...host, waitForTerminal };
});
