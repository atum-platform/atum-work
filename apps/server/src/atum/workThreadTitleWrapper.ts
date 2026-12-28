import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { resolveAtumWorkProjectSettings } from "@t3tools/shared/workSettings";
import { AtumWorkSettingsService, getAtumWorkSettingsOrDefault } from "./atumWorkSettingsService.ts";
import {
  CommandId,
  type ChatAttachment,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type RunId,
  TextGenerationError,
  type ThreadId,
} from "@t3tools/contracts";
import { timeoutResponse } from "@t3tools/provider-core/server/textGenerationOperations";
import { formatThreadTitleContext } from "@t3tools/provider-core/server/threadTitleContext";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import {
  forkInheritedRunOrdinals,
  ProjectionStoreThreadNotFoundError,
} from "../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as ThreadTitleRegenerationService from "../orchestration-v2/ThreadTitleRegenerationService.ts";
import { isUntitledThreadTitle } from "../orchestration-v2/workUntitledThreadTitle.ts";
import * as WorkFileWriter from "../project/WorkFileWriter.ts";
import * as WorkPanelService from "../project/WorkPanelService.ts";
import { renameWorkStarterForTitle } from "../project/workStarterRename.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import { generateAtumThreadTitle } from "./textGenerationWrapper.ts";

const DETERMINISTIC_FALLBACK_MAX_WORDS = 8;
const DETERMINISTIC_FALLBACK_MAX_CHARS = 80;

/**
 * Deterministic title fallback (first 8 words, trimmed at word boundary) used when title model
 * generation fails or returns a placeholder on an untitled thread so no session stays
 * "New thread" / "Untitled" after its first turn.
 */
export function deriveDeterministicFallbackThreadTitle(
  message: string,
  attachments?: ReadonlyArray<Pick<ChatAttachment, "name">>,
): string | undefined {
  const cleanedLine = message
    .replace(/\r\n/gu, "\n")
    .split("\n")
    .map((line) =>
      line
        .trim()
        .replace(/^(?:#{1,6}\s+|[-*+]\s+|>\s+|\d+\.\s+)/u, "")
        .replace(/`+/gu, "")
        .trim(),
    )
    .filter(Boolean)
    .join(" ");

  let candidate = cleanedLine ?? "";
  if (candidate.length === 0 && attachments !== undefined && attachments.length > 0) {
    const firstName = attachments[0]?.name.trim() ?? "";
    const base = firstName.split(/[\\/]/u).at(-1) ?? "";
    const dot = base.lastIndexOf(".");
    const stem = dot > 0 ? base.slice(0, dot) : base;
    candidate = stem.replace(/[_-]+/gu, " ").trim();
  }
  const words = candidate
    .replace(/\s+/gu, " ")
    .trim()
    .split(" ")
    .filter((word) => word.length > 0)
    .slice(0, DETERMINISTIC_FALLBACK_MAX_WORDS);
  if (words.length === 0) return undefined;

  let joined = words
    .join(" ")
    .replace(/[,;:]+$/u, "")
    .trim();
  if (joined.length > DETERMINISTIC_FALLBACK_MAX_CHARS) {
    const slice = joined.slice(0, DETERMINISTIC_FALLBACK_MAX_CHARS);
    const lastSpace = slice.lastIndexOf(" ");
    joined = (lastSpace > 0 ? slice.slice(0, lastSpace) : slice).replace(/[,;:]+$/u, "").trim();
  }
  if (joined.length === 0 || isUntitledThreadTitle(joined)) return undefined;
  return joined;
}

type Outcome =
  | { readonly status: "renamed"; readonly title: string }
  | { readonly status: "unchanged" }
  | { readonly status: "failed"; readonly message: string };

const MAX_FAILURE_MESSAGE_LENGTH = 300;
const INITIAL_TITLE_TIMEOUT = "45 seconds";
const isTextGenerationError = Schema.is(TextGenerationError);
const isProjectionStoreThreadNotFoundError = Schema.is(ProjectionStoreThreadNotFoundError);
const PROVIDER_REFUSAL = /\b(?:40[13]|forbidden|unauthori[sz]ed|quota|usage limit)\b/iu;

const isRetryableFailure = (error: unknown) =>
  !(isTextGenerationError(error) && PROVIDER_REFUSAL.test(error.detail));

function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  const output = isTextGenerationError(error) ? error.detail.trimEnd() : "";
  if (output.length === 0) return "Title generation failed.";
  const detail = output.slice(output.lastIndexOf("\n") + 1).trimStart();
  if (detail.length <= MAX_FAILURE_MESSAGE_LENGTH) return detail;
  const keep = MAX_FAILURE_MESSAGE_LENGTH - 1;
  const last = detail.charCodeAt(keep - 1);
  const end = keep - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
  return `${detail.slice(0, end)}…`;
}

const makeAtumThreadTitleRegeneration = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const workFileWriter = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkFileWriter.WorkFileWriter),
  );
  const workPanel = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkPanelService.WorkPanelService),
  );
  const workSettingsService = yield* Effect.serviceOption(AtumWorkSettingsService);
  const readWorkSettings = getAtumWorkSettingsOrDefault.pipe(
    Option.isSome(workSettingsService)
      ? Effect.provideService(AtumWorkSettingsService, workSettingsService.value)
      : (eff) => eff,
  );

  const complete = (input: {
    readonly threadId: ThreadId;
    readonly requestId: CommandId;
    readonly kind: { readonly type: "initial" | "regenerate" };
    readonly outcome: Outcome;
  }) =>
    threads
      .dispatch({
        type: "thread.title.regeneration.complete",
        commandId: CommandId.make(`${input.requestId}:title-complete`),
        threadId: input.threadId,
        requestId: input.requestId,
        ...(input.outcome.status === "renamed" ? { title: input.outcome.title } : {}),
        ...(input.kind.type === "regenerate"
          ? {
              outcome: {
                status: input.outcome.status,
                ...(input.outcome.status === "failed" ? { message: input.outcome.message } : {}),
              },
            }
          : {}),
      })
      .pipe(Effect.asVoid);

  const messagesThroughRun = Effect.fn("ThreadTitleRegenerationService.atum.messagesThroughRun")(
    function* (threadId: ThreadId, runId: RunId, forkCreatedAt: DateTime.Utc) {
      const source = yield* threads.getThreadRecords(threadId, ["messages", "runs"], {
        messageRoles: ["user", "assistant"],
      });
      const ordinals = forkInheritedRunOrdinals(source.runs, forkCreatedAt);
      const forkOrdinal = ordinals.get(runId);
      if (forkOrdinal === undefined) return undefined;
      const messages = source.messages.filter((message) => {
        if (message.streaming) return false;
        if (message.runId === null) return source.thread.historyOrigin === "v1_import";
        return (ordinals.get(message.runId) ?? Infinity) <= forkOrdinal;
      });
      return { thread: source.thread, messages };
    },
  );

  const forkSource = Effect.fn("ThreadTitleRegenerationService.atum.forkSource")(function* (
    thread: OrchestrationV2AppThread,
  ) {
    let title: string | undefined;
    const history: Array<ReadonlyArray<OrchestrationV2ConversationMessage>> = [];
    const seen = new Set([thread.id]);
    let current = thread;
    while (
      current.forkedFrom?.type === "run" &&
      current.lineage.sideChat !== true &&
      !seen.has(current.forkedFrom.threadId)
    ) {
      const { threadId, runId } = current.forkedFrom;
      seen.add(threadId);
      const source = yield* messagesThroughRun(threadId, runId, current.createdAt);
      if (source === undefined) break;
      history.push(source.messages);
      title ??= source.thread.title;
      current = source.thread;
    }
    const context = formatThreadTitleContext(history.reverse().flat());
    return title === undefined || context.message.length === 0
      ? undefined
      : { title, history: context.message };
  });

  const execute: ThreadTitleRegenerationService.ThreadTitleRegenerationService["Service"]["execute"] =
    Effect.fn("ThreadTitleRegenerationService.atum.execute")(function* (input) {
      let deterministicFallbackTitle: string | undefined;
      const outcome: Outcome | { readonly status: "stale" } = yield* Effect.gen(function* () {
        const projection = yield* threads.getThreadRecords(
          input.threadId,
          ["messages"],
          input.kind.type === "initial"
            ? { messageIds: [input.kind.messageId] }
            : { messageRoles: ["user", "assistant"] },
        );
        if (projection.thread.titleRegeneration?.requestId !== input.requestId) {
          return { status: "stale" as const };
        }

        const project = yield* projects.get(projection.thread.projectId);
        if (Option.isNone(project)) {
          return {
            status: "failed" as const,
            message: "This thread's project no longer exists.",
          };
        }

        let context: {
          readonly message: string;
          readonly attachments: ReadonlyArray<ChatAttachment>;
        };
        if (input.kind.type === "initial") {
          const messageId = input.kind.messageId;
          const message = projection.messages.find(
            (candidate) => candidate.id === messageId && !candidate.streaming,
          );
          context =
            message === undefined
              ? { message: "", attachments: [] }
              : {
                  message: isAttachmentOnlyBootstrapPrompt(message.text) ? "" : message.text,
                  attachments: message.attachments,
                };
        } else {
          context = formatThreadTitleContext(
            projection.messages.filter((message) => !message.streaming),
          );
        }
        const settings = resolveProjectSettings(
          yield* serverSettings.getSettings,
          projection.thread.projectId,
        ).settings;
        const work =
          resolveAtumWorkProjectSettings(yield* readWorkSettings, projection.thread.projectId)
            .atumSurfaceMode === "work";
        const artifactTitle = projection.thread.titleRegeneration.workArtifactTitle;
        if (artifactTitle !== undefined && !work) return { status: "unchanged" as const };
        if (artifactTitle !== undefined) {
          deterministicFallbackTitle = artifactTitle;
          context = {
            ...context,
            message: `${context.message}\n\nPrimary artifact produced: "${artifactTitle}"`.trim(),
          };
        } else if (
          work &&
          projection.thread.titleRenamed !== true &&
          (input.kind.type === "initial" || isUntitledThreadTitle(projection.thread.title))
        ) {
          const first = projection.messages
            .filter((message) => message.role === "user" && !message.streaming)
            .toSorted(
              (a, b) => DateTime.toEpochMillis(a.createdAt) - DateTime.toEpochMillis(b.createdAt),
            )[0];
          if (first) {
            deterministicFallbackTitle =
              deriveDeterministicFallbackThreadTitle(
                isAttachmentOnlyBootstrapPrompt(first.text) ? "" : first.text,
                first.attachments,
              ) ?? "Work session";
          }
        }
        const inherited = yield* forkSource(projection.thread).pipe(
          Effect.catchTags({
            OrchestratorProjectionError: (error) =>
              isProjectionStoreThreadNotFoundError(error.cause)
                ? Effect.undefined
                : Effect.fail(error),
          }),
        );
        if (
          context.message.length === 0 &&
          context.attachments.length === 0 &&
          inherited === undefined
        ) {
          return {
            status: "failed" as const,
            message: "This thread has no messages to title yet.",
          };
        }
        const worktreePath = projection.thread.worktreePath;
        const worktreeExists =
          worktreePath !== null &&
          (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
        const result = yield* generateAtumThreadTitle(textGeneration, {
          cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
          message: context.message,
          projectTitle: project.value.title,
          attachments: context.attachments,
          ...(input.kind.type === "regenerate" ? { previousTitle: projection.thread.title } : {}),
          ...(inherited === undefined ? {} : { forkSource: inherited }),
          instructions:
            artifactTitle === undefined
              ? settings.threadTitleInstructions
              : [
                  settings.threadTitleInstructions,
                  `Name this session cleanly after its settled artifact ("${artifactTitle}").`,
                ]
                  .filter(Boolean)
                  .join("\n"),
          modelSelection: settings.textGenerationModelSelection,
          threadModelSelection: projection.thread.modelSelection,
          projectId: projection.thread.projectId,
        });
        const generatedTitle = result.title.trim();
        if (
          generatedTitle === "New thread" ||
          (work && (generatedTitle.length === 0 || isUntitledThreadTitle(generatedTitle)))
        ) {
          if (deterministicFallbackTitle !== undefined) {
            return { status: "renamed" as const, title: deterministicFallbackTitle };
          }
          return { status: "unchanged" as const };
        }
        return input.kind.type === "regenerate" && generatedTitle === projection.thread.title.trim()
          ? { status: "unchanged" as const }
          : { status: "renamed" as const, title: result.title };
      }).pipe(
        Effect.retry({
          times: input.kind.type === "initial" ? 2 : 0,
          schedule: Schedule.exponential("2 seconds"),
          while: isRetryableFailure,
        }),
        timeoutResponse({
          operation: "generateThreadTitle",
          responseTimeout: input.kind.type === "initial" ? INITIAL_TITLE_TIMEOUT : undefined,
        }),
        Effect.catchCause((cause) =>
          Cause.hasInterruptsOnly(cause)
            ? Effect.interrupt
            : Effect.logWarning("Thread title generation failed", {
                threadId: input.threadId,
                requestId: input.requestId,
                cause,
              }).pipe(
                Effect.as(
                  deterministicFallbackTitle !== undefined
                    ? ({ status: "renamed" as const, title: deterministicFallbackTitle } as const)
                    : ({ status: "failed" as const, message: failureMessage(cause) } as const),
                ),
              ),
        ),
      );

      if (outcome.status === "stale") {
        return;
      }
      yield* complete({ ...input, outcome });
      if (outcome.status === "renamed" && workFileWriter !== undefined) {
        yield* Effect.gen(function* () {
          const shell = yield* threads.getThreadShell(input.threadId);
          if (shell === null || shell.deletedAt !== null) return;
          if (
            resolveAtumWorkProjectSettings(yield* readWorkSettings, shell.projectId)
              .atumSurfaceMode !== "work"
          ) {
            return;
          }
          let workspaceRoot = shell.worktreePath;
          if (workspaceRoot === null) {
            const project = yield* projects.get(shell.projectId);
            workspaceRoot = Option.isSome(project) ? project.value.workspaceRoot : null;
          }
          if (workspaceRoot === null) return;
          yield* renameWorkStarterForTitle({
            threadId: input.threadId,
            workspaceRoot,
            sessionTitle: outcome.title,
            workFileWriter,
            workPanel,
          });
        }).pipe(Effect.ignore);
      }
    });

  return ThreadTitleRegenerationService.ThreadTitleRegenerationService.of({ execute });
});

/**
 * The native command receipt deduplicates concurrent settlements and survives restarts.
 * The outbox owns generation, so saving a document never waits for a title model.
 */
export const retitleForFirstArtifact = Effect.fn(
  "ThreadTitleRegenerationService.atum.retitleForFirstArtifact",
)(function* (
  threads: ThreadManagementService.ThreadManagementService["Service"],
  input: {
    readonly threadId: ThreadId;
    readonly artifactTitle: string;
  },
) {
  const title = input.artifactTitle.replace(/\s+/gu, " ").trim();
  if (!title || isUntitledThreadTitle(title)) return false;
  const result = yield* threads.dispatch({
    type: "thread.metadata.update",
    commandId: CommandId.make(`artifact-retitle:${input.threadId}:1`),
    threadId: input.threadId,
    regenerateTitle: true,
    workArtifactTitle: title,
  });
  return (
    !result.replayed &&
    result.storedEvents.some(({ event }) => event.type === "thread.metadata-updated")
  );
});

export const layerAtumThreadTitleRegeneration = Layer.effect(
  ThreadTitleRegenerationService.ThreadTitleRegenerationService,
  makeAtumThreadTitleRegeneration,
);
