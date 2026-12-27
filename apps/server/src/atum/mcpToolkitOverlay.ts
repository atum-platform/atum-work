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
import * as PeerLinks from "../peer/PeerLinks.ts";
import {
  enrichThreadReadResultMedia,
  enrichThreadWaitResultMedia,
  McpThreadMessageMediaSchema,
} from "./mcpThreadMedia.ts";

const ATUM_FEEDBACK_DESCRIPTION =
  "Report T3 Code tool or CLI problems, confusing guidance, missing features, or other product feedback. Paraphrase. Exclude user code and never quote messages, code, files, or names. When asked, open the approval card now. The user chooses whether to include the selected `turns`. Keep conversation text out of the report.";

const ATUM_THREAD_READ_DESCRIPTION =
  "Read a thread by ID. `messages` (default) or `activity` (all items). Newest first. Page back with `beforePosition=earlierPosition`, or forward with `afterPosition=-1`, then `nextPosition`. Truncated text: `itemId`, `textOffset=nextTextOffset`. Marks a child's final result delivered. Cite its exact `link`.";

const ATUM_ENVIRONMENT_LINK_DESCRIPTION =
  "Open a card to link a machine the user names. Use their words for `hint` and pass `environmentId` or `url` if given. Returns `linked` if already linked, or `pending` with a later outcome in this thread. Never wait, poll, retry to check, or ask for a pairing code in chat.";

const ATUM_THREAD_LAUNCH_SUFFIX = " Relay via work-learning-v1.";

const ATUM_DESCRIPTION_OVERRIDES: Readonly<Record<string, string>> = {
  t3_feedback: ATUM_FEEDBACK_DESCRIPTION,
  t3_thread_read: ATUM_THREAD_READ_DESCRIPTION,
  t3_environment_link: ATUM_ENVIRONMENT_LINK_DESCRIPTION,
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
  const overlaidServer = McpServer.McpServer.of({
    ...server,
    addTool: Effect.fn("McpServer.addTool")(function* (options) {
      const name = options.tool.name;
      const overrideDescription = ATUM_DESCRIPTION_OVERRIDES[name];
      let nextDescription = overrideDescription ?? options.tool.description;
      if (
        name === "t3_thread_launch" &&
        typeof nextDescription === "string" &&
        !nextDescription.includes(ATUM_THREAD_LAUNCH_SUFFIX.trim())
      ) {
        nextDescription = `${nextDescription}${ATUM_THREAD_LAUNCH_SUFFIX}`;
      }
      const tool =
        nextDescription !== options.tool.description
          ? new McpSchema.Tool({
              ...options.tool,
              description: nextDescription,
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
  if (name === "t3_mcp_server_update") {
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
  }
  if (name === "t3_thread_read") {
    return (params: unknown) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const result = yield* handle(params);
        return yield* enrichThreadReadResultMedia(scope, params, result).pipe(
          Effect.catchCause(() => Effect.succeed(result)),
        );
      });
  }
  if (name === "t3_thread_wait") {
    return (params: unknown) =>
      Effect.gen(function* () {
        const scope = yield* McpInvocationContext.McpInvocationContext;
        const result = yield* handle(params);
        return yield* enrichThreadWaitResultMedia(scope, params, result).pipe(
          Effect.catchCause(() => Effect.succeed(result)),
        );
      });
  }
  return handle;
};
