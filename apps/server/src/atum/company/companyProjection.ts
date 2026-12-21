/**
 * Strict allowlist wire projections for the Company Door (`/atum/company/v1/*`),
 * enforcing member-erasure redaction and Binding Gate `G-ACP` HOLD (`allow: false`, `answer: false`).
 */
import type {
  CompanyWorkActor,
  OrchestrationV2ConversationMessage,
  OrchestrationV2Run,
  OrchestrationV2RuntimeRequest,
  OrchestrationV2TurnItem,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";

import {
  COMPANY_WORK_LIMITS,
  type CompanyWorkAuthority,
  type CompanyWorkClientKind,
  type CompanyWorkRole,
} from "./companyProtocol.ts";
import type { CompanyRequestResolverRow } from "./companyStore.ts";

export interface WireCompanyDiff {
  readonly files: number;
  readonly additions: number;
  readonly deletions: number;
}

export interface WireCompanyPendingSummary {
  readonly id: string;
  readonly kind: "approval" | "question";
  readonly createdAt: string;
}

export interface WireCompanyRow {
  readonly id: string;
  readonly title: string;
  readonly project: string;
  readonly branch: string | null;
  readonly state: "needs_you" | "running" | "failed" | "idle";
  readonly steps: number;
  readonly elapsedMs: number;
  readonly updatedAt: string;
  readonly diff: WireCompanyDiff | null;
  readonly pending: WireCompanyPendingSummary | null;
  readonly pendingCount: number;
}

export interface CompanyRowSummary {
  readonly id: ThreadId;
  readonly title: string;
  readonly projectId: ProjectId;
  readonly branch: string | null;
  readonly state: "needs_you" | "running" | "failed" | "idle";
  readonly itemCount: number;
  readonly updatedAt: string;
  readonly pending: {
    readonly id: RuntimeRequestId;
    readonly kind: "approval" | "question";
    readonly createdAt: string;
  } | null;
  readonly pendingCount: number;
}

export type WireCompanyWorkKind =
  | "command"
  | "file_change"
  | "file_read"
  | "search"
  | "tool"
  | "plan"
  | "subagent"
  | "other";

export type WireCompanyWorkStatus = "running" | "done" | "failed";
export type WireCompanyRequestDecision = "allow_once" | "deny" | "other" | null;
export type WireCompanyRequestDelivery = "pending" | "delivered" | "failed" | "unknown" | null;

export function mapNativeApprovalDecision(
  decision: OrchestrationV2RuntimeRequest["decision"],
): WireCompanyRequestDecision {
  if (decision === undefined) return null;
  if (decision === "accept") return "allow_once";
  if (decision === "decline") return "deny";
  return "other";
}

function isEligibleAssistantMessage(message: OrchestrationV2ConversationMessage): boolean {
  return (
    message.role === "assistant" &&
    message.createdBy === "agent" &&
    message.creationSource === "provider"
  );
}

export interface WireCompanyActorStamp {
  readonly ref: string | null;
  readonly role: CompanyWorkRole;
  readonly authority: CompanyWorkAuthority;
  readonly via: CompanyWorkClientKind;
  readonly ticket: string;
  readonly stampedAt: string;
}

export type WireCompanyResolver =
  | { readonly ref: string | null; readonly role: CompanyWorkRole }
  | { readonly via: "host_local" }
  | "unknown";

export type WireCompanyMessageItem =
  | {
      readonly id: string;
      readonly at: string;
      readonly type: "message";
      readonly role: "owner" | "assistant";
      readonly text: string;
    }
  | {
      readonly id: string;
      readonly at: string;
      readonly type: "message";
      readonly role: "member";
      readonly actor: WireCompanyActorStamp;
      readonly text: string;
    };

export interface WireCompanyQueuedReplyItem {
  readonly id: string;
  readonly at: string;
  readonly type: "queued_reply";
  readonly state: "queued" | "withdrawn";
  readonly actor: WireCompanyActorStamp;
  readonly text: string;
}

export interface WireCompanyWorkItem {
  readonly id: string;
  readonly at: string;
  readonly type: "work";
  readonly kind: WireCompanyWorkKind;
  readonly status: WireCompanyWorkStatus;
}

export type WireCompanyRequestItem =
  | {
      readonly id: string;
      readonly at: string;
      readonly type: "request";
      readonly kind: "approval";
      readonly status: "pending";
      readonly decision: null;
      readonly resolver: null;
      readonly delivery: null;
      readonly remote:
        | {
            readonly allow: false;
            readonly deny: true;
            readonly answer: false;
            readonly reason: "review_on_host";
          }
        | {
            readonly allow: false;
            readonly deny: false;
            readonly answer: false;
            readonly reason: "not_granted";
          };
    }
  | {
      readonly id: string;
      readonly at: string;
      readonly type: "request";
      readonly kind: "question";
      readonly status: "pending";
      readonly decision: null;
      readonly resolver: null;
      readonly delivery: null;
      readonly remote: {
        readonly allow: false;
        readonly deny: false;
        readonly answer: false;
        readonly reason: "review_on_host";
      };
    }
  | {
      readonly id: string;
      readonly at: string;
      readonly type: "request";
      readonly kind: "approval" | "question";
      readonly status: "resolved" | "expired" | "cancelled";
      readonly decision: WireCompanyRequestDecision;
      readonly resolver: WireCompanyResolver | null;
      readonly delivery: WireCompanyRequestDelivery;
      readonly remote: {
        readonly allow: false;
        readonly deny: false;
        readonly answer: false;
        readonly reason: null;
      };
    };

export type WireCompanyItem =
  | WireCompanyMessageItem
  | WireCompanyQueuedReplyItem
  | WireCompanyWorkItem
  | WireCompanyRequestItem;

export type WireCompanyEvent =
  | { readonly seq: number; readonly item: WireCompanyItem }
  | { readonly seq: number; readonly row: WireCompanyRow };

export interface WireCompanyDiffFile {
  readonly path: string;
  readonly additions: number;
  readonly deletions: number;
}

export function formatUtcRfc3339(date: DateTime.Utc | string): string {
  const iso = typeof date === "string" ? date : DateTime.formatIso(date);
  return iso.replace(/\.000Z$/u, "Z");
}

/** Redact erased member attribution on a `CompanyWorkActor` stamp (`ref: null`). */
export function projectCompanyActorStamp(
  actor: CompanyWorkActor,
  erasedMembers: ReadonlySet<string> | null,
): WireCompanyActorStamp {
  const ref = actor.ref !== null && erasedMembers?.has(actor.ref) !== false ? null : actor.ref;
  const role: CompanyWorkRole =
    actor.role === "owner" || actor.role === "admin" || actor.role === "member"
      ? actor.role
      : "member";
  const via: CompanyWorkClientKind = actor.via === "ios" ? "ios" : "desktop";
  return {
    ref,
    role,
    authority: actor.authority,
    via,
    ticket: actor.ticket,
    stampedAt: formatUtcRfc3339(actor.stampedAt),
  };
}

/** Resolve and redact the `resolver` field for a settled approval/question request. */
export function resolveCompanyRequestResolver(input: {
  readonly requestStatus: OrchestrationV2RuntimeRequest["status"];
  readonly recordedResolver: CompanyRequestResolverRow | undefined;
  readonly erasedMembers: ReadonlySet<string> | null;
}): WireCompanyResolver | null {
  if (input.requestStatus !== "resolved") return null;
  if (input.recordedResolver !== undefined) {
    const rawRef = input.recordedResolver.actorRef;
    const ref = rawRef !== null && input.erasedMembers?.has(rawRef) !== false ? null : rawRef;
    return {
      ref,
      role: input.recordedResolver.actorRole,
    };
  }
  return { via: "host_local" };
}

/** Strict allowlist Row serializer matching `spec/company-work/v1` `row` schema. */
export function projectCompanyRow(input: {
  readonly summary: CompanyRowSummary;
  readonly projectName: string;
  readonly elapsedMs?: number;
  readonly diff?: WireCompanyDiff | null;
}): WireCompanyRow {
  const { summary, projectName } = input;
  const diff =
    input.diff === null || input.diff === undefined
      ? null
      : {
          files: input.diff.files,
          additions: input.diff.additions,
          deletions: input.diff.deletions,
        };
  const pending: WireCompanyPendingSummary | null =
    summary.pending === null
      ? null
      : {
          id: String(summary.pending.id),
          kind: summary.pending.kind,
          createdAt: summary.pending.createdAt,
        };
  const row: WireCompanyRow = {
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
  // Enforce the exact `row` union invariant: `needs_you` has non-null `pending` & `pendingCount >= 1`;
  // other states have `pending: null` & `pendingCount: 0`.
  if (row.state === "needs_you" && (row.pending === null || row.pendingCount < 1)) {
    return {
      ...row,
      state: "idle",
      pending: null,
      pendingCount: 0,
    };
  }
  if (row.state !== "needs_you" && (row.pending !== null || row.pendingCount !== 0)) {
    return {
      ...row,
      pending: null,
      pendingCount: 0,
    };
  }
  return row;
}

function mapWorkStatus(status: OrchestrationV2TurnItem["status"]): WireCompanyWorkStatus {
  if (status === "pending" || status === "running" || status === "waiting") return "running";
  if (status === "failed" || status === "cancelled" || status === "interrupted") return "failed";
  return "done";
}

function mapWorkKind(item: OrchestrationV2TurnItem): WireCompanyWorkKind {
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

function isEligibleCompanyHostOwnerMessage(message: OrchestrationV2ConversationMessage): boolean {
  if (message.role !== "user" || message.createdBy !== "user") return false;
  if (message.notification !== undefined) return false;
  if (message.scheduledTaskId !== undefined) return false;
  if (message.senderThreadId !== undefined) return false;
  if (message.linkedSender !== undefined) return false;
  if (message.delegatedCompletion !== undefined) return false;
  const source = String(message.creationSource);
  if (source === "guest" || source === "workflow" || source === "server" || source === "mcp") {
    return false;
  }
  return true;
}

export interface ProjectCompanyTurnItemContext {
  readonly sourceThreadId: string;
  readonly messagesBySourceKey: ReadonlyMap<string, OrchestrationV2ConversationMessage>;
  readonly runsById: ReadonlyMap<string, OrchestrationV2Run>;
  readonly runtimeRequestsById: ReadonlyMap<RuntimeRequestId, OrchestrationV2RuntimeRequest>;
  readonly resolversByRequestId: ReadonlyMap<RuntimeRequestId, CompanyRequestResolverRow>;
  readonly deliveryByRequestId: ReadonlyMap<
    RuntimeRequestId,
    Exclude<WireCompanyRequestDelivery, null>
  >;
  readonly erasedMembers: ReadonlySet<string> | null;
  readonly callerAuthority: CompanyWorkAuthority;
}

// W1a persists the run and message before a queued turn gets a timeline item.
export function projectCompanyQueuedReply(
  run: OrchestrationV2Run,
  message: OrchestrationV2ConversationMessage,
  erasedMembers: ReadonlySet<string> | null,
  id: string = message.id,
): WireCompanyQueuedReplyItem | null {
  const actor = message.companyActor ?? run.companyActor;
  if (
    !actor ||
    run.userMessageId !== message.id ||
    (run.status !== "queued" && run.companyWithdrawn === undefined)
  )
    return null;
  return {
    id,
    at: formatUtcRfc3339(message.createdAt),
    type: "queued_reply",
    state: run.companyWithdrawn === undefined ? "queued" : "withdrawn",
    actor: projectCompanyActorStamp(actor, erasedMembers),
    text: message.text.slice(0, COMPANY_WORK_LIMITS.replyTextMaxUtf8Bytes),
  };
}

export function projectTurnItemForCompany(
  turnItem: OrchestrationV2TurnItem,
  ctx: ProjectCompanyTurnItemContext,
): { readonly item: WireCompanyItem | null; readonly omitted: boolean } {
  const at = formatUtcRfc3339(turnItem.startedAt ?? turnItem.updatedAt);

  if (turnItem.type === "user_message") {
    const key = `${ctx.sourceThreadId}\u0000${turnItem.messageId}`;
    const message = ctx.messagesBySourceKey.get(key);
    if (message === undefined) {
      return { item: null, omitted: true };
    }
    const run = ctx.runsById.get(String(turnItem.runId));
    const queued = run && projectCompanyQueuedReply(run, message, ctx.erasedMembers, turnItem.id);
    if (queued) return { item: queued, omitted: false };
    const actor =
      message.companyActor ?? (run?.userMessageId === message.id ? run.companyActor : undefined);
    if (actor !== undefined) {
      const redactedActor = projectCompanyActorStamp(actor, ctx.erasedMembers);
      return {
        item: {
          id: String(turnItem.id),
          at,
          type: "message",
          role: "member",
          actor: redactedActor,
          text: message.text,
        },
        omitted: false,
      };
    }
    if (!isEligibleCompanyHostOwnerMessage(message)) {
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
    const status = req === undefined ? "cancelled" : req.status;
    if (status === "pending") {
      const canDeny = ctx.callerAuthority === "reply" || ctx.callerAuthority === "approve";
      return {
        item: {
          id: String(turnItem.requestId),
          at,
          type: "request",
          kind: "approval",
          status: "pending",
          decision: null,
          resolver: null,
          delivery: null,
          remote: canDeny
            ? { allow: false, deny: true, answer: false, reason: "review_on_host" }
            : { allow: false, deny: false, answer: false, reason: "not_granted" },
        },
        omitted: false,
      };
    }
    const resolved = status === "resolved";
    const resolver = resolveCompanyRequestResolver({
      requestStatus: status,
      recordedResolver: ctx.resolversByRequestId.get(turnItem.requestId),
      erasedMembers: ctx.erasedMembers,
    });
    const delivery: WireCompanyRequestDelivery = resolved
      ? (ctx.deliveryByRequestId.get(turnItem.requestId) ?? "unknown")
      : null;
    const decision: WireCompanyRequestDecision = resolved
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
        remote: {
          allow: false,
          deny: false,
          answer: false,
          reason: null,
        },
      },
      omitted: false,
    };
  }

  if (turnItem.type === "user_input_request") {
    const req = ctx.runtimeRequestsById.get(turnItem.requestId);
    const status = req === undefined ? "cancelled" : req.status;
    if (status === "pending") {
      // Pending questions are ALWAYS host-only in v1 (G-ACP HOLD / Answer disabled).
      return {
        item: {
          id: String(turnItem.requestId),
          at,
          type: "request",
          kind: "question",
          status: "pending",
          decision: null,
          resolver: null,
          delivery: null,
          remote: {
            allow: false,
            deny: false,
            answer: false,
            reason: "review_on_host",
          },
        },
        omitted: false,
      };
    }
    const resolved = status === "resolved";
    const resolver = resolveCompanyRequestResolver({
      requestStatus: status,
      recordedResolver: ctx.resolversByRequestId.get(turnItem.requestId),
      erasedMembers: ctx.erasedMembers,
    });
    const delivery: WireCompanyRequestDelivery = resolved
      ? (ctx.deliveryByRequestId.get(turnItem.requestId) ?? "unknown")
      : null;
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
        remote: {
          allow: false,
          deny: false,
          answer: false,
          reason: null,
        },
      },
      omitted: false,
    };
  }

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

/**
 * Parse unified diff text into per-file `{ path, additions, deletions }` summaries
 * conforming to `door.diff.response` (`files` array).
 */
export function parseUnifiedDiffFiles(diffText: string): ReadonlyArray<WireCompanyDiffFile> {
  if (diffText.length === 0) return [];
  const files: Array<{ path: string; additions: number; deletions: number }> = [];
  let current: { path: string; additions: number; deletions: number } | null = null;
  const lines = diffText.split(/\r?\n/u);
  for (const line of lines) {
    if (line.startsWith("diff --git ")) {
      const match = /^diff --git a\/(.+) b\/(.+)$/u.exec(line);
      if (match?.[2]) {
        current = { path: match[2], additions: 0, deletions: 0 };
        files.push(current);
      }
      continue;
    }
    if (line.startsWith("+++ ")) {
      const rawPath = line.slice(4).trim();
      const normalized = rawPath.startsWith("b/") ? rawPath.slice(2) : rawPath;
      if (normalized !== "/dev/null" && normalized.length > 0) {
        if (current === null) {
          current = { path: normalized, additions: 0, deletions: 0 };
          files.push(current);
        } else if (current.path !== normalized) {
          current.path = normalized;
        }
      }
      continue;
    }
    if (line.startsWith("--- ")) {
      continue;
    }
    if (current !== null) {
      if (line.startsWith("+")) {
        current.additions += 1;
      } else if (line.startsWith("-")) {
        current.deletions += 1;
      }
    }
  }
  return files;
}
