import type * as ClaudeSdk from "@anthropic-ai/claude-agent-sdk";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderSessionId, ThreadId } from "@t3tools/contracts";
import { ProviderEventLoggers } from "@t3tools/provider-core/server/ProviderEventLoggers";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as TestClock from "effect/testing/TestClock";
import { vi } from "vite-plus/test";

import * as PortScanner from "../../preview/PortScanner.ts";
import {
  ClaudeAgentSdkQueryRunner,
  type ClaudeAgentSdkBindings,
  type ClaudeAgentSdkQueryOpenInput,
} from "./ClaudeAdapter.ts";
import { makeAtumLayerQueryRunner as makeLayerQueryRunner } from "../../provider/Drivers/AtumClaudeDriver.ts";

const makeTestQueryRunner = (sdk: ClaudeAgentSdkBindings = {}) =>
  makeLayerQueryRunner(sdk).pipe(
    Layer.provide(PortScanner.layerTest),
    Layer.provide(Layer.succeed(ProviderEventLoggers, { native: undefined, canonical: undefined })),
    Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
  );

const resumedMcpQueryInput = {
  threadId: ThreadId.make("thread-restart-registration"),
  providerSessionId: ProviderSessionId.make("session-restart-registration"),
  options: {
    resume: "11111111-1111-4111-8111-111111111111",
    model: "claude-sonnet-4-6",
    tools: [],
    permissionMode: "default",
    mcpServers: {
      "t3-code": {
        type: "http",
        url: "http://localhost:3773/mcp",
        headers: { Authorization: "Bearer test-mcp-credential" },
      },
    },
  },
} satisfies ClaudeAgentSdkQueryOpenInput;

it.effect("registers a relay loopback URL only on the Claude control channel", () => {
  const setMcpServers = vi.fn(async () => ({ added: ["relay"], removed: [], errors: {} }));
  const query = vi.fn(
    (_params: Parameters<typeof ClaudeSdk.query>[0]) =>
      ({
        initializationResult: async () => ({}),
        setMcpServers,
        close: vi.fn(),
      }) as unknown as ClaudeSdk.Query,
  );
  return Effect.gen(function* () {
    const runner = yield* ClaudeAgentSdkQueryRunner;
    const relay = {
      type: "http",
      url: "http://127.0.0.1:3774/fixture-relay-capability",
      timeout: 7_200_000,
    } as const;
    const session = yield* runner.open({
      ...resumedMcpQueryInput,
      options: { ...resumedMcpQueryInput.options, mcpServers: { relay } },
    });
    yield* Effect.addFinalizer(() => session.close.pipe(Effect.orDie));
    assert.isUndefined(query.mock.calls[0]?.[0].options?.mcpServers);
    assert.notInclude(JSON.stringify(query.mock.calls[0]?.[0].options), relay.url);
    assert.deepEqual(setMcpServers.mock.calls, [[{ relay }]]);
  }).pipe(Effect.provide(makeTestQueryRunner({ query })));
});

it.effect("fails a stalled strict MCP attachment without starting an unbound query", () => {
  const started = Promise.withResolvers<void>();
  const query = vi.fn(
    () =>
      ({
        initializationResult: async () => ({}),
        setMcpServers: () => {
          started.resolve();
          return new Promise<ClaudeSdk.McpSetServersResult>(() => {});
        },
        close: () => {},
        [Symbol.asyncDispose]: async () => {},
      }) as unknown as ClaudeSdk.Query,
  );
  return Effect.gen(function* () {
    const runner = yield* ClaudeAgentSdkQueryRunner;
    const opening = yield* runner
      .open({
        ...resumedMcpQueryInput,
        options: {
          ...resumedMcpQueryInput.options,
          strictMcpConfig: true,
          mcpServers: { relay: { type: "http", url: "http://127.0.0.1:3774/fixture" } },
        },
      })
      .pipe(Effect.flip, Effect.forkChild);
    yield* Effect.promise(() => started.promise);
    yield* TestClock.adjust("90 seconds");
    const failure = yield* Fiber.join(opening);
    assert.include(String(failure.cause), "required S2 browser attachment");
    assert.equal(query.mock.calls.length, 1);
  }).pipe(Effect.provide(makeTestQueryRunner({ query })));
});
