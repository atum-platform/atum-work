/**
 * Company Door core service (`/atum/company/v1/*`) and loopback-only host control operations
 * (`identity`, `countersign`, `member-erased`), enforcing `G-ACP` HOLD (`allowOnce: false`).
 */
// oxlint-disable effecttsgo/global-date -- View-token issuance uses wall-clock timestamps.
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Per-process UUID epoch for view tokens.
import * as NodeCrypto from "node:crypto";
import {
  CommandId,
  MessageId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  type CompanyWorkActor,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
  type ProjectId,
} from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Schema from "effect/Schema";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import { selectShellItemCounts } from "./companyShellItemCounts.ts";
import type { CompanySigningKey } from "./companySigningKey.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { sendToThreadWithCompanyActor } from "../workThreadManagementWrapper.ts";
import { buildBoundedThreadProjection } from "../../orchestration-v2/threadHistoryPaging.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ServerSettings from "../../serverSettings.ts";
import {
  computeCompanyVisibilityRowsHash,
  makeCompanyInvalidationHub,
  type CanonicalCompanyVisibilityRowInput,
  type CompanyInvalidationHub,
} from "./companyInvalidationHub.ts";
import type {
  AdmittedCompanyRequest,
  CompanyConnectorClient,
  CompanyHostReportedOutcome,
} from "./companyConnectorClient.ts";
import type { CompanyModeActive } from "./companyMode.ts";
import { companyBindingMatches, isPathInsideCompanyRoot } from "./companyProjectGuard.ts";
import {
  formatUtcRfc3339,
  mapNativeApprovalDecision,
  parseUnifiedDiffFiles,
  projectCompanyRow,
  projectCompanyQueuedReply,
  projectTurnItemForCompany,
  resolveCompanyRequestResolver,
  type CompanyRowSummary,
  type WireCompanyEvent,
  type WireCompanyItem,
  type WireCompanyRequestDelivery,
  type WireCompanyRow,
} from "./companyProjection.ts";
import {
  buildCompanyActionBytes,
  COMPANY_WORK_CONTRACT,
  COMPANY_WORK_DOOR_REFUSAL_STATUS,
  COMPANY_WORK_G_ACP_DECISION,
  COMPANY_WORK_LIMITS,
  companySha256Hex,
  companyViewsEqual,
  companyWorkCanonicalJson,
  extractUnverifiedCompanyTicket,
  formatCompanyViewToken,
  isCompanyOpaqueId,
  isCompanySha256Hex,
  isPlainObject,
  isReservedCompanyActionAttempt,
  makeCompanyCursorSigner,
  normalizeCompanyEnvironmentKeyPem,
  parseDenyAction,
  parseReplyAction,
  parseStopAction,
  verifyCompanyJwkSignature,
  type CompanyCursorSigner,
  type CompanyWorkDoorRefusalCode,
  type CompanyWorkViewRevision,
} from "./companyProtocol.ts";
import { checkCompanyQueueBound, CompanyQueueFullError } from "./companyStartGate.ts";
import type { CompanyDoorStoreShape } from "./companyStore.ts";

export interface CompanyDoorResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface CompanyTurnDiffProvider {
  readonly getTurnDiff: (input: {
    readonly threadId: ThreadId;
    readonly ordinal: number;
  }) => Effect.Effect<{ readonly diffText: string } | null>;
}

export interface CompanyDoorServiceDeps {
  readonly active: CompanyModeActive;
  readonly connector: CompanyConnectorClient;
  readonly companyStore: CompanyDoorStoreShape;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
  readonly commandReceipts: CommandReceiptStore.CommandReceiptStoreV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly serverEnvironment: ServerEnvironment.ServerEnvironment["Service"];
  readonly environmentSigningKey: CompanySigningKey;
  readonly turnDiffProvider?: CompanyTurnDiffProvider;
  readonly cursorSigner?: CompanyCursorSigner;
  readonly now?: () => number;
  /** Optional batched row-summary loader (defaults to a single batched SQL read over `sql`). */
  readonly selectCompanyRowSummaries?: (
    eligibleIds: ReadonlyArray<ThreadId>,
  ) => Effect.Effect<ReadonlyArray<CompanyRowSummary>>;
}

export interface CompanyDoorServiceShape {
  readonly hub: CompanyInvalidationHub;
  readonly admit: (input: {
    readonly assertion: string;
  }) => ReturnType<CompanyConnectorClient["admit"]>;
  readonly getLocalIdentity: () => Effect.Effect<CompanyDoorResponse>;
  readonly postLocalCountersign: (body: unknown) => Effect.Effect<CompanyDoorResponse>;
  readonly postLocalMemberErased: (body: unknown) => Effect.Effect<CompanyDoorResponse>;
  readonly getStatus: (admitted: AdmittedCompanyRequest) => Effect.Effect<CompanyDoorResponse>;
  readonly listThreads: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly group: string | null;
    readonly cursor: string | null;
    readonly extraQueryKeys?: ReadonlyArray<string>;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly getThreadDetail: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly getThreadHistory: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly cursor: string | null;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly pollThreadEvents: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly after: string | null;
    readonly waitSeconds: number;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly getTurnDiff: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly ordinalRaw: string;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly postReply: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly body: unknown;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly postStop: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly body: unknown;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly postDeny: (input: {
    readonly admitted: AdmittedCompanyRequest;
    readonly threadId: string;
    readonly requestId: string;
    readonly body: unknown;
  }) => Effect.Effect<CompanyDoorResponse>;
  readonly refuseReservedKind: () => Effect.Effect<CompanyDoorResponse>;
}

export class CompanyDoorService extends Context.Service<
  CompanyDoorService,
  CompanyDoorServiceShape
>()("t3/atum/company/companyDoorService") {}

function refusal(
  code: CompanyWorkDoorRefusalCode,
  extra?: Readonly<Record<string, unknown>>,
): CompanyDoorResponse {
  return {
    status: COMPANY_WORK_DOOR_REFUSAL_STATUS[code],
    body: { error: code, ...extra },
  };
}

function encodeJsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function tryNormalizePem(pem: string): string | null {
  try {
    return normalizeCompanyEnvironmentKeyPem(pem);
  } catch {
    return null;
  }
}

function hasExactKeys(obj: Record<string, unknown>, allowed: ReadonlySet<string>): boolean {
  const keys = Object.keys(obj);
  return keys.length === allowed.size && keys.every((k) => allowed.has(k));
}

function encodeJsonValue(value: unknown): string {
  return JSON.stringify(value);
}

function decodeStoredOutcomeJson(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

const isCompanyQueueFullError = Schema.is(CompanyQueueFullError);

function isQueueFullFailure(error: unknown): boolean {
  if (isCompanyQueueFullError(error)) return true;
  if (error !== null && typeof error === "object") {
    const rec = error as {
      readonly _tag?: unknown;
      readonly cause?: unknown;
      readonly message?: unknown;
    };
    if (rec._tag === "CompanyQueueFullError") return true;
    if (rec.cause !== undefined && isQueueFullFailure(rec.cause)) return true;
    if (typeof rec.message === "string" && rec.message.includes("queue_full:")) return true;
  }
  return false;
}

const PRUNED_UNKNOWN_BODY = Object.freeze({
  outcome: "unknown" as const,
  committed: true as const,
  reason: "events_pruned" as const,
});

function deriveReplyOutcomeFromEvents(
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  messageId: string,
): {
  readonly recorded: {
    readonly state: "started" | "queued";
    readonly messageId: string;
    readonly runId: string;
    readonly at: string;
  };
} | null {
  const runCreated = storedEvents.find(({ event }) => event.type === "run.created");
  if (runCreated === undefined || runCreated.event.type !== "run.created") {
    return null;
  }
  const state = runCreated.event.payload.status === "queued" ? "queued" : "started";
  return {
    recorded: {
      state,
      messageId,
      runId: String(runCreated.event.payload.id),
      at: formatUtcRfc3339(runCreated.event.occurredAt),
    },
  };
}

function deriveDenyOutcomeFromEvents(
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  requestId: string,
): {
  readonly recorded: {
    readonly decision: "deny";
    readonly request: string;
    readonly at: string;
  };
  readonly delivery: "pending";
} | null {
  const reqUpdated = storedEvents.find(({ event }) => event.type === "runtime-request.updated");
  if (reqUpdated === undefined) return null;
  return {
    recorded: {
      decision: "deny",
      request: requestId,
      at: formatUtcRfc3339(reqUpdated.event.occurredAt),
    },
    delivery: "pending",
  };
}

function sourceMessageKey(sourceThreadId: string, messageId: string): string {
  return `${sourceThreadId}\u0000${messageId}`;
}

export interface RefCountedKeyLock {
  readonly withLock: <A, E, R>(
    key: string,
    effect: Effect.Effect<A, E, R>,
  ) => Effect.Effect<A, E, R>;
  readonly activeKeyCount: () => number;
}

/**
 * Per-key mutual-exclusion lock with ref-counted eviction: entries are removed only once
 * `waiters === 0` after release so in-flight locks are never cleared while keeping memory bounded.
 */
export function makeRefCountedKeyLock(): RefCountedKeyLock {
  const entries = new Map<string, { readonly sem: Semaphore.Semaphore; waiters: number }>();
  const withLock = <A, E, R>(key: string, effect: Effect.Effect<A, E, R>): Effect.Effect<A, E, R> =>
    Effect.acquireUseRelease(
      Effect.sync(() => {
        let entry = entries.get(key);
        if (entry === undefined) {
          entry = { sem: Semaphore.makeUnsafe(1), waiters: 0 };
          entries.set(key, entry);
        }
        entry.waiters += 1;
        return entry;
      }),
      (entry) => entry.sem.withPermits(1)(effect),
      (entry) =>
        Effect.sync(() => {
          entry.waiters -= 1;
          if (entry.waiters === 0 && entries.get(key) === entry) {
            entries.delete(key);
          }
        }),
    );
  return {
    withLock,
    activeKeyCount: () => entries.size,
  };
}

export const makeCompanyDoorService = Effect.fn("companyDoor.makeCompanyDoorService")(function* (
  deps: CompanyDoorServiceDeps,
): Effect.fn.Return<CompanyDoorServiceShape, never, Scope.Scope> {
  const now = deps.now ?? (() => Date.now());
  const processEpoch = NodeCrypto.randomUUID();
  const cursorSigner = deps.cursorSigner ?? makeCompanyCursorSigner();
  let erasureRev = 0;

  const hub = yield* makeCompanyInvalidationHub(
    deps.active.mountDoor ? { desktopScopeLongPoll: deps.connector.scopeLongPoll } : {},
  );

  // Per-action-key serialization lock for idempotency & recovery (shared @t3tools/shared/KeyedLock).
  const keyLock = yield* KeyedLock.make<string>();
  const withKeyLock = <A>(key: string, effect: Effect.Effect<A>): Effect.Effect<A> =>
    keyLock.withLock(key, effect);

  const currentRev = (): number => erasureRev;

  const currentSettingsGen = Effect.succeed(0);

  const isBoundProjectAllowed = Effect.fn("companyDoor.isBoundProjectAllowed")(function* (
    projectId: ProjectId,
  ) {
    if (deps.active.boundProjectId !== null && projectId !== deps.active.boundProjectId) {
      return { ok: false as const, projectName: null as string | null };
    }
    const project = yield* deps.projectStore
      .get(projectId)
      .pipe(Effect.orElseSucceed(() => Option.none()));
    if (Option.isNone(project)) {
      return { ok: false as const, projectName: null as string | null };
    }
    if (
      !isPathInsideCompanyRoot(
        project.value.workspaceRoot,
        deps.active.canonicalWorkspaceRoot ?? deps.active.workspaceRoot,
        { rootAlreadyCanonical: deps.active.canonicalWorkspaceRoot !== undefined },
      )
    ) {
      return { ok: false as const, projectName: null as string | null };
    }
    return { ok: true as const, projectName: project.value.title };
  });

  const listEligibleCompanyThreadIds = Effect.fn("companyDoor.listEligibleCompanyThreadIds")(
    function* (admitted: AdmittedCompanyRequest) {
      const settingsGen = yield* currentSettingsGen;
      const eligibleThreads: Array<{
        readonly thread: OrchestrationV2AppThread;
        readonly projectName: string;
      }> = [];
      const visRows: Array<CanonicalCompanyVisibilityRowInput> = [];

      // Company Mode binds a single project (`boundProjectId`). Resolve and validate it once up front
      // so we never repeat `projectStore.get(...)` per thread (and short-circuit immediately if invalid).
      const projectCache = new Map<
        ProjectId,
        { readonly ok: boolean; readonly projectName: string | null }
      >();
      const boundProjectId = deps.active.boundProjectId;
      if (boundProjectId !== null) {
        const boundProj = yield* isBoundProjectAllowed(boundProjectId);
        if (!boundProj.ok) {
          const view: CompanyWorkViewRevision = {
            processEpoch,
            settingsGen,
            scopeGen: Math.max(admitted.answer.scope, deps.connector.currentScope()),
            chainDigest: computeCompanyVisibilityRowsHash(visRows),
            rev: currentRev(),
          };
          return { eligibleThreads, view };
        }
        projectCache.set(boundProjectId, boundProj);
      }

      const activeEntries = yield* deps.projectionStore
        .listActiveThreads(boundProjectId ?? undefined)
        .pipe(Effect.orElseSucceed(() => []));

      const candidateEntries =
        boundProjectId !== null
          ? activeEntries.filter((entry) => entry.projectId === boundProjectId)
          : activeEntries;
      const loadedThreads = yield* Effect.forEach(
        candidateEntries,
        (entry) => deps.projectionStore.findThread(entry.id).pipe(Effect.orElseSucceed(() => null)),
        { concurrency: 16 },
      );

      for (const thread of loadedThreads) {
        if (thread === null) continue;
        if (thread.archivedAt !== null || thread.deletedAt !== null) continue;
        if (!companyBindingMatches(thread.companyBinding, deps.active)) continue;
        if (thread.hidden === true || thread.workflowRun !== undefined) continue;
        const cachedProj = projectCache.get(thread.projectId);
        const proj = cachedProj ?? (yield* isBoundProjectAllowed(thread.projectId));
        if (cachedProj === undefined) {
          projectCache.set(thread.projectId, proj);
        }
        if (!proj.ok) continue;
        eligibleThreads.push({
          thread,
          projectName: proj.projectName ?? String(thread.projectId),
        });
        visRows.push({
          threadId: String(thread.id),
          projectId: thread.projectId,
          archivedAt: null,
          deletedAt: null,
          hidden: false,
          sideChat: false,
          workflowStep: false,
          cloudBrowserRelay: false,
          guestSharePresent: false,
          parentThreadId: null,
          relationshipToParent: null,
          delegatedFromThreadId: null,
          forkedFromThreadId: null,
          forkedFromType: null,
          forkedFromRunId: null,
          tags: [],
        });
      }

      const view: CompanyWorkViewRevision = {
        processEpoch,
        settingsGen,
        scopeGen: Math.max(admitted.answer.scope, deps.connector.currentScope()),
        chainDigest: computeCompanyVisibilityRowsHash(visRows),
        rev: currentRev(),
      };
      return { eligibleThreads, view };
    },
  );

  const checkCompanyThreadEligibility = Effect.fn("companyDoor.checkCompanyThreadEligibility")(
    function* (threadId: ThreadId, admitted: AdmittedCompanyRequest) {
      const settingsGen = yield* currentSettingsGen;
      const thread = yield* deps.projectionStore
        .findThread(threadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (
        thread === null ||
        thread.archivedAt !== null ||
        thread.deletedAt !== null ||
        thread.hidden === true ||
        thread.workflowRun !== undefined ||
        !companyBindingMatches(thread.companyBinding, deps.active)
      ) {
        return { ok: false as const, reason: "not_available" as const };
      }
      const proj = yield* isBoundProjectAllowed(thread.projectId);
      if (!proj.ok) {
        return { ok: false as const, reason: "not_available" as const };
      }
      const chainDigest = computeCompanyVisibilityRowsHash([
        {
          threadId: String(thread.id),
          projectId: thread.projectId,
          archivedAt: null,
          deletedAt: null,
          hidden: false,
          sideChat: false,
          workflowStep: false,
          cloudBrowserRelay: false,
          guestSharePresent: false,
          parentThreadId: null,
          relationshipToParent: null,
          delegatedFromThreadId: null,
          forkedFromThreadId: null,
          forkedFromType: null,
          forkedFromRunId: null,
          tags: [],
        },
      ]);
      const view: CompanyWorkViewRevision = {
        processEpoch,
        settingsGen,
        scopeGen: Math.max(admitted.answer.scope, deps.connector.currentScope()),
        chainDigest,
        rev: currentRev(),
      };
      return {
        ok: true as const,
        thread,
        projectName: proj.projectName ?? String(thread.projectId),
        view,
      };
    },
  );

  const loadRequestDeliveryMap = Effect.fn("companyDoor.loadRequestDeliveryMap")(function* (
    threadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const result = new Map<RuntimeRequestId, Exclude<WireCompanyRequestDelivery, null>>();
    if (requestIds.length === 0) return result;

    const failureItemIds = requestIds.map(
      (id) => `turn-item:runtime-request-delivery-failure:${id}`,
    );
    const failureRows = yield* deps.sql<{ readonly turn_item_id: string }>`
      SELECT turn_item_id
      FROM orchestration_v2_projection_turn_items
      WHERE thread_id = ${threadId}
        AND turn_item_id IN (SELECT value FROM json_each(${encodeJsonValue(failureItemIds)}))
    `.pipe(Effect.orElseSucceed(() => []));
    const failedSet = new Set<string>(failureRows.map((row) => row.turn_item_id));

    const outboxRows = yield* deps.sql<{
      readonly effect_id: string;
      readonly status: string;
    }>`
      SELECT effect_id, status
      FROM orchestration_v2_effect_outbox
      WHERE thread_id = ${threadId}
        AND effect_type = 'runtime-request.respond'
      ORDER BY created_at DESC
    `.pipe(Effect.orElseSucceed(() => []));

    for (const requestId of requestIds) {
      if (failedSet.has(`turn-item:runtime-request-delivery-failure:${requestId}`)) {
        result.set(requestId, "failed");
        continue;
      }
      const suffix = `:runtime-request.respond:${requestId}`;
      const row = outboxRows.find((candidate) => candidate.effect_id.endsWith(suffix));
      if (row === undefined) result.set(requestId, "unknown");
      else if (row.status === "succeeded") result.set(requestId, "delivered");
      else if (row.status === "failed") result.set(requestId, "failed");
      else if (row.status === "pending" || row.status === "running")
        result.set(requestId, "pending");
      else result.set(requestId, "unknown");
    }
    return result;
  });

  const selectBatchedSummaries = (
    threads: ReadonlyArray<OrchestrationV2AppThread>,
  ): Effect.Effect<ReadonlyArray<CompanyRowSummary>> => {
    if (threads.length === 0) return Effect.succeed([]);
    const eligibleIds = threads.map((thread) => thread.id);
    if (deps.selectCompanyRowSummaries !== undefined) {
      return deps.selectCompanyRowSummaries(eligibleIds).pipe(Effect.orElseSucceed(() => []));
    }
    const encodedIds = JSON.stringify(eligibleIds);
    return Effect.all([
      deps.sql<{
        readonly thread_id: string;
        readonly status: string;
        readonly ordinal: number;
      }>`
        SELECT thread_id, status, ordinal
        FROM orchestration_v2_projection_runs
        WHERE thread_id IN (SELECT value FROM json_each(${encodedIds}))
          AND status <> 'rolled_back'
        ORDER BY thread_id ASC, ordinal DESC
      `,
      selectShellItemCounts(deps.sql, eligibleIds),
      deps.sql<{
        readonly runtime_request_id: string;
        readonly thread_id: string;
        readonly kind: string;
        readonly created_at: string;
        readonly blocking: number;
      }>`
        SELECT
          runtime_request_id,
          thread_id,
          kind,
          created_at,
          CASE WHEN json_extract(payload_json, '$.responseCapability.type') IS NOT 'message' THEN 1 ELSE 0 END AS blocking
        FROM orchestration_v2_projection_runtime_requests
        WHERE thread_id IN (SELECT value FROM json_each(${encodedIds}))
          AND status = 'pending'
        ORDER BY created_at ASC, runtime_request_id ASC
      `,
    ]).pipe(
      Effect.map(([runRows, itemCountRows, requestRows]) => {
        const activeRunByThread = new Set<string>();
        const latestRunStatusByThread = new Map<string, string>();
        for (const run of runRows) {
          if (!latestRunStatusByThread.has(run.thread_id)) {
            latestRunStatusByThread.set(run.thread_id, run.status);
          }
          if (
            run.status === "preparing" ||
            run.status === "starting" ||
            run.status === "running" ||
            run.status === "waiting" ||
            run.status === "queued"
          ) {
            activeRunByThread.add(run.thread_id);
          }
        }
        const itemCountByThread = new Map<string, number>();
        for (const countRow of itemCountRows) {
          itemCountByThread.set(countRow.thread_id, Number(countRow.item_count));
        }
        const pendingByThread = new Map<
          string,
          Array<{
            readonly id: RuntimeRequestId;
            readonly kind: "approval" | "question";
            readonly createdAt: string;
          }>
        >();
        for (const req of requestRows) {
          if (req.blocking !== 1) continue;
          let list = pendingByThread.get(req.thread_id);
          if (list === undefined) {
            list = [];
            pendingByThread.set(req.thread_id, list);
          }
          list.push({
            id: RuntimeRequestId.make(req.runtime_request_id),
            kind: req.kind === "user_input" ? "question" : "approval",
            createdAt: req.created_at,
          });
        }
        return threads.map((thread): CompanyRowSummary => {
          const pending = pendingByThread.get(String(thread.id)) ?? [];
          const firstPending = pending[0];
          const state: CompanyRowSummary["state"] =
            firstPending !== undefined
              ? "needs_you"
              : activeRunByThread.has(String(thread.id))
                ? "running"
                : latestRunStatusByThread.get(String(thread.id)) === "failed"
                  ? "failed"
                  : "idle";
          return {
            id: thread.id,
            projectId: thread.projectId,
            title: thread.title,
            branch: thread.branch,
            state,
            itemCount: itemCountByThread.get(String(thread.id)) ?? 0,
            updatedAt: formatUtcRfc3339(thread.updatedAt),
            pending: firstPending ?? null,
            pendingCount: pending.length,
          };
        });
      }),
      Effect.orElseSucceed(() => [] as ReadonlyArray<CompanyRowSummary>),
    );
  };

  const buildRowForThread = Effect.fn("companyDoor.buildRowForThread")(function* (
    thread: OrchestrationV2AppThread,
    projectName: string,
    batched?: ReadonlyMap<ThreadId, CompanyRowSummary>,
  ): Effect.fn.Return<WireCompanyRow | null> {
    const threadId = thread.id;
    const selected =
      batched === undefined ? (yield* selectBatchedSummaries([thread]))[0] : batched.get(threadId);
    if (selected?.id === threadId && selected.projectId === thread.projectId) {
      return projectCompanyRow({ summary: selected, projectName });
    }
    const records = yield* deps.projectionStore
      .getThreadRecords(threadId, ["runs", "runtimeRequests", "turnItems"])
      .pipe(Effect.orElseSucceed(() => null));
    const pendingReqs = (records?.runtimeRequests ?? []).filter(
      (req) => req.status === "pending" && req.responseCapability.type !== "message",
    );
    const firstPending = pendingReqs[0];
    const hasRunning = (records?.runs ?? []).some(
      (run) => ThreadManagementService.isActiveRun(run) || run.status === "queued",
    );
    const latestRun = records?.runs.at(-1);
    const state: CompanyRowSummary["state"] =
      firstPending !== undefined
        ? "needs_you"
        : hasRunning
          ? "running"
          : latestRun?.status === "failed"
            ? "failed"
            : "idle";
    const summary: CompanyRowSummary = {
      id: thread.id,
      projectId: thread.projectId,
      title: thread.title,
      branch: thread.branch,
      state,
      itemCount: records?.turnItems.length ?? 0,
      updatedAt: formatUtcRfc3339(thread.updatedAt),
      pending:
        firstPending === undefined
          ? null
          : {
              id: firstPending.id,
              kind: firstPending.kind === "user_input" ? "question" : "approval",
              createdAt: formatUtcRfc3339(firstPending.createdAt),
            },
      pendingCount: pendingReqs.length,
    };
    return projectCompanyRow({ summary, projectName });
  });

  const projectItemsForCompanyThread = Effect.fn("companyDoor.projectItemsForCompanyThread")(
    function* (input: {
      readonly admitted: AdmittedCompanyRequest;
      readonly threadId: ThreadId;
      readonly entries: ReadonlyArray<{
        readonly sourceThreadId: ThreadId;
        readonly item: OrchestrationV2TurnItem;
      }>;
      readonly messages: ReadonlyArray<{
        readonly sourceThreadId: ThreadId;
        readonly message: OrchestrationV2ConversationMessage;
      }>;
      readonly runs: ReadonlyArray<OrchestrationV2Run>;
      readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
    }) {
      const requestIds = input.entries.flatMap(({ item }) =>
        item.type === "approval_request" || item.type === "user_input_request"
          ? [item.requestId]
          : [],
      );
      const [resolversByRequestId, deliveryByRequestId, erasedMembers] = yield* Effect.all([
        deps.companyStore
          .getRequestResolversByIds(requestIds)
          .pipe(Effect.orElseSucceed(() => new Map())),
        loadRequestDeliveryMap(input.threadId, requestIds),
        deps.companyStore.listErasedMembers().pipe(Effect.orElseSucceed(() => null)),
      ]);

      const messagesBySourceKey = new Map<string, OrchestrationV2ConversationMessage>();
      for (const entry of input.messages) {
        messagesBySourceKey.set(
          sourceMessageKey(entry.sourceThreadId, entry.message.id),
          entry.message,
        );
      }
      const runsById = new Map<string, OrchestrationV2Run>(
        input.runs.map((run) => [String(run.id), run]),
      );
      const runtimeRequestsById = new Map<RuntimeRequestId, OrchestrationV2RuntimeRequest>(
        input.runtimeRequests.map((req) => [req.id, req]),
      );

      const items: Array<WireCompanyItem> = [];
      const itemIds: Array<OrchestrationV2TurnItem["id"]> = [];
      for (const entry of input.entries) {
        const projected = projectTurnItemForCompany(entry.item, {
          sourceThreadId: entry.sourceThreadId,
          messagesBySourceKey,
          runsById,
          runtimeRequestsById,
          resolversByRequestId,
          deliveryByRequestId,
          erasedMembers,
          callerAuthority: input.admitted.answer.authority,
        });
        if (projected.item !== null) {
          items.push(projected.item);
          itemIds.push(entry.item.id);
        }
      }
      return { items, itemIds, erasedMembers };
    },
  );

  const readStoredCommandEvents = (
    commandId: CommandId,
  ): Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>> =>
    deps.eventSink.readByCommandId({ commandId }).pipe(
      Stream.runCollect,
      Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
      Effect.orElseSucceed(() => []),
    );

  // Loopback-only host control operations (active even when mountDoor: false).

  const getLocalIdentity: CompanyDoorServiceShape["getLocalIdentity"] = Effect.fn(
    "companyDoor.getLocalIdentity",
  )(function* () {
    const environmentId = yield* deps.serverEnvironment.getEnvironmentId;
    const normalizedPem = tryNormalizePem(deps.environmentSigningKey.publicKey);
    if (normalizedPem === null) {
      return refusal("unavailable");
    }
    return {
      status: 200,
      body: {
        environmentId: String(environmentId),
        environmentKeyPem: normalizedPem,
        reportedProfileDigest: deps.active.profileDigest,
        profileDigest: deps.active.profileDigest,
        companyId: deps.active.companyId,
        designation: deps.active.designation,
        homeId: deps.active.homeId,
        boundProjectId: deps.active.boundProjectId,
      },
    };
  });

  const postLocalCountersign: CompanyDoorServiceShape["postLocalCountersign"] = Effect.fn(
    "companyDoor.postLocalCountersign",
  )(function* (body) {
    if (!isPlainObject(body) || !isCompanySha256Hex(body.digestSha256)) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    const digest = Buffer.from(body.digestSha256, "hex");
    const sigResult = yield* deps.environmentSigningKey.signDigest(digest).pipe(
      Effect.map((sig) => ({ ok: true as const, sig })),
      Effect.orElseSucceed(() => ({ ok: false as const })),
    );
    if (!sigResult.ok) {
      return refusal("unavailable");
    }
    return {
      status: 200,
      body: { environmentSig: sigResult.sig },
    };
  });

  const postLocalMemberErased: CompanyDoorServiceShape["postLocalMemberErased"] = Effect.fn(
    "companyDoor.postLocalMemberErased",
  )(function* (body) {
    if (
      !isPlainObject(body) ||
      typeof body.memberRef !== "string" ||
      body.memberRef.trim().length === 0 ||
      body.memberRef.length > 256 ||
      /\s/u.test(body.memberRef)
    ) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    const recorded = yield* deps.companyStore.recordMemberErased(body.memberRef).pipe(
      Effect.as(true),
      Effect.orElseSucceed(() => false),
    );
    if (!recorded) {
      return refusal("unavailable");
    }
    erasureRev += 1;
    yield* hub.publish({ source: "desktop-scope", reason: "changed" });
    deps.connector.invalidateCache();
    return { status: 200, body: { ok: true } };
  });

  // External Company Door read operations.

  const getStatus: CompanyDoorServiceShape["getStatus"] = Effect.fn("companyDoor.getStatus")(
    function* (admitted) {
      const { view } = yield* listEligibleCompanyThreadIds(admitted);
      return {
        status: 200,
        body: {
          contract: COMPANY_WORK_CONTRACT,
          company: admitted.answer.company,
          designation: admitted.answer.designation,
          env: admitted.answer.env,
          view: formatCompanyViewToken(view),
          authority: admitted.answer.authority,
          allowOnce: COMPANY_WORK_G_ACP_DECISION.allowOnce,
          serverTime: Math.floor(now() / 1000),
        },
      };
    },
  );

  const listThreads: CompanyDoorServiceShape["listThreads"] = Effect.fn("companyDoor.listThreads")(
    function* ({ admitted, group, cursor, extraQueryKeys }) {
      // Strictly reject forbidden query params such as `ifView` (frozen reject fixture).
      if (extraQueryKeys !== undefined && extraQueryKeys.length > 0) {
        return refusal("bad_signature");
      }
      if (group !== "needs_you" && group !== "running" && group !== "recent") {
        return refusal("bad_signature");
      }
      const initial = yield* listEligibleCompanyThreadIds(admitted);
      let offset = 0;
      const isLaterPage = cursor !== null && cursor.length > 0;
      if (isLaterPage) {
        const verified = cursorSigner.verify(cursor, {
          expectedKind: "list",
          company: admitted.answer.company,
          actorRef: admitted.answer.sub,
          inc: admitted.assertion.inc,
          host: admitted.assertion.host.id,
          designation: admitted.answer.designation,
          currentView: initial.view,
          group,
        });
        if (!verified.ok || verified.payload.kind !== "list") {
          return refusal("cursor_stale");
        }
        offset = verified.payload.offset;
      }

      const rows: Array<WireCompanyRow> = [];
      const summariesById = new Map<ThreadId, CompanyRowSummary>();
      for (const summary of yield* selectBatchedSummaries(
        initial.eligibleThreads.map(({ thread }) => thread),
      )) {
        summariesById.set(summary.id, summary);
      }
      for (const { thread, projectName } of initial.eligibleThreads) {
        const row = yield* buildRowForThread(thread, projectName, summariesById);
        if (row !== null) rows.push(row);
      }

      const counts = {
        needs_you: rows.filter((r) => r.state === "needs_you").length,
        running: rows.filter((r) => r.state === "running").length,
        recent: rows.length,
      };

      const filtered = rows
        .filter((row) =>
          group === "needs_you"
            ? row.state === "needs_you"
            : group === "running"
              ? row.state === "running"
              : true,
        )
        .toSorted((a, b) => b.updatedAt.localeCompare(a.updatedAt) || b.id.localeCompare(a.id));

      const pageSlice = filtered.slice(offset, offset + COMPANY_WORK_LIMITS.listPageSize);
      const hasNext = offset + COMPANY_WORK_LIMITS.listPageSize < filtered.length;
      const nextCursor = hasNext
        ? cursorSigner.sign({
            kind: "list",
            contract: COMPANY_WORK_CONTRACT,
            company: admitted.answer.company,
            actorRef: admitted.answer.sub,
            inc: admitted.assertion.inc,
            host: admitted.assertion.host.id,
            designation: admitted.answer.designation,
            view: initial.view,
            group,
            offset: offset + COMPANY_WORK_LIMITS.listPageSize,
          })
        : null;

      // Re-verify view before delivery.
      const recheck = yield* listEligibleCompanyThreadIds(admitted);
      if (!companyViewsEqual(initial.view, recheck.view)) {
        return refusal("view_changed");
      }

      const viewToken = formatCompanyViewToken(initial.view);
      return {
        status: 200,
        body: isLaterPage
          ? { view: viewToken, threads: pageSlice, next: nextCursor }
          : { view: viewToken, counts, threads: pageSlice, next: nextCursor },
      };
    },
  );

  const getThreadDetail: CompanyDoorServiceShape["getThreadDetail"] = Effect.fn(
    "companyDoor.getThreadDetail",
  )(function* ({ admitted, threadId }) {
    if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
    const typedThreadId = ThreadId.make(threadId);
    const initial = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!initial.ok) {
      return refusal("not_available");
    }

    const snapshotWindow = yield* deps.threadManagement
      .getThreadSnapshotWindow(typedThreadId, {
        rowLimit: 80,
        deferWork: false,
        pruneOffWindowMessages: false,
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (snapshotWindow === null) {
      return refusal("not_available");
    }

    const row = yield* buildRowForThread(initial.thread, initial.projectName);
    if (row === null) {
      return refusal("not_available");
    }

    const bounded = buildBoundedThreadProjection({
      projection: snapshotWindow.projection,
      snapshotSequence: snapshotWindow.snapshotSequence,
    });
    const visibleEntries = bounded.projection.visibleTurnItems.filter(
      (entry) => entry.sourceThreadId === typedThreadId,
    );
    const allMessages = bounded.projection.messages.map((message) => ({
      sourceThreadId: message.threadId,
      message,
    }));

    const visibleLocalIds = new Set(visibleEntries.map((entry) => entry.sourceItemId));
    const retainedCards = bounded.projection.turnItems.filter(
      (item) =>
        (item.type === "approval_request" || item.type === "user_input_request") &&
        !visibleLocalIds.has(item.id),
    );

    const projected = yield* projectItemsForCompanyThread({
      admitted,
      threadId: typedThreadId,
      entries: [
        ...retainedCards.map((item) => ({ sourceThreadId: typedThreadId, item })),
        ...visibleEntries,
      ],
      messages: allMessages,
      runs: bounded.projection.runs,
      runtimeRequests: bounded.projection.runtimeRequests,
    });

    const represented = new Set(
      visibleEntries.flatMap(({ item }) => (item.type === "user_message" ? [item.messageId] : [])),
    );
    const queue = yield* deps.projectionStore
      .getThreadRecords(typedThreadId, ["runs"], {
        runStatuses: ["queued", "cancelled"],
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (!queue) return refusal("unavailable");
    const missing = queue.runs
      .filter(
        (run) =>
          (run.status === "queued" || run.companyWithdrawn !== undefined) &&
          run.companyActor !== undefined &&
          !represented.has(run.userMessageId),
      )
      .slice(1 - COMPANY_WORK_LIMITS.detailMaxItems);
    const queuedItems: Array<WireCompanyItem> = [];
    if (missing.length > 0) {
      const pending = yield* deps.projectionStore
        .getThreadRecords(typedThreadId, ["messages"], {
          messageIds: missing.map((run) => run.userMessageId),
        })
        .pipe(Effect.orElseSucceed(() => null));
      if (!pending) return refusal("unavailable");
      for (const run of missing) {
        const message = pending.messages.find((candidate) => candidate.id === run.userMessageId);
        const item = message && projectCompanyQueuedReply(run, message, projected.erasedMembers);
        if (item) queuedItems.push(item);
      }
    }
    const items = [...projected.items, ...queuedItems].slice(-COMPANY_WORK_LIMITS.detailMaxItems);
    const activeRun = ThreadManagementService.latestActiveRun(bounded.projection);

    // The snapshot is already windowed and renumbered. Resolve the first retained
    // row against the native visible timeline before issuing a history cursor.
    const dropped = projected.items.length + queuedItems.length - items.length;
    const firstEntry =
      (dropped > 0
        ? visibleEntries.find((entry) => entry.item.id === projected.itemIds[dropped])
        : undefined) ?? visibleEntries[0];
    const anchor =
      firstEntry &&
      (yield* deps.projectionStore
        .getTimelinePage(typedThreadId, {
          itemId: firstEntry.sourceItemId,
          limit: 1,
          view: "activity",
        })
        .pipe(Effect.orElseSucceed(() => null)));
    if (anchor === null) return refusal("unavailable");
    const beforeSeq = anchor?.items[0]?.position ?? 0;
    const olderCursor =
      beforeSeq > 0
        ? cursorSigner.sign({
            kind: "history",
            contract: COMPANY_WORK_CONTRACT,
            company: admitted.answer.company,
            actorRef: admitted.answer.sub,
            inc: admitted.assertion.inc,
            host: admitted.assertion.host.id,
            designation: admitted.answer.designation,
            view: initial.view,
            thread: threadId,
            beforeSeq,
          })
        : null;

    const eventsCursor = cursorSigner.sign({
      kind: "events",
      contract: COMPANY_WORK_CONTRACT,
      company: admitted.answer.company,
      actorRef: admitted.answer.sub,
      inc: admitted.assertion.inc,
      host: admitted.assertion.host.id,
      designation: admitted.answer.designation,
      view: initial.view,
      thread: threadId,
      afterSeq: snapshotWindow.snapshotSequence,
    });

    const recheck = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!recheck.ok) return refusal("not_available");
    if (!companyViewsEqual(initial.view, recheck.view)) return refusal("view_changed");

    return {
      status: 200,
      body: {
        view: formatCompanyViewToken(initial.view),
        companyBinding: {
          designation: deps.active.binding.designation,
          homeId: deps.active.binding.homeId,
        },
        row,
        activeRunId: activeRun === undefined ? null : String(activeRun.id),
        items,
        older: olderCursor,
        events: eventsCursor,
      },
    };
  });

  const getThreadHistory: CompanyDoorServiceShape["getThreadHistory"] = Effect.fn(
    "companyDoor.getThreadHistory",
  )(function* ({ admitted, threadId, cursor }) {
    if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
    if (cursor === null || cursor.length === 0) return refusal("cursor_stale");
    const typedThreadId = ThreadId.make(threadId);
    const initial = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!initial.ok) return refusal("not_available");

    const verified = cursorSigner.verify(cursor, {
      expectedKind: "history",
      company: admitted.answer.company,
      actorRef: admitted.answer.sub,
      inc: admitted.assertion.inc,
      host: admitted.assertion.host.id,
      designation: admitted.answer.designation,
      currentView: initial.view,
      thread: threadId,
    });
    if (!verified.ok || verified.payload.kind !== "history") {
      return refusal("cursor_stale");
    }

    const page = yield* deps.projectionStore
      .getTimelinePage(typedThreadId, {
        beforePosition: verified.payload.beforeSeq,
        limit: 50,
        view: "activity",
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (page === null) return refusal("unavailable");
    const entries = page.items.filter((entry) => entry.sourceThreadId === typedThreadId);
    const records = yield* deps.projectionStore
      .getThreadRecords(typedThreadId, ["messages", "runs", "runtimeRequests"], {
        messageIds: entries.flatMap(({ item }) => ("messageId" in item ? [item.messageId] : [])),
        runIds: entries.flatMap(({ item }) => (item.runId === null ? [] : [item.runId])),
      })
      .pipe(Effect.orElseSucceed(() => null));
    if (records === null) return refusal("not_available");
    const startIdx = page.items[0]?.position ?? 0;

    const projected = yield* projectItemsForCompanyThread({
      admitted,
      threadId: typedThreadId,
      entries,
      messages: records.messages.map((message) => ({ sourceThreadId: message.threadId, message })),
      runs: records.runs,
      runtimeRequests: records.runtimeRequests,
    });

    const nextOlder =
      startIdx > 0
        ? cursorSigner.sign({
            kind: "history",
            contract: COMPANY_WORK_CONTRACT,
            company: admitted.answer.company,
            actorRef: admitted.answer.sub,
            inc: admitted.assertion.inc,
            host: admitted.assertion.host.id,
            designation: admitted.answer.designation,
            view: initial.view,
            thread: threadId,
            beforeSeq: startIdx,
          })
        : null;

    const recheck = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!recheck.ok) return refusal("not_available");
    if (!companyViewsEqual(initial.view, recheck.view)) return refusal("view_changed");

    return {
      status: 200,
      body: {
        view: formatCompanyViewToken(initial.view),
        items: projected.items,
        older: nextOlder,
      },
    };
  });

  const projectStoredEventsForCompany = Effect.fn("companyDoor.projectStoredEventsForCompany")(
    function* (
      admitted: AdmittedCompanyRequest,
      thread: OrchestrationV2AppThread,
      projectName: string,
      storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
    ) {
      const threadId = thread.id;
      let currentRow: WireCompanyRow | null | undefined;
      const records = yield* deps.projectionStore
        .getThreadRecords(threadId, ["messages", "runs", "runtimeRequests"])
        .pipe(Effect.orElseSucceed(() => null));
      const messages = (records?.messages ?? []).map((message) => ({
        sourceThreadId: message.threadId,
        message,
      }));
      const runs = records?.runs ?? [];
      const runtimeRequests = records?.runtimeRequests ?? [];

      const wireEvents: Array<WireCompanyEvent> = [];
      let totalBytes = 0;

      for (const stored of storedEvents) {
        const event = stored.event;
        if (
          event.type === "message.updated" ||
          (event.type === "run.updated" && event.payload.companyWithdrawn !== undefined)
        ) {
          const run =
            event.type === "run.updated"
              ? event.payload
              : runs.find(
                  (candidate) =>
                    candidate.id === event.payload.runId && candidate.status === "queued",
                );
          const message =
            run && records?.messages.find((candidate) => candidate.id === run.userMessageId);
          if (
            run &&
            message &&
            (event.type !== "message.updated" || event.payload.id === message.id)
          ) {
            const erased = yield* deps.companyStore
              .listErasedMembers()
              .pipe(Effect.orElseSucceed(() => null));
            const item = projectCompanyQueuedReply(run, message, erased);
            if (item) {
              const ev = { seq: stored.sequence, item };
              totalBytes += encodeJsonByteLength(ev);
              wireEvents.push(ev);
              continue;
            }
          }
        }
        if (stored.event.type === "turn-item.updated") {
          const projected = yield* projectItemsForCompanyThread({
            admitted,
            threadId,
            entries: [
              { sourceThreadId: stored.event.payload.threadId, item: stored.event.payload },
            ],
            messages,
            runs,
            runtimeRequests,
          });
          const first = projected.items[0];
          if (first !== undefined) {
            const ev: WireCompanyEvent = { seq: stored.sequence, item: first };
            totalBytes += encodeJsonByteLength(ev);
            wireEvents.push(ev);
          }
        } else if (
          stored.event.type === "runtime-request.updated" ||
          stored.event.type === "run.created" ||
          stored.event.type === "run.updated"
        ) {
          // Replay rows are snapshots of the current state, shared across this response.
          if (currentRow === undefined) currentRow = yield* buildRowForThread(thread, projectName);
          const row = currentRow;
          if (row !== null) {
            const ev: WireCompanyEvent = { seq: stored.sequence, row };
            totalBytes += encodeJsonByteLength(ev);
            wireEvents.push(ev);
          }
        }
      }
      return { wireEvents, totalBytes };
    },
  );

  const pollThreadEvents: CompanyDoorServiceShape["pollThreadEvents"] = Effect.fn(
    "companyDoor.pollThreadEvents",
  )(function* ({ admitted, threadId, after, waitSeconds }) {
    if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
    if (after === null || after.length === 0) return refusal("cursor_stale");
    const typedThreadId = ThreadId.make(threadId);
    const initial = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!initial.ok) return refusal("not_available");

    const verified = cursorSigner.verify(after, {
      expectedKind: "events",
      company: admitted.answer.company,
      actorRef: admitted.answer.sub,
      inc: admitted.assertion.inc,
      host: admitted.assertion.host.id,
      designation: admitted.answer.designation,
      currentView: initial.view,
      thread: threadId,
    });
    if (!verified.ok || verified.payload.kind !== "events") {
      return refusal("cursor_stale");
    }

    const afterSequence = verified.payload.afterSeq;
    const prunedThrough = yield* deps.applicationEvents.prunedThroughSequence.pipe(
      Effect.orElseSucceed(() => 0),
    );
    if (afterSequence < prunedThrough) {
      return { status: 200, body: { replaced: true } };
    }

    const highWater = yield* deps.applicationEvents
      .latestAgentSequence(typedThreadId)
      .pipe(Effect.orElseSucceed(() => afterSequence));

    if (highWater > afterSequence) {
      const replayed = yield* deps.applicationEvents
        .readAgentEvents({
          threadId: typedThreadId,
          afterSequence,
          throughSequence: highWater,
          limit: COMPANY_WORK_LIMITS.eventsReplayMaxEvents + 1,
          skipUnknownEventTypes: true,
        })
        .pipe(
          Stream.runCollect,
          Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
          Effect.orElseSucceed(() => null),
        );
      if (replayed === null || replayed.length > COMPANY_WORK_LIMITS.eventsReplayMaxEvents) {
        return { status: 200, body: { replaced: true } };
      }
      const { wireEvents, totalBytes } = yield* projectStoredEventsForCompany(
        admitted,
        initial.thread,
        initial.projectName,
        replayed,
      );
      if (totalBytes > COMPANY_WORK_LIMITS.eventsMaxReplayBytes) {
        return { status: 200, body: { replaced: true } };
      }
      const recheck = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
      if (!recheck.ok) return refusal("not_available");
      if (!companyViewsEqual(initial.view, recheck.view)) return refusal("view_changed");

      const nextSeq = replayed.at(-1)?.sequence ?? highWater;
      const nextCursor = cursorSigner.sign({
        kind: "events",
        contract: COMPANY_WORK_CONTRACT,
        company: admitted.answer.company,
        actorRef: admitted.answer.sub,
        inc: admitted.assertion.inc,
        host: admitted.assertion.host.id,
        designation: admitted.answer.designation,
        view: initial.view,
        thread: threadId,
        afterSeq: nextSeq,
      });
      return {
        status: 200,
        body: {
          view: formatCompanyViewToken(initial.view),
          events: wireEvents,
          cursor: nextCursor,
        },
      };
    }

    // Never outlive read assertion `exp` (zero clock skew).
    const clampedWaitSec = Math.max(
      0,
      Math.min(COMPANY_WORK_LIMITS.eventsWaitMaxSeconds, Math.floor(waitSeconds)),
    );
    const remainingMs = Math.max(0, admitted.answer.exp * 1000 - now());
    const effectiveWaitMs = Math.min(clampedWaitSec * 1000, remainingMs);

    if (effectiveWaitMs <= 0) {
      const nextCursor = cursorSigner.sign({
        kind: "events",
        contract: COMPANY_WORK_CONTRACT,
        company: admitted.answer.company,
        actorRef: admitted.answer.sub,
        inc: admitted.assertion.inc,
        host: admitted.assertion.host.id,
        designation: admitted.answer.designation,
        view: initial.view,
        thread: threadId,
        afterSeq: afterSequence,
      });
      return {
        status: 200,
        body: {
          view: formatCompanyViewToken(initial.view),
          events: [],
          cursor: nextCursor,
        },
      };
    }

    const waitOutcome = yield* hub.waitUntilInvalidatedOrResult({
      initialView: initial.view,
      check: checkCompanyThreadEligibility(typedThreadId, admitted).pipe(
        Effect.map((res) =>
          res.ok
            ? { ok: true as const, view: res.view }
            : { ok: false as const, reason: "not-eligible" as const },
        ),
      ),
      waitTimeout: Duration.millis(effectiveWaitMs),
      wait: deps.threadManagement
        .streamStoredEventsFrom({
          threadId: typedThreadId,
          afterSequence,
        })
        .pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.map((chunk) => ({
            ok: true as const,
            events: Array.from(chunk) as ReadonlyArray<OrchestrationV2StoredEvent>,
          })),
          Effect.catch((error) =>
            Effect.logWarning("Company Door /events live stream failed", {
              threadId: typedThreadId,
              error,
            }).pipe(
              Effect.as({
                ok: false as const,
                events: [] as ReadonlyArray<OrchestrationV2StoredEvent>,
              }),
            ),
          ),
        ),
    });

    if (waitOutcome.kind === "withdrawn") {
      return { status: 200, body: { withdrawn: true } };
    }
    if (waitOutcome.kind === "visibility_unavailable") {
      return refusal("visibility_unavailable");
    }
    if (waitOutcome.kind === "view_changed") {
      return refusal("view_changed");
    }

    if (waitOutcome.kind === "result" && !waitOutcome.value.ok) {
      return refusal("visibility_unavailable");
    }

    let liveEvents: ReadonlyArray<OrchestrationV2StoredEvent> =
      waitOutcome.kind === "result" ? waitOutcome.value.events : [];
    // After waking on the first live event, batch-drain any additional stored events already committed
    // so bursts deliver in a single response without extra round trips.
    if (liveEvents.length > 0) {
      const wokenSeq = liveEvents.at(-1)?.sequence ?? afterSequence;
      const latestSeq = yield* deps.applicationEvents
        .latestAgentSequence(typedThreadId)
        .pipe(Effect.orElseSucceed(() => null));
      if (latestSeq === null) return refusal("visibility_unavailable");
      if (latestSeq > wokenSeq) {
        const remainingLimit = Math.max(
          1,
          COMPANY_WORK_LIMITS.eventsReplayMaxEvents - liveEvents.length + 1,
        );
        const drained = yield* deps.applicationEvents
          .readAgentEvents({
            threadId: typedThreadId,
            afterSequence: wokenSeq,
            throughSequence: latestSeq,
            limit: remainingLimit,
            skipUnknownEventTypes: true,
          })
          .pipe(
            Stream.runCollect,
            Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
            Effect.orElseSucceed(() => null),
          );
        if (drained === null) return refusal("visibility_unavailable");
        if (liveEvents.length + drained.length > COMPANY_WORK_LIMITS.eventsReplayMaxEvents) {
          return { status: 200, body: { replaced: true } };
        }
        liveEvents = [...liveEvents, ...drained];
      }
    }
    const { wireEvents, totalBytes } =
      liveEvents.length > 0
        ? yield* projectStoredEventsForCompany(
            admitted,
            initial.thread,
            initial.projectName,
            liveEvents,
          )
        : { wireEvents: [] as Array<WireCompanyEvent>, totalBytes: 0 };
    if (totalBytes > COMPANY_WORK_LIMITS.eventsMaxReplayBytes) {
      return { status: 200, body: { replaced: true } };
    }
    const recheck = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
    if (!recheck.ok) return refusal("not_available");
    if (!companyViewsEqual(initial.view, recheck.view)) return refusal("view_changed");

    const nextSeq = liveEvents.at(-1)?.sequence ?? afterSequence;
    const nextCursor = cursorSigner.sign({
      kind: "events",
      contract: COMPANY_WORK_CONTRACT,
      company: admitted.answer.company,
      actorRef: admitted.answer.sub,
      inc: admitted.assertion.inc,
      host: admitted.assertion.host.id,
      designation: admitted.answer.designation,
      view: initial.view,
      thread: threadId,
      afterSeq: nextSeq,
    });
    return {
      status: 200,
      body: {
        view: formatCompanyViewToken(initial.view),
        events: wireEvents,
        cursor: nextCursor,
      },
    };
  });

  const getTurnDiff: CompanyDoorServiceShape["getTurnDiff"] = Effect.fn("companyDoor.getTurnDiff")(
    function* ({ admitted, threadId, ordinalRaw }) {
      // Strictly refused to iOS clients per `spec/company-work/v1`!
      if (admitted.answer.client.kind === "ios") {
        return refusal("diff_forbidden");
      }
      if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
      if (!/^[1-9][0-9]{0,8}$/u.test(ordinalRaw)) {
        return refusal("not_available");
      }
      const ordinal = Number(ordinalRaw);
      if (!Number.isSafeInteger(ordinal) || ordinal < 1) {
        return refusal("not_available");
      }

      const typedThreadId = ThreadId.make(threadId);
      const initial = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
      if (!initial.ok) return refusal("not_available");

      if (deps.turnDiffProvider === undefined) {
        return refusal("not_available");
      }
      const fetched = yield* deps.turnDiffProvider
        .getTurnDiff({ threadId: typedThreadId, ordinal })
        .pipe(Effect.orElseSucceed(() => null));
      if (fetched === null) {
        return refusal("not_available");
      }

      const diffText = fetched.diffText;
      const byteLength = Buffer.byteLength(diffText, "utf8");
      if (byteLength > COMPANY_WORK_LIMITS.diffMaxBytes) {
        return refusal("body_too_large");
      }
      const files = parseUnifiedDiffFiles(diffText);
      if (files.length > COMPANY_WORK_LIMITS.diffMaxFiles) {
        return refusal("body_too_large");
      }

      const recheck = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
      if (!recheck.ok) return refusal("not_available");
      if (!companyViewsEqual(initial.view, recheck.view)) return refusal("view_changed");

      return {
        status: 200,
        body: {
          thread: threadId,
          ordinal,
          view: formatCompanyViewToken(initial.view),
          byteLength,
          files,
          diffText,
        },
      };
    },
  );

  // External Company Door mutation operations (Reply, Stop, Deny; HOLD AllowOnce/Answer).

  const verifyTicketBinding = (
    ticketRaw: string,
    expectedKind: "Reply" | "Deny" | "Stop",
    actionDigest: string,
    action: {
      readonly actionId: string;
      readonly company: string;
      readonly designation: { readonly id: string; readonly epoch: number; readonly agen: number };
      readonly host: { readonly id: string; readonly epoch: number; readonly link: number };
      readonly env: string;
      readonly cgen: number;
      readonly inc: number;
      readonly client: { readonly id: string; readonly epoch: number; readonly jkt: string };
    },
    admitted: AdmittedCompanyRequest,
    sig: string,
    actionBytes: Buffer,
  ) => {
    const ticketClaims = extractUnverifiedCompanyTicket(ticketRaw);
    if (ticketClaims === null) return null;
    if (ticketClaims.purpose !== expectedKind) return null;
    if (
      ticketClaims.act.digest !== actionDigest ||
      ticketClaims.act.actionId !== action.actionId ||
      ticketClaims.company !== action.company ||
      ticketClaims.env !== action.env ||
      ticketClaims.cgen !== action.cgen ||
      ticketClaims.inc !== action.inc ||
      ticketClaims.host.id !== action.host.id ||
      ticketClaims.host.epoch !== action.host.epoch ||
      ticketClaims.host.link !== action.host.link ||
      ticketClaims.designation.id !== action.designation.id ||
      ticketClaims.designation.epoch !== action.designation.epoch ||
      ticketClaims.designation.agen !== action.designation.agen ||
      ticketClaims.client.id !== action.client.id ||
      ticketClaims.client.epoch !== action.client.epoch ||
      ticketClaims.client.jkt !== action.client.jkt ||
      ticketClaims.company !== admitted.answer.company ||
      ticketClaims.env !== admitted.answer.env ||
      ticketClaims.designation.id !== admitted.answer.designation.id ||
      ticketClaims.designation.epoch !== admitted.answer.designation.epoch ||
      ticketClaims.designation.agen !== admitted.answer.designation.agen ||
      ticketClaims.sub !== admitted.answer.sub
    ) {
      return null;
    }
    if (!verifyCompanyJwkSignature(ticketClaims.cnf.jwk, actionBytes, sig)) {
      return null;
    }
    return ticketClaims;
  };

  const settleBestEffort = (
    ticketId: string,
    outcome: CompanyHostReportedOutcome,
  ): Effect.Effect<void> =>
    deps.connector
      .settleTicket({
        ticketId,
        hostReportedOutcome: outcome,
        hostReportedAt: formatUtcRfc3339(DateTime.makeUnsafe(now())),
      })
      .pipe(Effect.asVoid, Effect.ignore);

  const postReply: CompanyDoorServiceShape["postReply"] = Effect.fn("companyDoor.postReply")(
    function* ({ admitted, threadId, body }) {
      if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
      if (isPlainObject(body) && isReservedCompanyActionAttempt(body)) {
        return refusal("kind_not_enabled");
      }
      if (admitted.answer.authority !== "reply" && admitted.answer.authority !== "approve") {
        return refusal("authority_changed");
      }
      if (
        !isPlainObject(body) ||
        !hasExactKeys(body, new Set(["ticket", "action", "sig", "text"]))
      ) {
        return refusal("bad_signature");
      }
      const { ticket, action: rawAction, sig, text } = body;
      if (typeof ticket !== "string" || typeof sig !== "string" || typeof text !== "string") {
        return refusal("bad_signature");
      }
      const textBytes = Buffer.from(text, "utf8");
      if (textBytes.byteLength === 0) return refusal("bad_signature");
      if (textBytes.byteLength > COMPANY_WORK_LIMITS.replyTextMaxUtf8Bytes) {
        return refusal("body_too_large");
      }
      const action = parseReplyAction(rawAction);
      if (action === null || action.thread !== threadId) {
        return refusal("bad_signature");
      }
      if (companySha256Hex(textBytes) !== action.textSha256) {
        return refusal("bad_signature");
      }
      const built = buildCompanyActionBytes("Reply", action);
      if (built === null || !built.enabled) {
        return refusal("bad_signature");
      }
      const ticketClaims = verifyTicketBinding(
        ticket,
        "Reply",
        built.sha256,
        action,
        admitted,
        sig,
        built.bytes,
      );
      if (ticketClaims === null) {
        return refusal("bad_signature");
      }

      const typedThreadId = ThreadId.make(threadId);
      const typedMessageId = MessageId.make(action.messageId);
      const commandId = CommandId.make(`company:reply:${action.actionId}`);
      const actionKey = `reply:${action.actionId}`;
      const bodySha256 = companySha256Hex(
        companyWorkCanonicalJson({
          thread: threadId,
          messageId: action.messageId,
          textSha256: action.textSha256,
        }),
      );

      return yield* withKeyLock(
        actionKey,
        Effect.gen(function* () {
          const existing = yield* deps.companyStore
            .getAction(actionKey)
            .pipe(Effect.orElseSucceed(() => null));
          let isRecovery = false;
          if (existing !== null) {
            if (existing.bodySha256 !== bodySha256) {
              return refusal("idempotency_conflict");
            }
            if (existing.state === "recorded" && existing.outcomeJson !== null) {
              return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
            }
            isRecovery = true;
            const existingReceipt = yield* deps.commandReceipts
              .getByCommandId(commandId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(existingReceipt)) {
              const events = yield* readStoredCommandEvents(commandId);
              const derived =
                deriveReplyOutcomeFromEvents(events, action.messageId) ?? PRUNED_UNKNOWN_BODY;
              yield* deps.companyStore
                .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
                .pipe(Effect.ignore);
              return { status: 200, body: derived };
            }
          }

          const eligible = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
          if (!eligible.ok) return refusal("not_available");

          // Pre-check queue bound BEFORE redeeming the ticket so a full queue never burns a ticket.
          const records = yield* deps.projectionStore
            .getThreadRecords(typedThreadId, ["runs", "messages"])
            .pipe(Effect.orElseSucceed(() => null));
          if (records !== null) {
            const erased = yield* deps.companyStore
              .isMemberErased(ticketClaims.actor.ref)
              .pipe(Effect.orElseSucceed(() => false));
            const previewActor: CompanyWorkActor = {
              ref: erased ? null : ticketClaims.actor.ref,
              role: ticketClaims.actor.role,
              authority: ticketClaims.actor.authority,
              via: admitted.answer.client.kind,
              ticket: ticketClaims.act.ticket,
              stampedAt: ticketClaims.stampedAt,
            };
            const boundOk = yield* checkCompanyQueueBound({
              threadId: typedThreadId,
              runs: records.runs,
              messages: records.messages,
              incomingActor: previewActor,
            }).pipe(
              Effect.as(true),
              Effect.catchTags({ CompanyQueueFullError: () => Effect.succeed(false) }),
            );
            if (!boundOk) {
              return refusal("queue_full");
            }
          }

          if (existing === null) {
            const inserted = yield* deps.companyStore
              .insertPendingAction({
                key: actionKey,
                ticketId: ticketClaims.act.ticket,
                actionId: action.actionId,
                kind: "reply",
                threadId: typedThreadId,
                requestId: null,
                runId: null,
                bodySha256,
                commandId,
                actorRef: ticketClaims.actor.ref,
                actorRole: ticketClaims.actor.role,
              })
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
            if (!inserted) return refusal("unavailable");
          }

          // Commit point: serialized online ticket redemption on Platform via Desktop connector (§6.3).
          const redeemed = yield* deps.connector.redeem({
            kind: "Reply",
            ticket,
            action,
            sig,
            text,
            recover: isRecovery,
          });
          if (!redeemed.ok) {
            return { status: redeemed.status, body: { error: redeemed.code } };
          }
          if (redeemed.answer.outcome === "abandoned") {
            return refusal("authority_changed");
          }

          const erased = yield* deps.companyStore
            .isMemberErased(redeemed.answer.actor.ref)
            .pipe(Effect.orElseSucceed(() => true));
          const companyActor: CompanyWorkActor = {
            ref: erased ? null : redeemed.answer.actor.ref,
            role: redeemed.answer.actor.role,
            authority: redeemed.answer.actor.authority,
            via: admitted.answer.client.kind,
            ticket: redeemed.answer.ticketId,
            stampedAt: ticketClaims.stampedAt,
          };

          const sendResult = yield* sendToThreadWithCompanyActor(deps.threadManagement, {
            projectId: eligible.thread.projectId,
            threadId: typedThreadId,
            commandId,
            messageId: typedMessageId,
            text,
            attachments: [],
            mode: "queue",
            createdBy: "user",
            creationSource: "mobile",
            companyActor,
          }).pipe(
            Effect.map((value) => ({ ok: true as const, value })),
            Effect.catch((error) => Effect.succeed({ ok: false as const, error })),
          );

          if (!sendResult.ok) {
            if (isQueueFullFailure(sendResult.error)) {
              yield* settleBestEffort(redeemed.answer.ticketId, "not_executed");
              return refusal("queue_full");
            }
            yield* settleBestEffort(redeemed.answer.ticketId, "failed");
            return refusal("unavailable");
          }

          const outcome = deriveReplyOutcomeFromEvents(
            sendResult.value.dispatch.storedEvents,
            action.messageId,
          ) ?? {
            recorded: {
              state:
                sendResult.value.run.status === "queued"
                  ? ("queued" as const)
                  : ("started" as const),
              messageId: action.messageId,
              runId: String(sendResult.value.run.id),
              at: formatUtcRfc3339(sendResult.value.message.createdAt),
            },
          };

          yield* deps.companyStore
            .recordActionOutcome({
              key: actionKey,
              outcomeJson: encodeJsonValue(outcome),
              actorRef: companyActor.ref,
              actorRole: redeemed.answer.actor.role,
            })
            .pipe(Effect.ignore);
          yield* settleBestEffort(redeemed.answer.ticketId, outcome.recorded.state);
          return { status: 200, body: outcome };
        }),
      );
    },
  );

  const postStop: CompanyDoorServiceShape["postStop"] = Effect.fn("companyDoor.postStop")(
    function* ({ admitted, threadId, body }) {
      if (!isCompanyOpaqueId(threadId)) return refusal("not_available");
      if (isPlainObject(body) && isReservedCompanyActionAttempt(body)) {
        return refusal("kind_not_enabled");
      }
      if (admitted.answer.authority !== "reply" && admitted.answer.authority !== "approve") {
        return refusal("authority_changed");
      }
      if (!isPlainObject(body) || !hasExactKeys(body, new Set(["ticket", "action", "sig"]))) {
        return refusal("bad_signature");
      }
      const { ticket, action: rawAction, sig } = body;
      if (typeof ticket !== "string" || typeof sig !== "string") {
        return refusal("bad_signature");
      }
      const action = parseStopAction(rawAction);
      if (action === null || action.thread !== threadId) {
        return refusal("bad_signature");
      }
      const built = buildCompanyActionBytes("Stop", action);
      if (built === null || !built.enabled) {
        return refusal("bad_signature");
      }
      const ticketClaims = verifyTicketBinding(
        ticket,
        "Stop",
        built.sha256,
        action,
        admitted,
        sig,
        built.bytes,
      );
      if (ticketClaims === null) {
        return refusal("bad_signature");
      }

      const typedThreadId = ThreadId.make(threadId);
      const typedRunId = RunId.make(action.run);
      const commandId = CommandId.make(`company:stop:${action.actionId}`);
      const actionKey = `stop:${action.actionId}`;
      const bodySha256 = companySha256Hex(
        companyWorkCanonicalJson({ thread: threadId, run: action.run }),
      );

      return yield* withKeyLock(
        actionKey,
        Effect.gen(function* () {
          const existing = yield* deps.companyStore
            .getAction(actionKey)
            .pipe(Effect.orElseSucceed(() => null));
          let isRecovery = false;
          if (existing !== null) {
            if (existing.bodySha256 !== bodySha256) {
              return refusal("idempotency_conflict");
            }
            if (existing.state === "recorded" && existing.outcomeJson !== null) {
              return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
            }
            isRecovery = true;
            const existingReceipt = yield* deps.commandReceipts
              .getByCommandId(commandId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(existingReceipt)) {
              const events = yield* readStoredCommandEvents(commandId);
              const derived =
                events.length > 0
                  ? {
                      recorded: {
                        run: action.run,
                        stopped: true as const,
                        at: formatUtcRfc3339(events[0]!.event.occurredAt),
                      },
                    }
                  : PRUNED_UNKNOWN_BODY;
              yield* deps.companyStore
                .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
                .pipe(Effect.ignore);
              return { status: 200, body: derived };
            }
          }

          const eligible = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
          if (!eligible.ok) return refusal("not_available");

          // Verify target run is currently active on this thread BEFORE redeeming ticket.
          const records = yield* deps.projectionStore
            .getThreadRecords(typedThreadId, ["runs"])
            .pipe(Effect.orElseSucceed(() => null));
          const targetRun = records?.runs.find((run) => String(run.id) === action.run);
          if (targetRun === undefined || !ThreadManagementService.isActiveRun(targetRun)) {
            return refusal("run_changed");
          }

          if (existing === null) {
            const inserted = yield* deps.companyStore
              .insertPendingAction({
                key: actionKey,
                ticketId: ticketClaims.act.ticket,
                actionId: action.actionId,
                kind: "stop",
                threadId: typedThreadId,
                requestId: null,
                runId: typedRunId,
                bodySha256,
                commandId,
                actorRef: ticketClaims.actor.ref,
                actorRole: ticketClaims.actor.role,
              })
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
            if (!inserted) return refusal("unavailable");
          }

          const redeemed = yield* deps.connector.redeem({
            kind: "Stop",
            ticket,
            action,
            sig,
            recover: isRecovery,
          });
          if (!redeemed.ok) {
            return { status: redeemed.status, body: { error: redeemed.code } };
          }
          if (redeemed.answer.outcome === "abandoned") {
            return refusal("authority_changed");
          }

          const interruptResult = yield* deps.threadManagement
            .interruptThread({
              projectId: eligible.thread.projectId,
              commandId,
              threadId: typedThreadId,
              runId: typedRunId,
              reason: "Stopped via company door",
            })
            .pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.orElseSucceed(() => ({ ok: false as const })),
            );

          if (!interruptResult.ok) {
            yield* settleBestEffort(redeemed.answer.ticketId, "failed");
            return refusal("unavailable");
          }
          if (interruptResult.value.type !== "interrupt_requested") {
            yield* settleBestEffort(redeemed.answer.ticketId, "not_executed");
            return refusal("run_changed");
          }

          const outcome = {
            recorded: {
              run: action.run,
              stopped: true as const,
              at: formatUtcRfc3339(DateTime.makeUnsafe(now())),
            },
          };
          yield* deps.companyStore
            .recordActionOutcome({
              key: actionKey,
              outcomeJson: encodeJsonValue(outcome),
            })
            .pipe(Effect.ignore);
          yield* settleBestEffort(redeemed.answer.ticketId, "stopped");
          return { status: 200, body: outcome };
        }),
      );
    },
  );

  const postDeny: CompanyDoorServiceShape["postDeny"] = Effect.fn("companyDoor.postDeny")(
    function* ({ admitted, threadId, requestId, body }) {
      // Strictly refuse AllowOnce and Answer per Binding Gate G-ACP HOLD (`403 kind_not_enabled`).
      if (isPlainObject(body) && isReservedCompanyActionAttempt(body)) {
        return refusal("kind_not_enabled");
      }
      if (!isCompanyOpaqueId(threadId) || !isCompanyOpaqueId(requestId)) {
        return refusal("not_available");
      }
      if (admitted.answer.authority !== "reply" && admitted.answer.authority !== "approve") {
        return refusal("authority_changed");
      }
      if (!isPlainObject(body) || !hasExactKeys(body, new Set(["ticket", "action", "sig"]))) {
        return refusal("bad_signature");
      }
      const { ticket, action: rawAction, sig } = body;
      if (typeof ticket !== "string" || typeof sig !== "string") {
        return refusal("bad_signature");
      }
      const action = parseDenyAction(rawAction);
      if (action === null || action.thread !== threadId || action.request !== requestId) {
        return refusal("bad_signature");
      }
      const built = buildCompanyActionBytes("Deny", action);
      if (built === null || !built.enabled) {
        return refusal("bad_signature");
      }
      const ticketClaims = verifyTicketBinding(
        ticket,
        "Deny",
        built.sha256,
        action,
        admitted,
        sig,
        built.bytes,
      );
      if (ticketClaims === null) {
        return refusal("bad_signature");
      }

      const typedThreadId = ThreadId.make(threadId);
      const typedRequestId = RuntimeRequestId.make(requestId);
      const commandId = CommandId.make(`company:deny:${action.actionId}`);
      const actionKey = `deny:${action.actionId}`;
      const bodySha256 = companySha256Hex(
        companyWorkCanonicalJson({
          thread: threadId,
          request: requestId,
          evidenceSha256: action.evidenceSha256,
          cause: action.cause,
        }),
      );

      const buildAlreadyResolved = Effect.fn("companyDoor.buildAlreadyResolved")(function* (
        req: OrchestrationV2RuntimeRequest,
      ) {
        const [recordedResolver, erasedMembers] = yield* Effect.all([
          deps.companyStore
            .getRequestResolver(typedRequestId)
            .pipe(Effect.orElseSucceed(() => null)),
          deps.companyStore.listErasedMembers().pipe(Effect.orElseSucceed(() => null)),
        ]);
        const resolver =
          resolveCompanyRequestResolver({
            requestStatus: req.status,
            recordedResolver: recordedResolver ?? undefined,
            erasedMembers,
          }) ?? "unknown";
        const decision = mapNativeApprovalDecision(req.decision) ?? "other";
        return refusal("already_resolved", { decision, resolver });
      });

      return yield* withKeyLock(
        actionKey,
        Effect.gen(function* () {
          const existing = yield* deps.companyStore
            .getAction(actionKey)
            .pipe(Effect.orElseSucceed(() => null));
          let isRecovery = false;
          if (existing !== null) {
            if (existing.bodySha256 !== bodySha256) {
              return refusal("idempotency_conflict");
            }
            if (existing.state === "recorded" && existing.outcomeJson !== null) {
              return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
            }
            isRecovery = true;
            const existingReceipt = yield* deps.commandReceipts
              .getByCommandId(commandId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(existingReceipt)) {
              const events = yield* readStoredCommandEvents(commandId);
              const derived = deriveDenyOutcomeFromEvents(events, requestId) ?? PRUNED_UNKNOWN_BODY;
              yield* deps.companyStore
                .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
                .pipe(Effect.ignore);
              return { status: 200, body: derived };
            }
          }

          const eligible = yield* checkCompanyThreadEligibility(typedThreadId, admitted);
          if (!eligible.ok) return refusal("not_available");

          const ctx = yield* deps.projectionStore
            .getRuntimeResponseContext(typedThreadId, typedRequestId)
            .pipe(Effect.orElseSucceed(() => null));
          if (ctx === null || ctx.request === undefined || ctx.item === undefined) {
            return refusal("not_available");
          }
          if (ctx.item.type !== "approval_request") {
            return refusal("not_available");
          }
          if (ctx.request.status !== "pending") {
            return yield* buildAlreadyResolved(ctx.request);
          }

          if (existing === null) {
            const inserted = yield* deps.companyStore
              .insertPendingAction({
                key: actionKey,
                ticketId: ticketClaims.act.ticket,
                actionId: action.actionId,
                kind: "deny",
                threadId: typedThreadId,
                requestId: typedRequestId,
                runId: null,
                bodySha256,
                commandId,
                actorRef: ticketClaims.actor.ref,
                actorRole: ticketClaims.actor.role,
              })
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
            if (!inserted) return refusal("unavailable");
          }

          // Deny works WITH OR WITHOUT evidence (`action.evidenceSha256` may be `null` or sha256).
          const redeemed = yield* deps.connector.redeem({
            kind: "Deny",
            ticket,
            action,
            sig,
            recover: isRecovery,
          });
          if (!redeemed.ok) {
            return { status: redeemed.status, body: { error: redeemed.code } };
          }
          if (redeemed.answer.outcome === "abandoned") {
            return refusal("authority_changed");
          }

          const erased = yield* deps.companyStore
            .isMemberErased(redeemed.answer.actor.ref)
            .pipe(Effect.orElseSucceed(() => true));
          const resolvedActorRef = erased ? null : redeemed.answer.actor.ref;

          const dispatched = yield* deps.threadManagement
            .dispatch({
              type: "runtime-request.respond",
              commandId,
              threadId: typedThreadId,
              requestId: typedRequestId,
              decision: "decline",
            })
            .pipe(
              Effect.map((value) => ({ ok: true as const, value })),
              Effect.orElseSucceed(() => ({ ok: false as const })),
            );

          if (!dispatched.ok) {
            const refreshed = yield* deps.projectionStore
              .getRuntimeResponseContext(typedThreadId, typedRequestId)
              .pipe(Effect.orElseSucceed(() => null));
            if (refreshed?.request !== undefined && refreshed.request.status !== "pending") {
              yield* settleBestEffort(redeemed.answer.ticketId, "already_resolved");
              return yield* buildAlreadyResolved(refreshed.request);
            }
            yield* settleBestEffort(redeemed.answer.ticketId, "failed");
            return refusal("unavailable");
          }

          yield* deps.companyStore
            .recordRequestResolver({
              requestId: typedRequestId,
              threadId: typedThreadId,
              ticketId: redeemed.answer.ticketId,
              actorRef: resolvedActorRef,
              actorRole: redeemed.answer.actor.role,
              decision: "deny",
            })
            .pipe(Effect.ignore);

          const outcome = deriveDenyOutcomeFromEvents(dispatched.value.storedEvents, requestId) ?? {
            recorded: {
              decision: "deny" as const,
              request: requestId,
              at: formatUtcRfc3339(DateTime.makeUnsafe(now())),
            },
            delivery: "pending" as const,
          };

          yield* deps.companyStore
            .recordActionOutcome({
              key: actionKey,
              outcomeJson: encodeJsonValue(outcome),
              actorRef: resolvedActorRef,
              actorRole: redeemed.answer.actor.role,
            })
            .pipe(Effect.ignore);
          yield* settleBestEffort(redeemed.answer.ticketId, "denied");
          return { status: 200, body: outcome };
        }),
      );
    },
  );

  const refuseReservedKind: CompanyDoorServiceShape["refuseReservedKind"] = () =>
    Effect.succeed(refusal("kind_not_enabled"));

  return CompanyDoorService.of({
    hub,
    admit: deps.connector.admit,
    getLocalIdentity,
    postLocalCountersign,
    postLocalMemberErased,
    getStatus,
    listThreads,
    getThreadDetail,
    getThreadHistory,
    pollThreadEvents,
    getTurnDiff,
    postReply,
    postStop,
    postDeny,
    refuseReservedKind,
  });
});
