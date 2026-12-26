import { OrchestratorMcpFailure } from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Wraps McpServer.addTool inside McpHttpServer's toolkit registration to apply Atum metadata overlays centrally.
import { McpSchema, McpServer } from "effect/ai";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";

const ATUM_FEEDBACK_DESCRIPTION =
  "Report T3 Code tool or CLI problems, confusing guidance, missing features, or other product feedback. Paraphrase. Exclude user code and never quote messages, code, files, or names. When asked, open the approval card now. The user chooses whether to include the selected `turns`. Keep conversation text out of the report.";

const HIDDEN_FROM_ATUM_AGENT_TOOLS = new Set<string>(["run_scheduled_task_now"]);

const HIDDEN_FROM_WORK_THREAD_TOOLS = new Set<string>([
  "t3_environment_preferences_update",
  "t3_mcp_server_update",
]);

/** Returns the effective `McpSchema.EnabledWhen` predicate for a tool after Atum Work overlays. */
export const resolveAtumToolEnabledWhen = (
  name: string,
  annotations: Context.Context<never>,
): Context.Service.Shape<typeof McpSchema.EnabledWhen> | undefined => {
  if (HIDDEN_FROM_ATUM_AGENT_TOOLS.has(name)) {
    return McpInvocationContext.hiddenFromAtumAgent;
  }
  if (HIDDEN_FROM_WORK_THREAD_TOOLS.has(name)) {
    return McpInvocationContext.hiddenFromWorkThreads;
  }
  return Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
};

/**
 * Applies Atum Work MCP toolkit metadata overlays (concise `t3_feedback` description and
 * `McpSchema.EnabledWhen` visibility guards) centrally at registration time so upstream toolkit
 * definitions under `apps/server/src/mcp/toolkits/*` stay byte-identical to `v0.1.17`.
 */
export const withAtumToolkitOverlay = Effect.fnUntraced(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const overlaidServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function* (options) {
      const name = options.tool.name;
      const tool =
        name === "t3_feedback"
          ? new McpSchema.Tool({
              ...options.tool,
              description: ATUM_FEEDBACK_DESCRIPTION,
            })
          : options.tool;

      let annotations = options.annotations;
      if (HIDDEN_FROM_ATUM_AGENT_TOOLS.has(name)) {
        annotations = Context.add(
          annotations,
          McpSchema.EnabledWhen,
          McpInvocationContext.hiddenFromAtumAgent,
        );
      }
      if (HIDDEN_FROM_WORK_THREAD_TOOLS.has(name)) {
        annotations = Context.add(
          annotations,
          McpSchema.EnabledWhen,
          McpInvocationContext.hiddenFromWorkThreads,
        );
      }

      // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Delegates back to the already access-checked McpHttpServer McpServer instance.
      return yield* server.addTool({
        ...options,
        tool,
        annotations,
      });
    }),
  });
  return yield* registration.pipe(Effect.provideService(McpServer.McpServer, overlaidServer));
});

/**
 * Guards individual MCP tool handlers for Atum Work policies without modifying upstream handler
 * modules (e.g., preventing Work threads from attaching arbitrary MCP servers via
 * `t3_mcp_server_update`).
 */
export const guardAtumToolHandler = <E>(
  name: string,
  handle: (params: unknown) => Effect.Effect<unknown, E>,
): ((
  params: unknown,
) => Effect.Effect<
  unknown,
  E | OrchestratorMcpFailure,
  McpInvocationContext.McpInvocationContext
>) => {
  if (name !== "t3_mcp_server_update") return handle;
  return (params: unknown) =>
    Effect.gen(function* () {
      const scope = yield* McpInvocationContext.McpInvocationContext;
      if (scope.thread?.workPresentation === true || scope.managedWork === true) {
        return yield* new OrchestratorMcpFailure({
          code: "thread_mcp_attachment_denied",
          message:
            "Work threads must attach MCP servers through the Work thread MCP admission guard.",
        });
      }
      return yield* handle(params);
    });
};
