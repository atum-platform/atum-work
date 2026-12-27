import type { AssetResource, ScopedThreadRef } from "@t3tools/contracts";
import { officePreviewKind } from "@t3tools/shared/filePreview";
import { isHostPath, workspaceRelativeFilePath } from "@t3tools/shared/path";

import { workspaceAssetResource } from "../components/files/filePreviewMode";

/**
 * Code keeps the file list beside a file; Work opens a document on its own (owner 2026-11-29).
 * Each mode remembers its own choice, so hiding it in one never hides it in the other.
 */
export function fileExplorerPreference(workMode: boolean) {
  return workMode
    ? { storageKey: "atum.work.fileExplorerOpen", openByDefault: false }
    : { storageKey: "t3code.fileExplorerOpen", openByDefault: true };
}

/**
 * Work edits a .docx in place (owner 2026-11-29), and a .xlsx, .pptx or .html page while its
 * studio's flag is on (plan 6.2, 6.3), when it may write the file and the server takes binary
 * writes; everything else keeps the read-only viewer. Returns the path to write.
 */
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

export function workWorkspaceAssetResource(input: {
  readonly kind: "workspace-file" | "media-file";
  readonly threadRef: ScopedThreadRef;
  readonly draft: boolean;
  readonly workMode?: boolean;
  readonly workspaceRoot: string;
  readonly absolutePath: string;
}): AssetResource {
  if (input.draft && input.workMode && input.kind === "workspace-file") {
    // Only relative draft pages receive the workspace grant for sibling assets and editing.
    const relativePath = /\.html?$/iu.test(input.absolutePath)
      ? workspaceRelativeFilePath(input.absolutePath, input.workspaceRoot)
      : null;
    if (relativePath && !isHostPath(relativePath)) {
      return {
        _tag: "draft-workspace-file",
        cwd: input.workspaceRoot,
        path: relativePath,
      };
    }
  }
  return workspaceAssetResource(input);
}
