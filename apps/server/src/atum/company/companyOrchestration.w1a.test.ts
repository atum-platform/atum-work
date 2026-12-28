/** W1a Orchestrator E2E tests: single project, stamps, start gate, queue bound, and personal invariance. */
// oxlint-disable effecttsgo/node-builtin-import -- Creates temporary workspace directories for company-mode containment tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import {
  CommandId,
  type CompanyWorkActor,
  EventId,
  type ManagedPolicyDocument,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RuntimeRequestId,
  ThreadId,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
} from "@t3tools/provider-acp/server/adapter";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { describe, expect, it } from "@effect/vitest";
import { vi } from "vite-plus/test";
import * as Cause from "effect/Cause";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import { CodexProviderCapabilities } from "../../orchestration-v2/Adapters/CodexAdapterSupport.ts";
import * as Orchestrator from "../../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../../orchestration-v2/ProjectionStore.ts";
import * as ProjectStore from "../../orchestration-v2/ProjectStore.ts";
import * as ProviderAdapterRegistry from "../../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderSessionManager from "../../orchestration-v2/ProviderSessionManager.ts";
import * as ProviderReplayHarness from "../../../testkit/ProviderReplayHarness.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import { wrapProjectStoreForCompanyMode } from "./companyProjectStoreWrapper.ts";
import {
  type CompanyModeActive,
  computeCompanyProfileDigest,
  layerActive as layerCompanyModeActive,
} from "./companyMode.ts";
import {
  CompanyStartGate,
  type CompanyStartGateDecision,
  type CompanyStartGateRequest,
} from "./companyStartGate.ts";

import { layerProjectionStore } from "../atumRuntimeLayer.ts";

// Use the production Work composition inside the upstream replay harness.
vi.mock("../../orchestration-v2/runtimeLayer.ts", () => import("../atumRuntimeLayer.ts"));

const VALID_COMPANY_PROFILE: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Acme Corp",
  limits: {
    maxRuntimeMode: "approval-required",
    webhookTasks: false,
    browserCookieImport: false,
    previewTunnel: false,
    providers: {
      allowedDrivers: [ProviderDriverKind.make("acpRegistry")],
    },
  },
};

const makeActor = (ref: string, ticket: string): CompanyWorkActor => ({
  ref,
  role: "member",
  authority: "reply",
  via: "desktop",
  ticket,
  stampedAt: "2026-12-14T00:00:00.000Z",
});

const makeProjectCreatedEvent = (
  sequence: number,
  projectId: ProjectId,
  title: string,
  workspaceRoot: string,
) => ({
  sequence,
  eventId: EventId.make(`evt:create:${sequence}:${projectId}`),
  aggregateKind: "project" as const,
  aggregateId: projectId,
  occurredAt: "2026-12-14T00:00:00.000Z",
  commandId: CommandId.make(`cmd:create:${sequence}:${projectId}`),
  causationEventId: null,
  correlationId: null,
  metadata: {},
  type: "project.created" as const,
  payload: {
    projectId,
    title,
    workspaceRoot,
    defaultModelSelection: null,
    defaultThreadEnvMode: null,
    scripts: [],
    trackedFolders: [],
    createdAt: "2026-12-14T00:00:00.000Z",
    updatedAt: "2026-12-14T00:00:00.000Z",
  },
});

const makeProjectRootUpdatedEvent = (
  sequence: number,
  projectId: ProjectId,
  workspaceRoot: string,
) => ({
  sequence,
  eventId: EventId.make(`evt:update-root:${sequence}:${projectId}`),
  aggregateKind: "project" as const,
  aggregateId: projectId,
  occurredAt: "2026-12-14T00:01:00.000Z",
  commandId: CommandId.make(`cmd:update-root:${sequence}:${projectId}`),
  causationEventId: null,
  correlationId: null,
  metadata: {},
  type: "project.meta-updated" as const,
  payload: {
    projectId,
    workspaceRoot,
    updatedAt: "2026-12-14T00:01:00.000Z",
  },
});

function makeCompanyActive(workspaceRoot: string, boundProjectId: ProjectId): CompanyModeActive {
  return {
    companyId: "comp_orch",
    designation: { id: "desig_orch", epoch: 5 },
    homeId: "home_orch",
    binding: { designation: "desig_orch", homeId: "home_orch" },
    boundProjectId,
    workspaceRoot,
    trustedLaunch: {
      instanceId: COMPANY_MANAGED_INSTANCE_ID,
      driver: COMPANY_MANAGED_DRIVER_KIND,
      commandPath: "/Applications/Atum.app/Contents/Resources/bin/hermes-acp",
      commandArgs: ["--company-managed"],
      environment: { PATH: "/usr/bin:/bin" },
    },
    profileDigest: computeCompanyProfileDigest(VALID_COMPANY_PROFILE),
    effectivePolicyDocument: VALID_COMPANY_PROFILE,
    connectorUrl: undefined,
    connectorToken: undefined,
  };
}

function makeFakeAdapter(instanceId: ProviderInstanceId, driver: ProviderDriverKind) {
  return {
    instanceId,
    driver,
    getCapabilities: () => Effect.succeed(CodexProviderCapabilities),
    planSelectionTransition: () => Effect.succeed({ type: "apply_on_next_turn" as const }),
    openSession: ({
      providerSessionId,
      runtimePolicy,
    }: Parameters<ProviderAdapter.ProviderAdapter["Service"]["openSession"]>[0]) =>
      Effect.succeed({
        instanceId,
        driver,
        providerSessionId,
        providerSession: {
          id: providerSessionId,
          driver,
          providerInstanceId: instanceId,
          status: "ready",
          cwd: runtimePolicy.cwd,
          model: "managed-default",
          capabilities: CodexProviderCapabilities,
          createdAt: DateTime.makeUnsafe("2026-12-14T00:00:00.000Z"),
          updatedAt: DateTime.makeUnsafe("2026-12-14T00:00:00.000Z"),
          lastError: null,
        },
        providerThreadId: ProviderThreadId.make(`pthread:${instanceId}`),
        events: Stream.never,
        startTurn: () =>
          Effect.succeed({
            providerTurnId: ProviderTurnId.make("pturn:1"),
            providerThreadId: ProviderThreadId.make(`pthread:${instanceId}`),
          }),
        interruptTurn: () => Effect.void,
        respondToRequest: () => Effect.void,
        close: () => Effect.void,
      } as never),
  } as unknown as ProviderAdapter.ProviderAdapter["Service"];
}

function buildHarnessLayer(options: {
  readonly companyActive?: CompanyModeActive;
  readonly startGateDecision?: (request: CompanyStartGateRequest) => CompanyStartGateDecision;
  readonly omitStartGate?: boolean;
}) {
  const layerDatabase = SqlitePersistence.layerMemory;
  const adapters = [
    makeFakeAdapter(
      ProviderInstanceId.make("atum-managed"),
      ProviderDriverKind.make("acpRegistry"),
    ),
    makeFakeAdapter(ProviderInstanceId.make("codex"), ProviderDriverKind.make("codex")),
  ];

  const projectStoreLayer =
    options.companyActive === undefined
      ? ProjectStore.layer.pipe(Layer.provide(layerDatabase))
      : wrapProjectStoreForCompanyMode(ProjectStore.layer).pipe(
          Layer.provide(layerCompanyModeActive(options.companyActive)),
          Layer.provide(layerDatabase),
        );

  const base = Layer.mergeAll(
    layerDatabase,
    projectStoreLayer,
    ProviderReplayHarness.layerWithRegistry(
      {
        name: "w1a-orch",
        ...(options.companyActive === undefined
          ? {}
          : { runtimePolicyOverride: { cwd: options.companyActive.workspaceRoot } }),
      },
      ProviderAdapterRegistry.layerFromAdapters(adapters),
      {
        databaseLayer: layerDatabase,
        runEffectWorker: false,
        ...(options.companyActive === undefined ? {} : { managedPolicy: VALID_COMPANY_PROFILE }),
      },
    ),
    layerProjectionStore.pipe(Layer.provide(NodeCrypto.layerDigest), Layer.provide(layerDatabase)),
  );

  if (options.companyActive === undefined) {
    return base;
  }

  const companyLayer = layerCompanyModeActive(options.companyActive);
  if (options.omitStartGate) {
    return base.pipe(Layer.provide(companyLayer));
  }

  const gateLayer = Layer.succeed(
    CompanyStartGate,
    CompanyStartGate.of({
      authorizeRunStart: (request) =>
        Effect.sync(() =>
          options.startGateDecision
            ? options.startGateDecision(request)
            : { allowed: true, reservationId: `res:${request.runId}` },
        ),
    }),
  );

  return base.pipe(Layer.provide(Layer.mergeAll(companyLayer, gateLayer)));
}

describe("W1a Deliverables 4, 5, 6 — Orchestrator company mode end-to-end", () => {
  it.live(
    "enforces single-project, root containment, import/move/fork guards and writes server-side companyBinding stamps",
    () =>
      Effect.gen(function* () {
        const tmpBase = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-orch-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const companyRoot = NodePath.join(tmpBase, "company-root");
        const insideRepo = NodePath.join(companyRoot, "repo");
        const outsideRepo = NodePath.join(tmpBase, "outside-repo");
        NodeFS.mkdirSync(insideRepo, { recursive: true });
        NodeFS.mkdirSync(outsideRepo, { recursive: true });

        const boundProjectId = ProjectId.make("project:company-bound");
        const secondProjectId = ProjectId.make("project:second");
        const active = makeCompanyActive(companyRoot, boundProjectId);
        const modelSelection = {
          instanceId: ProviderInstanceId.make("atum-managed"),
          model: "managed-default",
        };

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const projectStore = yield* ProjectStore.ProjectStoreV2;

          yield* projectStore.apply(
            makeProjectCreatedEvent(1, boundProjectId, "Company Repo", insideRepo),
          );

          const secondProjExit = yield* Effect.exit(
            projectStore.apply(makeProjectCreatedEvent(2, secondProjectId, "Other", insideRepo)),
          );
          expect(Exit.isFailure(secondProjExit)).toBe(true);

          const rootUpdateExit = yield* Effect.exit(
            projectStore.apply(makeProjectRootUpdatedEvent(3, boundProjectId, outsideRepo)),
          );
          expect(Exit.isFailure(rootUpdateExit)).toBe(true);

          const threadId = ThreadId.make("thread:company-1");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:create-company-thread"),
            threadId,
            projectId: boundProjectId,
            title: "Company Thread",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          const shell = yield* projections.getThreadShell(threadId);
          expect(shell?.companyBinding).toEqual({
            designation: "desig_orch",
            homeId: "home_orch",
          });

          const wrongProjectThread = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("cmd:wrong-proj"),
              threadId: ThreadId.make("thread:wrong-proj"),
              projectId: secondProjectId,
              title: "Wrong",
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
            }),
          );
          expect(Exit.isFailure(wrongProjectThread)).toBe(true);

          const outsideWorktreeThread = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("cmd:outside-wt"),
              threadId: ThreadId.make("thread:outside-wt"),
              projectId: boundProjectId,
              title: "Outside WT",
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "default",
              branch: null,
              worktreePath: outsideRepo,
              createdBy: "user",
              creationSource: "web",
            }),
          );
          expect(Exit.isFailure(outsideWorktreeThread)).toBe(true);

          const importExit = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.create",
              commandId: CommandId.make("cmd:import-native"),
              threadId: ThreadId.make("thread:import-native"),
              projectId: boundProjectId,
              title: "Imported",
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              createdBy: "user",
              creationSource: "web",
              importedNativeThread: {
                providerThreadId: ProviderThreadId.make("native:1"),
                source: "import",
                messages: [],
              },
            } as never),
          );
          expect(Exit.isFailure(importExit)).toBe(true);

          const moveProjectExit = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.workspace.move",
              commandId: CommandId.make("cmd:move-proj"),
              threadId,
              expectedProjectId: boundProjectId,
              expectedWorktreePath: null,
              projectId: secondProjectId,
              worktreePath: insideRepo,
            }),
          );
          expect(Exit.isFailure(moveProjectExit)).toBe(true);

          const moveOutsideExit = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.workspace.move",
              commandId: CommandId.make("cmd:move-outside"),
              threadId,
              expectedProjectId: boundProjectId,
              expectedWorktreePath: null,
              projectId: boundProjectId,
              worktreePath: outsideRepo,
            }),
          );
          expect(Exit.isFailure(moveOutsideExit)).toBe(true);

          const forkId = ThreadId.make("thread:company-fork");
          yield* orchestrator.dispatch({
            type: "thread.fork",
            commandId: CommandId.make("cmd:fork-ok"),
            sourceThreadId: threadId,
            targetThreadId: forkId,
            title: "Forked Company Thread",
            sourcePoint: { type: "latest_stable" },
            sideChat: true,
            createdBy: "user",
            creationSource: "web",
          });
          const forkShell = yield* projections.getThreadShell(forkId);
          expect(forkShell?.companyBinding).toEqual({
            designation: "desig_orch",
            homeId: "home_orch",
          });

          const foreignThreadId = ThreadId.make("thread:foreign");
          const now = DateTime.makeUnsafe("2026-12-14T00:00:00.000Z");
          yield* projections.apply({
            id: EventId.make("evt:foreign-thread-created"),
            threadId: foreignThreadId,
            occurredAt: now,
            type: "thread.created",
            payload: {
              id: foreignThreadId,
              projectId: boundProjectId,
              title: "Foreign",
              providerInstanceId: modelSelection.instanceId,
              modelSelection,
              runtimeMode: "approval-required",
              interactionMode: "default",
              branch: null,
              worktreePath: null,
              activeProviderThreadId: null,
              lineage: {
                parentThreadId: null,
                relationshipToParent: null,
                rootThreadId: foreignThreadId,
              },
              forkedFrom: null,
              createdBy: "user",
              creationSource: "web",
              createdAt: now,
              updatedAt: now,
              archivedAt: null,
              settledOverride: null,
              settledAt: null,
              lastVisitedAt: null,
              deletedAt: null,
              companyBinding: { designation: "desig_other", homeId: "home_other" },
            },
          });
          const foreignForkExit = yield* Effect.exit(
            orchestrator.dispatch({
              type: "thread.fork",
              commandId: CommandId.make("cmd:fork-foreign"),
              sourceThreadId: foreignThreadId,
              targetThreadId: ThreadId.make("thread:fork-foreign-child"),
              title: "Blocked Fork",
              sourcePoint: { type: "latest_stable" },
              sideChat: true,
              createdBy: "user",
              creationSource: "web",
            }),
          );
          expect(Exit.isFailure(foreignForkExit)).toBe(true);
        }).pipe(Effect.provide(buildHarnessLayer({ companyActive: active })));
      }).pipe(Effect.scoped),
  );

  it.live(
    "enforces fail-closed start gate, queue bounds (8/thread, 3/actor), pre-start withdrawal + queue advance, and stamps companyActor/companyResolver",
    () =>
      Effect.gen(function* () {
        const tmpBase = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-gate-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const companyRoot = NodePath.join(tmpBase, "company-root");
        NodeFS.mkdirSync(companyRoot, { recursive: true });
        const boundProjectId = ProjectId.make("project:company-bound");
        const active = makeCompanyActive(companyRoot, boundProjectId);
        const modelSelection = {
          instanceId: ProviderInstanceId.make("atum-managed"),
          model: "managed-default",
        };

        const gateCalls: Array<CompanyStartGateRequest> = [];
        let gatePolicy: (req: CompanyStartGateRequest) => CompanyStartGateDecision = (req) => ({
          allowed: true,
          reservationId: `res:${req.runId}`,
        });

        const layer = buildHarnessLayer({
          companyActive: active,
          startGateDecision: (req) => {
            gateCalls.push(req);
            return gatePolicy(req);
          },
        });

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const projectStore = yield* ProjectStore.ProjectStoreV2;

          yield* projectStore.apply(
            makeProjectCreatedEvent(1, boundProjectId, "Company Repo", companyRoot),
          );

          const threadId = ThreadId.make("thread:queue-1");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:t1"),
            threadId,
            projectId: boundProjectId,
            title: "Queue Thread",
            modelSelection,
            runtimeMode: "approval-required",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          gatePolicy = () => ({
            allowed: false,
            reason: "authority_denied",
            detail: "grant expired",
          });
          const deniedImmediate = yield* Effect.exit(
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make("cmd:denied-immediate"),
              threadId,
              messageId: MessageId.make("msg:denied"),
              text: "blocked immediate",
              attachments: [],
              dispatchMode: { type: "start_immediately" },
              companyActor: makeActor("member_a", "tkt_denied"),
            }),
          );
          expect(Exit.isFailure(deniedImmediate)).toBe(true);
          expect(gateCalls.length).toBe(1);
          expect(gateCalls[0]?.designationEpoch).toBe(5);
          const afterDenied = yield* projections.getThreadProjection(threadId);
          expect(afterDenied?.runs.length).toBe(0);

          gatePolicy = (req) => ({ allowed: true, reservationId: `res:${req.runId}` });
          const actorA = makeActor("member_a", "tkt_a1");
          const actorB = makeActor("member_b", "tkt_b1");
          const actorC = makeActor("member_c", "tkt_c1");

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cmd:run-1"),
            threadId,
            messageId: MessageId.make("msg:1"),
            text: "first active run",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
            companyActor: actorA,
          });

          const projAfterRun1 = yield* projections.getThreadProjection(threadId);
          expect(projAfterRun1?.runs.length).toBe(1);
          const activeRun = projAfterRun1!.runs[0]!;
          expect(activeRun.companyBinding).toEqual(active.binding);
          expect(activeRun.companyDesignationEpoch).toBe(5);
          expect(activeRun.companyActor).toEqual(actorA);
          const msg1 = projAfterRun1!.messages.find((m) => m.id === MessageId.make("msg:1"));
          expect(msg1?.companyActor).toEqual(actorA);

          const sessions = yield* ProviderSessionManager.ProviderSessionManagerV2;
          const providerThread = projAfterRun1.providerThreads.find(
            (row) => row.id === activeRun.providerThreadId,
          )!;
          yield* sessions.open({
            threadId,
            providerSessionId: providerThread.providerSessionId!,
            modelSelection,
            runtimePolicy: {
              cwd: companyRoot,
              runtimeMode: "approval-required",
              interactionMode: "default",
            },
          });
          const startedAt = yield* DateTime.now;
          yield* projections.apply({
            id: EventId.make("evt:running"),
            threadId,
            occurredAt: startedAt,
            type: "run.updated",
            payload: { ...activeRun, status: "running", startedAt },
          });
          yield* projections.apply({
            id: EventId.make("evt:turn"),
            threadId,
            occurredAt: startedAt,
            type: "provider-turn.updated",
            payload: {
              id: ProviderTurnId.make("turn:restart"),
              providerThreadId: providerThread.id,
              nodeId: activeRun.rootNodeId!,
              runAttemptId: activeRun.activeAttemptId!,
              nativeTurnRef: {
                driver: providerThread.driver,
                nativeId: "turn:restart",
                strength: "strong",
              },
              ordinal: 1,
              status: "running",
              startedAt,
              completedAt: null,
            },
          });
          gatePolicy = () => ({ allowed: false, reason: "authority_denied" });
          const beforeRestart = gateCalls.length;
          const restart = yield* Effect.exit(
            orchestrator.dispatch({
              type: "message.dispatch",
              commandId: CommandId.make("cmd:restart"),
              threadId,
              messageId: MessageId.make("msg:restart"),
              text: "restart",
              attachments: [],
              dispatchMode: { type: "restart_active", targetRunId: activeRun.id },
              createdBy: "user",
              creationSource: "web",
            }),
          );
          expect(Exit.isFailure(restart)).toBe(true);
          expect(gateCalls.slice(beforeRestart)).toEqual([gateCalls[beforeRestart - 1]]);
          expect((yield* projections.getThreadProjection(threadId)).attempts).toHaveLength(1);
          gatePolicy = (req) => ({ allowed: true, reservationId: `res:${req.runId}` });

          const queueMsg = (id: string, actor: CompanyWorkActor) =>
            orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`cmd:q:${id}`),
              threadId,
              messageId: MessageId.make(`msg:q:${id}`),
              text: `queued ${id}`,
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
              companyActor: actor,
            });

          yield* queueMsg("a1", makeActor("member_a", "tkt_qa1"));
          yield* queueMsg("a2", makeActor("member_a", "tkt_qa2"));
          const actorRace = yield* Effect.forEach(
            ["a3", "a4"],
            (id) => Effect.exit(queueMsg(id, makeActor("member_a", `tkt_q${id}`))),
            { concurrency: 2 },
          );
          expect(actorRace.filter(Exit.isSuccess)).toHaveLength(1);
          const fourthActorA = actorRace.find(Exit.isFailure)!;
          expect(Exit.isFailure(fourthActorA)).toBe(true);
          if (Exit.isFailure(fourthActorA)) {
            const err = Cause.findErrorOption(fourthActorA.cause);
            expect(err._tag).toBe("Some");
            if (err._tag === "Some") {
              const cause = (
                err.value as {
                  readonly cause?: {
                    readonly code?: string;
                    readonly status?: number;
                    readonly scope?: string;
                  };
                }
              ).cause;
              expect(cause?.code).toBe("queue_full");
              expect(cause?.status).toBe(429);
              expect(cause?.scope).toBe("actor");
            }
          }

          yield* queueMsg("b1", actorB);
          yield* queueMsg("b2", actorB);
          yield* queueMsg("b3", actorB);
          yield* queueMsg("c1", actorC);
          const threadRace = yield* Effect.forEach(
            ["c2", "c3"],
            (id) => Effect.exit(queueMsg(id, actorC)),
            { concurrency: 2 },
          );
          expect(threadRace.filter(Exit.isSuccess)).toHaveLength(1);
          const ninthThreadRun = threadRace.find(Exit.isFailure)!;
          expect(Exit.isFailure(ninthThreadRun)).toBe(true);
          if (Exit.isFailure(ninthThreadRun)) {
            const err = Cause.findErrorOption(ninthThreadRun.cause);
            expect(err._tag).toBe("Some");
            if (err._tag === "Some") {
              const cause = (
                err.value as {
                  readonly cause?: {
                    readonly code?: string;
                    readonly status?: number;
                    readonly scope?: string;
                  };
                }
              ).cause;
              expect(cause?.code).toBe("queue_full");
              expect(cause?.status).toBe(429);
              expect(cause?.scope).toBe("thread");
            }
          }

          const projBeforeAdvance = yield* projections.getThreadProjection(threadId);
          const queuedBefore = projBeforeAdvance!.runs.filter((r) => r.status === "queued");
          expect(queuedBefore.length).toBe(8);
          const firstQueuedRun = queuedBefore[0]!;
          const secondQueuedRun = queuedBefore[1]!;

          expect(firstQueuedRun.companyBinding).toEqual(active.binding);
          expect(firstQueuedRun.companyDesignationEpoch).toBe(5);
          expect(firstQueuedRun.companyActor).toEqual(makeActor("member_a", "tkt_qa1"));

          const completeTime = DateTime.makeUnsafe("2026-12-14T00:05:00.000Z");
          yield* projections.apply({
            id: EventId.make("evt:complete-active-run"),
            threadId,
            occurredAt: completeTime,
            type: "run.updated",
            payload: {
              ...activeRun,
              status: "completed",
              completedAt: completeTime,
            },
          });

          // A restored thread above the current ceiling waits without reserving a run.
          yield* projections.apply({
            id: EventId.make("evt:old-runtime-mode"),
            threadId,
            occurredAt: completeTime,
            type: "thread.runtime-mode-updated",
            payload: { ...projBeforeAdvance!.thread, runtimeMode: "full-access" },
          });
          const beforeHold = gateCalls.length;
          yield* orchestrator.dispatch({
            type: "queue.resume",
            commandId: CommandId.make("cmd:hold-queue"),
            threadId,
          });
          expect(gateCalls).toHaveLength(beforeHold);
          expect(
            (yield* projections.getThreadProjection(threadId)).runs.filter(
              (run) => run.status === "queued",
            ),
          ).toHaveLength(8);

          gatePolicy = (req) => {
            if (req.runId === firstQueuedRun.id) {
              return { allowed: false, reason: "stale_epoch", detail: "designation epoch rotated" };
            }
            return { allowed: true, reservationId: `res:${req.runId}` };
          };

          yield* orchestrator.dispatch({
            type: "thread.runtime-mode.set",
            runtimeMode: "approval-required",
            commandId: CommandId.make("cmd:drain-queue"),
            threadId,
          });

          const projAfterAdvance = yield* projections.getThreadProjection(threadId);
          const withdrawnRun = projAfterAdvance!.runs.find((r) => r.id === firstQueuedRun.id);
          expect(withdrawnRun?.status).toBe("cancelled");
          expect(withdrawnRun?.companyWithdrawn?.reason).toBe("stale_epoch");

          const withdrawnNotice = projAfterAdvance!.turnItems.find(
            (item) =>
              item.runId === firstQueuedRun.id &&
              item.type === "system_notice" &&
              item.status === "cancelled" &&
              item.companyWithdrawn?.reason === "stale_epoch",
          );
          expect(withdrawnNotice).toBeDefined();

          const startedSecond = projAfterAdvance!.runs.find((r) => r.id === secondQueuedRun.id);
          expect(startedSecond?.status).toBe("starting");

          const reqId = RuntimeRequestId.make("req:company-1");
          const sessionId = ProviderSessionId.make("session:atum-managed");
          const now = DateTime.makeUnsafe("2026-12-14T00:06:00.000Z");
          yield* projections.apply({
            id: EventId.make("evt:company-session-attach"),
            threadId,
            occurredAt: now,
            type: "provider-session.attached",
            payload: {
              id: sessionId,
              driver: ProviderDriverKind.make("acpRegistry"),
              providerInstanceId: modelSelection.instanceId,
              status: "waiting",
              cwd: companyRoot,
              model: modelSelection.model,
              capabilities: CodexProviderCapabilities,
              extensionStatuses: [],
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          });
          yield* projections.apply({
            id: EventId.make("evt:company-req-open"),
            threadId,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: reqId,
              nodeId: NodeId.make(`node:${secondQueuedRun.id}`),
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: sessionId },
              createdAt: now,
              resolvedAt: null,
            },
          });

          yield* orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make("cmd:resolve-winner"),
            threadId,
            requestId: reqId,
            decision: "accept",
            companyResolver: { ticket: "tkt_resolver_win" },
          });

          const projAfterResolve = yield* projections.getThreadProjection(threadId);
          const resolvedReq = projAfterResolve!.runtimeRequests.find((r) => r.id === reqId);
          expect(resolvedReq?.status).toBe("resolved");
          expect(resolvedReq?.companyResolver).toEqual({ ticket: "tkt_resolver_win" });

          const loserExit = yield* Effect.exit(
            orchestrator.dispatch({
              type: "runtime-request.respond",
              commandId: CommandId.make("cmd:resolve-loser"),
              threadId,
              requestId: reqId,
              decision: "decline",
              companyResolver: { via: "host_local" },
            }),
          );
          expect(Exit.isFailure(loserExit)).toBe(true);
          const projAfterLoser = yield* projections.getThreadProjection(threadId);
          expect(
            projAfterLoser!.runtimeRequests.find((r) => r.id === reqId)?.companyResolver,
          ).toEqual({ ticket: "tkt_resolver_win" });
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped),
  );

  it.live("withdraws a refused prepared release and leaves no active preparation", () =>
    Effect.gen(function* () {
      const root = yield* Effect.acquireRelease(
        Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-release-"))),
        (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const projectId = ProjectId.make("project:release");
      const threadId = ThreadId.make("thread:release");
      let refuse = false;
      const layer = buildHarnessLayer({
        companyActive: makeCompanyActive(root, projectId),
        startGateDecision: (req) =>
          refuse
            ? { allowed: false, reason: "authority_denied" }
            : { allowed: true, reservationId: `res:${req.runId}` },
      });
      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        yield* projects.apply(makeProjectCreatedEvent(1, projectId, "Company", root));
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:release-create"),
          threadId,
          projectId,
          title: "Prepared",
          modelSelection: {
            instanceId: ProviderInstanceId.make("atum-managed"),
            model: "managed-default",
          },
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });
        yield* orchestrator.dispatch({
          type: "message.dispatch",
          commandId: CommandId.make("cmd:prepare"),
          threadId,
          messageId: MessageId.make("msg:prepare"),
          text: "Prepare workspace",
          attachments: [],
          dispatchMode: { type: "defer_start" },
          createdBy: "user",
          creationSource: "web",
        });
        const runId = (yield* projections.getThreadProjection(threadId)).runs[0]!.id;
        refuse = true;
        yield* orchestrator.dispatch({
          type: "prepared-run.release",
          commandId: CommandId.make("cmd:release"),
          threadId,
          runId,
        });
        const after = yield* projections.getThreadProjection(threadId);
        expect(after.runs[0]?.status).toBe("cancelled");
        expect(after.runs[0]?.companyWithdrawn?.reason).toBe("authority_denied");
        expect(after.turnItems.find((item) => item.type === "system_notice")?.status).toBe(
          "cancelled",
        );
        expect(after.turnItems.find((item) => item.type === "command_execution")?.status).toBe(
          "completed",
        );
        expect(after.nodes[0]?.status).toBe("cancelled");
        expect(after.attempts[0]?.status).toBe("cancelled");
      }).pipe(Effect.provide(layer));
    }).pipe(Effect.scoped),
  );

  it.live("fails closed if CompanyStartGate service is absent in company mode", () =>
    Effect.gen(function* () {
      const tmpBase = yield* Effect.acquireRelease(
        Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-nogate-"))),
        (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
      );
      const boundProjectId = ProjectId.make("project:company-bound");
      const active = makeCompanyActive(tmpBase, boundProjectId);
      const modelSelection = {
        instanceId: ProviderInstanceId.make("atum-managed"),
        model: "managed-default",
      };

      yield* Effect.gen(function* () {
        const orchestrator = yield* Orchestrator.OrchestratorV2;
        const projectStore = yield* ProjectStore.ProjectStoreV2;

        yield* projectStore.apply(
          makeProjectCreatedEvent(1, boundProjectId, "Company Repo", tmpBase),
        );

        const threadId = ThreadId.make("thread:nogate");
        yield* orchestrator.dispatch({
          type: "thread.create",
          commandId: CommandId.make("cmd:nogate-create"),
          threadId,
          projectId: boundProjectId,
          title: "NoGate",
          modelSelection,
          runtimeMode: "approval-required",
          interactionMode: "default",
          branch: null,
          worktreePath: null,
          createdBy: "user",
          creationSource: "web",
        });

        const startExit = yield* Effect.exit(
          orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cmd:nogate-msg"),
            threadId,
            messageId: MessageId.make("msg:nogate"),
            text: "must fail closed",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          }),
        );
        expect(Exit.isFailure(startExit)).toBe(true);
      }).pipe(Effect.provide(buildHarnessLayer({ companyActive: active, omitStartGate: true })));
    }).pipe(Effect.scoped),
  );
});

describe("W1a Deliverable 7 — Zero regression outside company mode (Personal Work invariance)", () => {
  it.live(
    "writes NO company stamps and allows multi-project, root update, cross-project move, and >8 queued runs when company mode is absent",
    () =>
      Effect.gen(function* () {
        const tmpBase = yield* Effect.acquireRelease(
          Effect.sync(() => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "w1a-personal-"))),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );
        const repo1 = NodePath.join(tmpBase, "repo1");
        const repo2 = NodePath.join(tmpBase, "repo2");
        NodeFS.mkdirSync(repo1, { recursive: true });
        NodeFS.mkdirSync(repo2, { recursive: true });

        const project1 = ProjectId.make("project:personal-1");
        const project2 = ProjectId.make("project:personal-2");
        const modelSelection = {
          instanceId: ProviderInstanceId.make("codex"),
          model: "gpt-5.1-codex",
        };

        yield* Effect.gen(function* () {
          const orchestrator = yield* Orchestrator.OrchestratorV2;
          const projections = yield* ProjectionStore.ProjectionStoreV2;
          const projectStore = yield* ProjectStore.ProjectStoreV2;

          yield* projectStore.apply(makeProjectCreatedEvent(1, project1, "Personal 1", repo1));
          yield* projectStore.apply(makeProjectCreatedEvent(2, project2, "Personal 2", repo2));
          yield* projectStore.apply(makeProjectRootUpdatedEvent(3, project2, repo1));

          const threadId = ThreadId.make("thread:personal-1");
          yield* orchestrator.dispatch({
            type: "thread.create",
            commandId: CommandId.make("cmd:p-create"),
            threadId,
            projectId: project1,
            title: "Personal Thread",
            modelSelection,
            runtimeMode: "full-access",
            interactionMode: "default",
            branch: null,
            worktreePath: null,
            createdBy: "user",
            creationSource: "web",
          });

          yield* orchestrator.dispatch({
            type: "thread.workspace.move",
            commandId: CommandId.make("cmd:p-move"),
            threadId,
            expectedProjectId: project1,
            expectedWorktreePath: null,
            projectId: project2,
            worktreePath: repo2,
          });

          yield* orchestrator.dispatch({
            type: "message.dispatch",
            createdBy: "user",
            creationSource: "web",
            commandId: CommandId.make("cmd:p-active"),
            threadId,
            messageId: MessageId.make("msg:p-active"),
            text: "active personal run",
            attachments: [],
            dispatchMode: { type: "start_immediately" },
          });

          for (let i = 1; i <= 10; i++) {
            yield* orchestrator.dispatch({
              type: "message.dispatch",
              createdBy: "user",
              creationSource: "web",
              commandId: CommandId.make(`cmd:p-q-${i}`),
              threadId,
              messageId: MessageId.make(`msg:p-q-${i}`),
              text: `personal queued ${i}`,
              attachments: [],
              dispatchMode: { type: "queue_after_active" },
            });
          }

          const reqId = RuntimeRequestId.make("req:personal-1");
          const pSessionId = ProviderSessionId.make("session:codex");
          const now = DateTime.makeUnsafe("2026-12-14T00:02:00.000Z");
          yield* projections.apply({
            id: EventId.make("evt:personal-session-attach"),
            threadId,
            occurredAt: now,
            type: "provider-session.attached",
            payload: {
              id: pSessionId,
              driver: ProviderDriverKind.make("codex"),
              providerInstanceId: modelSelection.instanceId,
              status: "waiting",
              cwd: repo2,
              model: modelSelection.model,
              capabilities: CodexProviderCapabilities,
              extensionStatuses: [],
              createdAt: now,
              updatedAt: now,
              lastError: null,
            },
          });
          yield* projections.apply({
            id: EventId.make("evt:personal-req-open"),
            threadId,
            occurredAt: now,
            type: "runtime-request.updated",
            payload: {
              id: reqId,
              nodeId: NodeId.make("node:p-1"),
              providerTurnId: null,
              nativeRequestRef: null,
              kind: "command",
              status: "pending",
              responseCapability: { type: "live", providerSessionId: pSessionId },
              createdAt: now,
              resolvedAt: null,
            },
          });
          yield* orchestrator.dispatch({
            type: "runtime-request.respond",
            commandId: CommandId.make("cmd:p-resolve"),
            threadId,
            requestId: reqId,
            decision: "accept",
          });

          const proj = yield* projections.getThreadProjection(threadId);
          expect(proj?.thread.companyBinding).toBeUndefined();
          expect(proj?.runs.length).toBe(11);
          for (const run of proj!.runs) {
            expect(run.companyBinding).toBeUndefined();
            expect(run.companyDesignationEpoch).toBeUndefined();
            expect(run.companyActor).toBeUndefined();
            expect(run.companyWithdrawn).toBeUndefined();
          }
          for (const msg of proj!.messages) {
            expect(msg.companyActor).toBeUndefined();
          }
          const resolved = proj!.runtimeRequests.find((r) => r.id === reqId);
          expect(resolved?.status).toBe("resolved");
          expect(resolved?.companyResolver).toBeUndefined();
        }).pipe(Effect.provide(buildHarnessLayer({})));
      }).pipe(Effect.scoped),
  );
});
