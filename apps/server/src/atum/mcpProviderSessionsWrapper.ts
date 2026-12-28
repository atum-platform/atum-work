import {
  EnvironmentId,
  linkOriginIsFenced,
  type OrchestrationV2AppThread,
  type ThreadId,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import {
  EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  type McpProviderSessionTools,
} from "@t3tools/provider-core/server/mcpSession";
import { attachAtumManagedMcpServers, readManagedServerGroupsForThread, readManagedServersForThread, readAtumMcpSessionMeta } from "@t3tools/shared/workMcpSession";
import {
  DEFAULT_ATUM_WORK_SETTINGS,
  resolveAtumWorkProjectSettings,
} from "@t3tools/shared/workSettings";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as SqlClient from "effect/sql/SqlClient";

import * as McpSessionRegistry from "../mcp/McpSessionRegistry.ts";
import * as ThreadMcpServers from "../mcp/ThreadMcpServers.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import {
  AtumWorkSettingsService,
  getAtumWorkSettingsOrDefault,
} from "./atumWorkSettingsService.ts";
import { OWN_THREAD_TOOL_ALLOW_LIST } from "./mcpInvocationHelpers.ts";
import { issueAtumMcpCredential } from "./mcpSessionRegistryWrapper.ts";
import { AtumActiveOpenSessionFlags } from "./providerSessionManagerWrapper.ts";
import { snapshotWorkPresentation } from "./workPresentationStore.ts";

interface CachedThreadPresentation {
  readonly workPresentation: boolean;
  readonly agentInstructions: string;
}

const agentTools = (
  servers: McpProviderSessionTools["servers"],
  disabledSkills: McpProviderSessionTools["disabledSkills"],
): McpProviderSessionTools => ({
  ...EMPTY_MCP_PROVIDER_SESSION_TOOLS,
  servers,
  disabledSkills,
});

/**
 * Computes the own-thread tool allow-list for a thread started via a fenced peer link
 * (and any subagent below it), failing closed if lineage cannot be read.
 */
export const linkedThreadToolAllowList = Effect.fn("AtumMcpSessions.linkedThreadToolAllowList")(
  function* (
    projectionStore: ProjectionStore.ProjectionStoreV2["Service"],
    threadId: ThreadId,
  ) {
    let current: ThreadId | null = threadId;
    for (let depth = 0; current !== null && depth < 16; depth += 1) {
      const thread: Option.Option<OrchestrationV2AppThread> = yield* projectionStore
        .getThread(current)
        .pipe(Effect.option);
      if (Option.isNone(thread)) return OWN_THREAD_TOOL_ALLOW_LIST;
      const origin = thread.value.linkOrigin;
      if (origin !== undefined && linkOriginIsFenced(origin)) {
        return OWN_THREAD_TOOL_ALLOW_LIST;
      }
      current =
        thread.value.lineage.relationshipToParent === "subagent"
          ? thread.value.lineage.parentThreadId
          : null;
    }
    return current === null ? undefined : OWN_THREAD_TOOL_ALLOW_LIST;
  },
);

/**
 * Wraps `McpSessionRegistry` and `McpProviderSessions` so upstream `ProviderSessionManager.ts`
 * remains untouched while Atum enforces:
 * - `snapshotWorkPresentation` (`work_thread_presentation` epoch & frozen `agentInstructions`),
 * - `linkedThreadToolAllowList` on fenced peer link credentials,
 * - `withholdUnadmittedWorkServers` on Work threads,
 * - `agentInstructions` attachment onto `McpProviderSessions.set`.
 */
export function wrapMcpProviderSessionsForAtum<E1, R1, E2, R2>(
  baseRegistryLayer: Layer.Layer<McpSessionRegistry.McpSessionRegistry, E1, R1>,
  baseSessionsLayer: Layer.Layer<McpProviderSessions.McpProviderSessions, E2, R2>,
): Layer.Layer<
  McpSessionRegistry.McpSessionRegistry | McpProviderSessions.McpProviderSessions,
  E1 | E2,
  R1 | R2 | ProjectionStore.ProjectionStoreV2 | SqlClient.SqlClient
> {
  const presentationByThread = new Map<ThreadId, CachedThreadPresentation>();

  const wrappedRegistryLayer = Layer.effect(
    McpSessionRegistry.McpSessionRegistry,
    Effect.gen(function* () {
      const baseRegistry = yield* McpSessionRegistry.McpSessionRegistry;
      const baseSessions = yield* McpProviderSessions.McpProviderSessions;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const sql = yield* SqlClient.SqlClient;
      const workSettingsService = yield* Effect.serviceOption(AtumWorkSettingsService);

      const readWorkSettings = getAtumWorkSettingsOrDefault.pipe(
        Option.isSome(workSettingsService)
          ? Effect.provideService(AtumWorkSettingsService, workSettingsService.value)
          : (eff) => eff,
      );

      return McpSessionRegistry.McpSessionRegistry.of({
        ...baseRegistry,
        issue: (input) =>
          Effect.gen(function* () {
            const flags = yield* AtumActiveOpenSessionFlags;
            if (flags?.unattended || flags?.cloudBrowserRelay) {
              // Stock prepare requires an ID. Never mint or publish a bearer for isolated sessions.
              return { config: {
                threadId: input.threadId, providerInstanceId: input.providerInstanceId,
                environmentId: EnvironmentId.make("isolated"),
                providerSessionId: "isolated:" + input.threadId,
                endpoint: "", authorizationHeader: "", browserToolsAvailable: false,
              } };
            }
            const existing = yield* baseSessions.read(input.threadId);
            const lineage = yield* projectionStore.getThread(input.threadId).pipe(
              Effect.map((thread) => thread.lineage),
              Effect.orElseSucceed(() => undefined),
            );
            const toolAllowList = yield* linkedThreadToolAllowList(projectionStore, input.threadId);
            const configuredInstructions =
              readAtumMcpSessionMeta(existing).agentInstructions ??
              (yield* Effect.gen(function* () {
                const workSettings = yield* readWorkSettings;
                const thread = yield* projectionStore.getThread(input.threadId);
                return resolveAtumWorkProjectSettings(workSettings, thread.projectId)
                  .agentInstructions;
              }).pipe(Effect.orElseSucceed(() => DEFAULT_ATUM_WORK_SETTINGS.agentInstructions)));

            const presentation = yield* snapshotWorkPresentation(
              sql,
              input.threadId,
              configuredInstructions,
              configuredInstructions === DEFAULT_ATUM_WORK_SETTINGS.agentInstructions
                ? configuredInstructions.replace(
                    "Use thread_launch only",
                    "Use t3_thread_launch only",
                  )
                : configuredInstructions,
              DEFAULT_ATUM_WORK_SETTINGS.agentInstructions.length > 0 ? 1 : 0,
              lineage?.relationshipToParent === "fork" ? lineage.parentThreadId : null,
            ).pipe(Effect.orDie);

            const workPresentation = presentation.epoch > 0;
            presentationByThread.set(input.threadId, {
              workPresentation,
              agentInstructions: presentation.agentInstructions,
            });

            return yield* issueAtumMcpCredential(baseRegistry, {
              ...input,
              workPresentation,
              ...(toolAllowList === undefined ? {} : { toolAllowList }),
            });
          }),
        revokeThread: (threadId) =>
          baseRegistry.revokeThread(threadId).pipe(
            Effect.tap(() =>
              Effect.sync(() => {
                presentationByThread.delete(threadId);
              }),
            ),
          ),
      });
    }),
  );

  const wrappedSessionsLayer = Layer.effect(
    McpProviderSessions.McpProviderSessions,
    Effect.gen(function* () {
      const baseSessions = yield* McpProviderSessions.McpProviderSessions;
      const projectionStore = yield* ProjectionStore.ProjectionStoreV2;
      const threadMcpServers = yield* Effect.serviceOption(ThreadMcpServers.ThreadMcpServers);
      const workSettingsService = yield* Effect.serviceOption(AtumWorkSettingsService);

      const readWorkSettings = getAtumWorkSettingsOrDefault.pipe(
        Option.isSome(workSettingsService)
          ? Effect.provideService(AtumWorkSettingsService, workSettingsService.value)
          : (eff) => eff,
      );

      const withholdUnadmittedWorkServers = Effect.fn(
        "AtumMcpSessions.withholdUnadmittedWorkServers",
      )(function* (threadId: ThreadId, workPresentation: boolean, tools: McpProviderSessionTools) {
        if (tools.servers.length === 0) return tools;
        if (workPresentation) {
          return agentTools([], tools.disabledSkills);
        }
        if (Option.isNone(threadMcpServers)) {
          return tools;
        }
        const surfaceMode = yield* Effect.gen(function* () {
          const workSettings = yield* readWorkSettings;
          const thread = yield* projectionStore.getThread(threadId);
          return resolveAtumWorkProjectSettings(workSettings, thread.projectId).atumSurfaceMode;
        }).pipe(Effect.orElseSucceed(() => "work" as const));
        return surfaceMode === "work" ? agentTools([], tools.disabledSkills) : tools;
      });

      const wrapped = McpProviderSessions.McpProviderSessions.of({
        ...baseSessions,
        read: (id) => Effect.flatMap(AtumActiveOpenSessionFlags, (flags) =>
          flags?.unattended || flags?.cloudBrowserRelay ? Effect.undefined : baseSessions.read(id)),
        set: (config) =>
          Effect.gen(function* () {
            const flags = yield* AtumActiveOpenSessionFlags;
            if (flags?.unattended || flags?.cloudBrowserRelay) return yield* baseSessions.clear(config.threadId);
            const cached = presentationByThread.get(config.threadId);
            const existingMeta = readAtumMcpSessionMeta(config);
            const workPresentation =
              cached?.workPresentation ?? existingMeta.workPresentation === true;
            const agentInstructions = cached?.agentInstructions ?? existingMeta.agentInstructions;
            const tools =
              config.tools === undefined
                ? undefined
                : yield* withholdUnadmittedWorkServers(
                    config.threadId,
                    workPresentation,
                    config.tools,
                  );
            return yield* baseSessions.set({
              ...config,
              ...(tools === undefined ? {} : { tools }),
              ...(agentInstructions === undefined
                ? {}
                : ({ agentInstructions } as Record<string, unknown>)),
            });
          }),
      });
      return attachAtumManagedMcpServers(wrapped, {
        readManagedServerGroupsForThread: (id) => readManagedServerGroupsForThread(baseSessions, id),
        readManagedServersForThread: (id) => readManagedServersForThread(baseSessions, id),
      });
    }),
  );

  return Layer.merge(wrappedRegistryLayer, wrappedSessionsLayer).pipe(
    Layer.provide(Layer.merge(baseRegistryLayer, baseSessionsLayer)),
  );
}
