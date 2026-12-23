/**
 * Isolated Company Base Mac Environment Service (`atum.company-base-mac/1`, Slice S3).
 * Strictly separate from Personal Work (0592) and Company Work (0646).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Cryptographic Ed25519 key generation, SHA-256 digests, and timing-safe checks.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- POSIX 0o700/0o600 isolated per-company identity persistence and symlink checks.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Isolated path derivation.
import * as NodePath from "node:path";

import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";

import {
  assertDirectoryMode0700,
  assertNoSymlinkWithinBoundary,
  assertPathDisjointFromPersonalRoots,
  assertValidCompanyBaseEpoch,
  BaseInferenceProfileError,
  CompanyBaseCredentialStore,
  type CompanyBaseDirectoryLayout,
  type CompanyBaseInferenceProvider,
  type CompanyBaseKeyringAdapter,
  type CompanyBaseSignInRecord,
  ensurePrivateDir0700,
  isBaseInferenceProfileError,
  isCompanyBaseInferenceProvider,
  type PersonalIdentityRegistry,
  type PersonalPathVerificationResult,
  provisionCompanyBaseLayout,
  verifyCompanyBaseSignIn,
  writePrivateFile0600,
} from "./baseInferenceProfile.ts";
import {
  type AuthorityCheckDecision,
  type AuthorityCheckFn,
  type CancellationReceipt,
  CompanyBaseInferenceRunner,
  computeBaseInferenceInputDigest,
  type EpochRevocationReceipt,
  type IsolatedCommandResolver,
} from "./baseInferenceRunner.ts";
import { canonicalizeCompanyPath } from "./companyMode.ts";

export const COMPANY_BASE_MAC_CONTRACT = "atum.company-base-mac/1" as const;
export const COMPANY_BASE_MAC_CONTRACT_HEADER = "x-atum-company-base-mac-contract" as const;
export const COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE = "1" as const;
export const COMPANY_BASE_MAC_ROUTE_PREFIX = "/atum/company-base/v1" as const;
export const COMPANY_BASE_MAC_LOCAL_PREFIX = "/atum/company-base/v1/local" as const;

export const COMPANY_BASE_MAC_LIMITS = Object.freeze({
  maxRequestBodyBytes: 256 * 1024,
  maxResponseBodyBytes: 1024 * 1024,
  maxInferenceMessages: 64,
  maxMessageContentLength: 32_768,
  maxTokensLimit: 32_768,
  defaultTurnDeadlineMs: 120_000,
  allowedEndpointSuffixes: [".atumplatform.com"] as readonly string[],
});

export const COMPANY_BASE_MAC_REFUSAL_STATUS = Object.freeze({
  invalid: 400,
  invalid_request: 400,
  invalid_expiry: 400,
  invalid_endpoint: 400,
  unauthenticated: 401,
  credential_denied: 401,
  capability_off: 403,
  rollout_held: 403,
  authority_denied: 403,
  device_not_owned: 403,
  bad_proof: 403,
  custodian_invalid: 403,
  company_inactive: 403,
  grant_revoked: 403,
  grant_scope_mismatch: 403,
  grant_not_found: 404,
  proof_replayed: 409,
  epoch_conflict: 409,
  epoch_revoked: 409,
  base_mac_inactive: 409,
  base_mac_expired: 409,
  base_mac_stale_heartbeat: 409,
  device_inactive: 409,
  grant_replayed: 409,
  grant_expired: 409,
  body_too_large: 413,
  contract_unsupported: 426,
  rate_limited: 429,
  unavailable: 503,
  authority_unavailable: 503,
} as const);

export type CompanyBaseMacRefusalCode = keyof typeof COMPANY_BASE_MAC_REFUSAL_STATUS;

export const FORBIDDEN_DISPATCH_FIELDS: ReadonlySet<string> = new Set([
  "tools",
  "mcpServers",
  "mcp_servers",
  "project",
  "projectId",
  "thread",
  "threadId",
  "command",
  "shell",
  "endpoint",
  "url",
  "credential",
  "credentialRef",
  "credential_ref",
]);

export const FORBIDDEN_SECRET_KEYS: ReadonlySet<string> = new Set([
  "credential",
  "credentialRef",
  "credential_ref",
  "rawCredential",
  "raw_credential",
  "apiKey",
  "api_key",
  "authorization",
  "cookie",
  "password",
  "privateKey",
  "private_key",
  "privateKeyPem",
  "private_key_pem",
  "mcpServers",
  "mcp_servers",
  "capability",
  "capabilityDigest",
  "hold",
  "reservation",
]);

const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
const HEX64_RE = /^[0-9a-f]{64}$/u;
const MODEL_RE = /^[A-Za-z0-9._:/-]{1,200}$/u;
const GRANT_TOKEN_RE = /^cbmg_[A-Za-z0-9_-]{43}$/u;
const BROKER_CREDENTIAL_RE = /^cbm_[A-Za-z0-9_-]{43}$/u;
const TOKEN_LEAK_RE = /cbmg?_[A-Za-z0-9_-]{43}/u;
const ENDPOINT_LABEL_RE = /^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$/u;
const ED25519_PEM_RE =
  /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]{40,200}\n-----END PUBLIC KEY-----\n?$/u;

const DISPATCH_TOP_LEVEL_KEYS: ReadonlySet<string> = new Set([
  "contract",
  "phase",
  "companyId",
  "agentId",
  "roomIncarnation",
  "processGeneration",
  "deviceServiceId",
  "epoch",
  "model",
  "inputDigest",
  "grantToken",
  "request",
]);

const ALLOWED_STATELESS_REQUEST_KEYS: ReadonlySet<string> = new Set(["messages", "maxTokens"]);
const ALLOWED_MESSAGE_ROLES: ReadonlySet<string> = new Set(["system", "user", "assistant"]);

function defaultNowMs(): number {
  return Effect.runSync(Clock.currentTimeMillis);
}

function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function sha256Hex(value: string | Uint8Array): string {
  return NodeCrypto.createHash("sha256").update(value).digest("hex");
}

function constantTimeStringEqual(left: string, right: string): boolean {
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  return leftBuf.length === rightBuf.length && NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

export function isValidCompanyBaseUuid(value: unknown): value is string {
  return typeof value === "string" && UUID_RE.test(value);
}

export function isValidCompanyBaseHex64(value: unknown): value is string {
  return typeof value === "string" && HEX64_RE.test(value);
}

/**
 * Independent canonical endpoint validation matching Platform `isAllowedCompanyBaseMacEndpoint`.
 * Refuses arbitrary URLs, IPs, ports, userinfo, paths, queries, fragments, uppercase, or
 * non-allowed domain suffixes.
 */
export function isAllowedCompanyBaseMacEndpoint(
  endpoint: string,
  allowedSuffixes: readonly string[] = COMPANY_BASE_MAC_LIMITS.allowedEndpointSuffixes,
): boolean {
  if (typeof endpoint !== "string" || endpoint.length < 12 || endpoint.length > 255) return false;
  if (!endpoint.startsWith("https://")) return false;
  const host = endpoint.slice("https://".length);
  if (host.endsWith(".trycloudflare.com")) return false;
  if (
    !host ||
    host.length > 253 ||
    host.includes("/") ||
    host.includes(":") ||
    host.includes("@") ||
    host.includes("?") ||
    host.includes("#") ||
    host.includes("\\") ||
    host.includes("%")
  ) {
    return false;
  }
  const labels = host.split(".");
  if (labels.length < 3 || labels.some((label) => !ENDPOINT_LABEL_RE.test(label))) {
    return false;
  }
  return allowedSuffixes.some((suffix) => {
    const normalized = suffix.trim().toLowerCase();
    return (
      normalized.startsWith(".") &&
      normalized.length > 2 &&
      !normalized.includes("..") &&
      host.endsWith(normalized) &&
      host.length > normalized.length
    );
  });
}

/**
 * Deterministic key-sorted JSON serialization matching Platform `companyWorkCanonicalJson`
 * and Bridge `json.dumps(..., ensure_ascii=False, separators=(',', ':'), sort_keys=True)`.
 */
export function companyBaseMacCanonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean" || typeof value === "string") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isFinite(value)) {
      throw new TypeError("non_finite_number");
    }
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => companyBaseMacCanonicalJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record).sort();
    const entries: Array<string> = [];
    for (const key of keys) {
      const entry = record[key];
      if (entry === undefined) continue;
      entries.push(`${JSON.stringify(key)}:${companyBaseMacCanonicalJson(entry)}`);
    }
    return `{${entries.join(",")}}`;
  }
  throw new TypeError("unsupported_canonical_json_value");
}

export function companyBaseMacRequestInputDigest(request: CompanyBaseStatelessRequest): string {
  return sha256Hex(companyBaseMacCanonicalJson(request));
}

/**
 * Defense-in-depth receipt/status secret guard matching Bridge `_check_no_secrets`.
 * Throws if any forbidden secret key or `cbm_*`/`cbmg_*` token substring appears anywhere.
 */
export function assertCompanyBaseSecretFree(
  value: unknown,
  forbiddenSubstrings?: ReadonlyArray<string>,
  depth = 0,
): void {
  if (depth > 16 || value === null || value === undefined) return;
  if (typeof value === "string") {
    if (TOKEN_LEAK_RE.test(value)) {
      throw new Error("secret_leak_detected:token_pattern");
    }
    if (forbiddenSubstrings !== undefined) {
      for (const secret of forbiddenSubstrings) {
        if (secret.length >= 8 && value.includes(secret)) {
          throw new Error("secret_leak_detected:raw_secret");
        }
      }
    }
    return;
  }
  if (Array.isArray(value)) {
    for (const item of value) {
      assertCompanyBaseSecretFree(item, forbiddenSubstrings, depth + 1);
    }
    return;
  }
  if (typeof value === "object") {
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (
        FORBIDDEN_SECRET_KEYS.has(key) ||
        lower.includes("secret") ||
        lower.includes("credential") ||
        lower.includes("token") ||
        lower.includes("apikey") ||
        lower.includes("privatekey") ||
        lower.includes("password")
      ) {
        throw new Error(`secret_leak_detected:key:${key}`);
      }
      assertCompanyBaseSecretFree(entry, forbiddenSubstrings, depth + 1);
    }
  }
}

/** Strips all secret keys and masks token patterns before any diagnostic logging. */
export function sanitizeCompanyBaseLogObject(value: unknown, depth = 0): unknown {
  if (depth > 8) return "[REDACTED]";
  if (value === null || value === undefined) return value;
  if (typeof value === "string") {
    return value.replace(/cbmg?_[A-Za-z0-9_-]{43}/gu, "[REDACTED_TOKEN]");
  }
  if (Array.isArray(value)) {
    return value.map((item) => sanitizeCompanyBaseLogObject(item, depth + 1));
  }
  if (typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
      const lower = key.toLowerCase();
      if (
        FORBIDDEN_SECRET_KEYS.has(key) ||
        lower.includes("secret") ||
        lower.includes("credential") ||
        lower.includes("token") ||
        lower.includes("apikey") ||
        lower.includes("privatekey") ||
        lower.includes("password")
      ) {
        continue;
      }
      out[key] = sanitizeCompanyBaseLogObject(entry, depth + 1);
    }
    return out;
  }
  return value;
}

export interface CompanyBaseStatelessMessage {
  readonly role: "system" | "user" | "assistant";
  readonly content: string;
}

export interface CompanyBaseStatelessRequest {
  readonly messages: ReadonlyArray<CompanyBaseStatelessMessage>;
  readonly maxTokens?: number | undefined;
}

export interface CompanyBaseDispatchPayload {
  readonly contract: typeof COMPANY_BASE_MAC_CONTRACT;
  readonly phase: "dispatch";
  readonly companyId: string;
  readonly agentId: string;
  readonly roomIncarnation: string;
  readonly processGeneration: number;
  readonly deviceServiceId: string;
  readonly epoch: number;
  readonly model: string;
  readonly inputDigest: string;
  readonly grantToken: string;
  readonly request: CompanyBaseStatelessRequest;
}

export interface CompanyBaseRevokePayload {
  readonly contract: typeof COMPANY_BASE_MAC_CONTRACT;
  readonly companyId: string;
  readonly newEpoch: number;
  readonly reason?: string | undefined;
}

export interface CompanyBaseServiceResponse {
  readonly status: number;
  readonly body: Readonly<Record<string, unknown>>;
}

/**
 * Metadata-only resolved Company Base Mac environment view for Desktop `resolveEnvironment(companyId)`
 * and authenticated status probes. Never carries raw credentials, private keys, or bearer tokens.
 */
export interface CompanyBaseResolvedEnvironment {
  readonly companyId: string;
  readonly environmentId: string | null;
  readonly environmentKeyPem: string | null;
  readonly environmentKeySha256: string | null;
  readonly endpoint: string | null;
  readonly epoch: number;
  readonly companySignedIn: boolean;
  readonly provider: CompanyBaseInferenceProvider | null;
  readonly ready: boolean;
  readonly reason: string | null;
}

interface PersistedCompanyBaseEnvironment {
  readonly version: 1;
  readonly companyId: string;
  readonly environmentId: string;
  readonly environmentKeyPem: string;
  readonly environmentKeySha256: string;
  readonly privateKeyPem: string;
  readonly endpoint: string | null;
  readonly deviceServiceId: string | null;
  readonly epoch: number;
  readonly activeProvider: CompanyBaseInferenceProvider | null;
  readonly brokerCredentialSha256: string | null;
  readonly createdAtMs: number;
  readonly updatedAtMs: number;
  readonly lastRevokedAtMs: number | null;
  readonly lastRevocationReason: string | null;
}

export interface CompanyBaseSignInInput {
  readonly companyId: string;
  readonly provider: CompanyBaseInferenceProvider;
  readonly accountId: string;
  readonly rawCredentialPayload: string;
  readonly signedInAtMs?: number | undefined;
  readonly verifiedAtMs?: number | undefined;
  readonly expiresAtMs: number;
  readonly epoch?: number | undefined;
  readonly endpoint?: string | undefined;
  readonly deviceServiceId?: string | undefined;
  readonly brokerCredential?: string | undefined;
}

export interface CompanyBaseProvisionInput {
  readonly companyId: string;
  readonly endpoint?: string | undefined;
  readonly deviceServiceId?: string | undefined;
  readonly epoch?: number | undefined;
  readonly brokerCredential?: string | undefined;
}

export interface CompanyBaseInferenceServiceOptions {
  readonly baseStateRoot: string;
  readonly deviceServiceId: string;
  readonly defaultEndpoint?: string | undefined;
  readonly allowedEndpointSuffixes?: readonly string[] | undefined;
  readonly keyring?: CompanyBaseKeyringAdapter | undefined;
  readonly personalIdentity?: PersonalIdentityRegistry | undefined;
  readonly checkAuthority?:
    | ((
        dispatch: CompanyBaseDispatchPayload,
        stage: Parameters<AuthorityCheckFn>[1],
      ) => ReturnType<AuthorityCheckFn>)
    | undefined;
  readonly resolveCommand?: IsolatedCommandResolver | undefined;
  readonly hostEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly sigkillGraceMs?: number | undefined;
  readonly sigkillConfirmMs?: number | undefined;
  readonly turnDeadlineMs?: number | undefined;
  readonly nowMs?: (() => number) | undefined;
  readonly onAuditEvent?: ((event: Readonly<Record<string, unknown>>) => void) | undefined;
}

export interface CompanyBaseInferenceServiceShape {
  /** Read-only environment lookup for Desktop `resolveEnvironment(companyId)`. Never mutates or provisions. */
  readonly resolveEnvironment: (companyId: string) => CompanyBaseResolvedEnvironment;
  /** Read-only status probe (metadata-only, zero secrets) for broker/Desktop health checks. */
  readonly probeStatus: (companyId: string) => CompanyBaseServiceResponse;
  /** Explicitly provisions persisted `environmentId`, Ed25519 keypair, and `0o700`/`0o600` layout. */
  readonly provisionEnvironment: (input: CompanyBaseProvisionInput) => {
    readonly environment: CompanyBaseResolvedEnvironment;
    readonly layout: CompanyBaseDirectoryLayout;
  };
  /** Ed25519 countersignature over raw 32-byte SHA-256 digest for Desktop `CompanyBaseMacLocalEnvironment.countersign`. */
  readonly countersignDigest: (
    companyId: string,
    digestSha256Hex: string,
  ) =>
    | {
        readonly ok: true;
        readonly environmentId: string;
        readonly environmentKeyPem: string;
        readonly environmentKeySha256: string;
        readonly signature: string;
      }
    | {
        readonly ok: false;
        readonly status: number;
        readonly error: CompanyBaseMacRefusalCode;
        readonly reason: string;
      };
  /** Registers a verified company-only provider sign-in (`codex`/`claude`), rejecting Personal credentials. */
  readonly registerCompanySignIn: (input: CompanyBaseSignInInput) => Promise<{
    readonly environment: CompanyBaseResolvedEnvironment;
    readonly record: CompanyBaseSignInRecord;
    readonly layout: CompanyBaseDirectoryLayout;
  }>;
  /** Verifies constant-time company-scoped broker bearer credential (`cbm_*`) bound to `(companyId, activeEpoch)`. */
  readonly verifyCompanyBrokerCredential: (companyId: string, credential: string) => boolean;
  /** Direction 2 check: ensures a Personal Work credential/path never overlaps or reuses company credentials. */
  readonly verifyPersonalCredentialIsolation: (input: {
    readonly provider: CompanyBaseInferenceProvider;
    readonly accountId?: string | undefined;
    readonly accountFingerprint?: string | undefined;
    readonly credentialDigest?: string | undefined;
    readonly rawCredentialPayload?: string | undefined;
    readonly credentialPath?: string | undefined;
  }) => PersonalPathVerificationResult;
  /** Stateless `atum.company-base-mac/1` inference dispatch with strict contract validation & isolation. */
  readonly dispatchInference: (
    rawBody: unknown,
    options?: {
      readonly onChunk?: ((chunk: string) => void) | undefined;
      readonly onChildSpawned?: ((pid: number) => void) | undefined;
      readonly beforeFinalAccept?: (() => Promise<void> | void) | undefined;
    },
  ) => Promise<CompanyBaseServiceResponse>;
  /** Immediate epoch revocation, process-group SIGTERM/SIGKILL cancellation, credential purge & pin clear. */
  readonly revokeEpoch: (input: {
    readonly companyId: string;
    readonly newEpoch: number;
    readonly reason?: string | undefined;
  }) => Promise<{
    readonly receipt: EpochRevocationReceipt;
    readonly clearedPins: boolean;
    readonly environment: CompanyBaseResolvedEnvironment;
  }>;
  /** Cancels a single in-flight turn by its derived turn ID. */
  readonly cancelTurn: (turnId: string, reason?: string) => Promise<CancellationReceipt>;
  readonly getInFlightTurnIds: () => ReadonlyArray<string>;
}

export class CompanyBaseInferenceService extends Context.Service<
  CompanyBaseInferenceService,
  CompanyBaseInferenceServiceShape
>()("t3/atum/company/baseInferenceService/CompanyBaseInferenceService") {}

function normalizeEd25519PublicPem(pem: string): {
  readonly normalizedPem: string;
  readonly sha256Hex: string;
} {
  const key = NodeCrypto.createPublicKey(pem);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: "Environment public key must be Ed25519.",
    });
  }
  const normalizedPem = key
    .export({ type: "spki", format: "pem" })
    .toString()
    .replace(/\r\n/gu, "\n")
    .trim();
  if (!ED25519_PEM_RE.test(normalizedPem)) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: "Normalized Ed25519 public key PEM failed format check.",
    });
  }
  const spkiDer = key.export({ type: "spki", format: "der" }) as Buffer;
  return {
    normalizedPem,
    sha256Hex: sha256Hex(spkiDer),
  };
}

function generateCompanyBaseEd25519KeyPair(): {
  readonly environmentKeyPem: string;
  readonly environmentKeySha256: string;
  readonly privateKeyPem: string;
} {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const publicPem = publicKey.export({ type: "spki", format: "pem" }).toString();
  const privateKeyPem = privateKey.export({ type: "pkcs8", format: "pem" }).toString();
  const normalized = normalizeEd25519PublicPem(publicPem);
  return {
    environmentKeyPem: normalized.normalizedPem,
    environmentKeySha256: normalized.sha256Hex,
    privateKeyPem,
  };
}

function validateStatelessRequestPayload(
  raw: unknown,
):
  | { readonly ok: true; readonly request: CompanyBaseStatelessRequest }
  | { readonly ok: false; readonly reason: string } {
  if (!isPlainObject(raw)) {
    return { ok: false, reason: "request must be a plain object." };
  }
  for (const key of Object.keys(raw)) {
    if (FORBIDDEN_DISPATCH_FIELDS.has(key)) {
      return { ok: false, reason: `Forbidden dispatch field "${key}" rejected.` };
    }
    if (!ALLOWED_STATELESS_REQUEST_KEYS.has(key)) {
      return { ok: false, reason: `Unknown request field "${key}" rejected.` };
    }
  }
  if (!Array.isArray(raw.messages)) {
    return { ok: false, reason: "request.messages must be a non-empty array." };
  }
  if (
    raw.messages.length < 1 ||
    raw.messages.length > COMPANY_BASE_MAC_LIMITS.maxInferenceMessages
  ) {
    return { ok: false, reason: "request.messages length out of bounds." };
  }
  const messages: Array<CompanyBaseStatelessMessage> = [];
  for (const item of raw.messages) {
    if (!isPlainObject(item)) {
      return { ok: false, reason: "Each message must be a plain object." };
    }
    const keys = Object.keys(item);
    if (keys.length !== 2 || !Object.hasOwn(item, "role") || !Object.hasOwn(item, "content")) {
      return { ok: false, reason: "Each message must have exact keys { role, content }." };
    }
    if (typeof item.role !== "string" || !ALLOWED_MESSAGE_ROLES.has(item.role)) {
      return { ok: false, reason: "Invalid message role." };
    }
    if (
      typeof item.content !== "string" ||
      item.content.length < 1 ||
      !item.content.isWellFormed() ||
      [...item.content].length > COMPANY_BASE_MAC_LIMITS.maxMessageContentLength ||
      TOKEN_LEAK_RE.test(item.content)
    ) {
      return { ok: false, reason: "Invalid message content length." };
    }
    messages.push({
      role: item.role as CompanyBaseStatelessMessage["role"],
      content: item.content,
    });
  }
  let maxTokens: number | undefined;
  if (Object.hasOwn(raw, "maxTokens")) {
    if (
      typeof raw.maxTokens !== "number" ||
      !Number.isSafeInteger(raw.maxTokens) ||
      raw.maxTokens < 1 ||
      raw.maxTokens > COMPANY_BASE_MAC_LIMITS.maxTokensLimit
    ) {
      return { ok: false, reason: "request.maxTokens must be a bounded positive integer." };
    }
    maxTokens = raw.maxTokens;
  }
  return {
    ok: true,
    request: maxTokens !== undefined ? { messages, maxTokens } : { messages },
  };
}

/**
 * Validates the closed `atum.company-base-mac/1` dispatch payload matching Platform/Bridge.
 */
export function validateCompanyBaseDispatchPayload(
  rawBody: unknown,
):
  | { readonly ok: true; readonly payload: CompanyBaseDispatchPayload }
  | { readonly ok: false; readonly error: CompanyBaseMacRefusalCode; readonly reason: string } {
  if (!isPlainObject(rawBody)) {
    return { ok: false, error: "invalid_request", reason: "Body must be a JSON object." };
  }
  if (rawBody.contract !== COMPANY_BASE_MAC_CONTRACT) {
    return {
      ok: false,
      error: "invalid_request",
      reason: `Expected contract "${COMPANY_BASE_MAC_CONTRACT}".`,
    };
  }
  if (rawBody.phase !== "dispatch") {
    return { ok: false, error: "invalid_request", reason: 'Expected phase "dispatch".' };
  }
  for (const key of Object.keys(rawBody)) {
    if (FORBIDDEN_DISPATCH_FIELDS.has(key)) {
      return {
        ok: false,
        error: "invalid_request",
        reason: `Forbidden top-level dispatch field "${key}" rejected.`,
      };
    }
    if (!DISPATCH_TOP_LEVEL_KEYS.has(key)) {
      return {
        ok: false,
        error: "invalid_request",
        reason: `Unknown top-level dispatch field "${key}" rejected.`,
      };
    }
  }
  if (Object.keys(rawBody).length !== DISPATCH_TOP_LEVEL_KEYS.size) {
    return { ok: false, error: "invalid_request", reason: "Missing required dispatch fields." };
  }
  if (
    !isValidCompanyBaseUuid(rawBody.companyId) ||
    !isValidCompanyBaseUuid(rawBody.agentId) ||
    !isValidCompanyBaseUuid(rawBody.roomIncarnation) ||
    !isValidCompanyBaseUuid(rawBody.deviceServiceId)
  ) {
    return { ok: false, error: "invalid_request", reason: "Invalid UUID binding field." };
  }
  if (
    typeof rawBody.processGeneration !== "number" ||
    !Number.isSafeInteger(rawBody.processGeneration) ||
    rawBody.processGeneration < 0
  ) {
    return { ok: false, error: "invalid_request", reason: "Invalid processGeneration." };
  }
  if (
    typeof rawBody.epoch !== "number" ||
    !Number.isSafeInteger(rawBody.epoch) ||
    rawBody.epoch < 1
  ) {
    return { ok: false, error: "invalid_request", reason: "Invalid epoch." };
  }
  if (
    typeof rawBody.model !== "string" ||
    !MODEL_RE.test(rawBody.model) ||
    TOKEN_LEAK_RE.test(rawBody.model)
  ) {
    return { ok: false, error: "invalid_request", reason: "Invalid model identifier." };
  }
  if (!isValidCompanyBaseHex64(rawBody.inputDigest)) {
    return { ok: false, error: "invalid_request", reason: "Invalid inputDigest." };
  }
  if (typeof rawBody.grantToken !== "string" || !GRANT_TOKEN_RE.test(rawBody.grantToken)) {
    return { ok: false, error: "invalid_request", reason: "Invalid grantToken." };
  }
  const validatedReq = validateStatelessRequestPayload(rawBody.request);
  if (!validatedReq.ok) {
    return { ok: false, error: "invalid_request", reason: validatedReq.reason };
  }
  const actualDigest = companyBaseMacRequestInputDigest(validatedReq.request);
  if (!constantTimeStringEqual(actualDigest, rawBody.inputDigest)) {
    return {
      ok: false,
      error: "invalid_request",
      reason: "inputDigest does not match canonical request payload.",
    };
  }
  return {
    ok: true,
    payload: {
      contract: COMPANY_BASE_MAC_CONTRACT,
      phase: "dispatch",
      companyId: rawBody.companyId,
      agentId: rawBody.agentId,
      roomIncarnation: rawBody.roomIncarnation,
      processGeneration: rawBody.processGeneration,
      deviceServiceId: rawBody.deviceServiceId,
      epoch: rawBody.epoch,
      model: rawBody.model,
      inputDigest: rawBody.inputDigest,
      grantToken: rawBody.grantToken,
      request: validatedReq.request,
    },
  };
}

function inferProviderFromModel(
  model: string,
  fallback: CompanyBaseInferenceProvider | null,
): CompanyBaseInferenceProvider | null {
  const lower = model.toLowerCase();
  if (lower.includes("claude") || lower.startsWith("anthropic/")) {
    return "claude";
  }
  if (
    lower.includes("codex") ||
    lower.includes("gpt-") ||
    lower.startsWith("openai/") ||
    /^o[134](?:-|$)/u.test(lower)
  ) {
    return "codex";
  }
  return fallback;
}

function formatMessagesForStatelessPrompt(request: CompanyBaseStatelessRequest): {
  readonly systemInstructions: string | undefined;
  readonly promptText: string;
} {
  const systemParts: Array<string> = [];
  const conversationParts: Array<string> = [];
  for (const msg of request.messages) {
    if (msg.role === "system") {
      systemParts.push(msg.content);
    } else {
      conversationParts.push(`${msg.role}: ${msg.content}`);
    }
  }
  const systemInstructions = systemParts.length > 0 ? systemParts.join("\n\n") : undefined;
  const promptText =
    conversationParts.length > 0 ? conversationParts.join("\n\n") : (systemInstructions ?? "");
  return { systemInstructions, promptText };
}

function refusalResponse(
  code: CompanyBaseMacRefusalCode,
  extra?: Readonly<Record<string, unknown>>,
): CompanyBaseServiceResponse {
  return {
    status: COMPANY_BASE_MAC_REFUSAL_STATUS[code],
    body: { ok: false, error: code, ...extra },
  };
}

/**
 * Constructs an isolated Company Base Mac Environment Service backed by `CompanyBaseCredentialStore`
 * and `CompanyBaseInferenceRunner`.
 */
export function makeCompanyBaseInferenceService(
  options: CompanyBaseInferenceServiceOptions,
): CompanyBaseInferenceServiceShape {
  if (!isValidCompanyBaseUuid(options.deviceServiceId)) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: "deviceServiceId must be a canonical lowercase UUID.",
    });
  }
  assertNoSymlinkWithinBoundary(options.baseStateRoot, options.baseStateRoot);
  const baseStateRoot = canonicalizeCompanyPath(options.baseStateRoot);
  const personalIdentity = options.personalIdentity ?? {};
  const allowedEndpointSuffixes =
    options.allowedEndpointSuffixes ?? COMPANY_BASE_MAC_LIMITS.allowedEndpointSuffixes;
  const defaultEndpoint = options.defaultEndpoint;
  if (
    defaultEndpoint !== undefined &&
    !isAllowedCompanyBaseMacEndpoint(defaultEndpoint, allowedEndpointSuffixes)
  ) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: `defaultEndpoint "${defaultEndpoint}" failed canonical Company Base endpoint validation.`,
    });
  }
  assertPathDisjointFromPersonalRoots(baseStateRoot, personalIdentity.personalRoots);

  const nowMs = options.nowMs ?? defaultNowMs;
  const turnDeadlineMs = options.turnDeadlineMs ?? COMPANY_BASE_MAC_LIMITS.defaultTurnDeadlineMs;
  const audit = (event: Readonly<Record<string, unknown>>): void => {
    if (options.onAuditEvent) {
      options.onAuditEvent(
        sanitizeCompanyBaseLogObject(event) as Readonly<Record<string, unknown>>,
      );
    }
  };

  const credentialStore = new CompanyBaseCredentialStore({
    baseStateRoot,
    keyring: options.keyring,
    personalIdentity,
  });

  const activeDispatches = new Map<string, CompanyBaseDispatchPayload>();
  const pendingSignIns = new Map<string, Promise<void>>();

  const identityFilePath = (companyId: string): string =>
    NodePath.join(baseStateRoot, "company-base", encodeURIComponent(companyId), "identity.json");

  const readPersistedEnvironmentReadOnly = (
    companyId: string,
  ): PersistedCompanyBaseEnvironment | null => {
    const filePath = identityFilePath(companyId);
    try {
      if (!NodeFS.existsSync(filePath)) return null;
      assertNoSymlinkWithinBoundary(filePath, baseStateRoot);
      assertPathDisjointFromPersonalRoots(filePath, personalIdentity.personalRoots);
      assertDirectoryMode0700(baseStateRoot);
      assertDirectoryMode0700(NodePath.dirname(NodePath.dirname(filePath)));
      assertDirectoryMode0700(NodePath.dirname(filePath));
      const stat = NodeFS.lstatSync(filePath);
      if (!stat.isFile() || stat.nlink !== 1 || (stat.mode & 0o777) !== 0o600) return null;
      const raw = NodeFS.readFileSync(filePath, "utf8");
      const parsed: unknown = JSON.parse(raw);
      if (!isPlainObject(parsed)) return null;
      if (
        parsed.version !== 1 ||
        parsed.companyId !== companyId ||
        !isValidCompanyBaseUuid(parsed.environmentId) ||
        typeof parsed.environmentKeyPem !== "string" ||
        !isValidCompanyBaseHex64(parsed.environmentKeySha256) ||
        typeof parsed.privateKeyPem !== "string" ||
        typeof parsed.epoch !== "number" ||
        !Number.isSafeInteger(parsed.epoch) ||
        parsed.epoch < 1 ||
        parsed.deviceServiceId !== options.deviceServiceId ||
        (parsed.endpoint !== null &&
          (typeof parsed.endpoint !== "string" ||
            !isAllowedCompanyBaseMacEndpoint(parsed.endpoint, allowedEndpointSuffixes)))
      ) {
        return null;
      }
      const normalized = normalizeEd25519PublicPem(parsed.environmentKeyPem);
      const derived = NodeCrypto.createPublicKey(NodeCrypto.createPrivateKey(parsed.privateKeyPem))
        .export({ type: "spki", format: "pem" })
        .toString()
        .trim();
      if (
        derived !== normalized.normalizedPem ||
        !constantTimeStringEqual(normalized.sha256Hex, parsed.environmentKeySha256)
      ) {
        return null;
      }
      const record: PersistedCompanyBaseEnvironment = {
        version: 1,
        companyId,
        environmentId: parsed.environmentId,
        environmentKeyPem: normalized.normalizedPem,
        environmentKeySha256: normalized.sha256Hex,
        privateKeyPem: parsed.privateKeyPem,
        endpoint:
          typeof parsed.endpoint === "string" &&
          isAllowedCompanyBaseMacEndpoint(parsed.endpoint, allowedEndpointSuffixes)
            ? parsed.endpoint
            : null,
        deviceServiceId: isValidCompanyBaseUuid(parsed.deviceServiceId)
          ? parsed.deviceServiceId
          : null,
        epoch: parsed.epoch,
        activeProvider: isCompanyBaseInferenceProvider(parsed.activeProvider)
          ? parsed.activeProvider
          : null,
        brokerCredentialSha256: isValidCompanyBaseHex64(parsed.brokerCredentialSha256)
          ? parsed.brokerCredentialSha256
          : null,
        createdAtMs: typeof parsed.createdAtMs === "number" ? parsed.createdAtMs : 0,
        updatedAtMs: typeof parsed.updatedAtMs === "number" ? parsed.updatedAtMs : 0,
        lastRevokedAtMs: typeof parsed.lastRevokedAtMs === "number" ? parsed.lastRevokedAtMs : null,
        lastRevocationReason:
          typeof parsed.lastRevocationReason === "string" ? parsed.lastRevocationReason : null,
      };
      return record;
    } catch {
      return null;
    }
  };

  const persistEnvironment = (record: PersistedCompanyBaseEnvironment): void => {
    NodeFS.mkdirSync(baseStateRoot, { recursive: true, mode: 0o700 });
    ensurePrivateDir0700(NodePath.join(baseStateRoot, "company-base"), baseStateRoot);
    ensurePrivateDir0700(
      NodePath.join(baseStateRoot, "company-base", encodeURIComponent(record.companyId)),
      baseStateRoot,
    );
    const filePath = identityFilePath(record.companyId);
    writePrivateFile0600(filePath, `${JSON.stringify(record, null, 2)}\n`, baseStateRoot);
  };

  const defaultCheckAuthority: AuthorityCheckFn = (grant) => {
    const env = readPersistedEnvironmentReadOnly(grant.companyId);
    if (env === null || env.epoch < 1) {
      return {
        allowed: false,
        reason: "Company Base environment is inactive or unprovisioned.",
      } satisfies AuthorityCheckDecision;
    }
    if (env.epoch !== grant.epoch) {
      return {
        allowed: false,
        reason: `Company epoch ${env.epoch} does not match grant epoch ${grant.epoch}.`,
        revokedEpoch: env.epoch,
      } satisfies AuthorityCheckDecision;
    }
    return {
      allowed: true,
      activeEpoch: env.epoch,
    } satisfies AuthorityCheckDecision;
  };

  const combinedCheckAuthority: AuthorityCheckFn = async (grant, stage) => {
    const localDecision = await defaultCheckAuthority(grant, stage);
    if (!localDecision.allowed) return localDecision;
    const dispatch = activeDispatches.get(grant.turnId);
    const record = credentialStore.getSignInRecord(grant.companyId, grant.provider);
    if (
      !dispatch ||
      !options.checkAuthority ||
      !record ||
      record.revokedAtMs !== undefined ||
      record.expiresAtMs <= nowMs()
    ) {
      return { allowed: false, reason: "Company grant or sign-in unavailable." };
    }
    const decision = await options.checkAuthority(dispatch, stage);
    const epoch = decision.allowed ? decision.activeEpoch : decision.revokedEpoch;
    if (
      epoch !== undefined &&
      epoch > grant.epoch &&
      epoch > runner.getActiveEpoch(grant.companyId)
    ) {
      await revokeEpoch({ companyId: grant.companyId, newEpoch: epoch });
    }
    return decision;
  };

  const runner = new CompanyBaseInferenceRunner({
    baseStateRoot,
    deviceId: options.deviceServiceId,
    processGeneration: (turnId) => activeDispatches.get(turnId)?.processGeneration ?? -1,
    credentialStore,
    checkAuthority: combinedCheckAuthority,
    resolveCommand:
      options.resolveCommand ??
      (() => {
        throw new Error("isolated_executor_unavailable");
      }),
    hostEnv: options.hostEnv,
    personalRoots: personalIdentity.personalRoots,
    sigkillGraceMs: options.sigkillGraceMs,
    sigkillConfirmMs: options.sigkillConfirmMs,
    nowMs,
  });

  const evaluateSignInStatus = (
    env: PersistedCompanyBaseEnvironment,
    now: number,
  ): {
    readonly signedIn: boolean;
    readonly provider: CompanyBaseInferenceProvider | null;
    readonly failureCode: string | null;
  } => {
    const provider = env.activeProvider;
    if (provider === null || env.lastRevokedAtMs !== null) {
      return { signedIn: false, provider: null, failureCode: "missing_signin" };
    }
    const verdict = verifyCompanyBaseSignIn({
      signIn: credentialStore.getSignInRecord(env.companyId, provider),
      expectedCompanyId: env.companyId,
      expectedEpoch: env.epoch,
      expectedProvider: provider,
      nowMs: now,
      personalIdentity,
    });
    return verdict.ok
      ? { signedIn: true, provider, failureCode: null }
      : { signedIn: false, provider: null, failureCode: verdict.code };
  };

  const resolveEnvironment = (companyId: string): CompanyBaseResolvedEnvironment => {
    if (!isValidCompanyBaseUuid(companyId)) {
      return {
        companyId,
        environmentId: null,
        environmentKeyPem: null,
        environmentKeySha256: null,
        endpoint: null,
        epoch: 0,
        companySignedIn: false,
        provider: null,
        ready: false,
        reason: "invalid_company_id",
      };
    }
    const env = readPersistedEnvironmentReadOnly(companyId);
    if (env === null) {
      return {
        companyId,
        environmentId: null,
        environmentKeyPem: null,
        environmentKeySha256: null,
        endpoint: null,
        epoch: 0,
        companySignedIn: false,
        provider: null,
        ready: false,
        reason: "environment_not_provisioned",
      };
    }
    const endpoint = env.endpoint ?? defaultEndpoint ?? null;
    const signIn = evaluateSignInStatus(env, nowMs());
    let ready = false;
    let reason: string | null = null;
    if (!signIn.signedIn) {
      ready = false;
      reason = signIn.failureCode ?? "missing_signin";
    } else if (
      endpoint === null ||
      !isAllowedCompanyBaseMacEndpoint(endpoint, allowedEndpointSuffixes)
    ) {
      ready = false;
      reason = "endpoint_not_configured";
    } else {
      ready = true;
      reason = null;
    }

    const projection: CompanyBaseResolvedEnvironment = {
      companyId: env.companyId,
      environmentId: env.environmentId,
      environmentKeyPem: env.environmentKeyPem,
      environmentKeySha256: env.environmentKeySha256,
      endpoint,
      epoch: env.epoch,
      companySignedIn: signIn.signedIn,
      provider: signIn.provider,
      ready,
      reason,
    };
    assertCompanyBaseSecretFree(projection);
    return projection;
  };

  const provisionEnvironment = (
    input: CompanyBaseProvisionInput,
  ): {
    readonly environment: CompanyBaseResolvedEnvironment;
    readonly layout: CompanyBaseDirectoryLayout;
  } => {
    if (!isValidCompanyBaseUuid(input.companyId)) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "companyId must be a canonical lowercase UUID.",
      });
    }
    const existing = readPersistedEnvironmentReadOnly(input.companyId);
    if (
      existing === null &&
      NodeFS.lstatSync(identityFilePath(input.companyId), { throwIfNoEntry: false })
    ) {
      throw new BaseInferenceProfileError({
        code: "invalid_permissions",
        reason: "Refusing to overwrite an invalid Company Base identity.",
      });
    }
    const endpoint = input.endpoint ?? existing?.endpoint ?? defaultEndpoint ?? null;
    if (endpoint !== null && !isAllowedCompanyBaseMacEndpoint(endpoint, allowedEndpointSuffixes)) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: `Endpoint "${endpoint}" failed canonical Company Base endpoint validation.`,
      });
    }
    const targetEpoch =
      input.epoch !== undefined
        ? assertValidCompanyBaseEpoch(input.epoch, "epoch")
        : Math.max(1, existing?.epoch ?? 1);
    if (
      existing &&
      (targetEpoch < existing.epoch ||
        (targetEpoch === existing.epoch && existing.lastRevokedAtMs !== null) ||
        (targetEpoch > existing.epoch &&
          (existing.activeProvider !== null || existing.brokerCredentialSha256 !== null)) ||
        (existing.activeProvider !== null && existing.endpoint !== endpoint) ||
        (existing.brokerCredentialSha256 !== null &&
          input.brokerCredential !== undefined &&
          !constantTimeStringEqual(
            existing.brokerCredentialSha256,
            sha256Hex(input.brokerCredential),
          )))
    ) {
      throw new BaseInferenceProfileError({
        code: "epoch_mismatch",
        reason: "Revoke the previous binding and provision a fresh epoch before replacement.",
      });
    }
    if (
      input.brokerCredential !== undefined &&
      !BROKER_CREDENTIAL_RE.test(input.brokerCredential)
    ) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "brokerCredential must match canonical cbm_<43-base64url> format.",
      });
    }
    const deviceServiceId =
      input.deviceServiceId ?? existing?.deviceServiceId ?? options.deviceServiceId;
    if (deviceServiceId !== options.deviceServiceId) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "deviceServiceId must be a canonical lowercase UUID.",
      });
    }

    const layout = provisionCompanyBaseLayout({
      baseStateRoot,
      companyId: input.companyId,
      epoch: targetEpoch,
      personalRoots: personalIdentity.personalRoots,
    });

    const now = nowMs();
    const keyPair =
      existing !== null
        ? {
            environmentKeyPem: existing.environmentKeyPem,
            environmentKeySha256: existing.environmentKeySha256,
            privateKeyPem: existing.privateKeyPem,
          }
        : generateCompanyBaseEd25519KeyPair();

    const record: PersistedCompanyBaseEnvironment = {
      version: 1,
      companyId: input.companyId,
      environmentId: existing?.environmentId ?? NodeCrypto.randomUUID(),
      environmentKeyPem: keyPair.environmentKeyPem,
      environmentKeySha256: keyPair.environmentKeySha256,
      privateKeyPem: keyPair.privateKeyPem,
      endpoint,
      deviceServiceId,
      epoch: targetEpoch,
      activeProvider: existing?.activeProvider ?? null,
      brokerCredentialSha256:
        input.brokerCredential !== undefined
          ? sha256Hex(input.brokerCredential)
          : (existing?.brokerCredentialSha256 ?? null),
      createdAtMs: existing?.createdAtMs ?? now,
      updatedAtMs: now,
      lastRevokedAtMs: null,
      lastRevocationReason: null,
    };

    persistEnvironment(record);
    runner.setActiveEpoch(input.companyId, targetEpoch);
    audit({
      event: "company_base_environment_provisioned",
      companyId: input.companyId,
      environmentId: record.environmentId,
      epoch: record.epoch,
      endpoint: record.endpoint,
    });

    return {
      environment: resolveEnvironment(input.companyId),
      layout,
    };
  };

  const registerCompanySignIn = async (
    input: CompanyBaseSignInInput,
  ): Promise<{
    readonly environment: CompanyBaseResolvedEnvironment;
    readonly record: CompanyBaseSignInRecord;
    readonly layout: CompanyBaseDirectoryLayout;
  }> => {
    if (!isValidCompanyBaseUuid(input.companyId)) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "companyId must be a canonical lowercase UUID.",
      });
    }
    if (!isCompanyBaseInferenceProvider(input.provider)) {
      throw new BaseInferenceProfileError({
        code: "provider_mismatch",
        reason: `Unsupported provider "${String(input.provider)}".`,
      });
    }

    const existing = readPersistedEnvironmentReadOnly(input.companyId);
    const targetEpoch =
      input.epoch !== undefined
        ? assertValidCompanyBaseEpoch(input.epoch, "epoch")
        : Math.max(1, existing?.epoch ?? 1);

    // HOME overrides cannot isolate a same-user CLI from the login keychain or Personal Work.
    if (!options.resolveCommand || !options.checkAuthority)
      throw new Error("isolated_runtime_unavailable");
    if (
      pendingSignIns.has(input.companyId) ||
      (existing?.activeProvider &&
        credentialStore.getSignInRecord(input.companyId, existing.activeProvider)?.epoch ===
          existing.epoch)
    ) {
      throw new BaseInferenceProfileError({
        code: "epoch_mismatch",
        reason: "Revoke the active sign-in before replacing it.",
      });
    }
    if (
      input.brokerCredential !== undefined &&
      (!BROKER_CREDENTIAL_RE.test(input.brokerCredential) ||
        (existing?.brokerCredentialSha256 &&
          existing.brokerCredentialSha256 !== sha256Hex(input.brokerCredential)))
    ) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "Invalid company binding.",
      });
    }
    const provisioned = provisionEnvironment({
      companyId: input.companyId,
      epoch: targetEpoch,
      ...(input.endpoint !== undefined ? { endpoint: input.endpoint } : {}),
      ...(input.deviceServiceId !== undefined ? { deviceServiceId: input.deviceServiceId } : {}),
    });

    const now = nowMs();
    const signedInAtMs = input.signedInAtMs ?? now;
    const verifiedAtMs = input.verifiedAtMs ?? now;

    const pending = Promise.withResolvers<void>();
    pendingSignIns.set(input.companyId, pending.promise);
    try {
      const stored = await credentialStore.storeVerifiedCompanySignIn({
        companyId: input.companyId,
        epoch: targetEpoch,
        provider: input.provider,
        accountId: input.accountId,
        rawCredentialPayload: input.rawCredentialPayload,
        signedInAtMs,
        verifiedAtMs,
        expiresAtMs: input.expiresAtMs,
        nowMs: now,
      });

      const current = readPersistedEnvironmentReadOnly(input.companyId);
      if (!current || current.epoch !== targetEpoch || current.lastRevokedAtMs !== null) {
        throw new BaseInferenceProfileError({
          code: "epoch_mismatch",
          reason: "Sign-in superseded.",
        });
      }
      persistEnvironment({
        ...current,
        brokerCredentialSha256: input.brokerCredential
          ? sha256Hex(input.brokerCredential)
          : current.brokerCredentialSha256,
        activeProvider: input.provider,
        updatedAtMs: now,
      });

      audit({
        event: "company_base_signin_registered",
        companyId: input.companyId,
        environmentId: provisioned.environment.environmentId,
        provider: input.provider,
        epoch: targetEpoch,
      });

      return {
        environment: resolveEnvironment(input.companyId),
        record: stored.record,
        layout: stored.layout,
      };
    } finally {
      pendingSignIns.delete(input.companyId);
      pending.resolve();
    }
  };

  const countersignDigest: CompanyBaseInferenceServiceShape["countersignDigest"] = (
    companyId,
    digestSha256Hex,
  ) => {
    if (!isValidCompanyBaseUuid(companyId) || !isValidCompanyBaseHex64(digestSha256Hex)) {
      return {
        ok: false,
        status: 400,
        error: "invalid",
        reason: "companyId must be a UUID and digestSha256 must be 64 lowercase hex characters.",
      };
    }
    const env = readPersistedEnvironmentReadOnly(companyId);
    if (env === null) {
      return {
        ok: false,
        status: 409,
        error: "base_mac_inactive",
        reason: "Company Base environment is not provisioned.",
      };
    }
    const resolved = resolveEnvironment(companyId);
    if (!resolved.companySignedIn) {
      return {
        ok: false,
        status: 409,
        error: resolved.reason === "expired_signin" ? "base_mac_expired" : "base_mac_inactive",
        reason: `Company Base sign-in not ready: ${resolved.reason ?? "missing_signin"}`,
      };
    }
    try {
      const privateKey = NodeCrypto.createPrivateKey(env.privateKeyPem);
      const digest = Buffer.from(digestSha256Hex, "hex");
      const signature = NodeCrypto.sign(null, digest, privateKey).toString("base64url");
      return {
        ok: true,
        environmentId: env.environmentId,
        environmentKeyPem: env.environmentKeyPem,
        environmentKeySha256: env.environmentKeySha256,
        signature,
      };
    } catch {
      return {
        ok: false,
        status: 503,
        error: "unavailable",
        reason: "Failed to countersign digest with isolated environment key.",
      };
    }
  };

  const verifyCompanyBrokerCredential = (companyId: string, credential: string): boolean => {
    if (!isValidCompanyBaseUuid(companyId) || !BROKER_CREDENTIAL_RE.test(credential)) {
      return false;
    }
    const env = readPersistedEnvironmentReadOnly(companyId);
    if (
      env === null ||
      env.brokerCredentialSha256 === null ||
      env.lastRevokedAtMs !== null ||
      env.epoch < 1 ||
      runner.getActiveEpoch(companyId) > env.epoch
    ) {
      return false;
    }
    const candidateHash = sha256Hex(credential);
    return constantTimeStringEqual(candidateHash, env.brokerCredentialSha256);
  };

  const probeStatus = (companyId: string): CompanyBaseServiceResponse => {
    if (!isValidCompanyBaseUuid(companyId)) {
      return refusalResponse("invalid");
    }
    const environment = resolveEnvironment(companyId);
    const body = {
      ok: true as const,
      contract: COMPANY_BASE_MAC_CONTRACT,
      ...environment,
      inFlightTurns: [...activeDispatches.values()].filter((req) => req.companyId === companyId)
        .length,
    };
    assertCompanyBaseSecretFree(body);
    return { status: 200, body };
  };

  const dispatchInference: CompanyBaseInferenceServiceShape["dispatchInference"] = async (
    rawBody,
    dispatchOptions,
  ) => {
    const validated = validateCompanyBaseDispatchPayload(rawBody);
    if (!validated.ok) {
      return refusalResponse(validated.error, { dispatched: false });
    }
    const req = validated.payload;

    // 1. Grant replay protection (constant-time SHA-256 digest only — never store plaintext token).
    const grantDigest = sha256Hex(req.grantToken);

    // 2. Definite pre-dispatch environment, epoch, device, and company sign-in checks.
    const env = readPersistedEnvironmentReadOnly(req.companyId);
    if (env === null || env.epoch < 1) {
      return refusalResponse("base_mac_inactive", { dispatched: false });
    }
    if (req.epoch !== env.epoch) {
      return refusalResponse("epoch_revoked", { dispatched: false });
    }
    if (env.deviceServiceId !== null && env.deviceServiceId !== req.deviceServiceId) {
      return refusalResponse("grant_scope_mismatch", { dispatched: false });
    }
    if (req.deviceServiceId !== options.deviceServiceId) {
      return refusalResponse("grant_scope_mismatch", { dispatched: false });
    }

    const signInStatus = evaluateSignInStatus(env, nowMs());
    if (!signInStatus.signedIn) {
      const refusalCode: CompanyBaseMacRefusalCode =
        signInStatus.failureCode === "expired_signin"
          ? "base_mac_expired"
          : signInStatus.failureCode === "revoked_signin" ||
              signInStatus.failureCode === "epoch_mismatch"
            ? "epoch_revoked"
            : "base_mac_inactive";
      return refusalResponse(refusalCode, { dispatched: false });
    }

    const provider = inferProviderFromModel(req.model, signInStatus.provider);
    if (provider === null || provider !== signInStatus.provider) {
      return refusalResponse("base_mac_inactive", { dispatched: false });
    }
    const providerSignIn = verifyCompanyBaseSignIn({
      signIn: credentialStore.getSignInRecord(req.companyId, provider),
      expectedCompanyId: req.companyId,
      expectedEpoch: req.epoch,
      expectedProvider: provider,
      nowMs: nowMs(),
      personalIdentity,
    });
    if (!providerSignIn.ok) {
      const refusalCode: CompanyBaseMacRefusalCode =
        providerSignIn.code === "expired_signin"
          ? "base_mac_expired"
          : providerSignIn.code === "revoked_signin" || providerSignIn.code === "epoch_mismatch"
            ? "epoch_revoked"
            : "base_mac_inactive";
      return refusalResponse(refusalCode, { dispatched: false });
    }

    // Consume grant digest before entering runner to prevent concurrent replay races.
    try {
      const grants = NodePath.join(baseStateRoot, "redeemed");
      ensurePrivateDir0700(grants, baseStateRoot);
      NodeFS.writeFileSync(NodePath.join(grants, grantDigest), "", {
        flag: "wx",
        mode: 0o600,
        flush: true,
      });
    } catch (error) {
      return refusalResponse(
        (error as NodeJS.ErrnoException).code === "EEXIST"
          ? "grant_replayed"
          : "authority_unavailable",
        { dispatched: false },
      );
    }
    runner.setActiveEpoch(req.companyId, env.epoch);

    const { systemInstructions, promptText } = formatMessagesForStatelessPrompt(req.request);
    const runnerInputDigest = computeBaseInferenceInputDigest({
      promptText,
      ...(systemInstructions !== undefined ? { systemInstructions } : {}),
    });
    const derivedTurnId = `turn_${grantDigest.slice(0, 32)}`;
    const maxOutputBytes =
      req.request.maxTokens !== undefined
        ? Math.min(req.request.maxTokens * 16, 2 * 1024 * 1024)
        : undefined;

    activeDispatches.set(derivedTurnId, req);
    const result = await runner
      .executeTurn(
        {
          grant: {
            companyId: req.companyId,
            botId: req.agentId,
            roomIncarnation: req.roomIncarnation,
            processGeneration: req.processGeneration,
            deviceId: req.deviceServiceId,
            epoch: req.epoch,
            provider,
            model: req.model,
            inputDigest: runnerInputDigest,
            turnId: derivedTurnId,
            deadlineMs: Math.min(nowMs() + turnDeadlineMs, providerSignIn.record.expiresAtMs),
          },
          promptText,
          ...(systemInstructions !== undefined ? { systemInstructions } : {}),
          ...(maxOutputBytes !== undefined ? { maxOutputBytes } : {}),
        },
        {
          ...(dispatchOptions?.onChunk ? { onChunk: dispatchOptions.onChunk } : {}),
          ...(dispatchOptions?.onChildSpawned
            ? { onChildSpawned: dispatchOptions.onChildSpawned }
            : {}),
          ...(dispatchOptions?.beforeFinalAccept
            ? { beforeFinalAccept: () => dispatchOptions.beforeFinalAccept!() }
            : {}),
        },
      )
      .finally(() => activeDispatches.delete(derivedTurnId));

    if (!result.ok) {
      const preDispatch = result.stage === "validation" || result.stage === "pre_dispatch";
      audit({
        event: "company_base_dispatch_failed",
        companyId: req.companyId,
        epoch: req.epoch,
        stage: result.stage,
        dispatched: !preDispatch,
        code: result.code,
      });

      if (preDispatch) {
        if (result.code === "epoch_revoked" || result.code === "stale_epoch") {
          return refusalResponse("epoch_revoked", { dispatched: false });
        }
        if (result.code === "expired_grant") {
          return refusalResponse("grant_expired", { dispatched: false });
        }
        if (result.code === "replayed_turn_id") {
          return refusalResponse("grant_replayed", { dispatched: false });
        }
        if (result.code === "authority_denied") {
          return refusalResponse("grant_revoked", { dispatched: false });
        }
        if (result.code === "binding_mismatch") {
          return refusalResponse("grant_scope_mismatch", { dispatched: false });
        }
        if (result.code === "profile_error") {
          return refusalResponse(
            result.reason.includes("expired_signin") ? "base_mac_expired" : "base_mac_inactive",
            { dispatched: false },
          );
        }
        return refusalResponse("authority_unavailable", { dispatched: false });
      }

      // Ambiguous post-dispatch interruption/failure: NEVER mark `dispatched: false` so
      // Bridge/Gateway never retries on another payer.
      if (result.code === "epoch_revoked") {
        return refusalResponse("epoch_revoked", { dispatched: true });
      }
      if (result.code === "authority_denied") {
        return refusalResponse("grant_revoked", { dispatched: true });
      }
      return refusalResponse("authority_unavailable", { dispatched: true });
    }

    if (
      !result.turnRootCleaned ||
      readPersistedEnvironmentReadOnly(req.companyId)?.epoch !== req.epoch
    ) {
      return refusalResponse("authority_unavailable", { dispatched: true });
    }
    const receipt = {
      ok: true as const,
      companyId: req.companyId,
      agentId: req.agentId,
      roomIncarnation: req.roomIncarnation,
      processGeneration: req.processGeneration,
      deviceServiceId: req.deviceServiceId,
      epoch: req.epoch,
      route: "company_base_mac" as const,
      model: req.model,
      inputDigest: req.inputDigest,
      outputText: result.outputText,
    };

    const companySecrets = [req.grantToken];
    try {
      assertCompanyBaseSecretFree(receipt, companySecrets);
    } catch {
      audit({
        event: "company_base_receipt_secret_blocked",
        companyId: req.companyId,
        epoch: req.epoch,
      });
      return refusalResponse("authority_unavailable", { dispatched: true });
    }

    audit({
      event: "company_base_dispatch_succeeded",
      companyId: req.companyId,
      epoch: req.epoch,
      model: req.model,
      provider,
      turnRootCleaned: result.turnRootCleaned,
    });

    return { status: 200, body: receipt };
  };

  const revokeEpoch: CompanyBaseInferenceServiceShape["revokeEpoch"] = async ({
    companyId,
    newEpoch,
    reason = "epoch_revoked",
  }) => {
    if (!isValidCompanyBaseUuid(companyId)) {
      throw new BaseInferenceProfileError({
        code: "invalid_identifier",
        reason: "companyId must be a canonical lowercase UUID.",
      });
    }
    const existing = readPersistedEnvironmentReadOnly(companyId);
    if (existing && newEpoch < existing.epoch) {
      throw new BaseInferenceProfileError({ code: "epoch_mismatch", reason: "Stale revocation." });
    }
    if (existing && runner.getActiveEpoch(companyId) < existing.epoch)
      runner.setActiveEpoch(companyId, existing.epoch);
    const effectiveEpoch = assertValidCompanyBaseEpoch(
      existing && newEpoch === existing.epoch && existing.lastRevokedAtMs === null
        ? newEpoch + 1
        : newEpoch,
      "newEpoch",
    );
    const safeReason = [
      "manual_clear",
      "replaced",
      "custodian_role_lost",
      "custodian_departed",
      "custodian_deleted",
      "company_retired",
      "device_revoked",
      "device_rotated",
      "device_reassigned",
      "expired",
      "sign_out",
    ].includes(reason)
      ? reason
      : "epoch_revoked";
    const now = nowMs();
    // Fence immediately. Never let an old cancellation completion erase a subsequent binding.
    const cancellation = runner.revokeEpoch(
      companyId,
      effectiveEpoch,
      safeReason,
      existing?.activeProvider ?? null,
    );
    const pending = pendingSignIns.get(companyId);
    let receipt: EpochRevocationReceipt;
    try {
      if (existing !== null) {
        persistEnvironment({
          ...existing,
          epoch: effectiveEpoch,
          activeProvider: null,
          brokerCredentialSha256: null,
          updatedAtMs: now,
          lastRevokedAtMs: now,
          lastRevocationReason: safeReason,
        });
      }
    } finally {
      [receipt] = await Promise.all([cancellation, pending]);
    }
    const clearedPins = existing !== null;
    const environment = resolveEnvironment(companyId);
    audit({
      event: "company_base_epoch_revoked",
      companyId,
      previousEpoch: receipt.previousEpoch,
      newEpoch: receipt.newEpoch,
      clearedPins,
      cancelledTurnCount: receipt.cancelledTurns.length,
      allAcknowledged: receipt.allAcknowledged,
    });

    return {
      receipt,
      clearedPins,
      environment,
    };
  };

  return {
    resolveEnvironment,
    probeStatus,
    provisionEnvironment,
    countersignDigest,
    registerCompanySignIn,
    verifyCompanyBrokerCredential,
    verifyPersonalCredentialIsolation: (input) =>
      credentialStore.verifyPersonalCredentialIsolation(input),
    dispatchInference,
    revokeEpoch,
    cancelTurn: (turnId, reason) => runner.cancelTurn(turnId, reason),
    getInFlightTurnIds: () => runner.getInFlightTurnIds(),
  };
}

export function isBaseInferenceServiceProfileError(
  error: unknown,
): error is BaseInferenceProfileError {
  return isBaseInferenceProfileError(error);
}
