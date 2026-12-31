import {
  CommandId,
  type EnvironmentId,
  GitRefName,
  MessageId,
  type ModelSelection,
  OrchestratorMcpFailure,
  type OrchestrationV2ThreadLaunchWorkspaceStrategy,
  type ProjectId,
  type RunId,
  type ServerProvider,
  type TaskFolderError,
  T3_PROJECT_FILE_NAME,
  ThreadId,
} from "@t3tools/contracts";
import { makeAtumOrchestratorMcpFailure } from "@t3tools/shared/atumOrchestratorMcp";
import { canonicalizeJsonValue } from "@t3tools/shared/canonicalDigest";
import {
  resolveProjectFileBackedSetting,
  resolveProjectSettings,
} from "@t3tools/shared/projectSettings";
import { parseT3ProjectFile } from "@t3tools/shared/t3ProjectFile";
import { resolveNewThreadModelSelection } from "@t3tools/shared/usageLimits";
import { workToolName } from "@t3tools/shared/workToolNames";
import { Toolkit } from "effect/ai";
import * as Cause from "effect/Cause";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";
import * as Scope from "effect/Scope";

import {
  bindNativeThread,
  ForwardAdmissionError,
  forwardGrantsFile,
  learningOwnerKey,
  nativeThreadGrant,
  signedPolicyConfigured,
  type ForwardGrant,
} from "../mcp/toolkits/atum/forwardAdmission.ts";
import { firstLineTitle } from "../mcp/firstLineTitle.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as McpToolAccess from "../mcp/McpToolAccess.ts";
import * as OrchestrationMcp from "../mcp/OrchestratorMcpService.ts";
import * as ThreadMcpServers from "../mcp/ThreadMcpServers.ts";
import {
  launchCommandId,
  loadCaller,
  newCommandId,
  readCaller,
  resolveProjectId,
  unavailable,
} from "../mcp/threadAccess.ts";
import {
  providerOptionDescriptors,
  refuseAgentModePick,
  resolveRuntimeMode,
} from "../mcp/delegatedTaskModes.ts";
import * as ProjectHandlers from "../mcp/toolkits/project/handlers.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import { ThreadToolkit } from "../mcp/toolkits/thread/tools.ts";
import * as SpawnGroup from "../mcp/spawnGroup.ts";
import * as Claims from "../orchestration-v2/AttachmentClaims.ts";
import { OrchestratorRuntimeModeAboveCeilingError } from "../orchestration-v2/Orchestrator.ts";
import { runOutcome } from "../orchestration-v2/RestartBackgroundNote.ts";
import { outputRequestProblem } from "../orchestration-v2/runOutput.ts";
import * as ThreadLaunch from "../orchestration-v2/ThreadLaunchService.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as McpLaunchReceipts from "../persistence/McpLaunchReceipts.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import * as Project from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import { resolveTarget } from "../pullRequest/pullRequestTarget.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import { asAtumMcpScope } from "./mcpInvocationHelpers.ts";
import { AtumProjectToolkit, type AtumThreadLaunchInput } from "./mcpToolkitOverlay.ts";
import { requireExplicitSelection, withWorkspaceModels } from "./orchestratorMcpWrapper.ts";
import {
  nativeLaunchPrincipal,
  scopedRelayOriginal,
  watchScopedWithdrawal,
} from "./scopedRelayOriginal.ts";
import { unattendedProviderRefusal } from "./unattendedPolicy.ts";
import { launchAtumThreadIntake, unattendedLaunchMatches } from "./workThreadLaunchWrapper.ts";

const isAboveCeilingError = Schema.is(OrchestratorRuntimeModeAboveCeilingError);

const NON_REPOSITORY_FATAL =
  /^fatal: (?:not a git repository|gitfile does not point to a valid repository)/im;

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
      args: ["rev-parse", "--verify", "--quiet", "HEAD"],
      allowNonZeroExit: true,
      timeoutMs: 5_000,
    })
    .pipe(Effect.orElseSucceed(() => null));
  if (commit?.exitCode === 1 || (commit !== null && NON_REPOSITORY_FATAL.test(commit.stderr)))
    return undefined;
  if (commit?.exitCode !== 0) return yield* unreadable;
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

const launchPrincipalScope = (
  scope: McpInvocationContext.McpInvocationScope,
  learningConsent: ForwardGrant | undefined,
): string => {
  if (learningConsent !== undefined) return `learning:${learningOwnerKey(learningConsent)}`;
  if (scope.thread !== undefined) return `thread:${scope.thread.threadId}`;
  const nativeConsent = asAtumMcpScope(scope)?.client?.nativeConsent;
  if (nativeConsent !== undefined) return nativeLaunchPrincipal(nativeConsent);
  if (scope.client !== undefined) return `client:${scope.client.sessionId}`;
  return scope.requestNamespace;
};

const computeLaunchFingerprint = Effect.fn("mcp.computeLaunchFingerprint")(function* (
  payload: unknown,
) {
  const crypto = yield* Digest.Digest;
  // oxlint-disable-next-line effecttsgo/global-json-in-effect -- canonical JSON digest for launch idempotency.
  const bytes = new TextEncoder().encode(JSON.stringify(canonicalizeJsonValue(payload)));
  const digest = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.mapError(unavailable));
  return Hex.encode(digest);
});

const NOTICE_WAIT_MS = 24 * 60 * 60 * 1000;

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
    const { caller } = yield* loadCaller();
    if (status === undefined || caller === undefined || caller.archivedAt !== null) return;
    const key = `${environmentId ?? "here"}:${launched.threadId}:${launched.runId}`;
    const readTool = asAtumMcpScope(scope)?.thread?.workPresentation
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
  (input: AtumThreadLaunchInput) => input,
  (input, { runtimeMode, interactionMode, linkOrigin }) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      const consent = asAtumMcpScope(scope)?.client?.nativeConsent;
      const key = input.clientRequestId;
      const scopedRelay = asAtumMcpScope(scope)?.scopedRelay === true;
      const bindingChanged = () =>
        makeAtumOrchestratorMcpFailure(
          "thread_mcp_attachment_denied",
          "Native thread binding is missing or changed.",
        );
      if (
        scopedRelay &&
        (!input.unattended ||
          !input.scratch ||
          !input.hidden ||
          input.cloudBrowserRelay ||
          input.mcpServers !== undefined ||
          input.unattendedAgentTools ||
          !key?.startsWith("relay:"))
      )
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "A scoped relay requires an isolated assistant turn.",
        });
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
        return yield* makeAtumOrchestratorMcpFailure(
          "thread_mcp_attachment_denied",
          "Assistant learning requires a visible Scratch launch with native owner consent.",
        );
      const context = yield* readCaller();
      const { caller } = context;
      const launchReceipts = Option.getOrUndefined(
        yield* Effect.serviceOption(McpLaunchReceipts.McpLaunchReceipts),
      );
      if (scopedRelay && signedPolicyConfigured() && launchReceipts === undefined)
        return yield* bindingChanged();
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
      if (input.unattended && (!forwardGrantsFile || consent?.audience !== "owner_schedule"))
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
      const launched =
        input.clientRequestId === undefined || claimedReceipt !== undefined
          ? null
          : yield* context.threads.getThreadShell(threadId).pipe(Effect.mapError(unavailable));
      const launchedModel =
        launched === null || launched.deletedAt !== null ? undefined : launched.modelSelection;
      const replaying = launchedModel !== undefined;
      // A scoped relay starts work from its own fresh claim only, never from a receipt that an
      // earlier request left without a thread.
      if (scopedRelay && storedReceipt !== undefined && !replaying) return yield* bindingChanged();
      if (launched !== null && replaying && !unattendedLaunchMatches(launched, input))
        return yield* new OrchestratorMcpFailure({
          code: "invalid_request",
          message: "The request ID must reuse the original unattended setting and model selection.",
        });
      if (isLearning && replaying) {
        const existing = yield* context.threads
          .getThreadRecords(threadId, ["runs"])
          .pipe(Effect.mapError(unavailable));
        if (!existing.runs.some((run) => run.userMessageId === messageId))
          return yield* makeAtumOrchestratorMcpFailure(
            "thread_mcp_attachment_denied",
            "The launch key does not match this Work thread.",
          );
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
        if (scopedRelay) {
          // The relay may only replay the launch this thread was created by, under the same grant.
          const original = yield* scopedRelayOriginal(scope, launchReceipts, threadId, key);
          if (original === undefined || original.runId !== storedReceipt.runId)
            return yield* bindingChanged();
        }
        if (forwardGrantsFile && consent) {
          const grant = consent;
          const persistedGrant = yield* Effect.tryPromise({
            try: () => nativeThreadGrant(forwardGrantsFile!, threadId),
            catch: () =>
              new ForwardAdmissionError({ message: "Native thread binding unavailable" }),
          }).pipe(
            Effect.tapError((cause) =>
              Effect.logWarning("Native thread binding check failed.", { cause }),
            ),
            Effect.mapError(() =>
              makeAtumOrchestratorMcpFailure(
                "thread_mcp_attachment_denied",
                "Native thread binding is missing or changed.",
              ),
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
            return yield* makeAtumOrchestratorMcpFailure(
              "thread_mcp_attachment_denied",
              "Native thread binding is missing or changed.",
            );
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
              scopedRelay &&
              (existingRun === undefined ||
                existingRun.id !== storedReceipt.runId ||
                existingRun.userMessageId !== messageId ||
                existingRun.restartContinuationOfRunId !== undefined)
            )
              return yield* bindingChanged();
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
          const cwd =
            workspaceStrategy?.type === "existing_worktree"
              ? workspaceStrategy.worktreePath
              : project?.workspaceRoot;
          const validateSelection = Effect.fn("mcp.validateLaunchModelSelection")(function* (
            currentProviders: ReadonlyArray<ServerProvider>,
          ): Effect.fn.Return<ModelSelection, OrchestratorMcpFailure> {
            const provider = withWorkspaceModels(currentProviders, cwd).find(
              (candidate) => candidate.instanceId === instanceId,
            );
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
              yield* requireExplicitSelection(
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
        const requestedStrategy =
          workspaceStrategy === undefined &&
          caller === undefined &&
          project !== undefined &&
          projectSettings !== undefined &&
          (projectSettings.defaultThreadEnvMode ??
            (yield* projectFileThreadEnvMode(project.workspaceRoot))) === "worktree"
            ? yield* defaultWorktreeStrategy(project.workspaceRoot)
            : workspaceStrategy;
        const strategy =
          projectSettings !== undefined &&
          requestedStrategy?.type === "worktree" &&
          requestedStrategy.startFromOrigin === undefined
            ? {
                ...requestedStrategy,
                startFromOrigin: projectSettings.newWorktreesStartFromOrigin,
              }
            : requestedStrategy;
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
        if (forwardGrantsFile && consent) {
          const grant = consent;
          yield* Effect.tryPromise({
            try: () =>
              bindNativeThread(
                forwardGrantsFile!,
                threadId,
                grant,
                isLearning,
                scopedRelay ? key : undefined,
              ),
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
        const launch = launchAtumThreadIntake({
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
          ...(caller?.toolOverrides === undefined ? {} : { toolOverrides: caller.toolOverrides }),
          workspaceStrategy: strategy ?? { type: "root" },
          ...(!input.message?.trim() && attachments.length === 0
            ? {}
            : {
                initialMessage: {
                  messageId,
                  ...(caller === undefined ? {} : { senderThreadId: caller.id }),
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
          ...(input.delegatedFrom === undefined ? {} : { delegatedFrom: input.delegatedFrom }),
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
            if (error._tag === "ThreadLaunchError" && isAboveCeilingError(error.cause)) {
              return new OrchestratorMcpFailure({
                code: "invalid_request",
                message: error.cause.message,
              });
            }
            return unavailable();
          }),
        );
        // HTTP can close while the RPC fiber is still reading the committed projection.
        // Keep registration with the commit. A closed scope runs a late finalizer immediately.
        const relayLaunchScope = asAtumMcpScope(scope)?.relayLaunchScope;
        const observerScope = asAtumMcpScope(scope)?.relayObserverScope;
        // Only a fresh scoped launch under a signed scheduled grant is watched for withdrawal.
        const watched =
          scopedRelay &&
          claimedReceipt !== undefined &&
          key !== undefined &&
          observerScope !== undefined &&
          forwardGrantsFile !== undefined &&
          consent?.audience === "owner_schedule" &&
          signedPolicyConfigured()
            ? { grantsPath: forwardGrantsFile, grant: consent, launchKey: key, observerScope }
            : undefined;
        // A tool error can still travel over an accepted HTTP response. Treat a signed
        // launch as unacknowledged until the write and exact readback both succeed.
        let unconfirmed = watched !== undefined;
        const dispatch =
          relayLaunchScope === undefined
            ? launch
            : launch.pipe(
                Effect.tap((result) => {
                  if (result.resumed) return Effect.void;
                  const run = result.projection.runs.find(
                    (candidate) => candidate.userMessageId === messageId,
                  );
                  if (run === undefined) return Effect.void;
                  return Scope.addFinalizerExit(relayLaunchScope, (exit) =>
                    Exit.isSuccess(exit) && !unconfirmed
                      ? watched === undefined
                        ? Effect.void
                        : watchScopedWithdrawal({
                            threads: context.threads,
                            scope,
                            grantsPath: watched.grantsPath,
                            grant: watched.grant,
                            original: {
                              launchKey: watched.launchKey,
                              projectId,
                              messageId,
                              threadId,
                              runId: run.id,
                            },
                          }).pipe(Effect.forkIn(watched.observerScope), Effect.asVoid)
                      : context.threads
                          .interruptThread({
                            projectId,
                            commandId: CommandId.make(`${commandId}:unacknowledged`),
                            threadId,
                            runId: run.id,
                            followRestart: false,
                          })
                          .pipe(Effect.ignoreCause({ log: true })),
                  );
                }),
                Effect.uninterruptible,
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
              dispatch,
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
              const claimed = claimedReceipt;
              const receipts = launchReceipts;
              const recorded = receipts.recordRun({
                ...claimed,
                runId: committedRun?.id ?? null,
              });
              if (watched === undefined) return recorded.pipe(Effect.ignore);
              // Recording reports neither a missing row nor a run it did not replace: read it back.
              return recorded.pipe(
                Effect.andThen(Clock.currentTimeMillis),
                Effect.flatMap((nowMs) =>
                  receipts.get({
                    principalScope: claimed.principalScope,
                    clientRequestId: claimed.clientRequestId,
                    nowMs,
                  }),
                ),
                Effect.map(Option.getOrUndefined),
                Effect.orElseSucceed(() => undefined),
                Effect.flatMap((receipt) => {
                  if (
                    committedRun !== undefined &&
                    receipt !== undefined &&
                    receipt.commandId === claimed.commandId &&
                    receipt.threadId === threadId &&
                    receipt.messageId === messageId &&
                    receipt.projectId === projectId &&
                    receipt.runId === committedRun.id
                  ) {
                    unconfirmed = false;
                    return Effect.void;
                  }
                  return Effect.fail(
                    new OrchestratorMcpFailure({
                      code: "orchestration_error",
                      message: "The launch receipt did not confirm its run.",
                    }),
                  );
                }),
              );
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
  "stamped",
);

const AtumThreadLaunchOnlyToolkit = Toolkit.make(AtumProjectToolkit.tools.t3_thread_launch);

export const atumThreadLaunchHandlerLayer = McpToolAccess.toLayer(AtumThreadLaunchOnlyToolkit, {
  t3_thread_launch: McpToolAccess.afterForwarding(
    launchesThread as any,
    (input: any, environmentId, launched: any) =>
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
        if (
          caller === undefined ||
          Option.isNone(forwarding) ||
          input.delegatedFrom !== undefined ||
          input.workflowRun !== undefined
        )
          return launched;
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
});

/**
 * Composes upstream `ProjectHandlers.layer` with Atum's overlaid `t3_thread_launch` handler so
 * `apps/server/src/mcp/toolkits/project/handlers.ts` stays byte-identical to `v0.1.17`.
 */
// oxlint-disable-next-line effecttsgo/any-unknown-in-error-context -- Preserves upstream ProjectHandlers.layer service requirements while merging Atum's t3_thread_launch overlay.
export const layerAtumProjectHandlers = Layer.merge(
  McpToolAccess.HandlersLayer.layer(ProjectHandlers.layer),
  McpToolAccess.HandlersLayer.layer(atumThreadLaunchHandlerLayer) as unknown as Layer.Layer<
    never,
    never,
    never
  >,
) as unknown as ReturnType<
  typeof McpToolAccess.HandlersLayer.layer<typeof ProjectToolkit.tools, any, any>
>;
