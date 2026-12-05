// @effect-diagnostics nodeBuiltinImport:off -- Run bounded local validators and preview renderers safely on vetted snapshots.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import * as NodeServices from "@effect/platform-node/NodeServices";
import type { WorkDeliverableFormat } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";

import * as ProcessRunner from "../../../processRunner.ts";
import {
  readWorkAuthoringRuntimeEnv,
  validateWorkspaceDeliverable,
  writeWorkspacePreviewFileSafe,
  type WorkDeliverableValidationFinding,
} from "../../../project/workDeliverable.ts";

const VALIDATOR_TIMEOUT_MS = 20_000;
const RENDERER_TIMEOUT_MS = 25_000;
const MAX_EXEC_OUTPUT_BYTES = 16_384;
const MAX_PREVIEW_PAGES_DEFAULT = 6;
const MAX_PREVIEW_PAGES_HARD = 16;

export interface RenderPreviewOutput {
  readonly valid: boolean;
  readonly format: WorkDeliverableFormat;
  readonly relativePath: string;
  readonly validation: {
    readonly valid: boolean;
    readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
    readonly externalValidatorRan: boolean;
    readonly externalValidatorOutput?: string;
  };
  readonly rendered: boolean;
  readonly previewPaths: ReadonlyArray<string>;
  readonly rendererUnavailable?: string;
}

interface ExecResult {
  readonly ok: boolean;
  readonly exitCode: number | null;
  readonly stdout: string;
  readonly stderr: string;
  readonly timedOut: boolean;
  readonly notFound: boolean;
}

const isNotFoundCause = (cause: unknown): boolean => {
  if (cause === null || typeof cause !== "object") return false;
  if ("code" in cause && cause.code === "ENOENT") return true;
  if ("reason" in cause) return isNotFoundCause(cause.reason);
  if ("cause" in cause) return isNotFoundCause(cause.cause);
  if (
    "message" in cause &&
    typeof cause.message === "string" &&
    /\bENOENT\b/u.test(cause.message)
  ) {
    return true;
  }
  return false;
};

const runBoundedProcess = (
  runner: ProcessRunner.ProcessRunner["Service"],
  command: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly timeoutMs: number },
): Effect.Effect<ExecResult> =>
  runner
    .run({
      command,
      args,
      ...(options.cwd === undefined ? {} : { cwd: options.cwd }),
      timeout: Duration.millis(options.timeoutMs),
      maxOutputBytes: MAX_EXEC_OUTPUT_BYTES,
      outputMode: "truncate",
      timeoutBehavior: "timedOutResult",
    })
    .pipe(
      Effect.map((output): ExecResult => ({
        ok: !output.timedOut && output.code === 0,
        exitCode: output.code,
        stdout: output.stdout,
        stderr: output.stderr,
        timedOut: output.timedOut,
        notFound: false,
      })),
      Effect.catch((error) =>
        Effect.succeed<ExecResult>({
          ok: false,
          exitCode: null,
          stdout: "",
          stderr: error.message,
          timedOut: error._tag === "ProcessTimeoutError",
          notFound: error._tag === "ProcessSpawnError" && isNotFoundCause(error.cause),
        }),
      ),
    );

const findExecutable = (
  runner: ProcessRunner.ProcessRunner["Service"],
  candidates: ReadonlyArray<string>,
): Effect.Effect<string | undefined> =>
  Effect.gen(function* () {
    for (const candidate of candidates) {
      if (NodePath.isAbsolute(candidate)) {
        const accessible = yield* Effect.tryPromise({
          try: () => NodeFSP.access(candidate, NodeFS.constants.X_OK),
          catch: () => undefined,
        }).pipe(
          Effect.as(true),
          Effect.orElseSucceed(() => false),
        );
        if (accessible) return candidate;
        continue;
      }
      const probe = yield* runBoundedProcess(
        runner,
        process.platform === "win32" ? "where" : "which",
        [candidate],
        { timeoutMs: 3_000 },
      );
      if (probe.ok) {
        const firstLine = probe.stdout
          .split(/\r?\n/u)
          .find((line) => line.trim().length > 0)
          ?.trim();
        if (firstLine) return firstLine;
      }
    }
    return undefined;
  });

export const safePreviewDirName = (relativePath: string): string => {
  const stem = NodePath.basename(relativePath, NodePath.extname(relativePath))
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  const hash = NodeCrypto.createHash("sha256").update(relativePath).digest("hex").slice(0, 8);
  return `${stem || "preview"}-${hash}`;
};

export const copyBoundedPngsToWorkspace = async (
  workspaceRoot: string,
  previewSubdirRel: string,
  sourcePngs: ReadonlyArray<string>,
  maxPages: number,
): Promise<ReadonlyArray<string>> => {
  const saved: string[] = [];
  for (const [index, src] of sourcePngs.slice(0, maxPages).entries()) {
    const fileName = `page-${String(index + 1).padStart(2, "0")}.png`;
    const data = await NodeFSP.readFile(src);
    const written = await writeWorkspacePreviewFileSafe(
      workspaceRoot,
      previewSubdirRel,
      fileName,
      data,
    );
    saved.push(written.relativePath);
  }
  return saved;
};

const runExternalValidator = (
  runner: ProcessRunner.ProcessRunner["Service"],
  validatorPath: string,
  pythonPath: string | undefined,
  targetAbsolutePath: string,
  workspaceRoot: string,
): Effect.Effect<{
  readonly ran: boolean;
  readonly valid: boolean;
  readonly output?: string;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}> =>
  Effect.gen(function* () {
    const isPython = validatorPath.toLowerCase().endsWith(".py");
    if (isPython && pythonPath === undefined) {
      return {
        ran: false,
        valid: true,
        findings: [
          {
            severity: "warning",
            message: "Host Python runtime is not configured for the external validator.",
          },
        ],
      };
    }
    const command = isPython ? pythonPath! : validatorPath;
    const args = isPython ? ["-I", "-B", validatorPath, targetAbsolutePath] : [targetAbsolutePath];
    const result = yield* runBoundedProcess(runner, command, args, {
      cwd: workspaceRoot,
      timeoutMs: VALIDATOR_TIMEOUT_MS,
    });
    if (result.notFound) {
      return {
        ran: false,
        valid: true,
        findings: [
          {
            severity: "warning",
            message: "Configured external validator executable was not found.",
          },
        ],
      };
    }
    const combined = [result.stdout.trim(), result.stderr.trim()]
      .filter(Boolean)
      .join("\n")
      .slice(0, 4_000);
    if (result.timedOut) {
      return {
        ran: true,
        valid: false,
        ...(combined ? { output: combined } : {}),
        findings: [{ severity: "error", message: "External validator timed out." }],
      };
    }
    if (!result.ok) {
      return {
        ran: true,
        valid: false,
        ...(combined ? { output: combined } : {}),
        findings: [
          {
            severity: "error",
            message: combined || `External validator exited with code ${String(result.exitCode)}.`,
          },
        ],
      };
    }
    return {
      ran: true,
      valid: true,
      ...(combined ? { output: combined } : {}),
      findings: [],
    };
  });

export interface LocalPreviewRenderer {
  readonly renderOffice: (input: {
    readonly workspaceRoot: string;
    readonly absolutePath: string;
    readonly relativePath: string;
    readonly previewSubdirRel: string;
    readonly maxPages: number;
  }) => Promise<
    | { readonly rendered: true; readonly previewPaths: ReadonlyArray<string> }
    | { readonly rendered: false; readonly reason: string }
  >;
  readonly renderMarkup?: (input: {
    readonly workspaceRoot: string;
    readonly absolutePath: string;
    readonly relativePath: string;
    readonly previewSubdirRel: string;
  }) => Promise<
    | { readonly rendered: true; readonly previewPaths: ReadonlyArray<string> }
    | { readonly rendered: false; readonly reason: string }
  >;
}

const makeDefaultProcessRunner = () =>
  ProcessRunner.make().pipe(Effect.provide(NodeServices.layer));

export const makeDefaultLocalPreviewRenderer = (
  runner: ProcessRunner.ProcessRunner["Service"],
): LocalPreviewRenderer => ({
  renderOffice: async ({ workspaceRoot, absolutePath, previewSubdirRel, maxPages }) => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-work-preview-"));
    try {
      const soffice = await Effect.runPromise(
        findExecutable(runner, [
          "soffice",
          "libreoffice",
          "/Applications/LibreOffice.app/Contents/MacOS/soffice",
        ]),
      );
      const pdftoppm = soffice
        ? await Effect.runPromise(findExecutable(runner, ["pdftoppm"]))
        : undefined;
      if (soffice && pdftoppm) {
        const convert = await Effect.runPromise(
          runBoundedProcess(
            runner,
            soffice,
            ["--headless", "--convert-to", "pdf", "--outdir", tempDir, absolutePath],
            { timeoutMs: RENDERER_TIMEOUT_MS },
          ),
        );
        if (convert.ok) {
          const files = await NodeFSP.readdir(tempDir);
          const pdfFile = files.find((name) => name.toLowerCase().endsWith(".pdf"));
          if (pdfFile) {
            const prefix = NodePath.join(tempDir, "slide");
            const raster = await Effect.runPromise(
              runBoundedProcess(
                runner,
                pdftoppm,
                [
                  "-png",
                  "-r",
                  "150",
                  "-f",
                  "1",
                  "-l",
                  String(maxPages),
                  NodePath.join(tempDir, pdfFile),
                  prefix,
                ],
                { timeoutMs: RENDERER_TIMEOUT_MS },
              ),
            );
            if (raster.ok) {
              const pngs = (await NodeFSP.readdir(tempDir))
                .filter((name) => name.startsWith("slide-") && name.endsWith(".png"))
                .sort((a, b) => a.localeCompare(b, undefined, { numeric: true }))
                .map((name) => NodePath.join(tempDir, name));
              if (pngs.length > 0) {
                const saved = await copyBoundedPngsToWorkspace(
                  workspaceRoot,
                  previewSubdirRel,
                  pngs,
                  maxPages,
                );
                if (saved.length > 0) {
                  return { rendered: true, previewPaths: saved };
                }
              }
            }
          }
        }
      }

      if (process.platform === "darwin") {
        const qlmanage = await Effect.runPromise(findExecutable(runner, ["qlmanage"]));
        if (qlmanage) {
          const ql = await Effect.runPromise(
            runBoundedProcess(runner, qlmanage, ["-t", "-s", "1200", "-o", tempDir, absolutePath], {
              timeoutMs: 15_000,
            }),
          );
          if (ql.ok) {
            const pngs = (await NodeFSP.readdir(tempDir))
              .filter((name) => name.toLowerCase().endsWith(".png"))
              .sort()
              .map((name) => NodePath.join(tempDir, name));
            if (pngs.length > 0) {
              const saved = await copyBoundedPngsToWorkspace(
                workspaceRoot,
                previewSubdirRel,
                pngs,
                maxPages,
              );
              if (saved.length > 0) {
                return { rendered: true, previewPaths: saved };
              }
            }
          }
        }
      }

      return {
        rendered: false,
        reason:
          "No local visual preview renderer (soffice + pdftoppm or qlmanage) is installed; returned structural validation report only.",
      };
    } finally {
      await NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    }
  },
});

export const defaultLocalPreviewRenderer: LocalPreviewRenderer = {
  renderOffice: async (input) => {
    const runner = await Effect.runPromise(makeDefaultProcessRunner());
    return makeDefaultLocalPreviewRenderer(runner).renderOffice(input);
  },
};

const writeVettedTempFile = async (
  bytes: Buffer,
  format: WorkDeliverableFormat,
): Promise<{ readonly tempDir: string; readonly tempFilePath: string }> => {
  const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-work-vetted-"));
  const tempFilePath = NodePath.join(tempDir, `deliverable.${format}`);
  try {
    const handle = await NodeFSP.open(
      tempFilePath,
      NodeFS.constants.O_WRONLY |
        NodeFS.constants.O_CREAT |
        NodeFS.constants.O_EXCL |
        NodeFS.constants.O_NOFOLLOW,
      0o600,
    );
    try {
      await handle.writeFile(bytes);
    } finally {
      await handle.close();
    }
    return { tempDir, tempFilePath };
  } catch (error) {
    await NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined);
    throw error;
  }
};

export const renderAndValidateWorkPreview = Effect.fn("Work.renderAndValidatePreview")(
  function* (input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly maxPages?: number | undefined;
    readonly renderer?: LocalPreviewRenderer | undefined;
    readonly processRunner?: ProcessRunner.ProcessRunner["Service"] | undefined;
  }): Effect.fn.Return<
    | { readonly ok: true; readonly output: RenderPreviewOutput }
    | { readonly ok: false; readonly message: string }
  > {
    const checked = yield* validateWorkspaceDeliverable(input.workspaceRoot, input.relativePath);
    if (!checked.ok) {
      return checked;
    }

    const format = checked.result.format;
    const findings: WorkDeliverableValidationFinding[] = [...checked.result.findings];
    if (!checked.result.valid) {
      return {
        ok: true,
        output: {
          valid: false,
          format,
          relativePath: checked.result.relativePath,
          validation: {
            valid: false,
            findings,
            externalValidatorRan: false,
          },
          rendered: false,
          previewPaths: [],
        },
      };
    }

    const runner =
      input.processRunner ??
      Option.getOrUndefined(yield* Effect.serviceOption(ProcessRunner.ProcessRunner)) ??
      (yield* makeDefaultProcessRunner());

    const vetted = yield* Effect.tryPromise({
      try: () => writeVettedTempFile(checked.bytes, format),
      catch: (cause) =>
        cause instanceof Error ? cause.message : "Could not stage vetted deliverable snapshot.",
    }).pipe(Effect.result);
    if (vetted._tag === "Failure") {
      return { ok: false, message: vetted.failure };
    }

    const { tempDir, tempFilePath } = vetted.success;
    return yield* Effect.gen(function* () {
      let valid = true;
      let externalValidatorRan = false;
      let externalValidatorOutput: string | undefined;

      const env = readWorkAuthoringRuntimeEnv();
      const externalValidatorPath =
        format === "pptx" ? env.validatePptx : format === "xlsx" ? env.validateXlsx : undefined;
      if (externalValidatorPath !== undefined) {
        const extResult = yield* runExternalValidator(
          runner,
          externalValidatorPath,
          env.python,
          tempFilePath,
          input.workspaceRoot,
        );
        externalValidatorRan = extResult.ran;
        externalValidatorOutput = extResult.output;
        if (!extResult.valid) valid = false;
        findings.push(...extResult.findings);
      }

      if (!valid) {
        return {
          ok: true as const,
          output: {
            valid: false,
            format,
            relativePath: checked.result.relativePath,
            validation: {
              valid: false,
              findings,
              externalValidatorRan,
              ...(externalValidatorOutput === undefined ? {} : { externalValidatorOutput }),
            },
            rendered: false,
            previewPaths: [],
          },
        };
      }

      const maxPages = Math.min(
        MAX_PREVIEW_PAGES_HARD,
        Math.max(1, Math.trunc(input.maxPages ?? MAX_PREVIEW_PAGES_DEFAULT)),
      );
      const previewSubdirRel = NodePath.posix.join(
        ".work-previews",
        safePreviewDirName(checked.result.relativePath),
      );
      const renderer = input.renderer ?? makeDefaultLocalPreviewRenderer(runner);

      let rendered = false;
      let previewPaths: ReadonlyArray<string> = [];
      let rendererUnavailable: string | undefined;

      if (format === "html" || format === "svg") {
        if (renderer.renderMarkup !== undefined) {
          const markupResult = yield* Effect.tryPromise({
            try: () =>
              renderer.renderMarkup!({
                workspaceRoot: input.workspaceRoot,
                absolutePath: tempFilePath,
                relativePath: checked.result.relativePath,
                previewSubdirRel,
              }),
            catch: (cause) =>
              cause instanceof Error ? cause.message : "Preview markup rendering failed.",
          }).pipe(Effect.result);
          if (markupResult._tag === "Failure") {
            return { ok: false as const, message: markupResult.failure };
          }
          if (markupResult.success.rendered) {
            rendered = true;
            previewPaths = markupResult.success.previewPaths;
          } else {
            rendererUnavailable = markupResult.success.reason;
          }
        } else {
          rendererUnavailable =
            "Use html_preview to visually render HTML/SVG markup; structural validation report returned.";
        }
      } else {
        const officeResult = yield* Effect.tryPromise({
          try: () =>
            renderer.renderOffice({
              workspaceRoot: input.workspaceRoot,
              absolutePath: tempFilePath,
              relativePath: checked.result.relativePath,
              previewSubdirRel,
              maxPages,
            }),
          catch: (cause) =>
            cause instanceof Error ? cause.message : "Preview office rendering failed.",
        }).pipe(Effect.result);
        if (officeResult._tag === "Failure") {
          return { ok: false as const, message: officeResult.failure };
        }
        if (officeResult.success.rendered) {
          rendered = true;
          previewPaths = officeResult.success.previewPaths;
        } else {
          rendererUnavailable = officeResult.success.reason;
        }
      }

      return {
        ok: true as const,
        output: {
          valid,
          format,
          relativePath: checked.result.relativePath,
          validation: {
            valid,
            findings,
            externalValidatorRan,
            ...(externalValidatorOutput === undefined ? {} : { externalValidatorOutput }),
          },
          rendered,
          previewPaths,
          ...(rendererUnavailable === undefined ? {} : { rendererUnavailable }),
        },
      };
    }).pipe(
      Effect.ensuring(
        Effect.promise(() =>
          NodeFSP.rm(tempDir, { recursive: true, force: true }).catch(() => undefined),
        ),
      ),
    );
  },
);
