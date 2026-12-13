import type {
  OrchestrationV2ConversationMessage,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  RuntimeRequestId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import { encodeEvidenceForPhone, type WirePhoneApprovalEvidence } from "./approvalEvidence.ts";
import { isQuestionAnswerableOnPhone } from "./questionSupport.ts";
import type { PhoneOwnerIntakeKind, StoredApprovalEvidence } from "./phoneStore.ts";
import type { PhoneRowSummary } from "./visibilityEligibility.ts";

export interface WirePhoneDiff {
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
}

export interface WirePhonePendingSummary {
  readonly id: string;
  readonly kind: "approval" | "question";
  readonly createdAt: string;
}

export interface WirePhoneRow {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly branch: string | null;
  readonly state: "needs_you" | "running" | "failed" | "idle";
  readonly steps: number;
  readonly elapsedMs: number;
  readonly updatedAt: string;
  readonly diff: WirePhoneDiff | null;
  readonly pending: WirePhonePendingSummary | null;
  readonly pendingCount: number;
}

export interface WirePhoneMessageItem {
  readonly id: string;
  readonly at: string;
  readonly type: "message";
  readonly role: "owner" | "assistant";
  readonly text: string;
}

export type WirePhoneWorkKind =
  | "command"
  | "file_change"
  | "file_read"
  | "search"
  | "tool"
  | "plan"
  | "subagent"
  | "other";

export type WirePhoneWorkStatus = "running" | "done" | "failed";

export interface WirePhoneWorkItem {
  readonly id: string;
  readonly at: string;
  readonly type: "work";
  readonly kind: WirePhoneWorkKind;
  readonly status: WirePhoneWorkStatus;
}

export interface WirePhoneQuestionOption {
  readonly index: number;
  readonly label: string;
  readonly description: string;
}

export interface WirePhoneQuestion {
  readonly id: string;
  readonly header: string;
  readonly prompt: string;
  readonly multiSelect: boolean;
  readonly required: boolean;
  readonly allowCustom: boolean;
  readonly options: ReadonlyArray<WirePhoneQuestionOption>;
}

export type WirePhoneRequestDecision = "allow_once" | "deny" | "other" | null;
export type WirePhoneRequestResolver = "this_phone" | "elsewhere" | null;
export type WirePhoneRequestDelivery = "pending" | "delivered" | "failed" | "unknown" | null;

export interface WirePhoneRequestRemote {
  readonly allow: boolean;
  readonly deny: boolean;
  readonly answer: boolean;
  readonly reason: "review_on_mac" | "not_granted" | null;
}

export interface WirePhoneRequestItem {
  readonly id: string;
  readonly at: string;
  readonly type: "request";
  readonly kind: "approval" | "question";
  readonly status: "pending" | "resolved" | "expired" | "cancelled";
  readonly decision: WirePhoneRequestDecision;
  readonly resolver: WirePhoneRequestResolver;
  readonly delivery: WirePhoneRequestDelivery;
  readonly evidence: WirePhoneApprovalEvidence | null;
  readonly questions: ReadonlyArray<WirePhoneQuestion> | null;
  readonly remote: WirePhoneRequestRemote;
}

export type WirePhoneItem = WirePhoneMessageItem | WirePhoneWorkItem | WirePhoneRequestItem;

export type WirePhoneEvent =
  | { readonly seq: number; readonly item: WirePhoneItem }
  | { readonly seq: number; readonly row: WirePhoneRow };

export interface WirePhoneGranted {
  readonly reply: boolean;
  readonly decide: boolean;
}

/**
 * Strict allowlist Row serializer (§9.2, §9.3).
 * Builds a fresh object with ONLY the exact allowlisted keys.
 */
export function projectPhoneRow(input: {
  readonly summary: PhoneRowSummary;
  readonly projectName: string;
  readonly elapsedMs?: number;
  readonly diff?: WirePhoneDiff | null;
}): WirePhoneRow {
  const { summary, projectName } = input;
  const diff =
    input.diff === null || input.diff === undefined
      ? null
      : {
          files: input.diff.files,
          additions: input.diff.additions,
          deletions: input.diff.deletions,
        };
  const pending: WirePhonePendingSummary | null =
    summary.pending === null
      ? null
      : {
          id: String(summary.pending.id),
          kind: summary.pending.kind,
          createdAt: summary.pending.createdAt,
        };
  return {
    id: String(summary.id),
    title: summary.title,
    project: projectName,
    branch: summary.branch,
    state: summary.state,
    steps: summary.itemCount,
    elapsedMs: Math.max(0, Math.floor(input.elapsedMs ?? 0)),
    updatedAt: summary.updatedAt,
    diff,
    pending,
    pendingCount: summary.pendingCount,
  };
}

/**
 * Positive owner-intake check (§6.7, §9.3).
 * Owner text is shown ONLY with a server-written `ownerIntake` stamp (`owner_view` | `atum_phone`),
 * `createdBy: "user"`, and none of notification, scheduledTaskId, senderThreadId, linkedSender,
 * delegatedCompletion, guest origin, or workflow-script markers.
 */
export function isEligibleOwnerMessage(
  message: OrchestrationV2ConversationMessage,
  ownerIntake: PhoneOwnerIntakeKind | null,
): boolean {
  if (ownerIntake !== "owner_view" && ownerIntake !== "atum_phone") return false;
  if (message.role !== "user") return false;
  if (message.createdBy !== "user") return false;
  if (message.notification !== undefined) return false;
  if (message.scheduledTaskId !== undefined) return false;
  if (message.senderThreadId !== undefined) return false;
  if (message.linkedSender !== undefined) return false;
  if (message.delegatedCompletion !== undefined) return false;
  // Reject guest or workflow-script creation sources even if a row were somehow present.
  const source = String(message.creationSource);
  if (source === "guest" || source === "workflow" || source === "server" || source === "mcp") {
    return false;
  }
  return true;
}

/**
 * Strict assistant-text check (§6.7, §9.3).
 * Assistant text is shown ONLY for `role: "assistant"`, `createdBy: "agent"`, `creationSource: "provider"`.
 */
export function isEligibleAssistantMessage(message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.role === "assistant" &&
    message.createdBy === "agent" &&
    message.creationSource === "provider"
  );
}

function mapWorkStatus(status: OrchestrationV2TurnItem["status"]): WirePhoneWorkStatus {
  if (status === "pending" || status === "running" || status === "waiting") return "running";
  if (status === "failed" || status === "cancelled" || status === "interrupted") return "failed";
  return "done";
}

function mapWorkKind(item: OrchestrationV2TurnItem): WirePhoneWorkKind {
  switch (item.type) {
    case "command_execution":
      return "command";
    case "file_change":
      return "file_change";
    case "file_search":
    case "web_search":
      return "search";
    case "todo_list":
    case "proposed_plan":
      return "plan";
    case "subagent":
      return "subagent";
    case "dynamic_tool": {
      const name = (item.toolName ?? "").toLowerCase();
      if (name === "read" || name === "glob" || name === "ls" || name === "read_file") {
        return "file_read";
      }
      if (name === "grep" || name === "search" || name === "websearch" || name === "webfetch") {
        return "search";
      }
      return "tool";
    }
    default:
      return "other";
  }
}

export function mapNativeApprovalDecision(
  decision: OrchestrationV2RuntimeRequest["decision"],
): WirePhoneRequestDecision {
  if (decision === undefined) return null;
  if (decision === "accept") return "allow_once";
  if (decision === "decline") return "deny";
  return "other";
}

function mapRequestStatus(
  status: OrchestrationV2RuntimeRequest["status"],
): "pending" | "resolved" | "expired" | "cancelled" {
  switch (status) {
    case "pending":
      return "pending";
    case "resolved":
      return "resolved";
    case "expired":
      return "expired";
    case "cancelled":
      return "cancelled";
  }
}

export interface ProjectTurnItemContext {
  readonly sourceThreadId: string;
  readonly messagesBySourceKey: ReadonlyMap<string, OrchestrationV2ConversationMessage>;
  readonly ownerIntakeBySourceKey: ReadonlyMap<string, PhoneOwnerIntakeKind>;
  readonly runtimeRequestsById: ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest>;
  readonly evidenceByRequestId: ReadonlyMap<RuntimeRequestId, StoredApprovalEvidence>;
  readonly questionSupportByRequestId: ReadonlyMap<RuntimeRequestId, boolean>;
  readonly resolvedByThisPhoneRequestIds: ReadonlySet<RuntimeRequestId>;
  readonly deliveryByRequestId: ReadonlyMap<
    RuntimeRequestId,
    Exclude<WirePhoneRequestDelivery, null>
  >;
  readonly granted: WirePhoneGranted;
}

export interface ProjectTurnItemResult {
  readonly item: WirePhoneItem | null;
  readonly omitted: boolean;
}

/**
 * Strict allowlist projection for one turn item (§9.2, §9.3, §6.6, §6.7, §6.9).
 * NEVER leaks raw payload fields, file paths (except canonical approval evidence), diffs,
 * tool inputs/outputs, or unstamped owner messages.
 */
export function projectTurnItemForPhone(
  turnItem: OrchestrationV2TurnItem,
  ctx: ProjectTurnItemContext,
): ProjectTurnItemResult {
  const at = DateTime.formatIso(turnItem.startedAt ?? turnItem.updatedAt);

  if (turnItem.type === "user_message") {
    const key = `${ctx.sourceThreadId}\u0000${turnItem.messageId}`;
    const message = ctx.messagesBySourceKey.get(key);
    const ownerIntake = ctx.ownerIntakeBySourceKey.get(key) ?? null;
    if (message === undefined || !isEligibleOwnerMessage(message, ownerIntake)) {
      return { item: null, omitted: true };
    }
    return {
      item: {
        id: String(turnItem.id),
        at,
        type: "message",
        role: "owner",
        text: message.text,
      },
      omitted: false,
    };
  }

  if (turnItem.type === "assistant_message") {
    const key = `${ctx.sourceThreadId}\u0000${turnItem.messageId}`;
    const message = ctx.messagesBySourceKey.get(key);
    if (message === undefined || !isEligibleAssistantMessage(message)) {
      return { item: null, omitted: true };
    }
    return {
      item: {
        id: String(turnItem.id),
        at,
        type: "message",
        role: "assistant",
        text: message.text,
      },
      omitted: false,
    };
  }

  if (turnItem.type === "approval_request") {
    const req = ctx.runtimeRequestsById.get(turnItem.requestId);
    const status = req === undefined ? "cancelled" : mapRequestStatus(req.status);
    const storedEvidence = ctx.evidenceByRequestId.get(turnItem.requestId) ?? null;
    const wireEvidence = storedEvidence === null ? null : encodeEvidenceForPhone(storedEvidence);
    const isPending = status === "pending" && req?.responseCapability.type === "live";
    const allow = isPending && ctx.granted.decide && wireEvidence !== null;
    const deny = isPending && ctx.granted.decide;
    const reason: "review_on_mac" | "not_granted" | null = !isPending
      ? null
      : !ctx.granted.decide
        ? "not_granted"
        : wireEvidence === null
          ? "review_on_mac"
          : null;
    const resolved = status === "resolved";
    const resolver: WirePhoneRequestResolver = resolved
      ? ctx.resolvedByThisPhoneRequestIds.has(turnItem.requestId)
        ? "this_phone"
        : "elsewhere"
      : null;
    const delivery: WirePhoneRequestDelivery = resolved
      ? (ctx.deliveryByRequestId.get(turnItem.requestId) ?? "unknown")
      : null;
    const decision: WirePhoneRequestDecision = resolved
      ? mapNativeApprovalDecision(req?.decision)
      : null;

    return {
      item: {
        id: String(turnItem.requestId),
        at,
        type: "request",
        kind: "approval",
        status,
        decision,
        resolver,
        delivery,
        evidence: wireEvidence,
        questions: null,
        remote: {
          allow,
          deny,
          answer: false,
          reason,
        },
      },
      omitted: false,
    };
  }

  if (turnItem.type === "user_input_request") {
    const req = ctx.runtimeRequestsById.get(turnItem.requestId);
    const status = req === undefined ? "cancelled" : mapRequestStatus(req.status);
    const markedAnswerable = ctx.questionSupportByRequestId.get(turnItem.requestId) === true;
    const canAnswerShape = isQuestionAnswerableOnPhone({
      markedPhoneAnswerable: markedAnswerable,
      runtimeRequest: req,
      turnItem,
    });
    const isPending = status === "pending";
    const answer = isPending && ctx.granted.reply && canAnswerShape;
    const reason: "review_on_mac" | "not_granted" | null = !isPending
      ? null
      : !ctx.granted.reply
        ? "not_granted"
        : !canAnswerShape
          ? "review_on_mac"
          : null;
    const resolved = status === "resolved";
    const resolver: WirePhoneRequestResolver = resolved
      ? ctx.resolvedByThisPhoneRequestIds.has(turnItem.requestId)
        ? "this_phone"
        : "elsewhere"
      : null;
    const delivery: WirePhoneRequestDelivery = resolved
      ? (ctx.deliveryByRequestId.get(turnItem.requestId) ?? "unknown")
      : null;
    const questions: ReadonlyArray<WirePhoneQuestion> = turnItem.questions.map((q) => ({
      id: q.id,
      header: q.header,
      prompt: q.question,
      multiSelect: q.multiSelect === true,
      required: q.required !== false,
      allowCustom: q.allowCustomAnswer !== false,
      options: q.options.map((opt, index) => ({
        index,
        label: opt.label,
        description: opt.description,
      })),
    }));

    return {
      item: {
        id: String(turnItem.requestId),
        at,
        type: "request",
        kind: "question",
        status,
        decision: null,
        resolver,
        delivery,
        evidence: null,
        questions,
        remote: {
          allow: false,
          deny: false,
          answer,
          reason,
        },
      },
      omitted: false,
    };
  }

  // Notifications / system notices / reasoning / checkpoints / error items:
  // Notifications & errors are omitted from message text; work items emit kind & status ONLY (§9.3).
  if (
    turnItem.type === "notification" ||
    turnItem.type === "reasoning" ||
    turnItem.type === "checkpoint" ||
    turnItem.type === "compaction" ||
    turnItem.type === "handoff" ||
    turnItem.type === "system_notice" ||
    turnItem.type === "error" ||
    turnItem.type === "run_interrupt_request" ||
    turnItem.type === "run_interrupt_result"
  ) {
    return { item: null, omitted: turnItem.type === "notification" };
  }

  return {
    item: {
      id: String(turnItem.id),
      at,
      type: "work",
      kind: mapWorkKind(turnItem),
      status: mapWorkStatus(turnItem.status),
    },
    omitted: false,
  };
}
