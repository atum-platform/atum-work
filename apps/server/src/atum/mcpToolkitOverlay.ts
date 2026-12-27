import {
  McpTurnAttachments,
  OrchestratorMcpFailure,
  OrchestratorMcpThreadReadResult,
  OrchestratorMcpThreadServers,
  OrchestratorMcpThreadTimelineItem,
  OrchestratorMcpThreadWaitFinalMessage,
  OrchestratorMcpThreadWaitResult,
  PeerLinkError,
} from "@t3tools/contracts";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Wraps McpServer.addTool inside McpHttpServer's toolkit registration to apply Atum metadata overlays centrally.
import { McpSchema, McpServer, type Tool, Toolkit } from "effect/ai";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import { ProjectToolkit } from "../mcp/toolkits/project/tools.ts";
import * as PeerForwarding from "../peer/PeerForwarding.ts";
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  enrichThreadReadResultMedia,
  enrichThreadWaitResultMedia,
  McpThreadMessageMediaSchema,
} from "./mcpThreadMedia.ts";

const ATUM_OMITTED_ADVERTISED_INPUT_PROPERTIES: Readonly<Record<string, ReadonlySet<string>>> = {
  t3_thread_launch: new Set([
    "hidden",
    "unattended",
    "unattendedAgentTools",
    "mcpServers",
    "cloudBrowserRelay",
  ]),
  t3_thread_send: new Set([
    "attachments",
    "mcpServers",
    "cloudBrowserRelay",
    "ensureModelSelection",
    "returnNextPosition",
  ]),
  t3_thread_wait: new Set(["wakeOnInterimAfterPosition", "includeInterims", "includeFinalMessage"]),
};

/**
 * Marker the Atum platform relay looks for in the `t3_thread_launch` description
 * before it sends a `work-learning-v1:` launch.
 */
const ATUM_THREAD_LAUNCH_SUFFIX = " Relay via work-learning-v1.";

/**
 * Keeps the programmatic input properties and the `work-learning-v1` marker in `tools/list`.
 * The Atum platform relay refuses to launch without them, so the non-Work `/mcp` transport
 * turns this on. Off for the Work agent view and the upstream context budget.
 */
export const AtumAdvertiseProgrammaticMcpFields = Context.Reference<boolean>(
  "atum/mcp/AtumAdvertiseProgrammaticMcpFields",
  { defaultValue: () => false },
);

const pruneAdvertisedInputSchema = (toolName: string, inputSchema: unknown): unknown => {
  const omit = ATUM_OMITTED_ADVERTISED_INPUT_PROPERTIES[toolName];
  if (omit === undefined || typeof inputSchema !== "object" || inputSchema === null) {
    return inputSchema;
  }
  const record = inputSchema as Record<string, unknown>;
  const properties = record.properties;
  if (typeof properties !== "object" || properties === null || Array.isArray(properties)) {
    return inputSchema;
  }
  let changed = false;
  const nextProperties: Record<string, unknown> = {};
  for (const [key, value] of Object.entries(properties as Record<string, unknown>)) {
    if (omit.has(key)) {
      changed = true;
      continue;
    }
    nextProperties[key] = value;
  }
  if (!changed) return inputSchema;
  return {
    ...record,
    properties: nextProperties,
  };
};

const HIDDEN_FROM_ATUM_AGENT_TOOLS = new Set<string>([
  "run_scheduled_task_now",
  "schedule_task",
  "list_scheduled_tasks",
  "delete_scheduled_task",
]);

const HIDDEN_FROM_WORK_THREAD_TOOLS = new Set<string>([
  "t3_environment_preferences_update",
  "t3_mcp_server_update",
]);

const HIDDEN_OUTSIDE_WORK_THREAD_TOOLS = new Set<string>([
  "work_panel_state",
  "work_open_file",
  "work_commit_file",
  "work_live_edit",
  "work_office_inspect",
  "work_office_render_preview",
  "work_deliverable_save",
]);

export const AtumThreadLaunchParameters = Schema.Struct({
  ...ProjectToolkit.tools.t3_thread_launch.parametersSchema.fields,
  hidden: Schema.optional(
    Schema.Boolean.annotate({
      description: "Hide from app lists. Reachable by ID.",
    }),
  ),
  unattended: Schema.optional(Schema.Literal(true)),
  unattendedAgentTools: Schema.optional(Schema.Literal(true)),
  attachments: Schema.optional(McpTurnAttachments),
  mcpServers: Schema.optional(OrchestratorMcpThreadServers),
  cloudBrowserRelay: Schema.optional(Schema.Literal(true)),
});
export type AtumThreadLaunchInput = typeof AtumThreadLaunchParameters.Type;

export const AtumThreadTimelineItem = Schema.Struct({
  ...OrchestratorMcpThreadTimelineItem.fields,
  media: Schema.optional(Schema.Array(McpThreadMessageMediaSchema)),
});

export const AtumThreadReadResult = Schema.Struct({
  ...OrchestratorMcpThreadReadResult.fields,
  items: Schema.Array(AtumThreadTimelineItem),
});

export const AtumThreadWaitFinalMessage = Schema.Struct({
  ...OrchestratorMcpThreadWaitFinalMessage.fields,
  media: Schema.optional(Schema.Array(McpThreadMessageMediaSchema)),
});

export const AtumThreadWaitResult = Schema.Struct({
  ...OrchestratorMcpThreadWaitResult.fields,
  interims: Schema.optional(Schema.Array(AtumThreadTimelineItem)),
  finalMessage: Schema.optional(Schema.NullOr(AtumThreadWaitFinalMessage)),
});

/**
 * Overlays Atum-specific parameter and result schema extensions on top of upstream toolkits before
 * schema advertisement and decoding (e.g., `t3_thread_launch`'s optional `hidden`, `unattended`,
 * `unattendedAgentTools`, `mcpServers`, `cloudBrowserRelay`, and `McpTurnAttachments`; and
 * `t3_thread_read` / `t3_thread_wait`'s optional `media[]` assistant image delivery metadata).
 */
export const overlayAtumToolkit = <Tools extends Record<string, Tool.Any>>(
  toolkit: Toolkit.Toolkit<Tools>,
): Toolkit.Toolkit<Tools> => {
  const needsOverlay =
    "t3_thread_launch" in toolkit.tools ||
    toolkit.tools.t3_thread_read?.successSchema === OrchestratorMcpThreadReadResult ||
    toolkit.tools.t3_thread_wait?.successSchema === OrchestratorMcpThreadWaitResult;
  if (!needsOverlay) return toolkit;
  return Toolkit.make(
    ...Object.values(toolkit.tools).map((tool) => {
      if (tool.name === "t3_thread_launch") {
        return tool.setParameters(AtumThreadLaunchParameters);
      }
      if (
        tool.name === "t3_thread_read" &&
        tool.successSchema === OrchestratorMcpThreadReadResult
      ) {
        return tool.setSuccess(AtumThreadReadResult);
      }
      if (
        tool.name === "t3_thread_wait" &&
        tool.successSchema === OrchestratorMcpThreadWaitResult
      ) {
        return tool.setSuccess(AtumThreadWaitResult);
      }
      return tool;
    }),
  ) as unknown as Toolkit.Toolkit<Tools>;
};

export const AtumProjectToolkit = overlayAtumToolkit(ProjectToolkit);

/**
 * Provides a pass-through `PeerLinks` layer when present in context, or a clean
 * refusal stub when absent (e.g. unit harnesses or company mode) so upstream
 * `orchestrator/tools.ts` and `orchestrator/handlers.ts` stay untouched.
 */
export const layerOptionalPeerLinksFallback: Layer.Layer<PeerLinks.PeerLinks> = Layer.unwrap(
  Effect.map(Effect.serviceOption(PeerLinks.PeerLinks), (existing) =>
    Option.isSome(existing)
      ? Layer.succeed(PeerLinks.PeerLinks, existing.value)
      : Layer.mock(PeerLinks.PeerLinks)({
          list: Effect.succeed([]),
          names: Effect.succeed([]),
          get: () => Effect.succeedNone,
          unlink: () =>
            Effect.fail(
              new PeerLinkError({
                reason: "disabled",
                message: "Linked environments are not available in this environment.",
              }),
            ),
        }),
  ),
);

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
  if (HIDDEN_OUTSIDE_WORK_THREAD_TOOLS.has(name)) {
    return McpInvocationContext.hiddenOutsideWorkThreads;
  }
  return Context.getOrUndefined(annotations, McpSchema.EnabledWhen);
};

/**
 * Applies Atum Work MCP toolkit metadata overlays (concise descriptions,
 * `t3_thread_launch` relay copy, and `McpSchema.EnabledWhen` visibility guards)
 * centrally at registration time so upstream toolkit definitions under
 * `apps/server/src/mcp/toolkits/*` stay byte-identical to `v0.1.17`.
 */
export const withAtumToolkitOverlay = Effect.fnUntraced(function* <A, E, R>(
  registration: Effect.Effect<A, E, R>,
) {
  const server = yield* McpServer.McpServer;
  const advertiseProgrammaticFields = yield* AtumAdvertiseProgrammaticMcpFields;
  const overlaidServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function* (options) {
      const name = options.tool.name;
      const nextInputSchema = advertiseProgrammaticFields
        ? options.tool.inputSchema
        : pruneAdvertisedInputSchema(name, options.tool.inputSchema);
      const description = options.tool.description;
      const nextDescription =
        advertiseProgrammaticFields &&
        name === "t3_thread_launch" &&
        description !== undefined &&
        !description.includes(ATUM_THREAD_LAUNCH_SUFFIX.trim())
          ? `${description}${ATUM_THREAD_LAUNCH_SUFFIX}`
          : description;
      const tool =
        nextInputSchema !== options.tool.inputSchema || nextDescription !== description
          ? new McpSchema.Tool({
              ...options.tool,
              ...(nextDescription !== undefined ? { description: nextDescription } : {}),
              inputSchema: nextInputSchema as typeof options.tool.inputSchema,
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
      if (HIDDEN_OUTSIDE_WORK_THREAD_TOOLS.has(name)) {
        annotations = Context.add(
          annotations,
          McpSchema.EnabledWhen,
          McpInvocationContext.hiddenOutsideWorkThreads,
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
 * Guards and enriches individual MCP tool handlers for Atum Work policies without modifying
 * upstream handler modules (e.g., preventing Work threads from attaching arbitrary MCP servers via
 * `t3_mcp_server_update`, and attaching signed local image `media[]` metadata to assistant
 * messages returned by `t3_thread_read` and `t3_thread_wait`).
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
  const rejectRemoteMcpServers =
    (
      inner: (
        params: unknown,
      ) => Effect.Effect<
        unknown,
        E | OrchestratorMcpFailure,
        McpInvocationContext.McpInvocationContext
      >,
    ) =>
    (params: unknown) =>
      Effect.gen(function* () {
        if (
          typeof params === "object" &&
          params !== null &&
          "mcpServers" in params &&
          (params as { readonly mcpServers?: unknown }).mcpServers !== undefined &&
          "environmentId" in params
        ) {
          const scope = yield* McpInvocationContext.McpInvocationContext;
          const target = PeerForwarding.remoteTarget(
            scope,
            (
              params as {
                readonly environmentId?: Parameters<typeof PeerForwarding.remoteTarget>[1];
              }
            ).environmentId,
          );
          if (target !== undefined) {
            return yield* new OrchestratorMcpFailure({
              code: "invalid_request",
              message: "Thread MCP credentials must be sent directly to the target environment.",
            });
          }
        }
        return yield* inner(params);
      });

  if (name === "t3_mcp_server_update") {
    return rejectRemoteMcpServers((params: unknown) =>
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
      }),
    );
  }
  if (name === "t3_thread_read") {
    return rejectRemoteMcpServers((params: unknown) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const result = yield* handle(params);
        return yield* enrichThreadReadResultMedia(scope, params, result).pipe(
          Effect.catchCause(() => Effect.succeed(result)),
        );
      }),
    );
  }
  if (name === "t3_thread_wait") {
    return rejectRemoteMcpServers((params: unknown) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const result = yield* handle(params);
        return yield* enrichThreadWaitResultMedia(scope, params, result).pipe(
          Effect.catchCause(() => Effect.succeed(result)),
        );
      }),
    );
  }
  return rejectRemoteMcpServers(handle);
};

/**
 * Wraps every `Tool.Handler` in a `Toolkit` handler layer with `guardAtumToolHandler` so upstream
 * `apps/server/src/mcp/McpToolAccess.ts` stays byte-identical to `v0.1.17`.
 */
export const guardAtumHandlersLayer = <Tools extends Record<string, Tool.Any>, E, R>(
  toolkit: Toolkit.Toolkit<Tools>,
  layer: Layer.Layer<Tool.HandlersFor<Tools>, E, R>,
): Layer.Layer<Tool.HandlersFor<Tools>, E, R> =>
  Layer.effectContext(
    Effect.map(Effect.context<Tool.HandlersFor<Tools>>(), (ctx) => {
      const nextMap = new Map(ctx.mapUnsafe);
      for (const tool of Object.values(toolkit.tools)) {
        const existing = nextMap.get(tool.id) as
          | {
              readonly handler: (params: unknown) => Effect.Effect<unknown, unknown>;
              readonly context: Context.Context<never>;
            }
          | undefined;
        if (existing === undefined) continue;
        nextMap.set(tool.id, {
          ...existing,
          handler: guardAtumToolHandler(tool.name, existing.handler),
        });
      }
      return Context.makeUnsafe(nextMap) as Context.Context<Tool.HandlersFor<Tools>>;
    }),
  ).pipe(Layer.provide(layer));
