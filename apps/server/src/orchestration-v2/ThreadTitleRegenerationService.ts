import { resolveProjectSettings } from "@t3tools/shared/projectSettings";
import { isAttachmentOnlyBootstrapPrompt } from "@t3tools/shared/composerContextReferences";
import {
  CommandId,
  type ChatAttachment,
  type MessageId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type RunId,
  type ServerSettingsError,
  TextGenerationError,
  type ThreadId,
} from "@t3tools/contracts";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import type * as DateTime from "effect/DateTime";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";
import * as Schema from "effect/Schema";

import * as ServerSettings from "../serverSettings.ts";
import * as TextGeneration from "../textGeneration/TextGeneration.ts";
import type { OrchestratorV2Error } from "./Orchestrator.ts";
import * as ProjectStore from "./ProjectStore.ts";
import { forkInheritedRunOrdinals, ProjectionStoreThreadNotFoundError } from "./ProjectionStore.ts";
import { isUntitledThreadTitle } from "./placeholderThreadTitle.ts";
import * as ThreadManagementService from "./ThreadManagementService.ts";

import { formatThreadTitleContext } from "@t3tools/provider-core/server/threadTitleContext";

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
    .find((line) => line.length > 0 && !line.startsWith("```"));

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
    joined = (lastSpace >= 12 ? slice.slice(0, lastSpace) : slice).replace(/[,;:]+$/u, "").trim();
  }
  if (joined.length === 0 || isUntitledThreadTitle(joined)) return undefined;
  return joined;
}

export class ThreadTitleRegenerationService extends Context.Service<
  ThreadTitleRegenerationService,
  {
    readonly execute: (input: {
      readonly threadId: ThreadId;
      readonly requestId: CommandId;
      readonly kind:
        | { readonly type: "initial"; readonly messageId: MessageId }
        | { readonly type: "regenerate" };
    }) => Effect.Effect<
      void,
      | OrchestratorV2Error
      | ProjectStore.ProjectStoreV2Error
      | ServerSettingsError
      | ThreadManagementService.ThreadManagementProviderInstanceDisabledError
    >;
    readonly retitleForFirstArtifact?: (input: {
      readonly threadId: ThreadId;
      readonly artifactTitle: string;
      readonly relativePath?: string;
    }) => Effect.Effect<
      boolean,
      | OrchestratorV2Error
      | ProjectStore.ProjectStoreV2Error
      | ServerSettingsError
      | ThreadManagementService.ThreadManagementProviderInstanceDisabledError
    >;
  }
>()("t3/orchestration-v2/ThreadTitleRegenerationService") {}

type Outcome =
  | { readonly status: "renamed"; readonly title: string }
  | { readonly status: "unchanged" }
  | { readonly status: "failed"; readonly message: string };

const MAX_FAILURE_MESSAGE_LENGTH = 300;
const isTextGenerationError = Schema.is(TextGenerationError);
const isProjectionStoreThreadNotFoundError = Schema.is(ProjectionStoreThreadNotFoundError);
// An auth, permission or quota refusal fails the same way on every attempt.
const PROVIDER_REFUSAL = /\b(?:40[13]|forbidden|unauthori[sz]ed|quota|usage limit)\b/iu;

const isRetryableFailure = (error: unknown) =>
  !(isTextGenerationError(error) && PROVIDER_REFUSAL.test(error.detail));

function failureMessage(cause: Cause.Cause<unknown>): string {
  const error = Cause.squash(cause);
  const lines = isTextGenerationError(error)
    ? error.detail
        .split("\n")
        .map((line) => line.trim())
        .filter((line) => line.length > 0)
    : [];
  const detail = lines.at(-1);
  if (detail === undefined) return "Title generation failed.";
  if (detail.length <= MAX_FAILURE_MESSAGE_LENGTH) return detail;
  const keep = MAX_FAILURE_MESSAGE_LENGTH - 1;
  const last = detail.charCodeAt(keep - 1);
  const end = keep - (last >= 0xd800 && last <= 0xdbff ? 1 : 0);
  return `${detail.slice(0, end)}…`;
}

const make = Effect.gen(function* () {
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectStore.ProjectStoreV2;
  const serverSettings = yield* ServerSettings.ServerSettingsService;
  const textGeneration = yield* TextGeneration.TextGeneration;
  const fileSystem = yield* FileSystem.FileSystem;
  const retitledArtifactThreads = new Set<ThreadId>();
  const ARTIFACT_RETITLE_REQUEST_PREFIX = "artifact-retitle:";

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

  const messagesThroughRun = Effect.fn("ThreadTitleRegenerationService.messagesThroughRun")(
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

  // A fork starts with no messages of its own, so its subject lives in the history it inherited.
  const forkSource = Effect.fn("ThreadTitleRegenerationService.forkSource")(function* (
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

  const execute: ThreadTitleRegenerationService["Service"]["execute"] = Effect.fn(
    "ThreadTitleRegenerationService.execute",
  )(function* (input) {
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
        return { status: "failed" as const, message: "This thread's project no longer exists." };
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
      if (
        input.kind.type === "initial" &&
        projection.thread.titleRenamed !== true &&
        isUntitledThreadTitle(projection.thread.title)
      ) {
        deterministicFallbackTitle = deriveDeterministicFallbackThreadTitle(
          context.message,
          context.attachments,
        );
      }
      // A deleted source should not cost the fork its title.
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
      const settings = resolveProjectSettings(
        yield* serverSettings.getSettings,
        projection.thread.projectId,
      ).settings;
      // Storage cleanup removes worktrees but keeps the path; CLIs cannot spawn in a missing cwd.
      const worktreePath = projection.thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const result = yield* textGeneration.generateThreadTitle({
        cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
        message: context.message,
        projectTitle: project.value.title,
        attachments: context.attachments,
        ...(input.kind.type === "regenerate" ? { previousTitle: projection.thread.title } : {}),
        ...(inherited === undefined ? {} : { forkSource: inherited }),
        instructions: settings.threadTitleInstructions,
        modelSelection: settings.textGenerationModelSelection,
        threadModelSelection: projection.thread.modelSelection,
        projectId: projection.thread.projectId,
      });
      const generatedTitle = result.title.trim();
      if (generatedTitle.length === 0 || isUntitledThreadTitle(generatedTitle)) {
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
  });

  const retitleForFirstArtifact: NonNullable<
    ThreadTitleRegenerationService["Service"]["retitleForFirstArtifact"]
  > = Effect.fn("ThreadTitleRegenerationService.retitleForFirstArtifact")(function* (input) {
    const cleanArtifactTitle = input.artifactTitle.replace(/\s+/gu, " ").trim();
    if (cleanArtifactTitle.length === 0 || isUntitledThreadTitle(cleanArtifactTitle)) {
      return false;
    }
    if (retitledArtifactThreads.has(input.threadId)) {
      return false;
    }
    const projection = yield* threads
      .getThreadRecords(input.threadId, ["messages"], {
        messageRoles: ["user", "assistant"],
      })
      .pipe(
        Effect.catchTags({
          OrchestratorProjectionError: (error) =>
            isProjectionStoreThreadNotFoundError(error.cause)
              ? Effect.succeed(null)
              : Effect.fail(error),
        }),
      );
    if (projection === null) return false;
    // Strictly preserve user-renamed titles.
    if (projection.thread.titleRenamed === true) {
      retitledArtifactThreads.add(input.threadId);
      return false;
    }
    // Durable once-per-thread guard across restarts.
    if (
      projection.thread.lastTitleRegeneration?.requestId.startsWith(
        ARTIFACT_RETITLE_REQUEST_PREFIX,
      ) === true
    ) {
      retitledArtifactThreads.add(input.threadId);
      return false;
    }
    retitledArtifactThreads.add(input.threadId);

    const requestId = CommandId.make(`${ARTIFACT_RETITLE_REQUEST_PREFIX}${input.threadId}:1`);
    yield* threads.dispatch({
      type: "thread.metadata.update",
      commandId: requestId,
      threadId: input.threadId,
      regenerateTitle: true,
    });

    const project = yield* projects.get(projection.thread.projectId);
    const context = formatThreadTitleContext(
      projection.messages.filter((message) => !message.streaming),
    );
    const artifactNote =
      input.relativePath !== undefined
        ? `Primary artifact produced: "${cleanArtifactTitle}" (${input.relativePath})`
        : `Primary artifact produced: "${cleanArtifactTitle}"`;
    const combinedMessage =
      context.message.length > 0 ? `${context.message}\n\n${artifactNote}` : artifactNote;

    let finalTitle = cleanArtifactTitle;
    if (Option.isSome(project)) {
      const settings = resolveProjectSettings(
        yield* serverSettings.getSettings,
        projection.thread.projectId,
      ).settings;
      const worktreePath = projection.thread.worktreePath;
      const worktreeExists =
        worktreePath !== null &&
        (yield* fileSystem.exists(worktreePath).pipe(Effect.orElseSucceed(() => false)));
      const generated = yield* textGeneration
        .generateThreadTitle({
          cwd: worktreeExists ? worktreePath : project.value.workspaceRoot,
          message: combinedMessage,
          projectTitle: project.value.title,
          attachments: context.attachments,
          previousTitle: projection.thread.title,
          instructions: [
            settings.threadTitleInstructions,
            `Name this session cleanly after its settled artifact ("${cleanArtifactTitle}").`,
          ]
            .filter((part): part is string => part !== undefined && part.trim().length > 0)
            .join("\n"),
          modelSelection: settings.textGenerationModelSelection,
          threadModelSelection: projection.thread.modelSelection,
          projectId: projection.thread.projectId,
        })
        .pipe(
          Effect.map((res) => res.title.trim()),
          Effect.catchCause((cause) =>
            Cause.hasInterruptsOnly(cause) ? Effect.interrupt : Effect.succeed(""),
          ),
        );
      if (generated.length > 0 && !isUntitledThreadTitle(generated)) {
        finalTitle = generated;
      }
    }

    const latest = yield* threads.getThreadRecords(input.threadId, []);
    if (
      latest.thread.titleRenamed === true ||
      latest.thread.titleRegeneration?.requestId !== requestId
    ) {
      return false;
    }
    yield* complete({
      threadId: input.threadId,
      requestId,
      kind: { type: "regenerate" },
      outcome: { status: "renamed", title: finalTitle },
    });
    return true;
  });

  return ThreadTitleRegenerationService.of({ execute, retitleForFirstArtifact });
});

export const layer = Layer.effect(ThreadTitleRegenerationService, make);
