/**
 * Loopback `127.0.0.1` Desktop Company Connector client (`/company-admission`, `/company-scope`,
 * `/company-redeem`, `/company-ticket-settle`), isolated from RD-7 personal phone connector routes.
 */
// @effect-diagnostics globalFetch:off
// @effect-diagnostics globalDate:off
// @effect-diagnostics globalErrorInEffectFailure:off -- Conforms to DesktopScopeLongPoll.poll: Effect<number, Error>.
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";

import { normalizeLoopbackConnectorOrigin } from "../phone/connectorClient.ts";
import type { DesktopScopeLongPoll } from "../phone/invalidationHub.ts";
import {
  COMPANY_WORK_DOOR_REFUSAL_STATUS,
  COMPANY_WORK_LIMITS,
  companySha256Hex,
  extractUnverifiedCompanyReadAssertion,
  isCompanyAuthority,
  isCompanyClientKind,
  isCompanyMemberRef,
  isCompanyRole,
  isCompanySha256Hex,
  isCompanyUuid,
  isPlainObject,
  type CompanyWorkAuthority,
  type CompanyWorkClientKind,
  type CompanyWorkDesignationRef,
  type CompanyWorkDoorRefusalCode,
  type CompanyWorkEnabledActionKind,
  type CompanyWorkRole,
  type UnverifiedCompanyReadAssertionMeta,
} from "./companyProtocol.ts";

export interface DesktopCompanyAdmissionAnswer {
  readonly admitted: true;
  readonly company: string;
  readonly designation: CompanyWorkDesignationRef;
  readonly env: string;
  readonly sub: string;
  readonly authority: CompanyWorkAuthority;
  readonly client: {
    readonly kind: CompanyWorkClientKind;
    readonly id: string;
    readonly epoch: number;
    readonly jkt: string;
  };
  readonly exp: number;
  readonly scope: number;
}

export interface AdmittedCompanyRequest {
  readonly answer: DesktopCompanyAdmissionAnswer;
  readonly assertion: UnverifiedCompanyReadAssertionMeta;
}

export type CompanyAdmissionOutcome =
  | { readonly ok: true; readonly admitted: AdmittedCompanyRequest }
  | {
      readonly ok: false;
      readonly code: CompanyWorkDoorRefusalCode;
      readonly status: number;
    };

export interface CompanyRedeemRequest {
  readonly kind: CompanyWorkEnabledActionKind;
  readonly ticket: string;
  readonly action: unknown;
  readonly sig: string;
  readonly text?: string | undefined;
  readonly recover?: boolean | undefined;
}

export interface CompanyRedeemAnswer {
  readonly outcome: "redeemed" | "go" | "abandoned";
  readonly ticketId: string;
  readonly actionId: string;
  readonly kind: CompanyWorkEnabledActionKind;
  readonly actor: {
    readonly ref: string;
    readonly role: CompanyWorkRole;
    readonly authority: "reply" | "approve";
  };
  readonly redeemedAt: string;
  readonly actionDigest: string;
  readonly clientId: string;
}

export type CompanyRedeemOutcome =
  | { readonly ok: true; readonly answer: CompanyRedeemAnswer }
  | {
      readonly ok: false;
      readonly code: CompanyWorkDoorRefusalCode;
      readonly status: number;
    };

export type CompanyHostReportedOutcome =
  | "started"
  | "queued"
  | "denied"
  | "stopped"
  | "already_resolved"
  | "not_executed"
  | "failed"
  | "unknown";

export interface CompanyConnectorClientOptions {
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly now?: () => number;
  readonly timeoutMs?: number;
  readonly admissionCacheTtlMs?: number;
  readonly scopePollWaitSeconds?: number;
  readonly onScopeEvent?: (event: {
    readonly reason: "changed" | "error";
    readonly scope?: number;
  }) => void;
}

export interface CompanyConnectorClient {
  readonly admit: (input: { readonly assertion: string }) => Effect.Effect<CompanyAdmissionOutcome>;
  readonly redeem: (input: CompanyRedeemRequest) => Effect.Effect<CompanyRedeemOutcome>;
  readonly settleTicket: (input: {
    readonly ticketId: string;
    readonly hostReportedOutcome: CompanyHostReportedOutcome;
    readonly hostReportedAt: string;
  }) => Effect.Effect<boolean>;
  readonly invalidateCache: () => void;
  readonly currentScope: () => number;
  readonly scopeLongPoll: DesktopScopeLongPoll;
}

function parseAdmissionAnswer(value: unknown): DesktopCompanyAdmissionAnswer | null {
  if (!isPlainObject(value)) return null;
  const designation = value.designation;
  const client = value.client;
  if (
    value.admitted !== true ||
    !isCompanyUuid(value.company) ||
    !isPlainObject(designation) ||
    !isCompanyUuid(designation.id) ||
    typeof designation.epoch !== "number" ||
    !Number.isSafeInteger(designation.epoch) ||
    designation.epoch < 1 ||
    typeof designation.agen !== "number" ||
    !Number.isSafeInteger(designation.agen) ||
    designation.agen < 0 ||
    !isCompanyUuid(value.env) ||
    !isCompanyMemberRef(value.sub) ||
    !isCompanyAuthority(value.authority) ||
    !isPlainObject(client) ||
    !isCompanyClientKind(client.kind) ||
    !isCompanyUuid(client.id) ||
    typeof client.epoch !== "number" ||
    !Number.isSafeInteger(client.epoch) ||
    client.epoch < 1 ||
    typeof client.jkt !== "string" ||
    client.jkt.length === 0 ||
    typeof value.exp !== "number" ||
    !Number.isSafeInteger(value.exp) ||
    value.exp < 0 ||
    typeof value.scope !== "number" ||
    !Number.isSafeInteger(value.scope) ||
    value.scope < 0
  ) {
    return null;
  }
  return {
    admitted: true,
    company: value.company,
    designation: {
      id: designation.id,
      epoch: designation.epoch,
      agen: designation.agen,
    },
    env: value.env,
    sub: value.sub,
    authority: value.authority,
    client: {
      kind: client.kind,
      id: client.id,
      epoch: client.epoch,
      jkt: client.jkt,
    },
    exp: value.exp,
    scope: value.scope,
  };
}

function parseRedeemAnswer(value: unknown): CompanyRedeemAnswer | null {
  if (!isPlainObject(value)) return null;
  const actor = value.actor;
  if (
    (value.outcome !== "redeemed" && value.outcome !== "go" && value.outcome !== "abandoned") ||
    !isCompanyUuid(value.ticketId) ||
    !isCompanyUuid(value.actionId) ||
    (value.kind !== "Reply" && value.kind !== "Deny" && value.kind !== "Stop") ||
    !isPlainObject(actor) ||
    !isCompanyMemberRef(actor.ref) ||
    !isCompanyRole(actor.role) ||
    (actor.authority !== "reply" && actor.authority !== "approve") ||
    typeof value.redeemedAt !== "string" ||
    !isCompanySha256Hex(value.actionDigest) ||
    !isCompanyUuid(value.clientId)
  ) {
    return null;
  }
  return {
    outcome: value.outcome,
    ticketId: value.ticketId,
    actionId: value.actionId,
    kind: value.kind,
    actor: {
      ref: actor.ref,
      role: actor.role,
      authority: actor.authority,
    },
    redeemedAt: value.redeemedAt,
    actionDigest: value.actionDigest,
    clientId: value.clientId,
  };
}

function mapConnectorErrorToDoorRefusal(
  status: number,
  errorCode: string | undefined,
): { readonly code: CompanyWorkDoorRefusalCode; readonly status: number } {
  if (errorCode === "kind_not_enabled") {
    return { code: "kind_not_enabled", status: COMPANY_WORK_DOOR_REFUSAL_STATUS.kind_not_enabled };
  }
  if (errorCode === "body_too_large") {
    return { code: "body_too_large", status: COMPANY_WORK_DOOR_REFUSAL_STATUS.body_too_large };
  }
  if (errorCode === "idempotency_conflict") {
    return {
      code: "idempotency_conflict",
      status: COMPANY_WORK_DOOR_REFUSAL_STATUS.idempotency_conflict,
    };
  }
  if (errorCode === "bad_signature" || status === 400) {
    return { code: "bad_signature", status: COMPANY_WORK_DOOR_REFUSAL_STATUS.bad_signature };
  }
  if (
    errorCode === "authority_changed" ||
    errorCode === "authority_denied" ||
    errorCode === "capability_off" ||
    errorCode === "host_suspended" ||
    errorCode === "host_released" ||
    errorCode === "stale_binding" ||
    errorCode === "expired" ||
    errorCode === "not_yet_valid" ||
    errorCode === "ticket_expired" ||
    errorCode === "ticket_void" ||
    errorCode === "not_member" ||
    errorCode === "no_project" ||
    status === 401 ||
    status === 403 ||
    status === 409 ||
    status === 410
  ) {
    return {
      code: "authority_changed",
      status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_changed,
    };
  }
  return {
    code: "authority_unavailable",
    status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
  };
}

interface AdmissionCacheEntry {
  readonly admitted: AdmittedCompanyRequest;
  readonly expiresAtMs: number;
}

function encodeJsonBody(value: unknown): string {
  return JSON.stringify(value);
}

export function makeCompanyConnectorClient(
  options: CompanyConnectorClientOptions,
): CompanyConnectorClient {
  const origin = normalizeLoopbackConnectorOrigin(options.connectorUrl);
  const bearer = options.connectorToken?.trim() ?? "";
  const requestFetch = options.fetch ?? globalThis.fetch;
  const now = options.now ?? (() => Date.now());
  const timeoutMs = options.timeoutMs ?? COMPANY_WORK_LIMITS.connectorTimeoutMs;
  const admissionCacheTtlMs =
    options.admissionCacheTtlMs ?? COMPANY_WORK_LIMITS.admissionCacheTtlMs;
  const scopePollWaitSeconds = Math.max(
    0,
    Math.min(
      COMPANY_WORK_LIMITS.scopePollMaxWaitSeconds,
      Math.floor(options.scopePollWaitSeconds ?? COMPANY_WORK_LIMITS.scopePollMaxWaitSeconds),
    ),
  );

  let latestScope = 0;
  const cache = new Map<string, AdmissionCacheEntry>();

  const invalidateCache = (): void => {
    cache.clear();
  };

  // Keyed by full assertion SHA-256 + jti + scope so a forged assertion sharing a jti never hits cache.
  const cacheKey = (jti: string, assertionSha256: string, scope: number): string =>
    `${jti}\u0000${assertionSha256}\u0000${scope}`;

  const admit: CompanyConnectorClient["admit"] = ({ assertion }) =>
    Effect.promise(async (): Promise<CompanyAdmissionOutcome> => {
      const assertionMeta = extractUnverifiedCompanyReadAssertion(assertion);
      if (assertionMeta === null) {
        return {
          ok: false,
          code: "bad_signature",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.bad_signature,
        };
      }
      if (origin === null || bearer.length === 0) {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }

      const assertionSha256 = companySha256Hex(assertion);
      const nowMs = now();
      if (latestScope > 0) {
        const key = cacheKey(assertionMeta.jti, assertionSha256, latestScope);
        const cached = cache.get(key);
        if (cached !== undefined) {
          // Zero clock skew past exp (§6.1).
          if (cached.expiresAtMs > nowMs && nowMs < cached.admitted.answer.exp * 1000) {
            return { ok: true, admitted: cached.admitted };
          }
          cache.delete(key);
        }
      }

      let response: Response;
      try {
        response = await requestFetch(`${origin}/company-admission`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${bearer}`,
            "x-atum-company-work-assertion": assertion,
            "content-type": "application/json",
          },
          body: encodeJsonBody({ assertion }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }

      if (response.status !== 200) {
        let errorCode: string | undefined;
        try {
          const errBody = (await response.json()) as { error?: unknown };
          if (typeof errBody?.error === "string") errorCode = errBody.error;
        } catch {
          // Ignore malformed error body; map by HTTP status.
        }
        const mapped = mapConnectorErrorToDoorRefusal(response.status, errorCode);
        return { ok: false, code: mapped.code, status: mapped.status };
      }

      let parsedBody: unknown;
      try {
        parsedBody = await response.json();
      } catch {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }
      const answer = parseAdmissionAnswer(parsedBody);
      if (answer === null) {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }
      if (answer.scope > latestScope) {
        invalidateCache();
        latestScope = answer.scope;
      }

      const admitted: AdmittedCompanyRequest = { answer, assertion: assertionMeta };
      if (admissionCacheTtlMs > 0) {
        const expMs = Math.min(now() + admissionCacheTtlMs, answer.exp * 1000);
        if (expMs > now()) {
          cache.set(cacheKey(assertionMeta.jti, assertionSha256, answer.scope), {
            admitted,
            expiresAtMs: expMs,
          });
        }
      }
      return { ok: true, admitted };
    });

  const redeem: CompanyConnectorClient["redeem"] = (input) =>
    Effect.promise(async (): Promise<CompanyRedeemOutcome> => {
      if (origin === null || bearer.length === 0) {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }
      let response: Response;
      try {
        response = await requestFetch(`${origin}/company-redeem`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: encodeJsonBody({
            kind: input.kind,
            ticket: input.ticket,
            action: input.action,
            sig: input.sig,
            ...(input.text !== undefined ? { text: input.text } : {}),
            ...(input.recover === true ? { recover: true } : {}),
          }),
          signal: AbortSignal.timeout(timeoutMs),
        });
      } catch {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }

      if (response.status !== 200) {
        let errorCode: string | undefined;
        try {
          const errBody = (await response.json()) as { error?: unknown };
          if (typeof errBody?.error === "string") errorCode = errBody.error;
        } catch {
          // Ignore malformed error body.
        }
        const mapped = mapConnectorErrorToDoorRefusal(response.status, errorCode);
        return { ok: false, code: mapped.code, status: mapped.status };
      }

      let parsedBody: unknown;
      try {
        parsedBody = await response.json();
      } catch {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }
      const answer = parseRedeemAnswer(parsedBody);
      if (answer === null) {
        return {
          ok: false,
          code: "authority_unavailable",
          status: COMPANY_WORK_DOOR_REFUSAL_STATUS.authority_unavailable,
        };
      }
      return { ok: true, answer };
    });

  const settleTicket: CompanyConnectorClient["settleTicket"] = (input) =>
    Effect.promise(async (): Promise<boolean> => {
      if (origin === null || bearer.length === 0) return false;
      try {
        const response = await requestFetch(`${origin}/company-ticket-settle`, {
          method: "POST",
          redirect: "error",
          headers: {
            authorization: `Bearer ${bearer}`,
            "content-type": "application/json",
          },
          body: encodeJsonBody(input),
          signal: AbortSignal.timeout(timeoutMs),
        });
        return response.ok;
      } catch {
        return false;
      }
    });

  const scopeLongPoll: DesktopScopeLongPoll = {
    currentScope: () => latestScope,
    pollTimeout: Duration.seconds(scopePollWaitSeconds + 3),
    poll: (afterScope) =>
      Effect.callback<number, Error>((resume) => {
        if (origin === null || bearer.length === 0) {
          invalidateCache();
          resume(Effect.fail(new Error("company_connector_unconfigured")));
          return;
        }
        const abort = new AbortController();
        const url = `${origin}/company-scope?after=${afterScope}&wait=${scopePollWaitSeconds}`;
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
              resume(Effect.fail(new Error(`company_scope_http_${response.status}`)));
              return;
            }
            const body = (await response.json()) as { scope?: unknown; changed?: unknown };
            if (typeof body?.scope !== "number" || !Number.isSafeInteger(body.scope)) {
              invalidateCache();
              options.onScopeEvent?.({ reason: "error" });
              resume(Effect.fail(new Error("company_scope_invalid_body")));
              return;
            }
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
            resume(Effect.fail(error instanceof Error ? error : new Error("company_scope_error")));
          });
        return Effect.sync(() => {
          abort.abort();
        });
      }),
  };

  return {
    admit,
    redeem,
    settleTicket,
    invalidateCache,
    currentScope: () => latestScope,
    scopeLongPoll,
  };
}
