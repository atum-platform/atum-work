import { workToolName } from "@t3tools/shared/workToolNames";
import {
  bindNativeThread,
  learningOwnerKey,
  forwardGrantsFile,
  ForwardAdmissionError,
  nativeThreadGrant,
  type ForwardGrant,
} from "../atum/forwardAdmission.ts";
import {
  CommandId,
  type EnvironmentId,
  GitRefName,
  linkOriginIsFenced,
  MessageId,
  type ModelSelection,
  ThreadId,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  ProjectId,
  type TaskFolderError,
  type Project as ProjectRecord,
  type RunId,
  type ServerProvider,
  T3_PROJECT_FILE_NAME,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import type { Tool } from "effect/ai";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Hex from "effect/encoding/Hex";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import { OrchestratorRuntimeModeAboveCeilingError } from "../../../orchestration-v2/Orchestrator.ts";
import { outputRequestProblem } from "../../../orchestration-v2/runOutput.ts";
import { unattendedProviderRefusal } from "../../../orchestration-v2/RuntimePolicy.ts";
import { runOutcome } from "../../../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadImportService from "../../../orchestration-v2/ThreadImportService.ts";
import * as ThreadLaunch from "../../../orchestration-v2/ThreadLaunchService.ts";
import * as HandoffImport from "../../../peer/handoff/HandoffImport.ts";
import { resolveTarget } from "../../../pullRequest/pullRequestTarget.ts";
import * as ThreadMessageIntake from "../../../orchestration-v2/ThreadMessageIntake.ts";
import * as Claims from "../../../orchestration-v2/AttachmentClaims.ts";
import * as Project from "../../../project/ProjectService.ts";
import * as ProjectCloneTracker from "../../../project/ProjectCloneTracker.ts";
import { mutateProjectWithClone } from "../../../project/ProjectMutation.ts";
import * as ManagedProjectFolders from "../../../project/ManagedProjectFolders.ts";
import * as Repositories from "../../../sourceControl/SourceControlRepositoryService.ts";
import * as GitVcsDriver from "../../../vcs/GitVcsDriver.ts";
import * as ServerSettings from "../../../serverSettings.ts";
import * as ProviderRegistry from "../../../provider/ProviderRegistry.ts";
import * as McpLaunchReceipts from "../../../persistence/McpLaunchReceipts.ts";
import * as DateTime from "effect/DateTime";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import {
  resolveProjectFileBackedSetting,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import { resolveProjectScripts } from "@t3tools/shared/projectScripts";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import {
  providerOptionDescriptors,
  refuseAgentModePick,
  resolveRuntimeMode,
} from "../../delegatedTaskModes.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import * as ThreadMcpServers from "../../ThreadMcpServers.ts";
import * as OrchestrationMcp from "../../OrchestratorMcpService.ts";
import { firstLineTitle } from "../../firstLineTitle.ts";
import * as PeerForwarding from "../../../peer/PeerForwarding.ts";
import * as SpawnGroup from "../../spawnGroup.ts";
import {
  launchCommandId,
  loadCaller,
  newCommandId,
  readCaller,
  resolveProjectId,
  unavailable,
} from "../../threadAccess.ts";
import { ThreadToolkit } from "../thread/tools.ts";
import { ProjectToolkit } from "./tools.ts";

const isAboveCeilingError = Schema.is(OrchestratorRuntimeModeAboveCeilingError);

function projectFailure(error: Project.ProjectServiceError) {
  if (error._tag === "ProjectOperationError") return unavailable();
  const message =
    error._tag === "ProjectInvalidError"
      ? error.detail
      : error._tag === "ProjectNotFoundError"
        ? "The project was not found."
        : error._tag === "ProjectConflictError"
          ? "The workspace is already registered to a project."
          : "The project is not empty; force=true is required to delete it.";
  return new OrchestratorMcpFailure({ code: "invalid_request", message });
}

function worktreeCheckHint(
  error:
    | ThreadLaunch.ThreadLaunchBaseRefError
    | ThreadLaunch.ThreadLaunchBranchExistsError
    | ThreadLaunch.ThreadLaunchBranchConflictError
    | ThreadLaunch.ThreadLaunchNotRepositoryError
    | ThreadLaunch.ThreadLaunchRepositoryUnusableError
    | TaskFolderError,
  strategy: { readonly startFromOrigin?: boolean | undefined },
) {
  if (error._tag === "TaskFolderError")
    return "Pass `repositories` paths from the project's tracked Git folders.";
  if (error._tag === "ThreadLaunchRepositoryUnusableError")
    return `Fix the repository's Git configuration, or use workspaceStrategy: {type: "root"}.`;
  if (error._tag === "ThreadLaunchNotRepositoryError")
    return `Use workspaceStrategy: {type: "root"}, or pass the projectId of a Git repository.`;
  if (error._tag === "ThreadLaunchBranchExistsError")
    return "Pass a branch name that does not exist yet, or omit branch to get a generated name.";
  if (error._tag === "ThreadLaunchBranchConflictError") {
    const sibling = error.branch.replaceAll("/", "-");
    return `Use a name that does not nest under or contain an existing branch${
      sibling === error.branch ? "" : `, such as "${sibling}"`
    }.`;
  }
  return `Pass a branch, tag, or commit that exists there${
    strategy.startFromOrigin === true
      ? "; no remote of the project has it either."
      : ", or set startFromOrigin:true if it exists only on a remote."
  }`;
}

/**
 * Require project worktrees so launches cannot target arbitrary host directories. Returns the
 * path Git registered, so the thread stays bound to that worktree.
 */
const projectWorktreePath = Effect.fn("mcp.assertProjectWorktree")(function* (
  workspaceRoot: string,
  worktreePath: string,
) {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const fileSystem = yield* FileSystem.FileSystem;
  const real = (path: string) => fileSystem.realPath(path).pipe(Effect.orElseSucceed(() => null));
  const registered = yield* git
    .listWorktreePaths(workspaceRoot)
    .pipe(Effect.orElseSucceed((): ReadonlyArray<string> => []));
  const requested = yield* real(worktreePath);
  for (const candidate of registered) {
    if (requested !== null && (yield* real(candidate)) === requested) return candidate;
  }
  return yield* new OrchestratorMcpFailure({
    code: "invalid_request",
    message:
      "worktreePath must be one of the project's git worktrees. t3_worktree_list shows them.",
  });
});

/** The composer falls back to the project's t3.json when no setting picks the mode. */
const projectFileThreadEnvMode = Effect.fn("mcp.projectFileThreadEnvMode")(function* (
  workspaceRoot: string,
) {
  const fileSystem = yield* FileSystem.FileSystem;
  const contents = yield* fileSystem
    .readFileString(`${workspaceRoot}/${T3_PROJECT_FILE_NAME}`)
    .pipe(Effect.orElseSucceed(() => null));
  return resolveProjectFileBackedSetting(
    "defaultThreadEnvMode",
    null,
    contents === null ? null : parseT3ProjectFile(contents),
  ).value;
});

// Anchored to the fatal line: other diagnostics, such as a dubious-ownership refusal, quote the path.
const NON_REPOSITORY_FATAL =
  /^fatal: (?:not a git repository|gitfile does not point to a valid repository)/im;

/** Branches from the checkout's current branch, as the composer does; a checkout with no commit or a detached HEAD stays shared. */
const defaultWorktreeStrategy = Effect.fn("mcp.defaultWorktreeStrategy")(function* (
  workspaceRoot: string,
): Effect.fn.Return<
  OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined,
  OrchestratorMcpFailure,
  GitVcsDriver.GitVcsDriver
> {
  const git = yield* GitVcsDriver.GitVcsDriver;
  const unreadable = new OrchestratorMcpFailure({
    code: "orchestration_error",
    message:
      "Could not read the project's current branch for the new worktree. No thread was created. Retry, or pass workspaceStrategy.",
  });
  const commit = yield* git
    .execute({
      operation: "mcp.defaultWorktreeStrategy",
      cwd: workspaceRoot,
      // Not peeled: a branch whose tip object is missing still resolves, so only an unborn HEAD exits 1.
      args: ["rev-parse", "--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  // Only Git saying "no commit yet" (exit 1) or "not a repository" keeps the launch shared.
  if (commit?.exitCode === 1 || (commit !== null && NON_REPOSITORY_FATAL.test(commit.stderr)))
    return undefined;
  if (commit?.exitCode !== 0) return yield* unreadable;
  // symbolic-ref skips the index, so a held index lock cannot drop the launch into the shared checkout.
  const head = yield* git
    .execute({
      operation: "mcp.defaultWorktreeStrategy",
      cwd: workspaceRoot,
      args: ["symbolic-ref", "--quiet", "--short", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (head?.exitCode === 1) return undefined;
  const branch = head?.exitCode === 0 ? head.stdout.trim() : "";
  if (branch.length === 0) return yield* unreadable;
  return { type: "worktree" as const, baseRef: branch };
});

/** Collision-free principal scope for launch idempotency (never shared environmentId or display label). */
const launchPrincipalScope = (
  scope: McpInvocationContext.McpInvocationScope,
  learningConsent: ForwardGrant | undefined,
): string => {
  if (learningConsent !== undefined) return `learning:${learningOwnerKey(learningConsent)}`;
  if (scope.thread !== undefined) return `thread:${scope.thread.threadId}`;
  if (scope.client?.nativeConsent !== undefined) {
    const { audience, clientId, binding } = scope.client.nativeConsent;
    return `native:${JSON.stringify([audience, binding.owner, binding.agent, binding.generation, binding.mac, clientId])}`;
  }
  if (scope.client !== undefined) return `client:${scope.client.sessionId}`;
  return scope.requestNamespace;
};

function canonicalizeJsonValue(value: unknown): unknown {
  if (value === null || typeof value !== "object") return value;
  if (Array.isArray(value)) return value.map(canonicalizeJsonValue);
  const record = value as Record<string, unknown>;
  const sorted: Record<string, unknown> = {};
  for (const key of Object.keys(record).toSorted()) {
    const entry = record[key];
    if (entry !== undefined) {
      sorted[key] = canonicalizeJsonValue(entry);
    }
  }
  return sorted;
}

const computeLaunchFingerprint = Effect.fn("mcp.computeLaunchFingerprint")(function* (
  payload: unknown,
) {
  const crypto = yield* Digest.Digest;
  // oxlint-disable-next-line effecttsgo/global-json-in-effect -- canonical JSON digest for launch idempotency.
  const bytes = new TextEncoder().encode(JSON.stringify(canonicalizeJsonValue(payload)));
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return Hex.encode(digest);
});

const access = Effect.gen(function* () {
  yield* readCaller();
  return yield* Project.ProjectService;
});

/** Settings, not the project record, hold the default model and actions that new threads use. */
const withSavedProjectSettings = Effect.gen(function* () {
  const settings = yield* ServerSettings.ServerSettingsService.pipe(
    Effect.flatMap((service) => service.getSettings),
    Effect.mapError(unavailable),
  );
  return (project: ProjectRecord) => {
    const resolved = resolveProjectSettings(settings, project.id, project);
    return {
      ...project,
      defaultModelSelection:
        resolved.sources.defaultModelSelection === "project"
          ? resolved.settings.defaultModelSelection
          : null,
      scripts: resolveProjectScripts(settings, project),
      autoPull: resolved.settings.defaultAutoPull,
    };
  };
});

// The project is already committed, so a failed Settings read must not report the create as failed.
const withSavedProjectSettingsAfterCreate = withSavedProjectSettings.pipe(
  Effect.orElseSucceed(() => (project: ProjectRecord) => project),
);

const NOTICE_WAIT_MS = 24 * 60 * 60 * 1000;

/**
 * For `notifyOnCompletion`: queues one message to the caller once the launch's first run and the
 * work it delegated end. Best effort and detached from the tool call: a restart, a lost link or
 * any error drops it. Stable ids make a launch retry's second notice a replay.
 */
const notifyWhenLaunchEnds = Effect.fn("mcp.notifyWhenLaunchEnds")(
  function* (
    launched: {
      readonly callerId: ThreadId;
      readonly threadId: ThreadId;
      readonly projectId: ProjectId;
      readonly runId: RunId;
      readonly link: string | undefined;
    },
    environmentId?: EnvironmentId,
  ) {
    const { scope, threads } = yield* loadCaller();
    const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
    const wait = { threadId: launched.threadId, runId: launched.runId };
    const status =
      environmentId === undefined
        ? yield* threads
            .waitForThread({
              ...wait,
              projectId: launched.projectId,
              timeoutMs: NOTICE_WAIT_MS,
              untilDelegatedWorkSettled: true,
            })
            .pipe(
              Effect.map((result) => {
                const run = result.timedOut ? undefined : (result.resultRun ?? result.run);
                return run == null ? undefined : runOutcome(run);
              }),
            )
        : Option.isNone(forwarding)
          ? undefined
          : yield* forwarding.value
              .waitForThread(scope, environmentId, {
                ...wait,
                timeoutMs: 45_000,
                untilDelegatedWorkSettled: true,
              })
              .pipe(
                Effect.repeat({
                  while: (result) => result.timedOut,
                  schedule: Schedule.spaced("1 second"),
                }),
                Effect.timeoutOption(NOTICE_WAIT_MS),
                Effect.map(
                  Option.match({
                    onNone: () => undefined,
                    onSome: (result) => result.resultRun?.status ?? result.status,
                  }),
                ),
              );
    // An archived or deleted caller is not woken; loadCaller refuses a deleted one.
    const { caller } = yield* loadCaller();
    if (status === undefined || caller === undefined || caller.archivedAt !== null) return;
    const key = `${environmentId ?? "here"}:${launched.threadId}:${launched.runId}`;
    const readTool = scope.thread?.workPresentation
      ? workToolName("t3_thread_read")
      : "t3_thread_read";
    const where = environmentId === undefined ? "" : ` environmentId ${environmentId}`;
    yield* threads.dispatch({
      type: "message.dispatch",
      commandId: CommandId.make(`server:launch-notice:${key}`),
      threadId: launched.callerId,
      messageId: MessageId.make(`message:launch-notice:${key}`),
      text: `The thread you launched, ${launched.link ?? launched.threadId}, ended: ${status}. Read it with ${readTool} threadId ${launched.threadId}${where}.`,
      notification: {
        source: { kind: "system" },
        outcome:
          status === "completed" || status === "failed"
            ? status
            : status === "cancelled" || status === "interrupted"
              ? "cancelled"
              : "unknown",
        summary: `Launched thread ${status}`,
      },
      attachments: [],
      dispatchMode: { type: "queue_after_active" },
      createdBy: "agent",
      creationSource: "server",
    });
  },
  (effect) => effect.pipe(Effect.ignoreCause({ log: true }), Effect.forkDetach, Effect.asVoid),
);

const launchesThread = McpToolAccess.startsThreads(
  (input: Tool.Parameters<typeof ProjectToolkit.tools.t3_thread_launch>) => input,
  (input, { runtimeMode, interactionMode, linkOrigin }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const consent = scope.client?.nativeConsent;
      const key = input.clientRequestId;
      const learningSession =
        /^work-learning-v1:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12}):[0-9a-f]{64}$/.exec(
          key ?? "",
        )?.[1];
      const isLearning = key?.startsWith("work-learning-v1:") === true;
      const learningConsent = isLearning && consent?.audience === "owner_dm" ? consent : undefined;
      if (
        isLearning &&
        (!learningConsent ||
          scope.thread ||
          !learningSession ||
          !input.scratch ||
          input.hidden ||
          !input.mcpServers?.length)
      )
        return yield* new OrchestratorMcpFailure({
          code: "thread_mcp_attachment_denied",
          message:
            "Assistant learning requires a visible Scratch launch with native owner consent.",
        });
      const context = yield* readCaller();
      const { caller } = context;
      const launchReceipts = Option.getOrUndefined(
        yield* Effect.serviceOption(McpLaunchReceipts.McpLaunchReceipts),
      );
      if (input.cloudBrowserRelay && (input.scratch !== true || input.hidden !== true))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Cloud browser relay requires a hidden scratch thread.",
        });
      if (input.reviewPullRequest !== undefined && !scope.capabilities.has("pull-requests")) {
        return yield* new OrchestratorMcpFailure({
          code: "capability_denied",
          message: "A review thread requires pull request access.",
        });
      }
      const reviewPullRequest =
        input.reviewPullRequest === undefined
          ? undefined
          : yield* resolveTarget({ url: input.reviewPullRequest }, undefined).pipe(
              Effect.tapError((cause) =>
                Effect.logDebug("Invalid review pull request URL", { cause }),
              ),
              Effect.mapError(
                () =>
                  new OrchestratorMcpFailure({
                    code: "invalid_request",
                    message: "Pass a recognized pull request URL in reviewPullRequest.",
                  }),
              ),
            );
      const attachments = input.attachments ?? [];
      if (
        input.unattended &&
        (!forwardGrantsFile || scope.client?.nativeConsent?.audience !== "owner_schedule")
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Unattended launch requires a trusted scheduled forward grant.",
        });
      if (
        input.unattendedAgentTools &&
        (!input.unattended ||
          input.mcpServers?.length !== 1 ||
          input.mcpServers[0]?.name !== ThreadMcpServers.ATUM_AGENT_TOOLS_NAME)
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Scheduled agent tools require a hidden unattended scratch launch with the Atum agent attachment.",
        });
      if (
        input.unattended &&
        (input.scratch !== true ||
          input.hidden !== true ||
          !input.modelSelection ||
          !input.message?.trim() ||
          input.message.trimStart().startsWith("/") ||
          attachments.length > 0 ||
          input.generateTitle ||
          input.outputSchema !== undefined ||
          input.cloudBrowserRelay ||
          (input.mcpServers !== undefined && !input.unattendedAgentTools))
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "Unattended launch requires a hidden scratch thread, a model and a plain-text first message. Only the scheduled Atum agent attachment may be supplied.",
        });
      if (input.generateTitle === true && !input.message?.trim() && attachments.length === 0)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "Title generation requires a message or attachments. No thread was created.",
        });
      const schemaProblem =
        input.outputSchema === undefined
          ? null
          : outputRequestProblem(input.outputSchema, {
              text: input.message ?? "",
              attachments: input.attachments,
            });
      if (schemaProblem !== null || (input.outputSchema !== undefined && !input.message?.trim()))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: schemaProblem ?? "outputSchema needs a message that asks for the result.",
        });
      if (attachments.some((attachment) => !Claims.attachmentIsPendingUpload(attachment)))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A new thread accepts only pending attachment uploads.",
        });
      if (
        input.scratch === true &&
        (input.projectId !== undefined || input.workspaceStrategy !== undefined)
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            "scratch:true picks its own project and folder; omit projectId and workspaceStrategy.",
        });
      const projectId =
        input.scratch === true
          ? (yield* ManagedProjectFolders.ManagedProjectFolders.pipe(
              Effect.flatMap((folders) => folders.ensureScratchProject),
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  }),
              ),
            )).projectId
          : yield* resolveProjectId(context, input.projectId);
      const useReceiptStore = key !== undefined && launchReceipts !== undefined && !isLearning;
      const receiptPrincipalScope = useReceiptStore
        ? launchPrincipalScope(scope, learningConsent)
        : undefined;
      let commandId: CommandId;
      let threadId: ThreadId;
      let messageId: MessageId;
      let storedReceipt: McpLaunchReceipts.McpLaunchReceipt | undefined;
      let claimedReceipt:
        | {
            readonly principalScope: string;
            readonly clientRequestId: string;
            readonly commandId: CommandId;
          }
        | undefined;
      if (useReceiptStore && receiptPrincipalScope !== undefined) {
        const requestFingerprint = yield* computeLaunchFingerprint({
          projectId,
          scratch: input.scratch === true,
          hidden: input.hidden === true,
          unattended: input.unattended === true,
          unattendedAgentTools: input.unattendedAgentTools === true,
          cloudBrowserRelay: input.cloudBrowserRelay === true,
          title: input.title,
          message: input.message ?? null,
          attachments: attachments.map((attachment) => ({
            id: attachment.id,
            name: attachment.name,
            mimeType: attachment.mimeType,
            sizeBytes: attachment.sizeBytes,
          })),
          modelSelection: input.modelSelection ?? null,
          workspaceStrategy: input.workspaceStrategy ?? null,
          runtimeMode,
          interactionMode,
          generateTitle: input.generateTitle === true,
          outputSchema: input.outputSchema ?? null,
          mcpServers: input.mcpServers ?? null,
          delegatedFrom: input.delegatedFrom ?? null,
          workflowRun: input.workflowRun ?? null,
          linkOriginSessionId: linkOrigin?.sessionId ?? null,
        });
        const nowMs = yield* Clock.currentTimeMillis;
        // Use a fresh random command/thread id on new claims so an expired receipt never replays via deterministic ID collision.
        const candidateCommandId = yield* newCommandId();
        const candidateThreadId = ThreadId.make(candidateCommandId);
        const candidateMessageId = MessageId.make(candidateCommandId);
        const claim = yield* launchReceipts
          .claim({
            principalScope: receiptPrincipalScope,
            clientRequestId: key,
            requestFingerprint,
            commandId: candidateCommandId,
            threadId: candidateThreadId,
            messageId: candidateMessageId,
            projectId,
            nowMs,
          })
          .pipe(Effect.mapError(unavailable));
        if (!claim.claimed) {
          if (
            claim.receipt.principalScope !== receiptPrincipalScope ||
            claim.receipt.requestFingerprint !== requestFingerprint
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "clientRequestId was already used with different launch parameters.",
            });
          }
          storedReceipt = claim.receipt;
          commandId = claim.receipt.commandId;
          threadId = claim.receipt.threadId;
          messageId = claim.receipt.messageId;
        } else {
          commandId = candidateCommandId;
          threadId = candidateThreadId;
          messageId = candidateMessageId;
          claimedReceipt = {
            principalScope: receiptPrincipalScope,
            clientRequestId: key,
            commandId,
          };
        }
      } else {
        // Native learning launch keys survive OAuth renewal via their owner key; non-SQLite harnesses keep requestNamespace.
        const namespace = learningConsent
          ? learningOwnerKey(learningConsent)
          : scope.requestNamespace;
        commandId =
          key === undefined ? yield* newCommandId() : yield* launchCommandId(namespace, key);
        threadId = ThreadId.make(
          learningConsent
            ? "work-learning-" + learningConsent.binding.agent + "-" + learningSession
            : commandId,
        );
        messageId = MessageId.make(commandId);
      }
      // A retry of an accepted launch replays it: it keeps the model it started
      // with and skips the checks only a new launch needs, which the project
      // may no longer pass, such as a base branch deleted since.
      const launched =
        input.clientRequestId === undefined || claimedReceipt !== undefined
          ? null
          : yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      const launchedModel =
        launched === null || launched.deletedAt !== null ? undefined : launched.modelSelection;
      const replaying = launchedModel !== undefined;
      if (launched !== null && replaying && !ThreadLaunch.unattendedLaunchMatches(launched, input))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The request ID must reuse the original unattended setting and model selection.",
        });
      if (isLearning && replaying) {
        const existing = yield* context.threads
          .getThreadRecords(threadId, ["runs"])
          .pipe(Effect.mapError(unavailable));
        if (!existing.runs.some((run) => run.userMessageId === messageId))
          return yield* new OrchestratorMcpFailure({
            code: "thread_mcp_attachment_denied",
            message: "The launch key does not match this Work thread.",
          });
      } else if (isLearning && input.message === undefined) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_not_found",
          message: "The assistant launch has not been accepted.",
        });
      }
      if (replaying && launched?.cloudBrowserRelay !== input.cloudBrowserRelay)
        return yield* ThreadMcpServers.cloudBrowserRelayRequired();
      if (launched !== null && replaying && launched.projectId !== projectId)
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A launch retry must use the original project.",
        });
      if (
        launched !== null &&
        replaying &&
        launched.linkOrigin?.sessionId !== linkOrigin?.sessionId
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A launch retry must use the original link origin.",
        });
      if (storedReceipt !== undefined && launched !== null && replaying && !isLearning) {
        if (forwardGrantsFile && scope.client?.nativeConsent) {
          const grant = scope.client.nativeConsent;
          const persistedGrant = yield* Effect.tryPromise({
            try: () => nativeThreadGrant(forwardGrantsFile!, threadId),
            catch: () =>
              new ForwardAdmissionError({ message: "Native thread binding unavailable" }),
          }).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Native thread binding check failed.", { cause }),
            ),
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "thread_mcp_attachment_denied",
                  message: "Native thread binding is missing or changed.",
                }),
            ),
          );
          if (
            persistedGrant === undefined ||
            persistedGrant.audience !== grant.audience ||
            persistedGrant.clientId !== grant.clientId ||
            persistedGrant.binding.owner !== grant.binding.owner ||
            persistedGrant.binding.agent !== grant.binding.agent ||
            persistedGrant.binding.generation !== grant.binding.generation ||
            persistedGrant.binding.mac !== grant.binding.mac ||
            grant.binding.consent_revision < persistedGrant.binding.consent_revision
          ) {
            return yield* new OrchestratorMcpFailure({
              code: "thread_mcp_attachment_denied",
              message: "Native thread binding is missing or changed.",
            });
          }
        }
        return yield* ThreadMcpServers.aroundDispatch(
          {
            scope,
            commandId,
            threadId,
            launch: true,
            servers: input.mcpServers,
            unattendedAgentTools: input.unattendedAgentTools,
            cloudBrowserRelay: input.cloudBrowserRelay,
          },
          Effect.gen(function* () {
            const existingRecords = yield* context.threads
              .getThreadRecords(threadId, ["runs"])
              .pipe(Effect.mapError(unavailable));
            const existingRun =
              (storedReceipt.runId !== null
                ? existingRecords.runs.find((candidate) => candidate.id === storedReceipt.runId)
                : undefined) ??
              existingRecords.runs.find((candidate) => candidate.userMessageId === messageId);
            if (
              storedReceipt.runId === null &&
              existingRun !== undefined &&
              launchReceipts !== undefined
            ) {
              yield* launchReceipts
                .recordRun({
                  principalScope: storedReceipt.principalScope,
                  clientRequestId: storedReceipt.clientRequestId,
                  commandId: storedReceipt.commandId,
                  runId: existingRun.id,
                })
                .pipe(Effect.ignore);
            }
            return {
              threadId: launched.id,
              link: McpInvocationContext.threadLinkFor(scope, launched.id, launched.title),
              projectId: launched.projectId,
              modelSelection: launched.modelSelection,
              runId: existingRun?.id ?? storedReceipt.runId,
              status: existingRun?.status ?? null,
            };
          }),
        );
      }
      let launchCommitted = false;
      return yield* Effect.gen(function* () {
        const project =
          replaying && input.workspaceStrategy?.type !== "existing_worktree"
            ? undefined
            : yield* Project.ProjectService.pipe(
                Effect.flatMap((projects) => projects.getById(projectId)),
                Effect.mapError(unavailable),
                Effect.flatMap(
                  Option.match({
                    onNone: () =>
                      Effect.fail(
                        new OrchestratorMcpFailure({
                          code: "invalid_request",
                          message: "The project was not found.",
                        }),
                      ),
                    onSome: Effect.succeed,
                  }),
                ),
              );
        let workspaceStrategy: OrchestrationV2ThreadLaunchWorkspaceStrategy | undefined;
        if (project !== undefined && input.workspaceStrategy?.type === "existing_worktree") {
          workspaceStrategy = {
            ...input.workspaceStrategy,
            worktreePath: yield* projectWorktreePath(
              project.workspaceRoot,
              input.workspaceStrategy.worktreePath,
            ),
          };
        } else if (input.workspaceStrategy?.type === "worktree") {
          if (input.workspaceStrategy.baseRef !== undefined) {
            workspaceStrategy = {
              ...input.workspaceStrategy,
              baseRef: input.workspaceStrategy.baseRef,
            };
          } else if (replaying) {
            workspaceStrategy = {
              ...input.workspaceStrategy,
              baseRef: GitRefName.make("HEAD"),
            };
          } else if (project !== undefined) {
            const git = yield* GitVcsDriver.GitVcsDriver;
            const remoteDefault = yield* git.resolvePrimaryRemoteName(project.workspaceRoot).pipe(
              Effect.flatMap((remoteName) =>
                git
                  .resolveDefaultBranchName(project.workspaceRoot, remoteName)
                  .pipe(
                    Effect.map((branch) =>
                      branch === null ? null : GitRefName.make(`${remoteName}/${branch}`),
                    ),
                  ),
              ),
              Effect.orElseSucceed(() => null),
            );
            let baseRef: typeof GitRefName.Type;
            if (remoteDefault !== null) {
              baseRef = remoteDefault;
            } else {
              const fallback = yield* defaultWorktreeStrategy(project.workspaceRoot);
              baseRef = fallback?.type === "worktree" ? fallback.baseRef : GitRefName.make("HEAD");
            }
            workspaceStrategy = {
              ...input.workspaceStrategy,
              baseRef,
            };
          }
        } else {
          workspaceStrategy = input.workspaceStrategy;
        }
        let validatedModelSelection = input.modelSelection;
        if (!replaying && input.modelSelection !== undefined) {
          const requestedSelection = input.modelSelection;
          const { instanceId, model } = requestedSelection;
          const registry = yield* ProviderRegistry.ProviderRegistry;
          const providers = yield* registry.getProviders;
          if (input.unattended) {
            const targetProvider = providers.find((provider) => provider.instanceId === instanceId);
            const refusal = unattendedProviderRefusal(
              targetProvider?.driver,
              targetProvider?.version,
            );
            if (refusal !== undefined)
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: refusal,
              });
          }
          // The thread runs in this folder, whose own provider config can add models.
          const cwd =
            workspaceStrategy?.type === "existing_worktree"
              ? workspaceStrategy.worktreePath
              : project?.workspaceRoot;
          const validateSelection = Effect.fn("mcp.validateLaunchModelSelection")(function* (
            currentProviders: ReadonlyArray<ServerProvider>,
          ): Effect.fn.Return<ModelSelection, OrchestratorMcpFailure> {
            const provider = OrchestrationMcp.withWorkspaceModels(currentProviders, cwd).find(
              (candidate) => candidate.instanceId === instanceId,
            );
            // Checked with the same provider snapshot that validates the options below.
            yield* refuseAgentModePick({
              callerRuntimeMode: context.limits.runtimeMode,
              picked: requestedSelection.options,
              descriptors: providerOptionDescriptors(provider),
              held:
                caller?.modelSelection.instanceId === instanceId
                  ? caller.modelSelection.options
                  : undefined,
            });
            const optionCatalogModel =
              provider === undefined
                ? undefined
                : OrchestrationMcp.modelCatalogSwitchedByOptions(
                    provider,
                    model,
                    requestedSelection.options,
                  );
            if (optionCatalogModel === undefined) {
              yield* OrchestrationMcp.requireExplicitSelection(
                provider,
                requestedSelection,
                consent !== undefined || input.hidden === true,
              );
            }
            if (provider === undefined) return requestedSelection;
            const options = yield* OrchestrationMcp.validateModelOptions(
              provider,
              model,
              requestedSelection.options,
              optionCatalogModel,
            );
            return options === undefined || options === requestedSelection.options
              ? requestedSelection
              : { ...requestedSelection, options };
          });
          const checked = validateSelection(providers);
          validatedModelSelection = yield* cwd === undefined
            ? checked
            : checked.pipe(
                Effect.catchIf(
                  (error) => error.code === "model_unavailable",
                  () =>
                    Project.ProjectService.pipe(
                      Effect.flatMap((projects) => projects.workspaceScanDirectory(cwd)),
                      Effect.flatMap((scanCwd) =>
                        registry.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd }),
                      ),
                      Effect.flatMap(validateSelection),
                    ),
                ),
              );
        }
        const projectSettings =
          replaying || project === undefined
            ? undefined
            : yield* ServerSettings.ServerSettingsService.pipe(
                Effect.flatMap((settings) => settings.getSettings),
                Effect.mapError(unavailable),
                Effect.map(
                  (settings) => resolveProjectSettings(settings, projectId, project).settings,
                ),
              );
        // An outside caller that names no workspace follows the new-threads-in-a-worktree
        // default, as the composer does.
        const requestedStrategy =
          workspaceStrategy === undefined &&
          caller === undefined &&
          project !== undefined &&
          projectSettings !== undefined &&
          (projectSettings.defaultThreadEnvMode ??
            (yield* projectFileThreadEnvMode(project.workspaceRoot))) === "worktree"
            ? yield* defaultWorktreeStrategy(project.workspaceRoot)
            : workspaceStrategy;
        // An omitted startFromOrigin follows the new-worktree setting, as the composer and
        // t3_worktree_handoff do. Otherwise a stale local branch silently becomes the base.
        const strategy =
          projectSettings !== undefined &&
          requestedStrategy?.type === "worktree" &&
          requestedStrategy.startFromOrigin === undefined
            ? {
                ...requestedStrategy,
                startFromOrigin: projectSettings.newWorktreesStartFromOrigin,
              }
            : requestedStrategy;
        // Reject unresolved base refs and blocked branch names before accepting a launch; worktree provisioning happens later.
        if (!replaying && strategy?.type === "worktree")
          yield* ThreadLaunch.ThreadLaunchService.pipe(
            Effect.flatMap((launches) =>
              launches.checkWorktreeBase({ projectId, workspaceStrategy: strategy }),
            ),
            Effect.mapError(
              (error) =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: `${error.message} No thread was created. ${worktreeCheckHint(error, strategy)}`,
                }),
            ),
          );
        // A caller outside a thread has nothing to inherit, so it starts with the
        // project's effective defaults, as the composer does. Its mode stays
        // within the ceiling it was approved with.
        const projectDefaults = caller === undefined ? projectSettings : undefined;
        const modelSelection =
          validatedModelSelection ??
          launchedModel ??
          caller?.modelSelection ??
          (projectDefaults
            ? resolveNewThreadModelSelection({
                defaultSelection: projectDefaults.defaultModelSelection,
                fallbackSelection: projectDefaults.fallbackModelSelection,
                providers: yield* ProviderRegistry.ProviderRegistry.pipe(
                  Effect.flatMap((registry) => registry.getProviders),
                ),
                settings: projectDefaults,
                projectId,
                now: DateTime.toEpochMillis(yield* DateTime.now),
              }).selection
            : null) ??
          undefined;
        if (modelSelection === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Pass modelSelection: the project has no default model. orchestrator_capabilities lists providers and models.",
          });
        let startedRuntimeMode =
          projectDefaults !== undefined && input.runtimeMode === undefined
            ? yield* resolveRuntimeMode(runtimeMode, projectDefaults.defaultRuntimeMode).pipe(
                Effect.orElseSucceed(() => runtimeMode),
              )
            : runtimeMode;
        if (!replaying) {
          const providers = yield* (yield* ProviderRegistry.ProviderRegistry).getProviders;
          startedRuntimeMode = yield* resolveRuntimeMode(startedRuntimeMode, input.runtimeMode, {
            modelSelection,
            supportedRuntimeModes: providers.find(
              (provider) => provider.instanceId === modelSelection.instanceId,
            )?.supportedRuntimeModes,
          });
        }
        if (forwardGrantsFile && scope.client?.nativeConsent) {
          const grant = scope.client.nativeConsent;
          yield* Effect.tryPromise({
            try: () => bindNativeThread(forwardGrantsFile!, threadId, grant, isLearning),
            catch: () =>
              new ForwardAdmissionError({ message: "Native thread binding unavailable" }),
          }).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Native thread binding write failed.", { cause }),
            ),
            Effect.mapError(
              () =>
                new OrchestratorMcpFailure({
                  code: "invalid_request",
                  message: "Native thread binding unavailable.",
                }),
            ),
          );
        }
        const launch = ThreadMessageIntake.launchThread({
          commandId,
          threadId,
          projectId,
          ...(reviewPullRequest === undefined ? {} : { reviewPullRequest }),
          title: firstLineTitle(input.title) ?? input.title,
          ...(input.hidden === true || input.unattended ? { hidden: true } : {}),
          ...(input.unattended ? { unattended: true } : {}),
          ...(input.cloudBrowserRelay ? { cloudBrowserRelay: true } : {}),
          ...(input.generateTitle === undefined ? {} : { generateTitle: input.generateTitle }),
          ...(input.generateTitle === true ? {} : { titleRenamed: true }),
          modelSelection,
          runtimeMode: startedRuntimeMode,
          interactionMode,
          // A worker gets its caller's tools as they are now; later changes stay with the caller.
          ...(caller?.toolOverrides === undefined ? {} : { toolOverrides: caller.toolOverrides }),
          workspaceStrategy: strategy ?? { type: "root" },
          // A blank message is no message: clients that fill every optional field send "".
          ...(!input.message?.trim() && attachments.length === 0
            ? {}
            : {
                initialMessage: {
                  messageId,
                  ...(caller === undefined ? {} : { senderThreadId: caller.id }),
                  // A linked environment's agent has no thread here; the link names it.
                  ...(caller === undefined && scope.client?.senderThread !== undefined
                    ? { linkedSender: scope.client.senderThread }
                    : {}),
                  text: input.message ?? "",
                  attachments,
                  ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
                },
              }),
          createdBy: "agent",
          creationSource: "mcp",
          ...(linkOrigin === undefined ? {} : { linkOrigin }),
          // Kept only alongside linkOrigin: thread.create drops it otherwise.
          ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
          // A link's word for it, like `delegatedFrom`: nothing else may name a run.
          ...(linkOrigin === undefined || input.workflowRun === undefined
            ? {}
            : { workflowRun: input.workflowRun }),
        }).pipe(
          Effect.mapError((error) => {
            if (error._tag === "AttachmentClaimError") {
              return new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.message,
              });
            }
            if (error._tag === "ThreadManagementProviderInstanceDisabledError") {
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message: error.message,
              });
            }
            // The administrator's ceiling refuses the mode; say so rather than "unavailable".
            if (error._tag === "ThreadLaunchError" && isAboveCeilingError(error.cause)) {
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message: error.cause.message,
              });
            }
            return unavailable();
          }),
        );
        const result = yield* Effect.uninterruptibleMask((restore) =>
          restore(
            ThreadMcpServers.aroundDispatch(
              {
                scope,
                commandId,
                threadId,
                launch: true,
                servers: input.mcpServers,
                unattendedAgentTools: input.unattendedAgentTools,
                ...(isLearning ? { assistantLearning: true } : {}),
                cloudBrowserRelay: input.cloudBrowserRelay,
              },
              launch,
            ),
          ).pipe(
            Effect.tap((launchedResult) => {
              launchCommitted = true;
              if (claimedReceipt === undefined || launchReceipts === undefined) {
                return Effect.void;
              }
              const committedRun = launchedResult.projection.runs.find(
                (candidate) => candidate.userMessageId === messageId,
              );
              return launchReceipts
                .recordRun({
                  principalScope: claimedReceipt.principalScope,
                  clientRequestId: claimedReceipt.clientRequestId,
                  commandId: claimedReceipt.commandId,
                  runId: committedRun?.id ?? null,
                })
                .pipe(Effect.ignore);
            }),
          ),
        );
        const thread = result.projection.thread;
        if (input.unattended && thread.unattended !== true)
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "The launch receipt did not confirm unattended isolation.",
          });
        const run = result.projection.runs.find((run) => run.userMessageId === messageId);
        // A retry leaves the thread's group to the user. One that raced the first call only
        // shows as resumed.
        if (caller !== undefined && !replaying && !result.resumed)
          yield* SpawnGroup.groupSpawnedThread(scope, context.threads, caller.id, (group) =>
            SpawnGroup.joinSpawnGroup(context.threads, thread.id, group),
          );
        const link = McpInvocationContext.threadLinkFor(scope, thread.id, thread.title);
        if (input.notifyOnCompletion === true && caller !== undefined && run !== undefined)
          yield* notifyWhenLaunchEnds({
            callerId: caller.id,
            threadId: thread.id,
            projectId: thread.projectId,
            runId: run.id,
            link,
          });
        return {
          threadId: thread.id,
          link,

          projectId: thread.projectId,
          modelSelection: thread.modelSelection,
          runId: run?.id ?? null,
          status: run?.status ?? null,
        };
      }).pipe(
        Effect.onExit((exit) => {
          // Never release a claimed receipt on interruption or after native commit so retries reconcile instead of duplicating.
          if (
            claimedReceipt === undefined ||
            launchReceipts === undefined ||
            launchCommitted ||
            !Exit.isFailure(exit) ||
            Cause.hasInterruptsOnly(exit.cause)
          ) {
            return Effect.void;
          }
          return context.threads.getThreadShell(threadId).pipe(
            Effect.flatMap((existing) =>
              existing === null ? launchReceipts.release(claimedReceipt) : Effect.void,
            ),
            Effect.ignore,
          );
        }),
      );
    }),
  // The launched thread carries the caller's link, if it has one.
  "stamped",
);

export const layer = McpToolAccess.toLayer(ProjectToolkit, {
  t3_thread_launch: McpToolAccess.afterForwarding(
    launchesThread,
    (input, environmentId, launched) =>
      Effect.gen(function* () {
        const { scope, threads, caller } = yield* loadCaller();
        const forwarding = yield* Effect.serviceOption(PeerForwarding.PeerForwarding);
        if (input.notifyOnCompletion === true && caller !== undefined && launched.runId !== null)
          yield* notifyWhenLaunchEnds(
            {
              callerId: caller.id,
              threadId: launched.threadId,
              projectId: launched.projectId,
              runId: launched.runId,
              link: launched.link,
            },
            environmentId,
          );
        // A task or a workflow step there belongs to its run here, not to a group.
        if (
          caller === undefined ||
          Option.isNone(forwarding) ||
          input.delegatedFrom !== undefined ||
          input.workflowRun !== undefined
        )
          return launched;
        // The machine there refuses while its Thread groups is off, and an older one has no such tool.
        yield* SpawnGroup.groupSpawnedThread(
          scope,
          threads,
          caller.id,
          (group) =>
            forwarding.value.call(scope, ThreadToolkit.tools.t3_thread_group, environmentId, {
              threadId: launched.threadId,
              action: "group",
              group,
            }),
          `${environmentId}:${launched.threadId}`,
        );
        return launched;
      }).pipe(Effect.orElseSucceed(() => launched)),
  ),
  t3_thread_import: McpToolAccess.startsThreads(
    (input) => input,
    (input, { runtimeMode, interactionMode, linkOrigin }) =>
      Effect.gen(function* () {
        // The receiving half of a move, which only arrives over a link.
        const scope = yield* McpInvocationContext.McpInvocationContext;
        if (scope.client?.linked !== true)
          return yield* new OrchestratorMcpFailure({
            code: "capability_denied",
            message: "Only a linked environment moving a thread here can import one.",
          });
        if (input.messages.some((message) => Option.isNone(DateTime.make(message.createdAt))))
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Every message needs a createdAt that is a date.",
          });
        const handoffs = yield* HandoffImport.HandoffImport;
        const uploadOwner = McpInvocationContext.pendingUploadOwner(scope);
        const { projectId, workspace: scratch } = yield* handoffs.destination(input, uploadOwner);
        const projects = yield* access;
        const project = yield* projects
          .getById(projectId)
          .pipe(Effect.mapError(unavailable), Effect.map(Option.getOrUndefined));
        if (project === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "The project was not found.",
          });
        if (input.subagentBranches?.length && input.bundle === undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Subagent branches require a Git bundle.",
          });
        if (input.worktreePath !== undefined && input.bundle !== undefined)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "A bundle lands in a new worktree; omit worktreePath.",
          });
        const worktreePath =
          input.worktreePath === undefined
            ? undefined
            : yield* projectWorktreePath(project.workspaceRoot, input.worktreePath);
        const cwd = worktreePath ?? project.workspaceRoot;
        const registry = yield* ProviderRegistry.ProviderRegistry;
        const { instanceId, options } = input.modelSelection;
        let providers = yield* registry.getProviders;
        const workspaceSnapshot = providers
          .find((candidate) => candidate.instanceId === instanceId)
          ?.workspaceSnapshots?.find((snapshot) => snapshot.cwd === cwd);
        if (runtimeMode !== "full-access" && options?.length && workspaceSnapshot === undefined) {
          const scanCwd = yield* projects.workspaceScanDirectory(cwd);
          providers = yield* registry.refreshWorkspaceSnapshot({ instanceId, cwd, scanCwd });
        }
        const provider = OrchestrationMcp.withWorkspaceModels(providers, cwd).find(
          (candidate) => candidate.instanceId === instanceId,
        );
        yield* refuseAgentModePick({
          callerRuntimeMode: runtimeMode,
          picked: input.modelSelection.options,
          descriptors: providerOptionDescriptors(provider),
          held: undefined,
        });
        // A mode this provider does not offer steps down, so the thread shows what it runs in.
        const offeredMode = yield* resolveRuntimeMode(runtimeMode, undefined, {
          modelSelection: input.modelSelection,
          supportedRuntimeModes: provider?.supportedRuntimeModes,
        });
        const imports = yield* ThreadImportService.ThreadImportService;
        const bundle = input.bundle;
        const workspace =
          bundle === undefined
            ? scratch
            : () =>
                handoffs.applyBundle({
                  projectId,
                  repoRoot: project.workspaceRoot,
                  handoffId: input.source.handoffId,
                  fenced: linkOrigin !== undefined && linkOriginIsFenced(linkOrigin),
                  bundle,
                  subagentBranches: input.subagentBranches,
                  uploadOwner,
                });
        // A moved thread keeps its group only where Thread groups is on.
        const { group, ...moved } = input;
        return yield* imports
          .importThread({
            ...moved,
            projectId,
            ...(scope.threadGroups === true && group !== undefined ? { group } : {}),
            ...(worktreePath === undefined ? {} : { worktreePath }),
            runtimeMode: offeredMode,
            interactionMode,
            linkOrigin,
            ...(workspace === undefined ? {} : { workspace }),
          })
          .pipe(
            Effect.mapError((error) =>
              error._tag === "OrchestratorMcpFailure"
                ? error
                : new OrchestratorMcpFailure({
                    code:
                      error._tag === "ThreadImportProjectMismatchError" ||
                      error._tag === "ThreadImportOtherLinkError"
                        ? "invalid_request"
                        : "orchestration_error",
                    message: error.message,
                  }),
            ),
          );
      }),
    // A moved thread carries the link that moved it, like a launch.
    "stamped",
  ),
  t3_project_list: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      // Identities are resolved: linked environments find this side's project by repository.
      const page = yield* projects
        .listPage({ cursor: input.cursor ?? 0, limit: input.limit ?? 20 })
        .pipe(Effect.mapError(unavailable));
      return { ...page, projects: page.projects.map(yield* withSavedProjectSettings) };
    }),
  ),
  t3_project_read: McpToolAccess.reads((input) =>
    Effect.gen(function* () {
      const projects = yield* access;
      const result = yield* projects.getById(input.projectId).pipe(Effect.mapError(unavailable));
      if (Option.isNone(result))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The project was not found.",
        });
      return (yield* withSavedProjectSettings)(result.value);
    }),
  ),
  t3_project_create: McpToolAccess.writesEnvironment(
    ({ workspaceRoot, ...input }) =>
      Effect.gen(function* () {
        const projects = yield* Project.ProjectService;
        if (workspaceRoot === undefined) {
          // Only updates record model defaults; reject defaults that creation would silently drop.
          if (
            (input.scripts?.length ?? 0) > 0 ||
            (input.trackedFolders?.length ?? 0) > 0 ||
            input.createWorkspaceRootIfMissing !== undefined ||
            (input.defaultModelSelection !== undefined && input.defaultModelSelection !== null)
          )
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message:
                "A project started from its title takes only a title; set scripts or defaultModelSelection afterwards with t3_project_update.",
            });
          const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
          const created = yield* folders
            .createNamedProject({
              name: input.title,
              ...(input.scripts === undefined ? {} : { scripts: input.scripts }),
            })
            .pipe(
              Effect.mapError(
                (error) =>
                  new OrchestratorMcpFailure({
                    code: "orchestration_error",
                    message: error.message,
                  }),
              ),
            );
          const project = yield* projects
            .getById(created.projectId)
            .pipe(
              Effect.mapError(unavailable),
              Effect.flatMap(
                Option.match({ onNone: () => Effect.fail(unavailable()), onSome: Effect.succeed }),
              ),
            );
          return {
            ...(yield* withSavedProjectSettingsAfterCreate)(project),
            ...(created.commitError === undefined ? {} : { commitError: created.commitError }),
          };
        }
        if (input.defaultModelSelection !== undefined && input.defaultModelSelection !== null)
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message:
              "Creating a project does not set its default model; set defaultModelSelection afterwards with t3_project_update.",
          });
        const commandId = yield* newCommandId();
        const created = yield* projects
          .create({ ...input, workspaceRoot, commandId, projectId: ProjectId.make(commandId) })
          .pipe(Effect.mapError(projectFailure));
        return (yield* withSavedProjectSettingsAfterCreate)(created);
      }),
    // Linked work may bring the repository it works in; an existing
    // registered workspace is still refused.
    { linkedCallers: "allowed" },
  ),
  t3_project_update: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const projects = yield* Project.ProjectService;
      const updated = yield* projects
        .update({ ...input, commandId: yield* newCommandId() })
        .pipe(Effect.mapError(projectFailure));
      return (yield* withSavedProjectSettings)(updated);
    }),
  ),
  t3_project_delete: McpToolAccess.writesEnvironment((input) =>
    Effect.gen(function* () {
      const folders = yield* ManagedProjectFolders.ManagedProjectFolders;
      if (yield* folders.isScratchProject(input.projectId))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            '"No project" is the built-in scratch project and cannot be deleted through MCP. The user can remove it in Settings.',
        });
      const projects = yield* Project.ProjectService;
      const clones = yield* ProjectCloneTracker.ProjectCloneTracker;
      return yield* mutateProjectWithClone(projects, clones, {
        ...input,
        type: "project.delete",
        commandId: yield* newCommandId(),
      }).pipe(Effect.mapError(projectFailure));
    }),
  ),
  t3_project_clone: McpToolAccess.writesEnvironment(
    (input) =>
      Effect.gen(function* () {
        const repositories = yield* Repositories.SourceControlRepositoryService;
        // Agents' MCP calls have their own long budget, and an aborted call interrupts git.
        return yield* repositories.cloneRepository(input, { timeoutMs: null }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "orchestration_error",
                message: error.detail,
              }),
          ),
        );
      }),
    // An existing destination is never adopted.
    { linkedCallers: "allowed" },
  ),
});
