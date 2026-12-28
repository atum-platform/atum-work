import {
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthPreviewOperateScope,
  AuthSourceControlWriteScope,
  AuthTerminalOperateScope,
  AuthTerminalReadScope,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";

/**
 * What another of the owner's devices may do through an Atum Desktop peer session: work in threads,
 * files, terminals and previews. It cannot hand out access, reach the relay or change settings.
 */
export const AuthDesktopPeerClientScopes = [
  AuthOrchestrationReadScope,
  AuthOrchestrationOperateScope,
  AuthPreviewOperateScope,
  AuthTerminalReadScope,
  AuthTerminalOperateScope,
  AuthSourceControlWriteScope,
  AuthFilesystemReadScope,
  AuthFilesystemWriteScope,
] as const;

/**
 * `atum.work-desktop-peer/1`: one signed-in Atum Desktop opens Work and Code on another Mac of the
 * same owner. The target Mac's Desktop verifies the caller's assertion; this server only trades an
 * approved assertion for a short-lived one-time pairing credential that `POST /oauth/token` takes.
 * See docs/atum/work-desktop-peer-1217.md.
 */
export class DesktopPeerUnavailableError extends Schema.TaggedError<DesktopPeerUnavailableError>()(
  "DesktopPeerUnavailableError",
  {},
) {
  override get message(): string {
    return "This Mac's Desktop could not confirm the peer's access.";
  }
}

export const DESKTOP_PEER_PROTOCOL = "atum.work-desktop-peer/1" as const;
export const DESKTOP_PEER_EXCHANGE_PATH = "/api/atum/desktop-peer/exchange" as const;
/** Route on Desktop's loopback connector (the listener the phone door also asks). */
export const DESKTOP_PEER_CONNECTOR_VERIFY_PATH = "/desktop-peer/verify" as const;
/** Route the same connector answers before every use of a peer grant or session. */
export const DESKTOP_PEER_CONNECTOR_CHECK_PATH = "/desktop-peer/check" as const;
/** Route Desktop calls here, with the connector token, when it ends peer access on its own. */
export const DESKTOP_PEER_REVOKE_PATH = "/atum-work/desktop-peer/revoke" as const;
export const DESKTOP_PEER_ENABLED_ENV = "ATUM_WORK_DESKTOP_PEER_ENABLED" as const;
/** Pairing-link subject, so the pairing list and audits show where the session came from. */
export const DESKTOP_PEER_PAIRING_SUBJECT = "atum-work-desktop-peer" as const;

export const DESKTOP_PEER_LIMITS = {
  maxRequestBodyBytes: 8 * 1024,
  maxAssertionLength: 8 * 1024,
  maxIdentifierLength: 256,
  windowMs: 60_000,
  requestsPerIp: 12,
  requestsTotal: 60,
  connectorTimeoutMs: 5_000,
  /** The caller exchanges the credential right away; two minutes covers a slow tunnel. */
  bootstrapTtlMs: 2 * 60_000,
  /** Desktop mints assertions that live for minutes, so a later expiry is a malformed answer. */
  maxAssertionLifetimeMs: 10 * 60_000,
  /** The platform's fixed assertion life, which dates a binding from its expiry. */
  assertionLifetimeMs: 90_000,
  /** An open socket or stream with no traffic asks again this often. */
  idleRecheckMs: 2_000,
  /** Output waiting on a check is grouped at least this long, which bounds the rate Desktop sees. */
  emitGroupMs: 250,
  reconcileMs: 60_000,
} as const;

export function isDesktopPeerEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[DESKTOP_PEER_ENABLED_ENV] === "1";
}

export interface DesktopPeerExchangeRequest {
  readonly assertion: string;
}

export function parseDesktopPeerExchangeRequest(value: unknown): DesktopPeerExchangeRequest | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const assertion = (value as Record<string, unknown>).assertion;
  if (
    typeof assertion !== "string" ||
    assertion.length === 0 ||
    assertion.length > DESKTOP_PEER_LIMITS.maxAssertionLength
  ) {
    return null;
  }
  return { assertion };
}

export function isJsonContentType(contentType: string | undefined): boolean {
  if (contentType === undefined) return false;
  return contentType.split(";", 1)[0]?.trim().toLowerCase() === "application/json";
}

/** Who was let in, to what, and at which epochs. Everything here is re-checked on every use. */
export interface DesktopPeerBinding {
  readonly assertionId: string;
  readonly owner: string;
  readonly callerKind: "desktop" | "mobile";
  /** An enrolled Mac's device UUID, or an opaque id for a phone, which is never looked up as a Mac. */
  readonly callerId: string;
  /** 0 for a phone: it has a server-side session, not an enrollment. */
  readonly callerEnrollmentEpoch: number;
  readonly mobileSessionRef?: string;
  readonly targetDeviceId: string;
  readonly targetEnrollmentEpoch: number;
  readonly targetRouteEpoch: number;
  readonly targetEnvironmentId: string;
  /** Epoch milliseconds at which the assertion, and an unused grant from it, stop being valid. */
  readonly expiresAt: number;
}

export type DesktopPeerVerifyOutcome =
  | { readonly ok: true; readonly binding: DesktopPeerBinding }
  | { readonly ok: false; readonly status: 401 | 403 | 503 };

const IDENTIFIER_PATTERN = /^[A-Za-z0-9._:@-]+$/u;
const UUID_PATTERN = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/iu;

const isRecord = (value: unknown): value is Record<string, unknown> =>
  value !== null && typeof value === "object" && !Array.isArray(value);

const isIdentifier = (value: unknown): value is string =>
  typeof value === "string" &&
  value.length <= DESKTOP_PEER_LIMITS.maxIdentifierLength &&
  IDENTIFIER_PATTERN.test(value);

const uuidOf = (value: unknown): string | undefined =>
  typeof value === "string" && UUID_PATTERN.test(value) ? value.toLowerCase() : undefined;

const isEpoch = (value: unknown): value is number =>
  Number.isSafeInteger(value) && Number(value) > 0;

function parseCaller(
  record: Record<string, unknown>,
): Pick<
  DesktopPeerBinding,
  "callerKind" | "callerId" | "callerEnrollmentEpoch" | "mobileSessionRef"
> | null {
  const { callerKind, callerEnrollmentEpoch, mobileSessionRef } = record;
  const callerId = record.callerDeviceId ?? record.callerId;
  if (
    record.callerDeviceId !== undefined &&
    record.callerId !== undefined &&
    record.callerDeviceId !== record.callerId
  ) {
    return null;
  }
  if (callerKind === "desktop") {
    const deviceId = uuidOf(callerId);
    return deviceId !== undefined &&
      isEpoch(callerEnrollmentEpoch) &&
      (mobileSessionRef === undefined || mobileSessionRef === null)
      ? { callerKind, callerId: deviceId, callerEnrollmentEpoch }
      : null;
  }
  if (callerKind === "mobile") {
    return isIdentifier(callerId) && callerEnrollmentEpoch === 0 && isIdentifier(mobileSessionRef)
      ? { callerKind, callerId, callerEnrollmentEpoch: 0, mobileSessionRef }
      : null;
  }
  return null;
}

/**
 * `200 { ok: true, ...binding }` for this environment is the only approval; 403 stays 403. An answer
 * that approves without a full binding comes from a Desktop too old to be asked again: 503.
 */
export function interpretDesktopPeerVerifyAnswer(
  status: number,
  body: unknown,
  expected: { readonly environmentId: string; readonly nowMs: number },
): DesktopPeerVerifyOutcome {
  if (status === 403) return { ok: false, status: 403 };
  if (status === 404 || status >= 500) return { ok: false, status: 503 };
  if (status !== 200 || !isRecord(body) || body.ok !== true) return { ok: false, status: 401 };
  if (body.assertionId === undefined && body.callerKind === undefined) {
    return { ok: false, status: 503 };
  }
  const caller = parseCaller(body);
  const owner = uuidOf(body.owner);
  const targetDeviceId = uuidOf(body.targetDeviceId);
  const { assertionId, targetEnrollmentEpoch, targetRouteEpoch, targetEnvironmentId, expiresAt } =
    body;
  if (
    caller === null ||
    owner === undefined ||
    targetDeviceId === undefined ||
    caller.callerId === targetDeviceId ||
    !isIdentifier(assertionId) ||
    !isEpoch(targetEnrollmentEpoch) ||
    !isEpoch(targetRouteEpoch) ||
    typeof targetEnvironmentId !== "string" ||
    targetEnvironmentId !== expected.environmentId ||
    !isEpoch(expiresAt) ||
    expiresAt <= expected.nowMs ||
    expiresAt > expected.nowMs + DESKTOP_PEER_LIMITS.maxAssertionLifetimeMs
  ) {
    return { ok: false, status: 401 };
  }
  return {
    ok: true,
    binding: {
      ...caller,
      assertionId,
      owner,
      targetDeviceId,
      targetEnrollmentEpoch,
      targetRouteEpoch,
      targetEnvironmentId,
      expiresAt,
    },
  };
}

/** What a peer is about to do; Desktop is asked anew for each, and no answer outlives its action. */
export type DesktopPeerAction =
  | "exchange"
  | "redeem"
  | "renew"
  | "http"
  | "ws"
  | "rpc"
  | "emit"
  | "reconcile";

export const DESKTOP_PEER_REVOKE_REASONS = [
  "device_removed",
  "epoch_changed",
  "route_changed",
  "signed_out",
  "host_withdrawn",
  "company_restricted",
  "session_revoked",
] as const;
export type DesktopPeerRevokeReason = (typeof DESKTOP_PEER_REVOKE_REASONS)[number];

/**
 * `revoked` is a confirmed removal and ends the session for good. `denied` and `unavailable` refuse
 * this use only: an authority that cannot answer has not removed anyone.
 */
export type DesktopPeerAdmission =
  | { readonly status: "current" }
  | { readonly status: "revoked"; readonly reason: DesktopPeerRevokeReason }
  | { readonly status: "denied" }
  | { readonly status: "unavailable" };

const isRevokeReason = (value: unknown): value is DesktopPeerRevokeReason =>
  DESKTOP_PEER_REVOKE_REASONS.some((reason) => reason === value);

/** The answer must name the assertion asked about, so a stale or crossed reply admits nobody. */
export function interpretDesktopPeerCheckAnswer(
  status: number,
  body: unknown,
  assertionId: string,
): DesktopPeerAdmission {
  if (status === 403) return { status: "denied" };
  if (status !== 200 || !isRecord(body) || body.assertionId !== assertionId) {
    return { status: "unavailable" };
  }
  if (body.ok === true && body.status === "current") return { status: "current" };
  if (body.ok !== false) return { status: "unavailable" };
  if (body.status === "revoked" && isRevokeReason(body.reason)) {
    return { status: "revoked", reason: body.reason };
  }
  return body.status === "denied" ? { status: "denied" } : { status: "unavailable" };
}

/** Desktop's notice that peer access it already gave has ended. It names bindings, never sessions. */
export interface DesktopPeerRevocation {
  readonly owner: string;
  readonly targetDeviceId: string;
  /** Null ends every caller of this target, phones included. */
  readonly callerId: string | null;
  /** Epochs that replaced the ended ones: a binding that already carries them all stays. */
  readonly keep: Partial<
    Pick<DesktopPeerBinding, "callerEnrollmentEpoch" | "targetEnrollmentEpoch" | "targetRouteEpoch">
  > | null;
  readonly issuedBefore: number;
  readonly reason: DesktopPeerRevokeReason;
}

const KEEP_FIELDS = ["callerEnrollmentEpoch", "targetEnrollmentEpoch", "targetRouteEpoch"] as const;

function parseKeep(value: unknown): DesktopPeerRevocation["keep"] | undefined {
  if (value === null) return null;
  if (!isRecord(value)) return undefined;
  const fields = KEEP_FIELDS.filter((field) => value[field] !== undefined);
  if (fields.length === 0 || fields.length !== Object.keys(value).length) return undefined;
  if (!fields.every((field) => Number.isSafeInteger(value[field]) && Number(value[field]) >= 0)) {
    return undefined;
  }
  return Object.fromEntries(fields.map((field) => [field, Number(value[field])]));
}

export function parseDesktopPeerRevocation(value: unknown): DesktopPeerRevocation | null {
  if (!isRecord(value) || value.version !== 1) return null;
  const owner = uuidOf(value.owner);
  const targetDeviceId = uuidOf(value.targetDeviceId);
  const { callerDeviceId, issuedBefore, reason } = value;
  const callerId = callerDeviceId === null ? null : uuidOf(callerDeviceId);
  const keep = parseKeep(value.keep);
  if (
    owner === undefined ||
    targetDeviceId === undefined ||
    callerId === undefined ||
    keep === undefined ||
    !isEpoch(issuedBefore) ||
    !isRevokeReason(reason)
  ) {
    return null;
  }
  return { owner, targetDeviceId, callerId, keep, issuedBefore, reason };
}

/** `boundAt` is when this server stored the binding, or undefined while it is still being issued. */
export function revocationEnds(
  notice: DesktopPeerRevocation,
  binding: DesktopPeerBinding,
  boundAt?: number,
): boolean {
  const { keep } = notice;
  return (
    binding.owner === notice.owner &&
    binding.targetDeviceId === notice.targetDeviceId &&
    (notice.callerId === null || binding.callerId === notice.callerId) &&
    (binding.expiresAt - DESKTOP_PEER_LIMITS.assertionLifetimeMs <= notice.issuedBefore ||
      (boundAt !== undefined && boundAt <= notice.issuedBefore)) &&
    !(
      keep !== null &&
      KEEP_FIELDS.every((field) => keep[field] === undefined || keep[field] === binding[field])
    )
  );
}

/** Only admitted requests occupy slots, so distinct addresses cannot grow storage past the global cap. */
export function makeDesktopPeerLimiter() {
  const recent: Array<{ address: string; at: number }> = [];
  return (address: string, now: number): boolean => {
    const cutoff = now - DESKTOP_PEER_LIMITS.windowMs;
    while (recent[0] && recent[0].at <= cutoff) recent.shift();
    if (recent.length >= DESKTOP_PEER_LIMITS.requestsTotal) return false;
    let count = 0;
    for (const request of recent) {
      if (request.address === address && ++count >= DESKTOP_PEER_LIMITS.requestsPerIp) return false;
    }
    recent.push({ address, at: now });
    return true;
  };
}
