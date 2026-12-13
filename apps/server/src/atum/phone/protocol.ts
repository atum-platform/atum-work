// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous SHA-256, PEM normalization, and P-256 / Ed25519 signature verification matching Desktop D-RD7.
import * as NodeCrypto from "node:crypto";

export const WORK_PHONE_CONTRACT = "atum.work-phone/1" as const;
export const WORK_PHONE_CONTRACT_HEADER = "x-atum-work-phone-contract" as const;
export const WORK_PHONE_CONTRACT_VERSION = "1" as const;
export const WORK_PHONE_SIGNED_DOMAIN_PREFIX = "atum.work-phone.v1" as const;
export const WORK_PHONE_DOOR_PREFIX = "/atum/phone/v1" as const;
export const WORK_PHONE_DOOR_ENV_FLAG = "ATUM_WORK_PHONE_DOOR" as const;
export const WORK_PHONE_AUTH_SCHEME = "AtumWorkPhone" as const;

export const WORK_PHONE_PURPOSES = ["read", "reply", "decide"] as const;
export type WorkPhonePurpose = (typeof WORK_PHONE_PURPOSES)[number];

export const WORK_PHONE_SIGNED_DOMAINS = [
  "RegisterPhone",
  "MintRequest",
  "HostStatement",
  "ProjectAttestation",
  "Reply",
  "Answer",
  "Decision",
] as const;
export type WorkPhoneSignedDomain = (typeof WORK_PHONE_SIGNED_DOMAINS)[number];

export const WORK_PHONE_LIMITS = Object.freeze({
  maxRequestBodyBytes: 65_536,
  maxResponseBodyBytes: 262_144,
  maxReplyTextBytes: 16_384,
  mutationIatToleranceSeconds: 120,
  challengeTtlMs: 120_000,
  admissionCacheTtlMs: 1_000,
  connectorTimeoutMs: 3_000,
  scopePollMaxWaitSeconds: 25,
  eventsMaxWaitSeconds: 25,
  eventsMaxReplayCount: 128,
  eventsMaxReplayBytes: 1_048_576,
  listPageSize: 30,
} as const);

export const LOWERCASE_UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/u;
export const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;
export const BASE64URL_RE = /^[A-Za-z0-9_-]+$/u;
export const SAFE_ID_RE = /^[A-Za-z0-9:._-]{1,256}$/u;
export const PEM_PUBLIC_KEY_RE =
  /^-----BEGIN PUBLIC KEY-----\n[A-Za-z0-9+/=\n]+\n-----END PUBLIC KEY-----$/u;

export type PhoneDoorRefusalCode =
  | "not_available"
  | "cursor_stale"
  | "view_changed"
  | "visibility_unavailable"
  | "grant_revoked"
  | "purpose_denied"
  | "bad_signature"
  | "invalid_answer"
  | "answer_unsupported"
  | "challenge_expired"
  | "evidence_changed"
  | "evidence_required"
  | "already_resolved"
  | "idempotency_conflict"
  | "body_too_large"
  | "contract_unsupported"
  | "unavailable";

export const PHONE_DOOR_REFUSAL_STATUS: Record<PhoneDoorRefusalCode, number> = {
  not_available: 404,
  cursor_stale: 409,
  view_changed: 409,
  visibility_unavailable: 503,
  grant_revoked: 403,
  purpose_denied: 403,
  bad_signature: 400,
  invalid_answer: 400,
  answer_unsupported: 409,
  challenge_expired: 410,
  evidence_changed: 409,
  evidence_required: 409,
  already_resolved: 409,
  idempotency_conflict: 409,
  body_too_large: 413,
  contract_unsupported: 426,
  unavailable: 503,
};

/**
 * Default-OFF phone door mount flag (§6.5, §12).
 * Enabled ONLY when Desktop passes `ATUM_WORK_PHONE_DOOR=1` at spawn.
 */
export function isPhoneDoorEnvEnabled(
  env: Readonly<Record<string, string | undefined>> = process.env,
): boolean {
  return env[WORK_PHONE_DOOR_ENV_FLAG]?.trim() === "1";
}

export function isWorkPhonePurpose(value: unknown): value is WorkPhonePurpose {
  return value === "read" || value === "reply" || value === "decide";
}

export function isLowercaseUuid(value: unknown): value is string {
  return typeof value === "string" && LOWERCASE_UUID_RE.test(value);
}

export function isSha256Hex(value: unknown): value is string {
  return typeof value === "string" && SHA256_HEX_RE.test(value);
}

const B64URL_ALPHABET = "ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz0123456789-_";
const B64URL_LOOKUP = new Int16Array(128).fill(-1);
for (let i = 0; i < B64URL_ALPHABET.length; i += 1) {
  B64URL_LOOKUP[B64URL_ALPHABET.charCodeAt(i)] = i;
}

/** Strict unpadded base64url decoder rejecting invalid chars, bad length, or non-canonical trailing bits. */
export function decodeStrictBase64Url(value: string): Buffer | null {
  if (typeof value !== "string" || value.length === 0 || !BASE64URL_RE.test(value)) {
    return null;
  }
  const rem = value.length % 4;
  if (rem === 1) return null;

  const out = Buffer.allocUnsafe(Math.floor((value.length * 3) / 4));
  let outIndex = 0;
  let i = 0;

  for (; i + 3 < value.length; i += 4) {
    const a = B64URL_LOOKUP[value.charCodeAt(i)] ?? -1;
    const b = B64URL_LOOKUP[value.charCodeAt(i + 1)] ?? -1;
    const c = B64URL_LOOKUP[value.charCodeAt(i + 2)] ?? -1;
    const d = B64URL_LOOKUP[value.charCodeAt(i + 3)] ?? -1;
    if ((a | b | c | d) < 0) return null;
    const n = (a << 18) | (b << 12) | (c << 6) | d;
    out[outIndex++] = (n >>> 16) & 0xff;
    out[outIndex++] = (n >>> 8) & 0xff;
    out[outIndex++] = n & 0xff;
  }

  if (rem === 2) {
    const a = B64URL_LOOKUP[value.charCodeAt(i)] ?? -1;
    const b = B64URL_LOOKUP[value.charCodeAt(i + 1)] ?? -1;
    if ((a | b) < 0 || (b & 0x0f) !== 0) return null;
    out[outIndex++] = (a << 2) | (b >>> 4);
  } else if (rem === 3) {
    const a = B64URL_LOOKUP[value.charCodeAt(i)] ?? -1;
    const b = B64URL_LOOKUP[value.charCodeAt(i + 1)] ?? -1;
    const c = B64URL_LOOKUP[value.charCodeAt(i + 2)] ?? -1;
    if ((a | b | c) < 0 || (c & 0x03) !== 0) return null;
    out[outIndex++] = (a << 2) | (b >>> 4);
    out[outIndex++] = ((b & 0x0f) << 4) | (c >>> 2);
  }

  return out;
}

export function sha256Bytes(input: Uint8Array | string): Buffer {
  return NodeCrypto.createHash("sha256").update(input).digest();
}

export function sha256Hex(input: Uint8Array | string): string {
  return sha256Bytes(input).toString("hex");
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

/**
 * Deterministic sorted-key JSON with no whitespace and NO Unicode normalization (§4, §7.1, §9.5).
 * Matches Desktop `apps/desktop/electron/work/phone/protocol.ts` 1:1.
 */
export function workPhoneSortedJson(value: unknown): string {
  if (value === null || typeof value === "boolean") {
    return JSON.stringify(value);
  }
  if (typeof value === "number") {
    if (!Number.isSafeInteger(value)) {
      throw new TypeError("workPhoneSortedJson permits safe integers only");
    }
    return JSON.stringify(value);
  }
  if (typeof value === "string") {
    assertUnicodeScalars(value);
    return JSON.stringify(value);
  }
  if (Array.isArray(value)) {
    return `[${value.map((item) => workPhoneSortedJson(item)).join(",")}]`;
  }
  if (typeof value === "object") {
    const record = value as Record<string, unknown>;
    const keys = Object.keys(record)
      .filter((key) => record[key] !== undefined)
      .toSorted();
    for (const key of keys) {
      assertUnicodeScalars(key);
    }
    return `{${keys.map((key) => `${JSON.stringify(key)}:${workPhoneSortedJson(record[key])}`).join(",")}}`;
  }
  throw new TypeError("unsupported value in workPhoneSortedJson");
}

/**
 * Exact signed-bytes construction for every `atum.work-phone/1` signature domain:
 * `"atum.work-phone.v1\0<Domain>\0"` + sorted-key JSON.
 */
export function workPhoneSignedBytes(domain: WorkPhoneSignedDomain, payload: unknown): Buffer {
  return Buffer.from(
    `${WORK_PHONE_SIGNED_DOMAIN_PREFIX}\u0000${domain}\u0000${workPhoneSortedJson(payload)}`,
    "utf8",
  );
}

/**
 * Normalize an Ed25519 SPKI public key PEM to match `CloudLink.ts:628` and Desktop `protocol.ts`.
 */
export function normalizeEnvironmentPublicKeyPem(pem: string): string {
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
  if (!PEM_PUBLIC_KEY_RE.test(normalized) || normalized.length < 64 || normalized.length > 4096) {
    throw new TypeError("invalid_environment_key_pem");
  }
  return normalized;
}

/**
 * Verify a P-256 ES256 (IEEE P1363 64-byte) or Ed25519 SPKI phone signature (§9.5, §13.1).
 * Never throws; returns false on malformed keys, signatures, or mismatch.
 */
export function verifyWorkPhoneDeviceSignature(
  spkiB64u: string,
  signedBytes: Uint8Array,
  signatureB64u: string,
): boolean {
  const der = decodeStrictBase64Url(spkiB64u);
  const sig = decodeStrictBase64Url(signatureB64u);
  if (!der || !sig || sig.length !== 64) {
    return false;
  }
  try {
    const key = NodeCrypto.createPublicKey({ key: der, format: "der", type: "spki" });
    if (key.asymmetricKeyType === "ec" && key.asymmetricKeyDetails?.namedCurve === "prime256v1") {
      return NodeCrypto.verify("sha256", signedBytes, { key, dsaEncoding: "ieee-p1363" }, sig);
    }
    if (key.asymmetricKeyType === "ed25519") {
      return NodeCrypto.verify(null, signedBytes, key, sig);
    }
    return false;
  } catch {
    return false;
  }
}

/**
 * Map a `/atum/phone/v1` method and pathname to the required assertion purpose (§7.3 step 6, §9.1).
 * Matches Desktop `requiredPurposeForDoorRoute` 1:1.
 */
export function requiredPurposeForDoorRoute(
  method: string,
  pathname: string,
): WorkPhonePurpose | null {
  const m = method.toUpperCase();
  if (!pathname.startsWith(`${WORK_PHONE_DOOR_PREFIX}/`)) return null;
  const rest = pathname.slice(WORK_PHONE_DOOR_PREFIX.length);
  if (rest === "/status" && m === "GET") return "read";
  if (rest === "/threads" && m === "GET") return "read";
  if (/^\/threads\/[^/]+$/u.test(rest) && m === "GET") return "read";
  if (/^\/threads\/[^/]+\/history$/u.test(rest) && m === "GET") return "read";
  if (/^\/threads\/[^/]+\/events$/u.test(rest) && m === "GET") return "read";
  if (/^\/threads\/[^/]+\/reply$/u.test(rest) && m === "POST") return "reply";
  if (/^\/threads\/[^/]+\/requests\/[^/]+\/answer$/u.test(rest) && m === "POST") return "reply";
  if (/^\/threads\/[^/]+\/requests\/[^/]+\/challenge$/u.test(rest) && m === "POST") return "decide";
  if (/^\/threads\/[^/]+\/requests\/[^/]+\/decision$/u.test(rest) && m === "POST") return "decide";
  return null;
}

/**
 * Unverified extraction of `jti`, `exp`, and identity claims from a JWT payload for caching & wait bounding ONLY.
 * Cryptographic verification is ALWAYS performed by Desktop's `/phone-admission` endpoint!
 */
export interface UnverifiedAssertionMetadata {
  readonly jti: string;
  readonly exp: number;
  readonly macId: string;
  readonly macEpoch: number;
  readonly macRoute: number;
  readonly env: string;
  readonly phoneId: string;
  readonly phoneEpoch: number;
  readonly sub: string;
}

export function extractUnverifiedAssertionMetadata(
  assertion: string,
): UnverifiedAssertionMetadata | null {
  const parts = assertion.split(".");
  if (parts.length !== 3) return null;
  const payloadBuf = decodeStrictBase64Url(parts[1] ?? "");
  if (!payloadBuf) return null;
  let parsed: unknown;
  try {
    parsed = JSON.parse(payloadBuf.toString("utf8"));
  } catch {
    return null;
  }
  if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
  const record = parsed as Record<string, unknown>;
  const mac = record.mac as Record<string, unknown> | undefined;
  const phone = record.phone as Record<string, unknown> | undefined;
  if (
    typeof record.jti !== "string" ||
    record.jti.length === 0 ||
    typeof record.exp !== "number" ||
    !Number.isSafeInteger(record.exp) ||
    typeof record.sub !== "string" ||
    typeof record.env !== "string" ||
    mac === undefined ||
    mac === null ||
    typeof mac !== "object" ||
    typeof mac.id !== "string" ||
    typeof mac.epoch !== "number" ||
    !Number.isSafeInteger(mac.epoch) ||
    typeof mac.route !== "number" ||
    !Number.isSafeInteger(mac.route) ||
    phone === undefined ||
    phone === null ||
    typeof phone !== "object" ||
    typeof phone.id !== "string" ||
    typeof phone.epoch !== "number" ||
    !Number.isSafeInteger(phone.epoch)
  ) {
    return null;
  }
  return {
    jti: record.jti,
    exp: record.exp,
    macId: mac.id,
    macEpoch: mac.epoch,
    macRoute: mac.route,
    env: record.env,
    phoneId: phone.id,
    phoneEpoch: phone.epoch,
    sub: record.sub,
  };
}
