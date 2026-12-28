import {
  type ActivePanelContext,
  type ModelSelection,
  type WorkDocumentFormat,
  type WorkStarterFile,
} from "@t3tools/contracts";
import { modelSelectionsEqual } from "@t3tools/shared/model";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Semaphore from "effect/Semaphore";

import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadMessageIntake from "../orchestration-v2/ThreadMessageIntake.ts";
import { UNTITLED_THREAD_TITLE } from "../orchestration-v2/workUntitledThreadTitle.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { prepareWorkStarter, workStarterFile } from "../project/workStarter.ts";
import { getActiveCompanyMode } from "./company/companyMode.ts";
import { assertPathInsideCompanyRoot } from "./company/companyProjectGuard.ts";
import {
  AtumPendingLaunchContext,
  type AtumPendingLaunchFlags,
} from "./workOrchestrationContext.ts";

export { AtumPendingLaunchContext, type AtumPendingLaunchFlags };

export function unattendedLaunchMatches(
  thread: { readonly unattended?: true | undefined; readonly modelSelection: ModelSelection },
  request: {
    readonly unattended?: true | undefined;
    readonly modelSelection?: ModelSelection | undefined;
  },
) {
  return (
    (!thread.unattended && !request.unattended) ||
    (thread.unattended === request.unattended &&
      request.modelSelection !== undefined &&
      modelSelectionsEqual(thread.modelSelection, request.modelSelection))
  );
}

export interface AtumThreadLaunchInitialMessage
  extends ThreadLaunchService.ThreadLaunchInitialMessage {
  readonly activePanelContext?: ActivePanelContext | undefined;
}

export interface AtumThreadLaunchInput extends Omit<
  ThreadLaunchService.ThreadLaunchInput,
  "initialMessage"
> {
  readonly hidden?: boolean;
  readonly unattended?: true;
  readonly cloudBrowserRelay?: true;
  readonly workFormat?: WorkDocumentFormat;
  readonly initialMessage?: AtumThreadLaunchInitialMessage;
}

export interface AtumThreadLaunchResult extends ThreadLaunchService.ThreadLaunchResult {
  readonly workStarter?: WorkStarterFile;
}

/**
 * Launches a thread through `ThreadLaunchService` while forwarding Atum-only launch fields
 * (`hidden`, `unattended`, `cloudBrowserRelay`, `workFormat`, `activePanelContext`) via Effect
 * context so upstream `ThreadLaunchService.ts` stays byte-identical to `v0.1.17`.
 */
export const launchAtumThread = Effect.fn("workThreadLaunch.launchAtumThread")(function* (
  service: ThreadLaunchService.ThreadLaunchService["Service"],
  input: AtumThreadLaunchInput,
) {
  const { hidden, unattended, cloudBrowserRelay, workFormat, initialMessage, ...rest } = input;
  const activePanelContext = initialMessage?.activePanelContext;
  const upstreamInput: ThreadLaunchService.ThreadLaunchInput = {
    ...rest,
    ...(workFormat === undefined ? {} : { title: UNTITLED_THREAD_TITLE }),
    ...(initialMessage === undefined
      ? {}
      : {
          initialMessage: {
            ...(initialMessage.messageId === undefined
              ? {}
              : { messageId: initialMessage.messageId }),
            ...(initialMessage.senderThreadId === undefined
              ? {}
              : { senderThreadId: initialMessage.senderThreadId }),
            text: initialMessage.text,
            attachments: initialMessage.attachments,
            ...(initialMessage.context === undefined ? {} : { context: initialMessage.context }),
            ...(initialMessage.outputSchema === undefined
              ? {}
              : { outputSchema: initialMessage.outputSchema }),
            ...(initialMessage.linkedSender === undefined
              ? {}
              : { linkedSender: initialMessage.linkedSender }),
          },
        }),
  };
  const flags: AtumPendingLaunchFlags = {
    ...(hidden === true ? { hidden: true } : {}),
    ...(unattended === true ? { unattended: true } : {}),
    ...(cloudBrowserRelay === true ? { cloudBrowserRelay: true } : {}),
    ...(activePanelContext === undefined ? {} : { activePanelContext }),
    ...(workFormat === undefined ? {} : { workFormat }),
  };
  const starterResultRef: { workStarter?: WorkStarterFile } = {};
  const result = yield* service
    .launch(upstreamInput)
    .pipe(
      Effect.provideService(AtumPendingLaunchContext, flags),
      Effect.provideService(AtumLaunchStarterCapture, starterResultRef),
    );
  return {
    ...result,
    ...(starterResultRef.workStarter === undefined
      ? {}
      : { workStarter: starterResultRef.workStarter }),
  } satisfies AtumThreadLaunchResult;
});

/**
 * Like `launchAtumThread`, routing through `ThreadMessageIntake.launchThread` so pending
 * attachment uploads are validated and claimed before launch.
 */
export const launchAtumThreadIntake = Effect.fn("workThreadLaunch.launchAtumThreadIntake")(
  function* (input: AtumThreadLaunchInput) {
    const { hidden, unattended, cloudBrowserRelay, workFormat, initialMessage, ...rest } = input;
    const activePanelContext = initialMessage?.activePanelContext;
    const upstreamInput: ThreadLaunchService.ThreadLaunchInput = {
      ...rest,
      ...(workFormat === undefined ? {} : { title: UNTITLED_THREAD_TITLE }),
      ...(initialMessage === undefined
        ? {}
        : {
            initialMessage: {
              ...(initialMessage.messageId === undefined
                ? {}
                : { messageId: initialMessage.messageId }),
              ...(initialMessage.senderThreadId === undefined
                ? {}
                : { senderThreadId: initialMessage.senderThreadId }),
              text: initialMessage.text,
              attachments: initialMessage.attachments,
              ...(initialMessage.context === undefined ? {} : { context: initialMessage.context }),
              ...(initialMessage.outputSchema === undefined
                ? {}
                : { outputSchema: initialMessage.outputSchema }),
              ...(initialMessage.linkedSender === undefined
                ? {}
                : { linkedSender: initialMessage.linkedSender }),
            },
          }),
    };
    const flags: AtumPendingLaunchFlags = {
      ...(hidden === true ? { hidden: true } : {}),
      ...(unattended === true ? { unattended: true } : {}),
      ...(cloudBrowserRelay === true ? { cloudBrowserRelay: true } : {}),
      ...(activePanelContext === undefined ? {} : { activePanelContext }),
      ...(workFormat === undefined ? {} : { workFormat }),
    };
    const starterResultRef: { workStarter?: WorkStarterFile } = {};
    const runtimeInput = {
      ...upstreamInput,
      ...(hidden === true ? { hidden: true } : {}),
      ...(unattended === true ? { unattended: true as const } : {}),
      ...(cloudBrowserRelay === true ? { cloudBrowserRelay: true as const } : {}),
      ...(workFormat === undefined ? {} : { workFormat }),
    } as ThreadLaunchService.ThreadLaunchInput;
    const result = yield* ThreadMessageIntake.launchThread(runtimeInput).pipe(
      Effect.provideService(AtumPendingLaunchContext, flags),
      Effect.provideService(AtumLaunchStarterCapture, starterResultRef),
    );
    return {
      ...result,
      ...(starterResultRef.workStarter === undefined
        ? {}
        : { workStarter: starterResultRef.workStarter }),
    } satisfies AtumThreadLaunchResult;
  },
);

const AtumLaunchStarterCapture = Context.Reference<{ workStarter?: WorkStarterFile } | undefined>(
  "t3/atum/AtumLaunchStarterCapture",
  { defaultValue: () => undefined },
);

/**
 * Wraps upstream `ThreadLaunchService.layer` with company-mode containment/binding guards
 * (always checking fresh `realpath` via `assertPathInsideCompanyRoot`), Work document starter
 * allocation/serialization, and unattended launch replay verification.
 */
export const wrapThreadLaunchServiceForAtum = <E, R>(
  baseLayer: Layer.Layer<ThreadLaunchService.ThreadLaunchService, E, R>,
) =>
  Layer.effect(
    ThreadLaunchService.ThreadLaunchService,
    Effect.gen(function* () {
      const base = yield* ThreadLaunchService.ThreadLaunchService;
      const managedFolders = yield* ManagedProjectFolders.ManagedProjectFolders;
      const companyModeActive = yield* getActiveCompanyMode;
      const workStarterServices = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
      const workLaunchLock = Semaphore.makeUnsafe(1);

      const mapError =
        (
          request: ThreadLaunchService.ThreadLaunchInput,
          operation: ThreadLaunchService.ThreadLaunchError["operation"],
          threadId = request.threadId,
        ) =>
        (cause: unknown) =>
          new ThreadLaunchService.ThreadLaunchError({
            commandId: request.commandId,
            projectId: request.projectId,
            ...(threadId === undefined ? {} : { threadId }),
            operation,
            cause,
          });

      const runLaunch = Effect.fn("ThreadLaunchService.atum.launch")(function* (
        request: ThreadLaunchService.ThreadLaunchInput,
      ) {
        const flags = yield* AtumPendingLaunchContext;
        const starterCapture = yield* AtumLaunchStarterCapture;
        const workFormat = flags?.workFormat;

        if (companyModeActive !== null) {
          const isScratch = yield* managedFolders.isScratchProject(request.projectId);
          if (isScratch || workFormat !== undefined) {
            return yield* mapError(
              request,
              "resolve-project",
            )("Scratch threads are refused in company mode.");
          }
          if (
            companyModeActive.boundProjectId !== null &&
            request.projectId !== companyModeActive.boundProjectId
          ) {
            return yield* mapError(
              request,
              "resolve-project",
            )(
              `Threads in company mode must belong to the bound project "${companyModeActive.boundProjectId}".`,
            );
          }
          // Fresh realpath check on every candidate worktree path (Wave 5 safety invariant).
          if (
            request.workspaceStrategy.type === "worktree" &&
            "path" in request.workspaceStrategy
          ) {
            const candidate = (request.workspaceStrategy as { readonly path?: unknown }).path;
            if (typeof candidate === "string") {
              yield* assertPathInsideCompanyRoot(
                companyModeActive,
                candidate,
                "Thread worktree path",
              ).pipe(Effect.mapError(mapError(request, "resolve-project")));
            }
          }
          if (request.workspaceStrategy.type === "existing_worktree") {
            yield* assertPathInsideCompanyRoot(
              companyModeActive,
              request.workspaceStrategy.worktreePath,
              "Thread worktree path",
            ).pipe(Effect.mapError(mapError(request, "resolve-project")));
          }
        }

        if (
          workFormat !== undefined &&
          (request.workspaceStrategy.type !== "root" ||
            request.reuseExistingThread === true ||
            request.initialMessage !== undefined ||
            !(yield* managedFolders.isScratchProject(request.projectId)))
        ) {
          return yield* mapError(
            request,
            "resolve-project",
          )("Work starters require a new Scratch thread.");
        }

        const workStarter = workFormat === undefined ? undefined : workStarterFile(workFormat);
        const result = yield* base.launch(
          workFormat === undefined ? request : { ...request, title: UNTITLED_THREAD_TITLE },
        );

        const committedThread = result.projection.thread;
        if (
          !unattendedLaunchMatches(committedThread, {
            ...(flags?.unattended === true ? { unattended: true as const } : {}),
            modelSelection: request.modelSelection,
          })
        ) {
          return yield* mapError(
            request,
            "create-thread",
            result.threadId,
          )("The request ID must reuse the original unattended setting and model selection.");
        }

        if (workStarter !== undefined) {
          if (!result.resumed) {
            const worktreePath = committedThread.worktreePath;
            if (worktreePath === null) {
              return yield* mapError(
                request,
                "provision-worktree",
                result.threadId,
              )("Could not allocate a Scratch folder.");
            }
            yield* prepareWorkStarter(worktreePath, workStarter.format).pipe(
              Effect.provideContext(workStarterServices),
              Effect.tapError((cause) =>
                Effect.logWarning("Work starter creation failed", {
                  threadId: result.threadId,
                  workFormat: workStarter.format,
                  cause,
                }),
              ),
              Effect.mapError(mapError(request, "provision-worktree", result.threadId)),
            );
          }
          if (result.resumed) {
            const folder = committedThread.worktreePath;
            if (folder === null) return result;
            const fs = Context.get(workStarterServices, FileSystem.FileSystem);
            const path = Context.get(workStarterServices, Path.Path);
            const exists = yield* fs
              .exists(path.join(folder, workStarter.relativePath))
              .pipe(Effect.mapError(mapError(request, "provision-worktree", result.threadId)));
            if (!exists) return result;
          }
          // Capture starter metadata strictly after atomic starter creation succeeds so failed
          // launches never emit dangling panel open requests.
          if (starterCapture !== undefined) {
            starterCapture.workStarter = workStarter;
          }
        }

        return result;
      });

      return ThreadLaunchService.ThreadLaunchService.of({
        ...base,
        launch: Effect.fn("ThreadLaunchService.atum.launchDispatch")(function* (input) {
          const flags = yield* AtumPendingLaunchContext;
          return yield* flags?.workFormat === undefined
            ? runLaunch(input)
            : workLaunchLock.withPermit(runLaunch(input));
        }),
      });
    }),
  ).pipe(Layer.provide(baseLayer));
