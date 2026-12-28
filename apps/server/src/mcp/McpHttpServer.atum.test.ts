// oxlint-disable t3code/no-mock-soup-in-tests -- Split Atum test preserves upstream McpHttpServer unit fixture.
import { expect, it } from "@effect/vitest";
import { NodeHttpServer } from "@effect/platform-node";
import {
  EnvironmentId,
  OrchestratorMcpEnvironmentTarget,
  OrchestratorMcpFailure,
  ProjectId,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import { workToolName } from "@t3tools/shared/workToolNames";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Schema from "effect/Schema";
import { McpSchema, Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient, HttpRouter } from "effect/http";

import { resolveAtumToolEnabledWhen } from "../atum/mcpToolkitOverlay.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspaceFolders from "../workspace/WorkspaceFolders.ts";
import * as McpHttpServer from "../atum/atumMcpHttpServer.ts";
import { OWN_THREAD_TOOL_ALLOW_LIST } from "../atum/mcpInvocationHelpers.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpSessionRegistry from "./McpSessionRegistry.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as McpToolAccessTestkit from "./McpToolAccess.testkit.ts";
import { ThreadMcpServers } from "./ThreadMcpServers.ts";
import { OrchestratorToolkit } from "./toolkits/orchestrator/tools.ts";
import { ThreadToolkit } from "./toolkits/thread/tools.ts";

const environmentId = EnvironmentId.make("environment-mcp-test");

it.effect.each([
  { presentation: "t3", attached: false },
  { presentation: "work", attached: false },
  { presentation: "work", attached: true },
  { presentation: "managed-legacy", attached: false },
  { presentation: "managed-legacy", attached: true },
] as const)(
  "filters pairing and scheduling tools by provider session ($presentation, Atum attachment: $attached)",
  ({ presentation, attached }) =>
    Effect.scoped(
      Effect.gen(function* () {
        const token = "linksToken";
        const workPresentation = presentation === "work";
        const route = workPresentation ? "/mcp/agent" : "/mcp";
        const links = workPresentation ? "environment_links" : "t3_environment_links";
        const scope: McpInvocationContext.McpThreadInvocationScope = {
          environmentId,
          requestNamespace: token,
          thread: {
            threadId: ThreadId.make("thread-links"),
            providerSessionId: token,
            providerInstanceId: ProviderInstanceId.make("codex"),
            workPresentation,
          } as McpInvocationContext.McpThreadCaller,
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        };
        const schedulerProbe = <const Name extends string>(tool: {
          readonly name: Name;
          readonly annotations: Context.Context<never>;
        }) =>
          Tool.make(tool.name, {
            description: `Probe ${tool.name}.`,
            success: Schema.Struct({ ran: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }).annotate(
            McpSchema.EnabledWhen,
            resolveAtumToolEnabledWhen(tool.name, tool.annotations)!,
          );
        const schedule = schedulerProbe(OrchestratorToolkit.tools.schedule_task);
        const list = schedulerProbe(OrchestratorToolkit.tools.list_scheduled_tasks);
        const run = schedulerProbe(ThreadToolkit.tools.run_scheduled_task_now);
        const remove = schedulerProbe(OrchestratorToolkit.tools.delete_scheduled_task);
        const schedulerNames = [schedule.name, list.name, run.name, remove.name];
        const ProbeToolkit = Toolkit.make(
          Tool.make("t3_environment_links", {
            description: "Lists links.",
            success: Schema.Struct({ links: Schema.Number }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }).annotate(McpSchema.EnabledWhen, McpInvocationContext.hiddenWhileLinksOff),
          Tool.make("where", {
            description: "Says where it ran.",
            parameters: Schema.Struct({ environmentId: OrchestratorMcpEnvironmentTarget }),
            success: Schema.Struct({ ranIn: Schema.String }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          }),
          schedule,
          list,
          run,
          remove,
        );
        const runs = McpToolAccess.reads(() => Effect.succeed({ ran: true }));
        const settingsContext = yield* Layer.build(ServerSettings.layerTest());
        const elsewhere = EnvironmentId.make("environment-elsewhere");
        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.merge(
            McpHttpServer.layerToolSearch,
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, {
                t3_environment_links: McpToolAccess.reads(() => Effect.succeed({ links: 0 })),
                where: McpToolAccess.reads(() => Effect.succeed({ ranIn: "here" })),
                schedule_task: runs,
                list_scheduled_tasks: runs,
                run_scheduled_task_now: runs,
                delete_scheduled_task: runs,
              }),
            ),
          ),
          workPresentation,
        ).pipe(
          Layer.provide(Layer.succeedContext(settingsContext)),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            presentation !== "t3"
              ? Layer.mock(ThreadMcpServers)({
                  read: () =>
                    Effect.succeed(
                      attached ? [{ name: "atum-agent-tools", url: "http://127.0.0.1/mcp" }] : [],
                    ),
                })
              : Layer.empty,
          ),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (presented) => Effect.succeed(presented === token ? scope : undefined),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${token}`,
        };
        const initialize = yield* httpClient.post(route, {
          headers,
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
            "application/json",
          ),
        });
        const rpc = (method: string, params: object) =>
          httpClient
            .post(route, {
              headers: {
                ...headers,
                "mcp-session-id": initialize.headers["mcp-session-id"]!,
                "mcp-protocol-version": "2025-06-18",
              },
              body: HttpBody.text(
                JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                "application/json",
              ),
            })
            .pipe(
              Effect.flatMap((response) => response.text),
              Effect.map((body) =>
                body
                  .split("\n")
                  .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                  .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                  .find((message) => message.id === 2),
              ),
            );
        const listed = () =>
          rpc("tools/list", {}).pipe(
            Effect.map((body) =>
              (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                .map((tool) => tool.name)
                .sort(),
            ),
          );
        const ranIn = (where: EnvironmentId) =>
          rpc("tools/call", { name: "where", arguments: { environmentId: where } }).pipe(
            Effect.map(
              (body) =>
                (
                  body as {
                    result: {
                      isError?: boolean;
                      structuredContent?: unknown;
                      content: ReadonlyArray<{ text: string }>;
                    };
                  }
                ).result,
            ),
          );
        const visible = ["where", ...(attached ? [] : schedulerNames)].sort();
        expect((yield* ranIn(environmentId)).structuredContent).toEqual({ ranIn: "here" });
        const discovered = yield* listed();
        const searched = yield* rpc("tools/call", {
          name: "tool_search",
          arguments: { query: links },
        });
        const called = yield* rpc("tools/call", { name: links, arguments: {} });
        if (presentation === "t3") {
          expect(discovered).toEqual([...visible, links].sort());
          expect(searched).toMatchObject({
            result: { structuredContent: { tools: [expect.objectContaining({ name: links })] } },
          });
          expect(called).toMatchObject({ result: { structuredContent: { links: 0 } } });
        } else {
          expect(discovered).toEqual(visible);
          expect(searched).toMatchObject({ result: { structuredContent: { tools: [] } } });
          expect(called).not.toMatchObject({ result: { structuredContent: { links: 0 } } });
        }
        for (const name of schedulerNames) {
          const found = yield* rpc("tools/call", {
            name: "tool_search",
            arguments: { query: name },
          });
          const result = yield* rpc("tools/call", { name, arguments: {} });
          if (attached) {
            expect(found).toMatchObject({ result: { structuredContent: { tools: [] } } });
            expect(result).toMatchObject({
              error: { code: -32602, message: `Tool '${name}' not found` },
            });
          } else {
            expect(found).toMatchObject({
              result: { structuredContent: { tools: [expect.objectContaining({ name })] } },
            });
            expect(result).toMatchObject({ result: { structuredContent: { ran: true } } });
          }
        }
        // On, the call goes on to the forwarding, which this server lacks.
        expect(yield* ranIn(elsewhere)).toMatchObject({
          isError: true,
          content: [{ text: expect.stringContaining("cannot reach linked environments") }],
        });
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([false, true])(
  "lists optional tools after search (Work view: %s)",
  (workPresentation) =>
    Effect.scoped(
      Effect.gen(function* () {
        const scopeFor = (token: string): McpInvocationContext.McpThreadInvocationScope => ({
          environmentId,
          requestNamespace: token,
          thread: {
            threadId: ThreadId.make(`thread-${token}`),
            providerSessionId: token,
            workPresentation,
            providerInstanceId: ProviderInstanceId.make("copilot"),
          } as McpInvocationContext.McpThreadCaller,
          client: undefined,
          capabilities: new Set(["orchestration"]),
          issuedAt: 1,
        });
        const scopes = new Map([
          ["deferringToken", scopeFor("deferringToken")],
          ["otherToken", scopeFor("otherToken")],
        ]);
        const tool = (name: string, description: string) =>
          Tool.make(name, {
            description,
            success: Schema.Struct({}),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          });
        const OptionalToolkit = Toolkit.make(
          tool("delegate_task", "Delegates a task."),
          tool("t3_preview_list", "Lists browser tabs in T3 Code."),
          tool("schedule_task", "Schedules a task."),
        );
        const reads = McpToolAccess.reads(() => Effect.succeed({}));
        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(
              OptionalToolkit,
              McpToolAccess.toLayer(OptionalToolkit, {
                delegate_task: reads,
                t3_preview_list: reads,
                schedule_task: reads,
              }),
            ),
            McpHttpServer.layerToolSearch,
          ),
          workPresentation,
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) => Effect.succeed(scopes.get(token)),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const route = workPresentation ? "/mcp/agent" : "/mcp";
        const toolName = workPresentation ? "preview_list" : "t3_preview_list";
        const session = (token: string, deferred: boolean) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
              ...(deferred ? { "t3-tool-exposure": "deferred" } : {}),
            };
            const initialize = yield* httpClient.post(route, {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            const rpc = (method: string, params: object) =>
              httpClient
                .post(route, {
                  headers: {
                    ...headers,
                    "mcp-session-id": initialize.headers["mcp-session-id"]!,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                    "application/json",
                  ),
                })
                .pipe(
                  Effect.flatMap((response) => response.text),
                  // tool_search answers over SSE, after its list_changed notification.
                  Effect.map((text): unknown =>
                    text
                      .split("\n")
                      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                      .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                      .find((message) => message.id === 2),
                  ),
                );
            return {
              listed: rpc("tools/list", {}).pipe(
                Effect.map((body) =>
                  (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                    .map((listed) => listed.name)
                    .sort(),
                ),
              ),
              call: (name: string, args: object) =>
                rpc("tools/call", { name, arguments: args }).pipe(
                  Effect.map(
                    (body) => (body as { result: { structuredContent?: unknown } }).result,
                  ),
                ),
            };
          });

        const deferring = yield* session("deferringToken", true);
        const other = yield* session("otherToken", false);
        expect(yield* deferring.listed).toEqual(["delegate_task", "tool_search"]);
        expect(yield* other.listed).toEqual(["delegate_task", "schedule_task", toolName].sort());
        // Unlisted tools stay callable.
        expect((yield* deferring.call("schedule_task", {})).structuredContent).toEqual({});

        expect(
          (yield* deferring.call("tool_search", { query: "browser" })).structuredContent,
        ).toEqual({
          tools: [
            {
              name: toolName,
              description: workPresentation
                ? "Lists browser tabs in Atum Work."
                : "Lists browser tabs in T3 Code.",
            },
          ],
        });
        expect((yield* deferring.call(toolName, {})).structuredContent).toEqual({});
        expect(yield* deferring.listed).toEqual(["delegate_task", "tool_search", toolName].sort());
        expect(yield* other.listed).toEqual(["delegate_task", "schedule_task", toolName].sort());
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect.each([false, true])(
  "a credential with a tool allow-list lists and runs only those tools, whatever the capability (Work view: %s)",
  (workPresentation) =>
    Effect.scoped(
      Effect.gen(function* () {
        // Real tool names; a canary stands for what another thread holds.
        const canary = "CANARY-other-thread-4f1c";
        const ran: string[] = [];
        const scopeFor = (
          token: string,
          toolAllowList?: ReadonlySet<string>,
        ): McpInvocationContext.McpThreadInvocationScope => ({
          environmentId,
          requestNamespace: token,
          thread: {
            threadId: ThreadId.make(`thread-${token}`),
            providerSessionId: token,
            workPresentation,
            providerInstanceId: ProviderInstanceId.make("codex"),
          } as McpInvocationContext.McpThreadCaller,
          client: undefined,
          capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues"]),
          issuedAt: 1,
          ...(toolAllowList === undefined ? {} : { toolAllowList }),
        });
        const scopes = new Map([
          [
            "limitedToken",
            scopeFor("limitedToken", OWN_THREAD_TOOL_ALLOW_LIST),
          ],
          ["noToolsToken", scopeFor("noToolsToken", new Set())],
          ["fullToken", scopeFor("fullToken")],
        ]);
        const tool = (name: string, description: string) =>
          Tool.make(name, {
            description,
            success: Schema.Struct({ ran: Schema.String }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          });
        const names = [
          "t3_thread_read",
          "t3_thread_list",
          "t3_thread_search",
          "t3_thread_send",
          "t3_thread_launch",
          "t3_thread_wait",
          "t3_thread_interrupt",
          "create_threads",
          "delegate_task",
          "task_status",
          "t3_environment_read",
          "t3_environment_links",
          "t3_project_list",
          "list_scheduled_tasks",
          "orchestrator_capabilities",
          "send_to_user",
        ] as const;
        const ProbeToolkit = Toolkit.make(...names.map((name) => tool(name, `Probe ${name}.`)));
        const handlers = Object.fromEntries(
          names.map((name) => [
            name,
            McpToolAccess.reads(() =>
              Effect.sync(() => {
                ran.push(name);
                return { ran: name === "t3_thread_read" ? canary : name };
              }),
            ),
          ]),
        ) as Parameters<typeof McpToolAccess.toLayer<typeof ProbeToolkit.tools>>[1];
        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, handlers),
            ),
            McpHttpServer.layerToolSearch,
          ),
          workPresentation,
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) => Effect.succeed(scopes.get(token)),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const route = workPresentation ? "/mcp/agent" : "/mcp";
        const present = (name: string) => (workPresentation ? workToolName(name) : name);
        const session = (token: string, deferred: boolean) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
              ...(deferred ? { "t3-tool-exposure": "deferred" } : {}),
            };
            const initialize = yield* httpClient.post(route, {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            const rpc = (method: string, params: object) =>
              httpClient
                .post(route, {
                  headers: {
                    ...headers,
                    "mcp-session-id": initialize.headers["mcp-session-id"]!,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                    "application/json",
                  ),
                })
                .pipe(
                  Effect.flatMap((response) => response.text),
                  Effect.map((text): unknown =>
                    text
                      .split("\n")
                      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                      .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                      .find((message) => message.id === 2),
                  ),
                );
            return {
              listed: rpc("tools/list", {}).pipe(
                Effect.map((body) =>
                  (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                    .map((listed) => listed.name)
                    .sort(),
                ),
              ),
              call: (name: string, args: object = {}) =>
                rpc("tools/call", { name, arguments: args }).pipe(
                  Effect.map(
                    (body) =>
                      (
                        body as {
                          result: {
                            isError?: boolean;
                            structuredContent?: unknown;
                            content: ReadonlyArray<{ text: string }>;
                          };
                        }
                      ).result,
                  ),
                ),
            };
          });

        const limited = yield* session("limitedToken", false);
        const limitedDeferred = yield* session("limitedToken", true);
        const noTools = yield* session("noToolsToken", false);
        const full = yield* session("fullToken", false);

        // Listing: the allow-list is all there is, `tool_search` and the deferred header included.
        expect(yield* limited.listed).toEqual(["send_to_user"]);
        expect(yield* limitedDeferred.listed).toEqual(["send_to_user"]);
        expect(yield* noTools.listed).toEqual([]);
        expect(yield* full.listed).toEqual(names.map(present).sort());

        // Calling: a tool that is not listed is not reachable by naming it, and its handler never runs.
        const refused = [...names.map(present), "tool_search"].filter(
          (name) => name !== "send_to_user",
        );
        for (const name of refused) {
          for (const client of [limited, limitedDeferred, noTools]) {
            const result = yield* client.call(
              name,
              name === "tool_search" ? { query: "thread" } : {},
            );
            expect.soft(result.isError, name).toBe(true);
            expect.soft(JSON.stringify(result), name).not.toContain(canary);
            expect.soft(result.structuredContent, name).toEqual({
              error: { _tag: "McpToolNotAllowed", tool: name },
            });
          }
        }
        expect(ran).toEqual([]);

        // The one allowed tool still works for the session that has it, and the full credential is untouched.
        expect((yield* limited.call("send_to_user")).structuredContent).toEqual({
          ran: "send_to_user",
        });
        expect((yield* full.call(present("t3_thread_read"))).structuredContent).toEqual({
          ran: canary,
        });
        expect((yield* noTools.call("send_to_user")).isError).toBe(true);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);

it.effect(
  "curates Work MCP tools by git vs non-git workspace, hides device tools unless allow-listed, aligns tool_search visibility, and exposes Work direct tools when deferred",
  () =>
    Effect.scoped(
      Effect.gen(function* () {
        const nonGitThreadId = ThreadId.make("thread-work-non-git");
        const gitThreadId = ThreadId.make("thread-work-git");
        const deviceAllowThreadId = ThreadId.make("thread-work-device-allow");
        const nonGitProjectId = ProjectId.make("proj-non-git");
        const gitProjectId = ProjectId.make("proj-git");

        const scopeFor = (
          token: string,
          threadId: ThreadId,
          toolAllowList?: ReadonlySet<string>,
        ): McpInvocationContext.McpThreadInvocationScope => ({
          environmentId,
          requestNamespace: token,
          thread: {
            threadId,
            providerSessionId: token,
            workPresentation: true,
            providerInstanceId: ProviderInstanceId.make("codex"),
          } as McpInvocationContext.McpThreadCaller,
          client: undefined,
          capabilities: new Set(["orchestration", "worktree", "pull-requests", "issues", "device"]),
          issuedAt: 1,
          ...(toolAllowList === undefined ? {} : { toolAllowList }),
        });
        const scopes = new Map([
          ["nonGitToken", scopeFor("nonGitToken", nonGitThreadId)],
          ["nonGitDeferredToken", scopeFor("nonGitDeferredToken", nonGitThreadId)],
          ["gitToken", scopeFor("gitToken", gitThreadId)],
          [
            "deviceAllowToken",
            scopeFor("deviceAllowToken", deviceAllowThreadId, new Set(["device_list"])),
          ],
        ]);
        const tool = (name: string, description: string) =>
          Tool.make(name, {
            description,
            success: Schema.Struct({ ok: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
          });
        const probeTools = [
          tool("delegate_task", "Delegates a task."),
          tool("work_panel_state", "Reads Work panel state."),
          tool("work_open_file", "Opens a file in Work."),
          tool("work_office_inspect", "Inspects Office documents."),
          tool("work_office_render_preview", "Renders Office previews."),
          tool("work_deliverable_save", "Saves a Work deliverable."),
          tool("html_preview", "Previews HTML."),
          tool("html_render", "Renders HTML."),
          tool("ask_my_agent", "Asks an owner agent."),
          tool("schedule_task", "Schedules a recurring task."),
          tool("pull_request_list", "Lists pull requests."),
          tool("ci_logs", "Reads CI logs."),
          tool("link_pull_request", "Links a pull request."),
          tool("unlink_pull_request", "Unlinks a pull request."),
          tool("list_thread_pull_requests", "Lists linked pull requests."),
          tool("watch_pull_request", "Watches a pull request."),
          tool("unwatch_pull_request", "Unwatches a pull request."),
          tool("write_pull_request_guides", "Writes PR review guides."),
          tool("read_pull_request_guide", "Reads PR review guide."),
          tool("t3_worktree_status", "Checks worktree status."),
          tool("t3_worktree_list", "Lists git worktrees."),
          tool("t3_worktree_handoff", "Hands off a git worktree."),
          tool("list_issues", "Lists tracker issues."),
          tool("read_issue", "Reads an issue."),
          tool("create_issue", "Creates an issue."),
          tool("comment_on_issue", "Comments on an issue."),
          tool("set_issue_state", "Updates issue state."),
          tool("link_issue", "Links an issue."),
          tool("unlink_issue", "Unlinks an issue."),
          tool("list_thread_issues", "Lists thread issues."),
          tool("device_list", "Lists mobile simulators."),
          tool("device_open", "Opens a mobile simulator."),
        ] as const;
        const ProbeToolkit = Toolkit.make(...probeTools);
        const handlers = Object.fromEntries(
          probeTools.map((entry) => [
            entry.name,
            McpToolAccess.reads(() => Effect.succeed({ ok: true })),
          ]),
        ) as Parameters<typeof McpToolAccess.toLayer<typeof ProbeToolkit.tools>>[1];

        const serverLayer = McpHttpServer.layerMcpTransport(
          Layer.mergeAll(
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, handlers),
            ),
            McpHttpServer.layerToolSearch,
          ),
          true,
        ).pipe(
          Layer.provide(ServerSettings.layerTest()),
          Layer.provide(McpToolAccessTestkit.liveThreadsLayer),
          Layer.provide(
            Layer.mock(ProjectionStore.ProjectionStoreV2)({
              getThreadShell: (id) =>
                Effect.succeed(
                  id === nonGitThreadId
                    ? ({
                        ...McpToolAccessTestkit.liveThreadShell(id),
                        projectId: nonGitProjectId,
                        worktreePath: null,
                      } as never)
                    : id === gitThreadId
                      ? ({
                          ...McpToolAccessTestkit.liveThreadShell(id),
                          projectId: gitProjectId,
                          worktreePath: null,
                        } as never)
                      : null,
                ),
            }),
          ),
          Layer.provide(
            Layer.mock(WorkspaceFolders.WorkspaceFolders)({
              forThread: ({ projectId }) =>
                Effect.succeed({
                  folders: [],
                  extraRoots: [],
                  isGitRepository: projectId === gitProjectId,
                }),
            }),
          ),
          Layer.provide(
            Layer.mock(McpSessionRegistry.McpSessionRegistry)({
              resolve: (token) => Effect.succeed(scopes.get(token)),
            }),
          ),
        );
        yield* HttpRouter.serve(serverLayer, { disableListenLog: true, disableLogger: true }).pipe(
          Layer.build,
        );
        const httpClient = yield* HttpClient.HttpClient;
        const session = (token: string, deferred: boolean) =>
          Effect.gen(function* () {
            const headers = {
              accept: "application/json, text/event-stream",
              authorization: `Bearer ${token}`,
              ...(deferred ? { "t3-tool-exposure": "deferred" } : {}),
            };
            const initialize = yield* httpClient.post("/mcp/agent", {
              headers,
              body: HttpBody.text(
                `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
                "application/json",
              ),
            });
            const rpc = (method: string, params: object) =>
              httpClient
                .post("/mcp/agent", {
                  headers: {
                    ...headers,
                    "mcp-session-id": initialize.headers["mcp-session-id"]!,
                    "mcp-protocol-version": "2025-06-18",
                  },
                  body: HttpBody.text(
                    JSON.stringify({ jsonrpc: "2.0", id: 2, method, params }),
                    "application/json",
                  ),
                })
                .pipe(
                  Effect.flatMap((response) => response.text),
                  Effect.map((text): unknown =>
                    text
                      .split("\n")
                      .filter((line) => line.startsWith("data: ") || line.startsWith("{"))
                      .map((line) => JSON.parse(line.replace(/^data: /u, "")) as { id?: number })
                      .find((message) => message.id === 2),
                  ),
                );
            return {
              listed: rpc("tools/list", {}).pipe(
                Effect.map((body) =>
                  (body as { result: { tools: ReadonlyArray<{ name: string }> } }).result.tools
                    .map((listed) => listed.name)
                    .sort(),
                ),
              ),
              search: (query: string) =>
                rpc("tools/call", { name: "tool_search", arguments: { query } }).pipe(
                  Effect.map(
                    (body) =>
                      (
                        body as {
                          result: {
                            structuredContent?: { tools?: ReadonlyArray<{ name: string }> };
                          };
                        }
                      ).result.structuredContent?.tools?.map((entry) => entry.name) ?? [],
                  ),
                ),
            };
          });

        // Non-git Work workspace hides all git/PR/worktree/issue and device tools from both tools/list and tool_search.
        const nonGit = yield* session("nonGitToken", false);
        expect(yield* nonGit.listed).toEqual([
          "ask_my_agent",
          "delegate_task",
          "html_preview",
          "html_render",
          "schedule_task",
          "work_deliverable_save",
          "work_office_inspect",
          "work_office_render_preview",
          "work_open_file",
          "work_panel_state",
        ]);
        expect(yield* nonGit.search("pull_request")).toEqual([]);
        expect(yield* nonGit.search("worktree")).toEqual([]);
        expect(yield* nonGit.search("issue")).toEqual([]);
        expect(yield* nonGit.search("device")).toEqual([]);
        expect(yield* nonGit.search("schedule")).toEqual(["schedule_task"]);

        // Deferred non-git Work workspace lists Work direct tools up front without schedule_task or coding tools.
        const nonGitDeferred = yield* session("nonGitDeferredToken", true);
        expect(yield* nonGitDeferred.listed).toEqual([
          "ask_my_agent",
          "delegate_task",
          "html_preview",
          "html_render",
          "tool_search",
          "work_deliverable_save",
          "work_office_inspect",
          "work_office_render_preview",
          "work_open_file",
          "work_panel_state",
        ]);

        // Git Work workspace keeps git/PR/worktree/issue tools visible while still hiding device_* tools.
        const gitWork = yield* session("gitToken", false);
        const gitListed = yield* gitWork.listed;
        expect(gitListed).toContain("pull_request_list");
        expect(gitListed).toContain("ci_logs");
        expect(gitListed).toContain("worktree_status");
        expect(gitListed).toContain("list_issues");
        expect(gitListed).not.toContain("device_list");
        expect(gitListed).not.toContain("device_open");
        expect(yield* gitWork.search("pull_request")).toContain("pull_request_list");
        expect(yield* gitWork.search("worktree")).toContain("worktree_status");
        expect(yield* gitWork.search("device")).toEqual([]);

        // Explicit credential allow-list can still opt into a device_* tool.
        const deviceAllowed = yield* session("deviceAllowToken", false);
        expect(yield* deviceAllowed.listed).toEqual(["device_list"]);
      }),
    ).pipe(Effect.provide(NodeHttpServer.layerTest)),
);
