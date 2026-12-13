// @effect-diagnostics globalDate:off
import {
  CommandId,
  MessageId,
  ProjectId,
  RuntimeRequestId,
  ThreadId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Scope from "effect/Scope";
import * as Semaphore from "effect/Semaphore";
import * as Stream from "effect/Stream";
import * as SqlClient from "effect/sql/SqlClient";

import * as EnvironmentKeys from "../../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { buildBoundedThreadProjection } from "../../orchestration-v2/threadHistoryPaging.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { makePhoneChallengeStore, type PhoneChallengeStore } from "./challengeStore.ts";
import type { AdmittedPhoneRequest, DesktopConnectorClient } from "./connectorClient.ts";
import { makePhoneCursorSigner, PHONE_DOOR_CONTRACT, type PhoneCursorSigner } from "./cursor.ts";
import {
  makePhoneInvalidationHub,
  type PhoneInvalidationHub,
  type PhoneReadGate,
} from "./invalidationHub.ts";
import type { PhoneOwnerSessionRegistryShape } from "./ownerSessionRegistry.ts";
import { ownerIntakeLookupKey, type PhoneDoorStoreShape } from "./phoneStore.ts";
import {
  mapNativeApprovalDecision,
  projectPhoneRow,
  projectTurnItemForPhone,
  type WirePhoneEvent,
  type WirePhoneItem,
  type WirePhoneRequestDelivery,
  type WirePhoneRow,
} from "./projection.ts";
import {
  isSha256Hex,
  normalizeEnvironmentPublicKeyPem,
  PHONE_DOOR_REFUSAL_STATUS,
  SAFE_ID_RE,
  sha256Hex,
  verifyWorkPhoneDeviceSignature,
  WORK_PHONE_CONTRACT,
  WORK_PHONE_LIMITS,
  workPhoneSignedBytes,
  workPhoneSortedJson,
  type PhoneDoorRefusalCode,
  type WorkPhoneSignedDomain,
} from "./protocol.ts";
import { convertPhoneAnswersToNative, isQuestionAnswerableOnPhone } from "./questionSupport.ts";
import { phoneViewsEqual } from "./viewRevision.ts";
import { verifyBeforeDelivery, type PhoneVisibilityScope } from "./visibilityEligibility.ts";

export interface PhoneDoorResponse {
  readonly status: number;
  readonly body: unknown;
}

export interface PhoneDoorServiceDeps {
  readonly connector: DesktopConnectorClient;
  readonly phoneStore: PhoneDoorStoreShape;
  readonly ownerSessions: PhoneOwnerSessionRegistryShape;
  readonly threadManagement: ThreadManagementService.ThreadManagementService["Service"];
  readonly orchestrator: Orchestrator.OrchestratorV2["Service"];
  readonly projectionStore: ProjectionStore.ProjectionStoreV2["Service"];
  readonly projectStore: ProjectStore.ProjectStoreV2["Service"];
  readonly commandReceipts: CommandReceiptStore.CommandReceiptStoreV2["Service"];
  readonly eventSink: EventSink.EventSinkV2["Service"];
  readonly applicationEvents: OrchestrationEventStore.OrchestrationEventStore["Service"];
  readonly serverSettings: ServerSettings.ServerSettingsService["Service"];
  readonly managedFolders: ManagedProjectFolders.ManagedProjectFolders["Service"];
  readonly sql: SqlClient.SqlClient;
  readonly serverEnvironment: ServerEnvironment.ServerEnvironment["Service"];
  readonly environmentSigningKey: EnvironmentKeys.EnvironmentSigningKey["Service"];
  readonly cursorSigner?: PhoneCursorSigner;
  readonly challengeStore?: PhoneChallengeStore;
  readonly now?: () => number;
}

export interface PhoneDoorServiceShape {
  readonly hub: PhoneInvalidationHub;
  readonly challengeStore: PhoneChallengeStore;
  readonly admit: (input: {
    readonly assertion: string;
    readonly method: string;
    readonly path: string;
  }) => ReturnType<DesktopConnectorClient["admit"]>;
  readonly getStatus: (admitted: AdmittedPhoneRequest) => Effect.Effect<PhoneDoorResponse>;
  readonly listThreads: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly group: string | null;
    readonly cursor: string | null;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly getThreadDetail: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly getThreadHistory: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly cursor: string | null;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly pollThreadEvents: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly after: string | null;
    readonly waitSeconds: number;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly postReply: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly body: unknown;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly postQuestionAnswer: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly requestId: string;
    readonly body: unknown;
    readonly rawAnswersJson?: string | undefined;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly postApprovalChallenge: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly requestId: string;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly postApprovalDecision: (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: string;
    readonly requestId: string;
    readonly body: unknown;
  }) => Effect.Effect<PhoneDoorResponse>;
  readonly getLocalIdentity: () => Effect.Effect<PhoneDoorResponse>;
  readonly postLocalCountersign: (body: unknown) => Effect.Effect<PhoneDoorResponse>;
  readonly postLocalOwnerSession: (body: unknown) => Effect.Effect<PhoneDoorResponse>;
  readonly deleteLocalOwnerSession: (input: {
    readonly sessionId?: string | undefined;
    readonly childId?: string | undefined;
  }) => Effect.Effect<PhoneDoorResponse>;
}

export class PhoneDoorService extends Context.Service<PhoneDoorService, PhoneDoorServiceShape>()(
  "t3/atum/phone/phoneDoorService",
) {}

function refusal(
  code: PhoneDoorRefusalCode,
  extra?: Readonly<Record<string, unknown>>,
): PhoneDoorResponse {
  return {
    status: PHONE_DOOR_REFUSAL_STATUS[code],
    body: { error: code, ...extra },
  };
}

function toScope(admitted: AdmittedPhoneRequest): PhoneVisibilityScope {
  return {
    scopeGeneration: admitted.answer.scope,
    projectIds: admitted.answer.projectIds,
  };
}

function encodeJsonValue(value: unknown): string {
  return JSON.stringify(value);
}

function decodeStoredOutcomeJson(raw: string): unknown {
  return JSON.parse(raw) as unknown;
}

function tryParseJson(
  raw: string,
): { readonly ok: true; readonly value: unknown } | { readonly ok: false } {
  try {
    return { ok: true, value: JSON.parse(raw) as unknown };
  } catch {
    return { ok: false };
  }
}

function encodeJsonByteLength(value: unknown): number {
  return Buffer.byteLength(JSON.stringify(value), "utf8");
}

function tryBuildEnvelopeBytes(
  domain: WorkPhoneSignedDomain,
  envelope: Record<string, unknown>,
): { readonly canonical: string; readonly signedBytes: Buffer } | null {
  try {
    return {
      canonical: workPhoneSortedJson(envelope),
      signedBytes: workPhoneSignedBytes(domain, envelope),
    };
  } catch {
    return null;
  }
}

function tryNormalizePem(pem: string): string | null {
  try {
    return normalizeEnvironmentPublicKeyPem(pem);
  } catch {
    return null;
  }
}

interface BaseEnvelopeFields {
  readonly owner: string;
  readonly mac: { readonly id: string; readonly epoch: number; readonly route: number };
  readonly env: string;
  readonly phone: { readonly id: string; readonly epoch: number };
  readonly thread: string;
  readonly iat: number;
}

function validateBaseEnvelope(
  raw: unknown,
  admitted: AdmittedPhoneRequest,
  expectedThreadId: string,
  nowMs: number,
): BaseEnvelopeFields | null {
  if (raw === null || typeof raw !== "object" || Array.isArray(raw)) return null;
  const r = raw as Record<string, unknown>;
  const mac = r.mac as Record<string, unknown> | undefined;
  const phone = r.phone as Record<string, unknown> | undefined;
  if (
    r.owner !== admitted.answer.owner ||
    r.env !== admitted.assertion.env ||
    r.thread !== expectedThreadId ||
    typeof r.iat !== "number" ||
    !Number.isSafeInteger(r.iat) ||
    mac === undefined ||
    mac === null ||
    typeof mac !== "object" ||
    mac.id !== admitted.assertion.macId ||
    mac.epoch !== admitted.assertion.macEpoch ||
    mac.route !== admitted.assertion.macRoute ||
    phone === undefined ||
    phone === null ||
    typeof phone !== "object" ||
    phone.id !== admitted.answer.phoneId ||
    phone.epoch !== admitted.assertion.phoneEpoch
  ) {
    return null;
  }
  const nowSec = Math.floor(nowMs / 1000);
  if (Math.abs(nowSec - r.iat) > WORK_PHONE_LIMITS.mutationIatToleranceSeconds) {
    return null;
  }
  return {
    owner: r.owner as string,
    mac: {
      id: mac.id as string,
      epoch: mac.epoch as number,
      route: mac.route as number,
    },
    env: r.env as string,
    phone: {
      id: phone.id as string,
      epoch: phone.epoch as number,
    },
    thread: r.thread as string,
    iat: r.iat,
  };
}

function isPlainRecord(value: unknown): value is Record<string, unknown> {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

/**
 * Derive Reply outcome from the command's own `run.created` event (§6.8 A-8).
 * Returns `null` if events have been pruned (caller writes `unknown`).
 */
function deriveReplyOutcomeFromEvents(
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  messageId: string,
): {
  readonly recorded: {
    readonly state: "started" | "queued";
    readonly messageId: string;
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
      at: DateTime.formatIso(runCreated.event.occurredAt),
    },
  };
}

/**
 * Derive Answer outcome from the command's own `runtime-request.updated` event (§6.8).
 */
function deriveAnswerOutcomeFromEvents(
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
): { readonly recorded: { readonly at: string }; readonly delivery: "pending" } | null {
  const reqUpdated = storedEvents.find(({ event }) => event.type === "runtime-request.updated");
  if (reqUpdated === undefined) return null;
  return {
    recorded: { at: DateTime.formatIso(reqUpdated.event.occurredAt) },
    delivery: "pending",
  };
}

/**
 * Derive Decision outcome from the command's own `runtime-request.updated` event (§6.8, §9.6).
 */
function deriveDecisionOutcomeFromEvents(
  storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  fallbackDecision: "allow_once" | "deny",
): {
  readonly recorded: { readonly decision: "allow_once" | "deny"; readonly at: string };
  readonly delivery: "pending";
} | null {
  const reqUpdated = storedEvents.find(({ event }) => event.type === "runtime-request.updated");
  if (reqUpdated === undefined || reqUpdated.event.type !== "runtime-request.updated") return null;
  const mapped = mapNativeApprovalDecision(reqUpdated.event.payload.decision);
  const decision = mapped === "allow_once" || mapped === "deny" ? mapped : fallbackDecision;
  return {
    recorded: {
      decision,
      at: DateTime.formatIso(reqUpdated.event.occurredAt),
    },
    delivery: "pending",
  };
}

interface PhoneEventPosition {
  readonly sequence: number;
  readonly pendingDelivery: ReadonlyArray<RuntimeRequestId>;
}

function pendingDeliveries(
  items: ReadonlyArray<WirePhoneItem>,
  previous: ReadonlyArray<RuntimeRequestId> = [],
): ReadonlyArray<RuntimeRequestId> {
  const ids = new Set(previous);
  for (const item of items) {
    if (item.type !== "request") continue;
    const id = RuntimeRequestId.make(item.id);
    if (item.delivery === "pending") ids.add(id);
    else ids.delete(id);
  }
  return Array.from(ids);
}

export const makePhoneDoorService = Effect.fn("phoneDoor.makePhoneDoorService")(function* (
  deps: PhoneDoorServiceDeps,
): Effect.fn.Return<PhoneDoorServiceShape, never, Scope.Scope> {
  const now = deps.now ?? (() => Date.now());
  const cursorSigner = deps.cursorSigner ?? makePhoneCursorSigner();
  const challengeStore = deps.challengeStore ?? makePhoneChallengeStore({ now });

  const hub = yield* makePhoneInvalidationHub({
    ...(deps.serverSettings.visibilityAuthorityChanges !== undefined
      ? { visibilityAuthorityChanges: deps.serverSettings.visibilityAuthorityChanges }
      : {}),
    ...(deps.orchestrator.visibilityClock !== undefined
      ? { visibilityClock: deps.orchestrator.visibilityClock }
      : {}),
    desktopScopeLongPoll: deps.connector.scopeLongPoll,
  });

  // Void live approval challenges immediately on visibility clock or settings changes without
  // holding an idle Desktop /phone-scope long-poll while no phone read is waiting (§6.4, §9.6).
  if (deps.orchestrator.visibilityClock !== undefined) {
    const clock = deps.orchestrator.visibilityClock;
    yield* Effect.acquireRelease(
      Effect.sync(() =>
        clock.subscribeListener((event) => {
          if (event.kind === "thread") {
            challengeStore.voidForThread(event.threadId);
          } else {
            challengeStore.voidAll();
          }
        }),
      ),
      (unsubscribe) => Effect.sync(unsubscribe),
    );
  }
  if (deps.serverSettings.visibilityAuthorityChanges !== undefined) {
    yield* deps.serverSettings.visibilityAuthorityChanges.pipe(
      Stream.runForEach(() =>
        Effect.sync(() => {
          challengeStore.voidAll();
        }),
      ),
      Effect.forkScoped,
    );
  }

  // Per-key serialization semaphore for §6.8 action record steps 1–3.
  const keySemaphores = new Map<string, Semaphore.Semaphore>();
  const getKeySemaphore = (key: string): Semaphore.Semaphore => {
    let sem = keySemaphores.get(key);
    if (sem === undefined) {
      sem = Semaphore.makeUnsafe(1);
      if (keySemaphores.size > 4_096) keySemaphores.clear();
      keySemaphores.set(key, sem);
    }
    return sem;
  };
  const withKeyLock = <A>(key: string, effect: Effect.Effect<A>): Effect.Effect<A> =>
    getKeySemaphore(key).withPermits(1)(effect);

  const provideFolders = <A, E>(
    effect: Effect.Effect<A, E, ManagedProjectFolders.ManagedProjectFolders>,
  ): Effect.Effect<A, E> =>
    effect.pipe(
      Effect.provideService(ManagedProjectFolders.ManagedProjectFolders, deps.managedFolders),
    );

  const checkThreadEligibility = (threadId: ThreadId, scope: PhoneVisibilityScope) => {
    const fn = deps.threadManagement.threadEligibility;
    if (fn === undefined) {
      return Effect.succeed({ ok: false as const, reason: "unavailable" as const });
    }
    return provideFolders(fn(threadId, scope)).pipe(
      Effect.orElseSucceed(() => ({ ok: false as const, reason: "unavailable" as const })),
    );
  };

  const checkListEligibility = (scope: PhoneVisibilityScope) => {
    const fn = deps.threadManagement.listEligibleThreads;
    if (fn === undefined) {
      return Effect.succeed({ ok: false as const, reason: "unavailable" as const });
    }
    return provideFolders(fn(scope)).pipe(
      Effect.orElseSucceed(() => ({ ok: false as const, reason: "unavailable" as const })),
    );
  };

  const loadProjectNameMap = Effect.fn("phoneDoor.loadProjectNameMap")(function* (
    projectIds: ReadonlyArray<ProjectId>,
  ) {
    const names = new Map<string, string>();
    const unique = [...new Set(projectIds)];
    for (const projectId of unique) {
      const project = yield* deps.projectStore
        .get(projectId)
        .pipe(Effect.orElseSucceed(() => Option.none()));
      if (Option.isSome(project)) {
        names.set(projectId, project.value.title);
      } else {
        names.set(projectId, projectId);
      }
    }
    return names;
  });

  /**
   * Resolve delivery status for resolved runtime requests (§9.6): `failed` on delivery-fail/failed outbox,
   * `delivered` only on `succeeded` outbox, `pending` while `pending`/`running`, else `unknown`.
   */
  const loadRequestDeliveryMap = Effect.fn("phoneDoor.loadRequestDeliveryMap")(function* (
    threadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const result = new Map<RuntimeRequestId, Exclude<WirePhoneRequestDelivery, null>>();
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
      readonly created_at: string;
    }>`
      SELECT effect_id, status, created_at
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
      if (row === undefined) {
        result.set(requestId, "unknown");
      } else if (row.status === "succeeded") {
        result.set(requestId, "delivered");
      } else if (row.status === "failed") {
        result.set(requestId, "failed");
      } else if (row.status === "pending" || row.status === "running") {
        result.set(requestId, "pending");
      } else {
        result.set(requestId, "unknown");
      }
    }
    return result;
  });

  const loadResolvedByThisPhoneSet = Effect.fn("phoneDoor.loadResolvedByThisPhoneSet")(function* (
    phoneId: string,
    threadId: ThreadId,
    requestIds: ReadonlyArray<RuntimeRequestId>,
  ) {
    const set = new Set<RuntimeRequestId>();
    for (const requestId of requestIds) {
      const matched = yield* deps.phoneStore
        .hasRecordedActionForPhoneRequest({ phoneId, threadId, requestId })
        .pipe(Effect.orElseSucceed(() => false));
      if (matched) set.add(requestId);
    }
    return set;
  });

  const projectItemsForThread = Effect.fn("phoneDoor.projectItemsForThread")(function* (input: {
    readonly admitted: AdmittedPhoneRequest;
    readonly threadId: ThreadId;
    readonly entries: ReadonlyArray<{
      readonly sourceThreadId: ThreadId;
      readonly item: OrchestrationV2TurnItem;
    }>;
    readonly messages: ReadonlyArray<{
      readonly sourceThreadId: ThreadId;
      readonly message: OrchestrationV2ConversationMessage;
    }>;
    readonly runtimeRequests: ReadonlyArray<OrchestrationV2RuntimeRequest>;
  }) {
    const sourceThreadIds = [
      ...new Set([input.threadId, ...input.entries.map((e) => e.sourceThreadId)]),
    ];
    const requestIds = input.entries.flatMap(({ item }) =>
      item.type === "approval_request" || item.type === "user_input_request"
        ? [item.requestId]
        : [],
    );

    const [ownerIntakeMap, evidenceMap, questionSupportMap, resolvedByPhoneSet, deliveryMap] =
      yield* Effect.all([
        deps.phoneStore
          .getOwnerIntakeByThread(sourceThreadIds)
          .pipe(Effect.orElseSucceed(() => new Map())),
        deps.phoneStore
          .getApprovalEvidenceByRequestIds(requestIds)
          .pipe(Effect.orElseSucceed(() => new Map())),
        deps.phoneStore
          .getQuestionSupportByRequestIds(requestIds)
          .pipe(Effect.orElseSucceed(() => new Map())),
        loadResolvedByThisPhoneSet(input.admitted.answer.phoneId, input.threadId, requestIds),
        loadRequestDeliveryMap(input.threadId, requestIds),
      ]);

    const messagesBySourceKey = new Map<string, OrchestrationV2ConversationMessage>();
    for (const entry of input.messages) {
      messagesBySourceKey.set(
        ownerIntakeLookupKey(entry.sourceThreadId, entry.message.id),
        entry.message,
      );
    }
    const runtimeRequestsById = new Map<RuntimeRequestId, OrchestrationV2RuntimeRequest>(
      input.runtimeRequests.map((req) => [req.id, req]),
    );

    const items: Array<WirePhoneItem> = [];
    let partial = false;
    for (const entry of input.entries) {
      const projected = projectTurnItemForPhone(entry.item, {
        sourceThreadId: entry.sourceThreadId,
        messagesBySourceKey,
        ownerIntakeBySourceKey: ownerIntakeMap,
        runtimeRequestsById,
        evidenceByRequestId: evidenceMap,
        questionSupportByRequestId: questionSupportMap,
        resolvedByThisPhoneRequestIds: resolvedByPhoneSet,
        deliveryByRequestId: deliveryMap,
        granted: input.admitted.answer.granted,
      });
      if (projected.omitted) partial = true;
      if (projected.item !== null) items.push(projected.item);
    }
    return { items, partial };
  });

  const buildRowForThread = Effect.fn("phoneDoor.buildRowForThread")(function* (
    threadId: ThreadId,
  ): Effect.fn.Return<WirePhoneRow | null> {
    const selectSummaries = deps.orchestrator.selectPhoneRowSummaries;
    if (selectSummaries === undefined) return null;
    const summaries = yield* selectSummaries([threadId]).pipe(Effect.orElseSucceed(() => []));
    const summary = summaries[0];
    if (summary === undefined) return null;
    const projectNames = yield* loadProjectNameMap([summary.projectId]);
    return projectPhoneRow({
      summary,
      projectName: projectNames.get(summary.projectId) ?? summary.projectId,
    });
  });

  const readStoredCommandEvents = (
    commandId: CommandId,
  ): Effect.Effect<ReadonlyArray<OrchestrationV2StoredEvent>> =>
    deps.eventSink.readByCommandId({ commandId }).pipe(
      Stream.runCollect,
      Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
      Effect.orElseSucceed(() => []),
    );

  const getStatus: PhoneDoorServiceShape["getStatus"] = Effect.fn("phoneDoor.getStatus")(
    function* (admitted) {
      const authority =
        deps.serverSettings.visibilityAuthority !== undefined
          ? yield* deps.serverSettings.visibilityAuthority
          : { state: "unavailable" as const };
      return {
        status: 200,
        body: {
          door: WORK_PHONE_CONTRACT,
          visibility: authority.state === "verified" ? "verified" : "unavailable",
          projects: admitted.answer.projectIds.length,
          granted: {
            reply: admitted.answer.granted.reply,
            decide: admitted.answer.granted.decide,
          },
        },
      };
    },
  );

  const listThreads: PhoneDoorServiceShape["listThreads"] = Effect.fn("phoneDoor.listThreads")(
    function* ({ admitted, group, cursor }) {
      if (group !== "needs_you" && group !== "running" && group !== "recent") {
        return refusal("not_available");
      }
      const scope = toScope(admitted);
      const eligible = yield* checkListEligibility(scope);
      if (!eligible.ok) {
        return eligible.reason === "unavailable"
          ? refusal("visibility_unavailable")
          : refusal("not_available");
      }

      let offset = 0;
      const isLaterPage = cursor !== null && cursor.length > 0;
      if (isLaterPage) {
        const verified = cursorSigner.verify<{ readonly offset: number }>(cursor, {
          expectedKind: "list",
          contract: PHONE_DOOR_CONTRACT,
          macId: admitted.assertion.macId,
          phoneId: admitted.answer.phoneId,
          grantGeneration: admitted.answer.grantGeneration,
          currentView: eligible.view,
          subject: group,
        });
        if (!verified.ok) {
          return refusal("cursor_stale");
        }
        const pos = verified.payload.position;
        if (
          pos === null ||
          typeof pos !== "object" ||
          typeof pos.offset !== "number" ||
          !Number.isInteger(pos.offset) ||
          pos.offset < 0
        ) {
          return refusal("cursor_stale");
        }
        offset = pos.offset;
      }

      const listSummariesFn = deps.threadManagement.listPhoneThreadSummaries;
      if (listSummariesFn === undefined) {
        return refusal("visibility_unavailable");
      }
      const summaryResult = yield* provideFolders(listSummariesFn(scope)).pipe(
        Effect.orElseSucceed(() => ({
          ok: false as const,
          code: "visibility_unavailable" as const,
          status: 503 as const,
        })),
      );
      if (!summaryResult.ok) {
        return refusal(summaryResult.code);
      }
      if (!phoneViewsEqual(eligible.view, summaryResult.view)) {
        return refusal("view_changed");
      }

      const projectNames = yield* loadProjectNameMap(
        summaryResult.value.threads.map((row) => row.projectId),
      );
      const filtered = summaryResult.value.threads
        .filter((row) =>
          group === "needs_you"
            ? row.state === "needs_you"
            : group === "running"
              ? row.state === "running"
              : true,
        )
        .toSorted(
          (a, b) =>
            b.updatedAt.localeCompare(a.updatedAt) || String(b.id).localeCompare(String(a.id)),
        );

      const pageSlice = filtered.slice(offset, offset + WORK_PHONE_LIMITS.listPageSize);
      const hasNext = offset + WORK_PHONE_LIMITS.listPageSize < filtered.length;
      const projectedRows = pageSlice.map((summary) =>
        projectPhoneRow({
          summary,
          projectName: projectNames.get(summary.projectId) ?? summary.projectId,
        }),
      );
      const nextCursor = hasNext
        ? cursorSigner.sign({
            kind: "list",
            contract: PHONE_DOOR_CONTRACT,
            macId: admitted.assertion.macId,
            phoneId: admitted.answer.phoneId,
            grantGeneration: admitted.answer.grantGeneration,
            view: summaryResult.view,
            subject: group,
            position: { offset: offset + WORK_PHONE_LIMITS.listPageSize },
          })
        : null;

      const finalCheck = yield* verifyBeforeDelivery(
        summaryResult.view,
        isLaterPage
          ? { view: summaryResult.view, threads: projectedRows, next: nextCursor }
          : {
              view: summaryResult.view,
              counts: summaryResult.value.counts,
              threads: projectedRows,
              next: nextCursor,
            },
        checkListEligibility(scope),
      );
      if (!finalCheck.ok) {
        return refusal(finalCheck.code);
      }
      return { status: 200, body: finalCheck.value };
    },
  );

  const getThreadDetail: PhoneDoorServiceShape["getThreadDetail"] = Effect.fn(
    "phoneDoor.getThreadDetail",
  )(function* ({ admitted, threadId }) {
    if (!SAFE_ID_RE.test(threadId)) return refusal("not_available");
    const typedThreadId = ThreadId.make(threadId);
    const scope = toScope(admitted);

    const initialEligibility = yield* checkThreadEligibility(typedThreadId, scope);
    if (!initialEligibility.ok) {
      return initialEligibility.reason === "unavailable"
        ? refusal("visibility_unavailable")
        : refusal("not_available");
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

    const row = yield* buildRowForThread(typedThreadId);
    if (row === null) {
      return refusal("not_available");
    }

    const bounded = buildBoundedThreadProjection({
      projection: snapshotWindow.projection,
      snapshotSequence: snapshotWindow.snapshotSequence,
    });
    const visibleEntries = bounded.projection.visibleTurnItems;
    const sourceThreadIds = [
      ...new Set([typedThreadId, ...visibleEntries.map((entry) => entry.sourceThreadId)]),
    ];
    const allMessages: Array<{
      readonly sourceThreadId: ThreadId;
      readonly message: OrchestrationV2ConversationMessage;
    }> = [];
    for (const message of bounded.projection.messages) {
      allMessages.push({ sourceThreadId: message.threadId, message });
    }
    const loadedKeys = new Set(
      allMessages.map((entry) => ownerIntakeLookupKey(entry.sourceThreadId, entry.message.id)),
    );
    for (const sourceId of sourceThreadIds) {
      if (sourceId === typedThreadId) continue;
      const sourceRecords = yield* deps.projectionStore
        .getThreadRecords(sourceId, ["messages"])
        .pipe(Effect.orElseSucceed(() => null));
      if (sourceRecords !== null) {
        for (const msg of sourceRecords.messages) {
          const key = ownerIntakeLookupKey(sourceId, msg.id);
          if (!loadedKeys.has(key)) {
            loadedKeys.add(key);
            allMessages.push({ sourceThreadId: sourceId, message: msg });
          }
        }
      }
    }

    // Native snapshots retain pending cards separately when their turn has paged out.
    const visibleLocalIds = new Set(
      visibleEntries
        .filter((entry) => entry.sourceThreadId === typedThreadId)
        .map((entry) => entry.sourceItemId),
    );
    const retainedCards = bounded.projection.turnItems.filter(
      (item) =>
        (item.type === "approval_request" || item.type === "user_input_request") &&
        !visibleLocalIds.has(item.id),
    );
    const projected = yield* projectItemsForThread({
      admitted,
      threadId: typedThreadId,
      entries: [
        ...retainedCards.map((item) => ({ sourceThreadId: typedThreadId, item })),
        ...visibleEntries,
      ],
      messages: allMessages,
      runtimeRequests: bounded.projection.runtimeRequests,
    });

    const historyCursor =
      bounded.hasMoreHistory && bounded.historyCursor !== null
        ? cursorSigner.sign({
            kind: "history",
            contract: PHONE_DOOR_CONTRACT,
            macId: admitted.assertion.macId,
            phoneId: admitted.answer.phoneId,
            grantGeneration: admitted.answer.grantGeneration,
            view: initialEligibility.view,
            subject: threadId,
            position: { nativeCursor: bounded.historyCursor },
          })
        : null;

    const eventsCursor = cursorSigner.sign({
      kind: "events",
      contract: PHONE_DOOR_CONTRACT,
      macId: admitted.assertion.macId,
      phoneId: admitted.answer.phoneId,
      grantGeneration: admitted.answer.grantGeneration,
      view: initialEligibility.view,
      subject: threadId,
      position: {
        sequence: snapshotWindow.snapshotSequence,
        pendingDelivery: pendingDeliveries(projected.items),
      },
    });

    const finalCheck = yield* verifyBeforeDelivery(
      initialEligibility.view,
      {
        view: initialEligibility.view,
        thread: row,
        items: projected.items,
        history: historyCursor,
        events: eventsCursor,
        partial: projected.partial,
      },
      checkThreadEligibility(typedThreadId, scope),
    );
    if (!finalCheck.ok) {
      return refusal(finalCheck.code);
    }
    return { status: 200, body: finalCheck.value };
  });

  const getThreadHistory: PhoneDoorServiceShape["getThreadHistory"] = Effect.fn(
    "phoneDoor.getThreadHistory",
  )(function* ({ admitted, threadId, cursor }) {
    if (!SAFE_ID_RE.test(threadId)) return refusal("not_available");
    if (cursor === null || cursor.length === 0) return refusal("cursor_stale");
    const typedThreadId = ThreadId.make(threadId);
    const scope = toScope(admitted);

    const initialEligibility = yield* checkThreadEligibility(typedThreadId, scope);
    if (!initialEligibility.ok) {
      return initialEligibility.reason === "unavailable"
        ? refusal("visibility_unavailable")
        : refusal("not_available");
    }

    const verified = cursorSigner.verify<{ readonly nativeCursor: string }>(cursor, {
      expectedKind: "history",
      contract: PHONE_DOOR_CONTRACT,
      macId: admitted.assertion.macId,
      phoneId: admitted.answer.phoneId,
      grantGeneration: admitted.answer.grantGeneration,
      currentView: initialEligibility.view,
      subject: threadId,
    });
    if (
      !verified.ok ||
      verified.payload.position === null ||
      typeof verified.payload.position !== "object" ||
      typeof verified.payload.position.nativeCursor !== "string"
    ) {
      return refusal("cursor_stale");
    }

    const gatedHistoryFn = deps.threadManagement.getGatedThreadHistoryPage;
    if (gatedHistoryFn === undefined) return refusal("visibility_unavailable");

    const gate: PhoneReadGate = {
      check: checkThreadEligibility(typedThreadId, scope),
      expectedView: initialEligibility.view,
    };
    const historyResult = yield* gatedHistoryFn({
      threadId: typedThreadId,
      cursor: verified.payload.position.nativeCursor,
      gate,
    }).pipe(
      Effect.map((ok) => ({ ok: true as const, value: ok })),
      Effect.catch((error) => {
        if (
          typeof error === "object" &&
          error !== null &&
          "_tag" in error &&
          error._tag === "PhoneStreamGateError" &&
          "code" in error &&
          typeof error.code === "string"
        ) {
          return Effect.succeed({
            ok: false as const,
            code: error.code as PhoneDoorRefusalCode,
          });
        }
        return Effect.succeed({ ok: false as const, code: "not_available" as const });
      }),
    );
    if (!historyResult.ok) {
      return refusal(historyResult.code);
    }

    const { page, view: pageView } = historyResult.value;
    const sourceThreadIds = [
      ...new Set([typedThreadId, ...page.items.map((entry) => entry.sourceThreadId)]),
    ];
    const allMessages: Array<{
      readonly sourceThreadId: ThreadId;
      readonly message: OrchestrationV2ConversationMessage;
    }> = [];
    const runtimeRequests: Array<OrchestrationV2RuntimeRequest> = [];
    for (const sourceId of sourceThreadIds) {
      const records = yield* deps.projectionStore
        .getThreadRecords(sourceId, ["messages", "runtimeRequests"])
        .pipe(Effect.orElseSucceed(() => null));
      if (records !== null) {
        for (const msg of records.messages) {
          allMessages.push({ sourceThreadId: sourceId, message: msg });
        }
        if (sourceId === typedThreadId) {
          runtimeRequests.push(...records.runtimeRequests);
        }
      }
    }

    const projected = yield* projectItemsForThread({
      admitted,
      threadId: typedThreadId,
      entries: page.items.map((entry) => ({
        sourceThreadId: entry.sourceThreadId,
        item: entry.item,
      })),
      messages: allMessages,
      runtimeRequests,
    });

    const nextHistoryCursor =
      page.hasMoreHistory && page.nextCursor !== null
        ? cursorSigner.sign({
            kind: "history",
            contract: PHONE_DOOR_CONTRACT,
            macId: admitted.assertion.macId,
            phoneId: admitted.answer.phoneId,
            grantGeneration: admitted.answer.grantGeneration,
            view: pageView,
            subject: threadId,
            position: { nativeCursor: page.nextCursor },
          })
        : null;

    const finalCheck = yield* verifyBeforeDelivery(
      pageView,
      {
        view: pageView,
        items: projected.items,
        history: nextHistoryCursor,
      },
      checkThreadEligibility(typedThreadId, scope),
    );
    if (!finalCheck.ok) {
      return refusal(finalCheck.code);
    }
    return { status: 200, body: finalCheck.value };
  });

  const projectStoredEventsForPhone = Effect.fn("phoneDoor.projectStoredEventsForPhone")(function* (
    admitted: AdmittedPhoneRequest,
    threadId: ThreadId,
    storedEvents: ReadonlyArray<OrchestrationV2StoredEvent>,
  ) {
    const turnItemEvents = storedEvents.filter(
      (
        stored,
      ): stored is OrchestrationV2StoredEvent & {
        readonly event: Extract<
          OrchestrationV2StoredEvent["event"],
          { readonly type: "turn-item.updated" }
        >;
      } => stored.event.type === "turn-item.updated",
    );
    const records = yield* deps.projectionStore
      .getThreadRecords(threadId, ["messages", "runtimeRequests"])
      .pipe(Effect.orElseSucceed(() => null));

    const messages = (records?.messages ?? []).map((message) => ({
      sourceThreadId: message.threadId,
      message,
    }));
    const runtimeRequests = records?.runtimeRequests ?? [];

    const wireEvents: Array<WirePhoneEvent> = [];
    let totalBytes = 0;

    for (const stored of storedEvents) {
      if (stored.event.type === "turn-item.updated") {
        const projected = yield* projectItemsForThread({
          admitted,
          threadId,
          entries: [{ sourceThreadId: stored.event.payload.threadId, item: stored.event.payload }],
          messages,
          runtimeRequests,
        });
        const first = projected.items[0];
        if (first !== undefined) {
          const ev: WirePhoneEvent = { seq: stored.sequence, item: first };
          totalBytes += encodeJsonByteLength(ev);
          wireEvents.push(ev);
        }
      } else if (
        stored.event.type === "runtime-request.updated" ||
        stored.event.type === "run.created" ||
        stored.event.type === "run.updated"
      ) {
        if (stored.event.type === "runtime-request.updated") {
          const reqId = stored.event.payload.id;
          if (stored.event.payload.status !== "pending") {
            challengeStore.voidForRequest(reqId);
          }
          const matchingTurnItem = turnItemEvents.find(
            (te) =>
              (te.event.payload.type === "approval_request" ||
                te.event.payload.type === "user_input_request") &&
              te.event.payload.requestId === reqId,
          );
          if (matchingTurnItem === undefined) {
            const ctx = yield* deps.projectionStore
              .getRuntimeResponseContext(threadId, reqId)
              .pipe(Effect.orElseSucceed(() => null));
            if (ctx?.item !== undefined) {
              const projected = yield* projectItemsForThread({
                admitted,
                threadId,
                entries: [{ sourceThreadId: ctx.item.threadId, item: ctx.item }],
                messages,
                runtimeRequests: [stored.event.payload],
              });
              const first = projected.items[0];
              if (first !== undefined) {
                const ev: WirePhoneEvent = { seq: stored.sequence, item: first };
                totalBytes += encodeJsonByteLength(ev);
                wireEvents.push(ev);
              }
            }
          }
        }
        const row = yield* buildRowForThread(threadId);
        if (row !== null) {
          const ev: WirePhoneEvent = { seq: stored.sequence, row };
          totalBytes += encodeJsonByteLength(ev);
          wireEvents.push(ev);
        }
      }
    }

    return { wireEvents, totalBytes };
  });

  const pollThreadEvents: PhoneDoorServiceShape["pollThreadEvents"] = Effect.fn(
    "phoneDoor.pollThreadEvents",
  )(function* ({ admitted, threadId, after, waitSeconds }) {
    if (!SAFE_ID_RE.test(threadId)) return refusal("not_available");
    if (after === null || after.length === 0) return refusal("cursor_stale");
    const typedThreadId = ThreadId.make(threadId);
    const scope = toScope(admitted);

    const initialEligibility = yield* checkThreadEligibility(typedThreadId, scope);
    if (!initialEligibility.ok) {
      return initialEligibility.reason === "unavailable"
        ? refusal("visibility_unavailable")
        : refusal("not_available");
    }

    const verified = cursorSigner.verify<PhoneEventPosition>(after, {
      expectedKind: "events",
      contract: PHONE_DOOR_CONTRACT,
      macId: admitted.assertion.macId,
      phoneId: admitted.answer.phoneId,
      grantGeneration: admitted.answer.grantGeneration,
      currentView: initialEligibility.view,
      subject: threadId,
    });
    if (
      !verified.ok ||
      verified.payload.position === null ||
      typeof verified.payload.position !== "object" ||
      typeof verified.payload.position.sequence !== "number" ||
      !Array.isArray(verified.payload.position.pendingDelivery) ||
      !Number.isInteger(verified.payload.position.sequence) ||
      verified.payload.position.sequence < 0
    ) {
      return refusal("cursor_stale");
    }

    const { sequence: afterSequence, pendingDelivery } = verified.payload.position;
    // Outbox settlement has no native thread sequence. Refresh the detail when a card
    // changes between polls instead of inventing a sequence for a synthetic event.
    const deliveryChanged = Effect.gen(function* () {
      if (pendingDelivery.length === 0) return false;
      const current = yield* loadRequestDeliveryMap(typedThreadId, pendingDelivery);
      return pendingDelivery.some((id) => current.get(id) !== "pending");
    });
    const nextPosition = (
      sequence: number,
      events: ReadonlyArray<WirePhoneEvent>,
    ): PhoneEventPosition => ({
      sequence,
      pendingDelivery: pendingDeliveries(
        events.flatMap((event) => ("item" in event ? [event.item] : [])),
        pendingDelivery,
      ),
    });
    const prunedThrough = yield* deps.applicationEvents.prunedThroughSequence.pipe(
      Effect.orElseSucceed(() => 0),
    );
    if (afterSequence < prunedThrough || (yield* deliveryChanged)) {
      const recheck = yield* verifyBeforeDelivery(
        initialEligibility.view,
        { replaced: true as const },
        checkThreadEligibility(typedThreadId, scope),
      );
      return recheck.ok ? { status: 200, body: recheck.value } : refusal(recheck.code);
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
          limit: WORK_PHONE_LIMITS.eventsMaxReplayCount + 1,
          skipUnknownEventTypes: true,
        })
        .pipe(
          Stream.runCollect,
          Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
          Effect.orElseSucceed(() => null),
        );
      if (replayed === null || replayed.length > WORK_PHONE_LIMITS.eventsMaxReplayCount) {
        const recheck = yield* verifyBeforeDelivery(
          initialEligibility.view,
          { replaced: true as const },
          checkThreadEligibility(typedThreadId, scope),
        );
        return recheck.ok ? { status: 200, body: recheck.value } : refusal(recheck.code);
      }

      const { wireEvents, totalBytes } = yield* projectStoredEventsForPhone(
        admitted,
        typedThreadId,
        replayed,
      );
      if (totalBytes > WORK_PHONE_LIMITS.eventsMaxReplayBytes) {
        const recheck = yield* verifyBeforeDelivery(
          initialEligibility.view,
          { replaced: true as const },
          checkThreadEligibility(typedThreadId, scope),
        );
        return recheck.ok ? { status: 200, body: recheck.value } : refusal(recheck.code);
      }

      const nextSeq = replayed.at(-1)?.sequence ?? highWater;
      const nextCursor = cursorSigner.sign({
        kind: "events",
        contract: PHONE_DOOR_CONTRACT,
        macId: admitted.assertion.macId,
        phoneId: admitted.answer.phoneId,
        grantGeneration: admitted.answer.grantGeneration,
        view: initialEligibility.view,
        subject: threadId,
        position: nextPosition(nextSeq, wireEvents),
      });
      const finalCheck = yield* verifyBeforeDelivery(
        initialEligibility.view,
        { view: initialEligibility.view, events: wireEvents, cursor: nextCursor },
        checkThreadEligibility(typedThreadId, scope),
      );
      return finalCheck.ok ? { status: 200, body: finalCheck.value } : refusal(finalCheck.code);
    }

    // Events call cannot outlive its assertion: min(wait, exp - now) (§9.1).
    const clampedWaitSec = Math.max(
      0,
      Math.min(WORK_PHONE_LIMITS.eventsMaxWaitSeconds, Math.floor(waitSeconds)),
    );
    const remainingAssertionMs = Math.max(0, admitted.assertion.exp * 1000 - now());
    const effectiveWaitMs = Math.min(clampedWaitSec * 1000, remainingAssertionMs);

    if (effectiveWaitMs <= 0) {
      const nextCursor = cursorSigner.sign({
        kind: "events",
        contract: PHONE_DOOR_CONTRACT,
        macId: admitted.assertion.macId,
        phoneId: admitted.answer.phoneId,
        grantGeneration: admitted.answer.grantGeneration,
        view: initialEligibility.view,
        subject: threadId,
        position: verified.payload.position,
      });
      const finalCheck = yield* verifyBeforeDelivery(
        initialEligibility.view,
        { view: initialEligibility.view, events: [], cursor: nextCursor },
        checkThreadEligibility(typedThreadId, scope),
      );
      return finalCheck.ok ? { status: 200, body: finalCheck.value } : refusal(finalCheck.code);
    }

    const waitOutcome = yield* hub.waitUntilInvalidatedOrResult({
      initialView: initialEligibility.view,
      check: checkThreadEligibility(typedThreadId, scope),
      waitTimeout: Duration.millis(effectiveWaitMs),
      wait: deps.threadManagement
        .streamStoredEventsFrom({
          threadId: typedThreadId,
          afterSequence,
        })
        .pipe(
          Stream.take(1),
          Stream.runCollect,
          Effect.map((chunk): ReadonlyArray<OrchestrationV2StoredEvent> => Array.from(chunk)),
          Effect.orElseSucceed(() => [] as ReadonlyArray<OrchestrationV2StoredEvent>),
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

    const liveEvents = waitOutcome.kind === "result" ? waitOutcome.value : [];
    const { wireEvents } =
      liveEvents.length > 0
        ? yield* projectStoredEventsForPhone(admitted, typedThreadId, liveEvents)
        : { wireEvents: [] as Array<WirePhoneEvent> };
    const nextSeq = liveEvents.at(-1)?.sequence ?? afterSequence;
    const nextCursor = cursorSigner.sign({
      kind: "events",
      contract: PHONE_DOOR_CONTRACT,
      macId: admitted.assertion.macId,
      phoneId: admitted.answer.phoneId,
      grantGeneration: admitted.answer.grantGeneration,
      view: waitOutcome.view,
      subject: threadId,
      position: nextPosition(nextSeq, wireEvents),
    });

    const finalCheck = yield* verifyBeforeDelivery(
      waitOutcome.view,
      (yield* deliveryChanged)
        ? { replaced: true as const }
        : { view: waitOutcome.view, events: wireEvents, cursor: nextCursor },
      checkThreadEligibility(typedThreadId, scope),
    );
    return finalCheck.ok ? { status: 200, body: finalCheck.value } : refusal(finalCheck.code);
  });

  const postReply: PhoneDoorServiceShape["postReply"] = Effect.fn("phoneDoor.postReply")(
    function* ({ admitted, threadId, body }) {
      if (!SAFE_ID_RE.test(threadId)) return refusal("not_available");
      if (!isPlainRecord(body)) return refusal("bad_signature");
      const allowedBodyKeys = new Set(["envelope", "sig", "text"]);
      for (const k of Object.keys(body)) {
        if (!allowedBodyKeys.has(k)) return refusal("bad_signature");
      }
      const { envelope, sig, text } = body;
      if (typeof sig !== "string" || typeof text !== "string") {
        return refusal("bad_signature");
      }
      const textBytes = Buffer.from(text, "utf8");
      if (
        textBytes.byteLength === 0 ||
        textBytes.byteLength > WORK_PHONE_LIMITS.maxReplyTextBytes
      ) {
        return refusal("bad_signature");
      }
      const base = validateBaseEnvelope(envelope, admitted, threadId, now());
      if (base === null || !isPlainRecord(envelope)) return refusal("bad_signature");
      const messageIdRaw = envelope.messageId;
      const textSha256 = envelope.textSha256;
      if (
        typeof messageIdRaw !== "string" ||
        !SAFE_ID_RE.test(messageIdRaw) ||
        !isSha256Hex(textSha256)
      ) {
        return refusal("bad_signature");
      }
      const allowedEnvKeys = new Set([
        "owner",
        "mac",
        "env",
        "phone",
        "thread",
        "messageId",
        "textSha256",
        "iat",
      ]);
      for (const k of Object.keys(envelope)) {
        if (!allowedEnvKeys.has(k)) return refusal("bad_signature");
      }

      if (sha256Hex(textBytes) !== textSha256) {
        return refusal("bad_signature");
      }
      const envelopeBuilt = tryBuildEnvelopeBytes("Reply", envelope);
      if (
        envelopeBuilt === null ||
        !verifyWorkPhoneDeviceSignature(admitted.answer.identityKey, envelopeBuilt.signedBytes, sig)
      ) {
        return refusal("bad_signature");
      }

      const typedThreadId = ThreadId.make(threadId);
      const typedMessageId = MessageId.make(messageIdRaw);
      const commandId = CommandId.make(`phone:${messageIdRaw}`);
      const actionKey = `${admitted.answer.phoneId}:reply:${messageIdRaw}`;
      const bodySha256 = sha256Hex(
        workPhoneSortedJson({ thread: threadId, messageId: messageIdRaw, textSha256 }),
      );

      return yield* withKeyLock(
        actionKey,
        Effect.gen(function* () {
          const existing = yield* deps.phoneStore
            .getAction(actionKey)
            .pipe(Effect.orElseSucceed(() => null));
          if (existing !== null) {
            if (existing.bodySha256 !== bodySha256) {
              return refusal("idempotency_conflict");
            }
            if (existing.state === "recorded" && existing.outcomeJson !== null) {
              return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
            }
            // Step 1a: Recovery — check native receipt before dispatching again.
            const existingReceipt = yield* deps.commandReceipts
              .getByCommandId(commandId)
              .pipe(Effect.orElseSucceed(() => Option.none()));
            if (Option.isSome(existingReceipt)) {
              const events = yield* readStoredCommandEvents(commandId);
              const derived = deriveReplyOutcomeFromEvents(events, messageIdRaw) ?? {
                recorded: {
                  state: "unknown" as const,
                  messageId: messageIdRaw,
                  at: DateTime.formatIso(existingReceipt.value.acceptedAt),
                },
              };
              yield* deps.phoneStore
                .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
                .pipe(Effect.ignore);
              return { status: 200, body: derived };
            }
          } else {
            const inserted = yield* deps.phoneStore
              .insertPendingAction({
                key: actionKey,
                kind: "reply",
                threadId: typedThreadId,
                requestId: null,
                bodySha256,
                commandId,
              })
              .pipe(
                Effect.as(true),
                Effect.orElseSucceed(() => false),
              );
            if (!inserted) return refusal("unavailable");
          }

          // Step 2: Re-check scope & eligibility inside the serialized step (§6.4, §6.8).
          const scope = toScope(admitted);
          const eligibility = yield* checkThreadEligibility(typedThreadId, scope);
          if (!eligibility.ok) {
            return eligibility.reason === "unavailable"
              ? refusal("visibility_unavailable")
              : refusal("not_available");
          }
          const threadRow = yield* deps.projectionStore
            .findThread(typedThreadId)
            .pipe(Effect.orElseSucceed(() => null));
          if (threadRow === null || threadRow.archivedAt !== null || threadRow.deletedAt !== null) {
            return refusal("not_available");
          }

          // Explicit `queue` mode (§6.8 A-8): never steers or restarts an active turn.
          const sendResult = yield* deps.threadManagement
            .sendToThread({
              projectId: threadRow.projectId,
              threadId: typedThreadId,
              commandId,
              messageId: typedMessageId,
              text,
              attachments: [],
              mode: "queue",
              createdBy: "user",
              creationSource: "mobile",
            })
            .pipe(
              Effect.map((ok) => ({ ok: true as const, value: ok })),
              Effect.orElseSucceed(() => ({ ok: false as const })),
            );
          if (!sendResult.ok) {
            return refusal("unavailable");
          }

          yield* deps.phoneStore
            .recordOwnerIntake({
              threadId: typedThreadId,
              messageId: typedMessageId,
              intake: "atum_phone",
            })
            .pipe(Effect.ignore);

          // Step 3: Derive outcome from the command's own `run.created` event (§6.8).
          const storedEvents = sendResult.value.dispatch.storedEvents;
          const outcome = deriveReplyOutcomeFromEvents(storedEvents, messageIdRaw) ?? {
            recorded: {
              state: "unknown" as const,
              messageId: messageIdRaw,
              at: DateTime.formatIso(sendResult.value.message.createdAt),
            },
          };

          yield* deps.phoneStore
            .recordActionOutcome({
              key: actionKey,
              outcomeJson: encodeJsonValue(outcome),
            })
            .pipe(Effect.ignore);

          return { status: 200, body: outcome };
        }),
      );
    },
  );

  const postQuestionAnswer: PhoneDoorServiceShape["postQuestionAnswer"] = Effect.fn(
    "phoneDoor.postQuestionAnswer",
  )(function* ({ admitted, threadId, requestId, body, rawAnswersJson }) {
    if (!SAFE_ID_RE.test(threadId) || !SAFE_ID_RE.test(requestId)) {
      return refusal("not_available");
    }
    if (!isPlainRecord(body)) return refusal("bad_signature");
    const allowedBodyKeys = new Set(["envelope", "sig", "answers"]);
    for (const k of Object.keys(body)) {
      if (!allowedBodyKeys.has(k)) return refusal("bad_signature");
    }
    const { envelope, sig, answers } = body;
    if (typeof sig !== "string" || !isPlainRecord(envelope)) {
      return refusal("bad_signature");
    }
    const base = validateBaseEnvelope(envelope, admitted, threadId, now());
    if (base === null) return refusal("bad_signature");
    const answersSha256 = envelope.answersSha256;
    if (envelope.request !== requestId || !isSha256Hex(answersSha256)) {
      return refusal("bad_signature");
    }
    const allowedEnvKeys = new Set([
      "owner",
      "mac",
      "env",
      "phone",
      "thread",
      "request",
      "answersSha256",
      "iat",
    ]);
    for (const k of Object.keys(envelope)) {
      if (!allowedEnvKeys.has(k)) return refusal("bad_signature");
    }

    const rawBytes = rawAnswersJson ?? encodeJsonValue(answers);
    if (
      typeof rawBytes !== "string" ||
      sha256Hex(Buffer.from(rawBytes, "utf8")) !== answersSha256
    ) {
      return refusal("bad_signature");
    }
    // Convert exactly the digest-covered bytes, never a separately parsed copy (§9.5).
    const signedAnswersParsed = tryParseJson(rawBytes);
    if (!signedAnswersParsed.ok) return refusal("bad_signature");
    const signedAnswers = signedAnswersParsed.value;

    const envelopeBuilt = tryBuildEnvelopeBytes("Answer", envelope);
    if (
      envelopeBuilt === null ||
      !verifyWorkPhoneDeviceSignature(admitted.answer.identityKey, envelopeBuilt.signedBytes, sig)
    ) {
      return refusal("bad_signature");
    }

    const typedThreadId = ThreadId.make(threadId);
    const typedRequestId = RuntimeRequestId.make(requestId);
    const envelopeSha256 = sha256Hex(envelopeBuilt.canonical);
    const commandId = CommandId.make(`phone:${envelopeSha256}`);
    const actionKey = `${admitted.answer.phoneId}:answer:${envelopeSha256}`;
    const bodySha256 = sha256Hex(
      workPhoneSortedJson({ thread: threadId, request: requestId, answersSha256 }),
    );

    return yield* withKeyLock(
      actionKey,
      Effect.gen(function* () {
        const existing = yield* deps.phoneStore
          .getAction(actionKey)
          .pipe(Effect.orElseSucceed(() => null));
        if (existing !== null) {
          if (existing.bodySha256 !== bodySha256) {
            return refusal("idempotency_conflict");
          }
          if (existing.state === "recorded" && existing.outcomeJson !== null) {
            return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
          }
          const existingReceipt = yield* deps.commandReceipts
            .getByCommandId(commandId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(existingReceipt)) {
            const events = yield* readStoredCommandEvents(commandId);
            const derived = deriveAnswerOutcomeFromEvents(events) ?? {
              recorded: { at: DateTime.formatIso(existingReceipt.value.acceptedAt) },
              delivery: "unknown" as const,
            };
            yield* deps.phoneStore
              .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
              .pipe(Effect.ignore);
            return { status: 200, body: derived };
          }
        } else {
          const inserted = yield* deps.phoneStore
            .insertPendingAction({
              key: actionKey,
              kind: "answer",
              threadId: typedThreadId,
              requestId: typedRequestId,
              bodySha256,
              commandId,
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (!inserted) return refusal("unavailable");
        }

        const scope = toScope(admitted);
        const eligibility = yield* checkThreadEligibility(typedThreadId, scope);
        if (!eligibility.ok) {
          return eligibility.reason === "unavailable"
            ? refusal("visibility_unavailable")
            : refusal("not_available");
        }

        const ctx = yield* deps.projectionStore
          .getRuntimeResponseContext(typedThreadId, typedRequestId)
          .pipe(Effect.orElseSucceed(() => null));
        if (ctx === null || ctx.request === undefined || ctx.item === undefined) {
          return refusal("not_available");
        }
        if (ctx.request.kind !== "user_input" || ctx.item.type !== "user_input_request") {
          return refusal("not_available");
        }
        if (ctx.request.status !== "pending") {
          const resolvedByPhone = yield* deps.phoneStore
            .hasRecordedActionForPhoneRequest({
              phoneId: admitted.answer.phoneId,
              threadId: typedThreadId,
              requestId: typedRequestId,
            })
            .pipe(Effect.orElseSucceed(() => false));
          return refusal("already_resolved", {
            decision: null,
            resolver: resolvedByPhone ? "this_phone" : "elsewhere",
          });
        }

        // Re-check §6.9 positive adapter mark & live response capability at acceptance!
        const markedAnswerable = yield* deps.phoneStore
          .isQuestionMarkedAnswerable(typedRequestId)
          .pipe(Effect.orElseSucceed(() => false));
        if (
          !isQuestionAnswerableOnPhone({
            markedPhoneAnswerable: markedAnswerable,
            runtimeRequest: ctx.request,
            turnItem: ctx.item,
          })
        ) {
          return refusal("answer_unsupported");
        }

        const converted = convertPhoneAnswersToNative(ctx.item.questions, signedAnswers);
        if (!converted.ok) {
          return refusal("invalid_answer");
        }

        const dispatched = yield* deps.threadManagement
          .dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: typedThreadId,
            requestId: typedRequestId,
            answers: converted.answers,
          })
          .pipe(
            Effect.map((ok) => ({ ok: true as const, value: ok })),
            Effect.orElseSucceed(() => ({ ok: false as const })),
          );

        if (!dispatched.ok) {
          const refreshed = yield* deps.projectionStore
            .getRuntimeResponseContext(typedThreadId, typedRequestId)
            .pipe(Effect.orElseSucceed(() => null));
          if (refreshed?.request !== undefined && refreshed.request.status !== "pending") {
            const resolvedByPhone = yield* deps.phoneStore
              .hasRecordedActionForPhoneRequest({
                phoneId: admitted.answer.phoneId,
                threadId: typedThreadId,
                requestId: typedRequestId,
              })
              .pipe(Effect.orElseSucceed(() => false));
            return refusal("already_resolved", {
              decision: null,
              resolver: resolvedByPhone ? "this_phone" : "elsewhere",
            });
          }
          return refusal("unavailable");
        }

        const outcome = deriveAnswerOutcomeFromEvents(dispatched.value.storedEvents) ?? {
          recorded: { at: DateTime.formatIso(yield* DateTime.now) },
          delivery: "unknown" as const,
        };

        yield* deps.phoneStore
          .recordActionOutcome({
            key: actionKey,
            outcomeJson: encodeJsonValue(outcome),
          })
          .pipe(Effect.ignore);

        return { status: 200, body: outcome };
      }),
    );
  });

  const postApprovalChallenge: PhoneDoorServiceShape["postApprovalChallenge"] = Effect.fn(
    "phoneDoor.postApprovalChallenge",
  )(function* ({ admitted, threadId, requestId }) {
    if (!SAFE_ID_RE.test(threadId) || !SAFE_ID_RE.test(requestId)) {
      return refusal("not_available");
    }
    const typedThreadId = ThreadId.make(threadId);
    const typedRequestId = RuntimeRequestId.make(requestId);
    const scope = toScope(admitted);

    const eligibility = yield* checkThreadEligibility(typedThreadId, scope);
    if (!eligibility.ok) {
      return eligibility.reason === "unavailable"
        ? refusal("visibility_unavailable")
        : refusal("not_available");
    }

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
      const resolvedByPhone = yield* deps.phoneStore
        .hasRecordedActionForPhoneRequest({
          phoneId: admitted.answer.phoneId,
          threadId: typedThreadId,
          requestId: typedRequestId,
        })
        .pipe(Effect.orElseSucceed(() => false));
      return refusal("already_resolved", {
        decision: mapNativeApprovalDecision(ctx.request.decision),
        resolver: resolvedByPhone ? "this_phone" : "elsewhere",
      });
    }

    const storedEvidence = yield* deps.phoneStore
      .getApprovalEvidence(typedRequestId)
      .pipe(Effect.orElseSucceed(() => null));

    const issued = challengeStore.issue({
      phoneId: admitted.answer.phoneId,
      threadId: typedThreadId,
      requestId: typedRequestId,
      evidenceSha256: storedEvidence?.sha256 ?? null,
      view: eligibility.view,
      grantGeneration: admitted.answer.grantGeneration,
      scope: admitted.answer.scope,
    });

    const finalCheck = yield* verifyBeforeDelivery(
      eligibility.view,
      issued,
      checkThreadEligibility(typedThreadId, scope),
    );
    if (!finalCheck.ok) {
      challengeStore.voidForRequest(typedRequestId);
      return refusal(finalCheck.code);
    }
    return { status: 200, body: finalCheck.value };
  });

  const postApprovalDecision: PhoneDoorServiceShape["postApprovalDecision"] = Effect.fn(
    "phoneDoor.postApprovalDecision",
  )(function* ({ admitted, threadId, requestId, body }) {
    if (!SAFE_ID_RE.test(threadId) || !SAFE_ID_RE.test(requestId)) {
      return refusal("not_available");
    }
    if (!isPlainRecord(body)) return refusal("bad_signature");
    const allowedBodyKeys = new Set(["envelope", "sig"]);
    for (const k of Object.keys(body)) {
      if (!allowedBodyKeys.has(k)) return refusal("bad_signature");
    }
    const { envelope, sig } = body;
    if (typeof sig !== "string" || !isPlainRecord(envelope)) {
      return refusal("bad_signature");
    }
    const nowMs = now();
    const base = validateBaseEnvelope(envelope, admitted, threadId, nowMs);
    if (base === null) return refusal("bad_signature");

    const allowedEnvKeys = new Set([
      "owner",
      "mac",
      "env",
      "phone",
      "thread",
      "request",
      "challenge",
      "evidenceSha256",
      "decision",
      "cause",
      "iat",
      "exp",
    ]);
    for (const k of Object.keys(envelope)) {
      if (!allowedEnvKeys.has(k)) return refusal("bad_signature");
    }

    const decisionRaw = envelope.decision;
    const causeRaw = envelope.cause;
    const challengeRaw = envelope.challenge;
    const evidenceSha256Raw = envelope.evidenceSha256;
    const expRaw = envelope.exp;

    if (
      envelope.request !== requestId ||
      (decisionRaw !== "allow_once" && decisionRaw !== "deny") ||
      (causeRaw !== "user" && causeRaw !== "prompt_cancelled" && causeRaw !== null) ||
      typeof challengeRaw !== "string" ||
      challengeRaw.length === 0 ||
      (evidenceSha256Raw !== null && !isSha256Hex(evidenceSha256Raw)) ||
      typeof expRaw !== "number" ||
      !Number.isSafeInteger(expRaw) ||
      expRaw < base.iat
    ) {
      return refusal("bad_signature");
    }
    if (Math.floor(nowMs / 1000) > expRaw) {
      return refusal("challenge_expired");
    }

    const expectedKey =
      decisionRaw === "allow_once" ? admitted.answer.approvalKey : admitted.answer.identityKey;
    const envelopeBuilt = tryBuildEnvelopeBytes("Decision", envelope);
    if (
      envelopeBuilt === null ||
      !verifyWorkPhoneDeviceSignature(expectedKey, envelopeBuilt.signedBytes, sig)
    ) {
      return refusal("bad_signature");
    }

    const typedThreadId = ThreadId.make(threadId);
    const typedRequestId = RuntimeRequestId.make(requestId);
    const envelopeSha256 = sha256Hex(envelopeBuilt.canonical);
    const commandId = CommandId.make(`phone:${envelopeSha256}`);
    const actionKey = `${admitted.answer.phoneId}:decision:${envelopeSha256}`;
    const bodySha256 = envelopeSha256;

    // §6.8 Step 1-3 under per-key semaphore — BEFORE checking challenge!
    return yield* withKeyLock(
      actionKey,
      Effect.gen(function* () {
        const existing = yield* deps.phoneStore
          .getAction(actionKey)
          .pipe(Effect.orElseSucceed(() => null));
        if (existing !== null) {
          if (existing.bodySha256 !== bodySha256) {
            return refusal("idempotency_conflict");
          }
          if (existing.state === "recorded" && existing.outcomeJson !== null) {
            return { status: 200, body: decodeStoredOutcomeJson(existing.outcomeJson) };
          }
          // Step 1a: Recovery BEFORE examining now-void challenge (§6.8)!
          const existingReceipt = yield* deps.commandReceipts
            .getByCommandId(commandId)
            .pipe(Effect.orElseSucceed(() => Option.none()));
          if (Option.isSome(existingReceipt)) {
            const events = yield* readStoredCommandEvents(commandId);
            const derived = deriveDecisionOutcomeFromEvents(events, decisionRaw) ?? {
              recorded: {
                decision: decisionRaw,
                at: DateTime.formatIso(existingReceipt.value.acceptedAt),
              },
              delivery: "unknown" as const,
            };
            yield* deps.phoneStore
              .recordActionOutcome({ key: actionKey, outcomeJson: encodeJsonValue(derived) })
              .pipe(Effect.ignore);
            return { status: 200, body: derived };
          }
        } else {
          const inserted = yield* deps.phoneStore
            .insertPendingAction({
              key: actionKey,
              kind: "decision",
              threadId: typedThreadId,
              requestId: typedRequestId,
              bodySha256,
              commandId,
            })
            .pipe(
              Effect.as(true),
              Effect.orElseSucceed(() => false),
            );
          if (!inserted) return refusal("unavailable");
        }

        const scope = toScope(admitted);
        const eligibility = yield* checkThreadEligibility(typedThreadId, scope);
        if (!eligibility.ok) {
          return eligibility.reason === "unavailable"
            ? refusal("visibility_unavailable")
            : refusal("not_available");
        }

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
          challengeStore.voidForRequest(typedRequestId);
          const resolvedByPhone = yield* deps.phoneStore
            .hasRecordedActionForPhoneRequest({
              phoneId: admitted.answer.phoneId,
              threadId: typedThreadId,
              requestId: typedRequestId,
            })
            .pipe(Effect.orElseSucceed(() => false));
          return refusal("already_resolved", {
            decision: mapNativeApprovalDecision(ctx.request.decision),
            resolver: resolvedByPhone ? "this_phone" : "elsewhere",
          });
        }

        const storedEvidence = yield* deps.phoneStore
          .getApprovalEvidence(typedRequestId)
          .pipe(Effect.orElseSucceed(() => null));
        const currentEvidenceSha256 = storedEvidence?.sha256 ?? null;

        if (decisionRaw === "allow_once" && currentEvidenceSha256 === null) {
          return refusal("evidence_required");
        }

        const challengeCheck = challengeStore.validateLive({
          challenge: challengeRaw,
          phoneId: admitted.answer.phoneId,
          threadId: typedThreadId,
          requestId: typedRequestId,
          envelopeEvidenceSha256: evidenceSha256Raw,
          currentEvidenceSha256,
          currentView: eligibility.view,
          currentGrantGeneration: admitted.answer.grantGeneration,
          currentScope: admitted.answer.scope,
        });
        if (!challengeCheck.ok) {
          return refusal(challengeCheck.code);
        }

        const nativeDecision = decisionRaw === "allow_once" ? "accept" : "decline";
        const dispatched = yield* deps.threadManagement
          .dispatch({
            type: "runtime-request.respond",
            commandId,
            threadId: typedThreadId,
            requestId: typedRequestId,
            decision: nativeDecision,
          })
          .pipe(
            Effect.map((ok) => ({ ok: true as const, value: ok })),
            Effect.orElseSucceed(() => ({ ok: false as const })),
          );

        if (!dispatched.ok) {
          const refreshed = yield* deps.projectionStore
            .getRuntimeResponseContext(typedThreadId, typedRequestId)
            .pipe(Effect.orElseSucceed(() => null));
          if (refreshed?.request !== undefined && refreshed.request.status !== "pending") {
            challengeStore.voidForRequest(typedRequestId);
            const resolvedByPhone = yield* deps.phoneStore
              .hasRecordedActionForPhoneRequest({
                phoneId: admitted.answer.phoneId,
                threadId: typedThreadId,
                requestId: typedRequestId,
              })
              .pipe(Effect.orElseSucceed(() => false));
            return refusal("already_resolved", {
              decision: mapNativeApprovalDecision(refreshed.request.decision),
              resolver: resolvedByPhone ? "this_phone" : "elsewhere",
            });
          }
          return refusal("unavailable");
        }

        challengeStore.consume(challengeRaw);
        challengeStore.voidForRequest(typedRequestId);

        const outcome = deriveDecisionOutcomeFromEvents(
          dispatched.value.storedEvents,
          decisionRaw,
        ) ?? {
          recorded: { decision: decisionRaw, at: DateTime.formatIso(yield* DateTime.now) },
          delivery: "unknown" as const,
        };

        yield* deps.phoneStore
          .recordActionOutcome({
            key: actionKey,
            outcomeJson: encodeJsonValue(outcome),
          })
          .pipe(Effect.ignore);

        return { status: 200, body: outcome };
      }),
    );
  });

  const getLocalIdentity: PhoneDoorServiceShape["getLocalIdentity"] = Effect.fn(
    "phoneDoor.getLocalIdentity",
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
        environmentPublicKeyPem: normalizedPem,
      },
    };
  });

  const postLocalCountersign: PhoneDoorServiceShape["postLocalCountersign"] = Effect.fn(
    "phoneDoor.postLocalCountersign",
  )(function* (body) {
    if (!isPlainRecord(body) || !isSha256Hex(body.digestSha256)) {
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
      body: {
        environmentSig: sigResult.sig,
      },
    };
  });

  const postLocalOwnerSession: PhoneDoorServiceShape["postLocalOwnerSession"] = Effect.fn(
    "phoneDoor.postLocalOwnerSession",
  )(function* (body) {
    if (!isPlainRecord(body)) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    if (body.sessionId === null) {
      const expectedSessionId =
        typeof body.expectedSessionId === "string" ? body.expectedSessionId : undefined;
      const childId = typeof body.childId === "string" ? body.childId : undefined;
      yield* deps.ownerSessions.clear({
        ...(expectedSessionId !== undefined ? { sessionId: expectedSessionId } : {}),
        ...(childId !== undefined ? { childId } : {}),
      });
      return { status: 200, body: { ok: true } };
    }
    if (typeof body.sessionId !== "string" || !SAFE_ID_RE.test(body.sessionId)) {
      return { status: 400, body: { error: "invalid_request" } };
    }
    const childId = typeof body.childId === "string" ? body.childId : undefined;
    const ok = yield* deps.ownerSessions.register({
      sessionId: body.sessionId,
      ...(childId !== undefined ? { childId } : {}),
    });
    return ok
      ? { status: 200, body: { ok: true } }
      : { status: 400, body: { error: "invalid_request" } };
  });

  const deleteLocalOwnerSession: PhoneDoorServiceShape["deleteLocalOwnerSession"] = Effect.fn(
    "phoneDoor.deleteLocalOwnerSession",
  )(function* (input) {
    yield* deps.ownerSessions.clear(input);
    return { status: 200, body: { ok: true } };
  });

  return PhoneDoorService.of({
    hub,
    challengeStore,
    admit: deps.connector.admit,
    getStatus,
    listThreads,
    getThreadDetail,
    getThreadHistory,
    pollThreadEvents,
    postReply,
    postQuestionAnswer,
    postApprovalChallenge,
    postApprovalDecision,
    getLocalIdentity,
    postLocalCountersign,
    postLocalOwnerSession,
    deleteLocalOwnerSession,
  });
});
