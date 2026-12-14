/**
 * Frozen `atum.company-work/1` protocol helpers for the Company Door (`/atum/company/v1/*`).
 * Pinned `spec/company-work/v1/PINNED-SHA256`: `ea76cb7fee5e2e4ba2ffccdc61c5922f15fee125c747ab65e9235985fb525ffc` (`allowOnce: false`).
 */
// @effect-diagnostics-next-line nodeBuiltinImport:off -- Cryptographic hashing, HMAC cursors, Ed25519 & P-256 verification.
import * as NodeCrypto from "node:crypto";

export const COMPANY_WORK_CONTRACT = "atum.company-work/1" as const;
export const COMPANY_WORK_CONTRACT_HEADER = "x-atum-company-work-contract" as const;
export const COMPANY_WORK_CONTRACT_HEADER_VALUE = "1" as const;
export const COMPANY_WORK_AUTH_SCHEME = "AtumCompanyWork" as const;
export const COMPANY_WORK_ASSERTION_TYP = "atum-company-work+jwt" as const;
export const COMPANY_WORK_DOOR_PREFIX = "/atum/company/v1" as const;
export const COMPANY_WORK_SIGNED_DOMAIN_PREFIX = "atum.company-work.v1" as const;

export const COMPANY_WORK_G_ACP_DECISION = Object.freeze({
  verdict: "HOLD_ALLOW_ONCE" as const,
  allowOnce: false as const,
  answer: false as const,
  enabledActionKinds: ["Reply", "Deny", "Stop"] as const,
  reservedActionKinds: ["AllowOnce", "Answer"] as const,
  refusalCode: "kind_not_enabled" as const,
  refusalStatus: 403 as const,
});

export const COMPANY_WORK_SIGNED_DOMAINS = [
  "MintRequest",
  "DesignateRequest",
  "HostStatement",
  "HostOp",
  "CleanupClaim",
  "CleanupReceipt",
  "Reply",
  "Deny",
  "Stop",
  "AllowOnce",
  "Answer",
] as const;
export type CompanyWorkSignedDomain = (typeof COMPANY_WORK_SIGNED_DOMAINS)[number];

export const COMPANY_WORK_ENABLED_ACTION_KINDS = ["Reply", "Deny", "Stop"] as const;
export type CompanyWorkEnabledActionKind = (typeof COMPANY_WORK_ENABLED_ACTION_KINDS)[number];

export const COMPANY_WORK_RESERVED_ACTION_KINDS = ["AllowOnce", "Answer"] as const;
export type CompanyWorkReservedActionKind = (typeof COMPANY_WORK_RESERVED_ACTION_KINDS)[number];

export type CompanyWorkActionKind = CompanyWorkEnabledActionKind | CompanyWorkReservedActionKind;

export type CompanyWorkRole = "owner" | "admin" | "member";
export type CompanyWorkAuthority = "read" | "reply" | "approve";
export type CompanyWorkClientKind = "desktop" | "ios";

export const COMPANY_WORK_DOOR_REFUSAL_STATUS = Object.freeze({
  authority_changed: 403,
  authority_unavailable: 503,
  not_available: 404,
  cursor_stale: 409,
  view_changed: 409,
  visibility_unavailable: 503,
  run_changed: 409,
  already_resolved: 409,
  queue_full: 429,
  bad_signature: 400,
  idempotency_conflict: 409,
  body_too_large: 413,
  contract_unsupported: 426,
  diff_forbidden: 403,
  kind_not_enabled: 403,
  unavailable: 503,
} as const);

export type CompanyWorkDoorRefusalCode = keyof typeof COMPANY_WORK_DOOR_REFUSAL_STATUS;

export const COMPANY_WORK_LIMITS = Object.freeze({
  assertionLifetimeMaxSeconds: 60,
  readClockSkewPastExpSeconds: 0,
  readIatFutureSkewMaxSeconds: 30,
  ticketLifetimeSeconds: 120,
  hostSyncFreshnessMaxSeconds: 90,
  scopePollMaxWaitSeconds: 25,
  replyTextMaxUtf8Bytes: 16_384,
  diffMaxBytes: 1_048_576,
  diffMaxFiles: 512,
  maxRequestBodyBytes: 64 * 1024,
  maxResponseBodyBytes: 2 * 1024 * 1024,
  queueMaxPerThread: 8,
  queueMaxPerActor: 3,
  listPageSize: 30,
  detailMaxItems: 200,
  eventsWaitMaxSeconds: 25,
  eventsReplayMaxEvents: 128,
  eventsMaxReplayBytes: 512 * 1024,
  connectorTimeoutMs: 5_000,
  admissionCacheTtlMs: 1_000,
} as const);

export const COMPANY_WORK_UUID_RE =
  /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const COMPANY_WORK_SHA256_HEX_RE = /^[0-9a-f]{64}$/u;
export const COMPANY_WORK_MEMBER_REF_RE = /^[A-Za-z0-9_-]{43}$/u;
export const COMPANY_WORK_KEY_ID_RE = /^[A-Za-z0-9_-]{43}$/u;
export const COMPANY_WORK_P256_SIG_RE = /^[A-Za-z0-9_-]{85}[AQgw]$/u;
export const COMPANY_WORK_OPAQUE_ID_RE = /^[A-Za-z0-9:._-]{1,256}$/u;
export const COMPANY_WORK_VIEW_TOKEN_RE = /^[A-Za-z0-9._:-]{1,256}$/u;
export const COMPANY_WORK_PEM_PUBLIC_KEY_RE =
  /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/u;
export const COMPANY_WORK_JWT_COMPACT_RE =
  /^[A-Za-z0-9_-]{10,4096}\.[A-Za-z0-9_-]{10,8192}\.[A-Za-z0-9_-]{85}[AQgw]$/u;
const BASE64URL_RE = /^[A-Za-z0-9_-]+$/u;
const ASCII_PRINTABLE_RE = /^[\x20-\x7e]+$/u;

export function isCompanyUuid(value: unknown): value is string {
  return typeof value === "string" && COMPANY_WORK_UUID_RE.test(value);
}

export function isCompanySha256Hex(value: unknown): value is string {
  return typeof value === "string" && COMPANY_WORK_SHA256_HEX_RE.test(value);
}

export function isCompanyOpaqueId(value: unknown): value is string {
  return typeof value === "string" && COMPANY_WORK_OPAQUE_ID_RE.test(value);
}

export function isCompanyMemberRef(value: unknown): value is string {
  return typeof value === "string" && COMPANY_WORK_MEMBER_REF_RE.test(value);
}

export function isCompanyRole(value: unknown): value is CompanyWorkRole {
  return value === "owner" || value === "admin" || value === "member";
}

export function isCompanyAuthority(value: unknown): value is CompanyWorkAuthority {
  return value === "read" || value === "reply" || value === "approve";
}

export function isCompanyClientKind(value: unknown): value is CompanyWorkClientKind {
  return value === "desktop" || value === "ios";
}

export function isPlainObject(value: unknown): value is Record<string, unknown> {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const proto = Object.getPrototypeOf(value);
  return proto === Object.prototype || proto === null;
}

function isSafeNonNegativeInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function isSafePositiveInt(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1;
}

export function companySha256Bytes(input: Uint8Array | string): Buffer {
  return NodeCrypto.createHash("sha256").update(input).digest();
}

export function companySha256Hex(input: Uint8Array | string): string {
  return companySha256Bytes(input).toString("hex");
}

export function decodeStrictBase64Url(value: string): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || !BASE64URL_RE.test(value)) {
    return null;
  }
  const rem = value.length % 4;
  if (rem === 1) return null;
  const decoded = Buffer.from(value, "base64url");
  if (decoded.toString("base64url") !== value) {
    return null;
  }
  return decoded;
}

export function companyKeyIdFromSpkiDer(spkiDer: Uint8Array): string {
  return companySha256Bytes(spkiDer).toString("base64url");
}

function assertUnicodeScalars(value: string): void {
  for (let i = 0; i < value.length; i += 1) {
    const code = value.charCodeAt(i);
    if (code >= 0xd800 && code <= 0xdbff) {
      const next = value.charCodeAt(i + 1);
      if (!(next >= 0xdc00 && next <= 0xdfff)) {
        throw new TypeError("lone high surrogate in string");
      }
      i += 1;
    } else if (code >= 0xdc00 && code <= 0xdfff) {
      throw new TypeError("lone low surrogate in string");
    }
  }
}

function assertAsciiOnlyValue(value: unknown, path = "$"): void {
  if (value === null || typeof value === "boolean") return;
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError(`${path}: safe integer required`);
    }
    return;
  }
  if (typeof value === "string") {
    if (value.length > 0 && !ASCII_PRINTABLE_RE.test(value)) {
      throw new TypeError(`${path}: canonical bytes allow ASCII only`);
    }
    return;
  }
  if (Array.isArray(value)) {
    for (let i = 0; i < value.length; i += 1) {
      assertAsciiOnlyValue(value[i], `${path}[${i}]`);
    }
    return;
  }
  if (isPlainObject(value)) {
    for (const [k, v] of Object.entries(value)) {
      if (!ASCII_PRINTABLE_RE.test(k)) {
        throw new TypeError(`${path}.${k}: non-ASCII key`);
      }
      assertAsciiOnlyValue(v, `${path}.${k}`);
    }
    return;
  }
  throw new TypeError(`${path}: unsupported type`);
}

/**
 * Deterministic fixed-key-order (lexicographical ASCII) compact JSON with zero whitespace.
 * Byte-identical to `spec/company-work/v1` and Desktop `companyWorkCanonicalJson`.
 */
export function companyWorkCanonicalJson(value: unknown): string {
  if (value === null || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError("companyWorkCanonicalJson permits safe integers only");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    assertUnicodeScalars(value);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => companyWorkCanonicalJson(item)).join(",")}]`;
  }
  if (isPlainObject(value)) {
    const keys = Object.keys(value).toSorted();
    for (const key of keys) {
      assertUnicodeScalars(key);
    }
    return `{${keys.map((key) => `${JSON.stringify(key)}:${companyWorkCanonicalJson(value[key])}`).join(",")}}`;
  }
  throw new TypeError("unsupported value in companyWorkCanonicalJson");
}

/**
 * Exact domain-separated signed bytes for every `atum.company-work/1` domain:
 * `"atum.company-work.v1\0<Domain>\0"` + `companyWorkCanonicalJson(payload)`.
 */
export function companyWorkSignedUtf8(domain: CompanyWorkSignedDomain, payload: unknown): string {
  return `${COMPANY_WORK_SIGNED_DOMAIN_PREFIX}\u0000${domain}\u0000${companyWorkCanonicalJson(payload)}`;
}

export function companyWorkSignedBytes(domain: CompanyWorkSignedDomain, payload: unknown): Buffer {
  return Buffer.from(companyWorkSignedUtf8(domain, payload), "utf8");
}

/** Normalize an Ed25519 SPKI public key PEM to strict canonical form. Throws if invalid. */
export function normalizeCompanyEnvironmentKeyPem(pem: string): string {
  if (typeof pem !== "string") {
    throw new TypeError("invalid_environment_key_pem");
  }
  const cleaned = pem.replace(/\r\n/gu, "\n").trim();
  if (cleaned.length === 0) {
    throw new TypeError("invalid_environment_key_pem");
  }
  const key = NodeCrypto.createPublicKey(cleaned);
  if (key.asymmetricKeyType !== "ed25519") {
    throw new TypeError("environment_key_not_ed25519");
  }
  const normalized = key
    .export({ type: "spki", format: "pem" })
    .toString()
    .replace(/\r\n/gu, "\n")
    .trim();
  if (
    !COMPANY_WORK_PEM_PUBLIC_KEY_RE.test(normalized) ||
    normalized.length < 64 ||
    normalized.length > 4096
  ) {
    throw new TypeError("invalid_environment_key_pem");
  }
  return normalized;
}

/**
 * Verify a HostStatement `environmentSig`: raw Ed25519 signature over the 32-byte
 * `SHA-256(signedBytes)` digest using the environment's SPKI PEM. Never throws.
 */
export function verifyCompanyEnvironmentSignature(
  environmentKeyPem: string,
  digest32: Uint8Array,
  environmentSigB64u: string,
): boolean {
  if (digest32.byteLength !== 32) return false;
  const sig = decodeStrictBase64Url(environmentSigB64u);
  if (sig === null || sig.length !== 64) return false;
  try {
    const normalized = normalizeCompanyEnvironmentKeyPem(environmentKeyPem);
    const key = NodeCrypto.createPublicKey(normalized);
    return NodeCrypto.verify(null, digest32, key, sig);
  } catch {
    return false;
  }
}

export interface CompanyWorkEcP256Jwk {
  readonly kty: "EC";
  readonly crv: "P-256";
  readonly x: string;
  readonly y: string;
}

// DER SubjectPublicKeyInfo prefix for id-ecPublicKey / prime256v1, uncompressed point.
const P256_SPKI_PREFIX = Buffer.from("MFkwEwYHKoZIzj0CAQYIKoZIzj0DAQcDQgAE", "base64url");

export function companyWorkP256JwkToSpkiDer(jwk: CompanyWorkEcP256Jwk): Buffer | null {
  if (
    jwk.kty !== "EC" ||
    jwk.crv !== "P-256" ||
    typeof jwk.x !== "string" ||
    typeof jwk.y !== "string" ||
    jwk.x.length !== 43 ||
    jwk.y.length !== 43
  ) {
    return null;
  }
  const x = decodeStrictBase64Url(jwk.x);
  const y = decodeStrictBase64Url(jwk.y);
  if (x === null || y === null || x.length !== 32 || y.length !== 32) {
    return null;
  }
  return Buffer.concat([P256_SPKI_PREFIX, x, y]);
}

export function companyWorkTicketKeyMatches(cnf: {
  readonly jwk: CompanyWorkEcP256Jwk;
  readonly jkt: string;
}): boolean {
  const der = companyWorkP256JwkToSpkiDer(cnf.jwk);
  return der !== null && companyKeyIdFromSpkiDer(der) === cnf.jkt;
}

/** Verify an ES256 (P-256, SHA-256) IEEE P1363 signature (64 bytes raw / 86 base64url chars). Never throws. */
export function verifyCompanyDeviceSignatureFromSpkiDer(
  spkiDer: Uint8Array,
  signedBytes: Uint8Array,
  signatureB64u: string,
): boolean {
  if (typeof signatureB64u !== "string" || !COMPANY_WORK_P256_SIG_RE.test(signatureB64u)) {
    return false;
  }
  const sig = decodeStrictBase64Url(signatureB64u);
  if (sig === null || sig.length !== 64) return false;
  try {
    const key = NodeCrypto.createPublicKey({
      key: Buffer.from(spkiDer),
      format: "der",
      type: "spki",
    });
    if (key.asymmetricKeyType !== "ec" || key.asymmetricKeyDetails?.namedCurve !== "prime256v1") {
      return false;
    }
    return NodeCrypto.verify("sha256", signedBytes, { key, dsaEncoding: "ieee-p1363" }, sig);
  } catch {
    return false;
  }
}

export function verifyCompanyJwkSignature(
  jwk: CompanyWorkEcP256Jwk,
  signedBytes: Uint8Array,
  signatureB64u: string,
): boolean {
  const der = companyWorkP256JwkToSpkiDer(jwk);
  if (der === null) return false;
  return verifyCompanyDeviceSignatureFromSpkiDer(der, signedBytes, signatureB64u);
}

// Strict action payload validators (§6.2).

export interface CompanyWorkDesignationRef {
  readonly id: string;
  readonly epoch: number;
  readonly agen: number;
}

export interface CompanyWorkHostRef {
  readonly id: string;
  readonly epoch: number;
  readonly link: number;
}

export interface CompanyWorkActionClient {
  readonly id: string;
  readonly epoch: number;
  readonly keyPurpose: "identity" | "approval";
  readonly jkt: string;
}

export interface CompanyWorkActionCommon {
  readonly actionId: string;
  readonly company: string;
  readonly designation: CompanyWorkDesignationRef;
  readonly host: CompanyWorkHostRef;
  readonly env: string;
  readonly cgen: number;
  readonly inc: number;
  readonly client: CompanyWorkActionClient;
  readonly thread: string;
  readonly iat: number;
  readonly exp: number;
}

export interface CompanyWorkReplyAction extends CompanyWorkActionCommon {
  readonly client: CompanyWorkActionClient & { readonly keyPurpose: "identity" };
  readonly messageId: string;
  readonly textSha256: string;
}

export interface CompanyWorkDenyAction extends CompanyWorkActionCommon {
  readonly client: CompanyWorkActionClient & { readonly keyPurpose: "identity" };
  readonly request: string;
  readonly evidenceSha256: string | null;
  readonly cause: "user" | "prompt_cancelled" | null;
}

export interface CompanyWorkStopAction extends CompanyWorkActionCommon {
  readonly client: CompanyWorkActionClient & { readonly keyPurpose: "identity" };
  readonly run: string;
}

export interface CompanyWorkReservedAllowOnceAction extends CompanyWorkActionCommon {
  readonly client: CompanyWorkActionClient & { readonly keyPurpose: "approval" };
  readonly request: string;
  readonly evidenceSha256: string;
  readonly cause: "user" | null;
}

export interface CompanyWorkReservedAnswerAction extends CompanyWorkActionCommon {
  readonly client: CompanyWorkActionClient & { readonly keyPurpose: "identity" };
  readonly request: string;
  readonly answersSha256: string;
}

function hasExactKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  if (keys.length !== allowed.size) return false;
  return keys.every((k) => allowed.has(k));
}

function parseDesignationRef(value: unknown): CompanyWorkDesignationRef | null {
  if (!isPlainObject(value) || !hasExactKeys(value, new Set(["id", "epoch", "agen"]))) return null;
  if (
    !isCompanyUuid(value.id) ||
    !isSafePositiveInt(value.epoch) ||
    !isSafeNonNegativeInt(value.agen)
  ) {
    return null;
  }
  return { id: value.id, epoch: value.epoch, agen: value.agen };
}

function parseHostRef(value: unknown): CompanyWorkHostRef | null {
  if (!isPlainObject(value) || !hasExactKeys(value, new Set(["id", "epoch", "link"]))) return null;
  if (
    !isCompanyUuid(value.id) ||
    !isSafePositiveInt(value.epoch) ||
    !isSafePositiveInt(value.link)
  ) {
    return null;
  }
  return { id: value.id, epoch: value.epoch, link: value.link };
}

function parseActionClient(
  value: unknown,
  expectedPurpose: "identity" | "approval",
): (CompanyWorkActionClient & { readonly keyPurpose: typeof expectedPurpose }) | null {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, new Set(["id", "epoch", "keyPurpose", "jkt"]))
  ) {
    return null;
  }
  if (
    !isCompanyUuid(value.id) ||
    !isSafePositiveInt(value.epoch) ||
    value.keyPurpose !== expectedPurpose ||
    typeof value.jkt !== "string" ||
    !COMPANY_WORK_KEY_ID_RE.test(value.jkt)
  ) {
    return null;
  }
  return {
    id: value.id,
    epoch: value.epoch,
    keyPurpose: expectedPurpose,
    jkt: value.jkt,
  };
}

function parseActionCommon(
  value: Record<string, unknown>,
  expectedKeyPurpose: "identity" | "approval",
): CompanyWorkActionCommon | null {
  const designation = parseDesignationRef(value.designation);
  const host = parseHostRef(value.host);
  const client = parseActionClient(value.client, expectedKeyPurpose);
  if (
    designation === null ||
    host === null ||
    client === null ||
    !isCompanyUuid(value.actionId) ||
    !isCompanyUuid(value.company) ||
    !isCompanyUuid(value.env) ||
    !isSafeNonNegativeInt(value.cgen) ||
    !isSafePositiveInt(value.inc) ||
    !isCompanyOpaqueId(value.thread) ||
    !isSafeNonNegativeInt(value.iat) ||
    !isSafeNonNegativeInt(value.exp) ||
    value.exp !== value.iat + COMPANY_WORK_LIMITS.ticketLifetimeSeconds
  ) {
    return null;
  }
  return {
    actionId: value.actionId,
    company: value.company,
    designation,
    host,
    env: value.env,
    cgen: value.cgen,
    inc: value.inc,
    client,
    thread: value.thread,
    iat: value.iat,
    exp: value.exp,
  };
}

const REPLY_ACTION_KEYS = new Set([
  "actionId",
  "company",
  "designation",
  "host",
  "env",
  "cgen",
  "inc",
  "client",
  "thread",
  "messageId",
  "textSha256",
  "iat",
  "exp",
]);

const DENY_ACTION_KEYS = new Set([
  "actionId",
  "company",
  "designation",
  "host",
  "env",
  "cgen",
  "inc",
  "client",
  "thread",
  "request",
  "evidenceSha256",
  "cause",
  "iat",
  "exp",
]);

const STOP_ACTION_KEYS = new Set([
  "actionId",
  "company",
  "designation",
  "host",
  "env",
  "cgen",
  "inc",
  "client",
  "thread",
  "run",
  "iat",
  "exp",
]);

const ALLOW_ONCE_ACTION_KEYS = new Set([
  "actionId",
  "company",
  "designation",
  "host",
  "env",
  "cgen",
  "inc",
  "client",
  "thread",
  "request",
  "evidenceSha256",
  "cause",
  "iat",
  "exp",
]);

const ANSWER_ACTION_KEYS = new Set([
  "actionId",
  "company",
  "designation",
  "host",
  "env",
  "cgen",
  "inc",
  "client",
  "thread",
  "request",
  "answersSha256",
  "iat",
  "exp",
]);

export function parseReplyAction(value: unknown): CompanyWorkReplyAction | null {
  if (!isPlainObject(value) || !hasExactKeys(value, REPLY_ACTION_KEYS)) return null;
  const common = parseActionCommon(value, "identity");
  if (common === null || !isCompanyUuid(value.messageId) || !isCompanySha256Hex(value.textSha256)) {
    return null;
  }
  return {
    ...common,
    client: common.client as CompanyWorkReplyAction["client"],
    messageId: value.messageId,
    textSha256: value.textSha256,
  };
}

export function parseDenyAction(value: unknown): CompanyWorkDenyAction | null {
  if (!isPlainObject(value) || !hasExactKeys(value, DENY_ACTION_KEYS)) return null;
  const common = parseActionCommon(value, "identity");
  const evidence = value.evidenceSha256;
  const cause = value.cause;
  if (
    common === null ||
    !isCompanyOpaqueId(value.request) ||
    (evidence !== null && !isCompanySha256Hex(evidence)) ||
    (cause !== null && cause !== "user" && cause !== "prompt_cancelled")
  ) {
    return null;
  }
  return {
    ...common,
    client: common.client as CompanyWorkDenyAction["client"],
    request: value.request,
    evidenceSha256: evidence,
    cause,
  };
}

export function parseStopAction(value: unknown): CompanyWorkStopAction | null {
  if (!isPlainObject(value) || !hasExactKeys(value, STOP_ACTION_KEYS)) return null;
  const common = parseActionCommon(value, "identity");
  if (common === null || !isCompanyOpaqueId(value.run)) return null;
  return {
    ...common,
    client: common.client as CompanyWorkStopAction["client"],
    run: value.run,
  };
}

export function parseReservedAllowOnceAction(
  value: unknown,
): CompanyWorkReservedAllowOnceAction | null {
  if (!isPlainObject(value) || !hasExactKeys(value, ALLOW_ONCE_ACTION_KEYS)) return null;
  const common = parseActionCommon(value, "approval");
  const cause = value.cause;
  if (
    common === null ||
    !isCompanyOpaqueId(value.request) ||
    !isCompanySha256Hex(value.evidenceSha256) ||
    (cause !== null && cause !== "user")
  ) {
    return null;
  }
  return {
    ...common,
    client: common.client as CompanyWorkReservedAllowOnceAction["client"],
    request: value.request,
    evidenceSha256: value.evidenceSha256,
    cause,
  };
}

export function parseReservedAnswerAction(value: unknown): CompanyWorkReservedAnswerAction | null {
  if (!isPlainObject(value) || !hasExactKeys(value, ANSWER_ACTION_KEYS)) return null;
  const common = parseActionCommon(value, "identity");
  if (
    common === null ||
    !isCompanyOpaqueId(value.request) ||
    !isCompanySha256Hex(value.answersSha256)
  ) {
    return null;
  }
  return {
    ...common,
    client: common.client as CompanyWorkReservedAnswerAction["client"],
    request: value.request,
    answersSha256: value.answersSha256,
  };
}

export function buildCompanyActionBytes(
  kind: CompanyWorkActionKind,
  payload: unknown,
): {
  readonly bytes: Buffer;
  readonly utf8: string;
  readonly sha256: string;
  readonly enabled: boolean;
} | null {
  let validated: unknown = null;
  if (kind === "Reply") validated = parseReplyAction(payload);
  else if (kind === "Deny") validated = parseDenyAction(payload);
  else if (kind === "Stop") validated = parseStopAction(payload);
  else if (kind === "AllowOnce") validated = parseReservedAllowOnceAction(payload);
  else if (kind === "Answer") validated = parseReservedAnswerAction(payload);
  if (validated === null) return null;
  try {
    assertAsciiOnlyValue(validated, kind);
    const utf8 = companyWorkSignedUtf8(kind, validated);
    const bytes = Buffer.from(utf8, "utf8");
    return {
      bytes,
      utf8,
      sha256: companySha256Hex(bytes),
      enabled: kind === "Reply" || kind === "Deny" || kind === "Stop",
    };
  } catch {
    return null;
  }
}

// Unverified JWT parsing for cross-surface isolation and ticket metadata.

export interface UnverifiedCompanyReadAssertionMeta {
  readonly kid: string;
  readonly jti: string;
  readonly sub: string;
  readonly iss: string;
  readonly aud: string;
  readonly iat: number;
  readonly exp: number;
  readonly company: string;
  readonly cgen: number;
  readonly inc: number;
  readonly host: CompanyWorkHostRef;
  readonly designation: CompanyWorkDesignationRef;
  readonly env: string;
  readonly authority: CompanyWorkAuthority;
  readonly client: {
    readonly kind: CompanyWorkClientKind;
    readonly id: string;
    readonly epoch: number;
    readonly jkt: string;
  };
}

export interface UnverifiedCompanyTicketClaims {
  readonly kid: string;
  readonly jti: string;
  readonly sub: string;
  readonly iat: number;
  readonly exp: number;
  readonly purpose: string;
  readonly company: string;
  readonly cgen: number;
  readonly inc: number;
  readonly host: CompanyWorkHostRef;
  readonly designation: CompanyWorkDesignationRef;
  readonly env: string;
  readonly authority: CompanyWorkAuthority;
  readonly client: {
    readonly kind: CompanyWorkClientKind;
    readonly id: string;
    readonly epoch: number;
    readonly jkt: string;
  };
  readonly act: {
    readonly ticket: string;
    readonly actionId: string;
    readonly digest: string;
  };
  readonly actor: {
    readonly ref: string;
    readonly role: CompanyWorkRole;
    readonly authority: "reply" | "approve";
  };
  readonly cnf: {
    readonly purpose: "identity" | "approval";
    readonly jkt: string;
    readonly jwk: CompanyWorkEcP256Jwk;
  };
  readonly stampedAt: string;
}

function decodeJwtParts(
  jwt: string,
): { readonly header: Record<string, unknown>; readonly payload: Record<string, unknown> } | null {
  if (typeof jwt !== "string" || !COMPANY_WORK_JWT_COMPACT_RE.test(jwt)) return null;
  const parts = jwt.split(".");
  if (parts.length !== 3) return null;
  const [headerPart, payloadPart, sigPart] = parts as [string, string, string];
  const headerBytes = decodeStrictBase64Url(headerPart);
  const payloadBytes = decodeStrictBase64Url(payloadPart);
  const sigBytes = decodeStrictBase64Url(sigPart);
  if (
    headerBytes === null ||
    payloadBytes === null ||
    sigBytes === null ||
    sigBytes.length !== 64
  ) {
    return null;
  }
  try {
    const header = JSON.parse(headerBytes.toString("utf8")) as unknown;
    const payload = JSON.parse(payloadBytes.toString("utf8")) as unknown;
    if (!isPlainObject(header) || !isPlainObject(payload)) return null;
    if (
      header.alg !== "EdDSA" ||
      header.typ !== COMPANY_WORK_ASSERTION_TYP ||
      typeof header.kid !== "string" ||
      !COMPANY_WORK_KEY_ID_RE.test(header.kid)
    ) {
      return null;
    }
    if (payload.space !== "company") return null;
    return { header, payload };
  } catch {
    return null;
  }
}

export function extractUnverifiedCompanyReadAssertion(
  jwt: string,
): UnverifiedCompanyReadAssertionMeta | null {
  const decoded = decodeJwtParts(jwt);
  if (decoded === null) return null;
  const { header, payload } = decoded;
  if (payload.purpose !== "read") return null;
  const host = parseHostRef(payload.host);
  const designation = parseDesignationRef(payload.designation);
  const clientRaw = payload.client;
  if (
    host === null ||
    designation === null ||
    !isPlainObject(clientRaw) ||
    !isCompanyClientKind(clientRaw.kind) ||
    !isCompanyUuid(clientRaw.id) ||
    !isSafePositiveInt(clientRaw.epoch) ||
    typeof clientRaw.jkt !== "string" ||
    !COMPANY_WORK_KEY_ID_RE.test(clientRaw.jkt) ||
    typeof payload.iss !== "string" ||
    typeof payload.aud !== "string" ||
    payload.aud !== `atum-company-work:${host.id}` ||
    !isCompanyMemberRef(payload.sub) ||
    !isCompanyUuid(payload.jti) ||
    !isCompanyUuid(payload.company) ||
    !isCompanyUuid(payload.env) ||
    !isSafeNonNegativeInt(payload.cgen) ||
    !isSafePositiveInt(payload.inc) ||
    !isSafeNonNegativeInt(payload.iat) ||
    !isSafeNonNegativeInt(payload.exp) ||
    payload.exp <= payload.iat ||
    payload.exp - payload.iat > COMPANY_WORK_LIMITS.assertionLifetimeMaxSeconds ||
    !isCompanyAuthority(payload.authority)
  ) {
    return null;
  }
  return {
    kid: header.kid as string,
    jti: payload.jti,
    sub: payload.sub,
    iss: payload.iss,
    aud: payload.aud,
    iat: payload.iat,
    exp: payload.exp,
    company: payload.company,
    cgen: payload.cgen,
    inc: payload.inc,
    host,
    designation,
    env: payload.env,
    authority: payload.authority,
    client: {
      kind: clientRaw.kind,
      id: clientRaw.id,
      epoch: clientRaw.epoch,
      jkt: clientRaw.jkt,
    },
  };
}

export function extractUnverifiedCompanyTicket(jwt: string): UnverifiedCompanyTicketClaims | null {
  const decoded = decodeJwtParts(jwt);
  if (decoded === null) return null;
  const { header, payload } = decoded;
  const purpose = payload.purpose;
  if (typeof purpose !== "string") return null;
  const host = parseHostRef(payload.host);
  const designation = parseDesignationRef(payload.designation);
  const clientRaw = payload.client;
  const actRaw = payload.act;
  const actorRaw = payload.actor;
  const cnfRaw = payload.cnf;
  if (
    host === null ||
    designation === null ||
    !isPlainObject(clientRaw) ||
    !isPlainObject(actRaw) ||
    !isPlainObject(actorRaw) ||
    !isPlainObject(cnfRaw) ||
    !isPlainObject(cnfRaw.jwk) ||
    !isCompanyClientKind(clientRaw.kind) ||
    !isCompanyUuid(clientRaw.id) ||
    !isSafePositiveInt(clientRaw.epoch) ||
    typeof clientRaw.jkt !== "string" ||
    !COMPANY_WORK_KEY_ID_RE.test(clientRaw.jkt) ||
    !isCompanyMemberRef(payload.sub) ||
    !isCompanyUuid(payload.jti) ||
    !isCompanyUuid(payload.company) ||
    !isCompanyUuid(payload.env) ||
    !isSafeNonNegativeInt(payload.cgen) ||
    !isSafePositiveInt(payload.inc) ||
    !isSafeNonNegativeInt(payload.iat) ||
    !isSafeNonNegativeInt(payload.exp) ||
    payload.exp !== payload.iat + COMPANY_WORK_LIMITS.ticketLifetimeSeconds ||
    payload.aud !== `atum-company-work:${host.id}` ||
    !isCompanyAuthority(payload.authority) ||
    !isCompanyUuid(actRaw.ticket) ||
    !isCompanyUuid(actRaw.actionId) ||
    !isCompanySha256Hex(actRaw.digest) ||
    !isCompanyMemberRef(actorRaw.ref) ||
    actorRaw.ref !== payload.sub ||
    !isCompanyRole(actorRaw.role) ||
    (actorRaw.authority !== "reply" && actorRaw.authority !== "approve") ||
    actorRaw.authority !== payload.authority ||
    (cnfRaw.purpose !== "identity" && cnfRaw.purpose !== "approval") ||
    typeof cnfRaw.jkt !== "string" ||
    cnfRaw.jkt !== clientRaw.jkt ||
    cnfRaw.jwk.kty !== "EC" ||
    cnfRaw.jwk.crv !== "P-256" ||
    typeof cnfRaw.jwk.x !== "string" ||
    typeof cnfRaw.jwk.y !== "string" ||
    typeof payload.stampedAt !== "string"
  ) {
    return null;
  }
  const jwk: CompanyWorkEcP256Jwk = {
    kty: "EC",
    crv: "P-256",
    x: cnfRaw.jwk.x,
    y: cnfRaw.jwk.y,
  };
  if (!companyWorkTicketKeyMatches({ jwk, jkt: cnfRaw.jkt })) {
    return null;
  }
  return {
    kid: header.kid as string,
    jti: payload.jti,
    sub: payload.sub,
    iat: payload.iat,
    exp: payload.exp,
    purpose,
    company: payload.company,
    cgen: payload.cgen,
    inc: payload.inc,
    host,
    designation,
    env: payload.env,
    authority: payload.authority,
    client: {
      kind: clientRaw.kind,
      id: clientRaw.id,
      epoch: clientRaw.epoch,
      jkt: clientRaw.jkt,
    },
    act: {
      ticket: actRaw.ticket,
      actionId: actRaw.actionId,
      digest: actRaw.digest,
    },
    actor: {
      ref: actorRaw.ref,
      role: actorRaw.role,
      authority: actorRaw.authority,
    },
    cnf: {
      purpose: cnfRaw.purpose,
      jkt: cnfRaw.jkt,
      jwk,
    },
    stampedAt: payload.stampedAt,
  };
}

/**
 * Inspect whether a decoded ticket or action body attempts a reserved kind (`AllowOnce` or `Answer`)
 * so the Company Door can immediately return `403 kind_not_enabled` (Gate G-ACP HOLD).
 */
export function isReservedCompanyActionAttempt(input: {
  readonly ticket?: unknown;
  readonly action?: unknown;
  readonly decision?: unknown;
  readonly kind?: unknown;
}): boolean {
  if (
    input.kind === "AllowOnce" ||
    input.kind === "Answer" ||
    input.decision === "allow_once" ||
    input.decision === "AllowOnce" ||
    input.decision === "answer" ||
    input.decision === "Answer"
  ) {
    return true;
  }
  if (typeof input.ticket === "string") {
    const decoded = decodeJwtParts(input.ticket);
    if (decoded !== null) {
      const purpose = decoded.payload.purpose;
      if (purpose === "AllowOnce" || purpose === "Answer") return true;
    }
  }
  if (isPlainObject(input.action)) {
    if ("answersSha256" in input.action) return true;
    const client = input.action.client;
    if (isPlainObject(client) && client.keyPurpose === "approval") return true;
  }
  return false;
}

// Company view revision and HMAC-SHA256 cursor codec (`door.cursor.payload`).

export interface CompanyWorkViewRevision {
  readonly processEpoch: string;
  readonly settingsGen: number;
  readonly scopeGen: number;
  readonly chainDigest: string;
  readonly rev: number;
}

export function formatCompanyViewToken(view: CompanyWorkViewRevision): string {
  return `v1:${view.processEpoch}:${view.settingsGen}:${view.scopeGen}:${view.rev}:${view.chainDigest}`;
}

export function companyViewsEqual(
  left: CompanyWorkViewRevision,
  right: CompanyWorkViewRevision,
): boolean {
  return (
    left.processEpoch === right.processEpoch &&
    left.settingsGen === right.settingsGen &&
    left.scopeGen === right.scopeGen &&
    left.rev === right.rev &&
    left.chainDigest === right.chainDigest
  );
}

export type CompanyCursorKind = "list" | "history" | "events";

interface CompanyCursorBase {
  readonly contract: typeof COMPANY_WORK_CONTRACT;
  readonly company: string;
  readonly actorRef: string;
  readonly inc: number;
  readonly host: string;
  readonly designation: CompanyWorkDesignationRef;
  readonly view: CompanyWorkViewRevision;
}

export type CompanyCursorPayload =
  | (CompanyCursorBase & {
      readonly kind: "list";
      readonly group: "needs_you" | "running" | "recent";
      readonly offset: number;
    })
  | (CompanyCursorBase & {
      readonly kind: "history";
      readonly thread: string;
      readonly beforeSeq: number;
    })
  | (CompanyCursorBase & {
      readonly kind: "events";
      readonly thread: string;
      readonly afterSeq: number;
    });

export interface CompanyCursorVerifyContext {
  readonly expectedKind: CompanyCursorKind;
  readonly company: string;
  readonly actorRef: string;
  readonly inc: number;
  readonly host: string;
  readonly designation: CompanyWorkDesignationRef;
  readonly currentView: CompanyWorkViewRevision;
  readonly group?: "needs_you" | "running" | "recent";
  readonly thread?: string;
}

export type CompanyCursorVerifyResult =
  | { readonly ok: true; readonly payload: CompanyCursorPayload }
  | { readonly ok: false; readonly code: "cursor_stale"; readonly status: 409 };

export interface CompanyCursorSigner {
  readonly sign: (payload: CompanyCursorPayload) => string;
  readonly verify: (
    cursor: string,
    context: CompanyCursorVerifyContext,
  ) => CompanyCursorVerifyResult;
}

function parseViewRevision(value: unknown): CompanyWorkViewRevision | null {
  if (
    !isPlainObject(value) ||
    !hasExactKeys(value, new Set(["processEpoch", "settingsGen", "scopeGen", "chainDigest", "rev"]))
  ) {
    return null;
  }
  if (
    !isCompanyUuid(value.processEpoch) ||
    !isSafeNonNegativeInt(value.settingsGen) ||
    !isSafeNonNegativeInt(value.scopeGen) ||
    !isCompanySha256Hex(value.chainDigest) ||
    !isSafeNonNegativeInt(value.rev)
  ) {
    return null;
  }
  return {
    processEpoch: value.processEpoch,
    settingsGen: value.settingsGen,
    scopeGen: value.scopeGen,
    chainDigest: value.chainDigest,
    rev: value.rev,
  };
}

export function makeCompanyCursorSigner(
  doorKey: Uint8Array = NodeCrypto.randomBytes(32),
): CompanyCursorSigner {
  const hmac = (encodedPayload: string): Buffer =>
    NodeCrypto.createHmac("sha256", doorKey).update(encodedPayload).digest();

  return {
    sign: (payload) => {
      const encodedPayload = Buffer.from(companyWorkCanonicalJson(payload), "utf8").toString(
        "base64url",
      );
      const signature = hmac(encodedPayload).toString("base64url");
      return `${encodedPayload}.${signature}`;
    },
    verify: (cursor, context): CompanyCursorVerifyResult => {
      const stale = { ok: false as const, code: "cursor_stale" as const, status: 409 as const };
      const dotIndex = cursor.indexOf(".");
      if (dotIndex <= 0 || dotIndex !== cursor.lastIndexOf(".")) return stale;
      const encodedPayload = cursor.slice(0, dotIndex);
      const encodedSig = cursor.slice(dotIndex + 1);
      if (encodedPayload.length === 0 || encodedSig.length === 0) return stale;

      const actualSig = decodeStrictBase64Url(encodedSig);
      const expectedSig = hmac(encodedPayload);
      if (
        actualSig === null ||
        actualSig.length !== expectedSig.length ||
        !NodeCrypto.timingSafeEqual(actualSig, expectedSig)
      ) {
        return stale;
      }

      const payloadBytes = decodeStrictBase64Url(encodedPayload);
      if (payloadBytes === null) return stale;
      let parsed: unknown;
      try {
        parsed = JSON.parse(payloadBytes.toString("utf8"));
      } catch {
        return stale;
      }
      if (!isPlainObject(parsed)) return stale;

      const designation = parseDesignationRef(parsed.designation);
      const view = parseViewRevision(parsed.view);
      if (
        parsed.kind !== context.expectedKind ||
        parsed.contract !== COMPANY_WORK_CONTRACT ||
        parsed.company !== context.company ||
        parsed.actorRef !== context.actorRef ||
        parsed.inc !== context.inc ||
        parsed.host !== context.host ||
        designation === null ||
        designation.id !== context.designation.id ||
        designation.epoch !== context.designation.epoch ||
        designation.agen !== context.designation.agen ||
        view === null ||
        !companyViewsEqual(view, context.currentView)
      ) {
        return stale;
      }

      if (parsed.kind === "list") {
        if (
          !hasExactKeys(
            parsed,
            new Set([
              "kind",
              "contract",
              "company",
              "actorRef",
              "inc",
              "host",
              "designation",
              "view",
              "group",
              "offset",
            ]),
          ) ||
          (parsed.group !== "needs_you" &&
            parsed.group !== "running" &&
            parsed.group !== "recent") ||
          (context.group !== undefined && parsed.group !== context.group) ||
          !isSafeNonNegativeInt(parsed.offset)
        ) {
          return stale;
        }
        return {
          ok: true,
          payload: {
            kind: "list",
            contract: COMPANY_WORK_CONTRACT,
            company: parsed.company as string,
            actorRef: parsed.actorRef as string,
            inc: parsed.inc as number,
            host: parsed.host as string,
            designation,
            view,
            group: parsed.group,
            offset: parsed.offset,
          },
        };
      }

      if (parsed.kind === "history") {
        if (
          !hasExactKeys(
            parsed,
            new Set([
              "kind",
              "contract",
              "company",
              "actorRef",
              "inc",
              "host",
              "designation",
              "view",
              "thread",
              "beforeSeq",
            ]),
          ) ||
          !isCompanyOpaqueId(parsed.thread) ||
          (context.thread !== undefined && parsed.thread !== context.thread) ||
          !isSafePositiveInt(parsed.beforeSeq)
        ) {
          return stale;
        }
        return {
          ok: true,
          payload: {
            kind: "history",
            contract: COMPANY_WORK_CONTRACT,
            company: parsed.company as string,
            actorRef: parsed.actorRef as string,
            inc: parsed.inc as number,
            host: parsed.host as string,
            designation,
            view,
            thread: parsed.thread,
            beforeSeq: parsed.beforeSeq,
          },
        };
      }

      if (parsed.kind === "events") {
        if (
          !hasExactKeys(
            parsed,
            new Set([
              "kind",
              "contract",
              "company",
              "actorRef",
              "inc",
              "host",
              "designation",
              "view",
              "thread",
              "afterSeq",
            ]),
          ) ||
          !isCompanyOpaqueId(parsed.thread) ||
          (context.thread !== undefined && parsed.thread !== context.thread) ||
          !isSafeNonNegativeInt(parsed.afterSeq)
        ) {
          return stale;
        }
        return {
          ok: true,
          payload: {
            kind: "events",
            contract: COMPANY_WORK_CONTRACT,
            company: parsed.company as string,
            actorRef: parsed.actorRef as string,
            inc: parsed.inc as number,
            host: parsed.host as string,
            designation,
            view,
            thread: parsed.thread,
            afterSeq: parsed.afterSeq,
          },
        };
      }

      return stale;
    },
  };
}
