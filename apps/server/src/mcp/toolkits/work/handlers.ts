// oxlint-disable effecttsgo/node-builtin-import -- Verify workspace file metadata and write bounded preview images.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";
import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as Schema from "effect/Schema";

import * as HtmlRender from "../../../htmlRender/HtmlRender.ts";
import * as ProcessRunner from "../../../processRunner.ts";
import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ThreadTitleRegenerationService from "../../../orchestration-v2/ThreadTitleRegenerationService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as WorkFileWriter from "../../../project/WorkFileWriter.ts";
import * as WorkPanelBroker from "../../../project/WorkPanelBroker.ts";
import * as WorkPanelService from "../../../project/WorkPanelService.ts";
import {
  inferWorkDeliverableFormat,
  readBoundedRegularWorkspaceFile,
  readWorkAuthoringRuntimeAvailability,
  resolveWorkspaceFileSafe,
  saveWorkDeliverable,
  WORK_OFFICE_MAX_BYTES,
  writeWorkspacePreviewFileSafe,
} from "../../../project/workDeliverable.ts";
import { extractDocumentTitleFromBytes } from "../../../project/workDocumentTitle.ts";
import { readRegularFileNoFollow, resolveWorkFileTarget } from "../../../project/workFilePaths.ts";
import { evaluateDeliverableNamingGate } from "../../../project/workNamingGate.ts";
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

const WORK_LIVE_EDIT_MIN_TIMEOUT_MS = 50;
const WORK_LIVE_EDIT_MAX_TIMEOUT_MS = 30_000;
const WORK_LIVE_EDIT_DEFAULT_TIMEOUT_MS = 10_000;

const clampLiveEditTimeoutMs = (timeoutMs: number | undefined): number =>
  Math.min(
    WORK_LIVE_EDIT_MAX_TIMEOUT_MS,
    Math.max(WORK_LIVE_EDIT_MIN_TIMEOUT_MS, timeoutMs ?? WORK_LIVE_EDIT_DEFAULT_TIMEOUT_MS),
  );

const NON_RETRYABLE_STALE_REASONS = new Set([
  "unsupported_operation",
  "unsupported",
  "file_backed_editor",
  "invalid-step",
  "duplicate_request_id_mismatch",
  "not_applied",
]);

const liveEditStaleHint = (reason: string | undefined): string => {
  switch (reason) {
    case "file_backed_editor":
      return "The open editor is file-backed and does not accept live edits. Use BetterOffice MCP tools + work_commit_file instead.";
    case "unsupported_operation":
      return "This studio editor does not support the requested operation.";
    case "unsupported":
      return "The live editor cannot do this step (for example inserting rows or sheets in the Sheets studio). Use BetterOffice MCP tools + work_commit_file for it.";
    case "invalid-step":
      return "The live-edit payload was rejected as invalid. Check operation parameters (including payload.expectVersion and steps/proposals) and retry with a new requestId.";
    case "duplicate_request_id_mismatch":
      return "This requestId was already used for a different path or operation. Generate a fresh requestId.";
    default:
      return "Re-read current editor state (work_live_edit readParagraphs or readCells / work_panel_state) and retry with the latest expectEditorVersion, expectSha256, and a fresh requestId.";
  }
};

const extractLiveEditAppliedFlag = (result: unknown): boolean => {
  if (typeof result === "object" && result !== null && !Array.isArray(result)) {
    const applied = (result as { readonly applied?: unknown }).applied;
    if (typeof applied === "boolean") return applied;
  }
  return true;
};

const resolveExistingLiveEditTarget = Effect.fn("WorkToolkit.resolveExistingLiveEditTarget")(
  function* (workspaceRoot: string, relativePath: string) {
    const safe = yield* Effect.promise(() => resolveWorkspaceFileSafe(workspaceRoot, relativePath));
    if (safe === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Path must stay within the thread workspace: ${relativePath}`,
      });
    }
    const resolved = yield* Effect.tryPromise({
      try: () => resolveWorkFileTarget(workspaceRoot, relativePath),
      catch: (error) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            error instanceof Error
              ? error.message
              : `Invalid workspace-relative path: ${relativePath}`,
        }),
    });
    const rawStat = yield* Effect.tryPromise({
      try: () => NodeFSP.lstat(safe.absolutePath),
      catch: () => undefined,
    }).pipe(Effect.orElseSucceed(() => undefined));
    if (rawStat === undefined) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `File does not exist in workspace: ${resolved.canonicalRelativePath}`,
      });
    }
    if (!rawStat.isFile()) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Path must refer to a regular workspace file: ${resolved.canonicalRelativePath}`,
      });
    }
    const read = yield* Effect.tryPromise({
      try: () => readRegularFileNoFollow(resolved.realTargetPath),
      catch: (error) =>
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message:
            error instanceof Error
              ? error.message
              : `Could not read workspace file: ${resolved.canonicalRelativePath}`,
        }),
    });
    if (!read.exists) {
      return yield* new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `File does not exist in workspace: ${resolved.canonicalRelativePath}`,
      });
    }
    return {
      canonicalRelativePath: resolved.canonicalRelativePath,
      diskSha256: read.sha256,
    };
  },
);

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
          // oxlint-disable-next-line t3code/require-error-cause -- OrchestratorMcpFailure wire schema intentionally omits internal cause.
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
            // oxlint-disable-next-line t3code/require-error-cause -- OrchestratorMcpFailure wire schema intentionally omits internal cause.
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
  const resolved = yield* Effect.promise(() =>
    resolveWorkspaceFileSafe(workspaceRoot, relativePath),
  );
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
  const workPanelBroker = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkPanelBroker.WorkPanelBroker),
  );
  const workFileWriter = Option.getOrUndefined(
    yield* Effect.serviceOption(WorkFileWriter.WorkFileWriter),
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

  const readDiskSha256 = (workspaceRoot: string | null, relativePath: string) =>
    workspaceRoot === null
      ? Effect.succeed<string | null>(null)
      : Effect.tryPromise({
          try: async () => {
            const target = await resolveWorkFileTarget(workspaceRoot, relativePath);
            const read = await readRegularFileNoFollow(target.realTargetPath);
            return read.exists ? read.sha256 : null;
          },
          catch: () => null,
        }).pipe(Effect.orElseSucceed(() => null));

  const mapWorkFileWriteError = (
    error: WorkFileWriter.WorkFileWriteError,
  ): OrchestratorMcpFailure => {
    switch (error._tag) {
      case "WorkFileStaleBaseError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `STALE_BASE ${JSON.stringify({ relativePath: error.relativePath, baseSha256: error.baseSha256, currentSha256: error.currentSha256 })}: ${error.message}`,
        });
      case "WorkFileReconcileRequiredError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `RECONCILE_REQUIRED ${JSON.stringify({ requestId: error.requestId, relativePath: error.relativePath })}: ${error.message}`,
        });
      case "WorkFileFlushConflictError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `FLUSH_CONFLICT ${JSON.stringify({ relativePath: error.relativePath, reason: error.reason })}: ${error.message}`,
        });
      case "WorkFileAlreadyExistsError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `ALREADY_EXISTS ${JSON.stringify({ relativePath: error.relativePath, currentSha256: error.currentSha256 })}: ${error.message}`,
        });
      case "WorkFileMissingBaseError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `MISSING_BASE: ${error.message}`,
        });
      case "WorkFileInvalidPathError":
      case "WorkFileNotFoundError":
      case "WorkFileIoError":
        return new OrchestratorMcpFailure({
          code: "invalid_request",
          message: error.message,
        });
    }
  };

  return {
    work_panel_state: McpToolAccess.readsAsCaller(() =>
      Effect.gen(function* () {
        const scope = yield* requireWorkThreadCaller("work_panel_state");
        const workPanel = yield* WorkPanelService.WorkPanelService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        const projects = yield* ProjectService.ProjectService;
        const shell = yield* threads
          .getThreadShell(scope.thread.threadId)
          .pipe(Effect.orElseSucceed(() => null));
        let workspaceRoot = shell?.worktreePath ?? null;
        if (workspaceRoot === null && shell !== null) {
          const project = yield* projects
            .getById(shell.projectId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          workspaceRoot = Option.isSome(project) ? project.value.workspaceRoot : null;
        }

        const persistedState = yield* workPanel.getState(scope.thread.threadId);
        let panel = yield* workPanel.getContext(scope.thread.threadId);
        if (panel === undefined) {
          const records = yield* threads
            .getThreadRecords(scope.thread.threadId, ["messages"])
            .pipe(Effect.orElseSucceed(() => null));
          const latestWithPanel = records?.messages.findLast(
            (message) => message.role === "user" && message.activePanelContext !== undefined,
          );
          panel = latestWithPanel?.activePanelContext;
        }
        const effectivePanel = panel ?? {
          isOpen: false,
          activeSurfaceId: null,
          openFilePaths: [],
        };
        const effectiveSelection =
          effectivePanel.selection ?? effectivePanel.activeFile?.selection ?? null;

        const tabs: Array<{
          readonly id: string;
          readonly kind: "file" | "files" | "preview" | "thread";
          readonly active: boolean;
          readonly relativePath?: string;
          readonly documentTitle?: string;
          readonly dirty: boolean;
          readonly diskSha256: string | null;
          readonly baseSha256?: string;
          readonly slide?: number;
          readonly slideCount?: number;
          readonly page?: number;
          readonly sheet?: string;
          readonly mode?: "edit" | "view" | "suggest";
        }> = [];

        if (persistedState !== undefined && persistedState.panel.surfaces.length > 0) {
          for (const surface of persistedState.panel.surfaces) {
            const active = surface.id === effectivePanel.activeSurfaceId;
            if (surface.kind !== "file") {
              tabs.push({
                id: surface.id,
                kind: surface.kind,
                active,
                dirty: false,
                diskSha256: null,
              });
              continue;
            }
            const fileView = persistedState.files[surface.relativePath];
            const brokerDirty =
              workPanelBroker !== undefined
                ? yield* workPanelBroker.isFileDirty(scope.thread.threadId, surface.relativePath)
                : false;
            const diskSha256 = yield* readDiskSha256(workspaceRoot, surface.relativePath);
            const documentTitle = surface.documentTitle ?? fileView?.documentTitle;
            tabs.push({
              id: surface.id,
              kind: "file",
              active,
              relativePath: surface.relativePath,
              ...(documentTitle === undefined ? {} : { documentTitle }),
              dirty: brokerDirty || fileView?.dirty === true,
              diskSha256,
              ...(fileView?.baseSha256 === undefined ? {} : { baseSha256: fileView.baseSha256 }),
              ...(fileView?.slide === undefined ? {} : { slide: fileView.slide }),
              ...(fileView?.slideCount === undefined ? {} : { slideCount: fileView.slideCount }),
              ...(fileView?.page === undefined ? {} : { page: fileView.page }),
              ...(fileView?.sheet === undefined ? {} : { sheet: fileView.sheet }),
              ...(fileView?.mode === undefined ? {} : { mode: fileView.mode }),
            });
          }
        } else {
          for (const relativePath of effectivePanel.openFilePaths) {
            const id = `file:${relativePath}`;
            const active =
              effectivePanel.activeSurfaceId === id ||
              effectivePanel.activeFile?.relativePath === relativePath;
            const brokerDirty =
              workPanelBroker !== undefined
                ? yield* workPanelBroker.isFileDirty(scope.thread.threadId, relativePath)
                : false;
            const diskSha256 = yield* readDiskSha256(workspaceRoot, relativePath);
            tabs.push({
              id,
              kind: "file",
              active,
              relativePath,
              dirty: brokerDirty,
              diskSha256,
              ...(active && effectivePanel.activeFile?.slideIndex !== undefined
                ? { slide: effectivePanel.activeFile.slideIndex }
                : {}),
              ...(active && effectivePanel.activeFile?.slideCount !== undefined
                ? { slideCount: effectivePanel.activeFile.slideCount }
                : {}),
              ...(active && effectivePanel.activeFile?.pageNumber !== undefined
                ? { page: effectivePanel.activeFile.pageNumber }
                : {}),
              ...(active && effectivePanel.activeFile?.sheetName !== undefined
                ? { sheet: effectivePanel.activeFile.sheetName }
                : {}),
            });
          }
        }

        const activeFilePath = effectivePanel.activeFile?.relativePath;
        const activeFileTab =
          activeFilePath === undefined
            ? undefined
            : tabs.find((tab) => tab.kind === "file" && tab.relativePath === activeFilePath);
        const activeFileSha256 =
          activeFileTab !== undefined
            ? activeFileTab.diskSha256
            : activeFilePath !== undefined
              ? yield* readDiskSha256(workspaceRoot, activeFilePath)
              : null;

        const heldPaths =
          workPanelBroker !== undefined
            ? yield* workPanelBroker.listHeldPathsWithOutcomes(scope.thread.threadId, workspaceRoot)
            : [];

        return {
          panel: effectivePanel,
          revision: persistedState?.revision ?? 0,
          selection: effectiveSelection,
          activeFileSha256,
          tabs,
          userEdits: persistedState?.userEdits ?? [],
          journalAckedSeq: persistedState?.journalAckedSeq ?? 0,
          heldPaths,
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
        const activate = input.activate !== false;
        yield* workPanel.publishOpenFile({
          requestId,
          threadId: scope.thread.threadId,
          relativePath: resolved.relativePath,
          ...(input.slide === undefined ? {} : { slide: input.slide }),
          ...(input.page === undefined ? {} : { page: input.page }),
          ...(input.sheet === undefined ? {} : { sheet: input.sheet }),
          ...(input.line === undefined ? {} : { line: input.line }),
          ...(input.refresh === undefined ? {} : { refresh: input.refresh }),
          activate,
          ...(input.highlight === undefined ? {} : { highlight: input.highlight }),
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
          activate,
          ...(input.highlight === undefined ? {} : { highlight: input.highlight }),
        };
      }),
    ),
    work_commit_file: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, workspaceRoot } = yield* resolveCallerThreadAndWorkspace("work_commit_file");
        if (workFileWriter === undefined) {
          return yield* new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Work file writer service is unavailable.",
          });
        }
        const hasSource = input.sourcePath !== undefined;
        const hasContents = input.contents !== undefined;
        if (hasSource === hasContents) {
          return yield* new OrchestratorMcpFailure({
            code: "invalid_request",
            message: "Provide exactly one of sourcePath or contents to work_commit_file.",
          });
        }

        let bytes: Uint8Array;
        if (input.sourcePath !== undefined) {
          const replay = yield* workFileWriter
            .replayWrite({
              threadId: scope.thread.threadId,
              workspaceRoot,
              relativePath: input.relativePath,
              requestId: input.requestId,
            })
            .pipe(Effect.mapError(mapWorkFileWriteError));
          if (replay) return { ...replay, requestId: input.requestId };
          const readResult = yield* Effect.promise(() =>
            readBoundedRegularWorkspaceFile(
              workspaceRoot,
              input.sourcePath!,
              WORK_OFFICE_MAX_BYTES,
            ),
          );
          if (!readResult.ok) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `Could not read sourcePath '${input.sourcePath}': ${readResult.reason}`,
            });
          }
          bytes = readResult.bytes;
        } else {
          const encoding = input.encoding ?? "utf8";
          if (encoding === "base64") {
            const raw = input.contents!.trim();
            if (raw.length > 0 && (!/^[A-Za-z0-9+/]*={0,2}$/u.test(raw) || raw.length % 4 !== 0)) {
              return yield* new OrchestratorMcpFailure({
                code: "invalid_request",
                message: "Invalid base64 contents supplied to work_commit_file.",
              });
            }
            bytes = Buffer.from(raw, "base64");
          } else {
            bytes = Buffer.from(input.contents!, "utf8");
          }
          if (bytes.byteLength > WORK_OFFICE_MAX_BYTES) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `File contents exceed ${WORK_OFFICE_MAX_BYTES} byte limit.`,
            });
          }
        }

        const written = yield* workFileWriter
          .write({
            threadId: scope.thread.threadId,
            workspaceRoot,
            relativePath: input.relativePath,
            baseSha256: input.baseSha256,
            contents: bytes,
            writer: "assistant",
            requestId: input.requestId,
            ...(input.reconciles === undefined ? {} : { reconciles: input.reconciles }),
          })
          .pipe(Effect.mapError(mapWorkFileWriteError));

        if (written.status === "already_committed") {
          return {
            status: "already_committed" as const,
            requestId: input.requestId,
            relativePath: written.relativePath,
            resultSha256: written.resultSha256,
            currentSha256: written.currentSha256,
          };
        }
        return {
          status: "committed" as const,
          requestId: input.requestId,
          relativePath: written.relativePath,
          resultSha256: written.resultSha256,
          previousSha256: written.previousSha256,
          historyEntryId: written.historyEntryId,
        };
      }),
    ),
    work_live_edit: McpToolAccess.actsAsCaller((input) =>
      Effect.gen(function* () {
        const { scope, workspaceRoot } = yield* resolveCallerThreadAndWorkspace("work_live_edit");
        const target = yield* resolveExistingLiveEditTarget(workspaceRoot, input.path);
        const requestId = input.requestId ?? NodeCrypto.randomUUID();
        const timeoutMs = clampLiveEditTimeoutMs(input.timeoutMs);

        if (workPanelBroker === undefined) {
          return {
            ok: false as const,
            code: "NO_CONNECTED_EDITOR" as const,
            brokerStatus: "broker_unavailable",
            requestId,
            path: target.canonicalRelativePath,
            retryable: false,
            message: "Live editor broker is unavailable.",
            hint: "Use BetterOffice MCP tools + work_commit_file for file-backed edits.",
          };
        }

        const existingHold = yield* workPanelBroker.getHeldPath(
          scope.thread.threadId,
          target.canonicalRelativePath,
        );
        if (existingHold !== undefined) {
          return {
            ok: false as const,
            code: "RECONCILE_REQUIRED" as const,
            brokerStatus: "reconcile_required",
            requestId,
            path: target.canonicalRelativePath,
            heldPath: existingHold.path,
            heldRequestId: existingHold.requestId,
            retryable: false,
            message: `Path '${existingHold.path}' is held by unresolved live edit '${existingHold.requestId}'. Reconcile before issuing another edit.`,
            hint: "Call work_panel_state to inspect heldPaths and document state, then reconcile (or commit with work_commit_file using reconciles=<heldRequestId>) before issuing another live edit.",
          };
        }

        const workPanel = yield* WorkPanelService.WorkPanelService;
        const threads = yield* ThreadManagementService.ThreadManagementService;
        let boundConnectionId = yield* workPanel.getTurnConnection(scope.thread.threadId);
        if (boundConnectionId === undefined) {
          const records = yield* threads
            .getThreadRecords(scope.thread.threadId, ["messages"])
            .pipe(Effect.orElseSucceed(() => null));
          const latestUser = records?.messages.findLast((message) => message.role === "user");
          boundConnectionId = latestUser?.activePanelContext?.connectionId;
        }

        const editor = yield* workPanelBroker.getConnectedEditor(
          scope.thread.threadId,
          target.canonicalRelativePath,
          boundConnectionId,
        );
        if (editor.status !== "connected") {
          const message =
            editor.status === "file_not_open"
              ? `File '${target.canonicalRelativePath}' is not open in a live studio editor on the sending window.`
              : `No connected live studio editor is open for '${target.canonicalRelativePath}'.`;
          return {
            ok: false as const,
            code: "NO_CONNECTED_EDITOR" as const,
            brokerStatus: editor.status,
            requestId,
            path: target.canonicalRelativePath,
            retryable: false,
            message,
            hint: "Open the file in the Work side panel with work_open_file, or use BetterOffice MCP tools + work_commit_file for file-backed edits.",
          };
        }

        const baseSha256 = input.expectSha256 ?? target.diskSha256;
        const expectedVersion = input.expectEditorVersion ?? editor.openFile.editorVersion ?? 0;

        const dispatched = yield* workPanelBroker
          .dispatchLiveEdit({
            threadId: scope.thread.threadId,
            connectionId: editor.connectionId,
            relativePath: target.canonicalRelativePath,
            baseSha256,
            expectedVersion,
            ...(input.expectSelection === undefined ? {} : { selection: input.expectSelection }),
            operation: input.operation,
            payload: input.payload ?? {},
            requestId,
            timeoutMs,
          })
          .pipe(Effect.result);

        if (dispatched._tag === "Failure") {
          const holdError = dispatched.failure;
          return {
            ok: false as const,
            code: "RECONCILE_REQUIRED" as const,
            brokerStatus: "reconcile_required",
            requestId,
            path: target.canonicalRelativePath,
            heldPath: holdError.path,
            heldRequestId: holdError.requestId,
            retryable: false,
            message: holdError.message,
            hint: "Call work_panel_state to inspect heldPaths and document state, then reconcile (or commit with work_commit_file using reconciles=<heldRequestId>) before issuing another live edit.",
          };
        }

        const outcome = dispatched.success;
        if (outcome.status === "acknowledged") {
          return {
            ok: true as const,
            brokerStatus: "acknowledged" as const,
            requestId: outcome.requestId,
            path: target.canonicalRelativePath,
            operation: input.operation,
            applied: extractLiveEditAppliedFlag(outcome.result),
            ...(outcome.editorVersion === undefined
              ? {}
              : { editorVersion: outcome.editorVersion }),
            ...(outcome.replayed === true ? { replayed: true } : {}),
            ...(outcome.result === undefined ? {} : { result: outcome.result as Schema.Json }),
          };
        }

        if (outcome.status === "stale_target") {
          if (outcome.reason === "viewing") {
            return {
              ok: false as const,
              code: "VIEWING_MODE" as const,
              brokerStatus: "stale_target",
              reason: "viewing",
              requestId: outcome.requestId,
              path: target.canonicalRelativePath,
              retryable: false,
              ...(outcome.editorVersion === undefined
                ? {}
                : { currentEditorVersion: outcome.editorVersion }),
              ...(outcome.currentSha256 === undefined
                ? {}
                : { currentSha256: outcome.currentSha256 }),
              message: `Editor refused '${input.operation}' because '${target.canonicalRelativePath}' is open in Viewing mode.`,
              hint: "Use read operations, proposeChanges, or ask the user to switch the document to Editing or Suggesting mode.",
            };
          }
          const retryable =
            outcome.reason === undefined || !NON_RETRYABLE_STALE_REASONS.has(outcome.reason);
          return {
            ok: false as const,
            code: "STALE_TARGET" as const,
            brokerStatus: "stale_target",
            ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
            requestId: outcome.requestId,
            path: target.canonicalRelativePath,
            retryable,
            ...(outcome.editorVersion === undefined
              ? {}
              : { currentEditorVersion: outcome.editorVersion }),
            ...(outcome.currentSha256 === undefined
              ? {}
              : { currentSha256: outcome.currentSha256 }),
            message: `Live edit '${input.operation}' was refused by the editor (${outcome.reason ?? "stale_target"}); nothing was applied.`,
            hint: liveEditStaleHint(outcome.reason),
          };
        }

        if (outcome.status === "fallback_to_file") {
          return {
            ok: false as const,
            code: "NO_CONNECTED_EDITOR" as const,
            brokerStatus: "fallback_to_file",
            reason: outcome.reason,
            requestId: outcome.requestId,
            path: target.canonicalRelativePath,
            retryable: false,
            message: `Sending window editor is not connected (${outcome.reason}); nothing was dispatched.`,
            hint: "Use BetterOffice MCP tools + work_commit_file for file-backed edits, or re-open the file in the Work side panel.",
          };
        }

        if (outcome.reason === "timeout") {
          return {
            ok: false as const,
            code: "TIMEOUT" as const,
            brokerStatus: "unknown_outcome",
            reason: "timeout",
            requestId: outcome.requestId,
            path: outcome.path,
            retryable: false,
            message: `Live edit '${outcome.requestId}' timed out after ${timeoutMs}ms waiting for editor acknowledgement; outcome is unknown and the path is held.`,
            hint: "Do NOT blindly retry with a new requestId. Call work_panel_state to check heldPaths and document state, and only retry with the same requestId or reconcile via work_commit_file(reconciles=...) after verifying state.",
          };
        }

        return {
          ok: false as const,
          code: "UNKNOWN_OUTCOME" as const,
          brokerStatus: "unknown_outcome",
          ...(outcome.reason === undefined ? {} : { reason: outcome.reason }),
          requestId: outcome.requestId,
          path: outcome.path,
          retryable: false,
          message: `Live edit '${outcome.requestId}' did not receive a definitive acknowledgement (${outcome.reason ?? "unknown"}); outcome is unknown and the path is held.`,
          hint: "Do NOT blindly retry with a new requestId. Call work_panel_state to check heldPaths and document state, and only retry with the same requestId or reconcile via work_commit_file(reconciles=...) after verifying state.",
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
        const inferredFormat = input.format ?? inferWorkDeliverableFormat(input.relativePath);
        if (inferredFormat !== undefined) {
          const previewRead = yield* Effect.promise(() =>
            readBoundedRegularWorkspaceFile(
              workspaceRoot,
              input.relativePath,
              WORK_OFFICE_MAX_BYTES,
            ),
          );
          const documentTitle = previewRead.ok
            ? yield* extractDocumentTitleFromBytes(
                previewRead.relativePath,
                previewRead.bytes,
              ).pipe(Effect.orElseSucceed(() => undefined))
            : undefined;
          const gate = evaluateDeliverableNamingGate({
            relativePath: input.relativePath,
            format: inferredFormat,
            documentTitle,
            sessionTitle: shell.title,
          });
          if (!gate.ok) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: `${gate.message} Suggested filename: ${gate.suggestedRelativePath}`,
            });
          }
        }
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
        if (saved.saved.settled) {
          const artifactTitle = saved.saved.artifactTitle;
          if (artifactTitle !== undefined) {
            const threads = yield* ThreadManagementService.ThreadManagementService;
            yield* ThreadTitleRegenerationService.retitleForFirstArtifact(threads, {
              threadId: scope.thread.threadId,
              artifactTitle,
            }).pipe(Effect.ignore);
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
