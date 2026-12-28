import type { AnyProviderDriver } from "@t3tools/provider-core/server/driver";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { MuseDriver } from "@t3tools/provider-muse/server/driver";
import { prependWorkAppContext } from "./workProviderContext.ts";
import { readAtumMcpSessionMeta } from "@t3tools/shared/workMcpSession";
import * as Effect from "effect/Effect";

export const AtumMuseDriver = {
  ...MuseDriver,
  create: Effect.fn("AtumMuseDriver.create")(function* (
    input: Parameters<typeof MuseDriver.create>[0],
  ) {
    const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
    // Muse opens its own MSP connection. Pass per-thread instructions through the
    // adapter, never through shared process stdin or a driver-wide active session.
    const base = yield* MuseDriver.create(input);
    const wrappedAdapter: ProviderAdapter.ProviderAdapter["Service"] = {
      ...base.orchestrationAdapter,
      openSession: Effect.fn("AtumMuseDriver.openSession")(function* (openInput) {
        const session = yield* base.orchestrationAdapter.openSession(openInput);
        return {
          ...session,
          startTurn: Effect.fn("AtumMuseDriver.startTurn")(function* (turnInput) {
            const latestSession = yield* mcpSessions.read(turnInput.threadId);
            const meta = readAtumMcpSessionMeta(latestSession);
            return yield* session.startTurn(prependWorkAppContext(turnInput, meta));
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
