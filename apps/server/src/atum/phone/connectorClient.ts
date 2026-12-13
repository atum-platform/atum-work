// @effect-diagnostics globalFetch:off
// @effect-diagnostics globalDate:off
// @effect-diagnostics globalErrorInEffectFailure:off -- Conforms to W-U3a DesktopScopeLongPoll.poll: Effect<number, Error>.
import type { ProjectId } from "@t3tools/contracts";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import type { DesktopScopeLongPoll } from "./invalidationHub.ts";
import {
  extractUnverifiedAssertionMetadata,
  isWorkPhonePurpose,
  requiredPurposeForDoorRoute,
  sha256Hex,
  WORK_PHONE_LIMITS,
  type PhoneDoorRefusalCode,
  type UnverifiedAssertionMetadata,
  type WorkPhonePurpose,
} from "./protocol.ts";

export interface DesktopPhoneAdmissionAnswer {
  readonly owner: string;
  readonly phoneId: string;
  readonly purpose: WorkPhonePurpose;
  readonly grantGeneration: number;
  readonly scope: number;
  readonly projectIds: ReadonlyArray<ProjectId>;
  readonly identityKey: string;
  readonly approvalKey: string;
  readonly granted: {
    readonly reply: boolean;
    readonly decide: boolean;
  };
}

export interface AdmittedPhoneRequest {
  readonly answer: DesktopPhoneAdmissionAnswer;
  readonly assertion: UnverifiedAssertionMetadata;
}

export type PhoneAdmissionOutcome =
  | { readonly ok: true; readonly admitted: AdmittedPhoneRequest }
  | { readonly ok: false; readonly code: PhoneDoorRefusalCode; readonly status: number };

export interface DesktopConnectorClientOptions {
  /** Loopback connector URL (e.g. `http://127.0.0.1:<port>/ask` or origin `http://127.0.0.1:<port>`). */
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly admissionTimeoutMs?: number;
  readonly admissionCacheTtlMs?: number;
  readonly scopePollWaitSeconds?: number;
  readonly onScopeEvent?: (event: {
    readonly reason: "changed" | "error";
    readonly scope?: number;
  }) => void;
}

export interface DesktopConnectorClient {
  readonly admit: (input: {
    readonly assertion: string;
    readonly method: string;
    readonly path: string;
  }) => Effect.Effect<PhoneAdmissionOutcome>;
  readonly invalidateCache: () => void;
  readonly currentScope: () => number;
  readonly scopeLongPoll: DesktopScopeLongPoll;
}

const LOOPBACK_CONNECTOR_ORIGIN_RE = /^http:\/\/127\.0\.0\.1:[1-9][0-9]{0,4}$/u;

export function normalizeLoopbackConnectorOrigin(rawUrl: string | undefined): string | null {
  if (!rawUrl) return null;
  let parsed: URL;
  try {
    parsed = new URL(rawUrl);
  } catch {
    return null;
  }
  if (
    parsed.protocol !== "http:" ||
    parsed.hostname !== "127.0.0.1" ||
    parsed.username !== "" ||
    parsed.password !== ""
  ) {
    return null;
  }
  const origin = parsed.origin;
  return LOOPBACK_CONNECTOR_ORIGIN_RE.test(origin) ? origin : null;
}

function parseAdmissionAnswer(value: unknown): DesktopPhoneAdmissionAnswer | null {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return null;
  const r = value as Record<string, unknown>;
  const granted = r.granted as Record<string, unknown> | undefined;
  if (
    typeof r.owner !== "string" ||
    r.owner.length === 0 ||
    typeof r.phoneId !== "string" ||
    r.phoneId.length === 0 ||
    !isWorkPhonePurpose(r.purpose) ||
    typeof r.grantGeneration !== "number" ||
    !Number.isSafeInteger(r.grantGeneration) ||
    r.grantGeneration < 0 ||
    typeof r.scope !== "number" ||
    !Number.isSafeInteger(r.scope) ||
    r.scope < 0 ||
    !Array.isArray(r.projectIds) ||
    !r.projectIds.every((id) => typeof id === "string" && id.length > 0) ||
    typeof r.identityKey !== "string" ||
    r.identityKey.length === 0 ||
    typeof r.approvalKey !== "string" ||
    r.approvalKey.length === 0 ||
    granted === undefined ||
    granted === null ||
    typeof granted !== "object" ||
    typeof granted.reply !== "boolean" ||
    typeof granted.decide !== "boolean"
  ) {
    return null;
  }
  return {
    owner: r.owner,
    phoneId: r.phoneId,
    purpose: r.purpose,
    grantGeneration: r.grantGeneration,
    scope: r.scope,
    projectIds: r.projectIds as ReadonlyArray<ProjectId>,
    identityKey: r.identityKey,
    approvalKey: r.approvalKey,
    granted: {
      reply: granted.reply,
      decide: granted.decide,
    },
  };
}

function mapConnectorRefusal(
  status: number,
  errorCode: string | undefined,
): { readonly code: PhoneDoorRefusalCode; readonly status: number } {
  if (errorCode === "purpose_denied") {
    return { code: "purpose_denied", status: 403 };
  }
  if (
    errorCode === "grant_revoked" ||
    errorCode === "wrong_grant_gen" ||
    errorCode === "wrong_phone_key" ||
    errorCode === "wrong_owner" ||
    errorCode === "wrong_mac" ||
    errorCode === "wrong_mac_epoch" ||
    errorCode === "wrong_mac_route" ||
    errorCode === "wrong_environment" ||
    errorCode === "wrong_cls_gen" ||
    errorCode === "binding_changed" ||
    errorCode === "managed_mac" ||
    errorCode === "bad_signature" ||
    errorCode === "expired" ||
    errorCode === "not_yet_valid" ||
    errorCode === "invalid_jwt" ||
    errorCode === "invalid_header" ||
    errorCode === "invalid_claims" ||
    errorCode === "wrong_issuer" ||
    errorCode === "unknown_kid" ||
    status === 401 ||
    status === 403
  ) {
    return { code: "grant_revoked", status: 403 };
  }
  return { code: "unavailable", status: 503 };
}

interface AdmissionCacheEntry {
  readonly admitted: AdmittedPhoneRequest;
  readonly expiresAtMs: number;
}

/**
 * Loopback `127.0.0.1` Desktop connector client (§6.5, §7.3, §10).
 * Caches positive `/phone-admission` answers <= 1 s, fails closed on any error/timeout, and exposes `/phone-scope` long-poll.
 */
export function makeDesktopConnectorClient(
  options: DesktopConnectorClientOptions,
): DesktopConnectorClient {
  const origin = normalizeLoopbackConnectorOrigin(options.connectorUrl);
  const bearer = options.connectorToken?.trim() ?? "";
  const requestFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const admissionTimeoutMs = options.admissionTimeoutMs ?? WORK_PHONE_LIMITS.connectorTimeoutMs;
  const admissionCacheTtlMs = options.admissionCacheTtlMs ?? WORK_PHONE_LIMITS.admissionCacheTtlMs;
  const scopePollWaitSeconds = Math.max(
    0,
    Math.min(
      WORK_PHONE_LIMITS.scopePollMaxWaitSeconds,
      Math.floor(options.scopePollWaitSeconds ?? WORK_PHONE_LIMITS.scopePollMaxWaitSeconds),
    ),
  );

  let latestScope = 0;
  const cache = new Map<string, AdmissionCacheEntry>();

  const invalidateCache = (): void => {
    cache.clear();
  };

  // Keyed by the whole assertion's digest as well as its `jti`: the `jti` is read unverified, so a
  // different (forged) assertion naming the same `jti` must never reuse a verified answer (§6.5).
  const cacheKey = (
    jti: string,
    assertionSha256: string,
    scope: number,
    purpose: WorkPhonePurpose,
  ): string => `${jti}\u0000${assertionSha256}\u0000${scope}\u0000${purpose}`;

  const admit: DesktopConnectorClient["admit"] = ({ assertion, method, path }) =>
    Effect.promise(async (): Promise<PhoneAdmissionOutcome> => {
      if (origin === null || bearer.length === 0) {
        return { ok: false, code: "unavailable", status: 503 };
      }
      const requiredPurpose = requiredPurposeForDoorRoute(method, path);
      if (requiredPurpose === null) {
        return { ok: false, code: "purpose_denied", status: 403 };
      }
      const assertionMeta = extractUnverifiedAssertionMetadata(assertion);
      if (assertionMeta === null) {
        return { ok: false, code: "grant_revoked", status: 403 };
      }

      const assertionSha256 = sha256Hex(assertion);
      const nowMs = now();
      if (latestScope > 0) {
        const key = cacheKey(assertionMeta.jti, assertionSha256, latestScope, requiredPurpose);
        const cached = cache.get(key);
        if (cached !== undefined) {
          if (
            cached.expiresAtMs > nowMs &&
            cached.admitted.answer.purpose === requiredPurpose &&
            cached.admitted.assertion.exp * 1000 > nowMs
          ) {
            return { ok: true, admitted: cached.admitted };
          }
          cache.delete(key);
        }
      }

      let response: Response;
      try {
        response = await requestFetch(`${origin}/phone-admission`, {
          method: "GET",
          redirect: "error",
          headers: {
            authorization: `Bearer ${bearer}`,
            "x-atum-work-phone-assertion": assertion,
            "x-atum-work-phone-method": method.toUpperCase(),
            "x-atum-work-phone-path": path,
          },
          signal: AbortSignal.timeout(admissionTimeoutMs),
        });
      } catch {
        return { ok: false, code: "unavailable", status: 503 };
      }

      if (response.status !== 200) {
        let errorCode: string | undefined;
        try {
          const errBody = (await response.json()) as { error?: unknown };
          if (typeof errBody?.error === "string") errorCode = errBody.error;
        } catch {
          // Ignore unparseable error body; map strictly by HTTP status.
        }
        const mapped = mapConnectorRefusal(response.status, errorCode);
        return { ok: false, code: mapped.code, status: mapped.status };
      }

      let parsedBody: unknown;
      try {
        parsedBody = await response.json();
      } catch {
        return { ok: false, code: "unavailable", status: 503 };
      }
      const answer = parseAdmissionAnswer(parsedBody);
      if (answer === null) {
        return { ok: false, code: "unavailable", status: 503 };
      }
      if (answer.purpose !== requiredPurpose) {
        return { ok: false, code: "purpose_denied", status: 403 };
      }
      if (answer.scope > latestScope) {
        invalidateCache();
        latestScope = answer.scope;
      }

      const admitted: AdmittedPhoneRequest = { answer, assertion: assertionMeta };
      if (admissionCacheTtlMs > 0) {
        const expMs = Math.min(now() + admissionCacheTtlMs, assertionMeta.exp * 1000);
        if (expMs > now()) {
          cache.set(cacheKey(assertionMeta.jti, assertionSha256, answer.scope, requiredPurpose), {
            admitted,
            expiresAtMs: expMs,
          });
        }
      }
      return { ok: true, admitted };
    });

  const scopeLongPoll: DesktopScopeLongPoll = {
    currentScope: () => latestScope,
    pollTimeout: Duration.seconds(scopePollWaitSeconds + 3),
    poll: (afterScope) =>
      Effect.callback<number, Error>((resume) => {
        if (origin === null || bearer.length === 0) {
          invalidateCache();
          resume(Effect.fail(new Error("desktop_connector_unconfigured")));
          return;
        }
        const abort = new AbortController();
        const url = `${origin}/phone-scope?after=${afterScope}&wait=${scopePollWaitSeconds}`;
        void requestFetch(url, {
          method: "GET",
          redirect: "error",
          headers: { authorization: `Bearer ${bearer}` },
          signal: abort.signal,
        })
          .then(async (response) => {
            if (!response.ok) {
              invalidateCache();
              options.onScopeEvent?.({ reason: "error" });
              resume(Effect.fail(new Error(`desktop_scope_http_${response.status}`)));
              return;
            }
            const body = (await response.json()) as {
              scope?: unknown;
              changed?: unknown;
            };
            if (typeof body?.scope !== "number" || !Number.isSafeInteger(body.scope)) {
              invalidateCache();
              options.onScopeEvent?.({ reason: "error" });
              resume(Effect.fail(new Error("desktop_scope_invalid_body")));
              return;
            }
            // Any scope change or long-poll cycle drops the admission cache (§6.5, §10).
            invalidateCache();
            if (body.scope > latestScope) {
              latestScope = body.scope;
            }
            options.onScopeEvent?.({ reason: "changed", scope: body.scope });
            resume(Effect.succeed(body.scope));
          })
          .catch((error: unknown) => {
            if (abort.signal.aborted) return;
            invalidateCache();
            options.onScopeEvent?.({ reason: "error" });
            resume(Effect.fail(error instanceof Error ? error : new Error("desktop_scope_error")));
          });
        return Effect.sync(() => {
          abort.abort();
        });
      }),
  };

  return {
    admit,
    invalidateCache,
    currentScope: () => latestScope,
    scopeLongPoll,
  };
}
