import {
  CommandId,
  MessageId,
  OrchestratorMcpFailure,
  type ModelSelection,
  type OrchestratorMcpThreadSendResult,
  type OrchestratorMcpThreadTimelineItem,
  type OrchestratorMcpThreadWaitResult,
  type OrchestrationV2TurnItem,
  type ServerProvider,
} from "@t3tools/contracts";
import {
  makeAtumOrchestratorMcpFailure,
  type AtumOrchestratorMcpThreadSendInput,
  type AtumOrchestratorMcpThreadWaitInput,
  type OrchestratorMcpThreadWaitFinalMessage,
} from "@t3tools/shared/atumOrchestratorMcp";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import { splitsSurrogatePair } from "@t3tools/shared/assistantCitations";
import * as DateTime from "effect/DateTime";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as Hex from "effect/encoding/Hex";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SecureRandom from "effect/crypto/SecureRandom";

import * as AttachmentClaims from "../orchestration-v2/AttachmentClaims.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import {
  advertisedModel,
  hasExplicitEffort,
  invalidOptionSelections,
  unavailableSelection,
  withWorkspaceModels,
} from "../provider/advertisedSelection.ts";
import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import * as OrchestratorMcpService from "../mcp/OrchestratorMcpService.ts";
import * as ThreadMcpServers from "../mcp/ThreadMcpServers.ts";
import { validateThreadWaitTimeoutMs } from "../mcp/threadAccess.ts";
import { asAtumMcpScope } from "./mcpInvocationHelpers.ts";
import { makeMcpAttachmentSender, type McpAttachmentSendError } from "./mcpSendStage.ts";
import {
  AtumWakeOnInterimAfterPosition,
  didWakeOnInterim,
} from "./workThreadManagementWrapper.ts";

export { withWorkspaceModels };

const DEFAULT_INLINE_WAIT_TIMEOUT_MS = 20_000;
const MAX_INLINE_WAIT_TIMEOUT_MS = 25_000;
const MAX_INLINE_FINAL_MESSAGE_BYTES = 65_536;
const MAX_WAIT_INLINE_INTERIMS = 16;
const DEFAULT_THREAD_ITEM_MAX_CHARS = 8_000;

const failure = (code: OrchestratorMcpFailure["code"], message: string) =>
  new OrchestratorMcpFailure({ code, message });

export const requireExplicitSelection = Effect.fn("requireExplicitSelection")(function* (
  provider: ServerProvider | undefined,
  selection: ModelSelection,
  strict: boolean,
) {
  if (provider) yield* OrchestratorMcpService.requireAdvertisedModel(provider, selection.model);
  if (strict || (provider !== undefined && hasExplicitEffort(selection))) {
    const problem = unavailableSelection(provider, selection);
    if (problem) return yield* failure("model_unavailable", problem);
  }
  if (provider && selection.options && !hasExplicitEffort(selection)) {
    const descriptors = advertisedModel(provider, selection.model)?.capabilities?.optionDescriptors;
    const problems = invalidOptionSelections(selection.options, descriptors);
    if (problems.length) return yield* failure("invalid_request", problems.join(" "));
  }
});

const textPageEnd = (text: string, offset: number, limit: number): number => {
  const end = Math.min(text.length, offset + limit);
  return end < text.length && splitsSurrogatePair(text, end) ? end - 1 : end;
};

const longestFitting = (low: number, high: number, fits: (length: number) => boolean): number => {
  let lo = low;
  let hi = high;
  let best = low;
  while (lo <= hi) {
    const mid = Math.floor((lo + hi) / 2);
    if (fits(mid)) {
      best = mid;
      lo = mid + 1;
    } else {
      hi = mid - 1;
    }
  }
  return best;
};

/** Surrogate-safe UTF-8 byte truncation for inline wait replies (up to 64 KB). */
function truncateTextToUtf8Bytes(
  text: string,
  maxBytes: number,
): { readonly text: string; readonly truncated: boolean; readonly nextOffset: number | null } {
  if (Buffer.byteLength(text, "utf8") <= maxBytes) {
    return { text, truncated: false, nextOffset: null };
  }
  const end = longestFitting(0, text.length, (chars) => {
    const safeEnd = chars === 0 ? 0 : textPageEnd(text, 0, chars);
    return Buffer.byteLength(text.slice(0, safeEnd), "utf8") <= maxBytes;
  });
  const safeEnd = end <= 0 ? 0 : textPageEnd(text, 0, end);
  const finalEnd =
    Buffer.byteLength(text.slice(0, safeEnd), "utf8") <= maxBytes
      ? safeEnd
      : Math.max(0, safeEnd - 1);
  return {
    text: text.slice(0, finalEnd),
    truncated: true,
    nextOffset: finalEnd,
  };
}

const isThreadManagementError = OrchestratorMcpService.isThreadManagementError;

const threadManagementFailure = OrchestratorMcpService.threadManagementFailure;

const turnItemText = (item: OrchestrationV2TurnItem): string | null => {
  switch (item.type) {
    case "user_message":
    case "assistant_message":
    case "reasoning":
      return item.text;
    case "command_execution":
      return item.output ?? item.title ?? null;
    case "dynamic_tool":
      return typeof item.output === "string" ? item.output : item.title ?? item.toolName;
    default:
      return item.title ?? null;
  }
};

/** Wraps OrchestratorMcpService with Atum capabilities, phase metadata, and relay fast-paths. */
export const wrapOrchestratorMcpServiceForAtum = <E, R>(
  baseLayer: Layer.Layer<OrchestratorMcpService.OrchestratorMcpService, E, R>,
) =>
  Layer.effect(
    OrchestratorMcpService.OrchestratorMcpService,
    Effect.gen(function* () {
      const base = yield* OrchestratorMcpService.OrchestratorMcpService;
      const threadManagement = yield* ThreadManagementService.ThreadManagementService;
      const projects = yield* ProjectService.ProjectService;
      const providerRegistry = yield* ProviderRegistry.ProviderRegistry;
      const crypto = yield* Digest.Digest;
      const random = yield* SecureRandom.SecureRandom;
      const defaultAttachmentSender = yield* makeMcpAttachmentSender(threadManagement);

      const stableId = Effect.fnUntraced(function* (
        namespace: string,
        operation: string,
        key: string,
      ) {
        const bytes = new TextEncoder().encode(`${namespace}\0${operation}\0${key}`);
        const hash = yield* crypto.digest(Digest.sha256, bytes).pipe(Effect.orDie);
        return Hex.encode(hash).slice(0, 32);
      });

      const requestKey = (clientRequestId: string | undefined) =>
        clientRequestId !== undefined
          ? Effect.succeed(clientRequestId)
          : random.randomBytes(16).pipe(Effect.map(Hex.encode));

      return OrchestratorMcpService.OrchestratorMcpService.of({
        ...base,
        capabilities: Effect.fn("OrchestratorMcpService.atum.capabilities")(function* (scope, input) {
          const result = yield* base.capabilities(scope, input);
          return {
            ...result,
            features: {
              ...result.features,
              nativeOwnerAttachmentSend: true,
              atomicSendEnsureModel: true,
              inlineWaitResponse: true,
              crossSessionLaunchIdempotency: true,
              loopbackBootstrapAuth: true,
            },
          };
        }),
        readThread: Effect.fn("OrchestratorMcpService.atum.readThread")(function* (scope, input) {
          const result = yield* base.readThread(scope, input);
          const assistantItems = result.items.filter((item) => item.type === "assistant_message");
          if (assistantItems.length === 0) return result;
          const phaseByKey = new Map<string, "commentary" | "partial_answer" | "final_answer">();
          yield* Effect.forEach(
            assistantItems,
            (item) =>
              threadManagement
                .getTurnItem({ threadId: item.sourceThreadId, itemId: item.itemId })
                .pipe(
                  Effect.tap((record) =>
                    Effect.sync(() => {
                      if (
                        record !== null &&
                        record.item !== null &&
                        record.item.type === "assistant_message" &&
                        record.item.phase !== undefined
                      ) {
                        phaseByKey.set(`${item.sourceThreadId}:${item.itemId}`, record.item.phase);
                      }
                    }),
                  ),
                  Effect.ignore,
                ),
            { concurrency: 4, discard: true },
          );
          if (phaseByKey.size === 0) return result;
          return {
            ...result,
            items: result.items.map((item) => {
              const phase = phaseByKey.get(`${item.sourceThreadId}:${item.itemId}`);
              return phase === undefined ? item : { ...item, phase };
            }),
          };
        }),
        sendToThread: ((
          scope: McpInvocationContext.McpInvocationScope,
          rawInput: AtumOrchestratorMcpThreadSendInput,
          stage?: (
            input: ThreadManagementService.ThreadManagementSendInput,
          ) => Effect.Effect<
            ThreadManagementService.ThreadManagementSendResult,
            McpAttachmentSendError
          >,
        ) =>
          Effect.gen(function* () {
            const input = rawInput as AtumOrchestratorMcpThreadSendInput;
            const atumScope = asAtumMcpScope(scope);
            const consent = atumScope?.client?.nativeConsent;
            const shell = yield* threadManagement
              .getThreadShell(input.threadId)
              .pipe(Effect.mapError(threadManagementFailure));
            const needsAtumSend =
              shell?.cloudBrowserRelay !== input.cloudBrowserRelay ||
              input.cloudBrowserRelay !== undefined ||
              input.ensureModelSelection !== undefined ||
              (input.attachments !== undefined && input.attachments.length > 0) ||
              input.mcpServers !== undefined ||
              input.returnNextPosition === true ||
              consent !== undefined ||
              shell?.hidden === true ||
              stage !== undefined ||
              input.clientRequestId?.startsWith("work-learning-send-v1:") === true;
            if (!needsAtumSend) {
              return yield* base.sendToThread(scope, input);
            }
            if (shell === null || shell.deletedAt !== null) {
              return yield* base.sendToThread(scope, input);
            }
            if (shell.cloudBrowserRelay !== input.cloudBrowserRelay) {
              return yield* ThreadMcpServers.cloudBrowserRelayRequired();
            }
            const mode = input.mode ?? "auto";
            const key = yield* requestKey(input.clientRequestId);
            const requestedSelection = input.ensureModelSelection;
            if (requestedSelection !== undefined && mode === "steer") {
              return yield* failure(
                "invalid_request",
                "ensureModelSelection cannot steer an active turn; omit mode or use queue.",
              );
            }
            const effectiveMode = requestedSelection !== undefined ? "queue" : mode;
            const relay = consent !== undefined || shell.hidden === true;
            const selection = requestedSelection ?? shell.modelSelection;
            if (requestedSelection || relay || (scope.client && hasExplicitEffort(selection))) {
              const project = yield* projects
                .getById(shell.projectId)
                .pipe(Effect.orElseSucceed(() => Option.none()));
              const workspaceRoot =
                shell.worktreePath ?? Option.getOrUndefined(project)?.workspaceRoot;
              const provider = withWorkspaceModels(
                yield* providerRegistry.getProviders,
                workspaceRoot,
              ).find((candidate) => candidate.instanceId === selection.instanceId);
              yield* requireExplicitSelection(provider, selection, true);
            }
            const learningId =
              /^work-learning-send-v1:([0-9a-f]{8}-(?:[0-9a-f]{4}-){3}[0-9a-f]{12})$/.exec(
                key,
              )?.[1];
            const effectiveStage = stage ?? defaultAttachmentSender;
            const attachments = input.attachments ?? [];
            if (
              attachments.length > 0 &&
              (effectiveStage === undefined ||
                scope.thread !== undefined ||
                consent?.audience !== "owner_dm" ||
                input.mcpServers?.length !== 1 ||
                mode !== "queue" ||
                attachments.some(
                  (attachment) => !AttachmentClaims.attachmentIsPendingUpload(attachment),
                ))
            ) {
              return yield* failure(
                "invalid_request",
                "Queued assistant sends with native owner consent accept pending attachment uploads.",
              );
            }
            const learningSend =
              learningId !== undefined &&
              scope.thread === undefined &&
              consent?.audience === "owner_dm" &&
              input.threadId.startsWith("work-learning-" + consent.binding.agent + "-") &&
              input.mcpServers?.length === 1;
            const messageId = learningSend
              ? MessageId.make(learningId)
              : MessageId.make(yield* stableId(scope.requestNamespace, "thread-send:message", key));
            const commandId = learningSend
              ? CommandId.make(input.threadId + ":" + key)
              : CommandId.make(yield* stableId(scope.requestNamespace, "thread-send:command", key));
            const send =
              attachments.length > 0 && effectiveStage
                ? effectiveStage
                : threadManagement.sendToThread;

            const result = yield* ThreadMcpServers.aroundDispatch(
              {
                scope,
                threadId: input.threadId,
                commandId,
                servers: input.mcpServers,
                cloudBrowserRelay: input.cloudBrowserRelay,
              },
              send({
                projectId: shell.projectId,
                commandId,
                threadId: input.threadId,
                ...(scope.thread === undefined ? {} : { senderThreadId: scope.thread.threadId }),
                ...(scope.thread === undefined && scope.client?.senderThread !== undefined
                  ? { linkedSender: scope.client.senderThread }
                  : {}),
                messageId,
                text: input.message,
                attachments,
                mode: effectiveMode,
                ...(requestedSelection === undefined ? {} : { modelSelection: requestedSelection }),
                ...(input.freshContext ? { freshContext: true } : {}),
                ...(input.outputSchema === undefined ? {} : { outputSchema: input.outputSchema }),
                createdBy: "agent",
                creationSource: "mcp",
              }).pipe(
                Effect.mapError((error) =>
                  isThreadManagementError(error)
                    ? threadManagementFailure(error)
                    : failure(
                        "orchestration_error",
                        `Unable to send to thread ${input.threadId}: ${error instanceof Error ? error.message : String(error)}`,
                      ),
                ),
              ),
              (topologyChanged) =>
                Effect.gen(function* () {
                  const latestShell = yield* threadManagement
                    .getThreadShell(input.threadId)
                    .pipe(Effect.mapError(threadManagementFailure));
                  if (latestShell === null) {
                    return yield* failure(
                      "thread_not_found",
                      `Thread ${input.threadId} was not found.`,
                    );
                  }
                  if (
                    latestShell.activeRunId !== null ||
                    effectiveMode === "steer" ||
                    effectiveMode === "restart"
                  ) {
                    return yield* makeAtumOrchestratorMcpFailure(
                      "thread_mcp_update_busy",
                      "Update thread MCP servers between turns.",
                    );
                  }
                  if (topologyChanged && !input.freshContext) {
                    const targetInstanceId = (requestedSelection ?? latestShell.modelSelection)
                      .instanceId;
                    const provider = (yield* providerRegistry.getProviders).find(
                      (candidate) => candidate.instanceId === targetInstanceId,
                    );
                    if (provider?.driver !== "claude") {
                      return yield* makeAtumOrchestratorMcpFailure(
                        "thread_mcp_fresh_context_required",
                        "Changing this provider's MCP server list requires freshContext.",
                      );
                    }
                  }
                }),
            );

            let confirmedModelSelection: ModelSelection | undefined;
            if (requestedSelection !== undefined) {
              if (!modelSelectionsEqual(result.run.modelSelection, requestedSelection)) {
                return yield* failure(
                  "model_unavailable",
                  `Dispatched run ${result.run.id} used ${result.run.modelSelection.instanceId}/${result.run.modelSelection.model} instead of requested ${requestedSelection.instanceId}/${requestedSelection.model}.`,
                );
              }
              confirmedModelSelection = result.run.modelSelection;
            }
            const nextPosition =
              input.returnNextPosition === true
                ? ((yield* threadManagement
                    .getTimelinePage(input.threadId, {
                      beforePosition: Number.POSITIVE_INFINITY,
                      limit: 1,
                      view: "activity",
                    })
                    .pipe(Effect.mapError(threadManagementFailure))).items.at(-1)?.position ?? null)
                : undefined;

            return {
              threadId: input.threadId,
              link: McpInvocationContext.threadLinkFor(scope, input.threadId, shell.title),
              runId: result.run.id,
              ...(result.run.delegatedTaskId === undefined
                ? {}
                : { taskId: result.run.delegatedTaskId }),
              status: result.run.status,
              delivery: result.delivery,
              ...(confirmedModelSelection === undefined
                ? {}
                : { modelSelection: confirmedModelSelection }),
              ...(nextPosition === undefined ? {} : { nextPosition }),
              ...(result.read === undefined ? {} : { read: result.read }),
            } as OrchestratorMcpThreadSendResult;
          })) as OrchestratorMcpService.OrchestratorMcpServiceShape["sendToThread"],
        waitForThread: Effect.fn("OrchestratorMcpService.atum.waitForThread")(function* (
          scope,
          rawInput,
        ) {
            const input = rawInput as AtumOrchestratorMcpThreadWaitInput;
            const isInlineWait =
              input.wakeOnInterimAfterPosition !== undefined ||
              input.includeInterims === true ||
              input.includeFinalMessage === true;
            if (!isInlineWait) {
              return yield* base.waitForThread(scope, input);
            }
            const validatedTimeout =
              scope.client?.linked === true
                ? Math.min(300_000, Math.max(1, input.timeoutMs ?? DEFAULT_INLINE_WAIT_TIMEOUT_MS))
                : yield* validateThreadWaitTimeoutMs(input.timeoutMs);
            const waitTimeoutMs = Math.min(
              MAX_INLINE_WAIT_TIMEOUT_MS,
              input.timeoutMs === undefined ? DEFAULT_INLINE_WAIT_TIMEOUT_MS : validatedTimeout,
            );
            // Run upstream wait with the capped inline timeout and optional wakeOnInterimAfterPosition.
            const waitEffect = base.waitForThread(scope, {
              ...input,
              timeoutMs: waitTimeoutMs,
            });
            const baseResult = yield* input.wakeOnInterimAfterPosition === undefined
              ? waitEffect
              : waitEffect.pipe(
                  Effect.provideService(
                    AtumWakeOnInterimAfterPosition,
                    input.wakeOnInterimAfterPosition,
                  ),
                );
            // Detect whether we woke early on an interim event: wait was not timedOut, yet the run
            // is still non-terminal (because workThreadManagementWrapper returned timedOut: false,
            // wokeOnInterim: true, and base.waitForThread preserved timedOut: false).
            const wokeOnInterim =
              didWakeOnInterim(
                baseResult as unknown as ThreadManagementService.ThreadManagementWaitResult,
              ) ||
              (input.wakeOnInterimAfterPosition !== undefined &&
                !baseResult.timedOut &&
                baseResult.runId !== null &&
                !ThreadManagementService.isTerminalRunStatus(
                  baseResult.status as Parameters<
                    typeof ThreadManagementService.isTerminalRunStatus
                  >[0],
                ));

            const shouldReadInterims = input.includeInterims === true || wokeOnInterim;
            let interims: ReadonlyArray<OrchestratorMcpThreadTimelineItem> | undefined;
            let nextPosition: number | null | undefined;
            if (shouldReadInterims) {
              const relevantRows: Array<
                Effect.Success<ReturnType<typeof threadManagement.getTimelinePage>>["items"][number]
              > = [];
              let lastTimelinePosition: number | undefined;
              if (input.wakeOnInterimAfterPosition !== undefined) {
                let scanAfter = input.wakeOnInterimAfterPosition;
                for (let pageIndex = 0; pageIndex < 128; pageIndex++) {
                  const timeline = yield* threadManagement
                    .getTimelinePage(input.threadId, {
                      afterPosition: scanAfter,
                      limit: 64,
                      view: "activity",
                    })
                    .pipe(Effect.mapError(threadManagementFailure));
                  if (timeline.items.length === 0) break;
                  let reachedLimit = false;
                  for (const row of timeline.items) {
                    lastTimelinePosition = row.position;
                    if (row.item.type === "user_message") continue;
                    if (
                      baseResult.runId !== null &&
                      row.item.runId !== null &&
                      row.item.runId !== baseResult.runId
                    ) {
                      continue;
                    }
                    relevantRows.push(row);
                    if (relevantRows.length >= MAX_WAIT_INLINE_INTERIMS) {
                      reachedLimit = true;
                      break;
                    }
                  }
                  const lastPos = timeline.items.at(-1)!.position;
                  if (reachedLimit || !timeline.hasMore || lastPos <= scanAfter) break;
                  scanAfter = lastPos;
                }
              } else {
                const timeline = yield* threadManagement
                  .getTimelinePage(input.threadId, {
                    beforePosition: Number.POSITIVE_INFINITY,
                    limit: MAX_WAIT_INLINE_INTERIMS,
                    view: "activity",
                  })
                  .pipe(Effect.mapError(threadManagementFailure));
                lastTimelinePosition = timeline.items.at(-1)?.position;
                for (const row of timeline.items) {
                  if (row.item.type === "user_message") continue;
                  if (
                    baseResult.runId !== null &&
                    row.item.runId !== null &&
                    row.item.runId !== baseResult.runId
                  ) {
                    continue;
                  }
                  relevantRows.push(row);
                }
              }
              interims = relevantRows.map((row) => {
                const rawText = turnItemText(row.item);
                const truncatedText =
                  rawText !== null && rawText.length > DEFAULT_THREAD_ITEM_MAX_CHARS
                    ? rawText.slice(0, DEFAULT_THREAD_ITEM_MAX_CHARS)
                    : rawText;
                return {
                  position: row.position,
                  visibility: row.visibility,
                  sourceThreadId: row.sourceThreadId,
                  itemId: row.sourceItemId,
                  runId: row.item.runId,
                  messageId:
                    row.item.type === "user_message" || row.item.type === "assistant_message"
                      ? row.item.messageId
                      : null,
                  createdBy: null,
                  creationSource: null,
                  type: row.item.type,
                  ...(row.item.type === "assistant_message" && row.item.phase
                    ? { phase: row.item.phase }
                    : {}),
                  status: row.item.status,
                  title: row.item.title,
                  text: truncatedText,
                  textTruncated: rawText !== null && rawText.length > DEFAULT_THREAD_ITEM_MAX_CHARS,
                  nextTextOffset:
                    rawText !== null && rawText.length > DEFAULT_THREAD_ITEM_MAX_CHARS
                      ? DEFAULT_THREAD_ITEM_MAX_CHARS
                      : null,
                  updatedAt: DateTime.formatIso(row.item.updatedAt),
                } as OrchestratorMcpThreadTimelineItem;
              });
              nextPosition =
                lastTimelinePosition ??
                (input.wakeOnInterimAfterPosition !== undefined &&
                input.wakeOnInterimAfterPosition >= 0
                  ? input.wakeOnInterimAfterPosition
                  : null);
            }

            let finalMessage: OrchestratorMcpThreadWaitFinalMessage | null | undefined;
            const terminalStatus = baseResult.resultRun?.status ?? baseResult.status;
            const isTerminal =
              !baseResult.timedOut &&
              !wokeOnInterim &&
              baseResult.runId !== null &&
              ThreadManagementService.isTerminalRunStatus(
                terminalStatus as Parameters<typeof ThreadManagementService.isTerminalRunStatus>[0],
              );
            const finalRunId =
              input.includeFinalMessage === true && isTerminal
                ? (baseResult.resultRun?.runId ?? baseResult.runId)
                : null;
            if (input.includeFinalMessage === true && isTerminal && terminalStatus === "failed") {
              finalMessage = null;
            } else if (finalRunId !== null) {
              type TimelineRow = Effect.Success<
                ReturnType<typeof threadManagement.getTimelinePage>
              >["items"][number];
              let bestFinalPhaseRow: TimelineRow | undefined;
              let bestUnphasedCompletedRow: TimelineRow | undefined;
              let scanBefore = Number.POSITIVE_INFINITY;
              for (let pageIndex = 0; pageIndex < 8; pageIndex++) {
                const messagePage = yield* threadManagement
                  .getTimelinePage(input.threadId, {
                    beforePosition: scanBefore,
                    limit: 32,
                    view: "messages",
                  })
                  .pipe(Effect.mapError(threadManagementFailure));
                if (messagePage.items.length === 0) break;
                for (let i = messagePage.items.length - 1; i >= 0; i--) {
                  const row = messagePage.items[i]!;
                  if (row.item.type !== "assistant_message" || row.item.runId !== finalRunId) {
                    continue;
                  }
                  if (row.item.phase === "final_answer") {
                    bestFinalPhaseRow = row;
                    break;
                  }
                  if (
                    bestUnphasedCompletedRow === undefined &&
                    row.item.phase === undefined &&
                    row.item.status === "completed"
                  ) {
                    bestUnphasedCompletedRow = row;
                  }
                }
                if (bestFinalPhaseRow !== undefined) break;
                const firstPos = messagePage.items[0]!.position;
                if (!messagePage.hasEarlier || firstPos >= scanBefore) break;
                scanBefore = firstPos;
              }
              const finalRow = bestFinalPhaseRow ?? bestUnphasedCompletedRow;
              if (finalRow !== undefined && finalRow.item.type === "assistant_message") {
                const truncated = truncateTextToUtf8Bytes(
                  turnItemText(finalRow.item) ?? "",
                  MAX_INLINE_FINAL_MESSAGE_BYTES,
                );
                finalMessage = {
                  itemId: finalRow.sourceItemId,
                  messageId: finalRow.item.messageId,
                  runId: finalRow.item.runId,
                  position: finalRow.position,
                  text: truncated.text,
                  textTruncated: truncated.truncated,
                  nextTextOffset: truncated.nextOffset,
                  updatedAt: DateTime.formatIso(finalRow.item.updatedAt),
                };
              } else {
                finalMessage = null;
              }
            }
            if (
              nextPosition === undefined &&
              (input.wakeOnInterimAfterPosition !== undefined || input.includeFinalMessage === true)
            ) {
              const latestActivity = yield* threadManagement
                .getTimelinePage(input.threadId, {
                  beforePosition: Number.POSITIVE_INFINITY,
                  limit: 1,
                  view: "activity",
                })
                .pipe(Effect.mapError(threadManagementFailure));
              nextPosition = latestActivity.items.at(-1)?.position ?? null;
            }

            return {
              ...baseResult,
              ...(wokeOnInterim ? { wokeOnInterim: true } : {}),
              ...(interims === undefined ? {} : { interims }),
              ...(nextPosition === undefined ? {} : { nextPosition }),
              ...(finalMessage === undefined ? {} : { finalMessage }),
            } as OrchestratorMcpThreadWaitResult;
          }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
