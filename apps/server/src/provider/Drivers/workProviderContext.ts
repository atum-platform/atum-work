import {
  prependAppContext,
  type ProviderAdapterAppContextEntry,
} from "@t3tools/shared/workInstructions";
import {
  workMcpServerName,
  type AtumMcpSessionMeta,
} from "@t3tools/shared/workMcpSession";
import { workInstructionText } from "@t3tools/shared/workToolNames";

// Providers which build their own native clients do not see injected SDK instructions.
// Format their per-thread context separately, preserving the literal user message.
export const prependWorkAppContext = <
  T extends {
    readonly message: { readonly text: string };
    readonly appContext?: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined;
  },
>(
  input: T,
  meta?: AtumMcpSessionMeta,
): T => {
  if (input.message.text.trimStart().startsWith("/")) return input;
  const instructions = meta?.agentInstructions?.trim();
  const appContext = [
    ...(input.appContext ?? []),
    ...(meta?.workPresentation
      ? [
          {
            key: "work_presentation",
            text: "You are running in Atum Work. Use the tool names advertised by the connected MCP server.",
          },
        ]
      : []),
    ...(instructions ? [{ key: "user_agent_instructions", text: instructions }] : []),
  ];
  if (!appContext.length) return input;
  return {
    ...input,
    message: {
      ...input.message,
      text: prependAppContext(input.message.text, appContext, {
        rawText: input.message.text,
      }),
    },
    appContext: undefined,
  };
};

/**
 * Shared Work instruction rewriter (S5) used across Atum provider drivers to apply
 * `workPresentation` tool-name branding and append per-thread `agentInstructions`.
 */
export const rewriteInstructionTextForMeta = (
  text: string,
  meta: AtumMcpSessionMeta,
): string => {
  let next = meta.workPresentation ? workInstructionText(text) : text;
  const custom = meta.agentInstructions?.trim();
  if (custom && !next.includes(custom)) {
    next = `${next}\n\n<user_agent_instructions>\n${custom}\n</user_agent_instructions>`;
  }
  return next;
};

/**
 * Renames the built-in `"t3-code"` MCP server entry to `workMcpServerName(meta)` when
 * `workPresentation` is active, leaving all other server entries untouched.
 */
export const renameT3McpServerMap = <T>(
  servers: Readonly<Record<string, T>> | undefined,
  meta: AtumMcpSessionMeta | undefined,
): Record<string, T> | undefined => {
  if (servers === undefined) return undefined;
  const serverName = workMcpServerName(meta);
  if (serverName === "t3-code" || !Object.hasOwn(servers, "t3-code")) {
    return { ...servers };
  }
  const { "t3-code": builtin, ...rest } = servers;
  return {
    ...rest,
    [serverName]: builtin!,
  };
};
