// @effect-diagnostics-next-line nodeBuiltinImport:off -- Synchronous HMAC-SHA256 cursor signing and verification.
import * as NodeCrypto from "node:crypto";

import { phoneViewsEqual, type PhoneViewRevision } from "./viewRevision.ts";

export type PhoneCursorKind = "list" | "history" | "events";

export interface PhoneCursorPayload<Position = unknown> {
  readonly kind: PhoneCursorKind;
  readonly contract: string;
  readonly macId: string;
  readonly phoneId: string;
  readonly grantGeneration: number;
  readonly view: PhoneViewRevision;
  readonly subject: string;
  readonly position: Position;
}

export interface PhoneCursorVerificationContext {
  readonly expectedKind: PhoneCursorKind;
  readonly contract?: string;
  readonly macId: string;
  readonly phoneId: string;
  readonly grantGeneration: number;
  readonly currentView: PhoneViewRevision;
  readonly subject: string;
}

export type PhoneCursorVerifyResult<Position = unknown> =
  | { readonly ok: true; readonly payload: PhoneCursorPayload<Position> }
  | { readonly ok: false; readonly code: "cursor_stale"; readonly status: 409 };

export const PHONE_DOOR_CONTRACT = "atum.work-phone/1";

export interface PhoneCursorSigner {
  readonly sign: <Position>(payload: PhoneCursorPayload<Position>) => string;
  readonly verify: <Position = unknown>(
    cursor: string,
    context: PhoneCursorVerificationContext,
  ) => PhoneCursorVerifyResult<Position>;
}

function isPhoneViewRevision(value: unknown): value is PhoneViewRevision {
  if (value === null || typeof value !== "object" || Array.isArray(value)) return false;
  const record = value as Record<string, unknown>;
  return (
    typeof record.epoch === "string" &&
    typeof record.settings === "number" &&
    Number.isInteger(record.settings) &&
    typeof record.scope === "number" &&
    Number.isInteger(record.scope) &&
    typeof record.rev === "number" &&
    Number.isInteger(record.rev) &&
    typeof record.vis === "string"
  );
}

/**
 * Per-process HMAC-SHA256 signed cursor codec (§9.4, §6.4).
 * Wrong kind, Mac, phone, grant generation, subject, signature, or view answers 409 cursor_stale
 * BEFORE any lookup, hydration, or replay.
 */
export function makePhoneCursorSigner(
  doorKey: Uint8Array = NodeCrypto.randomBytes(32),
): PhoneCursorSigner {
  const hmac = (encodedPayload: string): Buffer =>
    NodeCrypto.createHmac("sha256", doorKey).update(encodedPayload).digest();

  return {
    sign: (payload) => {
      const encodedPayload = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
      const signature = hmac(encodedPayload).toString("base64url");
      return `${encodedPayload}.${signature}`;
    },
    verify: <Position = unknown>(
      cursor: string,
      context: PhoneCursorVerificationContext,
    ): PhoneCursorVerifyResult<Position> => {
      const stale = { ok: false as const, code: "cursor_stale" as const, status: 409 as const };
      const dotIndex = cursor.indexOf(".");
      if (dotIndex <= 0 || dotIndex !== cursor.lastIndexOf(".")) return stale;
      const encodedPayload = cursor.slice(0, dotIndex);
      const encodedSig = cursor.slice(dotIndex + 1);
      if (encodedPayload.length === 0 || encodedSig.length === 0) return stale;

      const expectedSig = hmac(encodedPayload);
      let actualSig: Buffer;
      try {
        actualSig = Buffer.from(encodedSig, "base64url");
      } catch {
        return stale;
      }
      if (
        actualSig.length !== expectedSig.length ||
        !NodeCrypto.timingSafeEqual(actualSig, expectedSig)
      ) {
        return stale;
      }

      let parsed: unknown;
      try {
        parsed = JSON.parse(Buffer.from(encodedPayload, "base64url").toString("utf8"));
      } catch {
        return stale;
      }
      if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return stale;
      const record = parsed as Record<string, unknown>;
      if (
        record.kind !== context.expectedKind ||
        record.contract !== (context.contract ?? PHONE_DOOR_CONTRACT) ||
        record.macId !== context.macId ||
        record.phoneId !== context.phoneId ||
        record.grantGeneration !== context.grantGeneration ||
        record.subject !== context.subject ||
        !isPhoneViewRevision(record.view)
      ) {
        return stale;
      }
      if (!phoneViewsEqual(record.view, context.currentView)) {
        return stale;
      }

      return {
        ok: true,
        payload: {
          kind: record.kind as PhoneCursorKind,
          contract: record.contract as string,
          macId: record.macId as string,
          phoneId: record.phoneId as string,
          grantGeneration: record.grantGeneration as number,
          view: record.view,
          subject: record.subject as string,
          position: record.position as Position,
        },
      };
    },
  };
}
