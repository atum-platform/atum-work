import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { assert, it } from "@effect/vitest";
import {
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

import { layerProjectionStore } from "../atum/atumRuntimeLayer.ts";
import { wrapThreadSearchForAtum } from "../atum/threadSearchWrapper.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProjectionStore from "./ProjectionStore.ts";
import * as ProjectStore from "./ProjectStore.ts";
import * as ThreadSearch from "./ThreadSearch.ts";

const layerTest = Layer.mergeAll(
  wrapThreadSearchForAtum(ThreadSearch.layer),
  layerProjectionStore.pipe(Layer.provide(NodeCrypto.layerDigest)),
  ProjectStore.layer,
).pipe(Layer.provideMerge(SqlitePersistence.layerMemory));

const providerInstanceId = ProviderInstanceId.make("codex");
const at = (minute: number) => DateTime.makeUnsafe(Date.UTC(2026, 8, 27, 0, minute));

const createProject = (projectId: ProjectId) =>
  Effect.flatMap(ProjectStore.ProjectStoreV2, (projects) =>
    projects.apply({
      sequence: 0,
      eventId: EventId.make(`created:${projectId}`),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: DateTime.formatIso(at(0)),
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: projectId,
        workspaceRoot: `/work/${projectId}`,
        defaultModelSelection: null,
        scripts: [],
        createdAt: DateTime.formatIso(at(0)),
        updatedAt: DateTime.formatIso(at(0)),
      },
    }),
  );

const thread = (
  threadId: ThreadId,
  projectId: ProjectId,
  overrides: {
    readonly hidden?: boolean;
    readonly title?: string;
    readonly settledAt?: DateTime.Utc;
  } = {},
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`created:${threadId}`),
  type: "thread.created",
  threadId,
  providerInstanceId,
  occurredAt: at(0),
  payload: {
    createdBy: "user",
    creationSource: "web",
    id: threadId,
    projectId,
    title: overrides.title ?? threadId,
    ...(overrides.hidden === true ? { hidden: true } : {}),
    providerInstanceId,
    modelSelection: { instanceId: providerInstanceId, model: "gpt-5" },
    runtimeMode: "full-access",
    interactionMode: "default",
    branch: null,
    worktreePath: null,
    linkedPullRequest: null,
    branchPullRequest: null,
    activeProviderThreadId: null,
    lineage: { parentThreadId: null, relationshipToParent: null, rootThreadId: threadId },
    forkedFrom: null,
    createdAt: at(0),
    updatedAt: at(0),
    archivedAt: null,
    settledOverride: overrides.settledAt === undefined ? null : "settled",
    settledAt: overrides.settledAt ?? null,
    lastVisitedAt: null,
    deletedAt: null,
  },
});

const message = (
  threadId: ThreadId,
  key: string,
  role: "user" | "assistant",
  text: string,
): OrchestrationV2DomainEvent => ({
  id: EventId.make(`msg:${threadId}:${key}`),
  type: "message.updated",
  threadId,
  providerInstanceId,
  occurredAt: at(1),
  payload: {
    createdBy: role === "user" ? "user" : "agent",
    creationSource: role === "user" ? "web" : "provider",
    id: MessageId.make(`message:${threadId}:${key}`),
    threadId,
    runId: null,
    nodeId: null,
    role,
    text,
    attachments: [],
    streaming: false,
    createdAt: at(1),
    updatedAt: at(1),
  },
});

it.layer(layerTest)("ThreadSearch (Atum hidden threads)", (it) => {
  it.effect("excludes hidden relay threads from searchThreads and older settled lists", () =>
    Effect.gen(function* () {
      const projections = yield* ProjectionStore.ProjectionStoreV2;
      const search = yield* ThreadSearch.ThreadSearch;
      const project = ProjectId.make("project:atum-hidden");
      const visible = ThreadId.make("thread:atum-visible");
      const hidden = ThreadId.make("thread:atum-hidden-relay");
      const settledVisible = ThreadId.make("thread:atum-settled-visible");
      const settledHidden = ThreadId.make("thread:atum-settled-hidden");
      const old = at(10);
      const before = DateTime.formatIso(at(30));

      yield* createProject(project);
      yield* Effect.forEach(
        [
          thread(visible, project, { title: "ThreadSearchService visible" }),
          message(visible, "1", "user", "ThreadSearchService conversation"),
          thread(hidden, project, { title: "ThreadSearchService relay", hidden: true }),
          message(hidden, "1", "user", "ThreadSearchService conversation"),
          thread(settledVisible, project, { title: "Kestrel nest", settledAt: old }),
          thread(settledHidden, project, { title: "Kestrel nest", settledAt: old, hidden: true }),
        ],
        projections.apply,
        { discard: true },
      );

      assert.isFalse(
        (yield* search.searchThreads({ query: "ThreadSearchService" })).matches.some(
          (match) => match.threadId === hidden,
        ),
      );
      assert.sameMembers(
        [
          ...(yield* search.searchOlderSettled({
            query: "kestrel",
            before,
            messageThreadIds: [settledVisible, settledHidden],
          })),
        ],
        [settledVisible],
      );
      const older = yield* projections.listOlderSettledThreads({
        before: { settledAt: before },
        projectIds: [project],
        limit: 25,
      });
      assert.sameMembers([...older.threadIds], [settledVisible]);
    }),
  );
});
