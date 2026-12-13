// @effect-diagnostics nodeBuiltinImport:off -- Resolves canonical thread workspace roots for BetterOffice MCP scoping.
import * as NodeFSP from "node:fs/promises";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";
import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import {
  loadBetterOfficeMcpRuntime,
  type BetterOfficeMcpClientLike,
  type BetterOfficeMcpServerLike,
  type BetterOfficeToolDescriptor,
} from "@t3tools/shared/workBetterOffice";
// oxlint-disable-next-line t3code/no-raw-mcp-registration -- Dynamic BetterOffice catalogue registers only through McpHttpServer's Work layer with admitBetterOfficeWorkCaller + hiddenOutsideWorkThreads.
import { McpSchema, McpServer } from "effect/ai";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";

const MAX_ACTIVE_SESSIONS = 64;

/**
 * Unmodified BetterOffice tools that only inspect, render, or verify documents without
 * mutating open state or exporting files. All other BetterOffice tools require write admission.
 */
export const BETTEROFFICE_READ_ONLY_TOOLS: ReadonlySet<string> = new Set([
  "office_files",
  "office_open",
  "office_outline",
  "office_grep",
  "office_read",
  "docx_read_runs",
  "office_cells",
  "office_render",
  "office_verify",
  "office_close",
  "office_review",
  "xlsx_outline",
  "xlsx_list_defined_names",
  "xlsx_read_range",
  "xlsx_list_charts",
  "xlsx_read_chart_text",
  "xlsx_list_conditional_formats",
  "xlsx_read_conditional_format_formula",
  "xlsx_preview",
  "pptx_outline",
  "pptx_read_slide",
  "pptx_preview",
]);

/**
 * Fork MCP admission guard (§3.5): requires a Work thread, enforces `toolAllowList`, and
 * denies mutating/export BetterOffice tools on read-only credentials.
 */
export const admitBetterOfficeWorkCaller = Effect.fn("BetterOfficeMcp.admitCaller")(function* (
  toolName: string,
  readOnly: boolean,
) {
  const scope = yield* McpInvocationContext.McpInvocationContext;
  const threadScope = yield* McpInvocationContext.requireThreadScope(scope, toolName);
  if (threadScope.thread.workPresentation !== true) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `${toolName} is only available inside Atum Work sessions.`,
    });
  }
  if (!McpInvocationContext.toolPermitted(scope, toolName)) {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `${toolName} is not permitted for this credential.`,
    });
  }
  if (!readOnly && scope.client?.access === "read-only") {
    return yield* new OrchestratorMcpFailure({
      code: "capability_denied",
      message: `${toolName} requires write access.`,
    });
  }
  return threadScope;
});

let cachedCatalogPromise: Promise<ReadonlyArray<BetterOfficeToolDescriptor>> | null = null;

/**
 * Discovers the unmodified BetterOffice tool catalogue once per process directly from
 * `@betteroffice/agents` `createOfficeMcpServer` + `renderDocxPage`.
 */
export async function loadBetterOfficeToolCatalog(): Promise<
  ReadonlyArray<BetterOfficeToolDescriptor>
> {
  if (cachedCatalogPromise !== null) return cachedCatalogPromise;
  cachedCatalogPromise = (async () => {
    const runtime = loadBetterOfficeMcpRuntime();
    const probeRoot = NodeOS.tmpdir();
    const server = await runtime.createOfficeMcpServer({
      root: probeRoot,
      renderer: runtime.renderDocxPage,
    });
    const [clientTransport, serverTransport] = runtime.createLinkedInMemoryTransports();
    const client = runtime.createClient({ name: "atum-work-catalog-probe", version: "1.0.0" });
    try {
      await Promise.all([server.connect(serverTransport), client.connect(clientTransport)]);
      const { tools } = await client.listTools();
      return tools;
    } finally {
      await client.close().catch(() => undefined);
      await server.close().catch(() => undefined);
    }
  })();
  try {
    return await cachedCatalogPromise;
  } catch (error) {
    cachedCatalogPromise = null;
    throw error;
  }
}

interface ThreadOfficeSession {
  readonly canonicalRoot: string;
  readonly server: BetterOfficeMcpServerLike;
  readonly client: BetterOfficeMcpClientLike;
}

const resolveWorkThreadCanonicalWorkspace = Effect.fn(
  "BetterOfficeMcp.resolveWorkThreadCanonicalWorkspace",
)(function* (toolName: string, readOnly: boolean) {
  const scope = yield* admitBetterOfficeWorkCaller(toolName, readOnly);
  const threads = yield* ThreadManagementService.ThreadManagementService;
  const projects = yield* ProjectService.ProjectService;
  const shell = yield* threads.getThreadShell(scope.thread.threadId).pipe(
    Effect.mapError(
      () =>
        new OrchestratorMcpFailure({
          code: "orchestration_error",
          message: "Could not read the calling thread.",
        }),
    ),
  );
  if (shell === null || shell.deletedAt !== null) {
    return yield* new OrchestratorMcpFailure({
      code: "thread_not_found",
      message: "Calling thread was not found.",
    });
  }
  let workspaceRoot = shell.worktreePath;
  if (workspaceRoot === null) {
    const project = yield* projects.getById(shell.projectId).pipe(
      Effect.mapError(
        () =>
          new OrchestratorMcpFailure({
            code: "orchestration_error",
            message: "Could not read the calling thread's workspace.",
          }),
      ),
    );
    workspaceRoot = Option.isSome(project) ? project.value.workspaceRoot : null;
  }
  if (workspaceRoot === null) {
    return yield* new OrchestratorMcpFailure({
      code: "invalid_request",
      message: "The calling thread has no workspace folder.",
    });
  }
  const canonicalRoot = yield* Effect.tryPromise({
    try: () => NodeFSP.realpath(NodePath.resolve(workspaceRoot)),
    catch: () =>
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: "The calling thread's workspace folder is unavailable.",
      }),
  });
  return { threadId: scope.thread.threadId, canonicalRoot };
});

function toMcpCallToolResult(result: {
  readonly content: ReadonlyArray<{
    readonly type: string;
    readonly text?: string | undefined;
    readonly data?: string | undefined;
    readonly mimeType?: string | undefined;
  }>;
  readonly isError?: boolean | undefined;
}): McpSchema.CallToolResult {
  const content: Array<McpSchema.ContentBlock> = [];
  for (const block of result.content) {
    if (block.type === "text" && typeof block.text === "string") {
      content.push({ type: "text", text: block.text });
    } else if (
      block.type === "image" &&
      typeof block.data === "string" &&
      typeof block.mimeType === "string"
    ) {
      content.push({
        type: "image",
        data: Buffer.from(block.data, "base64"),
        mimeType: block.mimeType,
      });
    }
  }
  if (content.length === 0) {
    content.push({ type: "text", text: "" });
  }
  return new McpSchema.CallToolResult({
    isError: result.isError === true,
    content,
  });
}

function failureResult(failure: OrchestratorMcpFailure): McpSchema.CallToolResult {
  return new McpSchema.CallToolResult({
    isError: true,
    content: [
      {
        type: "text",
        text: JSON.stringify({ code: failure.code, message: failure.message }),
      },
    ],
  });
}

/**
 * Registers the unmodified BetterOffice MCP tool catalogue in-process on Work's MCP server.
 * Every tool is hidden outside Work threads (`hiddenOutsideWorkThreads`), admitted through the
 * fork's Work MCP guard, and executed against a per-thread `createOfficeMcpServer` instance
 * strictly rooted at that thread's canonical session workspace folder.
 */
export const layerBetterOfficeToolkit = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const catalog = yield* Effect.tryPromise({
      try: () => loadBetterOfficeToolCatalog(),
      catch: (error) => (error instanceof Error ? error.message : String(error)),
    }).pipe(
      Effect.catch((message) =>
        Effect.logWarning("BetterOffice MCP runtime unavailable; skipping registration", {
          error: message,
        }).pipe(Effect.as([] as ReadonlyArray<BetterOfficeToolDescriptor>)),
      ),
    );
    if (catalog.length === 0) return;

    const lock = yield* KeyedLock.make<ThreadId>();
    const sessions = new Map<ThreadId, ThreadOfficeSession>();

    const closeSession = async (session: ThreadOfficeSession) => {
      await session.client.close().catch(() => undefined);
      await session.server.close().catch(() => undefined);
    };

    const getOrCreateSession = async (
      threadId: ThreadId,
      canonicalRoot: string,
    ): Promise<ThreadOfficeSession> => {
      const existing = sessions.get(threadId);
      if (existing !== undefined) {
        if (existing.canonicalRoot === canonicalRoot) {
          sessions.delete(threadId);
          sessions.set(threadId, existing);
          return existing;
        }
        sessions.delete(threadId);
        await closeSession(existing);
      }
      if (sessions.size >= MAX_ACTIVE_SESSIONS) {
        const oldestKey = sessions.keys().next().value;
        if (oldestKey !== undefined) {
          const evicted = sessions.get(oldestKey);
          sessions.delete(oldestKey);
          if (evicted !== undefined) {
            await closeSession(evicted);
          }
        }
      }
      const runtime = loadBetterOfficeMcpRuntime();
      const officeServer = await runtime.createOfficeMcpServer({
        root: canonicalRoot,
        renderer: runtime.renderDocxPage,
      });
      const [clientTransport, serverTransport] = runtime.createLinkedInMemoryTransports();
      const client = runtime.createClient({ name: "atum-work-office", version: "1.0.0" });
      await Promise.all([officeServer.connect(serverTransport), client.connect(clientTransport)]);
      const created: ThreadOfficeSession = { canonicalRoot, server: officeServer, client };
      sessions.set(threadId, created);
      return created;
    };

    yield* Effect.addFinalizer(() =>
      Effect.promise(async () => {
        const active = Array.from(sessions.values());
        sessions.clear();
        await Promise.all(active.map(closeSession));
      }),
    );

    const annotations = Context.make(
      McpSchema.EnabledWhen,
      McpInvocationContext.hiddenOutsideWorkThreads,
    );

    for (const descriptor of catalog) {
      const readOnly =
        descriptor.annotations?.readOnlyHint === true ||
        BETTEROFFICE_READ_ONLY_TOOLS.has(descriptor.name);
      // oxlint-disable-next-line t3code/no-raw-mcp-registration -- Dynamic catalogue is mounted inside McpHttpServer's Work layer and enforces admitBetterOfficeWorkCaller + hiddenOutsideWorkThreads on every tool.
      yield* server.addTool({
        tool: new McpSchema.Tool({
          name: descriptor.name,
          description: descriptor.description ?? `BetterOffice ${descriptor.name} tool.`,
          inputSchema: descriptor.inputSchema,
          annotations: {
            ...(descriptor.annotations?.title === undefined
              ? {}
              : { title: descriptor.annotations.title }),
            readOnlyHint: readOnly,
            destructiveHint: descriptor.annotations?.destructiveHint ?? false,
            idempotentHint: descriptor.annotations?.idempotentHint ?? readOnly,
            openWorldHint: false,
          },
        }),
        annotations,
        handle: (payload) =>
          Effect.withFiber((fiber) => {
            const invocation = Context.getOrUndefined(
              fiber.context,
              McpInvocationContext.McpInvocationContext,
            );
            if (invocation === undefined) {
              return Effect.succeed(
                failureResult(
                  new OrchestratorMcpFailure({
                    code: "capability_denied",
                    message: `${descriptor.name} requires an authenticated Work session.`,
                  }),
                ),
              );
            }
            const args =
              typeof payload === "object" && payload !== null && !Array.isArray(payload)
                ? (payload as Record<string, unknown>)
                : {};
            return resolveWorkThreadCanonicalWorkspace(descriptor.name, readOnly).pipe(
              Effect.flatMap(({ threadId, canonicalRoot }) =>
                lock.withLock(
                  threadId,
                  Effect.tryPromise({
                    try: async () => {
                      const session = await getOrCreateSession(threadId, canonicalRoot);
                      const response = await session.client.callTool({
                        name: descriptor.name,
                        arguments: args,
                      });
                      return toMcpCallToolResult(response);
                    },
                    catch: (error) =>
                      new OrchestratorMcpFailure({
                        code: "orchestration_error",
                        message:
                          error instanceof Error
                            ? error.message
                            : `BetterOffice tool '${descriptor.name}' failed.`,
                      }),
                  }),
                ),
              ),
              Effect.catch((failure) => Effect.succeed(failureResult(failure))),
              Effect.provideService(McpInvocationContext.McpInvocationContext, invocation),
              Effect.provideService(ThreadManagementService.ThreadManagementService, threads),
              Effect.provideService(ProjectService.ProjectService, projects),
            );
          }),
      });
    }
  }),
);
