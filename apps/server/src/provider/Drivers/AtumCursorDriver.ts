import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as CursorAgentSdk from "@t3tools/provider-cursor/server/CursorAgentSdk";
import { CursorDriver } from "@t3tools/provider-cursor/server";
import { prependWorkAppContext } from "./workProviderContext.ts";
import { readAtumMcpSessionMeta, workMcpServerName } from "@t3tools/shared/workMcpSession";
import { workInstructionText } from "@t3tools/shared/workToolNames";
import * as Effect from "effect/Effect";

// User text, paths and attachment names can contain literal T3 tool names.
// The Cursor adapter only sends first-party instructions on a fresh/changed turn.
export const rewriteCursorRuntimePrompt = (
  text: string,
  meta: ReturnType<typeof readAtumMcpSessionMeta>,
): string => {
  const rewrite = (block: string) => (meta.workPresentation ? workInstructionText(block) : block);
  const prompt = text.replace(
    /^<t3_code(?:_orchestration)?_instructions>[\s\S]*?<\/t3_code(?:_orchestration)?_instructions>(?=\s*<user_request>)/u,
    rewrite,
  );
  return prompt.replace(
    /<runtime_info>In case you're asked: you are running in T3 Code through the Cursor harness[^\n]*?<\/runtime_info>/u,
    (block) => {
      const custom = meta.agentInstructions?.trim();
      return custom
        ? rewrite(block) +
            "\n\n<user_agent_instructions>\n" +
            custom +
            "\n</user_agent_instructions>"
        : rewrite(block);
    },
  );
};

export const wrapCursorSdkRunnerForAtum = (
  runner: CursorAgentSdk.CursorAgentSdkRunner["Service"],
  mcpSessions: McpProviderSessions.McpProviderSessions["Service"],
): CursorAgentSdk.CursorAgentSdkRunner["Service"] => ({
  ...runner,
  open: Effect.fn("AtumCursorDriver.runner.open")(function* (input) {
    const mcpSession = yield* mcpSessions.read(input.threadId);
    const meta = readAtumMcpSessionMeta(mcpSession);
    const serverName = workMcpServerName(mcpSession);
    let options = input.options;
    if (
      serverName !== "t3-code" &&
      options.mcpServers !== undefined &&
      "t3-code" in options.mcpServers
    ) {
      const { "t3-code": t3Server, ...restServers } = options.mcpServers;
      options = {
        ...options,
        mcpServers: {
          ...restServers,
          [serverName]: t3Server,
        },
      };
    }
    const session = yield* runner.open({ ...input, options });
    if (!meta.workPresentation && !meta.agentInstructions?.trim()) {
      return session;
    }
    return {
      ...session,
      send: (sendInput) => {
        const original = sendInput.message;
        const message =
          typeof original === "string"
            ? rewriteCursorRuntimePrompt(original, meta)
            : { ...original, text: rewriteCursorRuntimePrompt(original.text, meta) };
        const servers = sendInput.options?.mcpServers;
        if (serverName !== "t3-code" && servers && "t3-code" in servers) {
          const { "t3-code": builtin, ...others } = servers;
          return session.send({
            ...sendInput,
            message,
            options: { ...sendInput.options, mcpServers: { ...others, [serverName]: builtin } },
          });
        }
        return session.send({ ...sendInput, message });
      },
    };
  }),
});

export const wrapCursorAdapterForAtum = (
  adapter: ProviderAdapter.ProviderAdapter["Service"],
): ProviderAdapter.ProviderAdapter["Service"] => ({
  ...adapter,
  openSession: Effect.fn("AtumCursorDriver.openSession")(function* (input) {
    const session = yield* adapter.openSession(input);
    return {
      ...session,
      startTurn: (turnInput) => session.startTurn(prependWorkAppContext(turnInput)),
      steerTurn: (steerInput) => session.steerTurn(prependWorkAppContext(steerInput)),
    };
  }),
});

export const AtumCursorDriver = {
  ...CursorDriver,
  create: Effect.fn("AtumCursorDriver.create")(function* (
    input: Parameters<typeof CursorDriver.create>[0],
  ) {
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const baseRunner = yield* CursorAgentSdk.CursorAgentSdkRunner;
    const base = yield* CursorDriver.create(input).pipe(
      Effect.provideService(
        CursorAgentSdk.CursorAgentSdkRunner,
        wrapCursorSdkRunnerForAtum(baseRunner, mcpSessions),
      ),
    );
    return {
      ...base,
      orchestrationAdapter: wrapCursorAdapterForAtum(base.orchestrationAdapter),
    };
  }),
};

/**
 * Replaces the stock Cursor driver slot in `BUILT_IN_DRIVERS` during server startup so upstream
 * `packages/provider-cursor/src/server/adapter.ts` stays byte-identical to `v0.1.17`.
 */
export function installAtumCursorDriver<Env>(drivers: ReadonlyArray<AnyProviderDriver<Env>>): void {
  const mutable = drivers as Array<AnyProviderDriver<Env>>;
  const index = mutable.findIndex((driver) => (driver as unknown) === (CursorDriver as unknown));
  if (index !== -1) {
    mutable[index] = AtumCursorDriver as unknown as AnyProviderDriver<Env>;
  }
}
