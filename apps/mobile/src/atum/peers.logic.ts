/** Pure reconciliation, DTO validation, failure classification, and R2-P1-1/R2-P1-2 policy engine. */

import * as Schema from "effect/Schema";

export const ATUM_MOBILE_PEERS_CONTRACT = "atum.work.peers/1" as const;
export const ATUM_PEER_DISPLAY_NAME_MAX_LENGTH = 256;
export const ATUM_MISSING_PEER_PRUNE_MS = 30 * 24 * 60 * 60 * 1_000;

export const ATUM_PEER_LIVENESS_STATES = [
  "online",
  "degraded",
  "sleeping",
  "offline",
  "unknown",
] as const;
export type AtumPeerLivenessState = (typeof ATUM_PEER_LIVENESS_STATES)[number];

export const ATUM_PEER_STATUSES = [
  "ready",
  "connecting",
  "sleeping",
  "offline",
  "needs_update",
  "restricted",
  "unavailable",
] as const;
export type AtumPeerStatus = (typeof ATUM_PEER_STATUSES)[number];

export const ATUM_CREDENTIAL_ISSUE_REASONS = [
  "first_pair",
  "expired",
  "renewal_rejected",
  "credential_unusable",
  "user_reconnect",
] as const;
export type AtumCredentialIssueReason = (typeof ATUM_CREDENTIAL_ISSUE_REASONS)[number];

export const ATUM_CREDENTIAL_FAILURE_CODES = [
  "offline",
  "unreachable",
  "needs_update",
  "restricted",
  "denied",
  "rate_limited",
  "budget_exhausted",
  "stale_generation",
  "unavailable",
] as const;
export type AtumCredentialFailureCode = (typeof ATUM_CREDENTIAL_FAILURE_CODES)[number];

export const ATUM_TRANSPORT_FAILURE_CODES = [
  "timeout",
  "dns",
  "tls",
  "connection_lost",
  "tunnel_5xx",
  "socket_closed",
  "unreachable",
  "dpop_required",
] as const;
export type AtumTransportFailureCode = (typeof ATUM_TRANSPORT_FAILURE_CODES)[number];

export interface AtumMobilePeer {
  readonly deviceServiceId: string;
  readonly displayName: string;
  readonly livenessState: AtumPeerLivenessState;
  readonly reachable: boolean;
  readonly status: AtumPeerStatus;
  readonly reconnectRequired: boolean;
  readonly environmentId: string | null;
  readonly httpBaseUrl: string | null;
  readonly wsBaseUrl: string | null;
  readonly enrollmentEpoch: number;
  readonly routeEpoch: number | null;
  readonly routeExpiresAtMs: number | null;
}

export interface AtumMobilePeersSnapshot {
  readonly contract: typeof ATUM_MOBILE_PEERS_CONTRACT;
  readonly generation: number;
  readonly seq: number;
  /** Platform `/hosts` revision passed through as an opaque string (never coerced). */
  readonly revision: string;
  readonly observedAtMs: number;
  readonly peers: ReadonlyArray<AtumMobilePeer>;
}

export const EMPTY_ATUM_MOBILE_PEERS_SNAPSHOT: AtumMobilePeersSnapshot = Object.freeze({
  contract: ATUM_MOBILE_PEERS_CONTRACT,
  generation: 0,
  seq: 0,
  revision: "",
  observedAtMs: 0,
  peers: Object.freeze([]),
});

let atumGraftModeEnabled = false;
let activeAuthorizedSnapshot: AtumMobilePeersSnapshot | null = null;

/**
 * Identity-default graft mode flag. Defaults to `false` so standalone T3 and
 * Desktop tests and behavior remain 100% unchanged.
 */
export function isAtumGraftMode(): boolean {
  return atumGraftModeEnabled;
}

export function setAtumGraftMode(enabled: boolean): void {
  atumGraftModeEnabled = enabled;
}

export function setActiveAuthorizedPeersSnapshot(snapshot: AtumMobilePeersSnapshot | null): void {
  activeAuthorizedSnapshot = snapshot;
}

export function getActiveAuthorizedPeersSnapshot(): AtumMobilePeersSnapshot | null {
  return activeAuthorizedSnapshot;
}

/** R2-P1-2: Disables automatic linked-environment pairing in graft mode. */
export function canAutoPairLinkedEnvironment(): boolean {
  return !atumGraftModeEnabled;
}

/** R2-P1-2: Restricts thread handoff navigation in graft mode to authorized peers. */
export function canFollowHandoffEnvironment(
  environmentId: string,
  reachable: boolean,
  snapshot: AtumMobilePeersSnapshot | null = activeAuthorizedSnapshot,
): boolean {
  if (!reachable) return false;
  if (!atumGraftModeEnabled) return true;
  return (
    !snapshot?.peers.some((row) => row.environmentId === environmentId && row.reconnectRequired) &&
    isAuthorizedPeerTarget(snapshot, { environmentId }, Date.now())
  );
}

/** R2-P1-2: Disables direct environment URL editing in graft mode. */
export function canEditEnvironmentUrl(isRelayManaged: boolean): boolean {
  return !isRelayManaged && !atumGraftModeEnabled;
}

const ATUM_PLATFORM_DOMAIN_SUFFIX = ".atumplatform.com";

export function validateAtumPeerHttpOrigin(rawUrl: unknown): string | null {
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "https:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  const hostname = parsed.hostname.toLowerCase();
  if (
    !hostname.endsWith(ATUM_PLATFORM_DOMAIN_SUFFIX) ||
    hostname.length <= ATUM_PLATFORM_DOMAIN_SUFFIX.length ||
    hostname.startsWith(".")
  ) {
    return null;
  }
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  return parsed.origin;
}

export function deriveAtumPeerWsOrigin(httpOrigin: string): string | null {
  const validHttp = validateAtumPeerHttpOrigin(httpOrigin);
  if (validHttp === null) return null;
  return validHttp.replace(/^https:/u, "wss:");
}

function validateAtumPeerWsOrigin(rawUrl: unknown, expectedHttpOrigin: string): string | null {
  if (rawUrl === null || rawUrl === undefined) {
    return deriveAtumPeerWsOrigin(expectedHttpOrigin);
  }
  if (typeof rawUrl !== "string") return null;
  const trimmed = rawUrl.trim();
  if (trimmed.length === 0) return null;
  let parsed: URL;
  try {
    parsed = new URL(trimmed);
  } catch {
    return null;
  }
  if (parsed.protocol !== "wss:") return null;
  if (parsed.username !== "" || parsed.password !== "") return null;
  if (parsed.search !== "" || parsed.hash !== "") return null;
  if (parsed.pathname !== "" && parsed.pathname !== "/") return null;
  const expectedWs = deriveAtumPeerWsOrigin(expectedHttpOrigin);
  if (expectedWs === null) return null;
  const actualOrigin = `wss://${parsed.host}`;
  return actualOrigin.toLowerCase() === expectedWs.toLowerCase() ? expectedWs : null;
}

const FORBIDDEN_DISCOVERY_KEYS = new Set([
  "bootstraptoken",
  "bootstrap_token",
  "masbearer",
  "mas_bearer",
  "assertion",
  "assertionjwt",
  "assertion_jwt",
  "bearertoken",
  "bearer_token",
  "accesstoken",
  "access_token",
  "authorization",
  "credential",
  "credentials",
  "secret",
  "pairingcode",
  "pairing_code",
]);

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function hasForbiddenSecretKey(record: Record<string, unknown>): boolean {
  for (const key of Object.keys(record)) {
    if (FORBIDDEN_DISCOVERY_KEYS.has(key.toLowerCase())) {
      return true;
    }
  }
  return false;
}

export const NonNegativeSafeIntSchema = Schema.Number.check(
  Schema.makeFilter((value) => Number.isSafeInteger(value) && value >= 0),
);

const NullableSafeIntSchema = Schema.NullOr(NonNegativeSafeIntSchema);

const RawPeerRowSchema = Schema.Struct({
  deviceServiceId: Schema.String.check(Schema.makeFilter((value) => value.trim().length > 0)),
  displayName: Schema.String,
  livenessState: Schema.Literals(ATUM_PEER_LIVENESS_STATES),
  reachable: Schema.Boolean,
  status: Schema.Literals(ATUM_PEER_STATUSES),
  reconnectRequired: Schema.Boolean,
  environmentId: Schema.optional(Schema.NullOr(Schema.String)),
  httpBaseUrl: Schema.optional(Schema.Unknown),
  wsBaseUrl: Schema.optional(Schema.Unknown),
  enrollmentEpoch: NonNegativeSafeIntSchema,
  routeEpoch: Schema.optional(NullableSafeIntSchema),
  routeExpiresAtMs: Schema.optional(NullableSafeIntSchema),
});

const RawSnapshotSchema = Schema.Struct({
  contract: Schema.Literal(ATUM_MOBILE_PEERS_CONTRACT),
  generation: NonNegativeSafeIntSchema,
  seq: NonNegativeSafeIntSchema,
  revision: Schema.String,
  observedAtMs: NonNegativeSafeIntSchema,
  peers: Schema.Array(Schema.Unknown),
});

const decodeRawPeerRow = Schema.decodeUnknownOption(RawPeerRowSchema);
const decodeRawSnapshot = Schema.decodeUnknownOption(RawSnapshotSchema);

export class AtumPeersDtoError extends Schema.TaggedError<AtumPeersDtoError>()(
  "AtumPeersDtoError",
  {
    code: Schema.Literals(["invalid_dto", "forbidden_secret_field"]),
    message: Schema.String,
  },
) {}

function parsePeerRow(raw: unknown): AtumMobilePeer | null {
  if (!isRecord(raw)) return null;
  if (hasForbiddenSecretKey(raw)) {
    throw new AtumPeersDtoError({
      code: "forbidden_secret_field",
      message: "Discovery snapshot peer row must not contain credential or secret fields.",
    });
  }
  const decoded = decodeRawPeerRow(raw);
  if (decoded._tag === "None") return null;
  const row = decoded.value;

  const deviceServiceId = row.deviceServiceId.trim();
  const displayName = row.displayName.trim().slice(0, ATUM_PEER_DISPLAY_NAME_MAX_LENGTH);
  const environmentId =
    typeof row.environmentId === "string" && row.environmentId.trim().length > 0
      ? row.environmentId.trim()
      : null;

  let status: AtumPeerStatus = row.status;
  let httpBaseUrl: string | null = null;
  let wsBaseUrl: string | null = null;

  if (row.httpBaseUrl !== null && row.httpBaseUrl !== undefined) {
    const validHttp = validateAtumPeerHttpOrigin(row.httpBaseUrl);
    const validWs = validHttp === null ? null : validateAtumPeerWsOrigin(row.wsBaseUrl, validHttp);
    if (validHttp === null || validWs === null) {
      // §3.3.2: Invalid endpoint -> both null and status: "unavailable".
      status = "unavailable";
    } else {
      httpBaseUrl = validHttp;
      wsBaseUrl = validWs;
    }
  } else if (row.wsBaseUrl !== null && row.wsBaseUrl !== undefined) {
    status = "unavailable";
  }

  return {
    deviceServiceId,
    displayName,
    livenessState: row.livenessState,
    reachable: row.reachable,
    status,
    reconnectRequired: row.reconnectRequired,
    environmentId,
    httpBaseUrl,
    wsBaseUrl,
    enrollmentEpoch: row.enrollmentEpoch,
    routeEpoch: row.routeEpoch ?? null,
    routeExpiresAtMs: row.routeExpiresAtMs ?? null,
  };
}

/** Strictly parses an `atum.work.peers/1` discovery snapshot with no secret fields allowed. */
export function parseAtumMobilePeersSnapshot(raw: unknown): AtumMobilePeersSnapshot {
  if (!isRecord(raw)) {
    throw new AtumPeersDtoError({
      code: "invalid_dto",
      message: "Discovery snapshot must be an object.",
    });
  }
  if (hasForbiddenSecretKey(raw)) {
    throw new AtumPeersDtoError({
      code: "forbidden_secret_field",
      message: "Discovery snapshot must not contain credential or secret fields.",
    });
  }
  const decoded = decodeRawSnapshot(raw);
  if (decoded._tag === "None") {
    throw new AtumPeersDtoError({
      code: "invalid_dto",
      message: `Invalid ${ATUM_MOBILE_PEERS_CONTRACT} discovery snapshot DTO.`,
    });
  }

  const seenDeviceIds = new Set<string>();
  const peers: AtumMobilePeer[] = [];
  for (const item of decoded.value.peers) {
    const parsed = parsePeerRow(item);
    if (parsed === null || seenDeviceIds.has(parsed.deviceServiceId)) continue;
    seenDeviceIds.add(parsed.deviceServiceId);
    peers.push(parsed);
  }

  return {
    contract: ATUM_MOBILE_PEERS_CONTRACT,
    generation: decoded.value.generation,
    seq: decoded.value.seq,
    revision: decoded.value.revision,
    observedAtMs: decoded.value.observedAtMs,
    peers,
  };
}

export class AtumUnauthorizedPeerError extends Schema.TaggedError<AtumUnauthorizedPeerError>()(
  "AtumUnauthorizedPeerError",
  {
    code: Schema.Literal("unauthorized_peer_target"),
    message: Schema.String,
  },
) {}

export interface PeerTargetCandidate {
  readonly environmentId?: string | null;
  readonly deviceServiceId?: string | null;
  readonly httpBaseUrl?: string | null;
}

/**
 * R2-P1-2: Restricts all registration, address updates, credential issuance,
 * and probes strictly to peers authorized by the current `atum.work.peers/1` snapshot.
 */
export function assertAuthorizedPeerTarget(
  snapshot: AtumMobilePeersSnapshot | null,
  target: PeerTargetCandidate,
  nowMs = snapshot?.observedAtMs ?? 0,
): AtumMobilePeer {
  if (snapshot?.contract !== ATUM_MOBILE_PEERS_CONTRACT || snapshot.peers.length === 0) {
    throw new AtumUnauthorizedPeerError({
      code: "unauthorized_peer_target",
      message: "Peer target rejected: no authorized peers in current atum.work.peers/1 snapshot.",
    });
  }

  const hasEnv = typeof target.environmentId === "string" && target.environmentId.trim().length > 0;
  const hasDevice =
    typeof target.deviceServiceId === "string" && target.deviceServiceId.trim().length > 0;
  if (!hasEnv && !hasDevice) {
    throw new AtumUnauthorizedPeerError({
      code: "unauthorized_peer_target",
      message: "Peer target rejected: environmentId or deviceServiceId is required.",
    });
  }

  const envId = hasEnv ? target.environmentId! : null;
  const deviceId = hasDevice ? target.deviceServiceId! : null;

  const matched = snapshot.peers.find((peer) => {
    if (deviceId !== null && peer.deviceServiceId !== deviceId) return false;
    if (envId !== null && peer.environmentId !== envId) return false;
    return true;
  });

  if (
    matched === undefined ||
    matched.status !== "ready" ||
    !matched.reachable ||
    !matched.environmentId ||
    !validateAtumPeerHttpOrigin(matched.httpBaseUrl) ||
    (matched.routeExpiresAtMs !== null && matched.routeExpiresAtMs <= nowMs)
  ) {
    throw new AtumUnauthorizedPeerError({
      code: "unauthorized_peer_target",
      message:
        "Peer target rejected: target is not authorized by the current atum.work.peers/1 snapshot.",
    });
  }

  if (target.httpBaseUrl !== undefined && target.httpBaseUrl !== null) {
    const candidateOrigin = validateAtumPeerHttpOrigin(target.httpBaseUrl);
    if (candidateOrigin === null || matched.httpBaseUrl === null) {
      throw new AtumUnauthorizedPeerError({
        code: "unauthorized_peer_target",
        message: "Peer target rejected: endpoint origin is invalid or not authorized.",
      });
    }
    if (candidateOrigin.toLowerCase() !== matched.httpBaseUrl.toLowerCase()) {
      throw new AtumUnauthorizedPeerError({
        code: "unauthorized_peer_target",
        message:
          "Peer target rejected: endpoint origin does not match the authorized peer snapshot.",
      });
    }
  }

  return matched;
}

export function isAuthorizedPeerTarget(
  snapshot: AtumMobilePeersSnapshot | null,
  target: PeerTargetCandidate,
  nowMs?: number,
): boolean {
  try {
    assertAuthorizedPeerTarget(snapshot, target, nowMs);
    return true;
  } catch {
    return false;
  }
}

export function canUseSavedPeer(environmentId: string, httpBaseUrl: string): boolean {
  return (
    !atumGraftModeEnabled ||
    (!activeAuthorizedSnapshot?.peers.some(
      (row) => row.environmentId === environmentId && row.reconnectRequired,
    ) &&
      isAuthorizedPeerTarget(activeAuthorizedSnapshot, { environmentId, httpBaseUrl }, Date.now()))
  );
}

export type AtumDpopProofFailureSubreason =
  | "time_window"
  | "key_mismatch"
  | "request_mismatch"
  | "token_mismatch"
  | "replay"
  | "invalid_proof";

export interface AtumConnectionFailureSignal {
  readonly errorTag: "ConnectionBlockedError" | "ConnectionTransientError" | "Other";
  readonly blockedReason?: "authentication" | "configuration" | "permission" | "unsupported";
  readonly transientReason?: string;
  readonly failureCause?: string;
  readonly dpopFailureReason?: AtumDpopProofFailureSubreason;
  readonly httpStatus?: number;
  readonly hop?: "device" | "relay" | "tunnel" | "server";
  /** True when the failure occurred on direct DPoP self-renewal (`/oauth/token`). */
  readonly fromRenewal?: boolean;
  /** Native/platform permission or host-restriction failure code. */
  readonly platformCode?:
    | "caller_denied"
    | "capability_off"
    | "company_host_restricted"
    | "denied"
    | "restricted";
  /** Prior proof-rejection attempts already performed for this incident. */
  readonly priorProofRejectionAttempts?: number;
}

export type AtumFailureClass =
  | "expired"
  | "renewal_unnamed_probe_required"
  | "explicit_revocation"
  | "permission_denial"
  | "proof_rejection_retryable"
  | "proof_rejection_reissue"
  | "proof_rejection_terminal"
  | "clock_skew"
  | "transient_transport";

export type AtumPeerUserState =
  | "normal"
  | "revoked_reconnect_required"
  | "permission_denied"
  | "restricted"
  | "verification_failed"
  | "clock_skew"
  | "unreachable";

export interface AtumFailureDisposition {
  readonly failureClass: AtumFailureClass;
  readonly discardCredential: boolean;
  readonly automaticExchangeReason: AtumCredentialIssueReason | null;
  readonly runAuthenticatedProbe: boolean;
  readonly reconcileAndRetryOnce: boolean;
  readonly persistReconnectRequired: boolean;
  readonly reportTransportCode: AtumTransportFailureCode | null;
  readonly userState: AtumPeerUserState;
  readonly diagnosticCode: string | null;
}

const TRANSIENT_TUNNEL_STATUSES = new Set([502, 503, 522, 524, 530]);

function transportCodeFromSignal(signal: AtumConnectionFailureSignal): AtumTransportFailureCode {
  if (signal.httpStatus !== undefined && TRANSIENT_TUNNEL_STATUSES.has(signal.httpStatus)) {
    return "tunnel_5xx";
  }
  switch (signal.transientReason) {
    case "timeout":
      return "timeout";
    case "network":
      return "connection_lost";
    case "transport":
      return "socket_closed";
    case "endpoint-unavailable":
    case "remote-unavailable":
      return "unreachable";
    default:
      return "unreachable";
  }
}

const noRecovery = {
  discardCredential: false,
  automaticExchangeReason: null,
  runAuthenticatedProbe: false,
  reconcileAndRetryOnce: false,
  persistReconnectRequired: false,
  reportTransportCode: null,
  userState: "normal",
  diagnosticCode: null,
} as const;

/**
 * Classifies a connection or renewal failure according to §3.3.5 and R2-P1-1.
 *
 * CRITICAL (R2-P1-1): Never treats an unnamed renewal rejection as expiry.
 * Returns `runAuthenticatedProbe: true` with `automaticExchangeReason: null`
 * so the caller probes the Mac with the existing credential first.
 */
export function classifyConnectionFailure(
  signal: AtumConnectionFailureSignal,
): AtumFailureDisposition {
  // 1. Clock skew (keep credential, zero exchanges)
  if (signal.failureCause === "clock_skew" || signal.dpopFailureReason === "time_window") {
    return {
      ...noRecovery,
      failureClass: "clock_skew",
      userState: "clock_skew",
      diagnosticCode: "clock_skew",
    };
  }

  // 2. Explicit revocation (discard token, zero exchanges, persisted Reconnect required)
  if (signal.failureCause === "session_revoked") {
    return {
      ...noRecovery,
      failureClass: "explicit_revocation",
      discardCredential: true,
      persistReconnectRequired: true,
      userState: "revoked_reconnect_required",
      diagnosticCode: "session_revoked",
    };
  }

  // 3. Permission denial (keep credential, zero exchanges)
  if (
    signal.blockedReason === "permission" ||
    signal.platformCode === "caller_denied" ||
    signal.platformCode === "capability_off" ||
    signal.platformCode === "company_host_restricted" ||
    signal.platformCode === "denied" ||
    signal.platformCode === "restricted"
  ) {
    const isRestricted =
      signal.platformCode === "company_host_restricted" || signal.platformCode === "restricted";
    return {
      ...noRecovery,
      failureClass: "permission_denial",
      userState: isRestricted ? "restricted" : "permission_denied",
      diagnosticCode: signal.platformCode ?? "permission_denied",
    };
  }

  // 4. DPoP proof rejection (distinguish replay/request_mismatch vs key/token/invalid_proof)
  if (
    signal.failureCause === "dpop_proof_rejected" ||
    signal.dpopFailureReason === "key_mismatch" ||
    signal.dpopFailureReason === "request_mismatch" ||
    signal.dpopFailureReason === "token_mismatch" ||
    signal.dpopFailureReason === "replay" ||
    signal.dpopFailureReason === "invalid_proof"
  ) {
    const prior = signal.priorProofRejectionAttempts ?? 0;
    const subreason = signal.dpopFailureReason ?? "unknown";
    if (prior >= 1 || subreason === "unknown") {
      return {
        ...noRecovery,
        failureClass: "proof_rejection_terminal",
        userState: "verification_failed",
        diagnosticCode: `dpop_${subreason}`,
      };
    }
    if (subreason === "replay" || subreason === "request_mismatch") {
      return {
        ...noRecovery,
        failureClass: "proof_rejection_retryable",
        reconcileAndRetryOnce: true,
        diagnosticCode: `dpop_${subreason}`,
      };
    }
    return {
      ...noRecovery,
      failureClass: "proof_rejection_reissue",
      discardCredential: true,
      automaticExchangeReason: "credential_unusable",
      diagnosticCode: `dpop_${subreason}`,
    };
  }

  // 5. Explicit expiry or missing credential -> discard & 1 automatic exchange
  if (signal.failureCause === "session_expired" || signal.failureCause === "missing_credential") {
    return {
      ...noRecovery,
      failureClass: "expired",
      discardCredential: true,
      automaticExchangeReason: "expired",
      diagnosticCode: signal.failureCause,
    };
  }

  // 6. R2-P1-1: Unnamed renewal/authentication rejection on an existing credential
  //    (e.g. Work 0.1.47 rejects nonrenewable tokens before checking revocation).
  //    MUST run an authenticated probe with the existing credential first; NEVER auto-exchange directly.
  if (
    signal.errorTag === "ConnectionBlockedError" &&
    signal.blockedReason === "authentication" &&
    (signal.fromRenewal === true || signal.hop === "server")
  ) {
    return {
      ...noRecovery,
      failureClass: "renewal_unnamed_probe_required",
      runAuthenticatedProbe: true,
      diagnosticCode: "renewal_probe_required",
    };
  }

  // 7. Transient transport (keep credential, zero exchanges, report transport.failed)
  if (
    signal.errorTag === "ConnectionTransientError" ||
    (signal.httpStatus !== undefined && TRANSIENT_TUNNEL_STATUSES.has(signal.httpStatus))
  ) {
    const code = transportCodeFromSignal(signal);
    return {
      ...noRecovery,
      failureClass: "transient_transport",
      reportTransportCode: code,
      userState: "unreachable",
      diagnosticCode: code,
    };
  }

  // Default fail-closed for unclassified authentication blocks: probe first if server-side,
  // otherwise treat as transient without spending an exchange.
  if (signal.errorTag === "ConnectionBlockedError" && signal.blockedReason === "authentication") {
    return {
      ...noRecovery,
      failureClass: "renewal_unnamed_probe_required",
      runAuthenticatedProbe: true,
      diagnosticCode: "auth_probe_required",
    };
  }

  return {
    ...noRecovery,
    failureClass: "transient_transport",
    reportTransportCode: "unreachable",
    userState: "unreachable",
    diagnosticCode: "unreachable",
  };
}

export type AtumAuthenticatedProbeResult =
  | { readonly kind: "session_expired" }
  | { readonly kind: "session_revoked" }
  | { readonly kind: "valid" }
  | { readonly kind: "clock_skew" }
  | { readonly kind: "transient_transport"; readonly httpStatus?: number }
  | { readonly kind: "ambiguous"; readonly reason?: string };

/**
 * R2-P1-1: Only an explicit `session_expired` probe allows auto re-exchange;
 * `session_revoked` and any `ambiguous` probe persist `reconnectRequired` with zero auto re-pair.
 */
export function resolveRenewalProbeOutcome(
  probe: AtumAuthenticatedProbeResult,
): AtumFailureDisposition {
  switch (probe.kind) {
    case "session_expired":
      return {
        ...noRecovery,
        failureClass: "expired",
        discardCredential: true,
        automaticExchangeReason: "renewal_rejected",
        diagnosticCode: "session_expired",
      };
    case "session_revoked":
      return {
        ...noRecovery,
        failureClass: "explicit_revocation",
        discardCredential: true,
        persistReconnectRequired: true,
        userState: "revoked_reconnect_required",
        diagnosticCode: "session_revoked",
      };
    case "ambiguous":
      return {
        ...noRecovery,
        failureClass: "explicit_revocation",
        discardCredential: true,
        persistReconnectRequired: true,
        userState: "revoked_reconnect_required",
        diagnosticCode: "ambiguous_renewal_probe",
      };
    case "valid":
      return {
        ...noRecovery,
        failureClass: "transient_transport",
        reconcileAndRetryOnce: true,
      };
    case "clock_skew":
      return {
        ...noRecovery,
        failureClass: "clock_skew",
        userState: "clock_skew",
        diagnosticCode: "clock_skew",
      };
    case "transient_transport": {
      const code =
        probe.httpStatus !== undefined && TRANSIENT_TUNNEL_STATUSES.has(probe.httpStatus)
          ? "tunnel_5xx"
          : "unreachable";
      return {
        ...noRecovery,
        failureClass: "transient_transport",
        reportTransportCode: code,
        userState: "unreachable",
        diagnosticCode: code,
      };
    }
  }
}

export interface AtumSavedPeerRecord {
  readonly environmentId: string;
  readonly deviceServiceId: string | null;
  readonly httpBaseUrl: string | null;
  readonly enrollmentEpoch: number | null;
  readonly routeEpoch: number | null;
  readonly credentialKind: "dpop" | "bearer" | "none";
  readonly enabled: boolean;
}

export interface AtumPersistedPeerState {
  readonly deviceServiceId: string;
  readonly environmentId: string | null;
  readonly enrollmentEpoch: number | null;
  readonly routeEpoch: number | null;
  readonly reconnectRequired: boolean;
  readonly missingSinceMs: number | null;
}

export type AtumPeerReconcileAction =
  | {
      readonly kind: "request_hosts_refresh";
      readonly deviceServiceId: string;
      readonly environmentId: string | null;
      readonly reason: "route_expired";
    }
  | {
      readonly kind: "discard_bearer_credential";
      readonly deviceServiceId: string | null;
      readonly environmentId: string;
    }
  | {
      readonly kind: "update_endpoint";
      readonly resume?: true;
      readonly deviceServiceId: string;
      readonly environmentId: string;
      readonly httpBaseUrl: string;
      readonly enrollmentEpoch: number;
      readonly routeEpoch: number | null;
    }
  | {
      readonly kind: "remove_and_repair";
      readonly deviceServiceId: string;
      readonly oldEnvironmentId: string;
      readonly newEnvironmentId: string | null;
      readonly httpBaseUrl: string | null;
      readonly enrollmentEpoch: number;
      readonly routeEpoch: number | null;
      readonly pairImmediately: boolean;
    }
  | {
      readonly kind: "pair_peer";
      readonly deviceServiceId: string;
      readonly environmentId: string;
      readonly httpBaseUrl: string;
      readonly enrollmentEpoch: number;
      readonly routeEpoch: number | null;
      readonly reason: "first_pair" | "credential_unusable";
    }
  | {
      readonly kind: "require_user_reconnect";
      readonly deviceServiceId: string;
      readonly environmentId: string | null;
    }
  | {
      readonly kind: "mark_unavailable";
      readonly environmentId: string;
      readonly deviceServiceId: string | null;
      readonly missingSinceMs: number;
      readonly keepCredentials: true;
    }
  | {
      readonly kind: "prune_missing";
      readonly environmentId: string;
      readonly deviceServiceId: string | null;
    }
  | {
      readonly kind: "noop";
      readonly deviceServiceId: string;
      readonly environmentId: string | null;
      readonly reason:
        | "already_current"
        | "peer_not_ready"
        | "restricted"
        | "needs_update"
        | "offline"
        | "sleeping";
    };

export function findPersistedState(
  persistedByDevice: ReadonlyMap<string, AtumPersistedPeerState>,
  deviceServiceId: string | null,
  environmentId: string | null,
): AtumPersistedPeerState | undefined {
  if (deviceServiceId !== null) {
    const direct = persistedByDevice.get(deviceServiceId);
    if (direct !== undefined) return direct;
  }
  if (environmentId !== null) {
    for (const state of persistedByDevice.values()) {
      if (state.environmentId === environmentId) return state;
    }
  }
  return undefined;
}

/**
 * Pure deterministic reconciliation of an `atum.work.peers/1` discovery snapshot
 * against saved T3 environments and persisted per-peer state (§3.3.5 + §3.3.6).
 */
export function reconcilePeersSnapshot(input: {
  readonly snapshot: AtumMobilePeersSnapshot;
  readonly savedEnvironments: ReadonlyArray<AtumSavedPeerRecord>;
  readonly persistedState: ReadonlyMap<string, AtumPersistedPeerState>;
  readonly nowMs: number;
}): ReadonlyArray<AtumPeerReconcileAction> {
  const actions: AtumPeerReconcileAction[] = [];
  const matchedSavedEnvIds = new Set<string>();

  for (const peer of input.snapshot.peers) {
    const persisted = findPersistedState(
      input.persistedState,
      peer.deviceServiceId,
      peer.environmentId,
    );
    const saved = input.savedEnvironments.find(
      (record) =>
        (record.deviceServiceId !== null && record.deviceServiceId === peer.deviceServiceId) ||
        (peer.environmentId !== null && record.environmentId === peer.environmentId),
    );
    if (saved !== undefined) {
      matchedSavedEnvIds.add(saved.environmentId);
    }

    // Layer-3 defense-in-depth: never allow a saved bearer credential to survive.
    if (saved !== undefined && saved.credentialKind === "bearer") {
      actions.push({
        kind: "discard_bearer_credential",
        deviceServiceId: peer.deviceServiceId,
        environmentId: saved.environmentId,
      });
      continue;
    }

    // The native fence is per Mac and survives a route or enrollment change.
    if (peer.reconnectRequired) {
      actions.push({
        kind: "require_user_reconnect",
        deviceServiceId: peer.deviceServiceId,
        environmentId: peer.environmentId,
      });
      continue;
    }

    // §3.3.6: routeExpiresAtMs in the past -> refresh /hosts again before connecting.
    if (peer.routeExpiresAtMs !== null && peer.routeExpiresAtMs <= input.nowMs) {
      actions.push({
        kind: "request_hosts_refresh",
        deviceServiceId: peer.deviceServiceId,
        environmentId: peer.environmentId,
        reason: "route_expired",
      });
      continue;
    }

    const knownEnrollmentEpoch = saved?.enrollmentEpoch ?? persisted?.enrollmentEpoch ?? null;
    const enrollmentChanged =
      knownEnrollmentEpoch !== null && knownEnrollmentEpoch !== peer.enrollmentEpoch;
    const knownEnvironmentId = saved?.environmentId ?? persisted?.environmentId;
    const environmentChanged =
      knownEnvironmentId != null &&
      peer.environmentId !== null &&
      knownEnvironmentId !== peer.environmentId;
    const deviceChanged =
      saved?.deviceServiceId != null && saved.deviceServiceId !== peer.deviceServiceId;

    // §3.3.6: enrollmentEpoch or environmentId changed -> Mac re-enrolled.
    // Remove saved environment & token; treat as a new Mac (first_pair).
    if (saved !== undefined && (enrollmentChanged || environmentChanged || deviceChanged)) {
      const canPairNow =
        peer.status === "ready" &&
        peer.reachable &&
        peer.environmentId !== null &&
        peer.httpBaseUrl !== null;
      actions.push({
        kind: "remove_and_repair",
        deviceServiceId: peer.deviceServiceId,
        oldEnvironmentId: saved.environmentId,
        newEnvironmentId: peer.environmentId,
        httpBaseUrl: peer.httpBaseUrl,
        enrollmentEpoch: peer.enrollmentEpoch,
        routeEpoch: peer.routeEpoch,
        pairImmediately: canPairNow,
      });
      continue;
    }

    // A local revocation can precede delivery of the native snapshot.
    if (persisted?.reconnectRequired === true && !enrollmentChanged && !environmentChanged) {
      actions.push({
        kind: "require_user_reconnect",
        deviceServiceId: peer.deviceServiceId,
        environmentId: peer.environmentId,
      });
      continue;
    }

    // Non-ready peers never trigger exchanges.
    if (
      peer.status !== "ready" ||
      !peer.reachable ||
      peer.environmentId === null ||
      peer.httpBaseUrl === null
    ) {
      actions.push({
        kind: "noop",
        deviceServiceId: peer.deviceServiceId,
        environmentId: peer.environmentId,
        reason:
          peer.status === "restricted" ||
          peer.status === "needs_update" ||
          peer.status === "offline" ||
          peer.status === "sleeping"
            ? peer.status
            : "peer_not_ready",
      });
      continue;
    }

    // Saved environment with usable DPoP credential for same environmentId & enrollmentEpoch.
    if (saved !== undefined && saved.credentialKind === "dpop") {
      const savedOrigin = validateAtumPeerHttpOrigin(saved.httpBaseUrl);
      const nextOrigin = validateAtumPeerHttpOrigin(peer.httpBaseUrl);
      const savedRouteEpoch = saved.routeEpoch ?? persisted?.routeEpoch ?? null;
      const routeEpochChanged =
        peer.routeEpoch !== null && savedRouteEpoch !== null && peer.routeEpoch !== savedRouteEpoch;
      const originChanged = savedOrigin !== nextOrigin;

      if (originChanged || routeEpochChanged || persisted?.missingSinceMs != null) {
        // §3.3.6 + §8 #5: updateBearer keeps DPoP credential and connectionId; ZERO exchanges!
        actions.push({
          kind: "update_endpoint",
          ...(persisted?.missingSinceMs != null ? { resume: true } : {}),
          deviceServiceId: peer.deviceServiceId,
          environmentId: peer.environmentId,
          httpBaseUrl: peer.httpBaseUrl,
          enrollmentEpoch: peer.enrollmentEpoch,
          routeEpoch: peer.routeEpoch,
        });
      } else {
        actions.push({
          kind: "noop",
          deviceServiceId: peer.deviceServiceId,
          environmentId: peer.environmentId,
          reason: "already_current",
        });
      }
      continue;
    }

    // Ready peer with no saved usable credential -> lazy first_pair issuance.
    actions.push({
      kind: "pair_peer",
      deviceServiceId: peer.deviceServiceId,
      environmentId: peer.environmentId,
      httpBaseUrl: peer.httpBaseUrl,
      enrollmentEpoch: peer.enrollmentEpoch,
      routeEpoch: peer.routeEpoch,
      reason: "first_pair",
    });
  }

  // Saved environments whose Mac is missing from `/hosts`.
  for (const saved of input.savedEnvironments) {
    if (matchedSavedEnvIds.has(saved.environmentId)) continue;
    if (saved.credentialKind === "bearer") {
      actions.push({
        kind: "discard_bearer_credential",
        deviceServiceId: saved.deviceServiceId,
        environmentId: saved.environmentId,
      });
      continue;
    }
    const persisted = findPersistedState(
      input.persistedState,
      saved.deviceServiceId,
      saved.environmentId,
    );
    const missingSinceMs = persisted?.missingSinceMs ?? input.nowMs;
    if (
      !persisted?.reconnectRequired &&
      input.nowMs - missingSinceMs >= ATUM_MISSING_PEER_PRUNE_MS
    ) {
      actions.push({
        kind: "prune_missing",
        environmentId: saved.environmentId,
        deviceServiceId: saved.deviceServiceId,
      });
    } else {
      actions.push({
        kind: "mark_unavailable",
        environmentId: saved.environmentId,
        deviceServiceId: saved.deviceServiceId,
        missingSinceMs,
        keepCredentials: true,
      });
    }
  }

  return actions;
}
