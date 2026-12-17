import type { OrchestrationV2ProviderFailure } from "@t3tools/contracts";
import type { AcpPromptOutcomeOptions } from "@t3tools/provider-acp/server/adapter";
import { makeProviderFailure } from "@t3tools/provider-core/server/failure";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
import type * as EffectAcpSchema from "effect-acp/compat";

import { watchAntigravityPromptOutcome } from "./AntigravityTurnOutcome.ts";

const MAX_ERROR_PAYLOAD_BYTES = 16_384;
const API_ERROR =
  /Error (\d{3}), Message: ((?:(?!, Status: |Error \d{3}, Message: ).)+), Status: ([A-Z_]+|\d{3}[^,\n]*)/s;
const STATUS_ERROR = /(?<![A-Z_])([A-Z_]+) \(code (\d{3})\): (\P{Cc}+)/u;
const ERROR_JSON_START = /\{\s*"error"\s*:/g;
const decodeVerificationError = Schema.decodeUnknownOption(
  Schema.fromJsonString(
    Schema.Struct({
      error: Schema.Struct({
        code: Schema.Literal(403),
        status: Schema.Literal("PERMISSION_DENIED"),
        details: Schema.Array(Schema.Unknown),
      }),
    }),
  ),
);
const decodeVerificationErrorInfo = Schema.decodeUnknownOption(
  Schema.Struct({
    "@type": Schema.Literal("type.googleapis.com/google.rpc.ErrorInfo"),
    domain: Schema.Literal("cloudcode-pa.googleapis.com"),
    reason: Schema.Literal("VALIDATION_REQUIRED"),
    metadata: Schema.optionalKey(
      Schema.NullOr(Schema.Struct({ validation_url: Schema.optionalKey(Schema.Unknown) })),
    ),
  }),
);
const QUOTA_EXHAUSTED = /\breason"?\s*:\s*"?QUOTA_EXHAUSTED\b/;
const INVALID_THINKING_SIGNATURE =
  /\bmessages\.\d+\.content\.\d+(?:\.thinking\.signature: Field required|: Invalid `signature` in `thinking` block)/;
const RESET_TIMESTAMP = /\bquotaResetTimeStamp"?\s*:\s*"?([^\s\]",}]+)/;
const RESET_DELAY =
  /\bquotaResetDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}])/;
const RETRY_DELAY =
  /\bretryDelay"?\s*:\s*"?((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?=[\s\]",}])/;
const RESETS_IN = /\bResets in ((?:\d+(?:\.\d+)?(?:ns|us|µs|μs|ms|h|m|s))+)(?!\w|\.\d)/;
const GO_DURATION_PART = /(\d+(?:\.\d+)?)(ns|us|µs|μs|ms|h|m|s)/g;
const GO_DURATION_UNIT_MS: Record<string, number> = {
  ns: 1e-6,
  us: 1e-3,
  µs: 1e-3,
  μs: 1e-3,
  ms: 1,
  s: 1_000,
  m: 60_000,
  h: 3_600_000,
};

interface AntigravityTurnFailure {
  readonly failure: OrchestrationV2ProviderFailure;
  readonly threadDisposition: "reusable" | "broken";
  readonly resumeWith?: string;
}

type BasePromptOutcomeCheck = Effect.Success<ReturnType<typeof watchAntigravityPromptOutcome>>;

type AtumPromptOutcomeCheck = (
  result: EffectAcpSchema.PromptResponse,
  options?: AcpPromptOutcomeOptions,
) => Effect.Effect<AntigravityTurnFailure | "completed" | undefined>;

const baseChecks = new WeakMap<AtumPromptOutcomeCheck, BasePromptOutcomeCheck>();

function resetAtFrom(text: string, now: DateTime.Utc | undefined): string | undefined {
  const timestamp = RESET_TIMESTAMP.exec(text)?.[1];
  if (timestamp !== undefined && Option.isSome(DateTime.make(timestamp))) return timestamp;
  const delay =
    RESET_DELAY.exec(text)?.[1] ?? RETRY_DELAY.exec(text)?.[1] ?? RESETS_IN.exec(text)?.[1];
  if (delay === undefined || now === undefined) return undefined;
  let delayMs = 0;
  for (const [, amount, unit] of delay.matchAll(GO_DURATION_PART)) {
    delayMs += Number(amount) * (GO_DURATION_UNIT_MS[unit!] ?? 0);
  }
  return delayMs > 0 ? DateTime.formatIso(DateTime.add(now, { milliseconds: delayMs })) : undefined;
}

function statusError(text: string) {
  const match = STATUS_ERROR.exec(text);
  return match === null ? null : ([match[0], match[2], match[3], match[1]] as const);
}

function balancedJsonObject(text: string, start: number): string | undefined {
  let depth = 0;
  let inString = false;
  let escaped = false;
  for (let i = start; i < text.length; i += 1) {
    const ch = text[i];
    if (inString) {
      if (escaped) {
        escaped = false;
      } else if (ch === "\\") {
        escaped = true;
      } else if (ch === '"') {
        inString = false;
      }
      continue;
    }
    if (ch === '"') {
      inString = true;
    } else if (ch === "{") {
      depth += 1;
    } else if (ch === "}") {
      depth -= 1;
      if (depth === 0) return text.slice(start, i + 1);
    }
  }
  return undefined;
}

function verificationErrorInfo(text: string) {
  for (const match of text.matchAll(ERROR_JSON_START)) {
    const json = balancedJsonObject(text, match.index);
    if (json === undefined) continue;
    const response = Option.getOrUndefined(decodeVerificationError(json));
    if (response === undefined) continue;
    for (const detail of response.error.details) {
      const info = Option.getOrUndefined(decodeVerificationErrorInfo(detail));
      if (info !== undefined) return info;
    }
  }
  return undefined;
}

// Some agy builds emit the error as their entire reply before (or without) logging step 17.
function standaloneBanner(reply: string | undefined): string | undefined {
  const text = reply?.trim();
  if (!text?.startsWith("⚠") || text.length > MAX_ERROR_PAYLOAD_BYTES) return undefined;
  const body = /^⚠\uFE0F? (.+)$/u.exec(text)?.[1];
  if (body === undefined) return undefined;
  if (body.startsWith("agent executor error: ")) return body;
  const match = statusError(body);
  return match?.[0] === body && /^[45]/.test(match[1]!) ? body : undefined;
}

function classifyBannerOrRefusal(
  stopReason: EffectAcpSchema.StopReason,
  standaloneAssistantText: string | undefined,
  now: DateTime.Utc | undefined,
): AntigravityTurnFailure | undefined {
  const errorText =
    stopReason === "end_turn" ? standaloneBanner(standaloneAssistantText) : undefined;
  if (errorText === undefined && stopReason !== "refusal") return undefined;
  const text = errorText ?? "";
  const apiError = API_ERROR.exec(text) ?? statusError(text);
  const reusable = (failure: OrchestrationV2ProviderFailure) =>
    ({ failure, threadDisposition: "reusable" }) as const;
  if (stopReason === "refusal" || QUOTA_EXHAUSTED.test(text)) {
    return reusable(
      makeProviderFailure({
        class: "usage_limit",
        message: "You have reached your Antigravity quota for this period.",
        code: apiError?.[3] ?? "QUOTA_EXHAUSTED",
        retryable: true,
        resetAt: resetAtFrom(text, now) ?? null,
      }),
    );
  }
  if (INVALID_THINKING_SIGNATURE.test(text)) {
    return {
      failure: makeProviderFailure({
        class: "provider_error",
        message:
          "Antigravity's saved conversation can no longer be sent to the model. The next message starts a fresh Antigravity session with this thread's context.",
        code: "INVALID_THINKING_SIGNATURE",
        retryable: true,
      }),
      threadDisposition: "broken",
    };
  }
  const verification = verificationErrorInfo(text);
  if (verification !== undefined) {
    return reusable(
      makeProviderFailure({
        class: "permission_error",
        message: "Verify your Google account, then retry this turn.",
        code: "VALIDATION_REQUIRED",
        retryable: false,
        verificationUrl: verification.metadata?.validation_url,
      }),
    );
  }
  if (apiError === null) {
    return reusable(
      makeProviderFailure({
        class: "provider_error",
        message: "Antigravity stopped this turn because of an error.",
      }),
    );
  }
  const [, httpStatus, message, status] = apiError;
  const rateLimited = httpStatus === "429" || status === "RESOURCE_EXHAUSTED";
  return reusable(
    makeProviderFailure({
      class: rateLimited ? "usage_limit" : "provider_error",
      message: message!.trim(),
      code: status ?? null,
      retryable: rateLimited || Number(httpStatus) >= 500,
      resetAt: resetAtFrom(text, now) ?? null,
    }),
  );
}

/**
 * Fork-only seam wrapping upstream `watchAntigravityPromptOutcome` so standalone
 * Antigravity harness error banners fail the turn even before (or without) a
 * native SQLite step 17 error record, and even when no profile directory is set.
 */
export const watchAtumAntigravityPromptOutcome = Effect.fn("AtumAntigravityTurnOutcome.watch")(
  function* (
    profileDirectory: string | undefined,
    sessionId: string,
    turnStart?: AtumPromptOutcomeCheck,
  ) {
    if (profileDirectory === undefined) {
      const withoutLog: AtumPromptOutcomeCheck = (result, options) =>
        DateTime.now.pipe(
          Effect.map((now) =>
            classifyBannerOrRefusal(
              result.stopReason,
              options?.standaloneAssistantText,
              options?.retired ? undefined : now,
            ),
          ),
        );
      return withoutLog;
    }

    const baseTurnStart = turnStart === undefined ? undefined : baseChecks.get(turnStart);
    const baseCheck = yield* watchAntigravityPromptOutcome(
      profileDirectory,
      sessionId,
      baseTurnStart,
    );

    const check: AtumPromptOutcomeCheck = Effect.fn("AtumAntigravityTurnOutcome.check")(function* (
      result: EffectAcpSchema.PromptResponse,
      options?: AcpPromptOutcomeOptions,
    ) {
      const baseOutcome = yield* baseCheck(
        result,
        options?.retired === undefined ? undefined : { retired: options.retired },
      );
      if (baseOutcome !== undefined && baseOutcome !== "completed") {
        return baseOutcome;
      }
      const now = options?.retired === true ? undefined : yield* DateTime.now;
      const bannerFailure = classifyBannerOrRefusal(
        result.stopReason,
        options?.standaloneAssistantText,
        now,
      );
      return bannerFailure ?? baseOutcome;
    });

    baseChecks.set(check, baseCheck);
    return check;
  },
);
