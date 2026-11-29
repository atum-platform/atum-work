import type { EnvironmentId, ProviderInstanceId, ThreadId } from "@t3tools/contracts";
import type * as Effect from "effect/Effect";

/**
 * Sent by MCP clients that cannot defer tools themselves. The T3 MCP server then
 * lists only a core set plus `tool_search`, which lists the rest on demand.
 */
export const MCP_TOOL_EXPOSURE_HEADER = "t3-tool-exposure";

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

export interface McpProviderSessionConfig {
  readonly environmentId: EnvironmentId;
  readonly threadId: ThreadId;
  readonly providerSessionId: string;
  readonly providerInstanceId: ProviderInstanceId;
  readonly endpoint: string;
  readonly authorizationHeader: string;
  /** Omit preview_* instructions when the user withholds agent browser access. */
  readonly browserToolsAvailable: boolean;
  /** Snapshot at session creation; settings edits apply to fresh sessions. */
  readonly agentInstructions?: string | undefined;
  /** Versioned with the conversation, including on provider resume. */
  readonly workPresentation?: boolean;
  readonly capabilities?: ReadonlySet<string>;
  /** Present when the server lets this credential list and call only these tools. */
  readonly toolAllowList?: ReadonlySet<string>;
  readonly agentDeviceEnvironment?: Readonly<Record<string, string>>;
  /** True while a delegated task this thread started will wake it with its result. */
  readonly hasPendingWake?: Effect.Effect<boolean>;
}

export function workMcpServerName(
  session: Pick<McpProviderSessionConfig, "workPresentation"> | undefined,
): string {
  return session?.workPresentation === true ? "atum-work" : "t3-code";
}

export function withAgentDeviceEnvironment(
  base: NodeJS.ProcessEnv,
  config: Pick<McpProviderSessionConfig, "agentDeviceEnvironment"> | undefined,
): NodeJS.ProcessEnv {
  const extra = config?.agentDeviceEnvironment;
  if (!extra) return base;
  const separator = extra.PATH_SEPARATOR ?? ":";
  const basePath = base.PATH ?? base.Path;
  const { PATH: shimDir, PATH_SEPARATOR: _separator, ...rest } = extra;
  return {
    ...base,
    ...rest,
    ...(shimDir ? { PATH: basePath ? `${shimDir}${separator}${basePath}` : shimDir } : {}),
  };
}
