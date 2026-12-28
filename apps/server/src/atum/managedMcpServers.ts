import type { ThreadId } from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  attachAtumManagedMcpServers,
  type ManagedMcpServer,
  type ManagedServerGroups,
} from "@t3tools/shared/workMcpSession";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";

export {
  cloudBrowserRelayRequired,
  readManagedServerGroupsForThread,
  readManagedServersForThread,
  requireCloudBrowserRelayAttachment,
  type ManagedMcpServer,
  type ManagedServerGroups,
} from "@t3tools/shared/workMcpSession";

type ReadThreadServers = (threadId: ThreadId) => Effect.Effect<ReadonlyArray<ManagedMcpServer>>;

/**
 * Wraps upstream `McpProviderSessions.layer` with host-supplied and relay-supplied managed HTTP
 * MCP servers while keeping `packages/provider-core/src/server/McpProviderSessions.ts` verbatim.
 */
export const layerWithManagedServers = (
  readManagedServers: Effect.Effect<ReadonlyArray<ManagedMcpServer>>,
  readThreadServers: ReadThreadServers = () => Effect.succeed([]),
): Layer.Layer<McpProviderSessions.McpProviderSessions> =>
  Layer.effect(
    McpProviderSessions.McpProviderSessions,
    Effect.map(McpProviderSessions.McpProviderSessions, (base) => {
      const readManagedServerGroupsForThread = Effect.fn(
        "AtumManagedMcpServers.readManagedServerGroupsForThread",
      )(function* (threadId: ThreadId): Effect.fn.Return<ManagedServerGroups> {
        const relay = yield* readThreadServers(threadId);
        if (relay.some((entry) => entry.cloudBrowserRelay || entry.unattendedAgentTools)) {
          return { host: [], relay };
        }
        const host = yield* readManagedServers;
        return {
          host: relay.length === 0 ? host : host.filter((entry) => !entry.omitWhenRelayAttached),
          relay,
        };
      });

      const readManagedServersForThread = Effect.fn(
        "AtumManagedMcpServers.readManagedServersForThread",
      )(function* (threadId: ThreadId | null): Effect.fn.Return<ReadonlyArray<ManagedMcpServer>> {
        if (threadId === null) {
          return yield* readManagedServers;
        }
        const { host, relay } = yield* readManagedServerGroupsForThread(threadId);
        return [...host, ...relay];
      });

      const wrapped = McpProviderSessions.McpProviderSessions.of({ ...base });
      return attachAtumManagedMcpServers(wrapped, {
        readManagedServerGroupsForThread,
        readManagedServersForThread,
      });
    }),
  ).pipe(Layer.provide(McpProviderSessions.layer));
