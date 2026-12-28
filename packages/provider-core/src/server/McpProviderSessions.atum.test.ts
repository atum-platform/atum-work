import { ThreadId } from "@t3tools/contracts";
import {
  attachAtumManagedMcpServers,
  readManagedServerGroupsForThread,
  readManagedServersForThread,
  type ManagedMcpServer,
} from "@t3tools/shared/workMcpSession";
import { expect, it } from "@effect/vitest";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";

import * as McpProviderSessions from "./McpProviderSessions.ts";

it.effect("isolates relay MCP attachments to their own thread and omits superseded host servers", () =>
  Effect.gen(function* () {
    const attached = ThreadId.make("thread-attached");
    const owner = ThreadId.make("thread-owner");
    const host = {
      name: "atum-account-google-1234",
      url: "http://127.0.0.1:4100/mcp/google",
    } satisfies ManagedMcpServer;
    const superseded = {
      name: "atum-account-owner-chats-1234",
      url: "http://127.0.0.1:4100/mcp/owner-chats",
      omitWhenRelayAttached: true as const,
    } satisfies ManagedMcpServer;
    const relay = {
      name: "atum-remote-tools",
      url: "http://127.0.0.1:4200/mcp/relay",
    } satisfies ManagedMcpServer;
    const hostServers = [host, superseded];
    const attachment = yield* Ref.make<ReadonlyArray<ManagedMcpServer>>([relay]);

    const layer = Layer.effect(
      McpProviderSessions.McpProviderSessions,
      Effect.map(McpProviderSessions.McpProviderSessions, (base) => {
        const readManagedServerGroups = (threadId: ThreadId) =>
          Effect.gen(function* () {
            const rel = threadId === attached ? yield* Ref.get(attachment) : [];
            return {
              host: rel.length === 0 ? hostServers : hostServers.filter((e) => !e.omitWhenRelayAttached),
              relay: rel,
            };
          });
        const wrapped = McpProviderSessions.McpProviderSessions.of({ ...base });
        return attachAtumManagedMcpServers(wrapped, {
          readManagedServerGroupsForThread: readManagedServerGroups,
          readManagedServersForThread: (threadId) =>
            threadId === null
              ? Effect.succeed(hostServers)
              : readManagedServerGroups(threadId).pipe(Effect.map((g) => [...g.host, ...g.relay])),
        });
      }),
    ).pipe(Layer.provide(McpProviderSessions.layer));

    yield* Effect.gen(function* () {
      const sessions = yield* McpProviderSessions.McpProviderSessions;
      expect(yield* readManagedServersForThread(sessions, attached)).toEqual([host, relay]);
      expect(yield* readManagedServersForThread(sessions, owner)).toEqual(hostServers);
      expect(yield* readManagedServersForThread(sessions, null)).toEqual(hostServers);
      expect((yield* readManagedServerGroupsForThread(sessions, attached)).relay).toEqual([relay]);

      yield* Ref.set(attachment, []);
      expect(yield* readManagedServersForThread(sessions, attached)).toEqual(hostServers);
    }).pipe(Effect.provide(layer));
  }),
);
