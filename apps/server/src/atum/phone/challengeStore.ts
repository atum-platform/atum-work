// @effect-diagnostics nodeBuiltinImport:off -- 32-byte cryptographic challenge generation for §9.6 approval decisions.
// @effect-diagnostics globalDate:off
import * as NodeCrypto from "node:crypto";
import type { RuntimeRequestId, ThreadId } from "@t3tools/contracts";

import { WORK_PHONE_LIMITS } from "./protocol.ts";
import { phoneViewsEqual, type PhoneViewRevision } from "./viewRevision.ts";

export type PhoneChallengeState = "live" | "consumed" | "expired" | "voided";

export interface IssuedPhoneChallenge {
  readonly challenge: string;
  readonly phoneId: string;
  readonly threadId: ThreadId;
  readonly requestId: RuntimeRequestId;
  readonly evidenceSha256: string | null;
  readonly view: PhoneViewRevision;
  readonly grantGeneration: number;
  readonly scope: number;
  readonly issuedAtMs: number;
  readonly expiresAtMs: number;
  readonly expiresAt: string;
  state: PhoneChallengeState;
}

export type PhoneChallengeValidateResult =
  | { readonly ok: true; readonly record: IssuedPhoneChallenge }
  | { readonly ok: false; readonly code: "challenge_expired"; readonly status: 410 }
  | { readonly ok: false; readonly code: "evidence_changed"; readonly status: 409 };

export interface PhoneChallengeStoreOptions {
  readonly now?: () => number;
  readonly ttlMs?: number;
}

export interface PhoneChallengeStore {
  readonly issue: (input: {
    readonly phoneId: string;
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly evidenceSha256: string | null;
    readonly view: PhoneViewRevision;
    readonly grantGeneration: number;
    readonly scope: number;
  }) => {
    readonly challenge: string;
    readonly evidenceSha256: string | null;
    readonly expiresAt: string;
  };
  readonly validateLive: (input: {
    readonly challenge: string;
    readonly phoneId: string;
    readonly threadId: ThreadId;
    readonly requestId: RuntimeRequestId;
    readonly envelopeEvidenceSha256: string | null;
    readonly currentEvidenceSha256: string | null;
    readonly currentView: PhoneViewRevision;
    readonly currentGrantGeneration: number;
    readonly currentScope: number;
  }) => PhoneChallengeValidateResult;
  readonly consume: (challenge: string) => void;
  readonly voidForRequest: (requestId: RuntimeRequestId) => void;
  readonly voidForThread: (threadId: ThreadId) => void;
  readonly voidAll: () => void;
  readonly inspect: (challenge: string) => IssuedPhoneChallenge | undefined;
}

/**
 * Per-process single-use challenge store (§9.6, P1-5): 120 s TTL, supersedes prior challenge for
 * `(phoneId, requestId)`, and voids immediately on resolution, view/scope change, or restart.
 */
export function makePhoneChallengeStore(
  options: PhoneChallengeStoreOptions = {},
): PhoneChallengeStore {
  const now = options.now ?? (() => Date.now());
  const ttlMs = options.ttlMs ?? WORK_PHONE_LIMITS.challengeTtlMs;

  const byToken = new Map<string, IssuedPhoneChallenge>();
  const activeByPhoneRequest = new Map<string, string>();

  const slotKey = (phoneId: string, requestId: RuntimeRequestId): string =>
    `${phoneId}\u0000${requestId}`;

  const pruneStale = (nowMs: number): void => {
    if (byToken.size <= 1_024) return;
    for (const [token, record] of byToken) {
      if (record.state !== "live" || nowMs >= record.expiresAtMs) {
        byToken.delete(token);
      }
    }
  };

  return {
    issue: (input) => {
      const nowMs = now();
      pruneStale(nowMs);
      const slot = slotKey(input.phoneId, input.requestId);
      const previousToken = activeByPhoneRequest.get(slot);
      if (previousToken !== undefined) {
        const previous = byToken.get(previousToken);
        if (previous !== undefined && previous.state === "live") {
          previous.state = "voided";
        }
      }
      const challenge = NodeCrypto.randomBytes(32).toString("base64url");
      const expiresAtMs = nowMs + ttlMs;
      const expiresAt = new Date(expiresAtMs).toISOString();
      const record: IssuedPhoneChallenge = {
        challenge,
        phoneId: input.phoneId,
        threadId: input.threadId,
        requestId: input.requestId,
        evidenceSha256: input.evidenceSha256,
        view: input.view,
        grantGeneration: input.grantGeneration,
        scope: input.scope,
        issuedAtMs: nowMs,
        expiresAtMs,
        expiresAt,
        state: "live",
      };
      byToken.set(challenge, record);
      activeByPhoneRequest.set(slot, challenge);
      return {
        challenge,
        evidenceSha256: record.evidenceSha256,
        expiresAt,
      };
    },

    validateLive: (input) => {
      const record = byToken.get(input.challenge);
      if (record === undefined) {
        return { ok: false, code: "challenge_expired", status: 410 };
      }
      if (
        record.phoneId !== input.phoneId ||
        record.threadId !== input.threadId ||
        record.requestId !== input.requestId
      ) {
        return { ok: false, code: "challenge_expired", status: 410 };
      }
      if (record.state !== "live") {
        return { ok: false, code: "challenge_expired", status: 410 };
      }
      if (now() >= record.expiresAtMs) {
        record.state = "expired";
        return { ok: false, code: "challenge_expired", status: 410 };
      }
      if (
        record.grantGeneration !== input.currentGrantGeneration ||
        record.scope !== input.currentScope ||
        !phoneViewsEqual(record.view, input.currentView)
      ) {
        record.state = "voided";
        return { ok: false, code: "challenge_expired", status: 410 };
      }
      if (
        record.evidenceSha256 !== input.currentEvidenceSha256 ||
        input.envelopeEvidenceSha256 !== input.currentEvidenceSha256
      ) {
        return { ok: false, code: "evidence_changed", status: 409 };
      }
      return { ok: true, record };
    },

    consume: (challenge) => {
      const record = byToken.get(challenge);
      if (record !== undefined && record.state === "live") {
        record.state = "consumed";
      }
    },

    voidForRequest: (requestId) => {
      for (const record of byToken.values()) {
        if (record.requestId === requestId && record.state === "live") {
          record.state = "voided";
        }
      }
    },

    voidForThread: (threadId) => {
      for (const record of byToken.values()) {
        if (record.threadId === threadId && record.state === "live") {
          record.state = "voided";
        }
      }
    },

    voidAll: () => {
      for (const record of byToken.values()) {
        if (record.state === "live") {
          record.state = "voided";
        }
      }
    },

    inspect: (challenge) => byToken.get(challenge),
  };
}
