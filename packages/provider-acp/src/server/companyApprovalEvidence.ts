// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import type {
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  ProviderInstanceId,
  RuntimeRequestId,
} from "@t3tools/contracts";
import type * as EffectAcpSchema from "effect-acp/compat";
import type { ProviderAdapterRuntimeRequestResponseInput as ProviderAdapterV2RuntimeRequestResponseInput } from "@t3tools/provider-core/server/ProviderAdapter";

/**
 * Managed ACP instance ID permitted to emit company-only command approval marks
 * (Phase 2 §4.3 launch guard & §11.3 Gate G-ACP).
 */
export const COMPANY_MANAGED_ACP_INSTANCE_ID = "atum-managed" as const;

/**
 * Strict allowlist of `toolCall.rawInput` keys accepted for managed ACP command
 * evidence. Any unknown key fails closed so non-command permissions (edits,
 * model confirmations, clarify fallbacks, etc.) can never qualify.
 */
const ALLOWED_MANAGED_ACP_COMMAND_RAW_INPUT_KEYS: ReadonlySet<string> = new Set([
  "command",
  "description",
  "cwd",
]);

const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;

export interface CompanyAcpCanonicalCommandEvidenceFields {
  readonly v: 1;
  readonly scope: "company";
  readonly request: RuntimeRequestId;
  readonly provider: "acp_managed";
  readonly instanceId: typeof COMPANY_MANAGED_ACP_INSTANCE_ID;
  readonly toolCallId: string;
  readonly form: "line";
  readonly line: string;
  readonly cwd: string | null;
  readonly description: string | null;
  readonly allowOnceOptionId: string;
}

export interface CompanyAcpCommandEvidence {
  readonly canonical: string;
  readonly sha256: string;
  readonly fields: CompanyAcpCanonicalCommandEvidenceFields;
}

export interface WireCompanyAcpCommandEvidence {
  readonly canonicalB64: string;
  readonly sha256: string;
}

/**
 * Positive, company-only adapter mark attached exclusively to verified managed ACP
 * `session/request_permission` execute callbacks (§11.3 Gate G-ACP).
 *
 * Personal RD-7 never reads this mark and remains 100% untouched.
 */
export interface CompanyAcpCommandApprovalMark {
  readonly scope: "company";
  readonly provider: "acp_managed";
  readonly instanceId: typeof COMPANY_MANAGED_ACP_INSTANCE_ID;
  readonly requestId: RuntimeRequestId;
  readonly toolCallId: string;
  readonly allowOnceOptionId: string;
  readonly evidence: CompanyAcpCommandEvidence;
}

export type CompanyAcpAllowOnceRefusalReason =
  | "mark_absent"
  | "scope_mismatch"
  | "not_approval_request"
  | "request_id_mismatch"
  | "request_kind_not_command"
  | "request_not_pending"
  | "response_not_live"
  | "evidence_corrupted"
  | "decision_not_allow_once"
  | "evidence_digest_invalid"
  | "evidence_changed"
  | "live_mark_mismatch";

export type CompanyAcpAllowOnceEligibility =
  | { readonly eligible: true; readonly mark: CompanyAcpCommandApprovalMark }
  | { readonly eligible: false; readonly reason: CompanyAcpAllowOnceRefusalReason };

export interface CompanyAcpApprovalDisplayProjection {
  readonly allowOnceEligible: boolean;
  readonly evidence: WireCompanyAcpCommandEvidence | null;
  readonly reason: "review_on_host" | null;
  readonly refusalCode: CompanyAcpAllowOnceRefusalReason | null;
}

export type CompanyAcpApprovalAcceptanceResult =
  | {
      readonly ok: true;
      readonly mark: CompanyAcpCommandApprovalMark;
      readonly allowOnceOptionId: string;
    }
  | {
      readonly ok: false;
      readonly reason: CompanyAcpAllowOnceRefusalReason;
    };

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  if (typeof value !== "object" || value === null || Array.isArray(value)) {
    return false;
  }
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

export function sha256Utf8Hex(text: string): string {
  return NodeCrypto.createHash("sha256").update(Buffer.from(text, "utf8")).digest("hex");
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (!SHA256_HEX_RE.test(left) || !SHA256_HEX_RE.test(right)) {
    return false;
  }
  const leftBuf = Buffer.from(left, "hex");
  const rightBuf = Buffer.from(right, "hex");
  return leftBuf.length === rightBuf.length && NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

/**
 * Build deterministic canonical UTF-8 JSON and SHA-256 hex digest for a managed ACP
 * command callback (§11.3). Fixed key order, zero whitespace, strings unmodified.
 */
export function buildCanonicalCompanyAcpCommandEvidence(
  fields: Omit<CompanyAcpCanonicalCommandEvidenceFields, "v" | "scope" | "provider" | "form">,
): CompanyAcpCommandEvidence {
  const frozenFields: CompanyAcpCanonicalCommandEvidenceFields = Object.freeze({
    v: 1 as const,
    scope: "company" as const,
    request: fields.request,
    provider: "acp_managed" as const,
    instanceId: fields.instanceId,
    toolCallId: fields.toolCallId,
    form: "line" as const,
    line: fields.line,
    cwd: fields.cwd,
    description: fields.description,
    allowOnceOptionId: fields.allowOnceOptionId,
  });

  const canonical =
    `{"v":1` +
    `,"scope":"company"` +
    `,"request":${JSON.stringify(frozenFields.request)}` +
    `,"provider":"acp_managed"` +
    `,"instanceId":${JSON.stringify(frozenFields.instanceId)}` +
    `,"toolCallId":${JSON.stringify(frozenFields.toolCallId)}` +
    `,"form":"line"` +
    `,"line":${JSON.stringify(frozenFields.line)}` +
    `,"cwd":${JSON.stringify(frozenFields.cwd)}` +
    `,"description":${JSON.stringify(frozenFields.description)}` +
    `,"allowOnceOptionId":${JSON.stringify(frozenFields.allowOnceOptionId)}}`;

  return Object.freeze({
    canonical,
    sha256: sha256Utf8Hex(canonical),
    fields: frozenFields,
  });
}

export function encodeCompanyAcpCommandEvidenceForWire(
  evidence: CompanyAcpCommandEvidence,
): WireCompanyAcpCommandEvidence {
  return Object.freeze({
    canonicalB64: Buffer.from(evidence.canonical, "utf8").toString("base64url"),
    sha256: evidence.sha256,
  });
}

/**
 * Build a positive, company-only command approval mark ONLY for `atum-managed`
 * execute callbacks with strict `rawInput` keys, no diffs/locations, and unambiguous options.
 */
export function buildManagedAcpCommandApprovalMark(input: {
  readonly instanceId: ProviderInstanceId;
  readonly requestId: RuntimeRequestId;
  readonly nativeParams: EffectAcpSchema.RequestPermissionRequest;
  readonly answerableOptions: ReadonlyArray<EffectAcpSchema.PermissionOption>;
}): CompanyAcpCommandApprovalMark | null {
  if (String(input.instanceId) !== COMPANY_MANAGED_ACP_INSTANCE_ID) {
    return null;
  }

  const toolCall = input.nativeParams.toolCall;
  if (toolCall.kind !== "execute") {
    return null;
  }
  if (typeof toolCall.toolCallId !== "string" || toolCall.toolCallId.length === 0) {
    return null;
  }

  // Command execution approvals must never carry file-change locations or diff blocks.
  if (toolCall.locations !== undefined && toolCall.locations !== null) {
    if (!Array.isArray(toolCall.locations) || toolCall.locations.length > 0) {
      return null;
    }
  }
  if (toolCall.content !== undefined && toolCall.content !== null) {
    if (!Array.isArray(toolCall.content)) {
      return null;
    }
    for (const entry of toolCall.content) {
      if (isPlainRecord(entry) && entry.type === "diff") {
        return null;
      }
    }
  }

  if (!isPlainRecord(toolCall.rawInput)) {
    return null;
  }
  for (const key of Object.keys(toolCall.rawInput)) {
    if (!ALLOWED_MANAGED_ACP_COMMAND_RAW_INPUT_KEYS.has(key)) {
      return null;
    }
  }

  const command = toolCall.rawInput.command;
  if (typeof command !== "string" || command.length === 0) {
    return null;
  }

  let description: string | null = null;
  if (toolCall.rawInput.description !== undefined && toolCall.rawInput.description !== null) {
    if (typeof toolCall.rawInput.description !== "string") {
      return null;
    }
    description = toolCall.rawInput.description;
  }

  let cwd: string | null = null;
  if (toolCall.rawInput.cwd !== undefined && toolCall.rawInput.cwd !== null) {
    if (typeof toolCall.rawInput.cwd !== "string" || toolCall.rawInput.cwd.length === 0) {
      return null;
    }
    cwd = toolCall.rawInput.cwd;
  }

  // Hermes resolves by option ID, while the native adapter selects the first matching kind.
  const allowOnceOptions = input.answerableOptions.filter((option) => option.kind === "allow_once");
  if (
    allowOnceOptions.length !== 1 ||
    allowOnceOptions[0]?.optionId !== "allow_once" ||
    input.nativeParams.options.filter((option) => option.optionId === "allow_once").length !== 1
  ) {
    return null;
  }
  const hasRejectOnce = input.answerableOptions.some(
    (option) =>
      option.kind === "reject_once" &&
      typeof option.optionId === "string" &&
      option.optionId.length > 0,
  );
  if (!hasRejectOnce) {
    return null;
  }

  const allowOnceOptionId = allowOnceOptions[0]!.optionId;
  const evidence = buildCanonicalCompanyAcpCommandEvidence({
    request: input.requestId,
    instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
    toolCallId: toolCall.toolCallId,
    line: command,
    cwd,
    description,
    allowOnceOptionId,
  });

  return Object.freeze({
    scope: "company" as const,
    provider: "acp_managed" as const,
    instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
    requestId: input.requestId,
    toolCallId: toolCall.toolCallId,
    allowOnceOptionId,
    evidence,
  });
}

/**
 * Dual-check eligibility predicate (RD-7 §6.9 rule, company-only):
 * MUST be checked at BOTH display projection AND acceptance against the live
 * runtime request capability.
 */
export function evaluateCompanyAcpCommandAllowOnce(input: {
  readonly mark: CompanyAcpCommandApprovalMark | null | undefined;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest | undefined;
  readonly turnItem: OrchestrationV2TurnItem | undefined;
}): CompanyAcpAllowOnceEligibility {
  const { mark, runtimeRequest, turnItem } = input;
  if (mark === undefined || mark === null) {
    return { eligible: false, reason: "mark_absent" };
  }
  if (
    mark.scope !== "company" ||
    mark.provider !== "acp_managed" ||
    mark.instanceId !== COMPANY_MANAGED_ACP_INSTANCE_ID
  ) {
    return { eligible: false, reason: "scope_mismatch" };
  }
  if (runtimeRequest === undefined || turnItem === undefined) {
    return { eligible: false, reason: "not_approval_request" };
  }
  if (turnItem.type !== "approval_request") {
    return { eligible: false, reason: "not_approval_request" };
  }
  if (runtimeRequest.kind !== "command") {
    return { eligible: false, reason: "request_kind_not_command" };
  }
  if (runtimeRequest.id !== mark.requestId || turnItem.requestId !== mark.requestId) {
    return { eligible: false, reason: "request_id_mismatch" };
  }
  if (runtimeRequest.status !== "pending") {
    return { eligible: false, reason: "request_not_pending" };
  }
  if (runtimeRequest.responseCapability.type !== "live") {
    return { eligible: false, reason: "response_not_live" };
  }
  const recomputed = sha256Utf8Hex(mark.evidence.canonical);
  if (!constantTimeHexEqual(recomputed, mark.evidence.sha256)) {
    return { eligible: false, reason: "evidence_corrupted" };
  }
  if (readCompanyAcpApprovalMarkByRequestId(mark.requestId) !== mark) {
    return { eligible: false, reason: "live_mark_mismatch" };
  }
  return { eligible: true, mark };
}

/**
 * First check (display projection): projects AllowOnce eligibility and canonical
 * wire evidence only when the positive company mark and live capability both hold.
 */
export function projectCompanyAcpApprovalForDisplay(input: {
  readonly mark: CompanyAcpCommandApprovalMark | null | undefined;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest | undefined;
  readonly turnItem: OrchestrationV2TurnItem | undefined;
}): CompanyAcpApprovalDisplayProjection {
  const check = evaluateCompanyAcpCommandAllowOnce(input);
  if (!check.eligible) {
    return {
      allowOnceEligible: false,
      evidence: null,
      reason: "review_on_host",
      refusalCode: check.reason,
    };
  }
  return {
    allowOnceEligible: true,
    evidence: encodeCompanyAcpCommandEvidenceForWire(check.mark.evidence),
    reason: null,
    refusalCode: null,
  };
}

/**
 * Second check (acceptance): re-evaluates the positive company mark against the
 * re-read live runtime request capability AND verifies the presented immutable
 * evidence digest in constant time before any provider dispatch.
 */
export function validateCompanyAcpApprovalAcceptance(input: {
  readonly mark: CompanyAcpCommandApprovalMark | null | undefined;
  readonly livePendingMark?: CompanyAcpCommandApprovalMark | null | undefined;
  readonly runtimeRequest: OrchestrationV2RuntimeRequest | undefined;
  readonly turnItem: OrchestrationV2TurnItem | undefined;
  readonly decision: string;
  readonly presentedEvidenceSha256: string | null | undefined;
}): CompanyAcpApprovalAcceptanceResult {
  if (input.decision !== "allow_once" && input.decision !== "accept") {
    return { ok: false, reason: "decision_not_allow_once" };
  }
  const check = evaluateCompanyAcpCommandAllowOnce({
    mark: input.mark,
    runtimeRequest: input.runtimeRequest,
    turnItem: input.turnItem,
  });
  if (!check.eligible) {
    return { ok: false, reason: check.reason };
  }
  if (
    typeof input.presentedEvidenceSha256 !== "string" ||
    !SHA256_HEX_RE.test(input.presentedEvidenceSha256)
  ) {
    return { ok: false, reason: "evidence_digest_invalid" };
  }
  if (!constantTimeHexEqual(input.presentedEvidenceSha256, check.mark.evidence.sha256)) {
    return { ok: false, reason: "evidence_changed" };
  }
  if (input.livePendingMark !== undefined) {
    if (
      input.livePendingMark === null ||
      input.livePendingMark.requestId !== check.mark.requestId ||
      input.livePendingMark.allowOnceOptionId !== check.mark.allowOnceOptionId ||
      !constantTimeHexEqual(input.livePendingMark.evidence.sha256, check.mark.evidence.sha256)
    ) {
      return { ok: false, reason: "live_mark_mismatch" };
    }
  }
  return {
    ok: true,
    mark: check.mark,
    allowOnceOptionId: check.mark.allowOnceOptionId,
  };
}

/**
 * Out-of-band company-only adapter mark registry.
 *
 * Strictly separate from Personal RD-7's `approvalEvidence.ts` WeakMap and never
 * attaches enumerable properties onto `OrchestrationV2TurnItem`, preserving byte-identical
 * native wire payloads and leaving Personal RD-7 completely untouched.
 */
// A retained turn item must lose its mark as soon as the live callback closes.
const MAX_COMPANY_APPROVAL_MARKS = 2_048;
const companyApprovalMarkByRequestId = new Map<RuntimeRequestId, CompanyAcpCommandApprovalMark>();

export function attachCompanyAcpApprovalMark(
  turnItem: OrchestrationV2TurnItem,
  mark: CompanyAcpCommandApprovalMark | null,
): void {
  if (mark === null || turnItem.type !== "approval_request") {
    return;
  }
  if (companyApprovalMarkByRequestId.size >= MAX_COMPANY_APPROVAL_MARKS) {
    const oldest = companyApprovalMarkByRequestId.keys().next().value;
    if (oldest !== undefined) {
      companyApprovalMarkByRequestId.delete(oldest);
    }
  }
  companyApprovalMarkByRequestId.set(turnItem.requestId, mark);
}

export function readCompanyAcpApprovalMark(
  turnItem: OrchestrationV2TurnItem,
): CompanyAcpCommandApprovalMark | undefined {
  if (turnItem.type === "approval_request") {
    return companyApprovalMarkByRequestId.get(turnItem.requestId);
  }
  return undefined;
}

export function readCompanyAcpApprovalMarkByRequestId(
  requestId: RuntimeRequestId,
): CompanyAcpCommandApprovalMark | undefined {
  return companyApprovalMarkByRequestId.get(requestId);
}

export function clearCompanyAcpApprovalMark(requestId: RuntimeRequestId): void {
  companyApprovalMarkByRequestId.delete(requestId);
}

/**
 * Out-of-band binding of an expected company evidence SHA-256 digest onto a
 * `respondToRuntimeRequest` input object so `packages/provider-acp` enforces
 * changed-evidence refusal directly on the live pending callback without modifying
 * upstream `ProviderAdapterV2RuntimeRequestResponseInput`.
 */
// Survives object spread without adding a JSON field. Only an unbound host response
// may return undefined. A company response with no digest is explicitly invalid.
const companyEvidenceDigest = Symbol("companyEvidenceDigest");

export function withCompanyApprovalEvidenceDigest<
  T extends ProviderAdapterV2RuntimeRequestResponseInput,
>(input: T, expectedEvidenceSha256: string | null | undefined): T {
  return { ...input, [companyEvidenceDigest]: expectedEvidenceSha256 ?? null };
}

export function readExpectedCompanyEvidenceDigest(
  input: ProviderAdapterV2RuntimeRequestResponseInput & {
    readonly [companyEvidenceDigest]?: string | null;
  },
): string | null | undefined {
  return input[companyEvidenceDigest];
}

export function verifyLiveCompanyApprovalEvidenceDigest(input: {
  readonly expectedSha256: string | null;
  readonly mark: CompanyAcpCommandApprovalMark | undefined;
}):
  | { readonly ok: true; readonly mark: CompanyAcpCommandApprovalMark }
  | { readonly ok: false; readonly detail: string } {
  if (
    input.mark === undefined ||
    readCompanyAcpApprovalMarkByRequestId(input.mark.requestId) !== input.mark
  ) {
    return {
      ok: false,
      detail: "ACP approval request has no positive company command approval mark",
    };
  }
  if (typeof input.expectedSha256 !== "string" || !SHA256_HEX_RE.test(input.expectedSha256)) {
    return {
      ok: false,
      detail: "Presented company approval evidence digest is not a valid SHA-256 hex string",
    };
  }
  const recomputed = sha256Utf8Hex(input.mark.evidence.canonical);
  if (!constantTimeHexEqual(recomputed, input.mark.evidence.sha256)) {
    return {
      ok: false,
      detail: "Stored company approval evidence failed canonical digest self-check",
    };
  }
  if (!constantTimeHexEqual(input.expectedSha256, input.mark.evidence.sha256)) {
    return {
      ok: false,
      detail:
        "Company approval evidence digest mismatch; refusing response without cancelling or approving",
    };
  }
  return { ok: true, mark: input.mark };
}
