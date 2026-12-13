// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off globalTimers:off processEnvInEffect:off -- Real loopback HTTP, Ed25519/P-256 keys, stub connector timer, env flag gate, and on-disk SQLite reopen tests.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  EventId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type ApplicationProjectEvent,
  type ManagedPolicyDocument,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2DomainEvent,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts";
import { AgentScope } from "@t3tools/shared/AgentScope";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer } from "effect/http";

import * as EnvironmentKeys from "../../cloud/environmentKeys.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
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
import * as OrchestrationCommandReceipts from "../../persistence/OrchestrationCommandReceipts.ts";
import * as OrchestrationEventStore from "../../persistence/OrchestrationEventStore.ts";
import * as SqlitePersistence from "../../persistence/Sqlite.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import * as ManagedProjectFolders from "../../project/ManagedProjectFolders.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { ThreadWorktreeRestore } from "../../workspace/restoreMissingWorktree.ts";
import {
  attachPhoneApprovalEvidence,
  attachPhoneQuestionSupport,
  buildClaudeBashCommandEvidence,
  buildCodexModernCommandEvidence,
} from "./approvalEvidence.ts";
import { makeDesktopConnectorClient } from "./connectorClient.ts";
import * as PhoneDoorHttp from "./http.ts";
import {
  makePhoneOwnerSessionRegistry,
  PhoneOwnerSessionRegistry,
} from "./ownerSessionRegistry.ts";
import { makePhoneDoorService } from "./phoneDoorService.ts";
import * as PhoneDoorStore from "./phoneStore.ts";
import {
  sha256Hex,
  WORK_PHONE_CONTRACT_HEADER,
  WORK_PHONE_DOOR_PREFIX,
  workPhoneSignedBytes,
  type WorkPhonePurpose,
} from "./protocol.ts";
import { makeVisibilityAuthorityTracker } from "./visibilityAuthority.ts";

const OWNER_ID = "00000000-0000-4000-8000-000000000001";
const MAC_ID = "00000000-0000-4000-8000-000000000002";
const ENV_ID = "00000000-0000-4000-8000-000000000003";
const PHONE_ID = "00000000-0000-4000-8000-000000000004";
const CONNECTOR_TOKEN = "connector_secret_bearer_token_43chars_12345";
const PROVIDER_ID = ProviderInstanceId.make("codex");
const PERSONAL_PROJECT = ProjectId.make("project:personal-1");
const FOREIGN_PROJECT = ProjectId.make("project:company-foreign");
const NOW = DateTime.makeUnsafe("2026-12-13T12:00:00.000Z");

let seqCounter = 0;
const nextEventId = (prefix: string) => EventId.make(`${prefix}:${++seqCounter}`);

function makeP256KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  return {
    spkiB64u: publicKey.export({ type: "spki", format: "der" }).toString("base64url"),
    sign: (bytes: Uint8Array) =>
      NodeCrypto.sign("sha256", bytes, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString(
        "base64url",
      ),
  };
}

function makeAssertionJwt(input: {
  readonly jti: string;
  readonly purpose: WorkPhonePurpose;
  readonly nowSec: number;
  readonly exp?: number;
}): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "EdDSA", typ: "atum-work-phone+jwt", kid: "k1" }),
  ).toString("base64url");
  const payload = Buffer.from(
    JSON.stringify({
      iss: "https://platform.example",
      aud: `atum-work-phone:${MAC_ID}`,
      sub: OWNER_ID,
      iat: input.nowSec,
      exp: input.exp ?? input.nowSec + 60,
      jti: input.jti,
      space: "personal",
      purpose: input.purpose,
      mac: { id: MAC_ID, epoch: 1, route: 1 },
      env: ENV_ID,
      phone: { id: PHONE_ID, epoch: 1 },
      cnf: { jkt: "jkt-1" },
      grant_gen: 1,
      cls_gen: 1,
    }),
  ).toString("base64url");
  const sig = NodeCrypto.randomBytes(64).toString("base64url");
  return `${header}.${payload}.${sig}`;
}

interface StubConnectorController {
  readonly url: string;
  readonly close: () => Promise<void>;
  readonly waitForScopePoll: () => Promise<void>;
  setScope: (scope: number, projectIds?: ReadonlyArray<ProjectId>) => void;
  setGranted: (granted: { readonly reply: boolean; readonly decide: boolean }) => void;
  setAllowedPurposes: (purposes: ReadonlySet<WorkPhonePurpose>) => void;
  setDenyError: (error: string | null) => void;
}

async function startStubDesktopConnector(keys: {
  readonly identityKey: string;
  readonly approvalKey: string;
}): Promise<StubConnectorController> {
  let scope = 1;
  let projectIds: ReadonlyArray<ProjectId> = [PERSONAL_PROJECT];
  let granted = { reply: true, decide: true };
  let allowedPurposes = new Set<WorkPhonePurpose>(["read", "reply", "decide"]);
  let denyError: string | null = null;
  const scopeWaiters = new Set<() => void>();
  const scopePollObservers = new Set<() => void>();

  const server = NodeHttp.createServer((req, res) => {
    const auth = req.headers.authorization;
    if (auth !== `Bearer ${CONNECTOR_TOKEN}`) {
      res.writeHead(401, { "content-type": "application/json" });
      res.end(JSON.stringify({ error: "unauthorized" }));
      return;
    }
    const parsed = new URL(req.url ?? "/", "http://127.0.0.1");
    if (req.method === "GET" && parsed.pathname === "/phone-admission") {
      if (denyError !== null) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: denyError }));
        return;
      }
      const assertion = String(req.headers["x-atum-work-phone-assertion"] ?? "");
      const payloadPart = assertion.split(".")[1] ?? "";
      let purpose: WorkPhonePurpose = "read";
      try {
        const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as {
          purpose?: WorkPhonePurpose;
        };
        if (claims.purpose) purpose = claims.purpose;
      } catch {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "invalid_jwt" }));
        return;
      }
      if (!allowedPurposes.has(purpose)) {
        res.writeHead(403, { "content-type": "application/json" });
        res.end(JSON.stringify({ error: "purpose_denied" }));
        return;
      }
      res.writeHead(200, { "content-type": "application/json" });
      res.end(
        JSON.stringify({
          owner: OWNER_ID,
          phoneId: PHONE_ID,
          purpose,
          grantGeneration: 1,
          scope,
          projectIds,
          identityKey: keys.identityKey,
          approvalKey: keys.approvalKey,
          granted,
        }),
      );
      return;
    }

    if (req.method === "GET" && parsed.pathname === "/phone-scope") {
      const after = Number(parsed.searchParams.get("after") ?? "0");
      const waitSec = Number(parsed.searchParams.get("wait") ?? "0");
      if (scope > after || waitSec <= 0) {
        res.writeHead(200, { "content-type": "application/json" });
        res.end(JSON.stringify({ scope, changed: scope > after }));
        return;
      }
      const finish = () => {
        clearTimeout(timer);
        scopeWaiters.delete(finish);
        if (!res.writableEnded) {
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ scope, changed: scope > after }));
        }
      };
      const timer = setTimeout(finish, waitSec * 1000);
      scopeWaiters.add(finish);
      for (const observer of Array.from(scopePollObservers)) {
        scopePollObservers.delete(observer);
        observer();
      }
      req.once("close", () => {
        clearTimeout(timer);
        scopeWaiters.delete(finish);
      });
      return;
    }

    res.writeHead(404, { "content-type": "application/json" });
    res.end(JSON.stringify({ error: "not_found" }));
  });

  await new Promise<void>((resolve) => server.listen(0, "127.0.0.1", resolve));
  const address = server.address();
  if (!address || typeof address === "string") throw new Error("stub connector listen failed");

  return {
    url: `http://127.0.0.1:${address.port}/ask`,
    close: async () => {
      for (const w of Array.from(scopeWaiters)) w();
      server.closeAllConnections();
      await new Promise<void>((resolve) => server.close(() => resolve()));
    },
    waitForScopePoll: () =>
      scopeWaiters.size > 0
        ? Promise.resolve()
        : new Promise<void>((resolve) => {
            scopePollObservers.add(resolve);
          }),
    setScope: (nextScope, nextProjects) => {
      scope = nextScope;
      if (nextProjects !== undefined) projectIds = nextProjects;
      for (const w of Array.from(scopeWaiters)) w();
    },
    setGranted: (next) => {
      granted = next;
    },
    setAllowedPurposes: (next) => {
      allowedPurposes = new Set(next);
    },
    setDenyError: (err) => {
      denyError = err;
    },
  };
}

function makeThreadRow(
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

const makeDoorHarness = (options: {
  readonly dbPath?: string;
  readonly connector: StubConnectorController;
  readonly now?: () => number;
  readonly prunedReply?: CommandId;
}) =>
  Effect.gen(function* () {
    const visibilityTracker = yield* makeVisibilityAuthorityTracker();
    visibilityTracker.markStarted();
    visibilityTracker.onPrimaryRegistered();
    visibilityTracker.completeLoad(visibilityTracker.beginLoad(), {
      state: "valid",
      filter: { hideTaggedThreads: true, hiddenThreadTags: ["secret"] },
      source: "file",
    });

    const envKeyPair = NodeCrypto.generateKeyPairSync("ed25519");
    const envPublicKeyPem = envKeyPair.publicKey.export({ type: "spki", format: "pem" }).toString();

    const dbLayer =
      options.dbPath === undefined
        ? Layer.fresh(SqlitePersistence.layerMemory)
        : Layer.fresh(
            SqlitePersistence.layerFromPath(options.dbPath).pipe(Layer.provide(NodeServices.layer)),
          );

    const eventInfra = Layer.mergeAll(
      OrchestrationEventStore.layer,
      OrchestrationCommandReceipts.layer,
    );
    const coreStores = Layer.mergeAll(
      ProjectionStore.layer.pipe(Layer.provide(EffectNodeCrypto.layerDigest)),
      ProjectStore.layer,
      EventStore.layerFromOrchestrationEventStore.pipe(Layer.provide(eventInfra)),
      CommandReceiptStore.layerFromApplicationReceipts.pipe(Layer.provide(eventInfra)),
      PhoneDoorStore.layer,
      eventInfra,
    );
    const sinkAndStores = EventSink.layer.pipe(Layer.provideMerge(coreStores));
    const managedFoldersLayer = Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
      namedProjectsRoot: "/tmp/rd7-projects",
      scratchRoot: Effect.succeedSome("/tmp/rd7-scratch"),
      isScratchProject: () => Effect.succeed(false),
    });
    const settingsLayer = Layer.mock(ServerSettings.ServerSettingsService)({
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
      visibilityAuthority: Effect.sync(() => visibilityTracker.current()),
      get visibilityAuthorityChanges() {
        return visibilityTracker.changes;
      },
    });

    type TestDispatchCommand = Parameters<Orchestrator.OrchestratorV2Shape["dispatch"]>[0];
    const dispatchedCommands: Array<TestDispatchCommand> = [];

    const orchestratorLayer = Layer.unwrap(
      Effect.gen(function* () {
        const projections = yield* ProjectionStore.ProjectionStoreV2;
        const projects = yield* ProjectStore.ProjectStoreV2;
        const eventSink = yield* EventSink.EventSinkV2;
        const receipts = yield* CommandReceiptStore.CommandReceiptStoreV2;
        const sql = yield* SqlClient.SqlClient;
        const wrapErr = (threadId: ThreadId) => (cause: unknown) =>
          new Orchestrator.OrchestratorProjectionError({ threadId, cause });
        const wrapShellErr = (cause: unknown) =>
          new Orchestrator.OrchestratorProjectionError({
            threadId: ThreadId.make("shell"),
            cause,
          });

        const handleDispatch = Effect.fn("testOrchestrator.dispatch")(function* (
          command: TestDispatchCommand,
        ) {
          dispatchedCommands.push(command);
          if (command.type === "message.dispatch") {
            const existing = yield* receipts.getByCommandId(command.commandId).pipe(Effect.orDie);
            if (Option.isSome(existing)) {
              const events = yield* eventSink
                .readByCommandId({ commandId: command.commandId })
                .pipe(Stream.runCollect, Effect.orDie);
              return {
                sequence: existing.value.resultSequence,
                replayed: true as const,
                storedEvents: Array.from(events),
              };
            }
            const records = yield* projections
              .getThreadRecords(command.threadId, ["runs"])
              .pipe(Effect.orDie);
            const hasActiveRun = records.runs.some(
              (r) => r.status === "running" || r.status === "starting" || r.status === "waiting",
            );
            const runStatus = hasActiveRun ? ("queued" as const) : ("starting" as const);
            const runId = RunId.make(`run:${command.messageId}`);
            const nodeId = NodeId.make(`node:${command.messageId}`);
            const nowUtc = yield* DateTime.now;
            const run: OrchestrationV2Run = {
              id: runId,
              threadId: command.threadId,
              ordinal: records.runs.length + 1,
              providerInstanceId: PROVIDER_ID,
              modelSelection: { instanceId: PROVIDER_ID, model: "gpt-5" },
              status: runStatus,
              userMessageId: command.messageId,
              providerThreadId: null,
              rootNodeId: nodeId,
              activeAttemptId: null,
              requestedAt: nowUtc,
              startedAt: runStatus === "queued" ? null : nowUtc,
              completedAt: null,
              checkpointId: null,
              contextHandoffId: null,
            };
            const msg: OrchestrationV2ConversationMessage = {
              id: command.messageId,
              threadId: command.threadId,
              runId,
              nodeId,
              role: "user",
              text: command.text,
              attachments: [],
              streaming: false,
              createdBy: command.createdBy,
              creationSource: command.creationSource,
              createdAt: nowUtc,
              updatedAt: nowUtc,
            };
            const turnItem: OrchestrationV2TurnItem = {
              id: TurnItemId.make(`ti:${command.messageId}`),
              threadId: command.threadId,
              runId,
              nodeId,
              providerThreadId: null,
              providerTurnId: null,
              nativeItemRef: null,
              parentItemId: null,
              ordinal: (records.runs.length + 1) * 10,
              status: "completed",
              title: null,
              startedAt: nowUtc,
              completedAt: nowUtc,
              updatedAt: nowUtc,
              type: "user_message",
              messageId: command.messageId,
              inputIntent: runStatus === "queued" ? "queued_turn" : "turn_start",
              text: command.text,
              attachments: [],
              createdBy: command.createdBy,
              creationSource: command.creationSource,
            };
            const committed = yield* eventSink
              .commitCommand({
                commandId: command.commandId,
                threadId: command.threadId,
                commandType: command.type,
                acceptedAt: nowUtc,
                events: [
                  {
                    id: nextEventId("msg"),
                    type: "message.updated",
                    threadId: command.threadId,
                    runId,
                    nodeId,
                    occurredAt: nowUtc,
                    payload: msg,
                  },
                  {
                    id: nextEventId("ti"),
                    type: "turn-item.updated",
                    threadId: command.threadId,
                    runId,
                    nodeId,
                    occurredAt: nowUtc,
                    payload: turnItem,
                  },
                  {
                    id: nextEventId("run"),
                    type: "run.created",
                    threadId: command.threadId,
                    runId,
                    nodeId,
                    occurredAt: nowUtc,
                    payload: run,
                  },
                ],
                effects: [],
              })
              .pipe(Effect.orDie);
            return {
              sequence: committed.receipt.resultSequence,
              ...(committed.committed ? {} : { replayed: true as const }),
              storedEvents: command.commandId === options.prunedReply ? [] : committed.storedEvents,
            };
          }

          if (command.type === "runtime-request.respond") {
            const existing = yield* receipts.getByCommandId(command.commandId).pipe(Effect.orDie);
            if (Option.isSome(existing)) {
              const events = yield* eventSink
                .readByCommandId({ commandId: command.commandId })
                .pipe(Stream.runCollect, Effect.orDie);
              return {
                sequence: existing.value.resultSequence,
                replayed: true as const,
                storedEvents: Array.from(events),
              };
            }
            const ctx = yield* projections
              .getRuntimeResponseContext(command.threadId, command.requestId)
              .pipe(Effect.orDie);
            if (ctx.request === undefined || ctx.request.status !== "pending") {
              return yield* new Orchestrator.OrchestratorDispatchError({
                commandId: command.commandId,
                commandType: command.type,
                cause: "Runtime request is no longer pending.",
              });
            }
            const nowUtc = yield* DateTime.now;
            const resolvedRequest: OrchestrationV2RuntimeRequest = {
              ...ctx.request,
              status: "resolved",
              resolvedAt: nowUtc,
              ...(command.decision === undefined ? {} : { decision: command.decision }),
              ...(command.answers === undefined ? {} : { answers: command.answers }),
            };
            const effectId = `effect:${command.commandId}:runtime-request.respond:${command.requestId}`;
            const committed = yield* eventSink
              .commitCommand({
                commandId: command.commandId,
                threadId: command.threadId,
                commandType: command.type,
                acceptedAt: nowUtc,
                events: [
                  {
                    id: nextEventId("req-res"),
                    type: "runtime-request.updated",
                    threadId: command.threadId,
                    occurredAt: nowUtc,
                    payload: resolvedRequest,
                  },
                ],
                effects: [],
              })
              .pipe(Effect.orDie);
            // Insert a pending effect outbox row matching native Orchestrator.ts:13106.
            yield* sql`
              INSERT OR IGNORE INTO orchestration_v2_effect_outbox (
                effect_id, command_id, thread_id, effect_type, payload_json,
                status, attempt_count, available_at, created_at, updated_at
              ) VALUES (
                ${effectId},
                ${command.commandId},
                ${command.threadId},
                'runtime-request.respond',
                '{}',
                'pending',
                0,
                ${DateTime.formatIso(nowUtc)},
                ${DateTime.formatIso(nowUtc)},
                ${DateTime.formatIso(nowUtc)}
              )
            `.pipe(Effect.ignore);
            return {
              sequence: committed.receipt.resultSequence,
              ...(committed.committed ? {} : { replayed: true as const }),
              storedEvents: committed.storedEvents,
            };
          }

          return yield* new Orchestrator.OrchestratorDispatchError({
            commandId: command.commandId,
            commandType: command.type,
            cause: "Unsupported test command",
          });
        });

        return Layer.mock(Orchestrator.OrchestratorV2)({
          dispatch: handleDispatch,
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
      Layer.provide(
        Layer.mock(ThreadWorktreeRestore)({
          restore: () => Effect.void,
        }),
      ),
      Layer.provide(
        Layer.mock(LegacyV1ThreadImporter.LegacyV1ThreadImporter)({
          ensureTranscript: () =>
            Effect.succeed({ importedThreadCount: 0, importedMessageCount: 0 }),
        }),
      ),
      Layer.provide(Layer.mock(ProviderSessionManager.ProviderSessionManagerV2)({})),
      Layer.provide(Layer.mock(ThreadCommandExecutor.ThreadCommandExecutor)({})),
      Layer.provide(Layer.mock(AgentScope)({})),
      Layer.provideMerge(orchestratorLayer),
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
    const receipts = services.mapUnsafe.get(
      CommandReceiptStore.CommandReceiptStoreV2.key,
    ) as CommandReceiptStore.CommandReceiptStoreV2["Service"];
    const phoneStore = services.mapUnsafe.get(
      PhoneDoorStore.PhoneDoorStore.key,
    ) as PhoneDoorStore.PhoneDoorStore["Service"];
    const threadManagement = services.mapUnsafe.get(
      ThreadManagementService.ThreadManagementService.key,
    ) as ThreadManagementService.ThreadManagementService["Service"];
    const orchestrator = services.mapUnsafe.get(
      Orchestrator.OrchestratorV2.key,
    ) as Orchestrator.OrchestratorV2["Service"];
    const appEvents = services.mapUnsafe.get(
      OrchestrationEventStore.OrchestrationEventStore.key,
    ) as OrchestrationEventStore.OrchestrationEventStore["Service"];
    const serverSettings = services.mapUnsafe.get(
      ServerSettings.ServerSettingsService.key,
    ) as ServerSettings.ServerSettingsService["Service"];
    const managedFolders = services.mapUnsafe.get(
      ManagedProjectFolders.ManagedProjectFolders.key,
    ) as ManagedProjectFolders.ManagedProjectFolders["Service"];

    const ownerSessions = makePhoneOwnerSessionRegistry();
    const connectorClient = makeDesktopConnectorClient({
      connectorUrl: options.connector.url,
      connectorToken: CONNECTOR_TOKEN,
      admissionCacheTtlMs: 0, // Disable 1 s cache in deterministic tests so scope/grant changes reflect immediately.
      scopePollWaitSeconds: 2,
    });

    const serverEnvironment = ServerEnvironment.ServerEnvironment.of({
      getEnvironmentId: Effect.succeed(EnvironmentId.make(ENV_ID)),
      getDescriptor: Effect.die("unused"),
    });
    const environmentSigningKey = EnvironmentKeys.EnvironmentSigningKey.of({
      publicKey: envPublicKeyPem,
      sign: () => Effect.die("unused"),
      signDigest: (digest) =>
        Effect.sync(() =>
          NodeCrypto.sign(null, digest, envKeyPair.privateKey).toString("base64url"),
        ),
    });

    const door = yield* makePhoneDoorService({
      connector: connectorClient,
      phoneStore,
      ownerSessions,
      threadManagement,
      orchestrator,
      projectionStore: projections,
      projectStore: projects,
      commandReceipts: receipts,
      eventSink:
        options.prunedReply === undefined
          ? sink
          : {
              ...sink,
              readByCommandId: (input) =>
                input.commandId === options.prunedReply
                  ? Stream.empty
                  : sink.readByCommandId(input),
            },
      applicationEvents: appEvents,
      serverSettings,
      managedFolders,
      sql,
      serverEnvironment,
      environmentSigningKey,
      ...(options.now === undefined ? {} : { now: options.now }),
    });

    const httpLayer = HttpRouter.serve(
      PhoneDoorHttp.makePhoneDoorRoutesLayer({
        door,
        connectorToken: CONNECTOR_TOKEN,
      }),
    ).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(() => NodeHttp.createServer(), { host: "127.0.0.1", port: 0 }),
      ),
    );

    const httpServices = yield* Layer.build(httpLayer);
    const server = Context.get(httpServices, HttpServer.HttpServer);
    const addr = server.address;
    if (addr._tag !== "InetAddressV4" && addr._tag !== "InetAddressV6") {
      throw new Error("Expected Inet TCP address");
    }
    const baseUrl = `http://127.0.0.1:${addr.port}`;

    let projectSeq = 0;
    const createProject = (projectId: ProjectId, title: string, workspaceRoot: string) =>
      projects.apply({
        sequence: ++projectSeq,
        eventId: nextEventId("proj"),
        aggregateKind: "project",
        aggregateId: projectId,
        type: "project.created",
        occurredAt: DateTime.formatIso(NOW),
        payload: {
          projectId,
          title,
          workspaceRoot,
          defaultModelSelection: null,
          defaultThreadEnvMode: "local",
          scripts: [],
          createdAt: DateTime.formatIso(NOW),
          updatedAt: DateTime.formatIso(NOW),
        },
      } as unknown as ApplicationProjectEvent);

    const writeThreadEvents = (
      _threadId: ThreadId,
      events: ReadonlyArray<OrchestrationV2DomainEvent>,
    ) => sink.write({ events });

    return {
      baseUrl,
      door,
      sql,
      sink,
      projections,
      projects,
      receipts,
      phoneStore,
      ownerSessions,
      visibilityTracker,
      dispatchedCommands,
      envPublicKeyPem,
      createProject,
      writeThreadEvents,
    };
  });

describe("RD-7 W-U3b — Full Offline Proof Suite (§6.5–§6.9, §9, §13.1)", () => {
  it.live(
    "keeps /atum/phone/v1 completely unmounted by default and under ManagedPolicy (§6.5)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const prev = process.env.ATUM_WORK_PHONE_DOOR;
          delete process.env.ATUM_WORK_PHONE_DOOR;
          const unusedDoorDeps = Layer.mergeAll(
            Layer.mock(PhoneDoorStore.PhoneDoorStore)({}),
            Layer.mock(PhoneOwnerSessionRegistry)({}),
            Layer.mock(ThreadManagementService.ThreadManagementService)({}),
            Layer.mock(Orchestrator.OrchestratorV2)({}),
            Layer.mock(ProjectionStore.ProjectionStoreV2)({}),
            Layer.mock(ProjectStore.ProjectStoreV2)({}),
            Layer.mock(CommandReceiptStore.CommandReceiptStoreV2)({}),
            Layer.mock(EventSink.EventSinkV2)({}),
            Layer.mock(OrchestrationEventStore.OrchestrationEventStore)({}),
            Layer.mock(ServerSettings.ServerSettingsService)({}),
            Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
              namedProjectsRoot: "/tmp/unused",
            }),
            Layer.fresh(SqlitePersistence.layerMemory),
            Layer.mock(ServerEnvironment.ServerEnvironment)({}),
            Layer.mock(EnvironmentKeys.EnvironmentSigningKey)({ publicKey: "unused" }),
          );
          try {
            // Case 1: env OFF -> Layer.empty (zero routes mounted, 404).
            const offLayer = HttpRouter.serve(PhoneDoorHttp.layer).pipe(
              Layer.provide(ManagedPolicy.layerTest(undefined)),
              Layer.provide(unusedDoorDeps),
              Layer.provideMerge(
                NodeHttpServer.layer(() => NodeHttp.createServer(), { host: "127.0.0.1", port: 0 }),
              ),
            );
            const offBuilt = yield* Layer.build(offLayer);
            const offServer = Context.get(offBuilt, HttpServer.HttpServer);
            const offAddr = offServer.address;
            const offPort =
              offAddr._tag === "InetAddressV4" || offAddr._tag === "InetAddressV6"
                ? offAddr.port
                : 0;
            assert.isAbove(offPort, 0);
            const resOff = yield* Effect.promise(() =>
              fetch(`http://127.0.0.1:${offPort}${WORK_PHONE_DOOR_PREFIX}/status`),
            );
            assert.strictEqual(resOff.status, 404);

            // Case 2: env=1 BUT ManagedPolicy active -> STILL unmounted (404)!
            process.env.ATUM_WORK_PHONE_DOOR = "1";
            const managedDoc: ManagedPolicyDocument = {
              schemaVersion: 1,
              organization: "Acme Corp",
            };
            const managedLayer = HttpRouter.serve(PhoneDoorHttp.layer).pipe(
              Layer.provide(ManagedPolicy.layerTest(managedDoc)),
              Layer.provide(unusedDoorDeps),
              Layer.provideMerge(
                NodeHttpServer.layer(() => NodeHttp.createServer(), { host: "127.0.0.1", port: 0 }),
              ),
            );
            const managedBuilt = yield* Layer.build(managedLayer);
            const managedServer = Context.get(managedBuilt, HttpServer.HttpServer);
            const managedAddr = managedServer.address;
            const managedPort =
              managedAddr._tag === "InetAddressV4" || managedAddr._tag === "InetAddressV6"
                ? managedAddr.port
                : 0;
            assert.isAbove(managedPort, 0);
            const resManaged = yield* Effect.promise(() =>
              fetch(`http://127.0.0.1:${managedPort}${WORK_PHONE_DOOR_PREFIX}/local/identity`, {
                headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
              }),
            );
            assert.strictEqual(resManaged.status, 404);
          } finally {
            if (prev === undefined) delete process.env.ATUM_WORK_PHONE_DOOR;
            else process.env.ATUM_WORK_PHONE_DOOR = prev;
          }
        }),
      ),
  );

  it.live(
    "serves local Desktop routes (identity, countersign, owner-session) and refuses forwarded/unauth requests (§6.5, §7.1, §6.7)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const idKey = makeP256KeyPair();
          const apKey = makeP256KeyPair();
          const connector = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startStubDesktopConnector({
                identityKey: idKey.spkiB64u,
                approvalKey: apKey.spkiB64u,
              }),
            ),
            (c) => Effect.promise(() => c.close()),
          );
          const h = yield* makeDoorHarness({ connector });

          // Local identity succeeds on direct loopback with connector bearer.
          const idRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/identity`, {
              headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
            }),
          );
          assert.strictEqual(idRes.status, 200);
          assert.strictEqual(idRes.headers.get("cache-control"), "no-store");
          const idBody = (yield* Effect.promise(() => idRes.json())) as {
            environmentId: string;
            environmentPublicKeyPem: string;
          };
          assert.strictEqual(idBody.environmentId, ENV_ID);
          assert.isTrue(idBody.environmentPublicKeyPem.startsWith("-----BEGIN PUBLIC KEY-----"));

          // Local countersign signs SHA-256 digest with Ed25519 key matching returned PEM!
          const statementBytes = Buffer.from("atum.work-phone.v1\0HostStatement\0{}", "utf8");
          const digestHex = sha256Hex(statementBytes);
          const csRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/countersign`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${CONNECTOR_TOKEN}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ digestSha256: digestHex }),
            }),
          );
          assert.strictEqual(csRes.status, 200);
          const csBody = (yield* Effect.promise(() => csRes.json())) as { environmentSig: string };
          const verified = NodeCrypto.verify(
            null,
            Buffer.from(digestHex, "hex"),
            NodeCrypto.createPublicKey(idBody.environmentPublicKeyPem),
            Buffer.from(csBody.environmentSig, "base64url"),
          );
          assert.isTrue(verified);

          // Local owner-session register & conditional delete.
          const regRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/owner-session`, {
              method: "POST",
              headers: {
                authorization: `Bearer ${CONNECTOR_TOKEN}`,
                "content-type": "application/json",
              },
              body: JSON.stringify({ sessionId: "owner-view-sess-1", childId: "child-1" }),
            }),
          );
          assert.strictEqual(regRes.status, 200);
          assert.isTrue(yield* h.ownerSessions.isRegistered("owner-view-sess-1"));

          const delWrong = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/owner-session?sessionId=other-sess&childId=child-1`,
              {
                method: "DELETE",
                headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
              },
            ),
          );
          assert.strictEqual(delWrong.status, 200);
          assert.isTrue(yield* h.ownerSessions.isRegistered("owner-view-sess-1"));

          const delRight = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/owner-session?sessionId=owner-view-sess-1&childId=child-1`,
              {
                method: "DELETE",
                headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
              },
            ),
          );
          assert.strictEqual(delRight.status, 200);
          assert.isFalse(yield* h.ownerSessions.isRegistered("owner-view-sess-1"));

          // Forwarded header refused (never reachable through tunnel!).
          const fwdRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/identity`, {
              headers: {
                authorization: `Bearer ${CONNECTOR_TOKEN}`,
                "x-forwarded-host": "evil.tunnel.example",
              },
            }),
          );
          assert.strictEqual(fwdRes.status, 404);

          // Wrong bearer refused with 401.
          const badAuth = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/local/identity`, {
              headers: { authorization: "Bearer wrong-token" },
            }),
          );
          assert.strictEqual(badAuth.status, 401);
        }),
      ),
  );

  it.live(
    "enforces contract header, AtumWorkPhone auth, read endpoints, allowlist projection, view-change & mid-wait withdrawal (§9.1–§9.4, §10)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const idKey = makeP256KeyPair();
          const apKey = makeP256KeyPair();
          const connector = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startStubDesktopConnector({
                identityKey: idKey.spkiB64u,
                approvalKey: apKey.spkiB64u,
              }),
            ),
            (c) => Effect.promise(() => c.close()),
          );
          const h = yield* makeDoorHarness({ connector });

          yield* h.createProject(PERSONAL_PROJECT, "Personal Repo", "/tmp/personal");
          yield* h.createProject(FOREIGN_PROJECT, "Company Repo", "/tmp/company");

          const visibleThreadId = ThreadId.make("t-visible");
          const foreignThreadId = ThreadId.make("t-foreign");
          const hiddenThreadId = ThreadId.make("t-hidden");

          const stampedMsgId = MessageId.make("m-stamped");
          const unstampedMsgId = MessageId.make("m-unstamped");
          const assistantMsgId = MessageId.make("m-assistant");

          yield* h.writeThreadEvents(visibleThreadId, [
            {
              id: nextEventId("tc"),
              type: "thread.created",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: makeThreadRow(visibleThreadId, { title: "Ship RD-7" }),
            },
            {
              id: nextEventId("m1"),
              type: "message.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: stampedMsgId,
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                role: "user",
                text: "Hello from owner view",
                attachments: [],
                streaming: false,
                createdBy: "user",
                creationSource: "web",
                createdAt: NOW,
                updatedAt: NOW,
              },
            },
            {
              id: nextEventId("ti1"),
              type: "turn-item.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: TurnItemId.make("ti-1"),
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 1,
                status: "completed",
                title: null,
                startedAt: NOW,
                completedAt: NOW,
                updatedAt: NOW,
                type: "user_message",
                messageId: stampedMsgId,
                inputIntent: "turn_start",
                text: "Hello from owner view",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
              },
            },
            {
              id: nextEventId("m2"),
              type: "message.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: unstampedMsgId,
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                role: "user",
                text: "Legacy pre-0.1.42 unstamped text",
                attachments: [],
                streaming: false,
                createdBy: "user",
                creationSource: "web",
                createdAt: NOW,
                updatedAt: NOW,
              },
            },
            {
              id: nextEventId("ti2"),
              type: "turn-item.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: TurnItemId.make("ti-2"),
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 2,
                status: "completed",
                title: null,
                startedAt: NOW,
                completedAt: NOW,
                updatedAt: NOW,
                type: "user_message",
                messageId: unstampedMsgId,
                inputIntent: "turn_start",
                text: "Legacy pre-0.1.42 unstamped text",
                attachments: [],
                createdBy: "user",
                creationSource: "web",
              },
            },
            {
              id: nextEventId("m3"),
              type: "message.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: assistantMsgId,
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                role: "assistant",
                text: "Assistant reply",
                attachments: [],
                streaming: false,
                createdBy: "agent",
                creationSource: "provider",
                createdAt: NOW,
                updatedAt: NOW,
              },
            },
            {
              id: nextEventId("ti3"),
              type: "turn-item.updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: {
                id: TurnItemId.make("ti-3"),
                threadId: visibleThreadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: 3,
                status: "completed",
                title: null,
                startedAt: NOW,
                completedAt: NOW,
                updatedAt: NOW,
                type: "assistant_message",
                messageId: assistantMsgId,
                text: "Assistant reply",
                streaming: false,
                attachments: [],
              },
            },
          ]);
          // Only m-stamped gets positive owner_view intake stamp!
          yield* h.phoneStore.recordOwnerIntake({
            threadId: visibleThreadId,
            messageId: stampedMsgId,
            intake: "owner_view",
          });

          yield* h.writeThreadEvents(foreignThreadId, [
            {
              id: nextEventId("tc-f"),
              type: "thread.created",
              threadId: foreignThreadId,
              occurredAt: NOW,
              payload: makeThreadRow(foreignThreadId, {
                projectId: FOREIGN_PROJECT,
                title: "Secret Company Thread",
              }),
            },
          ]);
          yield* h.writeThreadEvents(hiddenThreadId, [
            {
              id: nextEventId("tc-h"),
              type: "thread.created",
              threadId: hiddenThreadId,
              occurredAt: NOW,
              payload: makeThreadRow(hiddenThreadId, { hidden: true, title: "Hidden Thread" }),
            },
          ]);

          const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const readJwt = makeAssertionJwt({ jti: "jti-read-1", purpose: "read", nowSec });
          const phoneHeaders = {
            authorization: `AtumWorkPhone ${readJwt}`,
            [WORK_PHONE_CONTRACT_HEADER]: "1",
          };

          // Missing contract header -> 426 contract_unsupported.
          const noContract = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/status`, {
              headers: { authorization: `AtumWorkPhone ${readJwt}` },
            }),
          );
          assert.strictEqual(noContract.status, 426);

          // Bearer token (non-AtumWorkPhone) -> 403 grant_revoked.
          const bearerAttempt = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/status`, {
              headers: {
                authorization: "Bearer native-session-token",
                [WORK_PHONE_CONTRACT_HEADER]: "1",
              },
            }),
          );
          assert.strictEqual(bearerAttempt.status, 403);

          const statusRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/status`, { headers: phoneHeaders }),
          );
          assert.strictEqual(statusRes.status, 200);
          assert.deepStrictEqual(yield* Effect.promise(() => statusRes.json()), {
            door: "atum.work-phone/1",
            visibility: "verified",
            projects: 1,
            granted: { reply: true, decide: true },
          });

          // GET /threads?group=recent -> ONLY visible thread!
          const listRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads?group=recent`, {
              headers: phoneHeaders,
            }),
          );
          assert.strictEqual(listRes.status, 200);
          const listBody = (yield* Effect.promise(() => listRes.json())) as {
            counts: { needs_you: number; running: number; recent: number };
            threads: Array<{ id: string; title: string; project: string }>;
            next: string | null;
          };
          assert.deepStrictEqual(listBody.counts, { needs_you: 0, running: 0, recent: 1 });
          assert.strictEqual(listBody.threads.length, 1);
          assert.strictEqual(listBody.threads[0]?.id, visibleThreadId);
          assert.strictEqual(listBody.threads[0]?.project, "Personal Repo");

          // Foreign, hidden, and nonexistent threads ALL answer identical 404 not_available!
          for (const refusedId of [foreignThreadId, hiddenThreadId, "nonexistent-thread"]) {
            const r = yield* Effect.promise(() =>
              fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${refusedId}`, {
                headers: phoneHeaders,
              }),
            );
            assert.strictEqual(r.status, 404);
            assert.deepStrictEqual(yield* Effect.promise(() => r.json()), {
              error: "not_available",
            });
          }

          // GET /threads/{visible} -> stamped owner + assistant shown, unstamped omitted & partial: true!
          const detailRes = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${visibleThreadId}`, {
              headers: phoneHeaders,
            }),
          );
          assert.strictEqual(detailRes.status, 200);
          const detailBody = (yield* Effect.promise(() => detailRes.json())) as {
            partial: boolean;
            items: Array<{ type: string; role?: string; text?: string }>;
            events: string;
          };
          assert.isTrue(detailBody.partial);
          assert.strictEqual(detailBody.items.length, 2);
          assert.strictEqual(detailBody.items[0]?.role, "owner");
          assert.strictEqual(detailBody.items[0]?.text, "Hello from owner view");
          assert.strictEqual(detailBody.items[1]?.role, "assistant");
          assert.strictEqual(detailBody.items[1]?.text, "Assistant reply");
          assert.isFalse(JSON.stringify(detailBody).includes("Legacy pre-0.1.42"));

          // Mid-wait withdrawal: start long-poll on quiet thread, then hide thread by tag -> returns { withdrawn: true }!
          const pollFiber = yield* Effect.forkChild(
            Effect.promise(async () => {
              const r = await fetch(
                `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${visibleThreadId}/events?after=${encodeURIComponent(detailBody.events)}&wait=5`,
                { headers: phoneHeaders },
              );
              return { status: r.status, body: await r.json() };
            }),
          );
          yield* Effect.promise(() => connector.waitForScopePoll());
          yield* h.writeThreadEvents(visibleThreadId, [
            {
              id: nextEventId("tu-hide"),
              type: "thread.tags-updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: makeThreadRow(visibleThreadId, { title: "Ship RD-7", tags: ["secret"] }),
            },
          ]);
          const pollResult = yield* Fiber.join(pollFiber);
          assert.strictEqual(pollResult.status, 200);
          assert.deepStrictEqual(pollResult.body, { withdrawn: true });

          // Round-trip restore (remove tag): old events cursor MUST fail 409 cursor_stale!
          yield* h.writeThreadEvents(visibleThreadId, [
            {
              id: nextEventId("tu-restore"),
              type: "thread.tags-updated",
              threadId: visibleThreadId,
              occurredAt: NOW,
              payload: makeThreadRow(visibleThreadId, { title: "Ship RD-7", tags: [] }),
            },
          ]);
          const staleRes = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${visibleThreadId}/events?after=${encodeURIComponent(detailBody.events)}&wait=0`,
              { headers: phoneHeaders },
            ),
          );
          assert.strictEqual(staleRes.status, 409);
          assert.deepStrictEqual(yield* Effect.promise(() => staleRes.json()), {
            error: "cursor_stale",
          });
        }),
      ),
  );

  it.live(
    "executes approval challenge/decision lifecycle (allow_once, deny, evidence_required, wrong key, replay, already_resolved, delivery settlement) (§6.6, §9.6)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const idKey = makeP256KeyPair();
          const apKey = makeP256KeyPair();
          const connector = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startStubDesktopConnector({
                identityKey: idKey.spkiB64u,
                approvalKey: apKey.spkiB64u,
              }),
            ),
            (c) => Effect.promise(() => c.close()),
          );
          const h = yield* makeDoorHarness({ connector });
          yield* h.createProject(PERSONAL_PROJECT, "Personal Repo", "/tmp/personal");

          const threadId = ThreadId.make("t-approvals");
          const cmdReqId = RuntimeRequestId.make("req-cmd-1");
          const fileReqId = RuntimeRequestId.make("req-file-1");
          const macReqId = RuntimeRequestId.make("req-mac-1");

          const cmdTurnItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make("ti-req-cmd"),
            threadId,
            runId: null,
            nodeId: NodeId.make("n-cmd"),
            providerThreadId: ProviderThreadId.make("pt-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "waiting",
            title: null,
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
            type: "approval_request",
            requestId: cmdReqId,
            requestKind: "command",
            prompt: "npm test",
          };
          const cmdEvidence = buildCodexModernCommandEvidence(cmdReqId, {
            command: "npm test",
            cwd: "/tmp/personal",
            reason: "Run tests",
          });
          attachPhoneApprovalEvidence(cmdTurnItem, cmdEvidence);

          const fileTurnItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make("ti-req-file"),
            threadId,
            runId: null,
            nodeId: NodeId.make("n-file"),
            providerThreadId: ProviderThreadId.make("pt-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 2,
            status: "waiting",
            title: null,
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
            type: "approval_request",
            requestId: fileReqId,
            requestKind: "file-change",
            prompt: "Edit README.md",
          };

          const macTurnItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make("ti-req-mac"),
            threadId,
            runId: null,
            nodeId: NodeId.make("n-mac"),
            providerThreadId: ProviderThreadId.make("pt-1"),
            providerTurnId: ProviderTurnId.make("turn-1"),
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 3,
            status: "waiting",
            title: null,
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
            type: "approval_request",
            requestId: macReqId,
            requestKind: "command",
            prompt: "echo ok",
          };
          attachPhoneApprovalEvidence(
            macTurnItem,
            buildClaudeBashCommandEvidence(
              macReqId,
              "Bash",
              { command: "echo ok" },
              "/tmp/personal",
            ),
          );

          yield* h.writeThreadEvents(threadId, [
            {
              id: nextEventId("tc"),
              type: "thread.created",
              threadId,
              occurredAt: NOW,
              payload: makeThreadRow(threadId),
            },
            {
              id: nextEventId("r1"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: cmdReqId,
                nodeId: NodeId.make("n-cmd"),
                providerTurnId: ProviderTurnId.make("turn-1"),
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("ti-c"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: cmdTurnItem,
            },
            {
              id: nextEventId("r2"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: fileReqId,
                nodeId: NodeId.make("n-file"),
                providerTurnId: ProviderTurnId.make("turn-1"),
                nativeRequestRef: null,
                kind: "file-change",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("ti-f"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: fileTurnItem,
            },
            {
              id: nextEventId("r3"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: macReqId,
                nodeId: NodeId.make("n-mac"),
                providerTurnId: ProviderTurnId.make("turn-1"),
                nativeRequestRef: null,
                kind: "command",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("ti-m"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: macTurnItem,
            },
          ]);

          const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const decideJwt = makeAssertionJwt({ jti: "jti-decide", purpose: "decide", nowSec });
          const decideHeaders = {
            authorization: `AtumWorkPhone ${decideJwt}`,
            [WORK_PHONE_CONTRACT_HEADER]: "1",
            "content-type": "application/json",
          };

          // 1. Challenge for proven command approval returns exact evidenceSha256.
          const ch1Res = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${cmdReqId}/challenge`,
              { method: "POST", headers: decideHeaders },
            ),
          );
          assert.strictEqual(ch1Res.status, 200);
          const ch1 = (yield* Effect.promise(() => ch1Res.json())) as {
            challenge: string;
            evidenceSha256: string | null;
            expiresAt: string;
          };
          assert.strictEqual(ch1.evidenceSha256, cmdEvidence!.sha256);

          const allowEnvelope = {
            owner: OWNER_ID,
            mac: { id: MAC_ID, epoch: 1, route: 1 },
            env: ENV_ID,
            phone: { id: PHONE_ID, epoch: 1 },
            thread: threadId,
            request: cmdReqId,
            challenge: ch1.challenge,
            evidenceSha256: ch1.evidenceSha256,
            decision: "allow_once",
            cause: "user",
            iat: nowSec,
            exp: nowSec + 120,
          };

          // Signing allow_once with identity key (instead of approval key) -> 400 bad_signature!
          const wrongKeyRes = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${cmdReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({
                  envelope: allowEnvelope,
                  sig: idKey.sign(workPhoneSignedBytes("Decision", allowEnvelope)),
                }),
              },
            ),
          );
          assert.strictEqual(wrongKeyRes.status, 400);
          assert.strictEqual(h.dispatchedCommands.length, 0);

          // Signing allow_once with approval key -> 200 recorded, delivery: "pending", native "accept"!
          const allowSig = apKey.sign(workPhoneSignedBytes("Decision", allowEnvelope));
          const okAllow = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${cmdReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({ envelope: allowEnvelope, sig: allowSig }),
              },
            ),
          );
          assert.strictEqual(okAllow.status, 200);
          const allowBody = (yield* Effect.promise(() => okAllow.json())) as {
            recorded: { decision: string };
            delivery: string;
          };
          assert.strictEqual(allowBody.recorded.decision, "allow_once");
          assert.strictEqual(allowBody.delivery, "pending");
          assert.strictEqual(h.dispatchedCommands.length, 1);
          assert.strictEqual(
            h.dispatchedCommands[0]?.type === "runtime-request.respond"
              ? h.dispatchedCommands[0].decision
              : "",
            "accept",
          );

          // Replayed identical decision envelope after challenge consumed -> returns stored 200 without re-dispatch!
          const replayAllow = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${cmdReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({ envelope: allowEnvelope, sig: allowSig }),
              },
            ),
          );
          assert.strictEqual(replayAllow.status, 200);
          assert.deepStrictEqual(yield* Effect.promise(() => replayAllow.json()), allowBody);
          assert.strictEqual(h.dispatchedCommands.length, 1);

          // Check detail before & after outbox settlement: pending -> delivered, resolver: "this_phone"!
          const readJwt = makeAssertionJwt({ jti: "jti-read-dec", purpose: "read", nowSec });
          const readHeaders = {
            authorization: `AtumWorkPhone ${readJwt}`,
            [WORK_PHONE_CONTRACT_HEADER]: "1",
          };
          const readDetail = () =>
            Effect.promise(async () => {
              const response = await fetch(
                `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}`,
                {
                  headers: readHeaders,
                },
              );
              assert.strictEqual(response.status, 200);
              return (await response.json()) as {
                events: string;
                items: Array<{ id: string; resolver: string | null; delivery: string | null }>;
              };
            });
          const dPending = yield* readDetail();
          const cmdItemBefore = dPending.items.find((i) => i.id === cmdReqId);
          assert.strictEqual(cmdItemBefore?.resolver, "this_phone");
          assert.strictEqual(cmdItemBefore?.delivery, "pending");

          // Settle effect in outbox -> now delivery becomes "delivered"!
          yield* h.sql`
          UPDATE orchestration_v2_effect_outbox
          SET status = 'succeeded'
          WHERE thread_id = ${threadId}
            AND effect_id LIKE ${`%:runtime-request.respond:${cmdReqId}`}
        `;
          const poll = (cursor: string) =>
            Effect.promise(() =>
              fetch(
                `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/events?after=${encodeURIComponent(cursor)}&wait=0`,
                { headers: readHeaders },
              ).then((r) => r.json()),
            );
          assert.deepStrictEqual(yield* poll(dPending.events), { replaced: true });
          const dDelivered = yield* readDetail();
          assert.deepStrictEqual(
            ((yield* poll(dDelivered.events)) as { events: unknown[] }).events,
            [],
          );
          assert.strictEqual(
            dDelivered.items.find((i) => i.id === cmdReqId)?.delivery,
            "delivered",
          );

          // 2. File-change approval has NULL evidence: allow_once -> 409 evidence_required; deny -> 200!
          const chFile = (yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${fileReqId}/challenge`,
              { method: "POST", headers: decideHeaders },
            ).then((r) => r.json()),
          )) as { challenge: string; evidenceSha256: null };
          assert.isNull(chFile.evidenceSha256);

          const allowNoEv = {
            owner: OWNER_ID,
            mac: { id: MAC_ID, epoch: 1, route: 1 },
            env: ENV_ID,
            phone: { id: PHONE_ID, epoch: 1 },
            thread: threadId,
            request: fileReqId,
            challenge: chFile.challenge,
            evidenceSha256: null,
            decision: "allow_once",
            cause: "user",
            iat: nowSec,
            exp: nowSec + 120,
          };
          const evReqRes = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${fileReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({
                  envelope: allowNoEv,
                  sig: apKey.sign(workPhoneSignedBytes("Decision", allowNoEv)),
                }),
              },
            ),
          );
          assert.strictEqual(evReqRes.status, 409);
          assert.deepStrictEqual(yield* Effect.promise(() => evReqRes.json()), {
            error: "evidence_required",
          });

          // Deny with cause: "prompt_cancelled" signed with identity key -> 200!
          const denyEnv = {
            ...allowNoEv,
            decision: "deny",
            cause: "prompt_cancelled",
          };
          const denyRes = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${fileReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({
                  envelope: denyEnv,
                  sig: idKey.sign(workPhoneSignedBytes("Decision", denyEnv)),
                }),
              },
            ),
          );
          assert.strictEqual(denyRes.status, 200);
          assert.strictEqual(
            ((yield* Effect.promise(() => denyRes.json())) as { recorded: { decision: string } })
              .recorded.decision,
            "deny",
          );

          const replay = (yield* poll(dDelivered.events)) as {
            events: Array<{ item?: { id: string; delivery: string | null } }>;
            cursor: string;
          };
          assert.isTrue(
            replay.events.some(({ item }) => item?.id === fileReqId && item.delivery === "pending"),
          );
          yield* h.sql`
            UPDATE orchestration_v2_effect_outbox SET status = 'failed'
            WHERE thread_id = ${threadId}
              AND effect_id LIKE ${`%:runtime-request.respond:${fileReqId}`}
          `;
          assert.deepStrictEqual(yield* poll(replay.cursor), { replaced: true });
          const failed = yield* readDetail();
          assert.strictEqual(
            failed.items.find((item) => item.id === fileReqId)?.delivery,
            "failed",
          );

          // 3. Approval resolved on Mac first -> 409 already_resolved with resolver: "elsewhere"!
          const chMac = (yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${macReqId}/challenge`,
              { method: "POST", headers: decideHeaders },
            ).then((r) => r.json()),
          )) as { challenge: string; evidenceSha256: string };
          // Simulate Mac resolving macReqId natively.
          yield* h.writeThreadEvents(threadId, [
            {
              id: nextEventId("mac-res"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: macReqId,
                nodeId: NodeId.make("n-mac"),
                providerTurnId: ProviderTurnId.make("turn-1"),
                nativeRequestRef: null,
                kind: "command",
                status: "resolved",
                decision: "acceptForSession",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: NOW,
              },
            },
          ]);
          const lateEnv = {
            owner: OWNER_ID,
            mac: { id: MAC_ID, epoch: 1, route: 1 },
            env: ENV_ID,
            phone: { id: PHONE_ID, epoch: 1 },
            thread: threadId,
            request: macReqId,
            challenge: chMac.challenge,
            evidenceSha256: chMac.evidenceSha256,
            decision: "allow_once",
            cause: "user",
            iat: nowSec,
            exp: nowSec + 120,
          };
          const alreadyRes = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${macReqId}/decision`,
              {
                method: "POST",
                headers: decideHeaders,
                body: JSON.stringify({
                  envelope: lateEnv,
                  sig: apKey.sign(workPhoneSignedBytes("Decision", lateEnv)),
                }),
              },
            ),
          );
          assert.strictEqual(alreadyRes.status, 409);
          assert.deepStrictEqual(yield* Effect.promise(() => alreadyRes.json()), {
            error: "already_resolved",
            decision: "other",
            resolver: "elsewhere",
          });
        }),
      ),
  );

  it.live(
    "enforces non-steering queue reply, durable atum_phone_actions replay/conflict across DB reopen, Step 1a crash recovery, and purpose gating (§6.8, §9.5)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const tempDir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "rd7-wu3b-"));
          const dbPath = NodePath.join(tempDir, "work.sqlite");
          const idKey = makeP256KeyPair();
          const apKey = makeP256KeyPair();
          const connector = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startStubDesktopConnector({
                identityKey: idKey.spkiB64u,
                approvalKey: apKey.spkiB64u,
              }),
            ),
            (c) => Effect.promise(() => c.close()),
          );

          const threadId = ThreadId.make("t-reply-durable");
          const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          const makeReplyBody = (messageId: string, text: string) => {
            const envelope = {
              owner: OWNER_ID,
              mac: { id: MAC_ID, epoch: 1, route: 1 },
              env: ENV_ID,
              phone: { id: PHONE_ID, epoch: 1 },
              thread: threadId,
              messageId,
              textSha256: sha256Hex(Buffer.from(text, "utf8")),
              iat: nowSec,
            };
            return {
              envelope,
              sig: idKey.sign(workPhoneSignedBytes("Reply", envelope)),
              text,
            };
          };

          const replyHeaders = {
            authorization: `AtumWorkPhone ${makeAssertionJwt({ jti: "jti-rep-1", purpose: "reply", nowSec })}`,
            [WORK_PHONE_CONTRACT_HEADER]: "1",
            "content-type": "application/json",
          };

          let firstOutcome: unknown;
          yield* Effect.scoped(
            Effect.gen(function* () {
              const h1 = yield* makeDoorHarness({
                dbPath,
                connector,
                prunedReply: CommandId.make("phone:msg-pruned"),
              });
              yield* h1.createProject(PERSONAL_PROJECT, "Personal Repo", "/tmp/personal");
              yield* h1.writeThreadEvents(threadId, [
                {
                  id: nextEventId("tc-r"),
                  type: "thread.created",
                  threadId,
                  occurredAt: NOW,
                  payload: makeThreadRow(threadId),
                },
              ]);

              // Idle thread -> started, never steers!
              const r1 = yield* Effect.promise(() =>
                fetch(`${h1.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-idle-1", "Start work")),
                }),
              );
              assert.strictEqual(r1.status, 200);
              firstOutcome = yield* Effect.promise(() => r1.json());
              assert.strictEqual(
                (firstOutcome as { recorded: { state: string } }).recorded.state,
                "started",
              );
              // Verify explicit queue mode (non-steering) & mobile creationSource!
              const cmd1 = h1.dispatchedCommands[0];
              assert.isDefined(cmd1);
              if (cmd1?.type === "message.dispatch") {
                assert.strictEqual(cmd1.dispatchMode.type, "queue_after_active");
                assert.strictEqual(cmd1.explicitQueue, true);
                assert.strictEqual(cmd1.creationSource, "mobile");
              }
              // Verify positive owner_intake stamp written for phone reply.
              assert.strictEqual(
                yield* h1.phoneStore.getOwnerIntake(threadId, MessageId.make("msg-idle-1")),
                "atum_phone",
              );

              // Now thread has an active ("starting") run -> next reply MUST be queued, never steered!
              const r2 = yield* Effect.promise(() =>
                fetch(`${h1.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-busy-2", "Follow up queued")),
                }),
              );
              assert.strictEqual(r2.status, 200);
              const busyOutcome = (yield* Effect.promise(() => r2.json())) as {
                recorded: { state: string };
              };
              assert.strictEqual(busyOutcome.recorded.state, "queued");

              // The current projection cannot prove what happened when the command committed.
              const pruned = yield* Effect.promise(() =>
                fetch(`${h1.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-pruned", "Missing command history")),
                }).then((response) => response.json()),
              );
              assert.strictEqual(
                (pruned as { recorded: { state: string } }).recorded.state,
                "unknown",
              );

              // Simulate crash AFTER native commit and BEFORE Step 3 recorded outcome for msg-crash-3:
              const crashMsgId = "msg-crash-3";
              const crashCmdId = CommandId.make(`phone:${crashMsgId}`);
              const crashText = "Recovered after crash";
              const crashTextSha = sha256Hex(Buffer.from(crashText, "utf8"));
              yield* h1.phoneStore.insertPendingAction({
                key: `${PHONE_ID}:reply:${crashMsgId}`,
                kind: "reply",
                threadId,
                requestId: null,
                bodySha256: sha256Hex(
                  `{"messageId":"${crashMsgId}","textSha256":"${crashTextSha}","thread":"${threadId}"}`,
                ),
                commandId: crashCmdId,
              });
              // Native receipt already exists in DB (events pruned -> should recover with "unknown" without dispatching!).
              yield* h1.receipts.insertIfAbsent({
                commandId: crashCmdId,
                threadId,
                commandType: "message.dispatch",
                acceptedAt: NOW,
                resultSequence: 99,
                status: "accepted",
                error: null,
              });
            }),
          );

          yield* Effect.scoped(
            Effect.gen(function* () {
              const h2 = yield* makeDoorHarness({ dbPath, connector });

              // Equal retry after restart returns stored first outcome without re-dispatching!
              const retryRes = yield* Effect.promise(() =>
                fetch(`${h2.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-idle-1", "Start work")),
                }),
              );
              assert.strictEqual(retryRes.status, 200);
              assert.deepStrictEqual(yield* Effect.promise(() => retryRes.json()), firstOutcome);
              assert.strictEqual(h2.dispatchedCommands.length, 0);

              // Same messageId with CHANGED text after restart -> 409 idempotency_conflict!
              const conflictRes = yield* Effect.promise(() =>
                fetch(`${h2.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-idle-1", "TAMPERED TEXT")),
                }),
              );
              assert.strictEqual(conflictRes.status, 409);
              assert.deepStrictEqual(yield* Effect.promise(() => conflictRes.json()), {
                error: "idempotency_conflict",
              });
              assert.strictEqual(h2.dispatchedCommands.length, 0);

              // Step 1a crash-recovery with pruned events -> returns "unknown" and NEVER re-dispatches!
              const crashRetry = yield* Effect.promise(() =>
                fetch(`${h2.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: replyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-crash-3", "Recovered after crash")),
                }),
              );
              assert.strictEqual(crashRetry.status, 200);
              assert.strictEqual(
                (
                  (yield* Effect.promise(() => crashRetry.json())) as {
                    recorded: { state: string };
                  }
                ).recorded.state,
                "unknown",
              );
              assert.strictEqual(h2.dispatchedCommands.length, 0);

              // Read-only assertion refused on reply endpoint -> 403 purpose_denied!
              const readOnlyHeaders = {
                authorization: `AtumWorkPhone ${makeAssertionJwt({ jti: "jti-ro", purpose: "read", nowSec })}`,
                [WORK_PHONE_CONTRACT_HEADER]: "1",
                "content-type": "application/json",
              };
              const deniedReply = yield* Effect.promise(() =>
                fetch(`${h2.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
                  method: "POST",
                  headers: readOnlyHeaders,
                  body: JSON.stringify(makeReplyBody("msg-denied", "No reply grant")),
                }),
              );
              assert.strictEqual(deniedReply.status, 403);
              assert.deepStrictEqual(yield* Effect.promise(() => deniedReply.json()), {
                error: "purpose_denied",
              });
            }),
          );

          NodeFS.rmSync(tempDir, { recursive: true, force: true });
        }),
      ),
  );

  it.live(
    "gates positive adapter question support end-to-end (Claude multi-select tap order, unmarked ACP form refused, recovered message-mode refused) (§6.9, §9.5)",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const idKey = makeP256KeyPair();
          const apKey = makeP256KeyPair();
          const connector = yield* Effect.acquireRelease(
            Effect.promise(() =>
              startStubDesktopConnector({
                identityKey: idKey.spkiB64u,
                approvalKey: apKey.spkiB64u,
              }),
            ),
            (c) => Effect.promise(() => c.close()),
          );
          const h = yield* makeDoorHarness({ connector });
          yield* h.createProject(PERSONAL_PROJECT, "Personal Repo", "/tmp/personal");

          const threadId = ThreadId.make("t-questions");
          const claudeQReq = RuntimeRequestId.make("req-claude-q");
          const acpQReq = RuntimeRequestId.make("req-acp-q");
          const recoveredQReq = RuntimeRequestId.make("req-recovered-q");

          const multiQuestion: OrchestrationV2UserInputQuestion = {
            id: "q_features",
            header: "Features",
            question: "Select features",
            multiSelect: true,
            options: [
              { label: "Option A", description: "First" },
              { label: "Option B", description: "Second" },
            ],
          };

          const claudeTurnItem: OrchestrationV2TurnItem = {
            id: TurnItemId.make("ti-q-claude"),
            threadId,
            runId: null,
            nodeId: NodeId.make("n-q-1"),
            providerThreadId: null,
            providerTurnId: null,
            nativeItemRef: null,
            parentItemId: null,
            ordinal: 1,
            status: "waiting",
            title: null,
            startedAt: NOW,
            completedAt: null,
            updatedAt: NOW,
            type: "user_input_request",
            requestId: claudeQReq,
            questions: [multiQuestion],
          };
          // Positively marked by Claude adapter!
          attachPhoneQuestionSupport(claudeTurnItem, true);

          const acpTurnItem: OrchestrationV2TurnItem = {
            ...claudeTurnItem,
            id: TurnItemId.make("ti-q-acp"),
            nodeId: NodeId.make("n-q-2"),
            ordinal: 2,
            requestId: acpQReq,
            // NOT marked phoneAnswerable! (ACP form stays Mac-only!)
          };

          const recoveredTurnItem: OrchestrationV2TurnItem = {
            ...claudeTurnItem,
            id: TurnItemId.make("ti-q-rec"),
            nodeId: NodeId.make("n-q-3"),
            ordinal: 3,
            requestId: recoveredQReq,
          };
          attachPhoneQuestionSupport(recoveredTurnItem, true);

          yield* h.writeThreadEvents(threadId, [
            {
              id: nextEventId("tc-q"),
              type: "thread.created",
              threadId,
              occurredAt: NOW,
              payload: makeThreadRow(threadId),
            },
            {
              id: nextEventId("rq-1"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: claudeQReq,
                nodeId: NodeId.make("n-q-1"),
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("tiq-1"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: claudeTurnItem,
            },
            {
              id: nextEventId("rq-2"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: acpQReq,
                nodeId: NodeId.make("n-q-2"),
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status: "pending",
                responseCapability: {
                  type: "live",
                  providerSessionId: ProviderSessionId.make("ps-1"),
                },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("tiq-2"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: acpTurnItem,
            },
            {
              id: nextEventId("rq-3"),
              type: "runtime-request.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: recoveredQReq,
                nodeId: NodeId.make("n-q-3"),
                providerTurnId: null,
                nativeRequestRef: null,
                kind: "user_input",
                status: "pending",
                // Moved to message delivery by recovery!
                responseCapability: { type: "message" },
                createdAt: NOW,
                resolvedAt: null,
              },
            },
            {
              id: nextEventId("tiq-3"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: recoveredTurnItem,
            },
            ...Array.from({ length: 80 }, (_, index): OrchestrationV2DomainEvent => ({
              id: nextEventId("work"),
              type: "turn-item.updated",
              threadId,
              occurredAt: NOW,
              payload: {
                id: TurnItemId.make(`work-${index}`),
                threadId,
                runId: null,
                nodeId: null,
                providerThreadId: null,
                providerTurnId: null,
                nativeItemRef: null,
                parentItemId: null,
                ordinal: index + 4,
                status: "completed",
                title: null,
                startedAt: NOW,
                completedAt: NOW,
                updatedAt: NOW,
                type: "reasoning",
                text: "work after the question",
                streaming: false,
              },
            })),
          ]);

          const nowSec = Math.floor((yield* Clock.currentTimeMillis) / 1000);
          // Detail shows Claude question as answerable, ACP & recovered as review_on_mac!
          const readRes = (yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}`, {
              headers: {
                authorization: `AtumWorkPhone ${makeAssertionJwt({ jti: "jti-rq", purpose: "read", nowSec })}`,
                [WORK_PHONE_CONTRACT_HEADER]: "1",
              },
            }).then((r) => r.json()),
          )) as {
            items: Array<{ id: string; remote: { answer: boolean; reason: string | null } }>;
          };
          const claudeWire = readRes.items.find((i) => i.id === claudeQReq);
          assert.lengthOf(
            readRes.items.filter((i) => i.id === claudeQReq),
            1,
          );
          const acpWire = readRes.items.find((i) => i.id === acpQReq);
          const recWire = readRes.items.find((i) => i.id === recoveredQReq);
          assert.strictEqual(claudeWire?.remote.answer, true);
          assert.isNull(claudeWire?.remote.reason);
          assert.strictEqual(acpWire?.remote.answer, false);
          assert.strictEqual(acpWire?.remote.reason, "review_on_mac");
          assert.strictEqual(recWire?.remote.answer, false);
          assert.strictEqual(recWire?.remote.reason, "review_on_mac");

          const replyHeaders = {
            authorization: `AtumWorkPhone ${makeAssertionJwt({ jti: "jti-ans", purpose: "reply", nowSec })}`,
            [WORK_PHONE_CONTRACT_HEADER]: "1",
            "content-type": "application/json",
          };
          const signAnswer = (requestId: string, answers: Record<string, unknown>) => {
            const answersJson = JSON.stringify(answers);
            const envelope = {
              owner: OWNER_ID,
              mac: { id: MAC_ID, epoch: 1, route: 1 },
              env: ENV_ID,
              phone: { id: PHONE_ID, epoch: 1 },
              thread: threadId,
              request: requestId,
              answersSha256: sha256Hex(Buffer.from(answersJson, "utf8")),
              iat: nowSec,
            };
            const sig = idKey.sign(workPhoneSignedBytes("Answer", envelope));
            return `{"envelope":${JSON.stringify(envelope)},"sig":${JSON.stringify(sig)},"answers":${answersJson}}`;
          };

          // 1. Marked Claude multi-select tapped B then A -> dispatches ["Option B", "Option A"] in tap order!
          const okAns = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${claudeQReq}/answer`,
              {
                method: "POST",
                headers: replyHeaders,
                body: signAnswer(claudeQReq, { q_features: { selected: [1, 0] } }),
              },
            ),
          );
          assert.strictEqual(okAns.status, 200);
          assert.strictEqual(h.dispatchedCommands.length, 1);
          const dispatchedAns = h.dispatchedCommands[0];
          assert.strictEqual(dispatchedAns?.type, "runtime-request.respond");
          if (dispatchedAns?.type === "runtime-request.respond") {
            assert.deepStrictEqual(dispatchedAns.answers, {
              q_features: ["Option B", "Option A"],
            });
          }

          // 2. Unmarked ACP form -> 409 answer_unsupported, NOTHING dispatched!
          const acpAns = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${acpQReq}/answer`,
              {
                method: "POST",
                headers: replyHeaders,
                body: signAnswer(acpQReq, { q_features: { selected: [0] } }),
              },
            ),
          );
          assert.strictEqual(acpAns.status, 409);
          assert.deepStrictEqual(yield* Effect.promise(() => acpAns.json()), {
            error: "answer_unsupported",
          });
          assert.strictEqual(h.dispatchedCommands.length, 1);

          // 3. Marked live request moved to message delivery -> 409 answer_unsupported, NOTHING dispatched!
          const recAns = yield* Effect.promise(() =>
            fetch(
              `${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/requests/${recoveredQReq}/answer`,
              {
                method: "POST",
                headers: replyHeaders,
                body: signAnswer(recoveredQReq, { q_features: { selected: [0] } }),
              },
            ),
          );
          assert.strictEqual(recAns.status, 409);
          assert.deepStrictEqual(yield* Effect.promise(() => recAns.json()), {
            error: "answer_unsupported",
          });
          assert.strictEqual(h.dispatchedCommands.length, 1);

          // 4. Request body > 65,536 bytes -> 413 body_too_large!
          const hugeBody = "x".repeat(70_000);
          const tooLarge = yield* Effect.promise(() =>
            fetch(`${h.baseUrl}${WORK_PHONE_DOOR_PREFIX}/threads/${threadId}/reply`, {
              method: "POST",
              headers: replyHeaders,
              body: hugeBody,
            }),
          );
          assert.strictEqual(tooLarge.status, 413);
        }),
      ),
  );
});
