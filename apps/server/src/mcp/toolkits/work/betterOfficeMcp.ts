// @effect-diagnostics nodeBuiltinImport:off globalDate:off -- Resolves canonical thread workspace roots and tracks idle session timestamps for BetterOffice MCP scoping.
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
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schedule from "effect/Schedule";

import * as ThreadManagementService from "../../../orchestration-v2/ThreadManagementService.ts";
import * as ProjectService from "../../../project/ProjectService.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import betterOfficeCatalogJson from "./betterOfficeCatalog.json" with { type: "json" };

export const BETTER_OFFICE_STATIC_TOOL_CATALOG: ReadonlyArray<BetterOfficeToolDescriptor> =
  betterOfficeCatalogJson as ReadonlyArray<BetterOfficeToolDescriptor>;
export const MAX_ACTIVE_SESSIONS = 12;
export const IDLE_SESSION_TTL_MS = 5 * 60 * 1000;
const IDLE_SWEEP_INTERVAL_MS = 60 * 1000;

/** The session map is ordered by last use. A busy entry must retain its native handles. */
export function oldestIdleOfficeThread(
  sessions: ReadonlyMap<ThreadId, unknown>,
  busy: ReadonlySet<ThreadId>,
): ThreadId | undefined {
  for (const id of sessions.keys()) {
    if (!busy.has(id)) return id;
  }
  return undefined;
}

export interface OfficeSessionEntry<S> {
  readonly canonicalRoot: string;
  readonly session: S;
  lastUsedAt: number;
}

export interface OfficeSessionPoolOptions<S> {
  readonly maxSessions?: number;
  readonly idleTtlMs?: number;
  readonly now?: () => number;
  readonly createSession: (canonicalRoot: string) => Promise<S>;
  readonly closeSession: (session: S) => Promise<void>;
}

export interface OfficeSessionPool<S> {
  readonly useSession: <A>(
    threadId: ThreadId,
    canonicalRoot: string,
    fn: (session: S) => Promise<A>,
  ) => Promise<A>;
  readonly evictIdle: () => Promise<number>;
  readonly closeAll: () => Promise<void>;
  readonly size: () => number;
  readonly has: (threadId: ThreadId) => boolean;
}

/**
 * Race-free per-thread BetterOffice session pool with bounded LRU capacity (`MAX_ACTIVE_SESSIONS`)
 * and idle TTL eviction (`IDLE_SESSION_TTL_MS`). Entries are removed synchronously from the map
 * before asynchronous close so concurrent sweeps or evictions never double-close or drop an
 * in-flight session.
 */
export function createOfficeSessionPool<S>(
  options: OfficeSessionPoolOptions<S>,
): OfficeSessionPool<S> {
  const maxSessions = options.maxSessions ?? MAX_ACTIVE_SESSIONS;
  const idleTtlMs = options.idleTtlMs ?? IDLE_SESSION_TTL_MS;
  const now = options.now ?? (() => Date.now());
  const sessions = new Map<ThreadId, OfficeSessionEntry<S>>();
  const pending = new Map<ThreadId, Promise<void>>();
  let shutdown: Promise<void> | undefined;

  const collectExpiredIdle = (): Array<S> => {
    const cutoff = now() - idleTtlMs;
    const toClose: Array<S> = [];
    for (const [id, entry] of sessions.entries()) {
      if (pending.has(id)) continue;
      if (entry.lastUsedAt <= cutoff) {
        sessions.delete(id);
        toClose.push(entry.session);
      }
    }
    return toClose;
  };

  const collectOverflowIdle = (): Array<S> => {
    const toClose: Array<S> = [];
    const busySet = new Set(pending.keys());
    while (sessions.size > maxSessions) {
      const id = oldestIdleOfficeThread(sessions, busySet);
      if (id === undefined) break;
      const entry = sessions.get(id)!;
      sessions.delete(id);
      toClose.push(entry.session);
    }
    return toClose;
  };

  const closeBatch = async (batch: ReadonlyArray<S>): Promise<void> => {
    if (batch.length === 0) return;
    await Promise.all(batch.map((session) => options.closeSession(session).catch(() => undefined)));
  };

  const evictIdle = async (): Promise<number> => {
    const expired = collectExpiredIdle();
    await closeBatch(expired);
    return expired.length;
  };

  const getOrCreate = async (threadId: ThreadId, canonicalRoot: string): Promise<S> => {
    if (shutdown) {
      throw new Error("BetterOffice session pool is closed.");
    }
    const existing = sessions.get(threadId);
    if (existing !== undefined) {
      if (existing.canonicalRoot === canonicalRoot) {
        existing.lastUsedAt = now();
        sessions.delete(threadId);
        sessions.set(threadId, existing);
        return existing.session;
      }
      sessions.delete(threadId);
      await options.closeSession(existing.session).catch(() => undefined);
    }
    const created = await options.createSession(canonicalRoot);
    if (shutdown) {
      await options.closeSession(created).catch(() => undefined);
      throw new Error("BetterOffice session pool is closed.");
    }
    sessions.set(threadId, {
      canonicalRoot,
      session: created,
      lastUsedAt: now(),
    });
    return created;
  };

  const useSession = async <A>(
    threadId: ThreadId,
    canonicalRoot: string,
    fn: (session: S) => Promise<A>,
  ): Promise<A> => {
    if (shutdown) throw new Error("BetterOffice session pool is closed.");
    const previous = pending.get(threadId);
    const done = Promise.withResolvers<void>();
    pending.set(threadId, done.promise);
    try {
      if (previous) await previous;
      const session = await getOrCreate(threadId, canonicalRoot);
      return await fn(session);
    } finally {
      const active = sessions.get(threadId);
      if (active !== undefined) {
        active.lastUsedAt = now();
        sessions.delete(threadId);
        sessions.set(threadId, active);
      }
      if (pending.get(threadId) === done.promise) pending.delete(threadId);
      try {
        await closeBatch([...collectExpiredIdle(), ...collectOverflowIdle()]);
      } finally {
        done.resolve();
      }
    }
  };

  const closeAll = (): Promise<void> => {
    shutdown ??= Promise.all(pending.values()).then(async () => {
      const active = Array.from(sessions.values(), (entry) => entry.session);
      sessions.clear();
      await closeBatch(active);
    });
    return shutdown;
  };

  return {
    useSession,
    evictIdle,
    closeAll,
    size: () => sessions.size,
    has: (threadId) => sessions.has(threadId),
  };
}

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
 * Registers the static BetterOffice MCP tool catalogue with zero startup WASM boot, gating every
 * tool behind `hiddenOutsideWorkThreads` and lazily spawning per-thread office servers on first call.
 */
export const layerBetterOfficeToolkit = Layer.effectDiscard(
  Effect.gen(function* () {
    const server = yield* McpServer.McpServer;
    const threads = yield* ThreadManagementService.ThreadManagementService;
    const projects = yield* ProjectService.ProjectService;
    const catalog = BETTER_OFFICE_STATIC_TOOL_CATALOG;
    if (catalog.length === 0) return;

    const lock = yield* KeyedLock.make<ThreadId>();
    const pool = createOfficeSessionPool<ThreadOfficeSession>({
      maxSessions: MAX_ACTIVE_SESSIONS,
      idleTtlMs: IDLE_SESSION_TTL_MS,
      createSession: async (canonicalRoot) => {
        const runtime = loadBetterOfficeMcpRuntime();
        const officeServer = await runtime.createOfficeMcpServer({
          root: canonicalRoot,
          renderer: runtime.renderDocxPage,
        });
        let client: BetterOfficeMcpClientLike | undefined;
        try {
          const [clientTransport, serverTransport] = runtime.createLinkedInMemoryTransports();
          client = runtime.createClient({ name: "atum-work-office", version: "1.0.0" });
          await Promise.all([
            officeServer.connect(serverTransport),
            client.connect(clientTransport),
          ]);
          return { server: officeServer, client };
        } catch (error) {
          await client?.close().catch(() => undefined);
          await officeServer.close().catch(() => undefined);
          throw error;
        }
      },
      closeSession: async (session) => {
        await session.client.close().catch(() => undefined);
        await session.server.close().catch(() => undefined);
      },
    });

    yield* Effect.forkScoped(
      Effect.promise(() => pool.evictIdle()).pipe(
        Effect.uninterruptible,
        Effect.repeat(Schedule.spaced(Duration.millis(IDLE_SWEEP_INTERVAL_MS))),
      ),
    );

    yield* Effect.addFinalizer(() => Effect.promise(() => pool.closeAll()));

    const annotations = Context.make(
      McpSchema.EnabledWhen,
      McpInvocationContext.hiddenOutsideWorkThreads,
    );

    for (const descriptor of catalog) {
      const readOnly = descriptor.annotations?.readOnlyHint === true;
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
                    try: () =>
                      pool.useSession(threadId, canonicalRoot, async (session) => {
                        const response = await session.client.callTool({
                          name: descriptor.name,
                          arguments: args,
                        });
                        return toMcpCallToolResult(response);
                      }),
                    catch: (error) =>
                      new OrchestratorMcpFailure({
                        code: "orchestration_error",
                        message:
                          error instanceof Error
                            ? error.message
                            : `BetterOffice tool '${descriptor.name}' failed.`,
                      }),
                  }).pipe(Effect.uninterruptible),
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
