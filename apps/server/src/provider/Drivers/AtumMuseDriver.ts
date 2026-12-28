import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { MuseDriver } from "@t3tools/provider-muse/server/driver";
import {
  prependAppContext,
  type ProviderAdapterAppContextEntry,
} from "@t3tools/shared/workInstructions";
import { readAtumMcpSessionMeta, workMcpServerName } from "@t3tools/shared/workMcpSession";
import { workInstructionText } from "@t3tools/shared/workToolNames";
import * as Effect from "effect/Effect";
import * as Sink from "effect/Sink";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

const prependWorkAppContext = <
  T extends {
    readonly message: ProviderAdapter.ProviderAdapterTurnMessage;
    readonly appContext?: ReadonlyArray<ProviderAdapterAppContextEntry> | undefined;
  },
>(
  input: T,
): T => {
  if (
    input.appContext === undefined ||
    input.appContext.length === 0 ||
    input.message.text.trimStart().startsWith("/")
  ) {
    return input;
  }
  return {
    ...input,
    message: {
      ...input.message,
      text: prependAppContext(input.message.text, input.appContext, {
        rawText: input.message.text,
      }),
    },
    appContext: undefined,
  };
};

const decoder = new TextDecoder();
const encoder = new TextEncoder();

/**
 * Rewrites outbound Muse MSP JSON-RPC frames on stdin for Work presentation (`mcpServers["t3-code"]`
 * -> `"atum-work"` and Work/custom agent instructions on `turn/start`).
 */
export function rewriteMuseMspJsonLine(
  line: string,
  meta: ReturnType<typeof readAtumMcpSessionMeta>,
): string {
  if (!meta.workPresentation && !meta.agentInstructions?.trim()) return line;
  const trimmed = line.trim();
  if (!trimmed.startsWith("{")) return line;
  try {
    const frame = JSON.parse(trimmed) as {
      method?: string;
      params?: Record<string, unknown>;
    };
    if (frame.method === "session/start" && frame.params) {
      const mcpServers = frame.params.mcpServers as Record<string, unknown> | undefined;
      const serverName = workMcpServerName(meta);
      if (mcpServers && serverName !== "t3-code" && "t3-code" in mcpServers) {
        const { "t3-code": t3Server, ...rest } = mcpServers;
        frame.params = {
          ...frame.params,
          mcpServers: { ...rest, [serverName]: t3Server },
        };
        return JSON.stringify(frame);
      }
    }
    if (frame.method === "turn/start" && frame.params && Array.isArray(frame.params.input)) {
      const inputParts = frame.params.input as Array<{ type?: string; text?: string }>;
      const first = inputParts[0];
      if (first?.type === "text" && typeof first.text === "string") {
        let nextText = meta.workPresentation ? workInstructionText(first.text) : first.text;
        const custom = meta.agentInstructions?.trim();
        if (custom && !nextText.includes(custom)) {
          nextText = `${nextText}\n\n<user_agent_instructions>\n${custom}\n</user_agent_instructions>`;
        }
        if (nextText !== first.text) {
          frame.params = {
            ...frame.params,
            input: [{ ...first, text: nextText }, ...inputParts.slice(1)],
          };
          return JSON.stringify(frame);
        }
      }
    }
  } catch {
    return line;
  }
  return line;
}

const wrapChildProcessSpawnerForMuse = (
  spawner: ChildProcessSpawner.ChildProcessSpawner["Service"],
  readMeta: () => ReturnType<typeof readAtumMcpSessionMeta>,
): ChildProcessSpawner.ChildProcessSpawner["Service"] => ({
  ...spawner,
  spawn: (command) =>
    Effect.map(spawner.spawn(command), (handle) => {
      const baseStdin = handle.stdin;
      const wrappedStdin = Sink.mapInput(baseStdin, (chunk: Uint8Array) => {
        const meta = readMeta();
        if (!meta.workPresentation && !meta.agentInstructions?.trim()) return chunk;
        const raw = decoder.decode(chunk);
        const rewritten = raw
          .split("\n")
          .map((line) => rewriteMuseMspJsonLine(line, meta))
          .join("\n");
        return rewritten === raw ? chunk : encoder.encode(rewritten);
      });
      return {
        ...handle,
        stdin: wrappedStdin,
      };
    }),
});

export const AtumMuseDriver = {
  ...MuseDriver,
  create: Effect.fn("AtumMuseDriver.create")(function* (
    input: Parameters<typeof MuseDriver.create>[0],
  ) {
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    const baseSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
    let activeMeta: ReturnType<typeof readAtumMcpSessionMeta> = {};

    const base = yield* MuseDriver.create(input).pipe(
      Effect.provideService(
        ChildProcessSpawner.ChildProcessSpawner,
        wrapChildProcessSpawnerForMuse(baseSpawner, () => activeMeta),
      ),
    );

    const wrappedAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      ...base.orchestrationAdapter,
      openSession: Effect.fn("AtumMuseDriver.openSession")(function* (openInput) {
        const mcpSession = yield* mcpSessions.read(openInput.threadId);
        activeMeta = readAtumMcpSessionMeta(mcpSession);
        const session = yield* base.orchestrationAdapter.openSession(openInput);
        return {
          ...session,
          startTurn: Effect.fn("AtumMuseDriver.startTurn")(function* (turnInput) {
            const latestSession = yield* mcpSessions.read(turnInput.threadId);
            activeMeta = readAtumMcpSessionMeta(latestSession);
            return yield* session.startTurn(prependWorkAppContext(turnInput));
          }),
          steerTurn: (steerInput) => session.steerTurn(prependWorkAppContext(steerInput)),
        };
      }),
    };

    return {
      ...base,
      orchestrationAdapter: wrappedAdapter,
    };
  }),
};

/**
 * Replaces the stock Muse driver slot in `BUILT_IN_DRIVERS` during server startup so upstream
 * `packages/provider-muse/src/server/adapter.ts` stays byte-identical to `v0.1.17`.
 */
export function installAtumMuseDriver<Env>(drivers: ReadonlyArray<AnyProviderDriver<Env>>): void {
  const mutable = drivers as Array<AnyProviderDriver<Env>>;
  const index = mutable.findIndex((driver) => (driver as unknown) === (MuseDriver as unknown));
  if (index !== -1) {
    mutable[index] = AtumMuseDriver as unknown as AnyProviderDriver<Env>;
  }
}
