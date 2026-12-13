import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  type ApplicationProjectEvent,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import { assert, it } from "@effect/vitest";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Queue from "effect/Queue";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import * as TestClock from "effect/testing/TestClock";

import * as CommandReceiptStore from "../../orchestration-v2/CommandReceiptStore.ts";
import * as EventSink from "../../orchestration-v2/EventSink.ts";
import * as EventStore from "../../orchestration-v2/EventStore.ts";
import * as LegacyV1ThreadImporter from "../../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ThreadCommandExecutor from "../../orchestration-v2/ThreadCommandExecutor.ts";
import * as ThreadManagementService from "../../orchestration-v2/ThreadManagementService.ts";
import { encodeThreadHistoryCursor } from "../../orchestration-v2/threadHistoryPaging.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { ThreadWorktreeRestore } from "../../workspace/restoreMissingWorktree.ts";
import { subscribeOrchestrationV2Thread } from "../../ws.ts";
import { makePhoneCursorSigner, PHONE_DOOR_CONTRACT } from "./cursor.ts";
import {
  makePhoneInvalidationHub,
  PhoneStreamGateError,
  type PhoneReadGate,
} from "./invalidationHub.ts";
import { createReadCounterCollector } from "./readInstrumentation.ts";
import { PHONE_VIEW_MAX_AGE_MS, PhoneViewCache } from "./viewCachePolicy.ts";
import { phoneViewsEqual, type PhoneViewRevision } from "./viewRevision.ts";
import { makeVisibilityAuthorityTracker } from "./visibilityAuthority.ts";
import type { PhoneVisibilityScope } from "./visibilityEligibility.ts";

const PROVIDER_ID = ProviderInstanceId.make("codex");
const PERSONAL_PROJECT = ProjectId.make("project:personal-1");
const PERSONAL_PROJECT_2 = ProjectId.make("project:personal-2");
const FOREIGN_PROJECT = ProjectId.make("project:foreign-company");
const SCRATCH_PROJECT = ProjectId.make("project:scratch");
const NOW = DateTime.makeUnsafe("2026-12-13T12:00:00.000Z");

let eventSeqCounter = 0;
const nextEventId = (prefix: string) => EventId.make(`${prefix}:${++eventSeqCounter}`);

function makeThread(
  id: ThreadId,
  overrides: Partial<OrchestrationV2AppThread> = {},
): OrchestrationV2AppThread {
  return {
    id,
    projectId: PERSONAL_PROJECT,
    title: `Thread ${id}`,
    createdBy: "user",
    creationSource: "web",
    providerInstanceId: PROVIDER_ID,
    modelSelection: { instanceId: PROVIDER_ID, model: "gpt-5" },
    runtimeMode: "approval-required",
    interactionMode: "default",
    branch: "main",
    worktreePath: null,
    activeProviderThreadId: null,
    lineage: {
      rootThreadId: id,
      parentThreadId: null,
      relationshipToParent: null,
    },
    forkedFrom: null,
    createdAt: NOW,
    updatedAt: NOW,
    archivedAt: null,
    deletedAt: null,
    settledOverride: null,
    settledAt: null,
    snoozedUntil: null,
    snoozedAt: null,
    lastVisitedAt: null,
    ...overrides,
  };
}

function makeRun(
  threadId: ThreadId,
  runId: RunId,
  ordinal: number,
  status: OrchestrationV2Run["status"],
): OrchestrationV2Run {
  return {
    id: runId,
    threadId,
    ordinal,
    providerInstanceId: PROVIDER_ID,
    modelSelection: { instanceId: PROVIDER_ID, model: "gpt-5" },
    status,
    userMessageId: MessageId.make(`msg:${runId}`),
    providerThreadId: null,
    rootNodeId: NodeId.make(`node:${runId}`),
    activeAttemptId: null,
    requestedAt: NOW,
    startedAt: NOW,
    completedAt: status === "completed" || status === "failed" ? NOW : null,
    checkpointId: null,
    contextHandoffId: null,
  };
}

function makeRuntimeRequest(
  id: RuntimeRequestId,
  nodeId: NodeId,
  overrides: Partial<OrchestrationV2RuntimeRequest> = {},
): OrchestrationV2RuntimeRequest {
  return {
    id,
    nodeId,
    providerTurnId: null,
    nativeRequestRef: null,
    kind: "command",
    status: "pending",
    responseCapability: {
      type: "live",
      providerSessionId: ProviderSessionId.make("session:1"),
    },
    createdAt: NOW,
    resolvedAt: null,
    ...overrides,
  };
}

function makeUserMessage(
  threadId: ThreadId,
  messageId: MessageId,
  text: string,
): OrchestrationV2ConversationMessage {
  return {
    id: messageId,
    threadId,
    runId: null,
    nodeId: null,
    role: "user",
    createdBy: "user",
    creationSource: "web",
    text,
    attachments: [],
    streaming: false,
    createdAt: NOW,
    updatedAt: NOW,
  };
}

function makeUserTurnItem(
  threadId: ThreadId,
  itemId: TurnItemId,
  ordinal: number,
  text: string,
  runId: RunId | null = null,
): OrchestrationV2TurnItem {
  return {
    id: itemId,
    threadId,
    runId,
    nodeId: null,
    providerTurnId: null,
    providerThreadId: null,
    parentItemId: null,
    nativeItemRef: null,
    ordinal,
    type: "user_message",
    status: "completed",
    title: null,
    createdBy: "user",
    creationSource: "web",
    inputIntent: "turn_start",
    messageId: MessageId.make(`msg:${itemId}`),
    text,
    attachments: [],
    startedAt: NOW,
    completedAt: NOW,
    updatedAt: NOW,
  };
}

const makeHarness = (
  options: {
    readonly scratchProjects?: ReadonlySet<ProjectId>;
    readonly initialTags?: { readonly hide: boolean; readonly tags: ReadonlyArray<string> };
  } = {},
) =>
  Effect.gen(function* () {
    const scratchProjects = options.scratchProjects ?? new Set<ProjectId>([SCRATCH_PROJECT]);
    const visibilityTracker = yield* makeVisibilityAuthorityTracker();
    visibilityTracker.markStarted();
    visibilityTracker.onPrimaryRegistered();
    visibilityTracker.completeLoad(visibilityTracker.beginLoad(), {
      state: "valid",
      filter: {
        hideTaggedThreads: options.initialTags?.hide ?? false,
        hiddenThreadTags: options.initialTags?.tags ?? [],
      },
      source: "file",
    });

    const dbLayer = Layer.fresh(SqlitePersistence.layerMemory);
    const coreStores = Layer.mergeAll(
      ProjectionStore.layer.pipe(Layer.provide(NodeCrypto.layerDigest)),
      ProjectStore.layer,
      EventStore.layer,
      OrchestrationEventStore.layer,
    );
    const sinkAndStores = EventSink.layer.pipe(Layer.provideMerge(coreStores));
    const managedFoldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/tmp/rd7-projects",
      scratchRoot: Effect.succeedSome("/tmp/rd7-scratch"),
      isScratchProject: (projectId) => Effect.succeed(scratchProjects.has(projectId)),
    });
    const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
      visibilityAuthority: Effect.sync(() => visibilityTracker.current()),
      get visibilityAuthorityChanges() {
        return visibilityTracker.changes;
      },
    });

    const orchestratorLayer = Layer.unwrap(
      Effect.gen(function* () {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const wrapErr = (threadId: ThreadId) => (cause: unknown) =>
          new Orchestrator.OrchestratorProjectionError({ threadId, cause });
        const wrapShellErr = (cause: unknown) =>
          new Orchestrator.OrchestratorProjectionError({
            threadId: ThreadId.make("shell"),
            cause,
          });
        return Layer.mock(Orchestrator.OrchestratorV2)({
          getThreadRecords: (threadId, fields, filter) =>
            projections
              .getThreadRecords(threadId, fields, filter)
              .pipe(Effect.mapError(wrapErr(threadId))),
          getThreadSnapshot: (threadId) =>
            projections.getThreadSnapshot(threadId).pipe(Effect.mapError(wrapErr(threadId))),
          getThreadSnapshotWindow: (threadId, opts) =>
            projections
              .getThreadSnapshotWindow(threadId, opts)
              .pipe(Effect.mapError(wrapErr(threadId))),
          getThreadHistoryPage: (threadId, cursor, throughEntryId, conversationOnly, workMode) =>
            projections
              .getThreadHistoryPage(threadId, cursor, throughEntryId, conversationOnly, workMode)
              .pipe(Effect.mapError(wrapErr(threadId))),
          getThreadShell: (threadId) =>
            projections.getThreadShell(threadId).pipe(Effect.mapError(wrapErr(threadId))),
          streamStoredEventsFrom: (input) =>
            eventSink
              .stream({ ...input, bounded: true })
              .pipe(
                Stream.mapError(
                  (cause) => new Orchestrator.OrchestratorDomainEventStreamError({ cause }),
                ),
              ),
          ...(projections.visibilityClock === undefined
            ? {}
            : { visibilityClock: projections.visibilityClock }),
          selectThreadVisibilityRows: (threadIds) =>
            projections.selectThreadVisibilityRows!(threadIds).pipe(Effect.mapError(wrapShellErr)),
          selectCandidateVisibilityRows: (projectIds) =>
            projections.selectCandidateVisibilityRows!(projectIds).pipe(
              Effect.mapError(wrapShellErr),
            ),
          selectThreadOriginProjectId: (threadId) =>
            projections.selectThreadOriginProjectId!(threadId).pipe(Effect.mapError(wrapShellErr)),
          selectPhoneRowSummaries: (eligibleIds) =>
            projections.selectPhoneRowSummaries!(eligibleIds).pipe(Effect.mapError(wrapShellErr)),
          resolveProjectExists: (projectId) =>
            projects.get(projectId).pipe(Effect.map(Option.isSome), Effect.mapError(wrapShellErr)),
        });
      }),
    );

    const threadManagementLayer = ThreadManagementService.layerWithLegacyImporter.pipe(
      Layer.provide(Layer.mock(ThreadWorktreeRestore)({})),
      Layer.provide(
        Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
          ensureTranscript: () =>
            Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
        }),
      ),
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(Layer.mock(ThreadCommandExecutor.ThreadCommandExecutor)({})),
      Layer.provide(Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({})),
      Layer.provide(Layer.mock(AgentScope)({})),
      Layer.provideMerge(orchestratorLayer),
      // Production builds these as sibling layers. Phone reads run with both services.
      Layer.merge(managedFoldersLayer),
      Layer.provideMerge(settingsLayer),
      Layer.provideMerge(sinkAndStores),
      Layer.provideMerge(dbLayer),
    );

    const services = yield* Layer.build(threadManagementLayer);
    const sql = services.mapUnsafe.get(SqlClient.SqlClient.key) as SqlClient.SqlClient;
    const sink = services.mapUnsafe.get(
      EventSink.EventSinkV2.key,
    ) as EventSink.EventSinkV2["Service"];
    const projections = services.mapUnsafe.get(
      ProjectionStore.ProjectionStoreV2.key,
    ) as ProjectionStore.ProjectionStoreV2["Service"];
    const projects = services.mapUnsafe.get(
      ProjectStore.ProjectStoreV2.key,
    ) as ProjectStore.ProjectStoreV2["Service"];
    const nativeThreads = services.mapUnsafe.get(
      ThreadManagementService.ThreadManagementService.key,
    ) as ThreadManagementService.ThreadManagementService["Service"];
    const withRuntime =
      <Args extends ReadonlyArray<unknown>, A, E>(
        read: (...args: Args) => Effect.Effect<A, E, ManagedProjectFolders.ManagedProjectFolders>,
      ) =>
      (...args: Args) =>
        read(...args).pipe(Effect.provide(services));
    const threads = {
      ...nativeThreads,
      threadEligibility: withRuntime(nativeThreads.threadEligibility!),
      listEligibleThreads: withRuntime(nativeThreads.listEligibleThreads!),
      listPhoneThreadSummaries: withRuntime(nativeThreads.listPhoneThreadSummaries!),
    };
    const appEvents = services.mapUnsafe.get(
      OrchestrationEventStore.OrchestrationEventStore.key,
    ) as OrchestrationEventStore.OrchestrationEventStore["Service"];

    let projectSeq = 0;
    const createProject = (projectId: ProjectId, workspaceRoot: string) =>
      projects.apply({
        sequence: ++projectSeq,
        eventId: nextEventId("proj-c"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-12-13T12:00:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.created",
        payload: {
          projectId,
          title: projectId,
          workspaceRoot,
          defaultModelSelection: null,
          scripts: [],
          createdAt: "2026-12-13T12:00:00.000Z",
          updatedAt: "2026-12-13T12:00:00.000Z",
        },
      } as ApplicationProjectEvent);

    const deleteProject = (projectId: ProjectId) =>
      projects.apply({
        sequence: ++projectSeq,
        eventId: nextEventId("proj-d"),
        aggregateKind: "project",
        aggregateId: projectId,
        occurredAt: "2026-12-13T12:05:00.000Z",
        commandId: null,
        causationEventId: null,
        correlationId: null,
        metadata: {},
        type: "project.deleted",
        payload: {
          projectId,
          deletedAt: "2026-12-13T12:05:00.000Z",
        },
      } as ApplicationProjectEvent);

    // Seed standard projects
    yield* createProject(PERSONAL_PROJECT, "/Users/test/personal-1");
    yield* createProject(PERSONAL_PROJECT_2, "/Users/test/personal-2");
    yield* createProject(FOREIGN_PROJECT, "/Users/test/foreign");
    yield* createProject(SCRATCH_PROJECT, "/tmp/rd7-scratch");

    const writeEvents = (events: ReadonlyArray<OrchestrationV2DomainEvent>) =>
      sink.write({ events });

    const provideStreamDeps = <A, E>(
      eff: Effect.Effect<
        A,
        E,
        | ThreadManagementService.ThreadManagementService
        | OrchestrationEventStore.OrchestrationEventStore
      >,
    ) =>
      eff.pipe(
        Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
        Effect.provideService(OrchestrationEventStore.OrchestrationEventStore, appEvents),
      );

    return {
      sql,
      sink,
      projections,
      projects,
      threads,
      appEvents,
      visibilityTracker,
      visibilityClock: projections.visibilityClock!,
      createProject,
      deleteProject,
      writeEvents,
      provideStreamDeps,
    };
  });

const defaultScope = (
  projectIds: ReadonlyArray<ProjectId> = [PERSONAL_PROJECT, PERSONAL_PROJECT_2],
  scopeGeneration = 1,
): PhoneVisibilityScope => ({ scopeGeneration, projectIds });

it.effect(
  "R-U3 #11: foreign project and deleted thread are refused with zero reads on item, run, provider, request, source, transcript, and shell",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const foreignThread = ThreadId.make("t-foreign");
      const deletedThread = ThreadId.make("t-deleted");
      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: foreignThread,
          occurredAt: NOW,
          payload: makeThread(foreignThread, { projectId: FOREIGN_PROJECT }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: deletedThread,
          occurredAt: NOW,
          payload: makeThread(deletedThread, { projectId: PERSONAL_PROJECT }),
        },
        {
          id: nextEventId("d"),
          type: "thread.deleted",
          threadId: deletedThread,
          occurredAt: NOW,
          payload: makeThread(deletedThread, { projectId: PERSONAL_PROJECT, deletedAt: NOW }),
        },
      ]);

      const counters = createReadCounterCollector();
      try {
        // 1. Thread eligibility preflight
        const foreignElig = yield* h.threads.threadEligibility!(foreignThread, defaultScope());
        assert.deepEqual(foreignElig, { ok: false, reason: "not-eligible" });

        const deletedElig = yield* h.threads.threadEligibility!(deletedThread, defaultScope());
        assert.deepEqual(deletedElig, { ok: false, reason: "not-eligible" });

        // 2. getProjectThreadRecords narrow preflight fails BEFORE ensureProjectionTranscript
        const foreignRecsErr = yield* h.threads
          .getProjectThreadRecords({ projectId: PERSONAL_PROJECT, threadId: foreignThread }, [
            "runs",
          ])
          .pipe(Effect.flip);
        assert.equal(foreignRecsErr._tag, "ThreadManagementThreadNotFoundError");

        const deletedRecsErr = yield* h.threads
          .getProjectThreadRecords({ projectId: PERSONAL_PROJECT, threadId: deletedThread }, [
            "runs",
          ])
          .pipe(Effect.flip);
        assert.equal(deletedRecsErr._tag, "ThreadManagementThreadNotFoundError");

        // 3. List summaries for scope returns empty (no runs/requests queried)
        const listRes = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
        assert.equal(listRes.ok, true);
        if (listRes.ok) {
          assert.equal(listRes.value.threads.length, 0);
        }

        // Assert ZERO reads across every restricted table & transcript/shell path!
        assert.deepEqual(counters.counts(), {
          turnItems: 0,
          runs: 0,
          providerThreads: 0,
          runtimeRequests: 0,
          sourceThreads: 0,
          ensureTranscript: 0,
          getThreadShell: 0,
        });
      } finally {
        counters.dispose();
      }
    }),
);

it.effect(
  "R-U3 #12: hidden parent with fork, grandchild, delegated child, workflow step, tagged root, and flag-only parent are refused across list, detail, history, replay, and live with zero loads",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        initialTags: { hide: true, tags: ["secret"] },
      });

      const taggedParent = ThreadId.make("t-tagged-parent");
      const forkOfTagged = ThreadId.make("t-fork-of-tagged");
      const grandchildOfTagged = ThreadId.make("t-grandchild-of-tagged");
      const delegatedChild = ThreadId.make("t-delegated-child");
      const workflowStep = ThreadId.make("t-workflow-step");
      const taggedRoot = ThreadId.make("t-tagged-root");
      const flagOnlyParent = ThreadId.make("t-flag-only-parent");
      const childOfFlagOnly = ThreadId.make("t-child-of-flag-only");
      const visibleThread = ThreadId.make("t-visible-ok");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: taggedParent,
          occurredAt: NOW,
          payload: makeThread(taggedParent, { tags: ["secret"] }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: forkOfTagged,
          occurredAt: NOW,
          payload: makeThread(forkOfTagged, {
            lineage: {
              rootThreadId: taggedParent,
              parentThreadId: taggedParent,
              relationshipToParent: "fork",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: grandchildOfTagged,
          occurredAt: NOW,
          payload: makeThread(grandchildOfTagged, {
            lineage: {
              rootThreadId: taggedParent,
              parentThreadId: forkOfTagged,
              relationshipToParent: "fork",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: delegatedChild,
          occurredAt: NOW,
          payload: makeThread(delegatedChild, {
            delegatedFrom: {
              environmentId: EnvironmentId.make("env:1"),
              threadId: visibleThread,
              title: "Delegated",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: workflowStep,
          occurredAt: NOW,
          payload: makeThread(workflowStep, {
            lineage: {
              rootThreadId: visibleThread,
              parentThreadId: visibleThread,
              relationshipToParent: null,
              workflowStep: true,
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: taggedRoot,
          occurredAt: NOW,
          payload: makeThread(taggedRoot, { tags: ["secret"] }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: flagOnlyParent,
          occurredAt: NOW,
          payload: makeThread(flagOnlyParent, { hidden: true }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: childOfFlagOnly,
          occurredAt: NOW,
          payload: makeThread(childOfFlagOnly, {
            lineage: {
              rootThreadId: flagOnlyParent,
              parentThreadId: flagOnlyParent,
              relationshipToParent: "fork",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: visibleThread,
          occurredAt: NOW,
          payload: makeThread(visibleThread),
        },
      ]);

      const refusedIds = [
        taggedParent,
        forkOfTagged,
        grandchildOfTagged,
        delegatedChild,
        workflowStep,
        taggedRoot,
        flagOnlyParent,
        childOfFlagOnly,
      ];

      const counters = createReadCounterCollector();
      try {
        // List only includes visibleThread
        const eligibleList = yield* h.threads.listEligibleThreads!(defaultScope());
        assert.equal(eligibleList.ok, true);
        if (eligibleList.ok) {
          assert.deepEqual(eligibleList.threadIds, [visibleThread]);
        }

        for (const id of refusedIds) {
          const gate: PhoneReadGate = {
            check: h.threads.threadEligibility!(id, defaultScope()).pipe(Effect.orDie),
          };
          // Detail snapshot gated via subscribeOrchestrationV2Thread
          const detailErr = yield* h
            .provideStreamDeps(subscribeOrchestrationV2Thread({ threadId: id, gate }))
            .pipe(Effect.flip);
          assert.instanceOf(detailErr, PhoneStreamGateError);
          assert.equal(detailErr.code, "not_available");

          // Replay gated via subscribeOrchestrationV2Thread (afterSequence)
          const replayErr = yield* h
            .provideStreamDeps(
              subscribeOrchestrationV2Thread({ threadId: id, afterSequence: 0, gate }),
            )
            .pipe(Effect.flip);
          assert.instanceOf(replayErr, PhoneStreamGateError);
          assert.equal(replayErr.code, "not_available");

          // Direct history gated via getThreadHistoryPage
          const historyErr = yield* h.threads
            .getThreadHistoryPage(id, "0", undefined, undefined, undefined, gate)
            .pipe(Effect.flip);
          assert.instanceOf(historyErr, PhoneStreamGateError);
          assert.equal(historyErr.code, "not_available");
        }

        assert.deepEqual(counters.counts(), {
          turnItems: 0,
          runs: 0,
          providerThreads: 0,
          runtimeRequests: 0,
          sourceThreads: 0,
          ensureTranscript: 0,
          getThreadShell: 0,
        });
      } finally {
        counters.dispose();
      }
    }),
);

it.effect(
  "R-U3 #13: eligible local fork whose inherited source is hidden, out of scope, or scratch-origin is withheld with zero source reads",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const hiddenSource = ThreadId.make("t-hidden-src");
      const foreignSource = ThreadId.make("t-foreign-src");
      const scratchSource = ThreadId.make("t-scratch-src");
      const forkFromHidden = ThreadId.make("t-fork-hidden");
      const forkFromForeign = ThreadId.make("t-fork-foreign");
      const forkFromScratch = ThreadId.make("t-fork-scratch");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: hiddenSource,
          occurredAt: NOW,
          payload: makeThread(hiddenSource, { hidden: true }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: foreignSource,
          occurredAt: NOW,
          payload: makeThread(foreignSource, { projectId: FOREIGN_PROJECT }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: scratchSource,
          occurredAt: NOW,
          payload: makeThread(scratchSource, { projectId: SCRATCH_PROJECT }),
        },
        // Promote scratchSource to PERSONAL_PROJECT so only E7 catches its scratch origin!
        {
          id: nextEventId("m"),
          type: "thread.metadata-updated",
          threadId: scratchSource,
          occurredAt: NOW,
          payload: makeThread(scratchSource, { projectId: PERSONAL_PROJECT }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: forkFromHidden,
          occurredAt: NOW,
          payload: makeThread(forkFromHidden, {
            forkedFrom: { type: "run", threadId: hiddenSource, runId: RunId.make("r-h") },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: forkFromForeign,
          occurredAt: NOW,
          payload: makeThread(forkFromForeign, {
            forkedFrom: { type: "run", threadId: foreignSource, runId: RunId.make("r-f") },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: forkFromScratch,
          occurredAt: NOW,
          payload: makeThread(forkFromScratch, {
            forkedFrom: { type: "run", threadId: scratchSource, runId: RunId.make("r-s") },
          }),
        },
      ]);

      const counters = createReadCounterCollector();
      try {
        for (const forkId of [forkFromHidden, forkFromForeign, forkFromScratch]) {
          const elig = yield* h.threads.threadEligibility!(forkId, defaultScope());
          assert.deepEqual(elig, { ok: false, reason: "not-eligible" }, forkId);

          const gate: PhoneReadGate = {
            check: h.threads.threadEligibility!(forkId, defaultScope()).pipe(Effect.orDie),
          };
          const err = yield* h
            .provideStreamDeps(subscribeOrchestrationV2Thread({ threadId: forkId, gate }))
            .pipe(Effect.flip);
          assert.instanceOf(err, PhoneStreamGateError);
          assert.equal(err.code, "not_available");
        }

        assert.deepEqual(counters.counts(), {
          turnItems: 0,
          runs: 0,
          providerThreads: 0,
          runtimeRequests: 0,
          sourceThreads: 0,
          ensureTranscript: 0,
          getThreadShell: 0,
        });
      } finally {
        counters.dispose();
      }
    }),
);

it.effect(
  "R-U3 #14: missing ancestor or source row, cycle, and depth 33 are refused while depth 32 passes",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();

      // Missing ancestor & missing fork source
      const orphanParent = ThreadId.make("t-orphan-parent");
      const orphanSource = ThreadId.make("t-orphan-source");
      const cycleA = ThreadId.make("t-cycle-a");
      const cycleB = ThreadId.make("t-cycle-b");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: orphanParent,
          occurredAt: NOW,
          payload: makeThread(orphanParent, {
            lineage: {
              rootThreadId: ThreadId.make("t-missing-1"),
              parentThreadId: ThreadId.make("t-missing-1"),
              relationshipToParent: "fork",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: orphanSource,
          occurredAt: NOW,
          payload: makeThread(orphanSource, {
            forkedFrom: {
              type: "run",
              threadId: ThreadId.make("t-missing-2"),
              runId: RunId.make("r-missing"),
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: cycleA,
          occurredAt: NOW,
          payload: makeThread(cycleA, {
            lineage: {
              rootThreadId: cycleA,
              parentThreadId: cycleB,
              relationshipToParent: "fork",
            },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: cycleB,
          occurredAt: NOW,
          payload: makeThread(cycleB, {
            lineage: {
              rootThreadId: cycleA,
              parentThreadId: cycleA,
              relationshipToParent: "fork",
            },
          }),
        },
      ]);

      // Build a 34-node lineage chain: depth-0 -> depth-1 -> ... -> depth-33
      const chainIds: Array<ThreadId> = [];
      for (let i = 0; i <= 33; i += 1) {
        chainIds.push(ThreadId.make(`t-depth-${i}`));
      }
      const chainEvents: Array<OrchestrationV2DomainEvent> = chainIds.map((id, i) => ({
        id: nextEventId("c"),
        type: "thread.created",
        threadId: id,
        occurredAt: NOW,
        payload: makeThread(id, {
          lineage: {
            rootThreadId: chainIds[0]!,
            parentThreadId: i === 0 ? null : chainIds[i - 1]!,
            relationshipToParent: i === 0 ? null : "fork",
          },
        }),
      }));
      yield* h.writeEvents(chainEvents);

      assert.deepEqual(yield* h.threads.threadEligibility!(orphanParent, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
      assert.deepEqual(yield* h.threads.threadEligibility!(orphanSource, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
      assert.deepEqual(yield* h.threads.threadEligibility!(cycleA, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
      // Depth 32 (32 hops to root) passes!
      assert.equal((yield* h.threads.threadEligibility!(chainIds[32]!, defaultScope())).ok, true);
      // Depth 33 (33 hops to root) is refused!
      assert.deepEqual(yield* h.threads.threadEligibility!(chainIds[33]!, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
    }),
);

it.effect(
  "R-U3 #15: scratch thread (unpromoted and promoted to personal project) and cloudBrowserRelay thread are refused by E7",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const unpromotedScratch = ThreadId.make("t-scratch-unpromoted");
      const promotedScratch = ThreadId.make("t-scratch-promoted");
      const relayThread = ThreadId.make("t-cloud-relay");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: unpromotedScratch,
          occurredAt: NOW,
          payload: makeThread(unpromotedScratch, { projectId: SCRATCH_PROJECT }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: promotedScratch,
          occurredAt: NOW,
          payload: makeThread(promotedScratch, { projectId: SCRATCH_PROJECT }),
        },
        {
          id: nextEventId("p"),
          type: "thread.metadata-updated",
          threadId: promotedScratch,
          occurredAt: NOW,
          payload: makeThread(promotedScratch, { projectId: PERSONAL_PROJECT }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: relayThread,
          occurredAt: NOW,
          payload: makeThread(relayThread, { cloudBrowserRelay: true }),
        },
      ]);

      assert.deepEqual(
        yield* h.threads.threadEligibility!(
          unpromotedScratch,
          defaultScope([PERSONAL_PROJECT, SCRATCH_PROJECT]),
        ),
        { ok: false, reason: "not-eligible" },
      );
      assert.deepEqual(yield* h.threads.threadEligibility!(promotedScratch, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
      assert.deepEqual(yield* h.threads.threadEligibility!(relayThread, defaultScope()), {
        ok: false,
        reason: "not-eligible",
      });
    }),
);

it.effect(
  "R-U3 #16: list and history responses prepared before a visibility change are discarded with view_changed",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const t1 = ThreadId.make("t-prep-1");
      const t2 = ThreadId.make("t-prep-2");
      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: t1,
          occurredAt: NOW,
          payload: makeThread(t1),
        },
        {
          id: nextEventId("i"),
          type: "turn-item.updated",
          threadId: t1,
          occurredAt: NOW,
          payload: makeUserTurnItem(t1, TurnItemId.make("item:1"), 1, "hello"),
        },
        {
          id: nextEventId("i"),
          type: "turn-item.updated",
          threadId: t1,
          occurredAt: NOW,
          payload: makeUserTurnItem(t1, TurnItemId.make("item:2"), 2, "world"),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: t2,
          occurredAt: NOW,
          payload: makeThread(t2),
        },
      ]);

      // List prepared, then t2 is hidden before delivery -> 409 view_changed!
      const listResult = yield* h.threads.listPhoneThreadSummaries!(defaultScope(), {
        beforeDelivery: h
          .writeEvents([
            {
              id: nextEventId("h"),
              type: "thread.metadata-updated",
              threadId: t2,
              occurredAt: NOW,
              payload: makeThread(t2, { hidden: true }),
            },
          ])
          .pipe(Effect.asVoid, Effect.orDie),
      });
      assert.deepEqual(listResult, { ok: false, code: "view_changed", status: 409 });

      // History prepared for t1, then settings visibility generation changes before delivery -> view_changed!
      const snap1 = yield* h.threads.getThreadSnapshotWindow(t1, { rowLimit: 1 });
      const histCursor1 = encodeThreadHistoryCursor({
        snapshotSequence: snap1.snapshotSequence,
        sourceThreadId: t1,
        sourceItemId: TurnItemId.make("item:2"),
        position: 1,
        ordinal: 2,
      });
      const gate: PhoneReadGate = {
        check: h.threads.threadEligibility!(t1, defaultScope()).pipe(Effect.orDie),
      };
      const histErr = yield* h.threads.getGatedThreadHistoryPage!({
        threadId: t1,
        cursor: histCursor1,
        gate,
        beforeDelivery: Effect.sync(() => {
          h.visibilityTracker.recordNativeSave({
            hideTaggedThreads: true,
            hiddenThreadTags: ["other-tag"],
          });
        }),
      }).pipe(Effect.flip);
      assert.instanceOf(histErr, PhoneStreamGateError);
      assert.equal(histErr.code, "view_changed");
    }),
);

it.effect(
  "R-U3 #17: cursor issued before a visibility loss is rejected with cursor_stale after recovery before any hydration or replay",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const t1 = ThreadId.make("t-loss-recovery");
      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: t1,
          occurredAt: NOW,
          payload: makeThread(t1),
        },
      ]);

      const beforeLoss = yield* h.threads.threadEligibility!(t1, defaultScope());
      assert.equal(beforeLoss.ok, true);
      if (!beforeLoss.ok) return;

      const signer = makePhoneCursorSigner();
      const cursor = signer.sign({
        kind: "events",
        contract: PHONE_DOOR_CONTRACT,
        macId: "mac-1",
        phoneId: "phone-1",
        grantGeneration: 1,
        view: beforeLoss.view,
        subject: t1,
        position: { afterSequence: 1 },
      });

      // Lose watch -> unavailable
      h.visibilityTracker.onPrimaryLost();
      assert.deepEqual(yield* h.threads.threadEligibility!(t1, defaultScope()), {
        ok: false,
        reason: "unavailable",
      });

      // Recover watch -> verified again with higher settings generation
      h.visibilityTracker.onPrimaryRegistered();
      h.visibilityTracker.completeLoad(h.visibilityTracker.beginLoad(), {
        state: "valid",
        filter: { hideTaggedThreads: false, hiddenThreadTags: [] },
        source: "file",
      });

      const afterRecovery = yield* h.threads.threadEligibility!(t1, defaultScope());
      assert.equal(afterRecovery.ok, true);
      if (!afterRecovery.ok) return;
      assert.isFalse(phoneViewsEqual(beforeLoss.view, afterRecovery.view));

      const counters = createReadCounterCollector();
      try {
        // Cursor check fails with 409 cursor_stale
        const verified = signer.verify(cursor, {
          expectedKind: "events",
          macId: "mac-1",
          phoneId: "phone-1",
          grantGeneration: 1,
          currentView: afterRecovery.view,
          subject: t1,
        });
        assert.deepEqual(verified, { ok: false, code: "cursor_stale", status: 409 });

        // Passing old expectedView into gated stream also fails with cursor_stale BEFORE any load
        const streamErr = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: t1,
              afterSequence: 1,
              gate: {
                check: h.threads.threadEligibility!(t1, defaultScope()).pipe(Effect.orDie),
                expectedView: beforeLoss.view,
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(streamErr, PhoneStreamGateError);
        assert.equal(streamErr.code, "cursor_stale");

        assert.deepEqual(counters.counts(), {
          turnItems: 0,
          runs: 0,
          providerThreads: 0,
          runtimeRequests: 0,
          sourceThreads: 0,
          ensureTranscript: 0,
          getThreadShell: 0,
        });
      } finally {
        counters.dispose();
      }
    }),
);

it.effect(
  "R-U3 #18: quiet thread with open events call wakes on hub invalidation for tag hide, scope switch-off, and watch loss",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness({
          initialTags: { hide: true, tags: ["hidden-tag"] },
        });
        const quietThread = ThreadId.make("t-quiet");
        yield* h.writeEvents([
          {
            id: nextEventId("c"),
            type: "thread.created",
            threadId: quietThread,
            occurredAt: NOW,
            payload: makeThread(quietThread),
          },
        ]);

        let currentScopeGen = 1;
        let currentProjectIds: ReadonlyArray<ProjectId> = [PERSONAL_PROJECT];
        const scopeQueue = yield* Queue.unbounded<number>();

        const hub = yield* makePhoneInvalidationHub({
          visibilityAuthorityTracker: h.visibilityTracker,
          visibilityClock: h.visibilityClock,
          desktopScopeLongPoll: {
            currentScope: () => currentScopeGen,
            poll: () => Queue.take(scopeQueue),
          },
        });

        // 18a: Hide by tag -> hub wakes from visibilityClock -> withdrawn
        const elig1 = yield* h.threads.threadEligibility!(
          quietThread,
          defaultScope(currentProjectIds, currentScopeGen),
        );
        assert.equal(elig1.ok, true);
        if (!elig1.ok) return;

        const waitReady1 = yield* Deferred.make<void>();
        const waitFiber1 = yield* hub
          .waitUntilInvalidatedOrResult({
            initialView: elig1.view,
            check: h.threads.threadEligibility!(
              quietThread,
              defaultScope(currentProjectIds, currentScopeGen),
            ).pipe(Effect.orDie),
            wait: Deferred.succeed(waitReady1, undefined).pipe(Effect.andThen(Effect.never)),
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(waitReady1);

        yield* h.writeEvents([
          {
            id: nextEventId("tag"),
            type: "thread.tags-updated",
            threadId: quietThread,
            occurredAt: NOW,
            payload: makeThread(quietThread, { tags: ["hidden-tag"] }),
          },
        ]);
        const outcome1 = yield* Fiber.join(waitFiber1);
        assert.deepEqual(outcome1, { kind: "withdrawn" });

        // Restore thread so we can test 18b (scope switch off)
        yield* h.writeEvents([
          {
            id: nextEventId("tag"),
            type: "thread.tags-updated",
            threadId: quietThread,
            occurredAt: NOW,
            payload: makeThread(quietThread, { tags: [] }),
          },
        ]);

        const elig2 = yield* h.threads.threadEligibility!(
          quietThread,
          defaultScope(currentProjectIds, currentScopeGen),
        );
        assert.equal(elig2.ok, true);
        if (!elig2.ok) return;

        const waitReady2 = yield* Deferred.make<void>();
        const waitFiber2 = yield* hub
          .waitUntilInvalidatedOrResult({
            initialView: elig2.view,
            check: Effect.suspend(() =>
              h.threads.threadEligibility!(
                quietThread,
                defaultScope(currentProjectIds, currentScopeGen),
              ).pipe(Effect.orDie),
            ),
            wait: Deferred.succeed(waitReady2, undefined).pipe(Effect.andThen(Effect.never)),
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(waitReady2);

        // Switch project off in Desktop scope long-poll -> hub wakes -> withdrawn!
        currentProjectIds = [];
        currentScopeGen = 2;
        yield* Queue.offer(scopeQueue, currentScopeGen);

        const outcome2 = yield* Fiber.join(waitFiber2);
        assert.deepEqual(outcome2, { kind: "withdrawn" });

        // 18c: Restore scope, then lose watch -> hub wakes -> visibility_unavailable!
        currentProjectIds = [PERSONAL_PROJECT];
        currentScopeGen = 3;
        const elig3 = yield* h.threads.threadEligibility!(
          quietThread,
          defaultScope(currentProjectIds, currentScopeGen),
        );
        assert.equal(elig3.ok, true);
        if (!elig3.ok) return;

        const waitReady3 = yield* Deferred.make<void>();
        const waitFiber3 = yield* hub
          .waitUntilInvalidatedOrResult({
            initialView: elig3.view,
            check: h.threads.threadEligibility!(
              quietThread,
              defaultScope(currentProjectIds, currentScopeGen),
            ).pipe(Effect.orDie),
            wait: Deferred.succeed(waitReady3, undefined).pipe(Effect.andThen(Effect.never)),
          })
          .pipe(Effect.forkScoped);
        yield* Deferred.await(waitReady3);

        h.visibilityTracker.onPrimaryLost();
        const outcome3 = yield* Fiber.join(waitFiber3);
        assert.deepEqual(outcome3, { kind: "visibility_unavailable" });
      }),
    ),
);

it.effect(
  "R-U3 #18: quiet native subscriptions share a Desktop poll and recheck on change, error or timeout",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const threadId = ThreadId.make("quiet-desktop-poll");
      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId,
          occurredAt: NOW,
          payload: makeThread(threadId),
        },
      ]);
      const afterSequence = yield* h.appEvents.latestAgentSequence(threadId);
      for (const reason of ["changed", "error", "timeout"] as const) {
        const polling = yield* Deferred.make<void>();
        const release = yield* Deferred.make<void>();
        let generation = 1;
        let active = 0;
        const hub = yield* makePhoneInvalidationHub({
          desktopScopeLongPoll: {
            currentScope: () => generation,
            pollTimeout: "1 second",
            poll: () =>
              Effect.gen(function* () {
                active += 1;
                yield* Deferred.succeed(polling, undefined);
                yield* Deferred.await(release);
                if (reason === "timeout" || generation !== 1) return yield* Effect.never;
                generation = 2;
                if (reason === "error")
                  return yield* new PhoneStreamGateError({
                    code: "visibility_unavailable",
                    message: "Desktop offline",
                  });
                return generation;
              }).pipe(
                Effect.ensuring(
                  Effect.sync(() => {
                    active -= 1;
                  }),
                ),
              ),
          },
        });
        const open = Effect.gen(function* () {
          const ready = yield* Deferred.make<void>();
          const registered = yield* Deferred.make<void>();
          const stream = yield* h.provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId,
              afterSequence,
              requestCompletionMarker: true,
              gate: {
                wakes: hub.subscribe.pipe(
                  Stream.tap(() => Deferred.succeed(registered, undefined)),
                ),
                check: Effect.suspend(() =>
                  h.threads
                    .threadEligibility(threadId, defaultScope(undefined, generation))
                    .pipe(Effect.orDie),
                ),
              },
            }),
          );
          const reader = yield* stream.pipe(
            Stream.runForEach((item) => {
              assert.equal(item.kind, "synchronized");
              return Deferred.succeed(ready, undefined);
            }),
            Effect.flip,
            Effect.forkScoped,
          );
          yield* Deferred.await(ready);
          yield* Deferred.await(registered);
          return reader;
        });
        const first = yield* open;
        yield* Deferred.await(polling);
        assert.equal(active, 1, "a stream alone must start the Desktop poll");
        const second = yield* open;
        assert.equal(active, 1);
        if (reason === "timeout") generation = 2;
        yield* Deferred.succeed(release, undefined);
        if (reason === "timeout") yield* TestClock.adjust("1 second");
        for (const fiber of [first, second]) {
          const err = yield* Fiber.join(fiber);
          assert.instanceOf(err, PhoneStreamGateError);
          assert.equal(err.code, "view_changed");
        }
        assert.equal(active, 0, "last stream must release the Desktop poll");
      }
    }),
);

it.effect("R-U3 #19: an empty replay rechecks a view changed before the consumer subscribed", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness();
    const threadId = ThreadId.make("quiet-replay-start");
    yield* h.writeEvents([
      {
        id: nextEventId("c"),
        type: "thread.created",
        threadId,
        occurredAt: NOW,
        payload: makeThread(threadId),
      },
    ]);
    const hub = yield* makePhoneInvalidationHub({
      visibilityAuthorityTracker: h.visibilityTracker,
    });
    const stream = yield* h.provideStreamDeps(
      subscribeOrchestrationV2Thread({
        threadId,
        afterSequence: yield* h.appEvents.latestAgentSequence(threadId),
        gate: {
          wakes: hub.subscribe,
          check: h.threads.threadEligibility(threadId, defaultScope()).pipe(Effect.orDie),
        },
      }),
    );
    h.visibilityTracker.recordNativeSave({ hideTaggedThreads: true, hiddenThreadTags: [] });
    const err = yield* stream.pipe(Stream.runHead, Effect.flip);
    assert.instanceOf(err, PhoneStreamGateError);
    assert.equal(err.code, "view_changed");
  }),
);

it.effect(
  "R-U3 #19 & #20: withdrawal during replay, bounded snapshot, replacement snapshot, and live tail emits one terminal error; gate absent is unchanged",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const h = yield* makeHarness();
        const t1 = ThreadId.make("t-stream-gate");
        yield* h.writeEvents([
          {
            id: nextEventId("c"),
            type: "thread.created",
            threadId: t1,
            occurredAt: NOW,
            payload: makeThread(t1),
          },
          {
            id: nextEventId("i"),
            type: "turn-item.updated",
            threadId: t1,
            occurredAt: NOW,
            payload: makeUserTurnItem(t1, TurnItemId.make("item:s1"), 1, "first"),
          },
        ]);

        // Case 20: Gate absent -> native stream delivers snapshot + synchronized unchanged
        const ungatedStream = yield* h.provideStreamDeps(
          subscribeOrchestrationV2Thread({
            threadId: t1,
            acceptBoundedSnapshot: true,
            requestCompletionMarker: true,
          }),
        );
        const ungatedItems = yield* ungatedStream.pipe(Stream.take(2), Stream.runCollect);
        assert.equal(ungatedItems.length, 2);
        assert.equal(ungatedItems[0]?.kind, "snapshot");
        assert.equal(ungatedItems[1]?.kind, "synchronized");

        // Backpressure between the snapshot and marker must not deliver a prefetched marker
        // under the previous view, even when the wake source itself is quiet.
        let generation = 1;
        const paused = yield* h.provideStreamDeps(
          subscribeOrchestrationV2Thread({
            threadId: t1,
            acceptBoundedSnapshot: true,
            requestCompletionMarker: true,
            gate: {
              wakes: Stream.never,
              check: Effect.suspend(() =>
                h.threads
                  .threadEligibility(t1, defaultScope(undefined, generation))
                  .pipe(Effect.orDie),
              ),
            },
          }),
        );
        const delivered: Array<string> = [];
        const pausedErr = yield* paused.pipe(
          Stream.take(2),
          Stream.runForEach((item) =>
            Effect.gen(function* () {
              delivered.push(item.kind);
              yield* Effect.yieldNow;
              generation += 1;
            }),
          ),
          Effect.flip,
        );
        assert.instanceOf(pausedErr, PhoneStreamGateError);
        assert.equal(pausedErr.code, "view_changed");
        assert.deepEqual(delivered, ["snapshot"]);

        // Case 19a: Withdrawal during bounded snapshot (fails on 2nd gate check right before snapshot load)
        let checksBounded = 0;
        const elig = yield* h.threads.threadEligibility!(t1, defaultScope());
        assert.equal(elig.ok, true);
        if (!elig.ok) return;
        const boundedWithdrawErr = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: t1,
              acceptBoundedSnapshot: true,
              gate: {
                check: Effect.sync(() => {
                  checksBounded += 1;
                  return checksBounded === 1
                    ? { ok: true as const, view: elig.view }
                    : { ok: false as const, reason: "not-eligible" as const };
                }),
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(boundedWithdrawErr, PhoneStreamGateError);
        assert.equal(boundedWithdrawErr.code, "not_available");

        // Case 19b: Withdrawal during replay (fails on gate check during loadReplayThrough)
        let checksReplay = 0;
        const replayWithdrawErr = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: t1,
              afterSequence: 1,
              gate: {
                check: Effect.sync(() => {
                  checksReplay += 1;
                  return checksReplay === 1
                    ? { ok: true as const, view: elig.view }
                    : { ok: false as const, reason: "not-eligible" as const };
                }),
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(replayWithdrawErr, PhoneStreamGateError);
        assert.equal(replayWithdrawErr.code, "not_available");

        // Case 19c: Replacement snapshot after gap (afterSequence > highWater forces snapshotThenLive)
        let checksReplacement = 0;
        const replacementWithdrawErr = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: t1,
              afterSequence: 999_999,
              acceptBoundedSnapshot: true,
              gate: {
                check: Effect.sync(() => {
                  checksReplacement += 1;
                  return checksReplacement <= 2
                    ? { ok: true as const, view: elig.view }
                    : { ok: false as const, reason: "not-eligible" as const };
                }),
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(replacementWithdrawErr, PhoneStreamGateError);
        assert.equal(replacementWithdrawErr.code, "not_available");

        // Case 19d: Withdrawal during live tail via invalidation hub wake -> one terminal withdrawn error, nothing after!
        const hub = yield* makePhoneInvalidationHub({
          visibilityClock: h.visibilityClock,
        });
        const gatedStream = yield* h.provideStreamDeps(
          subscribeOrchestrationV2Thread({
            threadId: t1,
            acceptBoundedSnapshot: true,
            requestCompletionMarker: true,
            gate: {
              check: h.threads.threadEligibility!(t1, defaultScope()).pipe(Effect.orDie),
              wakes: hub.subscribe,
            },
          }),
        );
        const receivedKinds: Array<string> = [];
        const synchronized = yield* Deferred.make<void>();
        const streamFiber = yield* gatedStream.pipe(
          Stream.runForEach((item) =>
            Effect.sync(() => {
              receivedKinds.push(item.kind);
              if (item.kind === "synchronized") Deferred.doneUnsafe(synchronized, Exit.void);
            }),
          ),
          Effect.flip,
          Effect.forkScoped,
        );
        yield* Deferred.await(synchronized);
        assert.deepEqual(receivedKinds, ["snapshot", "synchronized"]);

        // Hide thread while live tail is quiet -> hub wakes -> terminal PhoneStreamGateError("withdrawn")
        yield* h.writeEvents([
          {
            id: nextEventId("hide"),
            type: "thread.metadata-updated",
            threadId: t1,
            occurredAt: NOW,
            payload: makeThread(t1, { hidden: true }),
          },
        ]);
        const liveErr = yield* Fiber.join(streamFiber);
        assert.instanceOf(liveErr, PhoneStreamGateError);
        assert.equal(liveErr.code, "withdrawn");
        assert.deepEqual(receivedKinds, ["snapshot", "synchronized"]);
      }),
    ),
);

it.effect(
  "R-U3 #21: counts and states for 200 threads match precedence with zero transcript and turn-item payload reads",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const events: Array<OrchestrationV2DomainEvent> = [];
      // 40 needs_you (with blocking pending req + running run), 50 running, 30 failed, 80 idle = 200 eligible
      for (let i = 0; i < 200; i += 1) {
        const tid = ThreadId.make(`t-200-${String(i).padStart(3, "0")}`);
        events.push({
          id: nextEventId("c"),
          type: "thread.created",
          threadId: tid,
          occurredAt: NOW,
          payload: makeThread(tid),
        });
        if (i < 40) {
          const rid = RunId.make(`run-${i}`);
          events.push({
            id: nextEventId("r"),
            type: "run.created",
            threadId: tid,
            occurredAt: NOW,
            payload: makeRun(tid, rid, 1, "running"),
          });
          events.push({
            id: nextEventId("req"),
            type: "runtime-request.updated",
            threadId: tid,
            occurredAt: NOW,
            payload: makeRuntimeRequest(RuntimeRequestId.make(`req-${i}`), NodeId.make(`n-${i}`)),
          });
        } else if (i < 90) {
          events.push({
            id: nextEventId("r"),
            type: "run.created",
            threadId: tid,
            occurredAt: NOW,
            payload: makeRun(tid, RunId.make(`run-${i}`), 1, i % 2 === 0 ? "running" : "waiting"),
          });
        } else if (i < 120) {
          events.push({
            id: nextEventId("r"),
            type: "run.created",
            threadId: tid,
            occurredAt: NOW,
            payload: makeRun(tid, RunId.make(`run-${i}`), 1, "failed"),
          });
        }
      }
      yield* h.writeEvents(events);

      const counters = createReadCounterCollector();
      try {
        const result = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
        assert.equal(result.ok, true);
        if (!result.ok) return;
        assert.deepEqual(result.value.counts, {
          needs_you: 40,
          running: 50,
          recent: 200,
        });
        const failedCount = result.value.threads.filter((r) => r.state === "failed").length;
        const idleCount = result.value.threads.filter((r) => r.state === "idle").length;
        assert.equal(failedCount, 30);
        assert.equal(idleCount, 80);

        // Zero transcript, zero turn-item payloads, zero provider threads, zero source threads, zero getThreadShell!
        const c = counters.counts();
        assert.equal(c.turnItems, 0);
        assert.equal(c.providerThreads, 0);
        assert.equal(c.sourceThreads, 0);
        assert.equal(c.ensureTranscript, 0);
        assert.equal(c.getThreadShell, 0);
      } finally {
        counters.dispose();
      }
    }),
);

it.effect("R-U3 #24: a moved thread tracks both its original project and its current project", () =>
  Effect.gen(function* () {
    const h = yield* makeHarness();
    const threadId = ThreadId.make("moved-thread");
    yield* h.writeEvents([
      {
        id: nextEventId("c"),
        type: "thread.created",
        threadId,
        occurredAt: NOW,
        payload: makeThread(threadId),
      },
      {
        id: nextEventId("move"),
        type: "thread.metadata-updated",
        threadId,
        occurredAt: NOW,
        payload: makeThread(threadId, { projectId: PERSONAL_PROJECT_2 }),
      },
    ]);
    const read = h.threads.threadEligibility(threadId, defaultScope());
    const before = yield* read;
    assert.isTrue(before.ok);
    yield* h.deleteProject(PERSONAL_PROJECT);
    assert.isFalse((yield* read).ok);
    yield* h.createProject(PERSONAL_PROJECT, "/Users/test/personal-1");
    const after = yield* read;
    assert.isTrue(after.ok);
    if (before.ok && after.ok) {
      assert.equal(after.view.vis, before.view.vis);
      assert.isAbove(after.view.rev, before.view.rev);
    }
  }),
);

it.effect(
  "R-U3 #22, #23, #24, #25: monotonic transition revision retires cursors and prepared responses across hide-then-restore round trips on self, parent, fork source, project, and list, while ordinary activity leaves rev unchanged",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness({
        initialTags: { hide: true, tags: ["hidden-tag"] },
      });
      const parent = ThreadId.make("t-rt-parent");
      const source = ThreadId.make("t-rt-source");
      const child = ThreadId.make("t-rt-child");
      const unrelatedRoot = ThreadId.make("t-unrelated");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: parent,
          occurredAt: NOW,
          payload: makeThread(parent, { tags: ["keep"] }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: source,
          occurredAt: NOW,
          payload: makeThread(source, { tags: ["keep"] }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: child,
          occurredAt: NOW,
          payload: makeThread(child, {
            tags: ["keep"],
            lineage: {
              rootThreadId: parent,
              parentThreadId: parent,
              relationshipToParent: "fork",
            },
            forkedFrom: { type: "run", threadId: source, runId: RunId.make("r-src") },
          }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: unrelatedRoot,
          occurredAt: NOW,
          payload: makeThread(unrelatedRoot),
        },
      ]);

      const signer = makePhoneCursorSigner();

      // Capture initial detail + list views
      const detail0 = yield* h.threads.threadEligibility!(child, defaultScope());
      const list0 = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(detail0.ok, true);
      assert.equal(list0.ok, true);
      if (!detail0.ok || !list0.ok) return;

      // R-U3 #25: Ordinary activity does NOT advance rev or change open views!
      yield* h.writeEvents([
        {
          id: nextEventId("m"),
          type: "message.updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeUserMessage(child, MessageId.make("m-ord-1"), "ordinary msg"),
        },
        {
          id: nextEventId("r"),
          type: "run.created",
          threadId: child,
          occurredAt: NOW,
          payload: makeRun(child, RunId.make("run-ord-1"), 1, "running"),
        },
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeRuntimeRequest(
            RuntimeRequestId.make("req-ord-1"),
            NodeId.make("node-ord-1"),
          ),
        },
        // Spawn a subagent under another thread -> listed listStamp & child's rev are BOTH unchanged!
        {
          id: nextEventId("sub"),
          type: "thread.created",
          threadId: ThreadId.make("t-subagent-other"),
          occurredAt: NOW,
          payload: makeThread(ThreadId.make("t-subagent-other"), {
            lineage: {
              rootThreadId: unrelatedRoot,
              parentThreadId: unrelatedRoot,
              relationshipToParent: "subagent",
            },
          }),
        },
      ]);
      yield* ProjectionStore.writeThreadTouches(
        h.sql,
        new Map([[child, "2026-12-13T12:01:00.000Z"]]),
      );

      const detailAfterOrd = yield* h.threads.threadEligibility!(child, defaultScope());
      const listAfterOrd = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(detailAfterOrd.ok, true);
      assert.equal(listAfterOrd.ok, true);
      if (!detailAfterOrd.ok || !listAfterOrd.ok) return;
      assert.isTrue(phoneViewsEqual(detail0.view, detailAfterOrd.view));
      assert.isTrue(phoneViewsEqual(list0.view, listAfterOrd.view));

      // R-U3 #22: Add then remove filtered tag on child -> vis hashes identically, but rev is strictly higher!
      const cursor22 = signer.sign({
        kind: "events",
        contract: PHONE_DOOR_CONTRACT,
        macId: "mac-1",
        phoneId: "phone-1",
        grantGeneration: 1,
        view: detail0.view,
        subject: child,
        position: { afterSequence: 4 },
      });

      yield* h.writeEvents([
        {
          id: nextEventId("t"),
          type: "thread.tags-updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeThread(child, {
            tags: ["keep", "hidden-tag"],
            lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "fork" },
            forkedFrom: { type: "run", threadId: source, runId: RunId.make("r-src") },
          }),
        },
        {
          id: nextEventId("t"),
          type: "thread.tags-updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeThread(child, {
            tags: ["keep"],
            lineage: { rootThreadId: parent, parentThreadId: parent, relationshipToParent: "fork" },
            forkedFrom: { type: "run", threadId: source, runId: RunId.make("r-src") },
          }),
        },
      ]);

      const detailAfterSelfRT = yield* h.threads.threadEligibility!(child, defaultScope());
      assert.equal(detailAfterSelfRT.ok, true);
      if (!detailAfterSelfRT.ok) return;
      assert.equal(detailAfterSelfRT.view.vis, detail0.view.vis);
      assert.isAbove(detailAfterSelfRT.view.rev, detail0.view.rev);

      const counters = createReadCounterCollector();
      try {
        assert.deepEqual(
          signer.verify(cursor22, {
            expectedKind: "events",
            macId: "mac-1",
            phoneId: "phone-1",
            grantGeneration: 1,
            currentView: detailAfterSelfRT.view,
            subject: child,
          }),
          { ok: false, code: "cursor_stale", status: 409 },
        );
        const replayStaleErr = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: child,
              afterSequence: 4,
              gate: {
                check: h.threads.threadEligibility!(child, defaultScope()).pipe(Effect.orDie),
                expectedView: detail0.view,
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(replayStaleErr, PhoneStreamGateError);
        assert.equal(replayStaleErr.code, "cursor_stale");
        assert.equal(counters.counts().ensureTranscript, 0);
        assert.equal(counters.counts().turnItems, 0);
      } finally {
        counters.dispose();
      }

      // R-U3 #23: Same round trip while a history response is prepared -> discarded with view_changed!
      yield* h.writeEvents([
        {
          id: nextEventId("i"),
          type: "turn-item.updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeUserTurnItem(child, TurnItemId.make("item:rt-1"), 1, "first"),
        },
        {
          id: nextEventId("i"),
          type: "turn-item.updated",
          threadId: child,
          occurredAt: NOW,
          payload: makeUserTurnItem(child, TurnItemId.make("item:rt-2"), 2, "second"),
        },
      ]);
      const childSnap = yield* h.threads.getThreadSnapshotWindow(child, { rowLimit: 1 });
      const childHistCursor = encodeThreadHistoryCursor({
        snapshotSequence: childSnap.snapshotSequence,
        sourceThreadId: child,
        sourceItemId: TurnItemId.make("item:rt-2"),
        position: 1,
        ordinal: 2,
      });
      const histRoundTripErr = yield* h.threads.getGatedThreadHistoryPage!({
        threadId: child,
        cursor: childHistCursor,
        gate: {
          check: h.threads.threadEligibility!(child, defaultScope()).pipe(Effect.orDie),
        },
        beforeDelivery: h
          .writeEvents([
            {
              id: nextEventId("t"),
              type: "thread.tags-updated",
              threadId: child,
              occurredAt: NOW,
              payload: makeThread(child, {
                tags: ["keep", "hidden-tag"],
                lineage: {
                  rootThreadId: parent,
                  parentThreadId: parent,
                  relationshipToParent: "fork",
                },
                forkedFrom: { type: "run", threadId: source, runId: RunId.make("r-src") },
              }),
            },
            {
              id: nextEventId("t"),
              type: "thread.tags-updated",
              threadId: child,
              occurredAt: NOW,
              payload: makeThread(child, {
                tags: ["keep"],
                lineage: {
                  rootThreadId: parent,
                  parentThreadId: parent,
                  relationshipToParent: "fork",
                },
                forkedFrom: { type: "run", threadId: source, runId: RunId.make("r-src") },
              }),
            },
          ])
          .pipe(Effect.asVoid, Effect.orDie),
      }).pipe(Effect.flip);
      assert.instanceOf(histRoundTripErr, PhoneStreamGateError);
      assert.equal(histRoundTripErr.code, "view_changed");

      // R-U3 #24a: Round trip on lineage parent retires dependent detail & list cursors
      const beforeParentRT = yield* h.threads.threadEligibility!(child, defaultScope());
      const listBeforeParentRT = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(beforeParentRT.ok, true);
      assert.equal(listBeforeParentRT.ok, true);
      if (!beforeParentRT.ok || !listBeforeParentRT.ok) return;

      yield* h.writeEvents([
        {
          id: nextEventId("p"),
          type: "thread.tags-updated",
          threadId: parent,
          occurredAt: NOW,
          payload: makeThread(parent, { tags: ["keep", "hidden-tag"] }),
        },
        {
          id: nextEventId("p"),
          type: "thread.tags-updated",
          threadId: parent,
          occurredAt: NOW,
          payload: makeThread(parent, { tags: ["keep"] }),
        },
      ]);
      const afterParentRT = yield* h.threads.threadEligibility!(child, defaultScope());
      const listAfterParentRT = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(afterParentRT.ok, true);
      assert.equal(listAfterParentRT.ok, true);
      if (!afterParentRT.ok || !listAfterParentRT.ok) return;
      assert.isAbove(afterParentRT.view.rev, beforeParentRT.view.rev);
      assert.isAbove(listAfterParentRT.view.rev, listBeforeParentRT.view.rev);

      // R-U3 #24b: Round trip on inherited fork source retires dependent detail cursor
      yield* h.writeEvents([
        {
          id: nextEventId("s"),
          type: "thread.tags-updated",
          threadId: source,
          occurredAt: NOW,
          payload: makeThread(source, { tags: ["keep", "hidden-tag"] }),
        },
        {
          id: nextEventId("s"),
          type: "thread.tags-updated",
          threadId: source,
          occurredAt: NOW,
          payload: makeThread(source, { tags: ["keep"] }),
        },
      ]);
      const afterSourceRT = yield* h.threads.threadEligibility!(child, defaultScope());
      assert.equal(afterSourceRT.ok, true);
      if (!afterSourceRT.ok) return;
      assert.isAbove(afterSourceRT.view.rev, afterParentRT.view.rev);

      // R-U3 #24c: Round trip on project (delete & recreate) retires detail AND list cursors
      const listBeforeProjRT = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(listBeforeProjRT.ok, true);
      if (!listBeforeProjRT.ok) return;

      yield* h.deleteProject(PERSONAL_PROJECT);
      yield* h.createProject(PERSONAL_PROJECT, "/Users/test/personal-1");

      const afterProjRT = yield* h.threads.threadEligibility!(child, defaultScope());
      const listAfterProjRT = yield* h.threads.listEligibleThreads!(defaultScope());
      assert.equal(afterProjRT.ok, true);
      assert.equal(listAfterProjRT.ok, true);
      if (!afterProjRT.ok || !listAfterProjRT.ok) return;
      assert.isAbove(afterProjRT.view.rev, afterSourceRT.view.rev);
      assert.isAbove(listAfterProjRT.view.rev, listBeforeProjRT.view.rev);
    }),
);

it.effect(
  "R-U3 #26: list refresh returns fresh approval counts across running -> needs_you -> running -> idle even when view revision never changes, and retires later pages",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const tid = ThreadId.make("t-approval-flow");
      const rid = RunId.make("run-flow-1");
      const reqId = RuntimeRequestId.make("req-flow-1");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: tid,
          occurredAt: NOW,
          payload: makeThread(tid),
        },
        {
          id: nextEventId("r"),
          type: "run.created",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRun(tid, rid, 1, "running"),
        },
      ]);

      // Stage 1: running, no pending request
      const stage1 = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(stage1.ok, true);
      if (!stage1.ok) return;
      assert.deepEqual(stage1.value.counts, { needs_you: 0, running: 1, recent: 1 });
      assert.equal(stage1.value.threads[0]?.state, "running");

      // Simulate PhoneViewCache holding a scrolled later page from stage 1
      let clockMs = 1_000;
      const cache = new PhoneViewCache({ nowMs: () => clockMs });
      const baseKey = {
        account: "owner-1",
        phoneId: "phone-1",
        deviceServiceId: "mac-1",
        enrollmentEpoch: 1,
        grantGeneration: 1,
        view: stage1.view,
      };
      cache.applyListFirstPage({
        macId: "mac-1",
        group: "recent",
        key: baseKey,
        counts: stage1.value.counts,
        rows: stage1.value.threads,
        nextCursor: "page-2-cursor",
      });
      assert.isTrue(
        cache.appendListLaterPage({
          macId: "mac-1",
          group: "recent",
          key: baseKey,
          rows: [],
          nextCursor: null,
        }),
      );
      assert.equal(cache.getListView("mac-1", "recent")?.laterPages.length, 1);

      // Stage 2: command approval arrives (eligibility & view revision DO NOT change!)
      yield* h.writeEvents([
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(reqId, NodeId.make("node-flow-1"), {
            kind: "command",
            status: "pending",
          }),
        },
      ]);
      const stage2 = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(stage2.ok, true);
      if (!stage2.ok) return;
      assert.isTrue(
        phoneViewsEqual(stage1.view, stage2.view),
        "view stays unchanged across activity",
      );
      assert.deepEqual(stage2.value.counts, { needs_you: 1, running: 0, recent: 1 });
      assert.equal(stage2.value.threads[0]?.state, "needs_you");
      assert.equal(stage2.value.threads[0]?.pendingCount, 1);
      assert.equal(stage2.value.threads[0]?.pending?.id, reqId);

      // Refreshing first page retires all later pages!
      clockMs = 2_000;
      const refreshed2 = cache.applyListFirstPage({
        macId: "mac-1",
        group: "recent",
        key: { ...baseKey, view: stage2.view },
        counts: stage2.value.counts,
        rows: stage2.value.threads,
        nextCursor: null,
      });
      assert.equal(refreshed2.laterPages.length, 0);

      // Stage 3: approval resolved on Mac -> back to running
      yield* h.writeEvents([
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(reqId, NodeId.make("node-flow-1"), {
            kind: "command",
            status: "resolved",
            resolvedAt: NOW,
          }),
        },
      ]);
      const stage3 = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(stage3.ok, true);
      if (!stage3.ok) return;
      assert.deepEqual(stage3.value.counts, { needs_you: 0, running: 1, recent: 1 });
      assert.equal(stage3.value.threads[0]?.state, "running");

      // Stage 4: run finishes -> idle
      yield* h.writeEvents([
        {
          id: nextEventId("r"),
          type: "run.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRun(tid, rid, 1, "completed"),
        },
      ]);
      const stage4 = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(stage4.ok, true);
      if (!stage4.ok) return;
      assert.deepEqual(stage4.value.counts, { needs_you: 0, running: 0, recent: 1 });
      assert.equal(stage4.value.threads[0]?.state, "idle");
    }),
);

it.effect(
  "R-U3 #27: non-blocking async/recovered message-delivery questions never make a thread needs_you; oldest blocking request and pendingCount are exact",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const tid = ThreadId.make("t-blocking-expr");
      const asyncReq = RuntimeRequestId.make("req-async-msg");
      const liveReq1 = RuntimeRequestId.make("req-live-1");
      const liveReq2 = RuntimeRequestId.make("req-live-2");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: tid,
          occurredAt: NOW,
          payload: makeThread(tid),
        },
        // Asynchronous Codex question (responseCapability.type = "message") -> NOT blocking!
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(asyncReq, NodeId.make("n-async"), {
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: DateTime.makeUnsafe("2026-12-13T12:00:01.000Z"),
          }),
        },
      ]);

      const onlyAsync = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(onlyAsync.ok, true);
      if (!onlyAsync.ok) return;
      assert.equal(onlyAsync.value.threads[0]?.state, "idle");
      assert.equal(onlyAsync.value.threads[0]?.pending, null);
      assert.equal(onlyAsync.value.threads[0]?.pendingCount, 0);

      // Add two live blocking questions -> needs_you, oldest blocking is liveReq1, pendingCount = 2
      yield* h.writeEvents([
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(liveReq2, NodeId.make("n-live-2"), {
            kind: "user_input",
            status: "pending",
            createdAt: DateTime.makeUnsafe("2026-12-13T12:00:05.000Z"),
          }),
        },
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(liveReq1, NodeId.make("n-live-1"), {
            kind: "user_input",
            status: "pending",
            createdAt: DateTime.makeUnsafe("2026-12-13T12:00:03.000Z"),
          }),
        },
      ]);

      const withBlocking = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(withBlocking.ok, true);
      if (!withBlocking.ok) return;
      assert.equal(withBlocking.value.threads[0]?.state, "needs_you");
      assert.equal(withBlocking.value.threads[0]?.pending?.id, liveReq1);
      assert.equal(withBlocking.value.threads[0]?.pending?.kind, "question");
      assert.equal(withBlocking.value.threads[0]?.pendingCount, 2);

      // Recovery moves both live requests to message delivery -> back to idle, pendingCount = 0!
      yield* h.writeEvents([
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(liveReq1, NodeId.make("n-live-1"), {
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: DateTime.makeUnsafe("2026-12-13T12:00:03.000Z"),
          }),
        },
        {
          id: nextEventId("req"),
          type: "runtime-request.updated",
          threadId: tid,
          occurredAt: NOW,
          payload: makeRuntimeRequest(liveReq2, NodeId.make("n-live-2"), {
            kind: "user_input",
            status: "pending",
            responseCapability: { type: "message" },
            createdAt: DateTime.makeUnsafe("2026-12-13T12:00:05.000Z"),
          }),
        },
      ]);

      const afterRecovery = yield* h.threads.listPhoneThreadSummaries!(defaultScope());
      assert.equal(afterRecovery.ok, true);
      if (!afterRecovery.ok) return;
      assert.equal(afterRecovery.value.threads[0]?.state, "idle");
      assert.equal(afterRecovery.value.threads[0]?.pending, null);
      assert.equal(afterRecovery.value.threads[0]?.pendingCount, 0);
    }),
);

it.effect(
  "R-U3 #29: fork of an archived source passing E2-E7 is eligible (E8) while direct read of the archived source is refused (E1)",
  () =>
    Effect.gen(function* () {
      const h = yield* makeHarness();
      const archivedSource = ThreadId.make("t-archived-source");
      const liveFork = ThreadId.make("t-fork-of-archived");

      yield* h.writeEvents([
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: archivedSource,
          occurredAt: NOW,
          payload: makeThread(archivedSource),
        },
        {
          id: nextEventId("a"),
          type: "thread.archived",
          threadId: archivedSource,
          occurredAt: NOW,
          payload: makeThread(archivedSource, { archivedAt: NOW }),
        },
        {
          id: nextEventId("c"),
          type: "thread.created",
          threadId: liveFork,
          occurredAt: NOW,
          payload: makeThread(liveFork, {
            lineage: {
              rootThreadId: archivedSource,
              parentThreadId: archivedSource,
              relationshipToParent: "fork",
            },
            forkedFrom: { type: "run", threadId: archivedSource, runId: RunId.make("r-arch") },
          }),
        },
      ]);

      // Case 29a: Fork of archived source passes E8
      const forkElig = yield* h.threads.threadEligibility!(liveFork, defaultScope());
      assert.equal(forkElig.ok, true);

      // Case 29b: Direct read of archived source is refused by E1
      const counters = createReadCounterCollector();
      try {
        const directElig = yield* h.threads.threadEligibility!(archivedSource, defaultScope());
        assert.deepEqual(directElig, { ok: false, reason: "not-eligible" });
        const err = yield* h
          .provideStreamDeps(
            subscribeOrchestrationV2Thread({
              threadId: archivedSource,
              gate: {
                check: h.threads.threadEligibility!(archivedSource, defaultScope()).pipe(
                  Effect.orDie,
                ),
              },
            }),
          )
          .pipe(Effect.flip);
        assert.instanceOf(err, PhoneStreamGateError);
        assert.equal(err.code, "not_available");
        assert.equal(counters.counts().ensureTranscript, 0);
        assert.equal(counters.counts().turnItems, 0);
      } finally {
        counters.dispose();
      }
    }),
);

it("§6.4 & §10: 90-second per-view maximum age is enforced per view and never renewed by unrelated views or Macs", () => {
  let nowMs = 10_000;
  const cache = new PhoneViewCache({ nowMs: () => nowMs });
  const viewA: PhoneViewRevision = {
    epoch: "epoch-1",
    settings: 1,
    scope: 1,
    rev: 1,
    vis: "aaa",
  };
  const viewB: PhoneViewRevision = {
    epoch: "epoch-1",
    settings: 1,
    scope: 1,
    rev: 2,
    vis: "bbb",
  };
  const keyA = {
    account: "acct-1",
    phoneId: "phone-1",
    deviceServiceId: "mac-a",
    enrollmentEpoch: 1,
    grantGeneration: 1,
    view: viewA,
  };
  const keyB = {
    account: "acct-1",
    phoneId: "phone-1",
    deviceServiceId: "mac-b",
    enrollmentEpoch: 1,
    grantGeneration: 1,
    view: viewB,
  };

  cache.applyDetail({
    macId: "mac-a",
    threadId: "t-a",
    key: keyA,
    detail: { text: "A" },
    eventsCursor: "cur-a",
  });

  // At +60s, unrelated traffic on Mac B / thread B does NOT renew Mac A / thread A
  nowMs += 60_000;
  cache.applyDetail({
    macId: "mac-b",
    threadId: "t-b",
    key: keyB,
    detail: { text: "B" },
    eventsCursor: "cur-b",
  });
  assert.isNotNull(cache.getDetailView("mac-a", "t-a"));

  // At +90_001ms since A's own verification, A expires while B (30_001ms old) stays valid!
  nowMs += 30_001;
  assert.isNull(cache.getDetailView("mac-a", "t-a"));
  assert.isNotNull(cache.getDetailView("mac-b", "t-b"));

  // Empty events answer for B at its current view DOES renew B's 90s timer
  assert.isTrue(
    cache.renewDetailFromEvents({
      macId: "mac-b",
      threadId: "t-b",
      key: keyB,
      eventsCursor: "cur-b-2",
    }),
  );
  nowMs += PHONE_VIEW_MAX_AGE_MS - 1_000;
  assert.isNotNull(cache.getDetailView("mac-b", "t-b"));

  // Late response with mismatched view key is dropped
  assert.isFalse(
    cache.renewDetailFromEvents({
      macId: "mac-b",
      threadId: "t-b",
      key: { ...keyB, view: { ...viewB, rev: 99 } },
      eventsCursor: "cur-b-late",
    }),
  );

  // Past 90s from renewal, B expires too
  nowMs += 1_001;
  assert.isNull(cache.getDetailView("mac-b", "t-b"));

  // List later page never renews list verifiedAtMs
  cache.applyListFirstPage({
    macId: "mac-a",
    group: "recent",
    key: keyA,
    counts: { needs_you: 0, running: 0, recent: 1 },
    rows: [{ id: "t-a" }],
    nextCursor: "p2",
  });
  nowMs += 50_000;
  assert.isTrue(
    cache.appendListLaterPage({
      macId: "mac-a",
      group: "recent",
      key: keyA,
      rows: [{ id: "t-a2" }],
      nextCursor: null,
    }),
  );
  nowMs += 40_001; // 90_001ms since first page (even though later page was only 40_001ms ago!)
  assert.isNull(cache.getListView("mac-a", "recent"));
});
