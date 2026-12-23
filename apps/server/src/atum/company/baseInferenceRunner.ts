/**
 * Stateless Isolated Company Base Inference Runner, Live Authority Fence,
 * and Immediate Cancellation / Epoch Revocation Controller
 * (REQ-TEAMSPACE-SIMPLE-BASE-01, S3 §3 & §6).
 *
 * Purely additive module: leaves Personal Work and existing 0646 Company Work paths untouched.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real subprocess process-group spawning and POSIX SIGTERM/SIGKILL delivery.
import * as NodeChildProcess from "node:child_process";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- SHA-256 input digest binding and random per-turn scratch nonces.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Ephemeral 0o700 per-turn directory provisioning and cleanup verification.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Isolated per-turn paths.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";

import { canonicalizeCompanyPath } from "./companyMode.ts";
import {
  assertNoSymlinkWithinBoundary,
  assertPathDisjointFromPersonalRoots,
  assertValidCompanyBaseEpoch,
  assertValidCompanyBaseId,
  BaseInferenceProfileError,
  buildIsolatedBaseInferenceEnv,
  credentialSecretValues,
  COMPANY_BASE_CLAUDE_LOCKED_SETTINGS,
  COMPANY_BASE_CODEX_FILE_ONLY_CONFIG,
  type CompanyBaseCredentialStore,
  type CompanyBaseInferenceProvider,
  ensurePrivateDir0700,
  isBaseInferenceProfileError,
  isCompanyBaseInferenceProvider,
  type IsolatedTurnDirectories,
  type PersonalRootsReference,
  provisionCompanyBaseLayout,
  writePrivateFile0600,
} from "./baseInferenceProfile.ts";

function isPosixPlatform(): boolean {
  return Effect.runSync(HostProcess.Platform) !== "win32";
}

function defaultNowMs(): number {
  return Effect.runSync(Clock.currentTimeMillis);
}

/** Hard-coded stateless text-only invariants enforced on every Company Base turn (S3 §3). */
export const STATELESS_BASE_INFERENCE_CONSTRAINTS = Object.freeze({
  textOnly: true as const,
  toolsEnabled: false as const,
  attachedTerminalsEnabled: false as const,
  historyListingEnabled: false as const,
  projectAccessEnabled: false as const,
  persistentThreadsEnabled: false as const,
  crossRoomContinuationEnabled: false as const,
});

export const DEFAULT_MAX_PROMPT_UTF8_BYTES = 256 * 1024;
export const DEFAULT_MAX_OUTPUT_UTF8_BYTES = 512 * 1024;
export const DEFAULT_SIGKILL_GRACE_MS = 2_000;
export const DEFAULT_SIGKILL_CONFIRM_MS = 2_000;

const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;
const SAFE_MODEL_RE = /^[A-Za-z0-9._:/-]{1,200}$/u;

const ALLOWED_GRANT_KEYS: ReadonlySet<string> = new Set([
  "companyId",
  "botId",
  "roomIncarnation",
  "processGeneration",
  "deviceId",
  "epoch",
  "provider",
  "model",
  "inputDigest",
  "turnId",
  "deadlineMs",
]);

const ALLOWED_REQUEST_KEYS: ReadonlySet<string> = new Set([
  "grant",
  "promptText",
  "systemInstructions",
  "maxOutputBytes",
]);

export interface CompanyBaseInferenceGrant {
  readonly companyId: string;
  readonly botId: string;
  readonly roomIncarnation: string;
  readonly processGeneration: number;
  readonly deviceId: string;
  readonly epoch: number;
  readonly provider: CompanyBaseInferenceProvider;
  readonly model: string;
  readonly inputDigest: string;
  readonly turnId: string;
  readonly deadlineMs: number;
}

export interface CompanyBaseInferenceRequest {
  readonly grant: CompanyBaseInferenceGrant;
  readonly promptText: string;
  readonly systemInstructions?: string | undefined;
  readonly maxOutputBytes?: number | undefined;
}

export type BaseInferenceValidationFailureCode =
  | "invalid_request_shape"
  | "unknown_field"
  | "invalid_grant_field"
  | "binding_mismatch"
  | "stale_epoch"
  | "expired_grant"
  | "input_digest_mismatch"
  | "prompt_too_large"
  | "replayed_turn_id";

export type BaseInferenceValidationResult =
  | {
      readonly ok: true;
      readonly request: CompanyBaseInferenceRequest;
    }
  | {
      readonly ok: false;
      readonly code: BaseInferenceValidationFailureCode;
      readonly reason: string;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  return leftBuf.length === rightBuf.length && NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

/** Deterministic SHA-256 input digest binding prompt text and optional immutable instructions. */
export function computeBaseInferenceInputDigest(input: {
  readonly promptText: string;
  readonly systemInstructions?: string | undefined;
}): string {
  const payload = JSON.stringify({
    promptText: input.promptText,
    ...(input.systemInstructions !== undefined
      ? { systemInstructions: input.systemInstructions }
      : {}),
  });
  return NodeCrypto.createHash("sha256").update(payload, "utf8").digest("hex");
}

export interface ExpectedGrantBinding {
  readonly companyId?: string | undefined;
  readonly deviceId: string;
  readonly processGeneration: number;
  readonly activeEpoch: number;
  readonly nowMs: number;
  readonly maxPromptBytes?: number | undefined;
}

/**
 * Strictly validates a closed-shape per-turn inference request and grant, rejecting any
 * unknown/extra fields, binding mismatches, stale epochs, expired deadlines, or digest drift.
 */
export function validateCompanyBaseInferenceRequest(
  rawRequest: unknown,
  binding: ExpectedGrantBinding,
): BaseInferenceValidationResult {
  if (!isPlainRecord(rawRequest)) {
    return {
      ok: false,
      code: "invalid_request_shape",
      reason: "Inference request must be a plain JSON object.",
    };
  }
  for (const key of Object.keys(rawRequest)) {
    if (!ALLOWED_REQUEST_KEYS.has(key)) {
      return {
        ok: false,
        code: "unknown_field",
        reason: `Inference request contains forbidden or unknown field "${key}".`,
      };
    }
  }

  const rawGrant = rawRequest.grant;
  if (!isPlainRecord(rawGrant)) {
    return {
      ok: false,
      code: "invalid_request_shape",
      reason: "Inference request.grant must be a plain JSON object.",
    };
  }
  for (const key of Object.keys(rawGrant)) {
    if (!ALLOWED_GRANT_KEYS.has(key)) {
      return {
        ok: false,
        code: "unknown_field",
        reason: `Inference grant contains forbidden or unknown field "${key}".`,
      };
    }
  }

  if (typeof rawRequest.promptText !== "string" || rawRequest.promptText.length === 0) {
    return {
      ok: false,
      code: "invalid_request_shape",
      reason: "promptText must be a non-empty string.",
    };
  }
  const maxPromptBytes = binding.maxPromptBytes ?? DEFAULT_MAX_PROMPT_UTF8_BYTES;
  if (Buffer.byteLength(rawRequest.promptText, "utf8") > maxPromptBytes) {
    return {
      ok: false,
      code: "prompt_too_large",
      reason: `promptText exceeds maximum allowed UTF-8 size (${maxPromptBytes} bytes).`,
    };
  }
  if (
    rawRequest.systemInstructions !== undefined &&
    typeof rawRequest.systemInstructions !== "string"
  ) {
    return {
      ok: false,
      code: "invalid_request_shape",
      reason: "systemInstructions must be a string when present.",
    };
  }
  if (
    rawRequest.maxOutputBytes !== undefined &&
    (typeof rawRequest.maxOutputBytes !== "number" ||
      !Number.isSafeInteger(rawRequest.maxOutputBytes) ||
      rawRequest.maxOutputBytes <= 0 ||
      rawRequest.maxOutputBytes > DEFAULT_MAX_OUTPUT_UTF8_BYTES * 4)
  ) {
    return {
      ok: false,
      code: "invalid_request_shape",
      reason: "maxOutputBytes must be a bounded positive safe integer.",
    };
  }

  // Validate grant fields strictly.
  const stringFields = ["companyId", "botId", "roomIncarnation", "deviceId", "turnId"] as const;
  for (const field of stringFields) {
    const val = rawGrant[field];
    if (typeof val !== "string") {
      return {
        ok: false,
        code: "invalid_grant_field",
        reason: `grant.${field} must be a non-empty string.`,
      };
    }
    try {
      assertValidCompanyBaseId(val, `grant.${field}`);
    } catch (error) {
      return {
        ok: false,
        code: "invalid_grant_field",
        reason: error instanceof Error ? error.message : `Invalid grant.${field}.`,
      };
    }
  }

  if (!isCompanyBaseInferenceProvider(rawGrant.provider)) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: `grant.provider must be "codex" or "claude".`,
    };
  }
  if (typeof rawGrant.model !== "string" || !SAFE_MODEL_RE.test(rawGrant.model)) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: "grant.model must be a valid non-empty model identifier.",
    };
  }
  if (typeof rawGrant.inputDigest !== "string" || !SHA256_HEX_RE.test(rawGrant.inputDigest)) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: "grant.inputDigest must be a 64-character lowercase SHA-256 hex digest.",
    };
  }
  if (
    typeof rawGrant.processGeneration !== "number" ||
    !Number.isSafeInteger(rawGrant.processGeneration) ||
    rawGrant.processGeneration < 0
  ) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: "grant.processGeneration must be a non-negative safe integer.",
    };
  }
  if (
    typeof rawGrant.epoch !== "number" ||
    !Number.isSafeInteger(rawGrant.epoch) ||
    rawGrant.epoch < 1
  ) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: "grant.epoch must be a positive safe integer.",
    };
  }
  if (
    typeof rawGrant.deadlineMs !== "number" ||
    !Number.isSafeInteger(rawGrant.deadlineMs) ||
    rawGrant.deadlineMs <= 0
  ) {
    return {
      ok: false,
      code: "invalid_grant_field",
      reason: "grant.deadlineMs must be a positive safe integer timestamp.",
    };
  }

  const grant: CompanyBaseInferenceGrant = {
    companyId: (rawGrant.companyId as string).trim(),
    botId: (rawGrant.botId as string).trim(),
    roomIncarnation: (rawGrant.roomIncarnation as string).trim(),
    processGeneration: rawGrant.processGeneration,
    deviceId: (rawGrant.deviceId as string).trim(),
    epoch: rawGrant.epoch,
    provider: rawGrant.provider,
    model: rawGrant.model,
    inputDigest: rawGrant.inputDigest,
    turnId: (rawGrant.turnId as string).trim(),
    deadlineMs: rawGrant.deadlineMs,
  };

  // Binding checks.
  if (binding.companyId !== undefined && grant.companyId !== binding.companyId) {
    return {
      ok: false,
      code: "binding_mismatch",
      reason: `grant.companyId "${grant.companyId}" does not match bound company "${binding.companyId}".`,
    };
  }
  if (grant.deviceId !== binding.deviceId) {
    return {
      ok: false,
      code: "binding_mismatch",
      reason: `grant.deviceId "${grant.deviceId}" does not match local device "${binding.deviceId}".`,
    };
  }
  if (grant.processGeneration !== binding.processGeneration) {
    return {
      ok: false,
      code: "binding_mismatch",
      reason: `grant.processGeneration ${grant.processGeneration} does not match current generation ${binding.processGeneration}.`,
    };
  }
  if (grant.epoch !== binding.activeEpoch) {
    return {
      ok: false,
      code: "stale_epoch",
      reason: `grant.epoch ${grant.epoch} does not match active company epoch ${binding.activeEpoch}.`,
    };
  }
  if (binding.nowMs >= grant.deadlineMs) {
    return {
      ok: false,
      code: "expired_grant",
      reason: `Grant expired at ${grant.deadlineMs} (now=${binding.nowMs}).`,
    };
  }

  const expectedDigest = computeBaseInferenceInputDigest({
    promptText: rawRequest.promptText,
    ...(rawRequest.systemInstructions !== undefined
      ? { systemInstructions: rawRequest.systemInstructions }
      : {}),
  });
  if (!constantTimeHexEqual(grant.inputDigest, expectedDigest)) {
    return {
      ok: false,
      code: "input_digest_mismatch",
      reason: "grant.inputDigest does not match SHA-256 digest of prompt input.",
    };
  }

  return {
    ok: true,
    request: {
      grant,
      promptText: rawRequest.promptText,
      ...(rawRequest.systemInstructions !== undefined
        ? { systemInstructions: rawRequest.systemInstructions }
        : {}),
      ...(rawRequest.maxOutputBytes !== undefined
        ? { maxOutputBytes: rawRequest.maxOutputBytes }
        : {}),
    },
  };
}

export type AuthorityCheckStage = "pre_dispatch" | "chunk" | "pre_accept";

export type AuthorityCheckDecision =
  | {
      readonly allowed: true;
      readonly activeEpoch: number;
    }
  | {
      readonly allowed: false;
      readonly reason: string;
      readonly partition?: boolean | undefined;
      readonly revokedEpoch?: number | undefined;
    };

export type AuthorityCheckFn = (
  grant: CompanyBaseInferenceGrant,
  stage: AuthorityCheckStage,
) => Promise<AuthorityCheckDecision> | AuthorityCheckDecision;

export interface IsolatedCommandSpec {
  readonly command: string;
  readonly args: ReadonlyArray<string>;
  /** Optional stdin payload delivered to the stateless subprocess; defaults to promptText. */
  readonly stdinPayload?: string | undefined;
}

export type IsolatedCommandResolver = (context: {
  readonly grant: CompanyBaseInferenceGrant;
  readonly promptText: string;
  readonly systemInstructions?: string | undefined;
  readonly turnDirs: IsolatedTurnDirectories;
  readonly constraints: typeof STATELESS_BASE_INFERENCE_CONSTRAINTS;
}) => IsolatedCommandSpec;

export interface CancellationReceipt {
  readonly turnId: string;
  readonly companyId: string;
  readonly epoch: number;
  readonly status: "acknowledged" | "unresolved";
  readonly reason: string;
  readonly requestedAtMs: number;
  readonly completedAtMs: number;
  readonly signalSequence: ReadonlyArray<"SIGTERM" | "SIGKILL">;
  readonly pid: number | null;
  readonly scratchCleaned: boolean;
  readonly unresolvedReason?: string | undefined;
}

export interface EpochRevocationReceipt {
  readonly companyId: string;
  readonly previousEpoch: number;
  readonly newEpoch: number;
  readonly reason: string;
  readonly revokedAtMs: number;
  readonly completedAtMs: number;
  readonly cancelledTurns: ReadonlyArray<CancellationReceipt>;
  readonly allAcknowledged: boolean;
  readonly unresolvedCount: number;
}

export type BaseInferenceTurnFailureCode =
  | BaseInferenceValidationFailureCode
  | "profile_error"
  | "authority_denied"
  | "authority_partition"
  | "cancelled"
  | "epoch_revoked"
  | "deadline_exceeded"
  | "output_too_large"
  | "subprocess_failed";

export type BaseInferenceTurnResult =
  | {
      readonly ok: true;
      readonly turnId: string;
      readonly companyId: string;
      readonly epoch: number;
      readonly outputText: string;
      readonly chunks: ReadonlyArray<string>;
      readonly turnRootCleaned: boolean;
    }
  | {
      readonly ok: false;
      readonly turnId: string;
      readonly companyId: string;
      readonly epoch: number;
      readonly code: BaseInferenceTurnFailureCode;
      readonly reason: string;
      readonly stage: AuthorityCheckStage | "validation" | "execution";
      readonly cancellationReceipt?: CancellationReceipt | undefined;
      readonly turnRootCleaned: boolean;
    };

type GenerationBinding = number | ((turnId: string) => number);

export interface CompanyBaseInferenceRunnerOptions {
  readonly baseStateRoot: string;
  readonly deviceId: string;
  readonly processGeneration: GenerationBinding;
  readonly credentialStore: CompanyBaseCredentialStore;
  readonly checkAuthority: AuthorityCheckFn;
  readonly resolveCommand: IsolatedCommandResolver;
  readonly hostEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly personalRoots?: PersonalRootsReference | undefined;
  readonly sigkillGraceMs?: number | undefined;
  readonly sigkillConfirmMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
}

interface InFlightTurnState {
  readonly grant: CompanyBaseInferenceGrant;
  readonly turnDirs: IsolatedTurnDirectories | null;
  child: NodeChildProcess.ChildProcess | null;
  childExited: boolean;
  cancelled: boolean;
  cancelReason: string | null;
  cancelRequestedAtMs: number | null;
  cancelIsEpochRevocation: boolean;
  accepted: boolean;
  terminationPromise: Promise<CancellationReceipt> | null;
  cleanupDone: boolean;
  cleanupSucceeded: boolean;
  onCancelSignal: (() => void) | null;
}

function isProcessAlive(pid: number, checkGroup: boolean): boolean {
  try {
    process.kill(checkGroup && isPosixPlatform() ? -pid : pid, 0);
    return true;
  } catch (error) {
    const code = (error as NodeJS.ErrnoException | undefined)?.code;
    // EPERM means process exists under another UID; ESRCH means dead.
    return code === "EPERM";
  }
}

function sendSignalToProcessGroup(pid: number, signal: "SIGTERM" | "SIGKILL"): boolean {
  if (isPosixPlatform()) {
    try {
      process.kill(-pid, signal);
      return true;
    } catch (error) {
      return (error as NodeJS.ErrnoException).code === "ESRCH";
    }
  }
  try {
    process.kill(pid, signal);
    return true;
  } catch {
    return false;
  }
}

function delayMs(ms: number): Promise<void> {
  return Effect.runPromise(Effect.sleep(Duration.millis(Math.max(0, ms))));
}

function provisionEphemeralTurnDirectories(input: {
  readonly scratchRoot: string;
  readonly companyRoot: string;
  readonly turnId: string;
  readonly provider: CompanyBaseInferenceProvider;
  readonly rawCredentialPayload: string;
  readonly personalRoots?: PersonalRootsReference | undefined;
}): IsolatedTurnDirectories {
  const safeTurnId = assertValidCompanyBaseId(input.turnId, "turnId");
  const nonce = NodeCrypto.randomBytes(8).toString("hex");
  const turnRoot = NodePath.join(input.scratchRoot, `turn-${safeTurnId}-${nonce}`);
  assertPathDisjointFromPersonalRoots(turnRoot, input.personalRoots);
  ensurePrivateDir0700(turnRoot, input.companyRoot);

  try {
    const canonicalTurnRoot = canonicalizeCompanyPath(turnRoot);
    const homeDir = NodePath.join(canonicalTurnRoot, "home");
    const codexHomeDir = NodePath.join(canonicalTurnRoot, "codex-home");
    const claudeConfigDir = NodePath.join(canonicalTurnRoot, "claude-config");
    const xdgRoot = NodePath.join(canonicalTurnRoot, "xdg");
    const xdgConfigHome = NodePath.join(xdgRoot, "config");
    const xdgStateHome = NodePath.join(xdgRoot, "state");
    const xdgCacheHome = NodePath.join(xdgRoot, "cache");
    const tmpDir = NodePath.join(canonicalTurnRoot, "tmp");
    const runDir = NodePath.join(canonicalTurnRoot, "run");
    const workDir = NodePath.join(canonicalTurnRoot, "work");

    for (const dir of [
      homeDir,
      codexHomeDir,
      claudeConfigDir,
      xdgRoot,
      xdgConfigHome,
      xdgStateHome,
      xdgCacheHome,
      tmpDir,
      runDir,
      workDir,
    ]) {
      ensurePrivateDir0700(dir, canonicalTurnRoot);
    }

    // Always write file-only config & locked settings so neither CLI can fall back to personal keychain/plugins.
    writePrivateFile0600(
      NodePath.join(codexHomeDir, "config.toml"),
      COMPANY_BASE_CODEX_FILE_ONLY_CONFIG,
      canonicalTurnRoot,
    );
    writePrivateFile0600(
      NodePath.join(claudeConfigDir, "settings.json"),
      COMPANY_BASE_CLAUDE_LOCKED_SETTINGS,
      canonicalTurnRoot,
    );

    // Materialize ONLY the verified company credential for the selected provider.
    if (input.provider === "codex") {
      writePrivateFile0600(
        NodePath.join(codexHomeDir, "auth.json"),
        input.rawCredentialPayload,
        canonicalTurnRoot,
      );
    } else {
      writePrivateFile0600(
        NodePath.join(claudeConfigDir, ".credentials.json"),
        input.rawCredentialPayload,
        canonicalTurnRoot,
      );
    }

    return {
      turnRoot: canonicalTurnRoot,
      homeDir,
      codexHomeDir,
      claudeConfigDir,
      xdgConfigHome,
      xdgStateHome,
      xdgCacheHome,
      tmpDir,
      runDir,
      workDir,
    };
  } catch (error) {
    cleanupTurnRoot(turnRoot);
    throw error;
  }
}

function cleanupTurnRoot(turnRoot: string | null): boolean {
  if (turnRoot === null) return true;
  try {
    NodeFS.rmSync(turnRoot, { recursive: true, force: true });
    return !NodeFS.existsSync(turnRoot);
  } catch {
    return false;
  }
}

/**
 * Stateless, isolated Company Base inference runner with atomic epoch fencing,
 * live authority verification at pre-dispatch / every chunk / pre-accept, and
 * real POSIX process-group SIGTERM -> SIGKILL cancellation.
 */
export class CompanyBaseInferenceRunner {
  private readonly baseStateRoot: string;
  private readonly deviceId: string;
  private readonly processGeneration: GenerationBinding;
  private readonly credentialStore: CompanyBaseCredentialStore;
  private readonly checkAuthority: AuthorityCheckFn;
  private readonly resolveCommand: IsolatedCommandResolver;
  private readonly hostEnv: Readonly<Record<string, string | undefined>> | undefined;
  private readonly personalRoots: PersonalRootsReference | undefined;
  private readonly sigkillGraceMs: number;
  private readonly sigkillConfirmMs: number;
  private readonly nowMs: () => number;

  private readonly activeEpochs = new Map<string, number>();
  private readonly seenTurnIds = new Set<string>();
  private readonly inFlightTurns = new Map<string, InFlightTurnState>();
  private readonly cancellationReceipts: Array<CancellationReceipt> = [];

  constructor(options: CompanyBaseInferenceRunnerOptions) {
    this.baseStateRoot = canonicalizeCompanyPath(options.baseStateRoot);
    this.deviceId = assertValidCompanyBaseId(options.deviceId, "deviceId");
    if (
      typeof options.processGeneration !== "function" &&
      (!Number.isSafeInteger(options.processGeneration) || options.processGeneration < 0)
    ) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "processGeneration must be a positive safe integer.",
      });
    }
    this.processGeneration = options.processGeneration;
    this.credentialStore = options.credentialStore;
    this.checkAuthority = options.checkAuthority;
    this.resolveCommand = options.resolveCommand;
    this.hostEnv = options.hostEnv;
    this.personalRoots = options.personalRoots;
    this.sigkillGraceMs = options.sigkillGraceMs ?? DEFAULT_SIGKILL_GRACE_MS;
    this.sigkillConfirmMs = options.sigkillConfirmMs ?? DEFAULT_SIGKILL_CONFIRM_MS;
    this.nowMs = options.nowMs ?? defaultNowMs;
  }

  /** Sets or advances the local active epoch for `companyId` (strictly non-decreasing). */
  setActiveEpoch(companyId: string, epoch: number): number {
    const safeCompanyId = assertValidCompanyBaseId(companyId, "companyId");
    const safeEpoch = assertValidCompanyBaseEpoch(epoch, "epoch");
    const current = this.activeEpochs.get(safeCompanyId) ?? 0;
    if (safeEpoch < current) {
      throw new BaseInferenceProfileError({
        code: "epoch_mismatch",
        reason: `Cannot move active epoch backwards for "${safeCompanyId}" (${safeEpoch} < ${current}).`,
      });
    }
    this.activeEpochs.set(safeCompanyId, safeEpoch);
    return safeEpoch;
  }

  getActiveEpoch(companyId: string): number {
    return this.activeEpochs.get(companyId) ?? 0;
  }

  getInFlightTurnIds(): ReadonlyArray<string> {
    return [...this.inFlightTurns.keys()];
  }

  getCancellationReceipts(companyId?: string): ReadonlyArray<CancellationReceipt> {
    if (companyId === undefined) return [...this.cancellationReceipts];
    return this.cancellationReceipts.filter((r) => r.companyId === companyId);
  }

  private isLocallyFenced(turn: InFlightTurnState): {
    readonly fenced: boolean;
    readonly code: "cancelled" | "epoch_revoked" | "deadline_exceeded";
    readonly reason: string;
  } {
    const activeEpoch = this.getActiveEpoch(turn.grant.companyId);
    if (activeEpoch > turn.grant.epoch) {
      return {
        fenced: true,
        code: "epoch_revoked",
        reason: `Company "${turn.grant.companyId}" active epoch advanced to ${activeEpoch} (turn epoch ${turn.grant.epoch}).`,
      };
    }
    if (turn.cancelled) {
      return {
        fenced: true,
        code: turn.cancelIsEpochRevocation ? "epoch_revoked" : "cancelled",
        reason: turn.cancelReason ?? "Turn cancelled.",
      };
    }
    if (this.nowMs() >= turn.grant.deadlineMs) {
      return {
        fenced: true,
        code: "deadline_exceeded",
        reason: `Turn deadline ${turn.grant.deadlineMs} exceeded.`,
      };
    }
    return { fenced: false, code: "cancelled", reason: "" };
  }

  private async evaluateAuthority(
    turn: InFlightTurnState,
    stage: AuthorityCheckStage,
  ): Promise<
    | { readonly ok: true }
    | {
        readonly ok: false;
        readonly code: BaseInferenceTurnFailureCode;
        readonly reason: string;
      }
  > {
    const localBefore = this.isLocallyFenced(turn);
    if (localBefore.fenced) {
      return { ok: false, code: localBefore.code, reason: localBefore.reason };
    }

    let decision: AuthorityCheckDecision;
    try {
      decision = await this.checkAuthority(turn.grant, stage);
    } catch (error) {
      // Fail closed immediately on online renewal partition — zero next-sync grace.
      const detail = error instanceof Error ? error.message : String(error);
      return {
        ok: false,
        code: "authority_partition",
        reason: `Authority check failed closed at ${stage} (partition/error): ${detail}`,
      };
    }

    // Re-check local fence synchronously right after await so concurrent cancel/revoke cannot lose the race.
    const localAfter = this.isLocallyFenced(turn);
    if (localAfter.fenced) {
      return { ok: false, code: localAfter.code, reason: localAfter.reason };
    }

    if (!decision.allowed) {
      if (
        decision.revokedEpoch !== undefined &&
        decision.revokedEpoch > this.getActiveEpoch(turn.grant.companyId)
      ) {
        this.activeEpochs.set(turn.grant.companyId, decision.revokedEpoch);
      }
      return {
        ok: false,
        code: decision.partition ? "authority_partition" : "authority_denied",
        reason: decision.reason,
      };
    }

    if (decision.activeEpoch !== turn.grant.epoch) {
      if (decision.activeEpoch > this.getActiveEpoch(turn.grant.companyId)) {
        this.activeEpochs.set(turn.grant.companyId, decision.activeEpoch);
      }
      return {
        ok: false,
        code: "epoch_revoked",
        reason: `Authority activeEpoch ${decision.activeEpoch} does not match turn epoch ${turn.grant.epoch} at ${stage}.`,
      };
    }

    return { ok: true };
  }

  private ensureTurnScratchCleaned(turn: InFlightTurnState): boolean {
    if (turn.cleanupDone) return turn.cleanupSucceeded;
    turn.cleanupDone = true;
    turn.cleanupSucceeded = cleanupTurnRoot(turn.turnDirs?.turnRoot ?? null);
    return turn.cleanupSucceeded;
  }

  private async terminateTurnSubprocess(
    turn: InFlightTurnState,
    reason: string,
    requestedAtMs: number,
  ): Promise<CancellationReceipt> {
    if (turn.terminationPromise !== null) {
      return turn.terminationPromise;
    }

    const work = (async (): Promise<CancellationReceipt> => {
      const signals: Array<"SIGTERM" | "SIGKILL"> = [];
      const child = turn.child;
      const pid = child?.pid ?? null;
      let unresolvedReason: string | undefined;

      if (
        child !== null &&
        pid !== null &&
        (!turn.childExited || (isPosixPlatform() && isProcessAlive(pid, true)))
      ) {
        // Keep stdout/stderr open during SIGTERM -> SIGKILL so the child isn't prematurely killed by SIGPIPE
        // before graceful SIGTERM handling; resume draining (discarded by on("data") fence) so pipes never stall exit.
        child.stdout?.resume();
        child.stderr?.resume();
        const waitForExit = new Promise<boolean>((resolve) => {
          if (turn.childExited || child.exitCode !== null || child.signalCode !== null) {
            resolve(true);
            return;
          }
          const onClose = () => {
            turn.childExited = true;
            resolve(true);
          };
          child.once("close", onClose);
          child.once("exit", onClose);
        });

        // Step 1: Deliver SIGTERM to the entire detached process group.
        signals.push("SIGTERM");
        sendSignalToProcessGroup(pid, "SIGTERM");

        const exitedAfterTerm = await Promise.race([
          waitForExit,
          delayMs(this.sigkillGraceMs).then(() => false),
        ]);

        const stillAliveAfterTerm = !exitedAfterTerm || isProcessAlive(pid, isPosixPlatform());

        // Step 2: Bounded escalation to SIGKILL if child or process group ignored SIGTERM.
        if (stillAliveAfterTerm) {
          signals.push("SIGKILL");
          sendSignalToProcessGroup(pid, "SIGKILL");
          await Promise.race([waitForExit, delayMs(this.sigkillConfirmMs).then(() => false)]);

          // Poll briefly for OS process table reaping after SIGKILL.
          const attempts = Math.ceil(Math.min(250, this.sigkillConfirmMs) / 15);
          for (
            let attempt = 0;
            attempt < attempts && isProcessAlive(pid, isPosixPlatform());
            attempt++
          ) {
            await delayMs(15);
          }

          if (isProcessAlive(pid, isPosixPlatform())) {
            unresolvedReason = `Process group ${pid} remained alive after SIGTERM -> SIGKILL escalation.`;
          }
        }
        child.stdout?.destroy();
        child.stderr?.destroy();
      }

      const scratchCleaned = this.ensureTurnScratchCleaned(turn);
      if (!scratchCleaned && unresolvedReason === undefined) {
        unresolvedReason = "Failed to remove ephemeral turn scratch directory.";
      }

      const receipt: CancellationReceipt = {
        turnId: turn.grant.turnId,
        companyId: turn.grant.companyId,
        epoch: turn.grant.epoch,
        status: unresolvedReason === undefined ? "acknowledged" : "unresolved",
        reason,
        requestedAtMs,
        completedAtMs: this.nowMs(),
        signalSequence: signals,
        pid,
        scratchCleaned,
        ...(unresolvedReason !== undefined ? { unresolvedReason } : {}),
      };
      this.cancellationReceipts.push(receipt);
      return receipt;
    })();

    turn.terminationPromise = work;
    return work;
  }

  /**
   * Immediately cancels an in-flight turn (including during its settled-publication window),
   * delivers SIGTERM -> bounded SIGKILL to its detached process group, cleans up scratch,
   * and returns structured cancellation evidence.
   */
  async cancelTurn(
    turnId: string,
    reason = "turn_cancelled",
    options?: { readonly isEpochRevocation?: boolean | undefined },
  ): Promise<CancellationReceipt> {
    const requestedAtMs = this.nowMs();
    const turn = this.inFlightTurns.get(turnId);
    if (!turn) {
      const existing = this.cancellationReceipts.find((r) => r.turnId === turnId);
      if (existing) return existing;
      const receipt: CancellationReceipt = {
        turnId,
        companyId: "unknown",
        epoch: 0,
        status: "acknowledged",
        reason: `${reason} (turn not in flight)`,
        requestedAtMs,
        completedAtMs: this.nowMs(),
        signalSequence: [],
        pid: null,
        scratchCleaned: true,
      };
      this.cancellationReceipts.push(receipt);
      return receipt;
    }

    // Mark cancelled synchronously BEFORE any await so chunk & pre_accept fences trip atomically.
    turn.cancelled = true;
    turn.cancelReason = reason;
    turn.cancelRequestedAtMs = requestedAtMs;
    if (options?.isEpochRevocation) {
      turn.cancelIsEpochRevocation = true;
    }
    turn.onCancelSignal?.();

    return this.terminateTurnSubprocess(turn, reason, requestedAtMs);
  }

  /**
   * Atomically bumps the company's active epoch fence, revokes older company credentials,
   * cancels every in-flight turn with `turn.epoch < newEpoch` (including settled-publication
   * windows), kills their process groups, cleans ephemeral scratch, and returns structured evidence.
   */
  async revokeEpoch(
    companyId: string,
    newEpoch: number,
    reason = "epoch_revoked",
    persistedProvider: CompanyBaseInferenceProvider | null = null,
  ): Promise<EpochRevocationReceipt> {
    const safeCompanyId = assertValidCompanyBaseId(companyId, "companyId");
    const safeNewEpoch = assertValidCompanyBaseEpoch(newEpoch, "newEpoch");
    const revokedAtMs = this.nowMs();

    // Atomic synchronous epoch bump BEFORE any await.
    const previousEpoch = this.getActiveEpoch(safeCompanyId);
    const effectiveNewEpoch = Math.max(previousEpoch, safeNewEpoch);
    this.activeEpochs.set(safeCompanyId, effectiveNewEpoch);

    // Synchronously mark every affected in-flight turn cancelled BEFORE any await.
    const affectedTurnIds: Array<string> = [];
    for (const [turnId, turn] of this.inFlightTurns.entries()) {
      if (turn.grant.companyId === safeCompanyId && turn.grant.epoch < effectiveNewEpoch) {
        turn.cancelled = true;
        turn.cancelReason = reason;
        turn.cancelRequestedAtMs = revokedAtMs;
        turn.cancelIsEpochRevocation = true;
        turn.onCancelSignal?.();
        affectedTurnIds.push(turnId);
      }
    }

    // Revoke credentials/pins for epochs < effectiveNewEpoch and terminate all affected turns concurrently.
    const [, cancelledTurns] = await Promise.all([
      this.credentialStore.revokeCompanyEpochsBelow(
        safeCompanyId,
        effectiveNewEpoch,
        revokedAtMs,
        previousEpoch,
        persistedProvider,
      ),
      Promise.all(
        affectedTurnIds.map((turnId) =>
          this.cancelTurn(turnId, reason, { isEpochRevocation: true }),
        ),
      ),
    ]);

    const unresolvedCount = cancelledTurns.filter((r) => r.status === "unresolved").length;
    return {
      companyId: safeCompanyId,
      previousEpoch,
      newEpoch: effectiveNewEpoch,
      reason,
      revokedAtMs,
      completedAtMs: this.nowMs(),
      cancelledTurns,
      allAcknowledged: unresolvedCount === 0,
      unresolvedCount,
    };
  }

  /**
   * Executes one stateless, isolated Company Base text-only inference turn with strict grant
   * validation, isolated credential materialization, sanitized env, and pre-dispatch / chunk /
   * pre-accept authority fencing.
   */
  async executeTurn(
    rawRequest: unknown,
    options?: {
      readonly onChunk?: ((chunk: string) => void) | undefined;
      readonly onTurnDirsProvisioned?: ((dirs: IsolatedTurnDirectories) => void) | undefined;
      readonly onChildSpawned?: ((pid: number) => void) | undefined;
      /**
       * Optional deterministic hook invoked AFTER child exits cleanly and BEFORE the final
       * `pre_accept` authority & cancellation fence — proves settled-publication-window revocation.
       */
      readonly beforeFinalAccept?:
        | ((grant: CompanyBaseInferenceGrant) => Promise<void> | void)
        | undefined;
    },
  ): Promise<BaseInferenceTurnResult> {
    const preliminaryCompanyId =
      isPlainRecord(rawRequest) &&
      isPlainRecord(rawRequest.grant) &&
      typeof rawRequest.grant.companyId === "string"
        ? rawRequest.grant.companyId.trim()
        : "unknown";
    const preliminaryTurnId =
      isPlainRecord(rawRequest) &&
      isPlainRecord(rawRequest.grant) &&
      typeof rawRequest.grant.turnId === "string"
        ? rawRequest.grant.turnId.trim()
        : "unknown";
    const preliminaryEpoch =
      isPlainRecord(rawRequest) &&
      isPlainRecord(rawRequest.grant) &&
      typeof rawRequest.grant.epoch === "number"
        ? rawRequest.grant.epoch
        : 0;

    const activeEpoch = this.getActiveEpoch(preliminaryCompanyId);
    const validated = validateCompanyBaseInferenceRequest(rawRequest, {
      deviceId: this.deviceId,
      processGeneration:
        typeof this.processGeneration === "function"
          ? this.processGeneration(preliminaryTurnId)
          : this.processGeneration,
      activeEpoch,
      nowMs: this.nowMs(),
    });
    if (!validated.ok) {
      return {
        ok: false,
        turnId: preliminaryTurnId,
        companyId: preliminaryCompanyId,
        epoch: preliminaryEpoch,
        code: validated.code,
        reason: validated.reason,
        stage: "validation",
        turnRootCleaned: true,
      };
    }

    const { grant, promptText, systemInstructions } = validated.request;
    const maxOutputBytes = validated.request.maxOutputBytes ?? DEFAULT_MAX_OUTPUT_UTF8_BYTES;

    if (this.seenTurnIds.has(grant.turnId)) {
      return {
        ok: false,
        turnId: grant.turnId,
        companyId: grant.companyId,
        epoch: grant.epoch,
        code: "replayed_turn_id",
        reason: `Turn ID "${grant.turnId}" has already been redeemed.`,
        stage: "validation",
        turnRootCleaned: true,
      };
    }
    this.seenTurnIds.add(grant.turnId);

    // Register turn state immediately so cancelTurn / revokeEpoch can fence it at any stage.
    const turnState: InFlightTurnState = {
      grant,
      turnDirs: null,
      child: null,
      childExited: false,
      cancelled: false,
      cancelReason: null,
      cancelRequestedAtMs: null,
      cancelIsEpochRevocation: false,
      accepted: false,
      terminationPromise: null,
      cleanupDone: false,
      cleanupSucceeded: false,
      onCancelSignal: null,
    };
    this.inFlightTurns.set(grant.turnId, turnState);

    try {
      // Stage 1: Live authority gate BEFORE credential loading or subprocess dispatch.
      const preDispatchAuth = await this.evaluateAuthority(turnState, "pre_dispatch");
      if (!preDispatchAuth.ok) {
        const cleaned = this.ensureTurnScratchCleaned(turnState);
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: preDispatchAuth.code,
          reason: preDispatchAuth.reason,
          stage: "pre_dispatch",
          turnRootCleaned: cleaned,
        };
      }

      // Load and verify company-scoped credentials (bidirectional reuse & expiry checked).
      let rawCredentialPayload: string;
      let companyLayoutRoot: string;
      let companyScratchRoot: string;
      try {
        const loaded = await this.credentialStore.loadVerifiedCompanyCredential({
          companyId: grant.companyId,
          epoch: grant.epoch,
          provider: grant.provider,
          nowMs: this.nowMs(),
        });
        const provisioned = provisionCompanyBaseLayout({
          baseStateRoot: this.baseStateRoot,
          companyId: grant.companyId,
          epoch: grant.epoch,
          personalRoots: this.personalRoots,
        });
        rawCredentialPayload = loaded.rawCredentialPayload;
        companyLayoutRoot = provisioned.companyRoot;
        companyScratchRoot = provisioned.scratchRoot;
      } catch (error) {
        const cleaned = this.ensureTurnScratchCleaned(turnState);
        const reason =
          isBaseInferenceProfileError(error) || error instanceof Error
            ? error.message
            : String(error);
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: "profile_error",
          reason,
          stage: "pre_dispatch",
          turnRootCleaned: cleaned,
        };
      }

      // Re-check local fence after async credential load.
      const fenceAfterCreds = this.isLocallyFenced(turnState);
      if (fenceAfterCreds.fenced) {
        const receipt = await this.terminateTurnSubprocess(
          turnState,
          fenceAfterCreds.reason,
          turnState.cancelRequestedAtMs ?? this.nowMs(),
        );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: fenceAfterCreds.code,
          reason: fenceAfterCreds.reason,
          stage: "pre_dispatch",
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      // Provision isolated ephemeral 0o700 per-turn directories & sanitized env.
      let turnDirs: IsolatedTurnDirectories;
      let sanitizedEnv: Record<string, string>;
      try {
        turnDirs = provisionEphemeralTurnDirectories({
          scratchRoot: companyScratchRoot,
          companyRoot: companyLayoutRoot,
          turnId: grant.turnId,
          provider: grant.provider,
          rawCredentialPayload,
          personalRoots: this.personalRoots,
        });
        (turnState as { turnDirs: IsolatedTurnDirectories | null }).turnDirs = turnDirs;
        options?.onTurnDirsProvisioned?.(turnDirs);

        assertNoSymlinkWithinBoundary(turnDirs.workDir, turnDirs.turnRoot);
        sanitizedEnv = buildIsolatedBaseInferenceEnv({
          hostEnv: this.hostEnv,
          turnDirs,
          companyId: grant.companyId,
          epoch: grant.epoch,
          turnId: grant.turnId,
          personalRoots: this.personalRoots,
        });
      } catch (error) {
        const cleaned = this.ensureTurnScratchCleaned(turnState);
        const reason = error instanceof Error ? error.message : String(error);
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: "profile_error",
          reason,
          stage: "pre_dispatch",
          turnRootCleaned: cleaned,
        };
      }

      const commandSpec = this.resolveCommand({
        grant,
        promptText,
        ...(systemInstructions !== undefined ? { systemInstructions } : {}),
        turnDirs,
        constraints: STATELESS_BASE_INFERENCE_CONSTRAINTS,
      });

      // Spawn stateless subprocess in its own detached POSIX process group inside empty 0o700 workDir.
      const child = NodeChildProcess.spawn(commandSpec.command, [...commandSpec.args], {
        cwd: turnDirs.workDir,
        env: sanitizedEnv,
        detached: isPosixPlatform(),
        stdio: ["pipe", "pipe", "pipe"],
      });
      turnState.child = child;
      if (child.pid !== undefined) {
        options?.onChildSpawned?.(child.pid);
      }

      // If cancelTurn / revokeEpoch arrived right as spawn happened, kill immediately.
      const fenceRightAfterSpawn = this.isLocallyFenced(turnState);
      if (fenceRightAfterSpawn.fenced) {
        const receipt = await this.terminateTurnSubprocess(
          turnState,
          fenceRightAfterSpawn.reason,
          turnState.cancelRequestedAtMs ?? this.nowMs(),
        );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: fenceRightAfterSpawn.code,
          reason: fenceRightAfterSpawn.reason,
          stage: "execution",
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      const secrets = [...credentialSecretValues(rawCredentialPayload)];
      const overlap = Math.max(48, ...secrets.map((value) => value.length));
      let tail = "";
      const chunks: Array<string> = [];
      let totalOutputBytes = 0;
      let streamFailure: {
        readonly code: BaseInferenceTurnFailureCode;
        readonly reason: string;
        readonly stage: AuthorityCheckStage | "execution";
      } | null = null;

      // Deadline fiber kills process group cleanly if grant expires mid-execution.
      const remainingMs = Math.max(1, grant.deadlineMs - this.nowMs());
      const deadlineFiber = Effect.runFork(
        Effect.sleep(Duration.millis(remainingMs)).pipe(
          Effect.andThen(
            Effect.sync(() => {
              if (!turnState.cancelled && !turnState.childExited) {
                turnState.cancelled = true;
                turnState.cancelReason = `Turn deadline ${grant.deadlineMs} exceeded.`;
                turnState.cancelRequestedAtMs = this.nowMs();
                streamFailure ??= {
                  code: "deadline_exceeded",
                  reason: turnState.cancelReason,
                  stage: "execution",
                };
                void this.terminateTurnSubprocess(turnState, turnState.cancelReason, this.nowMs());
              }
            }),
          ),
        ),
      );

      // Serialized stdout chunk processor: pauses stdout around every async authority check.
      let chunkChain = Promise.resolve();
      child.stdout.setEncoding("utf8");
      child.stdout.on("data", (chunk: string) => {
        if (streamFailure !== null || turnState.cancelled) return;
        child.stdout.pause();
        chunkChain = chunkChain.then(async () => {
          if (streamFailure !== null) return;
          const localFence = this.isLocallyFenced(turnState);
          if (localFence.fenced) {
            streamFailure = {
              code: localFence.code,
              reason: localFence.reason,
              stage: "chunk",
            };
            await this.terminateTurnSubprocess(
              turnState,
              localFence.reason,
              turnState.cancelRequestedAtMs ?? this.nowMs(),
            );
            child.stdout.destroy();
            return;
          }

          const chunkAuth = await this.evaluateAuthority(turnState, "chunk");
          if (!chunkAuth.ok) {
            streamFailure = {
              code: chunkAuth.code,
              reason: chunkAuth.reason,
              stage: "chunk",
            };
            turnState.cancelled = true;
            turnState.cancelReason = chunkAuth.reason;
            turnState.cancelRequestedAtMs = this.nowMs();
            await this.terminateTurnSubprocess(turnState, chunkAuth.reason, this.nowMs());
            child.stdout.destroy();
            return;
          }

          totalOutputBytes += Buffer.byteLength(chunk, "utf8");
          if (totalOutputBytes > maxOutputBytes) {
            streamFailure = {
              code: "output_too_large",
              reason: `Subprocess output exceeded maxOutputBytes (${maxOutputBytes}).`,
              stage: "chunk",
            };
            turnState.cancelled = true;
            turnState.cancelReason = streamFailure.reason;
            turnState.cancelRequestedAtMs = this.nowMs();
            await this.terminateTurnSubprocess(turnState, streamFailure.reason, this.nowMs());
            child.stdout.destroy();
            return;
          }

          // Final synchronous check before forwarding chunk to caller.
          const postAuthFence = this.isLocallyFenced(turnState);
          if (postAuthFence.fenced) {
            streamFailure = {
              code: postAuthFence.code,
              reason: postAuthFence.reason,
              stage: "chunk",
            };
            await this.terminateTurnSubprocess(
              turnState,
              postAuthFence.reason,
              turnState.cancelRequestedAtMs ?? this.nowMs(),
            );
            child.stdout.destroy();
            return;
          }

          const window = tail + chunk;
          if (
            /cbmg?_[A-Za-z0-9_-]{43}/u.test(window) ||
            secrets.some((value) => window.includes(value))
          ) {
            streamFailure = {
              code: "subprocess_failed",
              reason: "Credential in provider output.",
              stage: "chunk",
            };
            turnState.cancelled = true;
            await this.terminateTurnSubprocess(turnState, streamFailure.reason, this.nowMs());
            child.stdout.destroy();
            return;
          }
          tail = window.slice(-overlap);
          chunks.push(chunk);
          options?.onChunk?.(chunk);
          if (!turnState.cancelled && !child.stdout.destroyed) {
            child.stdout.resume();
          }
        });
      });

      child.stderr.resume();

      const exitResult = await new Promise<{
        readonly code: number | null;
        readonly signal: NodeJS.Signals | null;
        readonly spawnError: Error | null;
      }>((resolve) => {
        let settled = false;
        const finish = (result: {
          readonly code: number | null;
          readonly signal: NodeJS.Signals | null;
          readonly spawnError: Error | null;
        }) => {
          if (settled) return;
          settled = true;
          turnState.childExited = true;
          resolve(result);
        };
        child.once("error", (err) => finish({ code: null, signal: null, spawnError: err }));
        child.once("close", (code, signal) => finish({ code, signal, spawnError: null }));

        // Deliver prompt text over stdin and close immediately (stateless single-turn I/O).
        const stdinData = commandSpec.stdinPayload ?? promptText;
        child.stdin.on("error", () => {
          // Ignore EPIPE when child exits early or is killed.
        });
        child.stdin.end(stdinData, "utf8");
      });

      await Effect.runPromise(Fiber.interrupt(deadlineFiber));
      await chunkChain;
      if (child.pid !== undefined && isPosixPlatform() && isProcessAlive(child.pid, true)) {
        await this.terminateTurnSubprocess(turnState, "remaining_process_group", this.nowMs());
      }

      if (streamFailure !== null) {
        const failure = streamFailure as {
          readonly code: BaseInferenceTurnFailureCode;
          readonly reason: string;
          readonly stage: AuthorityCheckStage | "execution";
        };
        const receipt =
          turnState.terminationPromise !== null
            ? await turnState.terminationPromise
            : await this.terminateTurnSubprocess(
                turnState,
                failure.reason,
                turnState.cancelRequestedAtMs ?? this.nowMs(),
              );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: failure.code,
          reason: failure.reason,
          stage: failure.stage,
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      const fenceAfterExit = this.isLocallyFenced(turnState);
      if (fenceAfterExit.fenced) {
        const receipt =
          turnState.terminationPromise !== null
            ? await turnState.terminationPromise
            : await this.terminateTurnSubprocess(
                turnState,
                fenceAfterExit.reason,
                turnState.cancelRequestedAtMs ?? this.nowMs(),
              );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: fenceAfterExit.code,
          reason: fenceAfterExit.reason,
          stage: "execution",
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      if (exitResult.spawnError !== null || exitResult.code !== 0 || exitResult.signal !== null) {
        const cleaned = this.ensureTurnScratchCleaned(turnState);
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: "subprocess_failed",
          reason: "Isolated inference subprocess failed.",
          stage: child.pid === undefined ? "pre_dispatch" : "execution",
          turnRootCleaned: cleaned,
        };
      }

      // Settled-publication window: optional test/broker seam BEFORE final authority & cancel fence.
      if (options?.beforeFinalAccept !== undefined) {
        await options.beforeFinalAccept(grant);
      }

      // Stage 3: Pre-accept live authority + cancellation + epoch fence.
      // Guarantees zero late/stale result emission even if revocation arrives after child exit!
      const preAcceptAuth = await this.evaluateAuthority(turnState, "pre_accept");
      if (!preAcceptAuth.ok) {
        const receipt =
          turnState.terminationPromise !== null
            ? await turnState.terminationPromise
            : await this.terminateTurnSubprocess(
                turnState,
                preAcceptAuth.reason,
                turnState.cancelRequestedAtMs ?? this.nowMs(),
              );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: preAcceptAuth.code,
          reason: preAcceptAuth.reason,
          stage: "pre_accept",
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      // Final atomic synchronous fence before accepting output.
      const finalFence = this.isLocallyFenced(turnState);
      if (finalFence.fenced) {
        const receipt =
          turnState.terminationPromise !== null
            ? await turnState.terminationPromise
            : await this.terminateTurnSubprocess(
                turnState,
                finalFence.reason,
                turnState.cancelRequestedAtMs ?? this.nowMs(),
              );
        return {
          ok: false,
          turnId: grant.turnId,
          companyId: grant.companyId,
          epoch: grant.epoch,
          code: finalFence.code,
          reason: finalFence.reason,
          stage: "pre_accept",
          cancellationReceipt: receipt,
          turnRootCleaned: receipt.scratchCleaned,
        };
      }

      turnState.accepted = true;
      const cleaned = this.ensureTurnScratchCleaned(turnState);
      return {
        ok: true,
        turnId: grant.turnId,
        companyId: grant.companyId,
        epoch: grant.epoch,
        outputText: chunks.join(""),
        chunks,
        turnRootCleaned: cleaned,
      };
    } finally {
      this.ensureTurnScratchCleaned(turnState);
      this.inFlightTurns.delete(grant.turnId);
    }
  }
}
