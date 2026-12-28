// @effect-diagnostics nodeBuiltinImport:off -- Checks `.atum` directory contents to hide internal history from Files panel.
import * as NodeCrypto from "node:crypto";
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  WorkFilesHistoryError,
  type ActivePanelContext,
  type ProjectEntry,
} from "@t3tools/contracts";
import {
  WorkFilesWriteError,
  type WorkFilesWriteInput,
  type WorkFilesWriteResult,
} from "@t3tools/shared/workRpc";
import * as Effect from "effect/Effect";

import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import { isWorkHistoryRelativePath } from "./workFilePaths.ts";
import type * as WorkPanelService from "./WorkPanelService.ts";
import type * as WorkFileWriter from "./WorkFileWriter.ts";

/**
 * Verifies that a send-time `ActivePanelContext.connectionId` (if supplied) matches the exact
 * socket connection that sent the command, and stamps `socketConnectionId` when absent.
 */
export function verifyAndStampActivePanelConnectionId(
  panel: ActivePanelContext | undefined,
  socketConnectionId: string,
):
  | { readonly ok: true; readonly panel: ActivePanelContext | undefined }
  | { readonly ok: false; readonly message: string } {
  if (panel === undefined) {
    return { ok: true, panel: undefined };
  }
  if (panel.connectionId !== undefined && panel.connectionId !== socketConnectionId) {
    return {
      ok: false,
      message: `ActivePanelContext.connectionId '${panel.connectionId}' does not match the sending socket '${socketConnectionId}'.`,
    };
  }
  return {
    ok: true,
    panel: {
      ...panel,
      connectionId: socketConnectionId,
    },
  };
}

export function isHiddenWorkHistoryPath(relativePath: string): boolean {
  return isWorkHistoryRelativePath(relativePath);
}

/**
 * Filters `.atum/history` (and `.atum` itself when it only contains `history`) out of workspace
 * file listings so internal version-history snapshots stay hidden from the Files panel.
 */
export async function filterHiddenWorkHistoryEntries(
  cwd: string,
  entries: ReadonlyArray<ProjectEntry>,
): Promise<ReadonlyArray<ProjectEntry>> {
  const filtered: ProjectEntry[] = [];
  for (const entry of entries) {
    const normalized = entry.path.replaceAll("\\", "/").replace(/^(?:\.\/)+/, "");
    if (isWorkHistoryRelativePath(normalized)) continue;
    if (entry.kind === "directory" && normalized === ".atum") {
      const children = await NodeFSP.readdir(NodePath.join(cwd, ".atum")).catch(() => null);
      if (children !== null && children.every((name) => name === "history")) {
        continue;
      }
    }
    filtered.push(entry);
  }
  return filtered;
}

export function mapWorkFileWriteErrorToProjectError(
  input: Pick<WorkFilesWriteInput, "cwd" | "relativePath">,
  cause: WorkFileWriter.WorkFileWriteError | KnownWorkspaces.UnknownWorkspaceError,
): WorkFilesWriteError {
  switch (cause._tag) {
    case "UnknownWorkspaceError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "workspace_path_outside_root",
        message: cause.message,
        cause,
      });
    case "WorkFileMissingBaseError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "missing_base",
        message: cause.message,
        cause,
      });
    case "WorkFileAlreadyExistsError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "file_exists",
        currentSha256: cause.currentSha256,
        message: cause.message,
        cause,
      });
    case "WorkFileStaleBaseError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "stale_file",
        currentSha256: cause.currentSha256,
        message: cause.message,
        cause,
      });
    case "WorkFileFlushConflictError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "flush_conflict",
        message: cause.message,
        cause,
      });
    case "WorkFileReconcileRequiredError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "reconcile_required",
        heldRequestId: cause.requestId,
        message: cause.message,
        cause,
      });
    case "WorkFileInvalidPathError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "workspace_path_outside_root",
        message: cause.message,
        cause,
      });
    case "WorkFileNotFoundError":
    case "WorkFileIoError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "operation_failed",
        message: cause.message,
        cause,
      });
  }
}

export function mapWorkFileWriteErrorToHistoryError(
  cause: WorkFileWriter.WorkFileWriteError | KnownWorkspaces.UnknownWorkspaceError,
): WorkFilesHistoryError {
  switch (cause._tag) {
    case "UnknownWorkspaceError":
    case "WorkFileInvalidPathError":
      return new WorkFilesHistoryError({
        code: "invalid_path",
        message: cause.message,
      });
    case "WorkFileNotFoundError":
      return new WorkFilesHistoryError({
        code: "not_found",
        message: cause.message,
      });
    case "WorkFileStaleBaseError":
      return new WorkFilesHistoryError({
        code: "stale_base",
        message: cause.message,
        currentSha256: cause.currentSha256,
      });
    case "WorkFileMissingBaseError":
      return new WorkFilesHistoryError({
        code: "missing_base",
        message: cause.message,
      });
    default:
      return new WorkFilesHistoryError({
        code: "io_error",
        message: cause.message,
      });
  }
}

export const writeWorkFileViaRpc = Effect.fn("workRpcHelpers.writeWorkFileViaRpc")(function* (
  knownWorkspaces: KnownWorkspaces.KnownWorkspaces["Service"] | undefined,
  workFileWriter: WorkFileWriter.WorkFileWriter["Service"],
  input: WorkFilesWriteInput & {
    readonly threadId: NonNullable<WorkFilesWriteInput["threadId"]>;
  },
  panel?: WorkPanelService.WorkPanelService["Service"],
): Effect.fn.Return<WorkFilesWriteResult, WorkFilesWriteError> {
  if (input.expectedSha256 === undefined) {
    return yield* new WorkFilesWriteError({
      cwd: input.cwd,
      relativePath: input.relativePath,
      failure: "missing_base",
      message: "Work writes require a base hash.",
    });
  }
  if (knownWorkspaces !== undefined) {
    yield* knownWorkspaces
      .assertContains(input.cwd)
      .pipe(Effect.mapError((cause) => mapWorkFileWriteErrorToProjectError(input, cause)));
  }

  const contents =
    input.encoding === "base64"
      ? Buffer.from(input.contents, "base64")
      : Buffer.from(input.contents, "utf8");

  const result = yield* workFileWriter
    .write({
      threadId: input.threadId,
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
      baseSha256: input.expectedSha256,
      contents,
      writer: input.writer ?? "user",
      requestId: input.requestId ?? NodeCrypto.randomUUID(),
      ...(input.liveRequestIds === undefined ? {} : { liveRequestIds: input.liveRequestIds }),
    })
    .pipe(Effect.mapError((cause) => mapWorkFileWriteErrorToProjectError(input, cause)));

  if (result.status === "already_committed") {
    return {
      relativePath: result.relativePath,
      resultSha256: result.resultSha256,
      alreadyCommitted: true,
      currentSha256: result.currentSha256,
    };
  }
  if (panel && input.writer !== "restore" && !input.liveRequestIds?.length) {
    const path = result.relativePath;
    yield* panel
      .appendUserEdits(input.threadId, [{ path, summary: { kind: "opaque", path } }])
      .pipe(Effect.ignore);
  }
  return {
    relativePath: result.relativePath,
    resultSha256: result.resultSha256,
    alreadyCommitted: false,
    currentSha256: result.resultSha256,
  };
});
