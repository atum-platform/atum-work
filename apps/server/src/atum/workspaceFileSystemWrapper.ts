// oxlint-disable effecttsgo/node-builtin-import -- contained binary/optimistic writes open with O_NOFOLLOW and compute SHA-256 directly
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";

import {
  WorkFilesWriteError,
  type WorkFilesWriteInput,
  type WorkFilesWriteResult,
} from "@t3tools/shared/workRpc";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";

import * as KnownWorkspaces from "../workspace/KnownWorkspaces.ts";
import * as WorkspaceEntries from "../workspace/WorkspaceEntries.ts";
import * as WorkspaceFileSystem from "../workspace/WorkspaceFileSystem.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";

export class WorkspaceStaleFileError extends Schema.TaggedError<WorkspaceStaleFileError>()(
  "WorkspaceStaleFileError",
  {
    workspaceRoot: Schema.String,
    relativePath: Schema.String,
    resolvedPath: Schema.String,
  },
) {
  override get message(): string {
    return `Workspace file '${this.relativePath}' in '${this.workspaceRoot}' changed on disk since it was loaded.`;
  }
}

const UTF8_BOM = "\uFEFF";

const isGitMetadataName = (segment: string) => {
  const name = (segment.split(":")[0] ?? "").replace(/[. ]+$/, "").toUpperCase();
  return name === ".GIT" || name === "GIT~1";
};

/** Null when nothing can be read there, which never matches an expected hash. */
async function fileSha256(filePath: string): Promise<string | null> {
  try {
    const bytes = await NodeFSP.readFile(filePath);
    return NodeCrypto.createHash("sha256").update(bytes).digest("hex");
  } catch {
    return null;
  }
}

async function startsWithUtf8Bom(filePath: string): Promise<boolean> {
  const handle = await NodeFSP.open(
    filePath,
    NodeFS.constants.O_RDONLY |
      (NodeFS.constants.O_NOFOLLOW ?? 0) |
      (NodeFS.constants.O_NONBLOCK ?? 0),
  ).catch(() => null);
  if (!handle) return false;
  try {
    const { bytesRead, buffer } = await handle.read(Buffer.alloc(3), 0, 3, 0);
    return bytesRead === 3 && buffer[0] === 0xef && buffer[1] === 0xbb && buffer[2] === 0xbf;
  } catch {
    return false;
  } finally {
    await handle.close();
  }
}

export type StandaloneWorkWriteError =
  | WorkspaceFileSystem.WorkspaceFileSystemError
  | KnownWorkspaces.UnknownWorkspaceError
  | WorkspacePaths.WorkspacePathOutsideRootError
  | WorkspaceStaleFileError;

/**
 * Performs a contained standalone Work file write (supporting `encoding: "base64"` and
 * `expectedSha256` optimistic concurrency without touching upstream `ProjectWriteFileInput`).
 */
export const writeWorkFileStandalone = Effect.fn("AtumWorkspaceFileSystem.writeWorkFileStandalone")(
  function* (
    input: WorkFilesWriteInput,
  ): Effect.fn.Return<
    WorkFilesWriteResult,
    StandaloneWorkWriteError,
    | WorkspaceFileSystem.WorkspaceFileSystem
    | FileSystem.FileSystem
    | Path.Path
    | WorkspacePaths.WorkspacePaths
    | KnownWorkspaces.KnownWorkspaces
    | WorkspaceEntries.WorkspaceEntries
  > {
    const base = yield* WorkspaceFileSystem.WorkspaceFileSystem;
    if (input.encoding !== "base64" && input.expectedSha256 === undefined) {
      const result = yield* base.writeFile({
        cwd: input.cwd,
        relativePath: input.relativePath,
        contents: input.contents,
      });
      return { relativePath: result.relativePath };
    }

    const fileSystem = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    const workspacePaths = yield* WorkspacePaths.WorkspacePaths;
    const knownWorkspaces = yield* KnownWorkspaces.KnownWorkspaces;
    const workspaceEntries = yield* WorkspaceEntries.WorkspaceEntries;

    const isInsideRealRoot = (realRoot: string, realTarget: string) => {
      const relative = path.relative(realRoot, realTarget);
      return !(
        relative.startsWith(`..${path.sep}`) ||
        relative === ".." ||
        path.isAbsolute(relative)
      );
    };

    const isInGitFolder = async (absolutePath: string) => {
      if (absolutePath.split(path.sep).some(isGitMetadataName)) return true;
      for (let folder = path.dirname(absolutePath); ; folder = path.dirname(folder)) {
        const [head, commondir, objects, refs, dotGit] = await Promise.all(
          ["HEAD", "commondir", "objects", "refs", ".git"].map((name) =>
            NodeFSP.lstat(path.join(folder, name)).catch((error: NodeJS.ErrnoException) => {
              if (error.code === "ENOENT" || error.code === "ENOTDIR") return null;
              throw error;
            }),
          ),
        );
        if (head && (commondir || (objects && refs))) return true;
        if (dotGit?.isFile() || path.dirname(folder) === folder) return false;
      }
    };

    yield* knownWorkspaces.assertContains(input.cwd);
    const target = yield* workspacePaths.resolveRelativePathWithinRoot({
      workspaceRoot: input.cwd,
      relativePath: input.relativePath,
    });
    const realWorkspaceRoot = yield* Effect.tryPromise({
      try: () => NodeFSP.realpath(path.resolve(input.cwd)),
      catch: (cause) =>
        new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: input.cwd,
          operation: "realpath-workspace-root",
          cause,
        }),
    });
    const segments = path.relative(input.cwd, target.absolutePath).split(path.sep);
    const realTargetPath = yield* Effect.tryPromise({
      try: async () => {
        for (let depth = segments.length; depth > 0; depth--) {
          const candidate = path.join(realWorkspaceRoot, ...segments.slice(0, depth));
          try {
            return path.join(await NodeFSP.realpath(candidate), ...segments.slice(depth));
          } catch (error) {
            const exists = await NodeFSP.lstat(candidate).then(
              () => true,
              () => false,
            );
            if ((error as NodeJS.ErrnoException).code !== "ENOENT" || exists) throw error;
          }
        }
        return path.join(realWorkspaceRoot, ...segments);
      },
      catch: (cause) =>
        new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: target.absolutePath,
          operationPath: target.absolutePath,
          operation: "realpath-target",
          cause,
        }),
    });
    const namedTargetPath = path.join(realWorkspaceRoot, ...segments);
    const checkGit = (checkedPath: string) =>
      Effect.tryPromise({
        try: () => isInGitFolder(checkedPath),
        catch: (cause) =>
          new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: checkedPath,
            operation: "stat",
            cause,
          }),
      });
    if (
      !isInsideRealRoot(realWorkspaceRoot, realTargetPath) ||
      (yield* checkGit(realTargetPath)) ||
      (yield* checkGit(namedTargetPath))
    ) {
      return yield* new WorkspaceFileSystem.WorkspaceFilePathEscapeError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedWorkspaceRoot: realWorkspaceRoot,
        resolvedPath: realTargetPath,
      });
    }

    const replacesFile = yield* fileSystem
      .exists(realTargetPath)
      .pipe(Effect.orElseSucceed(() => false));

    if (
      input.expectedSha256 !== undefined &&
      (yield* Effect.promise(() => fileSha256(realTargetPath))) !== input.expectedSha256
    ) {
      return yield* new WorkspaceStaleFileError({
        workspaceRoot: input.cwd,
        relativePath: input.relativePath,
        resolvedPath: realTargetPath,
      });
    }

    const binary = input.encoding === "base64";
    const keepsBom =
      !binary &&
      replacesFile &&
      !input.contents.startsWith(UTF8_BOM) &&
      (yield* Effect.promise(() => startsWithUtf8Bom(realTargetPath)));
    const contents = binary
      ? Buffer.from(input.contents, "base64")
      : keepsBom
        ? UTF8_BOM + input.contents
        : input.contents;

    yield* fileSystem.makeDirectory(path.dirname(realTargetPath), { recursive: true }).pipe(
      Effect.mapError(
        (cause) =>
          new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
            workspaceRoot: input.cwd,
            relativePath: input.relativePath,
            resolvedPath: realTargetPath,
            operationPath: path.dirname(realTargetPath),
            operation: "make-directory",
            cause,
          }),
      ),
    );
    yield* Effect.tryPromise({
      try: () =>
        NodeFSP.writeFile(realTargetPath, contents, {
          flag:
            NodeFS.constants.O_WRONLY |
            NodeFS.constants.O_CREAT |
            NodeFS.constants.O_TRUNC |
            (NodeFS.constants.O_NOFOLLOW ?? 0),
        }),
      catch: (cause) =>
        new WorkspaceFileSystem.WorkspaceFileSystemOperationError({
          workspaceRoot: input.cwd,
          relativePath: input.relativePath,
          resolvedPath: realTargetPath,
          operationPath: realTargetPath,
          operation: "write-file",
          cause,
        }),
    });
    if (!replacesFile) {
      yield* workspaceEntries.refresh(input.cwd);
    }
    const resultSha256 = NodeCrypto.createHash("sha256")
      .update(typeof contents === "string" ? Buffer.from(contents, "utf8") : contents)
      .digest("hex");
    return {
      relativePath: target.relativePath,
      resultSha256,
      alreadyCommitted: false,
      currentSha256: resultSha256,
    };
  },
);

export function mapStandaloneWorkWriteError(
  input: Pick<WorkFilesWriteInput, "cwd" | "relativePath">,
  error: StandaloneWorkWriteError,
): WorkFilesWriteError {
  switch (error._tag) {
    case "UnknownWorkspaceError":
    case "WorkspacePathOutsideRootError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "workspace_path_outside_root",
        message: error.message,
        cause: error,
      });
    case "WorkspaceFilePathEscapeError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "workspace_path_outside_root",
        resolvedPath: error.resolvedPath,
        resolvedWorkspaceRoot: error.resolvedWorkspaceRoot,
        message: error.message,
        cause: error,
      });
    case "WorkspaceStaleFileError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "stale_file",
        resolvedPath: error.resolvedPath,
        message: error.message,
        cause: error,
      });
    case "WorkspaceFileSystemOperationError":
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "operation_failed",
        resolvedPath: error.resolvedPath,
        operation: error.operation,
        operationPath: error.operationPath,
        message: error.message,
        cause: error,
      });
    default:
      return new WorkFilesWriteError({
        cwd: input.cwd,
        relativePath: input.relativePath,
        failure: "operation_failed",
        message: error.message,
        cause: error,
      });
  }
}

/**
 * Identity wrapper preserved for layer composition ergonomics; standalone Work writes now
 * execute through `work.files.write` (`writeWorkFileStandalone`) while upstream
 * `WorkspaceFileSystem` handles standard text writes untouched.
 */
export function wrapWorkspaceFileSystemForAtum<E, R>(
  baseLayer: Layer.Layer<WorkspaceFileSystem.WorkspaceFileSystem, E, R>,
): Layer.Layer<WorkspaceFileSystem.WorkspaceFileSystem, E, R> {
  return baseLayer;
}
