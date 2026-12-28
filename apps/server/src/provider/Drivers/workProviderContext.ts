import {
  prependAppContext,
  type ProviderAdapterAppContextEntry,
} from "@t3tools/shared/workInstructions";
import type { AtumMcpSessionMeta } from "@t3tools/shared/workMcpSession";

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
