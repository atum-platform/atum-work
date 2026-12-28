import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import { EnvironmentId, MessageId, ProviderInstanceId, RunId, ThreadId } from "@t3tools/contracts";
import type { McpProviderSessionConfig } from "@t3tools/provider-core/server/mcpSession";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Redacted from "effect/Redacted";

// The package does not export these; the fork-owned OpenCode driver reaches its package the same way.
import { PI_T3_MCP_EXTENSION_SOURCE as UPSTREAM_PI_T3_MCP_EXTENSION_SOURCE } from "../../../../../packages/provider-pi/src/server/mcpExtensionSource.ts";
import { materializePiT3McpExtension } from "../../../../../packages/provider-pi/src/server/mcpInjection.ts";
import {
  ATUM_WORK_NON_GIT_ENV,
  PI_T3_MCP_EXTENSION_SOURCE,
  T3_AGENT_INSTRUCTIONS_ENV,
} from "../../atum/piMcpExtensionSource.ts";
import {
  computeAtumPiSessionEnv,
  wrapFileSystemForAtumPiExtension,
  wrapPiAdapterForAtum,
} from "./AtumPiDriver.ts";

const baseMcpSession: McpProviderSessionConfig = {
  environmentId: EnvironmentId.make("environment-pi-atum"),
  threadId: ThreadId.make("thread-pi-atum"),
  providerSessionId: "mcp-session-pi",
  providerInstanceId: ProviderInstanceId.make("pi"),
  endpoint: "http://127.0.0.1:43123/mcp/agent",
  authorizationHeader: "Bearer secret-pi-token",
  browserToolsAvailable: false,
  agentInstructions: "Atum orientation",
  workPresentation: true,
} as McpProviderSessionConfig;

describe("AtumPiDriver", () => {
  it("sets ATUM_WORK_NON_GIT only for non-Git Work sessions and strips stale inherited values", () => {
    const workNonGit = computeAtumPiSessionEnv({
      baseEnv: {},
      mcpSession: baseMcpSession,
      runtimePolicy: { isGitRepository: false },
    });
    assert.equal(Redacted.value(workNonGit[ATUM_WORK_NON_GIT_ENV]!), "1");
    assert.equal(Redacted.value(workNonGit[T3_AGENT_INSTRUCTIONS_ENV]!), "Atum orientation");

    const workGit = computeAtumPiSessionEnv({
      baseEnv: { [ATUM_WORK_NON_GIT_ENV]: Redacted.make("1") },
      mcpSession: baseMcpSession,
      runtimePolicy: { isGitRepository: true },
    });
    assert.isUndefined(workGit[ATUM_WORK_NON_GIT_ENV]);

    const codeNonGit = computeAtumPiSessionEnv({
      baseEnv: { [ATUM_WORK_NON_GIT_ENV]: Redacted.make("1") },
      mcpSession: { ...baseMcpSession, workPresentation: false } as McpProviderSessionConfig,
      runtimePolicy: { isGitRepository: false },
    });
    assert.isUndefined(codeNonGit[ATUM_WORK_NON_GIT_ENV]);
  });

  it("includes Atum Work MCP naming, agent instructions, and non-Git orientation in extension source", () => {
    assert.include(
      PI_T3_MCP_EXTENSION_SOURCE,
      'const serverName = workPresentation ? "atum-work" : "t3-code"',
    );
    assert.include(PI_T3_MCP_EXTENSION_SOURCE, "atum_work_orchestration");
    assert.include(PI_T3_MCP_EXTENSION_SOURCE, T3_AGENT_INSTRUCTIONS_ENV);
    assert.include(PI_T3_MCP_EXTENSION_SOURCE, ATUM_WORK_NON_GIT_ENV);
  });

  it.effect(
    "materializes Atum Work's extension source through the file system the Pi adapter captures",
    () =>
      Effect.gen(function* () {
        const fileSystem = yield* FileSystem.FileSystem;
        const cacheDir = yield* fileSystem.makeTempDirectoryScoped({ prefix: "atum-pi-ext-" });
        // Upstream's adapter runs this with the file system it captured when the driver was
        // created, which is the one AtumPiDriver.create wraps.
        const materialize = materializePiT3McpExtension(cacheDir).pipe(
          Effect.provideService(
            FileSystem.FileSystem,
            wrapFileSystemForAtumPiExtension(fileSystem),
          ),
        );
        const dest = yield* materialize;
        assert.isTrue(dest.startsWith(cacheDir));
        assert.notStrictEqual(PI_T3_MCP_EXTENSION_SOURCE, UPSTREAM_PI_T3_MCP_EXTENSION_SOURCE);
        assert.strictEqual(yield* fileSystem.readFileString(dest), PI_T3_MCP_EXTENSION_SOURCE);

        // A stock copy left by another build is replaced, never kept.
        yield* fileSystem.writeFileString(dest, UPSTREAM_PI_T3_MCP_EXTENSION_SOURCE);
        yield* materialize;
        assert.strictEqual(yield* fileSystem.readFileString(dest), PI_T3_MCP_EXTENSION_SOURCE);
      }).pipe(Effect.scoped, Effect.provide(NodeServices.layer)),
  );

  it.effect(
    "prepends appContext onto Pi startTurn and steerTurn prompts via wrapPiAdapterForAtum",
    () =>
      Effect.gen(function* () {
        const seenTexts: Array<string> = [];
        let seenEnv: Readonly<Record<string, Redacted.Redacted<string>>> | undefined;
        const fakeAdapter = {
          openSession: (input: ProviderAdapter.ProviderAdapterOpenSessionInput) => {
            seenEnv = input.runtimePolicy.environment;
            return Effect.succeed({
              startTurn: (turnInput: ProviderAdapter.ProviderAdapterTurnInput) => {
                seenTexts.push(turnInput.message.text);
                return Effect.succeed({} as never);
              },
              steerTurn: (steerInput: ProviderAdapter.ProviderAdapterSteerInput) => {
                seenTexts.push(steerInput.message.text);
                return Effect.succeed({} as never);
              },
            } as unknown as ProviderAdapter.ProviderAdapterSessionRuntime);
          },
        } as unknown as ProviderAdapter.ProviderAdapter["Service"];

        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        const fileSystem = yield* FileSystem.FileSystem;
        const wrapped = wrapPiAdapterForAtum(fakeAdapter, { mcpSessions, fileSystem });
        yield* mcpSessions.set(baseMcpSession);
        const session = yield* wrapped.openSession({
          threadId: baseMcpSession.threadId,
          runtimePolicy: {
            runtimeMode: "full-access",
            interactionMode: "default",
            cwd: "/tmp/work",
            isGitRepository: false,
          },
        } as unknown as ProviderAdapter.ProviderAdapterOpenSessionInput);

        assert.equal(Redacted.value(seenEnv![ATUM_WORK_NON_GIT_ENV]!), "1");
        assert.equal(Redacted.value(seenEnv![T3_AGENT_INSTRUCTIONS_ENV]!), "Atum orientation");

        yield* session.startTurn({
          threadId: baseMcpSession.threadId,
          runId: RunId.make("run-1"),
          message: {
            messageId: MessageId.make("msg-1"),
            text: "Tighten slide 2",
            attachments: [],
            createdBy: "user",
            creationSource: "web",
          },
          appContext: [
            { key: "work_active_panel", text: "Active file: pitch.pptx\nCurrent slide: 2 / 9" },
          ],
        } as unknown as ProviderAdapter.ProviderAdapterTurnInput);

        assert.include(
          seenTexts[0]!,
          "<external_work_active_panel>Active file: pitch.pptx\nCurrent slide: 2 / 9</external_work_active_panel>",
        );
        assert.include(seenTexts[0]!, "Tighten slide 2");
      }).pipe(
        Effect.provide(Layer.mergeAll(McpProviderSessions.layer, NodeServices.layer)),
        Effect.scoped,
      ),
  );
});
