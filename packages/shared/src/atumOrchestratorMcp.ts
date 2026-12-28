import {
  AgentChatFileAttachment,
  ChatImageAttachment,
  IsoDateTime,
  MessageId,
  ModelSelection,
  NonNegativeInt,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadRun,
  OrchestratorMcpThreadSendInput,
  OrchestratorMcpThreadSendResult,
  OrchestratorMcpThreadTimelineItem,
  OrchestratorMcpThreadWaitInput,
  OrchestratorMcpThreadWaitResult,
  RunId,
  TurnItemId,
} from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Struct from "effect/Struct";

export const OrchestratorMcpThreadServers = Schema.Array(
  Schema.Struct({
    name: Schema.String.check(Schema.isPattern(/^[a-z][a-z0-9-]{0,47}$/)),
    url: Schema.String.check(Schema.isMaxLength(2048)),
    headersRef: Schema.String.check(Schema.isPattern(/^[A-Za-z0-9_-]{1,48}$/)),
    toolTimeoutMs: Schema.optional(
      Schema.Int.check(Schema.isBetween({ minimum: 1000, maximum: 7_200_000 })),
    ),
  }),
).check(Schema.isMaxLength(4));
export type OrchestratorMcpThreadServers = typeof OrchestratorMcpThreadServers.Type;

// Screenshot provenance stays in app metadata, outside the model tool schema.
export const McpAttachmentInput = Schema.Union([
  ChatImageAttachment.mapFields(Struct.omit(["source"])),
  AgentChatFileAttachment,
]);
export const MCP_TURN_MAX_ATTACHMENTS = 8;
export const McpTurnAttachments = Schema.Array(McpAttachmentInput).check(
  Schema.isMaxLength(MCP_TURN_MAX_ATTACHMENTS),
);

export const AtumOrchestratorMcpThreadRun = Schema.Struct({
  ...OrchestratorMcpThreadRun.fields,
  predecessorRunId: Schema.optional(RunId),
  recoveryOfRunId: Schema.optional(RunId),
});
export type AtumOrchestratorMcpThreadRun = typeof AtumOrchestratorMcpThreadRun.Type;

export const AtumOrchestratorMcpThreadTimelineItem = Schema.Struct({
  ...OrchestratorMcpThreadTimelineItem.fields,
  phase: Schema.optional(Schema.Literals(["commentary", "partial_answer", "final_answer"])),
});
export type AtumOrchestratorMcpThreadTimelineItem =
  typeof AtumOrchestratorMcpThreadTimelineItem.Type;

export const AtumOrchestratorMcpThreadReadResult = Schema.Struct({
  ...OrchestratorMcpThreadReadResult.fields,
  items: Schema.Array(AtumOrchestratorMcpThreadTimelineItem),
});
export type AtumOrchestratorMcpThreadReadResult = typeof AtumOrchestratorMcpThreadReadResult.Type;

export const AtumOrchestratorMcpThreadSendInput = Schema.Struct({
  ...OrchestratorMcpThreadSendInput.fields,
  // Only the owner relay can send these. Keep the advertised shape compact and decode
  // with the same upload reference schema used for thread launch.
  attachments: Schema.optional(
    Schema.Array(Schema.Record(Schema.String, Schema.Unknown))
      .check(Schema.isMaxLength(MCP_TURN_MAX_ATTACHMENTS))
      .annotate({ description: "Owner relay only." })
      .pipe(Schema.decodeTo(McpTurnAttachments)),
  ),
  mcpServers: Schema.optional(OrchestratorMcpThreadServers),
  cloudBrowserRelay: Schema.optional(Schema.Literal(true)),
  ensureModelSelection: Schema.optional(
    Schema.Record(Schema.String, Schema.Unknown).pipe(Schema.decodeTo(ModelSelection)),
  ),
  returnNextPosition: Schema.optional(Schema.Boolean),
});
export type AtumOrchestratorMcpThreadSendInput = typeof AtumOrchestratorMcpThreadSendInput.Type;

export const AtumOrchestratorMcpThreadSendResult = Schema.Struct({
  ...OrchestratorMcpThreadSendResult.fields,
  modelSelection: Schema.optional(ModelSelection),
  nextPosition: Schema.optional(Schema.NullOr(NonNegativeInt)),
});
export type AtumOrchestratorMcpThreadSendResult = typeof AtumOrchestratorMcpThreadSendResult.Type;

export const OrchestratorMcpThreadWaitFinalMessage = Schema.Struct({
  itemId: TurnItemId,
  messageId: Schema.NullOr(MessageId),
  runId: Schema.NullOr(RunId),
  position: NonNegativeInt,
  text: Schema.String,
  textTruncated: Schema.Boolean,
  nextTextOffset: Schema.NullOr(NonNegativeInt),
  updatedAt: IsoDateTime,
});
export type OrchestratorMcpThreadWaitFinalMessage =
  typeof OrchestratorMcpThreadWaitFinalMessage.Type;

export const AtumOrchestratorMcpThreadWaitInput = Schema.Struct({
  ...OrchestratorMcpThreadWaitInput.fields,
  wakeOnInterimAfterPosition: Schema.optional(Schema.Int.check(Schema.isGreaterThanOrEqualTo(-1))),
  includeInterims: Schema.optional(Schema.Boolean),
  includeFinalMessage: Schema.optional(Schema.Boolean),
});
export type AtumOrchestratorMcpThreadWaitInput = typeof AtumOrchestratorMcpThreadWaitInput.Type;

export const AtumOrchestratorMcpThreadWaitResult = Schema.Struct({
  ...OrchestratorMcpThreadWaitResult.fields,
  wokeOnInterim: Schema.optional(Schema.Boolean),
  interims: Schema.optional(Schema.Array(AtumOrchestratorMcpThreadTimelineItem)),
  nextPosition: Schema.optional(Schema.NullOr(NonNegativeInt)),
  finalMessage: Schema.optional(Schema.NullOr(OrchestratorMcpThreadWaitFinalMessage)),
});
export type AtumOrchestratorMcpThreadWaitResult = typeof AtumOrchestratorMcpThreadWaitResult.Type;

export const AtumOrchestratorMcpCapabilitiesResult = Schema.Struct({
  ...OrchestratorMcpCapabilitiesResult.fields,
  features: Schema.Struct({
    ...OrchestratorMcpCapabilitiesResult.fields.features.fields,
    nativeOwnerAttachmentSend: Schema.optional(Schema.Boolean),
    atomicSendEnsureModel: Schema.optional(Schema.Boolean),
    inlineWaitResponse: Schema.optional(Schema.Boolean),
    crossSessionLaunchIdempotency: Schema.optional(Schema.Boolean),
    loopbackBootstrapAuth: Schema.optional(Schema.Boolean),
  }),
});
export type AtumOrchestratorMcpCapabilitiesResult =
  typeof AtumOrchestratorMcpCapabilitiesResult.Type;

export const AtumOnlyMcpFailureCode = Schema.Literals([
  "thread_mcp_attachment_denied",
  "thread_mcp_cloud_browser_required",
  "thread_mcp_update_busy",
  "thread_mcp_fresh_context_required",
]);
export type AtumOnlyMcpFailureCode = typeof AtumOnlyMcpFailureCode.Type;

export type AtumOrchestratorMcpFailureCode =
  | OrchestratorMcpFailure["code"]
  | AtumOnlyMcpFailureCode;

/**
 * Extended failure class used for Atum-only MCP failure codes so upstream
 * `packages/contracts/src/orchestratorMcp.ts` stays byte-identical to `v0.1.17`.
 */
export class AtumOrchestratorMcpFailure extends Schema.TaggedError<AtumOrchestratorMcpFailure>()(
  "OrchestratorMcpFailure",
  {
    code: AtumOnlyMcpFailureCode,
    message: Schema.String,
  },
) {}

export const AtumOrUpstreamOrchestratorMcpFailure = Schema.Union([
  OrchestratorMcpFailure,
  AtumOrchestratorMcpFailure,
]);
export type AtumOrUpstreamOrchestratorMcpFailure =
  | OrchestratorMcpFailure
  | AtumOrchestratorMcpFailure;

const isUpstreamFailure = Schema.is(OrchestratorMcpFailure);
const isAtumOnlyFailure = Schema.is(AtumOrchestratorMcpFailure);

export const isAnyOrchestratorMcpFailure = (
  value: unknown,
): value is AtumOrUpstreamOrchestratorMcpFailure =>
  isUpstreamFailure(value) || isAtumOnlyFailure(value);

export const makeAtumOrchestratorMcpFailure = (
  code: AtumOnlyMcpFailureCode,
  message: string,
): OrchestratorMcpFailure =>
  new AtumOrchestratorMcpFailure({ code, message }) as unknown as OrchestratorMcpFailure;
