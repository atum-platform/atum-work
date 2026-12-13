// @effect-diagnostics nodeBuiltinImport:off -- Verify workspace file metadata and write bounded preview images.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadTitleRegenerationService from "../../../orchestration-v2/ThreadTitleRegenerationService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import { resolveArtifactTitleFromFile } from "../../../project/workDocumentTitle.ts";
import {
  inferWorkDeliverableFormat,
  readBoundedRegularWorkspaceFile,
  readWorkAuthoringRuntimeAvailability,
  resolveWorkspaceFileSafe,
  saveWorkDeliverable,
  WORK_OFFICE_MAX_BYTES,
  writeWorkspacePreviewFileSafe,
} from "../../../project/workDeliverable.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { inspectOfficeFileBytes } from "./officeInspect.ts";
import {
  defaultLocalPreviewRenderer,
  makeDefaultLocalPreviewRenderer,
  renderAndValidateWorkPreview,
  type LocalPreviewRenderer,
} from "./officeRenderPreview.ts";
import { WorkToolkit } from "./tools.ts";

const requireWorkThreadCaller = Effect.fn("WorkToolkit.requireWorkThreadCaller")(function* (
  operation: string,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threadScope = yield* McpInvocationContext.requireThreadScope(scope, operation);
  if (threadScope.thread.workPresentation !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `${operation} is only available inside Atum Work sessions.`,
    });
  }
  return threadScope;
});

const resolveCallerThreadAndWorkspace = Effect.fn("WorkToolkit.resolveCallerThreadAndWorkspace")(
  function* (operation: string) {
    const scope = yield* requireWorkThreadCaller(operation);
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const shell = yield* threads.getThreadShell(scope.thread.threadId).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not read the calling thread.",
          }),
      ),
    );
    if (shell === null || shell.deletedAt !== null) {
      return yield* new OrchestratorMcpFailure({
        code: "thread_not_found",
        message: "Calling thread was not found.",
      });
    }
    let workspaceRoot = shell.worktreePath;
    if (workspaceRoot === null) {
      const project = yield* projects.getById(shell.projectId).pipe(
        Effect.mapError(
          () =>
            new OrchestratorMcpFailure({
              code: "orchestration_error",
              message: "Could not read the calling thread's workspace.",
            }),
        ),
      );
      workspaceRoot = Option.isSome(project) ? project.value.workspaceRoot : null;
    }
    if (workspaceRoot === null) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The calling thread has no workspace folder.",
      });
    }
    return { scope, shell, workspaceRoot };
  },
);

const verifyExistingRegularWorkspaceFile = Effect.fn(
  "WorkToolkit.verifyExistingRegularWorkspaceFile",
)(function* (workspaceRoot: string, relativePath: string) {
  const resolved = resolveWorkspaceFileSafe(workspaceRoot, relativePath);
  if (resolved === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Path must stay within the thread workspace: ${relativePath}`,
    });
  }
  const stat = yield* Effect.tryPromise({
    try: () => NodeFSP.lstat(resolved.absolutePath),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (stat === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `File does not exist in workspace: ${resolved.relativePath}`,
    });
  }
  if (!stat.isFile()) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Path must refer to a regular workspace file: ${resolved.relativePath}`,
    });
  }
  const realFile = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(resolved.absolutePath),
    catch: () => undefined,
  }).pipe(Effect.orElseSucceed(() => undefined));
  if (realFile === undefined) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Could not verify workspace file path: ${resolved.relativePath}`,
    });
  }
  const rel = NodePath.relative(resolved.canonicalRoot, realFile);
  if (
    rel.length === 0 ||
    rel === "." ||
    rel === ".." ||
    rel.startsWith(`..${NodePath.sep}`) ||
    NodePath.isAbsolute(rel)
  ) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: `Path resolves outside the thread workspace: ${resolved.relativePath}`,
    });
  }
  return resolved;
});

const makeMarkupRenderer = (
  htmlRender: HtmlRender.HtmlRender["Service"] | undefined,
): LocalPreviewRenderer["renderMarkup"] =>
  htmlRender === undefined
    ? undefined
    : async ({ workspaceRoot, absolutePath, relativePath, previewSubdirRel }) => {
        const format = inferWorkDeliverableFormat(relativePath);
        if (format !== "html" && format !== "svg") {
          return { rendered: false, reason: "Unsupported markup format." };
        }
        const raw = await NodeFSP.readFile(absolutePath, "utf8");
        const html =
          format === "svg"
            ? `<!doctype html><html><head><meta charset="utf-8" /><style>html,body{margin:0;padding:0;background:transparent;}svg{display:block;max-width:100%;height:auto;}</style></head><body>${raw}</body></html>`
            : raw;
        const result = await Effect.runPromise(
          htmlRender.preview({ html, localImages: false }).pipe(Effect.option),
        );
        if (Option.isNone(result)) {
          return {
            rendered: false,
            reason:
              "Local HTML renderer could not render a preview image; structural validation report returned.",
          };
        }
        const written = await writeWorkspacePreviewFileSafe(
          workspaceRoot,
          previewSubdirRel,
          "page-01.png",
          Buffer.from(result.value.png, "base64"),
        );
        return { rendered: true, previewPaths: [written.relativePath] };
      };

export const makeHandlers = Effect.fn("WorkToolkit.makeHandlers")(function* (options?: {
  readonly previewRenderer?: LocalPreviewRenderer | undefined;
}) {
  const htmlRender = Option.getOrUndefined(yield* Effect.serviceOption(HtmlRender.HtmlRender));
  const processRunner = Option.getOrUndefined(
    yield* Effect.serviceOption(ProcessRunner.ProcessRunner),
  );
  const markupRenderer = makeMarkupRenderer(htmlRender);
  const defaultOfficeRenderer =
    processRunner === undefined
      ? defaultLocalPreviewRenderer.renderOffice
      : makeDefaultLocalPreviewRenderer(processRunner).renderOffice;
  const previewRenderer: LocalPreviewRenderer | undefined =
    options?.previewRenderer !== undefined
      ? options.previewRenderer
      : markupRenderer === undefined
        ? undefined
        : {
            renderOffice: defaultOfficeRenderer,
            renderMarkup: markupRenderer,
          };

  return {
    work_panel_state: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        const scope = yield* requireWorkThreadCaller("work_panel_state");
        const workPanel = yield* WorkPanelService.WorkPanelService;
        let panel = yield* workPanel.getContext(scope.thread.threadId);
        if (panel === undefined) {
          const threads = yield* ThreadManagementService.ThreadManagementService;
          const records = yield* threads
            .getThreadRecords(scope.thread.threadId, ["messages"])
            .pipe(Effect.orElseSucceed(() => null));
          const latestWithPanel = records?.messages.findLast(
            (message) => message.role === "user" && message.activePanelContext !== undefined,
          );
          panel = latestWithPanel?.activePanelContext;
        }
        return {
          panel: panel ?? {
            isOpen: false,
            activeSurfaceId: null,
            openFilePaths: [],
          },
          runtime: readWorkAuthoringRuntimeAvailability(),
        };
      }),
    ),
    work_open_file: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, workspaceRoot } = yield* resolveCallerThreadAndWorkspace("work_open_file");
        const resolved = yield* verifyExistingRegularWorkspaceFile(
          workspaceRoot,
          input.relativePath,
        );
        const workPanel = yield* WorkPanelService.WorkPanelService;
        const requestId = NodeCrypto.randomUUID();
        yield* workPanel.publishOpenFile({
          requestId,
          threadId: scope.thread.threadId,
          relativePath: resolved.relativePath,
          ...(input.slide === undefined ? {} : { slide: input.slide }),
          ...(input.page === undefined ? {} : { page: input.page }),
          ...(input.sheet === undefined ? {} : { sheet: input.sheet }),
          ...(input.line === undefined ? {} : { line: input.line }),
          ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
        });
        return {
          opened: true,
          requestId,
          relativePath: resolved.relativePath,
          ...(input.slide === undefined ? {} : { slide: input.slide }),
          ...(input.page === undefined ? {} : { page: input.page }),
          ...(input.sheet === undefined ? {} : { sheet: input.sheet }),
          ...(input.line === undefined ? {} : { line: input.line }),
          ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
        };
      }),
    ),
    work_office_inspect: McpToolAccess.readsAsCaller((input) =>
      Effect.gen(function* () {
        const { workspaceRoot } = yield* resolveCallerThreadAndWorkspace("work_office_inspect");
        const format = inferWorkDeliverableFormat(input.relativePath);
        if (format !== "pptx" && format !== "docx" && format !== "xlsx") {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: `work_office_inspect supports .pptx, .docx, and .xlsx files, not ${input.relativePath}.`,
          });
        }
        const readResult = yield* Effect.promise(() =>
          readBoundedRegularWorkspaceFile(workspaceRoot, input.relativePath, WORK_OFFICE_MAX_BYTES),
        );
        if (!readResult.ok) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: readResult.reason,
          });
        }
        return yield* inspectOfficeFileBytes({
          relativePath: readResult.relativePath,
          format,
          bytes: readResult.bytes,
          slide: input.slide,
          sheet: input.sheet,
        }).pipe(
          Effect.mapError(
            (error) =>
              new OrchestratorMcpFailure({
                code: "invalid_request",
                message: error.message,
              }),
          ),
        );
      }),
    ),
    work_office_render_preview: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { workspaceRoot } = yield* resolveCallerThreadAndWorkspace(
          "work_office_render_preview",
        );
        const result = yield* renderAndValidateWorkPreview({
          workspaceRoot,
          relativePath: input.relativePath,
          maxPages: input.maxPages,
          renderer: previewRenderer,
          processRunner,
        });
        if (!result.ok) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: result.message,
          });
        }
        return result.output;
      }),
    ),
    work_deliverable_save: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, shell, workspaceRoot } =
          yield* resolveCallerThreadAndWorkspace("work_deliverable_save");
        const saved = yield* saveWorkDeliverable({
          threadId: scope.thread.threadId,
          ...(shell.activeRunId === null ? {} : { runId: shell.activeRunId }),
          workspace: workspaceRoot,
          relativePath: input.relativePath,
          format: input.format,
          previewRelativePath: input.previewRelativePath,
        });
        if (!saved.ok) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: saved.message,
          });
        }
        const titleRegeneration = yield* Effect.serviceOption(
          ThreadTitleRegenerationService.ThreadTitleRegenerationService,
        );
        if (
          Option.isSome(titleRegeneration) &&
          titleRegeneration.value.retitleForFirstArtifact !== undefined
        ) {
          const artifactTitle = yield* resolveArtifactTitleFromFile(
            saved.saved.absolutePath,
            saved.saved.relativePath,
          );
          if (artifactTitle !== undefined) {
            yield* titleRegeneration.value
              .retitleForFirstArtifact({
                threadId: scope.thread.threadId,
                artifactTitle,
                relativePath: saved.saved.relativePath,
              })
              .pipe(Effect.ignore);
          }
        }
        return {
          artifactId: saved.saved.artifactId,
          format: saved.saved.format,
          relativePath: saved.saved.relativePath,
          sizeBytes: saved.saved.sizeBytes,
          settled: saved.saved.settled,
          hostSynced: saved.saved.hostSynced,
          ...(saved.saved.hostSyncReason === undefined
            ? {}
            : { hostSyncReason: saved.saved.hostSyncReason }),
          findings: saved.saved.findings,
        };
      }),
    ),
  } satisfies McpToolAccess.Handlers<typeof WorkToolkit.tools>;
});

export const layer = McpToolAccess.toLayer(WorkToolkit, makeHandlers());

export const layerWithPreviewRenderer = (previewRenderer: LocalPreviewRenderer) =>
  McpToolAccess.toLayer(WorkToolkit, makeHandlers({ previewRenderer }));
