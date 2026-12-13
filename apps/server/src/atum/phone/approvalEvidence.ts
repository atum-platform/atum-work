import type { OrchestrationV2TurnItem, RuntimeRequestId } from "@t3tools/contracts";

import { sha256Hex } from "./protocol.ts";

/**
 * Byte-exact canonical approval evidence (§6.6, P1-5).
 * Fixed key order, no whitespace, zero string trimming/quoting/normalization.
 */
export interface CanonicalApprovalEvidenceFields {
  readonly v: 1;
  readonly request: RuntimeRequestId;
  readonly provider: "codex" | "claude";
  readonly form: "line" | "argv";
  readonly line: string | null;
  readonly argv: ReadonlyArray<string> | null;
  readonly cwd: string | null;
  readonly timeoutMs: number | null;
  readonly background: boolean | null;
  readonly reason: string | null;
}

export interface PhoneApprovalEvidence {
  readonly canonical: string;
  readonly sha256: string;
}

export interface WirePhoneApprovalEvidence {
  readonly canonicalB64: string;
  readonly sha256: string;
}

/**
 * Build the exact canonical UTF-8 JSON text and SHA-256 hex digest (§6.6).
 * Fixed key order: v, request, provider, form, line, argv, cwd, timeoutMs, background, reason.
 */
export function buildCanonicalApprovalEvidence(
  fields: Omit<CanonicalApprovalEvidenceFields, "v">,
): PhoneApprovalEvidence {
  const canonical =
    `{"v":1` +
    `,"request":${JSON.stringify(fields.request)}` +
    `,"provider":${JSON.stringify(fields.provider)}` +
    `,"form":${JSON.stringify(fields.form)}` +
    `,"line":${JSON.stringify(fields.line)}` +
    `,"argv":${fields.argv === null ? "null" : `[${fields.argv.map((arg) => JSON.stringify(arg)).join(",")}]`}` +
    `,"cwd":${JSON.stringify(fields.cwd)}` +
    `,"timeoutMs":${fields.timeoutMs === null ? "null" : String(fields.timeoutMs)}` +
    `,"background":${fields.background === null ? "null" : fields.background ? "true" : "false"}` +
    `,"reason":${JSON.stringify(fields.reason)}}`;
  return {
    canonical,
    sha256: sha256Hex(Buffer.from(canonical, "utf8")),
  };
}

export function encodeEvidenceForPhone(evidence: PhoneApprovalEvidence): WirePhoneApprovalEvidence {
  return {
    canonicalB64: Buffer.from(evidence.canonical, "utf8").toString("base64url"),
    sha256: evidence.sha256,
  };
}

/**
 * Proven command action #1 (§6.6): Codex modern `CommandExecutionRequestApprovalParams`
 * with `kind` absent/`"command"`, unmodified non-empty `command`, and no `networkApprovalContext`.
 */
export function buildCodexModernCommandEvidence(
  requestId: RuntimeRequestId,
  payload: {
    readonly command?: string | null | undefined;
    readonly cwd?: string | null | undefined;
    readonly kind?: string | null | undefined;
    readonly networkApprovalContext?: unknown;
    readonly reason?: string | null | undefined;
  },
): PhoneApprovalEvidence | null {
  if (payload.kind !== undefined && payload.kind !== null && payload.kind !== "command") {
    return null;
  }
  if (payload.networkApprovalContext !== undefined && payload.networkApprovalContext !== null) {
    return null;
  }
  if (typeof payload.command !== "string" || payload.command.length === 0) {
    return null;
  }
  return buildCanonicalApprovalEvidence({
    request: requestId,
    provider: "codex",
    form: "line",
    line: payload.command,
    argv: null,
    cwd: typeof payload.cwd === "string" ? payload.cwd : null,
    timeoutMs: null,
    background: null,
    reason: typeof payload.reason === "string" ? payload.reason : null,
  });
}

/**
 * Proven command action #2 (§6.6):
 * Codex legacy `ExecCommandApprovalParams` with a non-empty string `command` argv array.
 * Every argv element is kept unmodified, including empty string elements.
 */
export function buildCodexLegacyCommandEvidence(
  requestId: RuntimeRequestId,
  payload: {
    readonly command?: ReadonlyArray<unknown> | null | undefined;
    readonly cwd?: string | null | undefined;
    readonly reason?: string | null | undefined;
  },
): PhoneApprovalEvidence | null {
  if (!Array.isArray(payload.command) || payload.command.length === 0) {
    return null;
  }
  const argv: Array<string> = [];
  for (const element of payload.command) {
    if (typeof element !== "string") return null;
    argv.push(element);
  }
  return buildCanonicalApprovalEvidence({
    request: requestId,
    provider: "codex",
    form: "argv",
    line: null,
    argv,
    cwd: typeof payload.cwd === "string" ? payload.cwd : null,
    timeoutMs: null,
    background: null,
    reason: typeof payload.reason === "string" ? payload.reason : null,
  });
}

const CLAUDE_BASH_ALLOWED_KEYS = new Set([
  "command",
  "description",
  "timeout",
  "run_in_background",
]);

/**
 * Proven command action #3 (§6.6): Claude `bash` tool (exact case-insensitive match)
 * with plain-record `toolInput` keys within `{ command, description, timeout, run_in_background }` and non-empty `command`.
 */
export function buildClaudeBashCommandEvidence(
  requestId: RuntimeRequestId,
  toolName: string,
  toolInput: unknown,
  cwd?: string | null,
): PhoneApprovalEvidence | null {
  if (toolName.toLowerCase() !== "bash") {
    return null;
  }
  const record =
    typeof toolInput === "object" &&
    toolInput !== null &&
    !Array.isArray(toolInput) &&
    Reflect.get(toolInput, "type") === "record" &&
    typeof Reflect.get(toolInput, "value") === "object" &&
    Reflect.get(toolInput, "value") !== null &&
    !Array.isArray(Reflect.get(toolInput, "value"))
      ? (Reflect.get(toolInput, "value") as Record<string, unknown>)
      : typeof toolInput === "object" && toolInput !== null && !Array.isArray(toolInput)
        ? (toolInput as Record<string, unknown>)
        : null;
  if (record === null) return null;

  for (const key of Object.keys(record)) {
    if (!CLAUDE_BASH_ALLOWED_KEYS.has(key)) {
      return null;
    }
  }

  const command = record.command;
  if (typeof command !== "string" || command.length === 0) {
    return null;
  }

  let timeoutMs: number | null = null;
  if (record.timeout !== undefined && record.timeout !== null) {
    if (
      typeof record.timeout !== "number" ||
      !Number.isSafeInteger(record.timeout) ||
      record.timeout < 0
    ) {
      return null;
    }
    timeoutMs = record.timeout;
  }

  let background: boolean | null = null;
  if (record.run_in_background !== undefined && record.run_in_background !== null) {
    if (typeof record.run_in_background !== "boolean") {
      return null;
    }
    background = record.run_in_background;
  }

  let reason: string | null = null;
  if (record.description !== undefined && record.description !== null) {
    if (typeof record.description !== "string") {
      return null;
    }
    reason = record.description;
  }

  return buildCanonicalApprovalEvidence({
    request: requestId,
    provider: "claude",
    form: "line",
    line: command,
    argv: null,
    cwd: typeof cwd === "string" ? cwd : null,
    timeoutMs,
    background,
    reason,
  });
}

/**
 * Out-of-band server-side metadata attached by adapters to `OrchestrationV2TurnItem` objects
 * before projection persistence, then stored in Atum-owned SQLite tables inside `ProjectionStore`.
 *
 * Because this metadata is never an enumerable property of `OrchestrationV2TurnItem`, native
 * wire projections stay 100% byte-identical to 0.1.41 (§6.6, §6.9, §15 B-9).
 */
export interface PhoneTurnItemMetadata {
  readonly approvalEvidence?: PhoneApprovalEvidence | undefined;
  readonly phoneAnswerable?: true | undefined;
}

const turnItemMetadataWeak = new WeakMap<OrchestrationV2TurnItem, PhoneTurnItemMetadata>();
const MAX_PENDING_REQUEST_META = 2_048;
const requestMetadataByRequestId = new Map<RuntimeRequestId, PhoneTurnItemMetadata>();

function setRequestMetadata(requestId: RuntimeRequestId, meta: PhoneTurnItemMetadata): void {
  if (requestMetadataByRequestId.size >= MAX_PENDING_REQUEST_META) {
    const oldest = requestMetadataByRequestId.keys().next().value;
    if (oldest !== undefined) requestMetadataByRequestId.delete(oldest);
  }
  const existing = requestMetadataByRequestId.get(requestId);
  requestMetadataByRequestId.set(requestId, { ...existing, ...meta });
}

export function attachPhoneApprovalEvidence(
  turnItem: OrchestrationV2TurnItem,
  evidence: PhoneApprovalEvidence | null,
): void {
  if (evidence === null || turnItem.type !== "approval_request") return;
  const existing = turnItemMetadataWeak.get(turnItem);
  const next: PhoneTurnItemMetadata = { ...existing, approvalEvidence: evidence };
  turnItemMetadataWeak.set(turnItem, next);
  setRequestMetadata(turnItem.requestId, next);
}

export function attachPhoneQuestionSupport(
  turnItem: OrchestrationV2TurnItem,
  phoneAnswerable: boolean,
): void {
  if (!phoneAnswerable || turnItem.type !== "user_input_request") return;
  const existing = turnItemMetadataWeak.get(turnItem);
  const next: PhoneTurnItemMetadata = { ...existing, phoneAnswerable: true };
  turnItemMetadataWeak.set(turnItem, next);
  setRequestMetadata(turnItem.requestId, next);
}

export function readPhoneTurnItemMetadata(
  turnItem: OrchestrationV2TurnItem,
): PhoneTurnItemMetadata | undefined {
  const direct = turnItemMetadataWeak.get(turnItem);
  if (direct !== undefined) return direct;
  if (turnItem.type === "approval_request" || turnItem.type === "user_input_request") {
    return requestMetadataByRequestId.get(turnItem.requestId);
  }
  return undefined;
}

export function consumePhoneTurnItemMetadata(
  turnItem: OrchestrationV2TurnItem,
): PhoneTurnItemMetadata | undefined {
  const meta = readPhoneTurnItemMetadata(turnItem);
  if (turnItem.type === "approval_request" || turnItem.type === "user_input_request") {
    requestMetadataByRequestId.delete(turnItem.requestId);
  }
  return meta;
}
