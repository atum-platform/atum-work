/** Company-mode fail-closed start gate, bounded queue (8/thread, 3/actor), and pre-start withdrawal (§6.5, §8). */
// @effect-diagnostics globalFetch:off
import {
  type CompanyStartGateRefusalReason,
  type CompanyWorkActor,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2TurnItem,
  type RunId,
  type ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { normalizeLoopbackConnectorOrigin } from "../phone/connectorClient.ts";
import { CompanyMode, type CompanyModeActive } from "./companyMode.ts";

export const COMPANY_QUEUE_MAX_PER_THREAD = 8;
export const COMPANY_QUEUE_MAX_PER_ACTOR = 3;

const DEFAULT_START_GATE_TIMEOUT_MS = 10_000;

export type CompanyStartGateOrigin =
  | {
      readonly kind: "ticket";
      readonly ticket: string;
      readonly actorRef: string | null;
    }
  | {
      readonly kind: "host_local";
    };

export interface CompanyStartGateRequest {
  readonly designation: string;
  readonly designationEpoch: number;
  readonly homeId: string;
  readonly threadId: ThreadId;
  readonly runId: RunId;
  readonly origin: CompanyStartGateOrigin;
}

export type CompanyStartGateDecision =
  | {
      readonly allowed: true;
      readonly reservationId: string;
      readonly grantGeneration?: number | undefined;
    }
  | {
      readonly allowed: false;
      readonly reason: CompanyStartGateRefusalReason;
      readonly detail?: string | undefined;
    };

export interface CompanyStartGateShape {
  readonly authorizeRunStart: (
    request: CompanyStartGateRequest,
  ) => Effect.Effect<CompanyStartGateDecision>;
}

export class CompanyStartGate extends Context.Service<CompanyStartGate, CompanyStartGateShape>()(
  "t3/atum/company/companyStartGate",
) {}

export class CompanyQueueFullError extends Schema.TaggedError<CompanyQueueFullError>()(
  "CompanyQueueFullError",
  {
    code: Schema.Literal("queue_full"),
    status: Schema.Literal(429),
    scope: Schema.Literals(["thread", "actor"]),
    limit: Schema.Number,
    current: Schema.Number,
    threadId: Schema.String,
  },
) {
  override get message(): string {
    return this.scope === "thread"
      ? `queue_full: thread already has ${this.current} queued runs (limit ${this.limit}).`
      : `queue_full: actor already has ${this.current} queued runs on this thread (limit ${this.limit}).`;
  }
}

export class CompanyStartGateDeniedError extends Schema.TaggedError<CompanyStartGateDeniedError>()(
  "CompanyStartGateDeniedError",
  {
    threadId: Schema.String,
    runId: Schema.String,
    reason: Schema.String,
    detail: Schema.optional(Schema.String),
  },
) {
  override get message(): string {
    return this.detail
      ? `Company start gate refused run ${this.runId} (${this.reason}): ${this.detail}`
      : `Company start gate refused run ${this.runId} (${this.reason}).`;
  }
}

/** Stable actor key used to enforce the 3-queued-runs-per-actor bound (§8). */
export function companyQueuedRunActorKey(actor: CompanyWorkActor | undefined): string {
  if (actor === undefined) return "host_local";
  if (actor.ref !== null) return `member:${actor.ref}`;
  return `ticket:${actor.ticket}`;
}

/**
 * Enforce the company-mode queue bound (§8: max 8 queued runs per thread, max 3 per actor).
 * Must be called inside the thread dispatch lock before committing a new queued run.
 */
export function checkCompanyQueueBound(input: {
  readonly threadId: ThreadId;
  readonly runs: ReadonlyArray<
    Pick<OrchestrationV2Run, "status" | "userMessageId" | "companyActor">
  >;
  readonly messages: ReadonlyArray<Pick<OrchestrationV2ConversationMessage, "id" | "companyActor">>;
  readonly incomingActor: CompanyWorkActor | undefined;
}): Effect.Effect<void, CompanyQueueFullError> {
  const queuedRuns = input.runs.filter((run) => run.status === "queued");
  if (queuedRuns.length >= COMPANY_QUEUE_MAX_PER_THREAD) {
    return Effect.fail(
      new CompanyQueueFullError({
        code: "queue_full",
        status: 429,
        scope: "thread",
        limit: COMPANY_QUEUE_MAX_PER_THREAD,
        current: queuedRuns.length,
        threadId: input.threadId,
      }),
    );
  }

  const messageActors = new Map<string, CompanyWorkActor | undefined>();
  for (const message of input.messages) {
    messageActors.set(message.id, message.companyActor);
  }
  const incomingKey = companyQueuedRunActorKey(input.incomingActor);
  let actorQueuedCount = 0;
  for (const run of queuedRuns) {
    const runActor = run.companyActor ?? messageActors.get(run.userMessageId);
    if (companyQueuedRunActorKey(runActor) === incomingKey) {
      actorQueuedCount += 1;
    }
  }
  if (actorQueuedCount >= COMPANY_QUEUE_MAX_PER_ACTOR) {
    return Effect.fail(
      new CompanyQueueFullError({
        code: "queue_full",
        status: 429,
        scope: "actor",
        limit: COMPANY_QUEUE_MAX_PER_ACTOR,
        current: actorQueuedCount,
        threadId: input.threadId,
      }),
    );
  }
  return Effect.void;
}

const VALID_REFUSAL_REASONS: ReadonlySet<string> = new Set([
  "authority_denied",
  "stale_epoch",
  "funding_unavailable",
  "payer_stopped",
  "daily_limit",
  "host_suspended",
  "gate_unavailable",
]);

function parseRefusalReason(raw: unknown): CompanyStartGateRefusalReason {
  if (typeof raw === "string" && VALID_REFUSAL_REASONS.has(raw)) {
    return raw as CompanyStartGateRefusalReason;
  }
  return "gate_unavailable";
}

function parseStartGateResponse(value: unknown): CompanyStartGateDecision {
  if (value === null || typeof value !== "object" || Array.isArray(value)) {
    return {
      allowed: false,
      reason: "gate_unavailable",
      detail: "Desktop start gate returned a non-object response.",
    };
  }
  const record = value as Record<string, unknown>;
  if (record.allowed === true) {
    if (typeof record.reservationId !== "string" || record.reservationId.trim().length === 0) {
      return {
        allowed: false,
        reason: "gate_unavailable",
        detail: "Desktop start gate approval is missing reservationId.",
      };
    }
    const grantGeneration =
      typeof record.grantGeneration === "number" && Number.isSafeInteger(record.grantGeneration)
        ? record.grantGeneration
        : undefined;
    return {
      allowed: true,
      reservationId: record.reservationId.trim(),
      ...(grantGeneration !== undefined ? { grantGeneration } : {}),
    };
  }
  if (record.allowed === false) {
    return {
      allowed: false,
      reason: parseRefusalReason(record.reason ?? record.error),
      ...(typeof record.detail === "string" && record.detail.trim().length > 0
        ? { detail: record.detail.trim() }
        : {}),
    };
  }
  return {
    allowed: false,
    reason: "gate_unavailable",
    detail: "Desktop start gate returned an unrecognized payload.",
  };
}

export interface DesktopCompanyStartGateOptions {
  readonly connectorUrl: string | undefined;
  readonly connectorToken: string | undefined;
  readonly fetch?: typeof globalThis.fetch;
  readonly timeoutMs?: number;
}

async function postCompanyRunOpen(input: {
  readonly origin: string | null;
  readonly token: string;
  readonly fetchImpl: typeof globalThis.fetch;
  readonly request: CompanyStartGateRequest;
  readonly signal: AbortSignal;
}): Promise<CompanyStartGateDecision> {
  if (input.origin === null || input.token.length === 0) {
    return {
      allowed: false,
      reason: "gate_unavailable",
      detail: "Desktop company connector is not configured.",
    };
  }
  try {
    const response = await input.fetchImpl(`${input.origin}/company-run-open`, {
      method: "POST",
      headers: {
        "content-type": "application/json",
        authorization: `Bearer ${input.token}`,
      },
      body: JSON.stringify(input.request),
      signal: input.signal,
    });
    let parsed: unknown = null;
    try {
      parsed = await response.json();
    } catch {
      parsed = null;
    }
    if (!response.ok) {
      if (parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)) {
        const rec = parsed as Record<string, unknown>;
        return {
          allowed: false,
          reason: parseRefusalReason(rec.reason ?? rec.error),
          ...(typeof rec.detail === "string" ? { detail: rec.detail } : {}),
        };
      }
      return {
        allowed: false,
        reason: "gate_unavailable",
        detail: `Desktop start gate HTTP ${response.status}.`,
      };
    }
    return parseStartGateResponse(parsed);
  } catch (cause) {
    return {
      allowed: false,
      reason: "gate_unavailable",
      detail: cause instanceof Error ? cause.message : "Desktop start gate request failed.",
    };
  }
}

/**
 * Default production start gate client calling Desktop's loopback connector `/company-run-open`.
 * Always fails closed on missing config, non-loopback URL, timeout, transport error, or non-2xx.
 */
export function makeDesktopCompanyStartGate(
  options: DesktopCompanyStartGateOptions,
): CompanyStartGateShape {
  const origin = normalizeLoopbackConnectorOrigin(options.connectorUrl);
  const token = options.connectorToken?.trim() ?? "";
  const fetchImpl = options.fetch ?? globalThis.fetch;
  const timeoutMs = options.timeoutMs ?? DEFAULT_START_GATE_TIMEOUT_MS;

  return CompanyStartGate.of({
    authorizeRunStart: Effect.fn("CompanyStartGate.authorizeRunStart")((request) =>
      Effect.promise((signal) =>
        postCompanyRunOpen({
          origin,
          token,
          fetchImpl,
          request,
          signal,
        }),
      ).pipe(
        Effect.timeoutOption(Duration.millis(timeoutMs)),
        Effect.map(
          Option.getOrElse((): CompanyStartGateDecision => ({
            allowed: false,
            reason: "gate_unavailable",
            detail: "Desktop start gate timed out.",
          })),
        ),
      ),
    ),
  });
}

export const layerDesktopCompanyStartGate: Layer.Layer<CompanyStartGate, never, CompanyMode> =
  Layer.effect(
    CompanyStartGate,
    Effect.gen(function* () {
      const companyMode = yield* CompanyMode;
      return makeDesktopCompanyStartGate({
        connectorUrl: companyMode.active?.connectorUrl,
        connectorToken: companyMode.active?.connectorToken,
      });
    }),
  );

export const layerCompanyStartGateTest = (
  authorizeRunStart: CompanyStartGateShape["authorizeRunStart"],
): Layer.Layer<CompanyStartGate> =>
  Layer.succeed(CompanyStartGate, CompanyStartGate.of({ authorizeRunStart }));

/** Evaluate local binding/epoch + Desktop start gate; fails closed if unavailable. */
export const evaluateCompanyRunStartGate = Effect.fn("CompanyStartGate.evaluateRunStart")(
  function* (
    active: CompanyModeActive,
    input: {
      readonly threadId: ThreadId;
      readonly runId: RunId;
      readonly runBinding?: { readonly designation: string; readonly homeId: string } | undefined;
      readonly runDesignationEpoch?: number | undefined;
      readonly actor?: CompanyWorkActor | undefined;
      readonly startGate?: CompanyStartGateShape | undefined;
    },
  ) {
    if (
      input.runBinding !== undefined &&
      (input.runBinding.designation !== active.binding.designation ||
        input.runBinding.homeId !== active.binding.homeId)
    ) {
      return {
        allowed: false,
        reason: "stale_epoch",
        detail: "Run binding does not match active company designation.",
      } satisfies CompanyStartGateDecision;
    }
    if (
      input.runDesignationEpoch !== undefined &&
      input.runDesignationEpoch !== active.designation.epoch
    ) {
      return {
        allowed: false,
        reason: "stale_epoch",
        detail: `Run was created under designation epoch ${input.runDesignationEpoch}, current epoch is ${active.designation.epoch}.`,
      } satisfies CompanyStartGateDecision;
    }
    const resolvedGate =
      input.startGate ?? Option.getOrUndefined(yield* Effect.serviceOption(CompanyStartGate));
    if (resolvedGate === undefined) {
      // Fail closed when company mode is active without a start gate wired.
      return {
        allowed: false,
        reason: "gate_unavailable",
        detail: "Company start gate service is unavailable.",
      } satisfies CompanyStartGateDecision;
    }
    const origin: CompanyStartGateOrigin =
      input.actor !== undefined
        ? {
            kind: "ticket",
            ticket: input.actor.ticket,
            actorRef: input.actor.ref,
          }
        : { kind: "host_local" };
    return yield* resolvedGate
      .authorizeRunStart({
        designation: active.designation.id,
        designationEpoch: active.designation.epoch,
        homeId: active.homeId,
        threadId: input.threadId,
        runId: input.runId,
        origin,
      })
      .pipe(
        Effect.catchCause((cause) =>
          Effect.succeed<CompanyStartGateDecision>({
            allowed: false,
            reason: "gate_unavailable",
            detail: String(cause),
          }),
        ),
      );
  },
);

/** Build the terminal `withdrawn` turn item emitted when a queued run is refused at its start gate (§6.5 & §8). */
export function buildCompanyWithdrawnTurnItem(input: {
  readonly run: Pick<OrchestrationV2Run, "id" | "threadId" | "rootNodeId" | "providerThreadId">;
  readonly ordinal: number;
  readonly now: DateTime.Utc;
  readonly reason: CompanyStartGateRefusalReason;
  readonly detail?: string | undefined;
}): OrchestrationV2TurnItem {
  const message = input.detail
    ? `Queued reply withdrawn before start (${input.reason}): ${input.detail}`
    : `Queued reply withdrawn before start (${input.reason}).`;
  return {
    id: TurnItemId.make(`company-withdrawn:${input.run.id}`),
    threadId: input.run.threadId,
    runId: input.run.id,
    nodeId: input.run.rootNodeId,
    providerThreadId: input.run.providerThreadId,
    providerTurnId: null,
    nativeItemRef: null,
    parentItemId: null,
    ordinal: input.ordinal,
    status: "cancelled",
    title: "Withdrawn before start",
    startedAt: input.now,
    completedAt: input.now,
    updatedAt: input.now,
    type: "system_notice",
    message,
    level: "warning",
    companyWithdrawn: {
      reason: input.reason,
      ...(input.detail !== undefined ? { detail: input.detail } : {}),
    },
  };
}
