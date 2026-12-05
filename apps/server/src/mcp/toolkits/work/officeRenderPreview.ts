// @effect-diagnostics nodeBuiltinImport:off -- Run bounded local validators and preview renderers safely without shell interpolation.
import * as NodeChildProcess from "node:child_process";
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import type { WorkDeliverableFormat } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import {
  readWorkAuthoringRuntimeEnv,
  resolveWorkspaceFileSafe,
  validateWorkspaceDeliverable,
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

const execBounded = (
  file: string,
  args: ReadonlyArray<string>,
  options: { readonly cwd?: string; readonly timeoutMs: number },
): Promise<ExecResult> =>
  new Promise((resolve) => {
    NodeChildProcess.execFile(
      file,
      [...args],
      {
        cwd: options.cwd,
        timeout: options.timeoutMs,
        maxBuffer: MAX_EXEC_OUTPUT_BYTES * 4,
        windowsHide: true,
      },
      (error, stdout, stderr) => {
        const out = String(stdout ?? "").slice(0, MAX_EXEC_OUTPUT_BYTES);
        const err = String(stderr ?? "").slice(0, MAX_EXEC_OUTPUT_BYTES);
        if (!error) {
          resolve({
            ok: true,
            exitCode: 0,
            stdout: out,
            stderr: err,
            timedOut: false,
            notFound: false,
          });
          return;
        }
        const nodeErr = error as NodeJS.ErrnoException & {
          killed?: boolean;
          code?: number | string;
        };
        const notFound = nodeErr.code === "ENOENT";
        const timedOut = nodeErr.killed === true;
        const exitCode = typeof nodeErr.code === "number" ? nodeErr.code : null;
        resolve({ ok: false, exitCode, stdout: out, stderr: err, timedOut, notFound });
      },
    );
  });

const findExecutable = async (candidates: ReadonlyArray<string>): Promise<string | undefined> => {
  for (const candidate of candidates) {
    if (NodePath.isAbsolute(candidate)) {
      try {
        await NodeFSP.access(candidate, NodeFS.constants.X_OK);
        return candidate;
      } catch {
        continue;
      }
    }
    const probe = await execBounded(process.platform === "win32" ? "where" : "which", [candidate], {
      timeoutMs: 3_000,
    });
    if (probe.ok) {
      const firstLine = probe.stdout
        .split(/\r?\n/u)
        .find((line) => line.trim().length > 0)
        ?.trim();
      if (firstLine) return firstLine;
    }
  }
  return undefined;
};

const safePreviewDirName = (relativePath: string): string => {
  const stem = NodePath.basename(relativePath, NodePath.extname(relativePath))
    .toLowerCase()
    .replace(/[^a-z0-9]+/gu, "-")
    .replace(/^-+|-+$/gu, "")
    .slice(0, 32);
  const hash = NodeCrypto.createHash("sha256").update(relativePath).digest("hex").slice(0, 8);
  return `${stem || "preview"}-${hash}`;
};

const copyBoundedPngsToWorkspace = async (
  workspaceRoot: string,
  previewSubdirRel: string,
  sourcePngs: ReadonlyArray<string>,
  maxPages: number,
): Promise<ReadonlyArray<string>> => {
  const resolvedRoot = NodePath.resolve(workspaceRoot);
  const canonicalRoot = await NodeFSP.realpath(resolvedRoot);
  const targetDir = NodePath.join(canonicalRoot, previewSubdirRel);
  const resolvedTarget = resolveWorkspaceFileSafe(workspaceRoot, previewSubdirRel);
  if (resolvedTarget === undefined) return [];
  await NodeFSP.mkdir(targetDir, { recursive: true });
  const saved: string[] = [];
  for (const [index, src] of sourcePngs.slice(0, maxPages).entries()) {
    const fileName = `page-${String(index + 1).padStart(2, "0")}.png`;
    const destRel = NodePath.posix.join(previewSubdirRel, fileName);
    const destCheck = resolveWorkspaceFileSafe(workspaceRoot, destRel);
    if (destCheck === undefined) continue;
    const data = await NodeFSP.readFile(src);
    await NodeFSP.writeFile(destCheck.absolutePath, data);
    saved.push(destCheck.relativePath);
  }
  return saved;
};

const runExternalValidator = async (
  validatorPath: string,
  pythonPath: string | undefined,
  targetAbsolutePath: string,
  workspaceRoot: string,
): Promise<{
  readonly ran: boolean;
  readonly valid: boolean;
  readonly output?: string;
  readonly findings: ReadonlyArray<WorkDeliverableValidationFinding>;
}> => {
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
  const result = await execBounded(command, args, {
    cwd: workspaceRoot,
    timeoutMs: VALIDATOR_TIMEOUT_MS,
  });
  if (result.notFound) {
    return {
      ran: false,
      valid: true,
      findings: [
        { severity: "warning", message: "Configured external validator executable was not found." },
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
};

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

export const defaultLocalPreviewRenderer: LocalPreviewRenderer = {
  renderOffice: async ({ workspaceRoot, absolutePath, previewSubdirRel, maxPages }) => {
    const tempDir = await NodeFSP.mkdtemp(NodePath.join(NodeOS.tmpdir(), "atum-work-preview-"));
    try {
      const soffice = await findExecutable([
        "soffice",
        "libreoffice",
        "/Applications/LibreOffice.app/Contents/MacOS/soffice",
      ]);
      const pdftoppm = soffice ? await findExecutable(["pdftoppm"]) : undefined;
      if (soffice && pdftoppm) {
        const convert = await execBounded(
          soffice,
          ["--headless", "--convert-to", "pdf", "--outdir", tempDir, absolutePath],
          { timeoutMs: RENDERER_TIMEOUT_MS },
        );
        if (convert.ok) {
          const files = await NodeFSP.readdir(tempDir);
          const pdfFile = files.find((name) => name.toLowerCase().endsWith(".pdf"));
          if (pdfFile) {
            const prefix = NodePath.join(tempDir, "slide");
            const raster = await execBounded(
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
        const qlmanage = await findExecutable(["qlmanage"]);
        if (qlmanage) {
          const ql = await execBounded(
            qlmanage,
            ["-t", "-s", "1200", "-o", tempDir, absolutePath],
            { timeoutMs: 15_000 },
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
};

export const renderAndValidateWorkPreview = Effect.fn("Work.renderAndValidatePreview")(
  function* (input: {
    readonly workspaceRoot: string;
    readonly relativePath: string;
    readonly maxPages?: number | undefined;
    readonly renderer?: LocalPreviewRenderer | undefined;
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
    let valid = checked.result.valid;
    let externalValidatorRan = false;
    let externalValidatorOutput: string | undefined;

    const env = readWorkAuthoringRuntimeEnv();
    const externalValidatorPath =
      format === "pptx" ? env.validatePptx : format === "xlsx" ? env.validateXlsx : undefined;
    if (externalValidatorPath !== undefined) {
      const extResult = yield* Effect.promise(() =>
        runExternalValidator(
          externalValidatorPath,
          env.python,
          checked.result.absolutePath,
          input.workspaceRoot,
        ),
      );
      externalValidatorRan = extResult.ran;
      externalValidatorOutput = extResult.output;
      if (!extResult.valid) valid = false;
      findings.push(...extResult.findings);
    }

    const maxPages = Math.min(
      MAX_PREVIEW_PAGES_HARD,
      Math.max(1, Math.trunc(input.maxPages ?? MAX_PREVIEW_PAGES_DEFAULT)),
    );
    const previewSubdirRel = NodePath.posix.join(
      ".work-previews",
      safePreviewDirName(checked.result.relativePath),
    );
    const renderer = input.renderer ?? defaultLocalPreviewRenderer;

    let rendered = false;
    let previewPaths: ReadonlyArray<string> = [];
    let rendererUnavailable: string | undefined;

    if (format === "html" || format === "svg") {
      if (renderer.renderMarkup !== undefined) {
        const markupResult = yield* Effect.promise(() =>
          renderer.renderMarkup!({
            workspaceRoot: input.workspaceRoot,
            absolutePath: checked.result.absolutePath,
            relativePath: checked.result.relativePath,
            previewSubdirRel,
          }),
        );
        if (markupResult.rendered) {
          rendered = true;
          previewPaths = markupResult.previewPaths;
        } else {
          rendererUnavailable = markupResult.reason;
        }
      } else {
        rendererUnavailable =
          "Use html_preview to visually render HTML/SVG markup; structural validation report returned.";
      }
    } else {
      const officeResult = yield* Effect.promise(() =>
        renderer.renderOffice({
          workspaceRoot: input.workspaceRoot,
          absolutePath: checked.result.absolutePath,
          relativePath: checked.result.relativePath,
          previewSubdirRel,
          maxPages,
        }),
      );
      if (officeResult.rendered) {
        rendered = true;
        previewPaths = officeResult.previewPaths;
      } else {
        rendererUnavailable = officeResult.reason;
      }
    }

    return {
      ok: true,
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
  },
);
