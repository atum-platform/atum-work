import * as Context from "effect/Context";
import * as Fiber from "effect/Fiber";
import type * as Redacted from "effect/Redacted";
import type * as Scope from "effect/Scope";

import * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type { ForwardGrant } from "../mcp/toolkits/atum/forwardAdmission.ts";

export type AtumMcpThreadCaller = McpInvocationContext.McpThreadCaller & {
  readonly workPresentation?: boolean | undefined;
};

export type AtumMcpClientCaller = McpInvocationContext.McpClientCaller & {
  readonly nativeForwardConsent?: string | undefined;
  readonly nativeConsent?: ForwardGrant | undefined;
};

export type AtumMcpInvocationScope = Omit<
  McpInvocationContext.McpInvocationScope,
  "thread" | "client"
> & {
  readonly thread: AtumMcpThreadCaller | undefined;
  readonly client: AtumMcpClientCaller | undefined;
  readonly threadMcpAuthorization?: ReadonlyMap<string, Redacted.Redacted<string>> | undefined;
  /** A scoped relay may only make an isolated, single-turn launch. */
  readonly scopedRelay?: boolean | undefined;
  /** Closes unsuccessfully if this scoped relay request cannot return its launch reply. */
  readonly relayLaunchScope?: Scope.Closeable | undefined;
  /** Outlives the request, so an acknowledged scoped launch can be watched until its run ends. */
  readonly relayObserverScope?: Scope.Scope | undefined;
  /** The host provides the Atum Mac route, including for threads using the legacy MCP view. */
  readonly managedWork?: boolean | undefined;
  /** The provider thread has the Atum agent tool server attached by the relay. */
  readonly atumAgentToolsAttached?: boolean | undefined;
  /** Whether the calling thread's workspace is a Git repository; `/mcp/agent` reads it per request. */
  readonly isGitWorkspace?: boolean | undefined;
  /**
   * Set on a credential issued to work a fenced peer link started (`ProviderSessionManager`): the only
   * tools it may list or call. Undefined means every tool its capabilities reach.
   */
  readonly toolAllowList?: ReadonlySet<string> | undefined;
};

export const asAtumMcpScope = (
  scope: McpInvocationContext.McpInvocationScope | undefined,
): AtumMcpInvocationScope | undefined => scope as AtumMcpInvocationScope | undefined;

const currentAtumMcpScope = (): AtumMcpInvocationScope | undefined => {
  const fiber = Fiber.getCurrent();
  const scope =
    fiber && Context.getOrUndefined(fiber.context, McpInvocationContext.McpInvocationContext);
  return scope as AtumMcpInvocationScope | undefined;
};

/**
 * The tools a session that a fenced peer link started may use: those that act only on its own thread.
 * It has no thread, project, environment, scheduling or delegation tools, so it cannot read, list,
 * message or start another thread, nor learn the state of the registry beyond itself.
 */
export const OWN_THREAD_TOOL_ALLOW_LIST: ReadonlySet<string> = new Set(["send_to_user"]);

/** Whether `scope` may list or call `tool`. */
export const toolPermitted = (
  scope: McpInvocationContext.McpInvocationScope | AtumMcpInvocationScope | undefined,
  tool: string,
): boolean => {
  const allowList = (scope as AtumMcpInvocationScope | undefined)?.toolAllowList;
  return allowList === undefined || allowList.has(tool);
};

/** `McpSchema.EnabledWhen` for Work-only tools: hidden from outside clients and non-Work threads. */
export const hiddenOutsideWorkThreads = (): boolean => {
  return currentAtumMcpScope()?.thread?.workPresentation === true;
};

/**
 * `McpSchema.EnabledWhen` for settings MCP mutation tools: Work threads must attach MCP servers
 * strictly through the Work ThreadMcpServers admission guard, never via persisted settings.
 */
export const hiddenFromWorkThreads = (): boolean => {
  const scope = currentAtumMcpScope();
  return scope?.thread?.workPresentation !== true && scope?.managedWork !== true;
};

/** `McpSchema.EnabledWhen` for tools that only serve links, hidden in Work/managedWork too. */
export const hiddenWhileLinksOffForAtum = (): boolean => {
  const scope = currentAtumMcpScope();
  return (
    scope?.linkedEnvironments !== false &&
    scope?.thread?.workPresentation !== true &&
    scope?.managedWork !== true
  );
};

/** Atum agent routines belong to the agent's Hermes scheduler. */
export const hiddenFromAtumAgent = (): boolean => {
  return currentAtumMcpScope()?.atumAgentToolsAttached !== true;
};
