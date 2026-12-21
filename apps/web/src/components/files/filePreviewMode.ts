import type { AssetResource, ProjectReadFileError, ScopedThreadRef } from "@t3tools/contracts";
import { mediaFileReference } from "@t3tools/client-runtime/media-reference";
import { officePreviewKind } from "@t3tools/shared/filePreview";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";
import { mSource, msg } from "gt-react";

import type { MessageResolver } from "~/i18n/messages";

export function resolveFilePreviewPath(path: string | null, cwd: string): string | null {
  if (path === null) return null;
  return path === "." || workspaceRelativeFilePath(path, cwd) === "." ? null : path;
}

export const isMarkdownPreviewFile = (path: string): boolean =>
  /\.(?:md|mdx|markdown|mdown|mkd)$/i.test(path);

export function filePreviewReadErrorMessage(
  error: ProjectReadFileError,
  resolve: MessageResolver = mSource,
): string {
  switch (error.failure) {
    case "path_not_file":
      return resolve(msg("The path is a directory or special file, not a regular file."));
    case "binary_file":
      return resolve(msg("The file is binary and cannot be displayed as text."));
    case "workspace_path_outside_root":
      return resolve(msg("The requested path is outside the workspace."));
    case "resolved_path_outside_root":
      return resolve(msg("The path resolves to a location outside the workspace."));
    case "operation_failed":
      return error.operation === "realpath-workspace-root"
        ? resolve(msg("The workspace folder could not be accessed."))
        : resolve(
            msg("The file could not be accessed or read. It may be missing or inaccessible."),
          );
    default:
      return error.message;
  }
}

/** Code keeps the file list beside a file; Work opens a document on its own (owner 2026-11-29).
 * Each mode remembers its own choice, so hiding it in one never hides it in the other. */
export function fileExplorerPreference(workMode: boolean) {
  return workMode
    ? { storageKey: "atum.work.fileExplorerOpen", openByDefault: false }
    : { storageKey: "t3code.fileExplorerOpen", openByDefault: true };
}

/** Work edits a .docx in place (owner 2026-11-29), and a .xlsx, .pptx or .html page while its
 * studio's flag is on (plan 6.2, 6.3), when it may write the file and the server takes binary
 * writes; everything else keeps the read-only viewer. Returns the path to write. */
export function workEditableOfficePath(input: {
  readonly workMode: boolean;
  readonly previewPath: string | null;
  readonly hostFile: boolean;
  readonly canWriteFiles: boolean;
  readonly binaryFileWrites: boolean;
  readonly sheetsStudio?: boolean | undefined;
  readonly slidesStudio?: boolean | undefined;
  readonly designStudio?: boolean | undefined;
}): string | null {
  const { previewPath } = input;
  if (
    !input.workMode ||
    previewPath === null ||
    input.hostFile ||
    !input.canWriteFiles ||
    !input.binaryFileWrites
  ) {
    return null;
  }
  // An HTML page while the design studio is on (plan 6.3); `.svg` is never edited here (G-8).
  if (input.designStudio === true && /\.html?$/iu.test(previewPath)) return previewPath;
  const kind = officePreviewKind({ name: previewPath });
  return kind === "docx" ||
    (kind === "xlsx" && input.sheetsStudio === true) ||
    (kind === "pptx" && input.slidesStudio === true)
    ? previewPath
    : null;
}

export function shouldShowFileExplorer(input: {
  readonly relativePath: string | null;
  readonly explorerOpen: boolean;
  readonly attachmentOpen: boolean;
}): boolean {
  if (input.attachmentOpen || (input.relativePath && isHostPath(input.relativePath))) {
    return false;
  }
  return input.explorerOpen || input.relativePath === null;
}

/**
 * The server only signs `workspace-file` assets below the workspace root, so a
 * file opened from outside it, such as an absolute link in the thread, goes
 * through the host `media-file` resource the direct media viewer uses.
 */
export function workspaceAssetResource(input: {
  readonly kind: "workspace-file" | "media-file";
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly workMode?: boolean;
  readonly workspaceRoot: string;
  readonly absolutePath: string;
}): AssetResource {
  if (input.draft) {
    // Only relative draft pages receive the workspace grant for sibling assets and editing.
    const relativePath =
      input.workMode && input.kind === "workspace-file" && /\.html?$/iu.test(input.absolutePath)
        ? workspaceRelativeFilePath(input.absolutePath, input.workspaceRoot)
        : null;
    return {
      _tag: "draft-workspace-file",
      cwd: input.workspaceRoot,
      path: relativePath && !isHostPath(relativePath) ? relativePath : input.absolutePath,
    };
  }
  const insideWorkspace =
    mediaFileReference(input.absolutePath, input.workspaceRoot).relativePath !== undefined;
  return {
    _tag: insideWorkspace ? input.kind : "media-file",
    threadId: input.threadRef.threadId,
    path: input.absolutePath,
  };
}
