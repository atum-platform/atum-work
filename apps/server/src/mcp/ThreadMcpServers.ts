// oxlint-disable effecttsgo/node-builtin-import -- The credential injector listens on a separate loopback socket.
import * as NodeHttp from "node:http";
import * as NodeHttps from "node:https";
import * as NodeCrypto from "node:crypto";
import {
  type CommandId,
  OrchestratorMcpFailure,
  type ThreadId,
} from "@t3tools/contracts";
import {
  makeAtumOrchestratorMcpFailure,
  type OrchestratorMcpThreadServers,
} from "@t3tools/shared/atumOrchestratorMcp";
import { cloudBrowserRelayRequired, type ManagedMcpServer } from "@t3tools/shared/workMcpSession";
import * as KeyedLock from "@t3tools/shared/KeyedLock";
import * as Cause from "effect/Cause";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import type { McpInvocationScope } from "./McpInvocationContext.ts";
import {
  asAtumMcpScope,
  type AtumMcpInvocationScope,
} from "../atum/mcpInvocationHelpers.ts";
import { sameLearningOwner } from "./toolkits/atum/forwardAdmission.ts";

export { cloudBrowserRelayRequired };

// Effect redacts this header in HTTP traces by default.
export const AUTHORIZATION_HEADER = "x-api-key";

const attachmentDenied = (): OrchestratorMcpFailure =>
  makeAtumOrchestratorMcpFailure(
    "thread_mcp_attachment_denied",
    "Thread MCP servers require an enabled relay origin and the OAuth session that launched the thread.",
  );

const invalid = () =>
  new OrchestratorMcpFailure({
    code: "invalid_request",
    message: "Invalid thread MCP server, origin, or authorization reference.",
  });

interface Registration {
  readonly provider: ManagedMcpServer;
  readonly path: string;
  readonly target: URL;
  readonly authorization: Redacted.Redacted<string>;
}

interface ThreadRegistration {
  readonly ownerSessionId: string;
  readonly assistantConsent?: NonNullable<
    NonNullable<AtumMcpInvocationScope["client"]>["nativeConsent"]
  >;
  readonly nativeConsent?: NonNullable<
    NonNullable<AtumMcpInvocationScope["client"]>["nativeConsent"]
  >;
  readonly servers: ReadonlyArray<Registration>;
  readonly accepted: Set<CommandId>;
}

const sameNativeConsentPrincipal = (
  left: ThreadRegistration["nativeConsent"],
  right: ThreadRegistration["nativeConsent"],
): boolean =>
  left !== undefined &&
  right !== undefined &&
  left.audience === right.audience &&
  left.clientId === right.clientId &&
  left.binding.owner === right.binding.owner &&
  left.binding.agent === right.binding.agent &&
  left.binding.generation === right.binding.generation &&
  left.binding.mac === right.binding.mac;

interface Attachment {
  readonly scope: McpInvocationScope;
  readonly threadId: ThreadId;
  readonly commandId: CommandId;
  readonly launch?: true;
  readonly assistantLearning?: true;
  readonly unattendedAgentTools?: true | undefined;
  readonly cloudBrowserRelay?: true | undefined;
  readonly servers?: OrchestratorMcpThreadServers | undefined;
}

export class ThreadMcpServers extends Context.Service<
  ThreadMcpServers,
  {
    readonly read: (threadId: ThreadId) => Effect.Effect<ReadonlyArray<ManagedMcpServer>>;
    readonly aroundStandalone: <A, E, R, CheckError>(
      threadId: ThreadId,
      dispatch: Effect.Effect<A, E, R>,
      assertIdle: Effect.Effect<void, CheckError, R>,
    ) => Effect.Effect<A, E | CheckError, R>;
    readonly around: <A, E, R>(
      attachment: Attachment,
      dispatch: Effect.Effect<A, E, R>,
      beforeUpdate?: (topologyChanged: boolean) => Effect.Effect<void, E, R>,
    ) => Effect.Effect<A, E | OrchestratorMcpFailure, R>;
    readonly deleteThread: (threadId: ThreadId) => Effect.Effect<void>;
  }
>()("t3/mcp/ThreadMcpServers") {}

export const ATUM_AGENT_TOOLS_NAME = "atum-agent-tools";

const SCHEDULE_AGENT_MCP_PATH_PATTERN =
  /^\/a\/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\/mcp$/;

const isAdmittedAgentMcpPathname = (
  pathname: string,
  consent: ThreadRegistration["nativeConsent"],
  allowScheduledAllowlist: boolean,
): boolean => {
  if (consent === undefined) return false;
  if (pathname === `/a/${consent.binding.agent}/mcp`) return true;
  if (
    !allowScheduledAllowlist ||
    consent.audience !== "owner_schedule" ||
    consent.binding.agent !== "atum-connect" ||
    !Array.isArray(consent.allowedAgents)
  )
    return false;
  const match = SCHEDULE_AGENT_MCP_PATH_PATTERN.exec(pathname);
  return match !== null && match[1] !== undefined && consent.allowedAgents.includes(match[1]);
};

function pickHeaders(headers: NodeHttp.IncomingHttpHeaders, names: ReadonlyArray<string>) {
  return Object.fromEntries(
    names.flatMap((name) => {
      const value = headers[name];
      return typeof value === "string" ? [[name, value] as const] : [];
    }),
  );
}

// Unattended routes buffer one JSON body or SSE event at a time to inspect it.
const UNATTENDED_MAX_MESSAGE_BYTES = 32 * 1024 * 1024;

const isPlainObject = (value: unknown): value is object =>
  value !== null && typeof value === "object" && !Array.isArray(value);

/**
 * Unattended runs answer no server-to-client request except `ping`: an `elicitation/create` could
 * otherwise reach Codex looking like its own tool approval. Returns the parsed payload to forward,
 * or `undefined` to fail closed, including on malformed JSON-RPC.
 */
const allowedUnattendedPayload = (text: string): { readonly value: unknown } | undefined => {
  let value: unknown;
  try {
    value = JSON.parse(text);
  } catch {
    return undefined;
  }
  const messages = Array.isArray(value) ? value : [value];
  return messages.length > 0 &&
    messages.every(
      (message) =>
        isPlainObject(message) &&
        !(
          typeof Reflect.get(message, "method") === "string" &&
          Object.hasOwn(message, "id") &&
          Reflect.get(message, "method") !== "ping"
        ),
    )
    ? { value }
    : undefined;
};

/**
 * Decodes an unattended SSE stream per WHATWG (leading BOM, `\r\n` / `\n` / `\r` across chunks)
 * and emits only canonical events it has inspected, never upstream bytes, so no framing the
 * client parses differently can carry a request past the check. Returns false to fail closed.
 */
export const makeUnattendedSseFilter = (
  emit: (event: string) => void,
  maxBytes = UNATTENDED_MAX_MESSAGE_BYTES,
) => {
  const decoder = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false });
  let pending = "";
  let data: Array<string> = [];
  let size = 0;
  let type: string | undefined;
  let id: string | undefined;
  let retry: string | undefined;
  const dispatch = (): boolean => {
    const fields = `${type === undefined ? "" : `event: ${type}\n`}${id === undefined ? "" : `id: ${id}\n`}${retry === undefined ? "" : `retry: ${retry}\n`}`;
    const payload = data.length === 0 ? undefined : allowedUnattendedPayload(data.join("\n"));
    const allowed = data.length === 0 || payload !== undefined;
    if (payload !== undefined) emit(`${fields}data: ${JSON.stringify(payload.value)}\n\n`);
    // A data-less event only carries its ID; comments and keepalives are dropped.
    else if (allowed && id !== undefined) emit(`id: ${id}\n\n`);
    data = [];
    size = 0;
    type = undefined;
    id = undefined;
    retry = undefined;
    return allowed;
  };
  const line = (text: string, eolBytes: number): boolean => {
    if (text === "") return dispatch();
    size += Buffer.byteLength(text, "utf8") + eolBytes;
    if (size > maxBytes) return false;
    if (text.startsWith(":")) return true;
    const colon = text.indexOf(":");
    const name = colon === -1 ? text : text.slice(0, colon);
    const value = colon === -1 ? "" : text.slice(colon + 1).replace(/^ /, "");
    if (name === "data") data.push(value);
    else if (name === "event") type = value;
    else if (name === "id" && !value.includes("\0")) id = value;
    else if (name === "retry" && /^\d+$/.test(value)) retry = value;
    return true;
  };
  const feed = (text: string, final: boolean): boolean => {
    pending += text;
    let start = 0;
    for (;;) {
      const lf = pending.indexOf("\n", start);
      const cr = pending.indexOf("\r", start);
      const end = cr === -1 || (lf !== -1 && lf < cr) ? lf : cr;
      // A chunk-final `\r` may be the first half of `\r\n`.
      if (end === -1 || (end === pending.length - 1 && pending[end] === "\r" && !final)) break;
      const eolBytes = pending[end] === "\r" && pending[end + 1] === "\n" ? 2 : 1;
      const ok = line(pending.slice(start, end), eolBytes);
      start = end + eolBytes;
      if (!ok) return false;
    }
    pending = pending.slice(start);
    return size + Buffer.byteLength(pending, "utf8") <= maxBytes;
  };
  const decode = (chunk?: Buffer): string | undefined => {
    try {
      return chunk === undefined ? decoder.decode() : decoder.decode(chunk, { stream: true });
    } catch {
      return undefined;
    }
  };
  return {
    push: (chunk: Buffer) => {
      const text = decode(chunk);
      return text !== undefined && feed(text, false);
    },
    // An event cut off by the end of the stream is discarded, as WHATWG specifies.
    end: () => {
      const text = decode();
      return text !== undefined && feed(text, true);
    },
  };
};

// Compliant servers then never try an elicitation on an unattended route.
const withoutElicitationCapability = (body: Buffer): Buffer => {
  let parsed: unknown;
  try {
    parsed = JSON.parse(body.toString("utf8"));
  } catch {
    return body;
  }
  let changed = false;
  for (const message of Array.isArray(parsed) ? parsed : [parsed]) {
    if (!isPlainObject(message) || Reflect.get(message, "method") !== "initialize") continue;
    const params: unknown = Reflect.get(message, "params");
    const capabilities: unknown = isPlainObject(params)
      ? Reflect.get(params, "capabilities")
      : undefined;
    if (isPlainObject(capabilities) && Object.hasOwn(capabilities, "elicitation")) {
      Reflect.deleteProperty(capabilities, "elicitation");
      changed = true;
    }
  }
  return changed ? Buffer.from(JSON.stringify(parsed)) : body;
};

function forwardInspectedResponse(
  incoming: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  status: number,
  headers: Record<string, string>,
) {
  const fail = () => {
    incoming.destroy();
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  };
  const encoding = incoming.headers["content-encoding"];
  if (encoding !== undefined && encoding.toLowerCase() !== "identity") return fail();
  const { "content-encoding": _encoding, ...plainHeaders } = headers;
  const contentType = (incoming.headers["content-type"] ?? "").split(";")[0]!.trim().toLowerCase();
  incoming.on("error", () => response.destroy());
  if (contentType === "text/event-stream") {
    response.writeHead(status, plainHeaders);
    const filter = makeUnattendedSseFilter((event) => {
      if (!response.write(event)) {
        incoming.pause();
        response.once("drain", () => incoming.resume());
      }
    });
    incoming.on("data", (chunk: Buffer) => {
      if (!filter.push(chunk)) fail();
    });
    incoming.on("end", () => {
      if (filter.end()) response.end();
      else fail();
    });
    return;
  }
  const chunks: Buffer[] = [];
  let size = 0;
  incoming.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size > UNATTENDED_MAX_MESSAGE_BYTES) return fail();
    chunks.push(chunk);
  });
  incoming.on("end", () => {
    const body = Buffer.concat(chunks);
    if (body.length === 0) return response.writeHead(status, plainHeaders).end();
    // Only a JSON-RPC body is forwarded; any other body is dropped with its status.
    if (contentType !== "application/json") {
      const { "content-type": _type, ...bodyless } = plainHeaders;
      return response.writeHead(status, bodyless).end();
    }
    let text: string;
    try {
      text = new TextDecoder("utf-8", { fatal: true, ignoreBOM: false }).decode(body);
    } catch {
      return fail();
    }
    const payload = allowedUnattendedPayload(text);
    if (payload === undefined) return fail();
    response.writeHead(status, plainHeaders).end(JSON.stringify(payload.value));
  });
}

const DEFAULT_POST_PROXY_TIMEOUT_MS = 180_000;
const DEFAULT_DELETE_PROXY_TIMEOUT_MS = 30_000;

// Only MCP transport headers cross this boundary. In particular, redirects never reach the client.
function forward(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  entry: Registration,
  body?: Buffer,
) {
  const inspected = entry.provider.unattendedAgentTools === true;
  const transport = entry.target.protocol === "https:" ? NodeHttps : NodeHttp;
  const clientAbort = new AbortController();
  const timeoutMs =
    request.method === "POST"
      ? (entry.provider.toolTimeoutMs ?? DEFAULT_POST_PROXY_TIMEOUT_MS)
      : request.method === "DELETE"
        ? DEFAULT_DELETE_PROXY_TIMEOUT_MS
        : undefined;
  const signal =
    timeoutMs !== undefined
      ? AbortSignal.any([clientAbort.signal, AbortSignal.timeout(timeoutMs)])
      : clientAbort.signal;
  const upstream = transport.request(
    entry.target,
    {
      method: request.method,
      signal,
      headers: {
        ...pickHeaders(request.headers, [
          "accept",
          "content-type",
          "mcp-method",
          "mcp-name",
          "mcp-protocol-version",
          "mcp-session-id",
          "last-event-id",
        ]),
        ...(inspected ? { "accept-encoding": "identity" } : {}),
        ...(body === undefined ? {} : { "content-length": String(body.length) }),
        authorization: Redacted.value(entry.authorization),
      },
    },
    (incoming) => {
      const status = incoming.statusCode ?? 502;
      if (status >= 300 && status < 400) {
        incoming.destroy();
        response.writeHead(502).end();
        return;
      }
      const headers = pickHeaders(incoming.headers, [
        "content-type",
        "content-encoding",
        "mcp-protocol-version",
        "mcp-session-id",
        "retry-after",
      ]);
      if (inspected) return forwardInspectedResponse(incoming, response, status, headers);
      response.writeHead(status, headers);
      incoming.on("error", () => response.destroy());
      incoming.pipe(response);
    },
  );
  upstream.on("error", () => {
    if (response.destroyed) return;
    if (response.headersSent) response.destroy();
    else response.writeHead(502).end();
  });
  const abortUpstream = () => {
    if (!clientAbort.signal.aborted) {
      clientAbort.abort();
    }
    request.unpipe(upstream);
    upstream.destroy();
  };
  request.once("close", () => {
    if (!request.complete) {
      abortUpstream();
    }
  });
  response.once("close", () => {
    if (!response.writableFinished) {
      abortUpstream();
    }
  });
  if (body === undefined) request.pipe(upstream);
  else upstream.end(body);
}

// Unattended POST bodies are read whole so `initialize` can drop the elicitation capability.
function forwardRoute(
  request: NodeHttp.IncomingMessage,
  response: NodeHttp.ServerResponse,
  entry: Registration,
) {
  if (entry.provider.unattendedAgentTools !== true || request.method !== "POST")
    return forward(request, response, entry);
  const chunks: Buffer[] = [];
  let size = 0;
  request.on("data", (chunk: Buffer) => {
    size += chunk.length;
    if (size <= UNATTENDED_MAX_MESSAGE_BYTES) chunks.push(chunk);
  });
  request.on("end", () => {
    if (size > UNATTENDED_MAX_MESSAGE_BYTES) response.writeHead(413).end();
    else forward(request, response, entry, withoutElicitationCapability(Buffer.concat(chunks)));
  });
  request.on("error", () => response.destroy());
}

export const layer = (origins: ReadonlySet<string>) =>
  Layer.effect(
    ThreadMcpServers,
    Effect.gen(function* () {
      const threads = new Map<ThreadId, ThreadRegistration>();
      const routes = new Map<string, Registration>();
      const lock = yield* KeyedLock.make<ThreadId>();
      const server = yield* Effect.acquireRelease(
        Effect.tryPromise({
          try: () =>
            new Promise<NodeHttp.Server>((resolve, reject) => {
              const listening = NodeHttp.createServer((req, res) => {
                const address = listening.address();
                const route = routes.get(req.url ?? "");
                if (
                  route === undefined ||
                  req.headers.origin !== undefined ||
                  typeof address !== "object" ||
                  address === null ||
                  req.headers.host !== `127.0.0.1:${address.port}` ||
                  !["GET", "POST", "DELETE"].includes(req.method ?? "")
                ) {
                  res.writeHead(404).end();
                  return;
                }
                forwardRoute(req, res, route);
              });
              listening.once("error", reject);
              listening.listen(0, "127.0.0.1", () => resolve(listening));
            }),
          catch: () => attachmentDenied(),
        }),
        (server) =>
          Effect.sync(() => {
            server.close();
            server.closeAllConnections();
          }),
      );
      const address = server.address();
      if (address === null || typeof address === "string") return yield* attachmentDenied();
      const localOrigin = `http://127.0.0.1:${address.port}`;

      const replace = (threadId: ThreadId, next?: ThreadRegistration) => {
        for (const entry of threads.get(threadId)?.servers ?? []) routes.delete(entry.path);
        if (next === undefined) threads.delete(threadId);
        else {
          threads.set(threadId, next);
          for (const entry of next.servers) routes.set(entry.path, entry);
        }
      };

      return ThreadMcpServers.of({
        read: Effect.fn("ThreadMcpServers.read")((threadId: ThreadId) =>
          Effect.sync(() => (threads.get(threadId)?.servers ?? []).map(({ provider }) => provider)),
        ),
        deleteThread: Effect.fn("ThreadMcpServers.deleteThread")((threadId: ThreadId) =>
          lock.withLock(
            threadId,
            Effect.sync(() => {
              replace(threadId, undefined);
            }),
          ),
        ),
        aroundStandalone: Effect.fn("ThreadMcpServers.aroundStandalone")(
          <A, E, R, CheckError>(
            threadId: ThreadId,
            dispatch: Effect.Effect<A, E, R>,
            assertIdle: Effect.Effect<void, CheckError, R>,
          ) => {
            if (!threadId.startsWith("work-learning-") && !threads.get(threadId)?.assistantConsent)
              return dispatch;
            return lock.withLock(
              threadId,
              Effect.gen(function* () {
                yield* assertIdle;
                const previous = threads.get(threadId);
                if (!previous?.servers.length) return yield* dispatch;
                // Preserve the owner and deduplication ledger, but revoke the local tool routes.
                replace(threadId, { ...previous, servers: [] });
                return yield* dispatch;
              }),
            );
          },
        ),
        around: Effect.fn("ThreadMcpServers.around")(
          <A, E, R>(
            input: Attachment,
            dispatch: Effect.Effect<A, E, R>,
            beforeUpdate?: (topologyChanged: boolean) => Effect.Effect<void, E, R>,
          ) => {
            const { thread } = input.scope;
            const client = asAtumMcpScope(input.scope)?.client;
            const consent = client?.nativeConsent;
            if (
              input.unattendedAgentTools &&
              (!input.launch ||
                consent?.audience !== "owner_schedule" ||
                input.cloudBrowserRelay ||
                input.servers?.length !== 1 ||
                input.servers[0]?.name !== ATUM_AGENT_TOOLS_NAME)
            )
              return Effect.fail(attachmentDenied());
            const previousLearning = threads.get(input.threadId)?.assistantConsent;
            if (
              (input.assistantLearning ||
                previousLearning ||
                input.threadId.startsWith("work-learning-")) &&
              (consent?.audience !== "owner_dm" || !input.servers?.length || thread !== undefined)
            )
              return Effect.fail(attachmentDenied());
            if (client === undefined || thread !== undefined || client.access === "read-only")
              return input.cloudBrowserRelay
                ? Effect.fail(cloudBrowserRelayRequired())
                : input.servers === undefined
                  ? dispatch
                  : Effect.fail(attachmentDenied());
            if (
              !input.cloudBrowserRelay &&
              input.servers === undefined &&
              !input.launch &&
              !threads.has(input.threadId)
            )
              return dispatch;
            return lock.withLock(
              input.threadId,
              Effect.gen(function* () {
                const previous = threads.get(input.threadId);
                const assistantConsent =
                  input.assistantLearning || previous?.assistantConsent ? consent : undefined;
                if (
                  (previous !== undefined &&
                    Boolean(assistantConsent) !== Boolean(previous.assistantConsent)) ||
                  (previous?.assistantConsent !== undefined &&
                    (assistantConsent === undefined ||
                      !sameLearningOwner(previous.assistantConsent, assistantConsent))) ||
                  (assistantConsent !== undefined && input.servers?.length !== 1)
                )
                  return yield* attachmentDenied();
                if (
                  previous === undefined
                    ? !input.launch
                    : previous.ownerSessionId !== client.sessionId &&
                      assistantConsent === undefined &&
                      !sameNativeConsentPrincipal(previous.nativeConsent, consent)
                )
                  return input.servers === undefined && !input.cloudBrowserRelay
                    ? yield* dispatch
                    : yield* attachmentDenied();
                if (previous?.accepted.has(input.commandId)) return yield* dispatch;
                if (
                  input.cloudBrowserRelay &&
                  (input.servers?.length !== 1 || input.servers[0]?.name !== ATUM_AGENT_TOOLS_NAME)
                )
                  return yield* cloudBrowserRelayRequired();
                const authorizations = asAtumMcpScope(input.scope)?.threadMcpAuthorization;
                const entries: Registration[] = [];
                for (const { name, url, headersRef, toolTimeoutMs = 180_000 } of input.servers ??
                  []) {
                  const target = URL.parse(url);
                  const authorization = authorizations?.get(headersRef);
                  if (
                    target === null ||
                    !origins.has(target.origin) ||
                    target.username ||
                    target.password ||
                    target.hash ||
                    target.search ||
                    !authorization ||
                    ((assistantConsent !== undefined || input.unattendedAgentTools === true) &&
                      (name !== ATUM_AGENT_TOOLS_NAME ||
                        !isAdmittedAgentMcpPathname(
                          target.pathname,
                          consent,
                          input.unattendedAgentTools === true && assistantConsent === undefined,
                        ))) ||
                    name === "t3-code" ||
                    name.startsWith("t3-code-") ||
                    entries.some((entry) => entry.provider.name === name)
                  )
                    return yield* invalid();
                  // A credential rotation keeps the provider-facing endpoint byte-stable.
                  const path =
                    previous?.servers.find(
                      (entry) =>
                        entry.provider.name === name &&
                        entry.target.href === target.href &&
                        entry.provider.toolTimeoutMs === toolTimeoutMs,
                    )?.path ?? `/${NodeCrypto.randomUUID()}`;
                  entries.push({
                    path,
                    provider: {
                      name,
                      url: localOrigin + path,
                      toolTimeoutMs,
                      ...(input.cloudBrowserRelay ? { cloudBrowserRelay: true } : {}),
                      ...(input.unattendedAgentTools ? { unattendedAgentTools: true } : {}),
                    },
                    target,
                    authorization,
                  });
                }
                const retainedServers = (previous?.servers ?? []).filter((entry) => {
                  if (!entry.provider.unattendedAgentTools) return true;
                  return (
                    entry.provider.name === ATUM_AGENT_TOOLS_NAME &&
                    consent?.audience === "owner_schedule" &&
                    isAdmittedAgentMcpPathname(entry.target.pathname, consent, true)
                  );
                });
                const nextServers = input.servers === undefined ? retainedServers : entries;
                const next = {
                  ownerSessionId: client.sessionId,
                  ...(assistantConsent === undefined ? {} : { assistantConsent }),
                  ...(consent === undefined ? {} : { nativeConsent: consent }),
                  servers: nextServers,
                  accepted: previous?.accepted ?? new Set<CommandId>(),
                };
                if (beforeUpdate !== undefined) {
                  const old = previous?.servers ?? [];
                  const topologyChanged =
                    old.length !== nextServers.length ||
                    nextServers.some((entry, i) => entry.path !== old[i]?.path);
                  if (input.servers !== undefined || topologyChanged) {
                    yield* beforeUpdate(topologyChanged);
                  }
                }
                replace(input.threadId, next);
                return yield* Effect.uninterruptibleMask((restore) =>
                  restore(dispatch).pipe(
                    Effect.tap(() =>
                      Effect.sync(() => {
                        next.accepted.add(input.commandId);
                      }),
                    ),
                    Effect.onExit((exit) =>
                      Exit.isFailure(exit) &&
                      !(
                        input.launch === true &&
                        (next.accepted.has(input.commandId) || Cause.hasInterruptsOnly(exit.cause))
                      )
                        ? Effect.sync(() => replace(input.threadId, previous))
                        : Effect.void,
                    ),
                  ),
                );
              }),
            );
          },
        ),
      });
    }),
  );

export const configure = (configuredOrigins: string | undefined) => {
  if (configuredOrigins === undefined) return undefined;
  const origins = new Set<string>();
  for (const origin of configuredOrigins.split(",")) {
    const url = URL.parse(origin.trim());
    if (
      url === null ||
      url.href !== url.origin + "/" ||
      url.hostname.includes("*") ||
      (url.protocol !== "https:" && !(url.protocol === "http:" && url.hostname === "127.0.0.1"))
    )
      return undefined;
    origins.add(url.origin);
  }
  return layer(origins);
};

export function authorizationReferences(header: string | undefined) {
  if (header === undefined || header.length > 8_192) return undefined;
  try {
    const value: unknown = JSON.parse(header);
    if (typeof value !== "object" || value === null || Array.isArray(value)) return undefined;
    return new Map(
      Object.entries(value).flatMap(([key, authorization]) =>
        typeof authorization === "string" &&
        /^Bearer [A-Za-z0-9._~+/=-]{1,2048}$/.test(authorization)
          ? [[key, Redacted.make(authorization)] as const]
          : [],
      ),
    );
  } catch {
    return undefined;
  }
}

export const aroundDispatch = <A, E, R>(
  input: Attachment,
  dispatch: Effect.Effect<A, E, R>,
  beforeUpdate?: (topologyChanged: boolean) => Effect.Effect<void, E, R>,
) =>
  Effect.serviceOption(ThreadMcpServers).pipe(
    Effect.flatMap((relay) =>
      Option.isSome(relay)
        ? relay.value.around(input, dispatch, beforeUpdate)
        : input.cloudBrowserRelay
          ? Effect.fail(cloudBrowserRelayRequired())
          : input.servers === undefined
            ? dispatch
            : Effect.fail(attachmentDenied()),
    ),
  );
