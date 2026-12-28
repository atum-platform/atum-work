import {
  canonicalJsonDigest,
  type CompanyWorkActor,
  type OrchestrationV2Run,
  type RunId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";

import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import {
  cancelledBeforeStart,
  latestRestartContinuation,
  neverStarted,
} from "../orchestration-v2/RestartBackgroundNote.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import {
  AtumPendingCompanyActor,
  AtumWakeOnInterimAfterPosition,
} from "./workOrchestrationContext.ts";

export { AtumPendingCompanyActor, AtumWakeOnInterimAfterPosition };

export type AtumThreadManagementSendInput = ThreadManagementService.ThreadManagementSendInput & {
  readonly companyActor?: CompanyWorkActor | undefined;
};

export type AtumThreadManagementWaitResult = ThreadManagementService.ThreadManagementWaitResult & {
  readonly wokeOnInterim?: boolean;
};

// The upstream MCP result omits the wake reason. Keep it local to this wait, including
// for a question or submitted output that settles the wait while its run is still active.
export const AtumWaitCapture = Context.Reference<
  { result?: AtumThreadManagementWaitResult } | undefined
>("t3/atum/WaitCapture", { defaultValue: () => undefined });

export const didWakeOnInterim = (
  result: ThreadManagementService.ThreadManagementWaitResult,
): boolean => (result as AtumThreadManagementWaitResult).wokeOnInterim === true;

export const sendToThreadWithCompanyActor = (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  input: AtumThreadManagementSendInput,
) =>
  threads
    .sendToThread(input as ThreadManagementService.ThreadManagementSendInput)
    .pipe(Effect.provideService(AtumPendingCompanyActor, input.companyActor));

const isTerminalRunStatus = (status: OrchestrationV2Run["status"]) =>
  status === "completed" ||
  status === "failed" ||
  status === "interrupted" ||
  status === "cancelled";

const latestUnheldRun = (runs: ReadonlyArray<OrchestrationV2Run>): OrchestrationV2Run | null => {
  for (let index = runs.length - 1; index >= 0; index -= 1) {
    const run = runs[index]!;
    if (run.status !== "queued" || run.queueHeld !== true) return run;
  }
  return runs.at(-1) ?? null;
};

/**
 * Wraps `ThreadManagementService` so `waitForThread` honors `AtumWakeOnInterimAfterPosition`
 * (waking early with `wokeOnInterim: true` when non-user activity/commentary appears past the
 * caller's timeline cursor while the run is still active) without touching upstream
 * `ThreadManagementService.ts`.
 */
export const wrapThreadManagementServiceForAtum = <E, R>(
  baseLayer: Layer.Layer<ThreadManagementService.ThreadManagementService, E, R>,
) =>
  Layer.effect(
    ThreadManagementService.ThreadManagementService,
    Effect.gen(function* () {
      const base = yield* ThreadManagementService.ThreadManagementService;
      const orchestrator = yield* Orchestrator.OrchestratorV2;

      const waitWithInterim = Effect.fn("ThreadManagementService.atum.waitForThread")(function* (
        input: ThreadManagementService.ThreadManagementWaitInput,
        wakeAfterPosition: number,
      ): Effect.fn.Return<
        AtumThreadManagementWaitResult,
        ThreadManagementService.ThreadManagementError
      > {
        const loadError = (cause: unknown) =>
          new ThreadManagementService.ThreadManagementProjectionLoadError({
            projectId: input.projectId,
            threadId: input.threadId,
            cause,
          });

        const afterSequence = yield* orchestrator
          .getThreadEventSequence(input.threadId)
          .pipe(Effect.mapError(loadError));

        const readRunsWith = (runIds: ReadonlyArray<RunId> | undefined) =>
          base
            .getProjectThreadRecords(
              input,
              ["runs"],
              runIds === undefined ? undefined : { runIds, includeRestartContinuations: true },
            )
            .pipe(Effect.map(({ runs }) => runs));

        let steeredIntoRunId: RunId | undefined;
        const readRuns = Effect.gen(function* () {
          if (steeredIntoRunId !== undefined && input.runId !== undefined) {
            return yield* readRunsWith([input.runId, steeredIntoRunId]);
          }
          const runs = yield* readRunsWith(input.runId === undefined ? undefined : [input.runId]);
          const requested = runs.find((candidate) => candidate.id === input.runId);
          if (requested === undefined || requested.status !== "cancelled") return runs;
          const { messages } = yield* base.getProjectThreadRecords(input, ["messages"], {
            messageIds: [requested.userMessageId],
          });
          const movedTo = messages[0]?.runId;
          if (movedTo == null || movedTo === requested.id) return runs;
          steeredIntoRunId = movedTo;
          return yield* readRunsWith([requested.id, movedTo]);
        });

        const runs = yield* readRuns;
        const selectedRun =
          input.runId === undefined
            ? (latestUnheldRun(runs) ?? undefined)
            : runs.find((candidate) => candidate.id === input.runId);
        if (input.runId !== undefined && selectedRun === undefined) {
          return yield* new ThreadManagementService.ThreadManagementRunNotFoundError({
            threadId: input.threadId,
            runId: input.runId,
          });
        }
        if (selectedRun === undefined) {
          return { threadId: input.threadId, run: null, timedOut: false };
        }

        let targetRunId = selectedRun.id;
        let interimCursor = wakeAfterPosition;

        const hasInterimActivity = Effect.fnUntraced(function* (runId: RunId) {
          let scanAfter = interimCursor;
          let sawPotentialUpdate = false;
          for (let pageIndex = 0; pageIndex < 128; pageIndex++) {
            const page = yield* orchestrator
              .getTimelinePage(input.threadId, {
                afterPosition: scanAfter,
                limit: 64,
                view: "activity",
              })
              .pipe(Effect.mapError(loadError));
            if (page.items.length === 0) return false;
            for (const row of page.items) {
              const { item } = row;
              const permanentlyNonQualifying =
                item.type === "user_message" || (item.runId !== null && item.runId !== runId);
              if (permanentlyNonQualifying) {
                if (!sawPotentialUpdate) {
                  interimCursor = row.position;
                }
                continue;
              }
              if (item.type === "assistant_message") {
                if (item.text.trim().length > 0 || item.status === "completed") {
                  return true;
                }
                sawPotentialUpdate = true;
                continue;
              }
              return true;
            }
            const lastPos = page.items.at(-1)!.position;
            if (!page.hasMore || lastPos <= scanAfter) return false;
            scanAfter = lastPos;
          }
          return false;
        });

        const evaluate = Effect.fnUntraced(function* (
          currentRuns: ReadonlyArray<OrchestrationV2Run>,
        ) {
          const found = currentRuns.find((candidate) => candidate.id === targetRunId);
          if (found === undefined) {
            return yield* new ThreadManagementService.ThreadManagementRunNotFoundError({
              threadId: input.threadId,
              runId: targetRunId,
            });
          }
          const current =
            found.id === input.runId && steeredIntoRunId !== undefined
              ? (currentRuns.find((candidate) => candidate.id === steeredIntoRunId) ?? found)
              : input.runId === undefined && found.status === "cancelled"
                ? (latestUnheldRun(
                    currentRuns.filter((candidate) => candidate.ordinal <= found.ordinal),
                  ) ?? found)
                : found;
          targetRunId = current.id;
          const run = latestRestartContinuation(currentRuns, current);
          const pending =
            isTerminalRunStatus(run.status) &&
            (yield* orchestrator.restartContinuationPending(run));
          const owesOutput =
            input.untilOutput === true &&
            run.status === "completed" &&
            run.outputSchema !== undefined &&
            run.output === undefined &&
            !cancelledBeforeStart(run) &&
            !neverStarted(run);
          const settled =
            (isTerminalRunStatus(run.status) && !pending && !owesOutput) ||
            (input.untilStarted === true && run.status !== "queued");

          if (input.questionCursor !== undefined && !settled) {
            const { runtimeRequests } = yield* base.getProjectThreadRecords(input, [
              "runtimeRequests",
            ]);
            const pendingQuestionRequestIds = runtimeRequests
              .filter((req) => req.status === "pending" && req.kind === "user_input")
              .map((req) => req.id)
              .toSorted();
            if (canonicalJsonDigest(pendingQuestionRequestIds) !== input.questionCursor) {
              return {
                run,
                pending,
                settled: true,
                wokeOnInterim: false,
                pendingQuestionRequestIds,
              };
            }
          }

          const wokeOnInterim = !settled && (yield* hasInterimActivity(run.id));
          return { run, pending, settled, wokeOnInterim };
        });

        const settledResult = (
          current: Effect.Success<ReturnType<typeof evaluate>>,
        ): AtumThreadManagementWaitResult => ({
          threadId: input.threadId,
          run: current.run,
          timedOut: !current.settled && !current.wokeOnInterim,
          ...(current.wokeOnInterim ? { wokeOnInterim: true } : {}),
          ...("pendingQuestionRequestIds" in current &&
          current.pendingQuestionRequestIds !== undefined
            ? { pendingQuestionRequestIds: current.pendingQuestionRequestIds }
            : {}),
        });

        const initial = yield* evaluate(runs);
        if (initial.settled || initial.wokeOnInterim) return settledResult(initial);

        const wait = Stream.merge(
          Stream.mergeAll(
            (
              [
                "run.updated",
                "thread.deleted",
                ...(input.questionCursor === undefined
                  ? []
                  : (["runtime-request.updated"] as const)),
                ...(input.untilOutput === true ? (["run.output-submitted"] as const) : []),
                "turn-item.updated",
                "message.updated",
              ] as const
            ).map((eventType) =>
              orchestrator.streamStoredEventsFrom({
                threadId: input.threadId,
                afterSequence,
                eventType,
              }),
            ),
            { concurrency: "unbounded" },
          ).pipe(
            Stream.mapError(loadError),
            Stream.filter(
              (stored) =>
                stored.event.type !== "run.updated" ||
                stored.event.payload.id === targetRunId ||
                (input.runId === undefined && stored.event.payload.ordinal < selectedRun.ordinal) ||
                stored.event.payload.restartContinuationOfRunId !== undefined,
            ),
          ),
          initial.pending
            ? Stream.fromEffect(orchestrator.awaitRestartContinuation(initial.run))
            : Stream.empty,
        ).pipe(
          Stream.mapEffect(() => readRuns.pipe(Effect.flatMap(evaluate))),
          Stream.filter((current) => current.settled || current.wokeOnInterim),
          Stream.runHead,
          Effect.timeoutOption(Duration.millis(Math.max(1, input.timeoutMs))),
        );

        const waited = Option.flatten(yield* wait);
        if (Option.isSome(waited)) return settledResult(waited.value);
        return settledResult(yield* readRuns.pipe(Effect.flatMap(evaluate)));
      });

      return ThreadManagementService.ThreadManagementService.of({
        ...base,
        waitForThread: (input) =>
          Effect.flatMap(AtumWakeOnInterimAfterPosition, (wakeAfterPosition) =>
            wakeAfterPosition === undefined || input.untilDelegatedWorkSettled === true
              ? base.waitForThread(input)
              : waitWithInterim(input, wakeAfterPosition).pipe(
                  Effect.tap((result) =>
                    Effect.map(AtumWaitCapture, (capture) => {
                      if (capture) capture.result = result;
                    }),
                  ),
                ),
          ),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
