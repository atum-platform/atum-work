// @effect-diagnostics nodeBuiltinImport:off -- Pure synchronous hashing keeps page matching bounded without a runtime dependency.
import * as NodeCrypto from "node:crypto";
import { OrchestratorMcpFailure, type ThreadId } from "@t3tools/contracts";
import type { HtmlRenderReference } from "@t3tools/shared/htmlRender";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import type { ManagedMcpServer, McpProviderSessionConfig } from "./mcpSession.ts";

// Other providers may never consume these references.
const MAX_KEPT_HTML_RENDERS = 64;

// Antigravity truncates long HTML arguments to a marked tail of at most 8,000 characters.
const BOUNDED_TEXT_MARKER = "[Earlier output truncated]\n\n";
const KEPT_HTML_END_LENGTH = 8_000;

interface KeptHtmlRender {
  readonly path: string | undefined;
  readonly title: string;
  readonly height: number;
  readonly htmlLength: number;
  readonly htmlHash: string;
  readonly htmlEnd: string;
  readonly reference: HtmlRenderReference;
}

const hashHtml = (html: string) => NodeCrypto.createHash("sha256").update(html).digest("hex");

type ReadThreadServers = (threadId: ThreadId) => Effect.Effect<ReadonlyArray<ManagedMcpServer>>;

interface ManagedServerGroups {
  readonly host: ReadonlyArray<ManagedMcpServer>;
  readonly relay: ReadonlyArray<ManagedMcpServer>;
}

export class McpProviderSessions extends Context.Service<
  McpProviderSessions,
  {
    readonly set: (config: McpProviderSessionConfig) => Effect.Effect<void>;
    readonly read: (threadId: ThreadId) => Effect.Effect<McpProviderSessionConfig | undefined>;
    readonly readManagedServerGroupsForThread: (
      threadId: ThreadId,
    ) => Effect.Effect<ManagedServerGroups>;
    readonly readManagedServersForThread: (
      threadId: ThreadId | null,
    ) => Effect.Effect<ReadonlyArray<ManagedMcpServer>>;
    readonly clear: (threadId: ThreadId) => Effect.Effect<void>;
    readonly recordHtmlRender: (
      threadId: ThreadId,
      input: {
        readonly html: string;
        readonly path?: string | undefined;
        readonly title: string;
        readonly height: number;
      },
      reference: HtmlRenderReference,
    ) => Effect.Effect<void>;
    // A reported attachment consumes that exact page; otherwise the oldest page for a path, or a
    // unique inline match.
    readonly takeHtmlRender: (
      threadId: ThreadId,
      input: PageInput,
      reported?: HtmlRenderReference,
    ) => Effect.Effect<HtmlRenderReference | undefined>;
  }
>()("@t3tools/provider-core/server/McpProviderSessions") {}

export const cloudBrowserRelayRequired = () =>
  new OrchestratorMcpFailure({
    code: "thread_mcp_cloud_browser_required",
    message: "Cloud browser relay requires an authenticated S2 tool attachment.",
  });

export const requireCloudBrowserRelayAttachment = Effect.fn(
  "McpProviderSessions.requireCloudBrowserRelayAttachment",
)(function* (sessions: McpProviderSessions["Service"], threadId: ThreadId) {
  const { relay } = yield* sessions.readManagedServerGroupsForThread(threadId);
  const [attachment] = relay;
  // ThreadMcpServers sets the marker after validating the binding, origin, and authorization.
  if (relay.length !== 1 || !attachment?.cloudBrowserRelay)
    return yield* cloudBrowserRelayRequired();
  return attachment;
});

interface PageInput {
  readonly html?: unknown;
  readonly path?: unknown;
  readonly title?: unknown;
  readonly height?: unknown;
}

const matchingPageIndex = (kept: ReadonlyArray<KeptHtmlRender>, input: PageInput): number => {
  const height =
    typeof input.height === "string" && input.height.trim() !== ""
      ? Number(input.height)
      : input.height;
  const sameFrame = (page: KeptHtmlRender) => page.title === input.title && page.height === height;
  const path = input.path;
  // The handler refuses a call with both sources, so it published nothing to recover. Its decoder
  // reads null as an omitted source.
  if (path !== undefined && path !== null && input.html !== undefined && input.html !== null) {
    return -1;
  }
  if (typeof path === "string" && path.length > 0) {
    // An edited file is published again under the same path; completions arrive in publish order.
    return kept.findIndex((page) => page.path === path && sameFrame(page));
  }
  const html = input.html;
  if (typeof html !== "string" || html.length === 0) {
    return -1;
  }
  const htmlHash = hashHtml(html);
  const tail = html.startsWith(BOUNDED_TEXT_MARKER)
    ? html.slice(BOUNDED_TEXT_MARKER.length)
    : undefined;
  const matches = kept.flatMap((page, index) =>
    page.path === undefined &&
    sameFrame(page) &&
    (page.htmlHash === htmlHash ||
      (tail !== undefined &&
        tail.length > 0 &&
        tail.length < page.htmlLength &&
        page.htmlEnd.endsWith(tail)))
      ? [index]
      : [],
  );
  // Identical pages are interchangeable, so repeats are taken in publish order.
  if (matches.length > 1 && matches.every((index) => kept[index]!.htmlHash === htmlHash)) {
    return matches[0]!;
  }
  return matches.length === 1 ? matches[0]! : -1;
};

const make = Effect.fnUntraced(function* (
  readManagedServers: Effect.Effect<ReadonlyArray<ManagedMcpServer>>,
  readThreadServers: ReadThreadServers,
) {
  const sessions = yield* Ref.make(new Map<ThreadId, McpProviderSessionConfig>());
  const htmlRenders = yield* Ref.make(new Map<ThreadId, ReadonlyArray<KeptHtmlRender>>());
  const readManagedServerGroupsForThread = Effect.fn(
    "McpProviderSessions.readManagedServerGroupsForThread",
  )(function* (threadId: ThreadId) {
    const relay = yield* readThreadServers(threadId);
    if (relay.some((entry) => entry.cloudBrowserRelay || entry.unattendedAgentTools))
      return { host: [], relay };
    const host = yield* readManagedServers;
    return {
      host: relay.length === 0 ? host : host.filter((server) => !server.omitWhenRelayAttached),
      relay: relay.filter((entry) => !host.some(({ name }) => name === entry.name)),
    };
  });

  return McpProviderSessions.of({
    readManagedServerGroupsForThread,
    readManagedServersForThread: Effect.fn("McpProviderSessions.readManagedServersForThread")(
      (threadId: ThreadId | null) =>
        threadId === null
          ? readManagedServers
          : readManagedServerGroupsForThread(threadId).pipe(
              Effect.map(({ host, relay }) => [...host, ...relay]),
            ),
    ),
    set: Effect.fn("McpProviderSessions.set")(function* (config) {
      const current = yield* Ref.get(sessions);
      if (current.get(config.threadId)?.providerSessionId !== config.providerSessionId) {
        yield* Ref.update(htmlRenders, (kept) => {
          const next = new Map(kept);
          next.delete(config.threadId);
          return next;
        });
      }
      yield* Ref.update(sessions, (current) => new Map(current).set(config.threadId, config));
    }),
    read: Effect.fn("McpProviderSessions.read")(function (threadId) {
      return Ref.get(sessions).pipe(Effect.map((current) => current.get(threadId)));
    }),
    clear: Effect.fn("McpProviderSessions.clear")(function (threadId) {
      return Ref.update(sessions, (current) => {
        const next = new Map(current);
        next.delete(threadId);
        return next;
      }).pipe(
        Effect.andThen(
          Ref.update(htmlRenders, (current) => {
            const next = new Map(current);
            next.delete(threadId);
            return next;
          }),
        ),
      );
    }),
    recordHtmlRender: Effect.fn("McpProviderSessions.recordHtmlRender")(
      function (threadId, input, reference) {
        return Ref.update(htmlRenders, (current) =>
          new Map(current).set(
            threadId,
            [
              ...(current.get(threadId) ?? []),
              {
                path: input.path,
                title: input.title,
                height: input.height,
                htmlLength: input.html.length,
                htmlHash: hashHtml(input.html),
                // Copy the tail so its backing storage cannot retain the entire HTML string.
                htmlEnd: Buffer.from(input.html.slice(-KEPT_HTML_END_LENGTH), "utf16le").toString(
                  "utf16le",
                ),
                reference,
              },
            ].slice(-MAX_KEPT_HTML_RENDERS),
          ),
        );
      },
    ),
    takeHtmlRender: Effect.fn("McpProviderSessions.takeHtmlRender")(
      function (threadId, input, reported) {
        return Ref.modify(htmlRenders, (current) => {
          const kept = current.get(threadId) ?? [];
          const index =
            reported === undefined
              ? matchingPageIndex(kept, input)
              : kept.findIndex((page) => page.reference.attachmentId === reported.attachmentId);
          if (index === -1) {
            return [undefined, current];
          }
          const rest = kept.filter((_, keptIndex) => keptIndex !== index);
          const next = new Map(current);
          if (rest.length === 0) {
            next.delete(threadId);
          } else {
            next.set(threadId, rest);
          }
          return [kept[index]!.reference, next];
        });
      },
    ),
  });
});

export const layerWithManagedServers = (
  readManagedServers: Effect.Effect<ReadonlyArray<ManagedMcpServer>>,
  readThreadServers: ReadThreadServers = () => Effect.succeed([]),
) => Layer.effect(McpProviderSessions, make(readManagedServers, readThreadServers));

export const layer = layerWithManagedServers(Effect.succeed([]));
