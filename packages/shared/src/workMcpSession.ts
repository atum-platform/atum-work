import type { OrchestratorMcpFailure, ThreadId } from "@t3tools/contracts";
import * as Effect from "effect/Effect";

import { makeAtumOrchestratorMcpFailure } from "./atumOrchestratorMcp.ts";

/** Server-local HTTP MCP registration supplied by the host app. */
export interface ManagedMcpServer {
  readonly name: string;
  readonly url: string;
  readonly authorizationHeader?: string;
  readonly toolTimeoutMs?: number;
  readonly omitWhenRelayAttached?: true;
  readonly cloudBrowserRelay?: true;
  readonly unattendedAgentTools?: true;
}

export interface ManagedServerGroups {
  readonly host: ReadonlyArray<ManagedMcpServer>;
  readonly relay: ReadonlyArray<ManagedMcpServer>;
}

/** Atum-specific fields attached to `McpProviderSessionConfig` objects in memory. */
export interface AtumMcpSessionMeta {
  /** Snapshot at session creation; settings edits apply to fresh sessions. */
  readonly agentInstructions?: string | undefined;
  /** Versioned with the conversation, including on provider resume. */
  readonly workPresentation?: boolean | undefined;
  /** Present when the server lets this credential list and call only these tools. */
  readonly toolAllowList?: ReadonlySet<string> | undefined;
}

export function readAtumMcpSessionMeta(session: unknown): AtumMcpSessionMeta {
  if (typeof session !== "object" || session === null) return {};
  const record = session as Record<string, unknown>;
  return {
    ...(typeof record.agentInstructions === "string"
      ? { agentInstructions: record.agentInstructions }
      : {}),
    ...(typeof record.workPresentation === "boolean"
      ? { workPresentation: record.workPresentation }
      : {}),
    ...(record.toolAllowList instanceof Set
      ? { toolAllowList: record.toolAllowList as ReadonlySet<string> }
      : {}),
  };
}

export function workMcpServerName(session: unknown): string {
  return readAtumMcpSessionMeta(session).workPresentation === true ? "atum-work" : "t3-code";
}

export interface AtumManagedMcpHandlers {
  readonly readManagedServerGroupsForThread: (
    threadId: ThreadId,
  ) => Effect.Effect<ManagedServerGroups>;
  readonly readManagedServersForThread: (
    threadId: ThreadId | null,
  ) => Effect.Effect<ReadonlyArray<ManagedMcpServer>>;
}

const EMPTY_GROUPS: ManagedServerGroups = { host: [], relay: [] };
const managedMcpByService = new WeakMap<object, AtumManagedMcpHandlers>();

export function attachAtumManagedMcpServers<T extends object>(
  service: T,
  handlers: AtumManagedMcpHandlers,
): T {
  managedMcpByService.set(service, handlers);
  return service;
}

export function readManagedServerGroupsForThread(
  sessions: object,
  threadId: ThreadId,
): Effect.Effect<ManagedServerGroups> {
  const handlers = managedMcpByService.get(sessions);
  return handlers ? handlers.readManagedServerGroupsForThread(threadId) : Effect.succeed(EMPTY_GROUPS);
}

export function readManagedServersForThread(
  sessions: object,
  threadId: ThreadId | null,
): Effect.Effect<ReadonlyArray<ManagedMcpServer>> {
  const handlers = managedMcpByService.get(sessions);
  return handlers ? handlers.readManagedServersForThread(threadId) : Effect.succeed([]);
}

export const cloudBrowserRelayRequired = (): OrchestratorMcpFailure =>
  makeAtumOrchestratorMcpFailure(
    "thread_mcp_cloud_browser_required",
    "Cloud browser relay requires an authenticated S2 tool attachment.",
  );

export const requireCloudBrowserRelayAttachment = Effect.fn(
  "AtumManagedMcpServers.requireCloudBrowserRelayAttachment",
)(function* (sessions: object, threadId: ThreadId) {
  const { relay } = yield* readManagedServerGroupsForThread(sessions, threadId);
  const [attachment] = relay;
  // ThreadMcpServers sets the marker after validating the binding, origin, and authorization.
  if (relay.length !== 1 || !attachment?.cloudBrowserRelay) {
    return yield* cloudBrowserRelayRequired();
  }
  return attachment;
});

/** Atum-specific optional flags carried on `ProviderAdapterOpenSessionInput` in memory. */
export interface AtumOpenSessionFlags {
  readonly unattended?: true | undefined;
  readonly cloudBrowserRelay?: true | undefined;
}

export function readAtumOpenSessionFlags(input: unknown): AtumOpenSessionFlags {
  if (typeof input !== "object" || input === null) return {};
  const record = input as Record<string, unknown>;
  return {
    ...(record.unattended === true ? { unattended: true as const } : {}),
    ...(record.cloudBrowserRelay === true ? { cloudBrowserRelay: true as const } : {}),
  };
}
