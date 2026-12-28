// oxlint-disable t3code/no-mock-soup-in-tests -- Split Atum test preserves upstream OrchestratorMcpService unit fixture.
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import {
  CommandId,
  EnvironmentId,
  RunId,
  ThreadId,
  type ExecutionEnvironmentDescriptor,
  type OrchestrationV2ThreadShell,
} from "@t3tools/contracts";
import { formatThreadLink, hostedThreadLink } from "@t3tools/shared/threadLinks";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import * as ThreadLaunchService from "../orchestration-v2/ThreadLaunchService.ts";
import * as ThreadManagementService from "../orchestration-v2/ThreadManagementService.ts";
import * as RemoteDelegation from "../peer/RemoteDelegation.ts";
import * as ProjectService from "../project/ProjectService.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ProviderRegistry from "../provider/ProviderRegistry.ts";
import * as ScheduledTaskService from "../scheduledTasks/ScheduledTaskService.ts";
import * as SecretRequests from "../secrets/SecretRequests.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as GitVcsDriver from "../vcs/GitVcsDriver.ts";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import { idleThreadProjection, liveThreadShell } from "./McpToolAccess.testkit.ts";
import { wrapOrchestratorMcpServiceForAtum } from "../atum/orchestratorMcpWrapper.ts";
import * as OrchestratorMcpService from "./OrchestratorMcpService.ts";
import * as ThreadMcpServers from "./ThreadMcpServers.ts";

const defaultEnvDescriptor: ExecutionEnvironmentDescriptor = {
  environmentId: EnvironmentId.make("environment:mcp-service-atum-test"),
  label: "MCP Test",
  platform: { os: "linux", arch: "x64" },
  serverVersion: "0.0.0-test",
  capabilities: {
    repositoryIdentity: true,
    mcpModeLimitHeader: true,
    linkFence: true,
  },
};

const layerMcpSupportBase = McpToolkitSupport.makeMcpTestBaseLayer({
  prefix: "t3-mcp-service-support-atum-",
  name: "mcp-service-support-atum",
  environmentDescriptor: defaultEnvDescriptor,
});

it.layer(layerMcpSupportBase)("OrchestratorMcpService thread lookup (Atum)", (it) => {
  const bareId = ThreadId.make("5d0b4a3e-8c1f-4a52-9d37-2f6c7e1b9a04");
  const launched = liveThreadShell(ThreadId.make(`mcp:${bareId}`));
  const deletedLaunched = { ...launched, deletedAt: DateTime.makeUnsafe("2026-10-05T00:00:00Z") };
  const client: McpInvocationScope = {
    environmentId: EnvironmentId.make("environment:thread-lookup"),
    requestNamespace: "client:thread-lookup",
    thread: undefined,
    client: { sessionId: "thread-lookup", label: "Claude Code", access: "full-access" },
    linkedEnvironments: false,
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const service = (
    shells: ReadonlyArray<OrchestrationV2ThreadShell>,
    sent: Ref.Ref<number>,
    overrides: Partial<ThreadManagementService.ThreadManagementService["Service"]> = {},
  ) =>
    wrapOrchestratorMcpServiceForAtum(OrchestratorMcpService.layer).pipe(
      Layer.provide(
        Layer.mergeAll(
          NodeServices.layer,
          NodeCrypto.layer,
          Layer.mock(ThreadManagementService.ThreadManagementService)({
            getThreadShell: (threadId) =>
              Effect.succeed(shells.find((shell) => shell.id === threadId) ?? null),
            sendToThread: () => Ref.update(sent, (count) => count + 1).pipe(Effect.as({} as never)),
            ...overrides,
          }),
          ServerSettings.layerTest(),
          Layer.mock(ProviderRegistry.ProviderRegistry)({ getProviders: Effect.succeed([]) }),
          Layer.mock(ProviderAdapterRegistry.ProviderAdapterRegistryV2)({
            list: () => Effect.succeed([]),
          }),
          Layer.mock(ProjectService.ProjectService)({ getById: () => Effect.succeedNone }),
          Layer.mock(SecretRequests.SecretRequests)({}),
          Layer.mock(RemoteDelegation.RemoteDelegation)({}),
          Layer.mock(ScheduledTaskService.ScheduledTaskService)({}),
          Layer.mock(ThreadLaunchService.ThreadLaunchService)({}),
          Layer.mock(GitVcsDriver.GitVcsDriver)({}),
        ),
      ),
    );
  const failuresFor = (shells: ReadonlyArray<OrchestrationV2ThreadShell>) =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        const read = yield* mcp.readThread(client, { threadId: bareId }).pipe(Effect.flip);
        const send = yield* mcp
          .sendToThread(client, { threadId: bareId, message: "hello" })
          .pipe(Effect.flip);
        const wait = yield* mcp.waitForThread(client, { threadId: bareId }).pipe(Effect.flip);
        return { read, send, wait, sends: yield* Ref.get(sent) };
      }).pipe(Effect.provide(service(shells, sent)));
    });

  it.effect("points a bare uuid at the mcp: thread it belongs to", () =>
    Effect.gen(function* () {
      const { read, send, wait, sends } = yield* failuresFor([launched]);
      for (const error of [read, send, wait]) {
        assert.equal(error.code, "thread_not_found");
        assert.include(error.message, `mcp:${bareId}`);
      }
      assert.equal(sends, 0);
    }),
  );

  it.effect("rotates a relay attachment before sending without dispatching the credential", () =>
    Effect.gen(function* () {
      const origin = new URL("https://example.test");
      const thread = { ...launched, activeRunId: null };
      const servers = [{ name: "relay", url: new URL("/tools", origin).href, headersRef: "relay" }];
      const changedServers = [{ ...servers[0]!, toolTimeoutMs: 7_200_000 }];
      const shell = yield* Ref.make<OrchestrationV2ThreadShell>({
        ...thread,
        activeRunId: RunId.make("active-relay-run"),
      });
      const scope = (value: string): McpInvocationScope =>
        ({
          ...client,
          threadMcpAuthorization: ThreadMcpServers.authorizationReferences(
            `{"relay":"Bearer ${value}"}`,
          )!,
        }) as McpInvocationScope;
      yield* Effect.gen(function* () {
        const relay = yield* ThreadMcpServers.ThreadMcpServers;
        const sent = yield* Ref.make(0);
        const initial = yield* relay.around(
          {
            scope: scope("synthetic-launch"),
            commandId: CommandId.make("fixture-launch"),
            threadId: thread.id,
            launch: true,
            servers,
          },
          relay.read(thread.id),
        );
        yield* Effect.gen(function* () {
          const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
          const update = (mcpServers: typeof servers, freshContext?: true) =>
            mcp.sendToThread(scope("synthetic-send"), {
              threadId: thread.id,
              message: "Follow up",
              clientRequestId: "update-attachment",
              mcpServers,
              ...(freshContext === undefined ? {} : { freshContext }),
            } as Parameters<typeof mcp.sendToThread>[1]);
          const busy = yield* update(servers).pipe(Effect.flip);
          assert.equal(busy.code, "thread_mcp_update_busy");
          yield* Ref.set(shell, thread);
          const fresh = yield* update(changedServers).pipe(Effect.flip);
          assert.equal(fresh.code, "thread_mcp_fresh_context_required");
          assert.deepEqual(yield* relay.read(thread.id), initial);
          assert.equal(yield* Ref.get(sent), 0);

          const result = yield* mcp.sendToThread(scope("synthetic-send"), {
            threadId: thread.id,
            message: "Follow up",
            clientRequestId: "turn-2",
            mcpServers: servers,
          } as Parameters<typeof mcp.sendToThread>[1]);
          assert.equal(result.runId, "fixture-run");
          assert.deepEqual(yield* relay.read(thread.id), initial);
          yield* update(changedServers, true);
          assert.equal((yield* relay.read(thread.id))[0]?.toolTimeoutMs, 7_200_000);
          assert.equal(yield* Ref.get(sent), 2);
        }).pipe(
          Effect.provide(
            service([thread], sent, {
              getThreadShell: () => Ref.get(shell),
              getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(thread)),
              sendToThread: (input) =>
                Ref.update(sent, (count) => count + 1).pipe(
                  Effect.map(() => {
                    assert.notProperty(input, "mcpServers");
                    assert.notInclude(JSON.stringify(input), "synthetic-send");
                    return {
                      run: { id: RunId.make("fixture-run"), status: "queued" },
                      delivery: "queued",
                    } as unknown as ThreadManagementService.ThreadManagementSendResult;
                  }),
                ),
            }),
          ),
        );
      }).pipe(Effect.provide(ThreadMcpServers.layer(new Set([origin.origin]))));
    }),
  );

  it.effect("points a pasted thread link at the thread it names", () =>
    Effect.gen(function* () {
      const delegated = liveThreadShell(ThreadId.make("thread:delegated-task:command%3Amcp%3Aabc"));
      const ref = { environmentId: client.environmentId, threadId: delegated.id };
      const sent = yield* Ref.make(0);
      yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        for (const link of [
          `t3-thread://v2/${ref.environmentId}/${ref.threadId}`,
          formatThreadLink(ref, "Delegated task"),
          hostedThreadLink(ref),
        ]) {
          const read = yield* mcp
            .readThread(client, { threadId: ThreadId.make(link) })
            .pipe(Effect.flip);
          assert.equal(read.code, "thread_not_found");
          assert.include(read.message, `\`${delegated.id}\``);
          assert.include(read.message, "is a thread link");
          assert.notInclude(read.message, "no longer available");
        }
      }).pipe(Effect.provide(service([delegated], sent)));
    }),
  );

  it.effect("keeps the plain message for an id that matches nothing", () =>
    Effect.gen(function* () {
      const { read, send, wait } = yield* failuresFor([]);
      assert.equal(read.code, "thread_not_found");
      assert.equal(read.message, `Thread ${bareId} is no longer available.`);
      assert.equal(send.code, "thread_not_found");
      assert.equal(send.message, `Thread ${bareId} was not found.`);
      assert.equal(wait.code, "thread_not_found");
      assert.equal(wait.message, send.message);
    }),
  );

  it.effect("does not name an mcp: thread that was deleted", () =>
    Effect.gen(function* () {
      const { read, send, wait } = yield* failuresFor([deletedLaunched]);
      assert.equal(read.message, `Thread ${bareId} is no longer available.`);
      assert.equal(send.message, `Thread ${bareId} was not found.`);
      assert.equal(wait.message, send.message);
    }),
  );

  it.effect("tells an agent steering a finished thread to start a new turn instead", () =>
    Effect.gen(function* () {
      const sent = yield* Ref.make(0);
      return yield* Effect.gen(function* () {
        const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
        for (const mode of ["steer", "restart"] as const) {
          const error = yield* mcp
            .sendToThread(client, { threadId: launched.id, message: "hello", mode })
            .pipe(Effect.flip);
          assert.equal(error.code, "thread_not_sendable");
          assert.include(error.message, 'mode: "auto"');
          assert.include(error.message, '"queue"');
        }
      }).pipe(
        Effect.provide(
          service([launched], sent, {
            getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(launched)),
            sendToThread: (input) =>
              Effect.fail(
                new ThreadManagementService.ThreadManagementNoSteerableRunError({
                  threadId: input.threadId,
                  mode: input.mode === "restart" ? "restart" : "steer",
                }),
              ),
          }),
        ),
      );
    }),
  );

  it.effect("records the linked environment's thread that sent a message", () =>
    Effect.gen(function* () {
      const target = liveThreadShell(ThreadId.make("thread:target"));
      const sender = {
        environmentId: EnvironmentId.make("environment:a"),
        threadId: ThreadId.make("thread:orc"),
        title: "orc lead",
      };
      const linked = (senderThread?: typeof sender): McpInvocationScope => ({
        ...client,
        client: {
          sessionId: "link-a",
          label: "A",
          access: "full-access",
          linked: true,
          ...(senderThread === undefined ? {} : { senderThread }),
        },
      });
      const sendAs = (scope: McpInvocationScope) =>
        Effect.gen(function* () {
          const inputs: Array<ThreadManagementService.ThreadManagementSendInput> = [];
          const sent = yield* Ref.make(0);
          yield* Effect.gen(function* () {
            const mcp = yield* OrchestratorMcpService.OrchestratorMcpService;
            yield* mcp.sendToThread(scope, { threadId: target.id, message: "hello" });
          }).pipe(
            Effect.provide(
              service([target], sent, {
                getProjectThreadRecords: () => Effect.succeed(idleThreadProjection(target)),
                sendToThread: (input) => {
                  inputs.push(input);
                  return Effect.succeed({
                    run: { id: RunId.make("run:sent"), status: "running" },
                    delivery: "started",
                  } as never);
                },
              }),
            ),
          );
          return inputs[0];
        });

      const fromLink = yield* sendAs(linked(sender));
      assert.deepStrictEqual(fromLink?.linkedSender, sender);
      assert.isUndefined(fromLink?.senderThreadId);
      assert.isUndefined((yield* sendAs(linked()))?.linkedSender);
    }),
  );
});
