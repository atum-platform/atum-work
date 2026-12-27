// oxlint-disable effecttsgo/node-builtin-import -- Temporary workspace/symlink setup for realpath containment and pinned-cwd tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  CommandId,
  CompanyWorkBinding,
  EnvironmentId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as EventSink from "../orchestration-v2/EventSink.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RunFinalizationService from "../orchestration-v2/RunFinalizationService.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ManagedProjectFolders from "../project/ManagedProjectFolders.ts";
import { makeWorkPanelBroker } from "../project/WorkPanelBroker.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as AuthSessions from "../persistence/AuthSessions.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as CompanyMode from "./company/companyMode.ts";
import {
  AtumPendingDesktopPeerGrantId,
  DesktopPeerSessionManager,
  wrapSessionStoreForAtum,
} from "./desktopPeer/sessionStoreWrapper.ts";
import { DesktopPeerUnavailableError } from "./desktopPeer/protocol.ts";
import {
  clearPinnedRunDeliverable,
  getPinnedRunDeliverable,
  recordPinnedRunDeliverable,
} from "./workRunExecutionWrapper.ts";
import {
  WorkArtifactRetitler,
  wrapRunFinalizationForWorkDeliverables,
} from "./workRunFinalizationWrapper.ts";
import { wrapThreadLaunchServiceForAtum } from "./workThreadLaunchWrapper.ts";

const makeTempDir = (prefix: string) => NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));

describe("Wave 6 wrapper lifecycle invariants", () => {
  it.effect(
    "Invariant 1: settles Work deliverables against run-pinned cwd/runId even if thread moves later",
    () =>
      Effect.gen(function* () {
        const pinnedDir = makeTempDir("atum-w6-pinned-cwd-");
        const movedDir = makeTempDir("atum-w6-moved-cwd-");
        const runId = RunId.make("run:w6-pinned-1");
        const threadId = ThreadId.make("thread:w6-pinned-1");
        const prevEnv = process.env.T3CODE_WORK_DELIVERABLES;
        process.env.T3CODE_WORK_DELIVERABLES = "1";
        try {
          // Place a markdown deliverable ONLY in the run's pinned cwd (not in movedDir).
          NodeFS.writeFileSync(
            NodePath.join(pinnedDir, "summary.md"),
            "# Pinned Run Summary\n\nContent written during run.\n",
          );
          recordPinnedRunDeliverable({
            threadId,
            runId,
            cwd: pinnedDir,
            workOutput: {
              artifactId: "artifact-pinned-1",
              formats: ["md"],
              context: { key: "work_deliverable", text: "summary" },
            } as never,
          });
          assert.isDefined(getPinnedRunDeliverable(runId));

          const retitled: Array<{ readonly threadId: ThreadId; readonly artifactTitle: string }> =
            [];
          const wrappedLayer = wrapRunFinalizationForWorkDeliverables(
            Layer.mock(RunFinalizationService.RunFinalizationService)({
              finalize: () => Effect.void,
            }),
          ).pipe(
            Layer.provide(
              Layer.mock(ProjectionStore.ProjectionStoreV2)({
                getRun: () =>
                  Effect.succeed({
                    id: runId,
                    threadId,
                    status: "completed",
                    workDeliverableId: undefined,
                    workDeliverableFormat: undefined,
                  } as never),
                getCheckpointRefresh: () =>
                  Effect.succeed({
                    scopes: [{ id: "scope-1", cwd: movedDir }],
                  } as never),
              }),
            ),
            Layer.provide(
              Layer.mergeAll(
                Layer.mock(EventSink.EventSinkV2)({ write: () => Effect.succeed([]) }),
                Layer.succeed(
                  IdAllocator.IdAllocatorV2,
                  {} as unknown as IdAllocator.IdAllocatorV2["Service"],
                ),
              ),
            ),
            Layer.provide(
              Layer.succeed(WorkArtifactRetitler, {
                retitle: (input) =>
                  Effect.sync(() => {
                    retitled.push(input);
                    return true;
                  }),
              }),
            ),
          );

          const finalizer = yield* RunFinalizationService.RunFinalizationService.pipe(
            Effect.provide(wrappedLayer),
          );
          yield* finalizer
            .finalize({
              threadId,
              runId,
              scopeId: "scope-1" as never,
            } as never)
            .pipe(Effect.provide(NodeServices.layer));

          // Pinned entry is cleared after settlement so map never leaks.
          assert.isUndefined(getPinnedRunDeliverable(runId));
        } finally {
          clearPinnedRunDeliverable(runId);
          if (prevEnv === undefined) delete process.env.T3CODE_WORK_DELIVERABLES;
          else process.env.T3CODE_WORK_DELIVERABLES = prevEnv;
          NodeFS.rmSync(pinnedDir, { recursive: true, force: true });
          NodeFS.rmSync(movedDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "Invariant 2 & 4: rolls back atomic session issue when desktop-peer bind fails with DesktopPeerUnavailableError (503)",
    () =>
      Effect.gen(function* () {
        const fakePeerManager = Layer.succeed(DesktopPeerSessionManager, {
          bindSession: () => Effect.fail(new DesktopPeerUnavailableError()),
          validateProof: () => Effect.void,
          revokeBySession: () => Effect.void,
        } as unknown as DesktopPeerSessionManager["Service"]);

        const layer = wrapSessionStoreForAtum(
          SessionStore.layer.pipe(
            Layer.provide(AuthSessions.layer),
            Layer.provide(ServerSecretStore.layer),
          ),
        ).pipe(
          Layer.provide(fakePeerManager),
          Layer.provide(SqlitePersistence.layerMemory),
          Layer.provide(
            Layer.succeed(ServerEnvironment.ServerEnvironmentIdentity, {
              getEnvironmentId: Effect.succeed(EnvironmentId.make("w6-peer-env")),
            }),
          ),
          Layer.provide(ServerConfig.layerTest(process.cwd(), { prefix: "atum-w6-peer-" })),
          Layer.provide(NodeServices.layer),
          Layer.provide(NodeCrypto.layer),
        );

        yield* Effect.gen(function* () {
          const store = yield* SessionStore.SessionStore;
          const exit = yield* store
            .issue({
              subject: "desktop-peer-test",
              method: "bearer-access-token",
            })
            .pipe(
              Effect.provideService(AtumPendingDesktopPeerGrantId, "grant-fail-503"),
              Effect.exit,
            );
          assert.isTrue(Exit.isFailure(exit));
          // Confirm no orphaned session remained in auth_sessions after rolled-back transaction.
          const listed = yield* store.listActive();
          assert.strictEqual(listed.length, 0);
        }).pipe(Effect.provide(layer));
      }).pipe(Effect.scoped),
  );

  it.effect(
    "Invariant 3: ThreadLaunch wrapper enforces fresh realpath company root check on symlinked worktree escape",
    () =>
      Effect.gen(function* () {
        const companyRoot = makeTempDir("atum-w6-company-root-");
        const outsideDir = makeTempDir("atum-w6-outside-");
        const escapeLink = NodePath.join(companyRoot, "escape-worktree");
        NodeFS.symlinkSync(outsideDir, escapeLink);
        try {
          const canonicalCompanyRoot = NodeFS.realpathSync(companyRoot);
          const companyModeLayer = Layer.succeed(CompanyMode.CompanyMode, {
            isCompanyMode: true,
            active: {
              workspaceRoot: companyRoot,
              canonicalWorkspaceRoot: canonicalCompanyRoot,
              boundProjectId: ProjectId.make("proj:company"),
              binding: {
                companyId: "company-1",
                workspaceId: "ws-1",
                environmentId: "env-1",
                deviceId: "dev-1",
              } as unknown as CompanyWorkBinding,
              designation: { epoch: 1 },
            } as unknown as NonNullable<CompanyMode.CompanyMode["Service"]["active"]>,
          });

          const launchLayer = wrapThreadLaunchServiceForAtum(
            Layer.mock(ThreadLaunchService.ThreadLaunchService)({
              launch: () => Effect.die("must not reach upstream launch on symlink escape"),
            }),
          ).pipe(
            Layer.provide(
              Layer.mock(ManagedProjectFolders.ManagedProjectFolders)({
                namedProjectsRoot: "/tmp",
                isScratchProject: () => Effect.succeed(false),
              }),
            ),
            Layer.provide(companyModeLayer),
            Layer.provide(NodeServices.layer),
          );

          const launches = yield* ThreadLaunchService.ThreadLaunchService.pipe(
            Effect.provide(launchLayer),
          );
          const exit = yield* launches
            .launch({
              commandId: CommandId.make("cmd:w6-escape"),
              projectId: ProjectId.make("proj:company"),
              title: "Escape attempt",
              modelSelection: {
                instanceId: ProviderInstanceId.make("atum-managed"),
                model: "atum-managed:nguyet-thuc",
              },
              runtimeMode: "auto",
              interactionMode: "default",
              workspaceStrategy: {
                type: "existing_worktree",
                worktreePath: escapeLink,
              },
              createdBy: "user",
              creationSource: "web",
            })
            .pipe(Effect.exit);
          assert.isTrue(Exit.isFailure(exit));
        } finally {
          NodeFS.rmSync(companyRoot, { recursive: true, force: true });
          NodeFS.rmSync(outsideDir, { recursive: true, force: true });
        }
      }),
  );

  it.effect(
    "Win 3: WorkPanelBroker fails fast pending flush deferreds immediately on disconnectConnection",
    () =>
      Effect.gen(function* () {
        const broker = yield* makeWorkPanelBroker({});
        const threadId = ThreadId.make("thread:w6-broker-disconnect");
        const stream = yield* broker.connect("conn-1", {
          threadId,
          windowId: "win-1",
          openFiles: [
            {
              relativePath: "draft.md",
              dirty: true,
              editorVersion: 1,
              editorInstanceId: "ed-1",
            },
          ],
        });
        const drainFiber = yield* Stream.runDrain(stream).pipe(Effect.forkChild);

        const flushFiber = yield* broker
          .requestFlush({
            threadId,
            relativePath: "draft.md",
            timeoutMs: 30_000,
          })
          .pipe(Effect.forkChild);

        // Yield once so requestFlush registers its pending deferred, then disconnect immediately.
        yield* Effect.yieldNow;
        yield* broker.disconnectConnection("conn-1");

        const outcome = yield* Fiber.join(flushFiber);
        assert.strictEqual(outcome.ok, false);
        if (!outcome.ok) {
          assert.strictEqual(outcome.reason, "disconnected");
        }
        yield* Fiber.interrupt(drainFiber);
      }),
  );
});
