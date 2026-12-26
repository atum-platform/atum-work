import { assert, it } from "@effect/vitest";
import {
  EnvironmentId,
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type ProviderOptionSelection,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as ProviderContinuationRequests from "@t3tools/provider-core/server/ProviderContinuationRequests";
import * as ProviderHost from "@t3tools/provider-core/server/ProviderHost";
import * as AdapterHarness from "@t3tools/provider-testing/adapterHarness";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { OpenCodeSettings } from "../settings.ts";
import { makeOpenCodeAdapter } from "./adapter.ts";
import * as OpenCodeRuntime from "./OpenCodeRuntime.ts";

const TEST_SETTINGS = Schema.decodeSync(OpenCodeSettings)({ serverUrl: "http://test.invalid" });
const testLayer = AdapterHarness.testLayer();

const ok = <A>(data: A) => ({ data });
const sess = (id: string, extra: Record<string, unknown> = {}) => ({
  id,
  time: { created: 1, updated: 1 },
  ...extra,
});

function asyncEventStream() {
  const queue: Array<unknown> = [];
  let closed = false;
  let notify: (() => void) | null = null;
  return {
    close: () => {
      closed = true;
      notify?.();
      notify = null;
    },
    stream: {
      async *[Symbol.asyncIterator]() {
        while (!closed || queue.length > 0) {
          if (queue.length === 0) {
            await new Promise<void>((resolve) => {
              notify = resolve;
            });
            continue;
          }
          yield queue.shift();
        }
      },
    },
  };
}

type Policy = ProviderAdapter.ProviderAdapterRuntimePolicy;
const policyOf = (
  runtimeMode: Policy["runtimeMode"],
  extra: Partial<Omit<Policy, "runtimeMode">> = {},
): Policy => ({
  runtimeMode,
  interactionMode: extra.interactionMode ?? "default",
  cwd: extra.cwd === undefined ? "/workspace" : extra.cwd,
  ...extra,
});

const openHarness = Effect.fn("openAtumOpenCodeHarness")(function* (
  opts: {
    suffix?: string;
    sid?: string;
    model?: string;
    options?: ReadonlyArray<ProviderOptionSelection>;
    interactionMode?: Policy["interactionMode"];
    isGitRepository?: boolean;
    cwd?: string | null;
    exitCode?: Effect.Effect<number>;
    host?: Partial<ProviderHost.ProviderHost["Service"]>;
    session?: Record<string, unknown>;
    sdk?: Record<string, Record<string, unknown>>;
  } = {},
) {
  const suffix = opts.suffix ?? "test";
  const sid = opts.sid ?? "root";
  const cwd = opts.cwd === undefined ? "/workspace" : opts.cwd;
  const nativeEvents = asyncEventStream();
  const client = {
    ...opts.sdk,
    event: {
      subscribe: async (_i?: unknown, o?: { signal?: AbortSignal }) => (
        o?.signal?.addEventListener("abort", () => nativeEvents.close(), { once: true }),
        { stream: nativeEvents.stream }
      ),
    },
    session: {
      create: async () => ok(sess(sid)),
      get: async ({ sessionID }: { sessionID: string }) =>
        ok(sess(sessionID, { directory: cwd ?? undefined })),
      update: async ({ sessionID }: { sessionID: string }) => ok(sess(sessionID)),
      messages: async () => ok([]),
      promptAsync: async () => ok(true),
      abort: async () => ok(true),
      children: async () => ok([]),
      ...opts.session,
    },
  };
  const instanceId = ProviderInstanceId.make(`opencode-${suffix}`);
  const threadId = ThreadId.make(`thread-opencode-${suffix}`);
  const modelSelection = {
    instanceId,
    model: opts.model ?? "anthropic/claude-sonnet",
    options: opts.options ?? [],
  };
  const policy = policyOf("full-access", {
    cwd,
    interactionMode: opts.interactionMode ?? "default",
    ...(opts.isGitRepository === undefined ? {} : { isGitRepository: opts.isGitRepository }),
  });
  const baseHost = yield* ProviderHost.ProviderHost;
  const adapter = yield* makeOpenCodeAdapter({
    instanceId,
    settings: TEST_SETTINGS,
    environment: {},
  }).pipe(
    Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, {
      connectToOpenCodeServer: () =>
        Effect.succeed({
          url: "http://test.invalid",
          version: "1.14.19",
          external: opts.exitCode === undefined,
          exitCode: opts.exitCode ?? null,
        }),
      createOpenCodeSdkClient: () => Effect.succeed(client),
    } as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"]),
    Effect.provideService(ProviderHost.ProviderHost, {
      ...baseHost,
      paths: { ...baseHost.paths, cwd: cwd ?? "/workspace" },
      ...opts.host,
    }),
    Effect.provideService(ProviderContinuationRequests.ProviderContinuationRequests, {
      offer: () => Effect.void,
      take: Effect.never,
    }),
  );
  const harness = yield* AdapterHarness.open(adapter, {
    threadId,
    providerSessionId: ProviderSessionId.make(`session-opencode-${suffix}`),
    modelSelection,
    runtimePolicy: policy,
    backgroundCompaction: Effect.succeed(false),
  });
  const thread = yield* harness.ensureThread({
    threadId,
    runtimePolicy: policy,
    modelSelection,
  });
  return { thread, nativeEvents };
});

it.effect("refuses a session on a server version the policy rates broken", () =>
  Effect.gen(function* () {
    const error = yield* openHarness({
      suffix: "broken-version",
      sid: "ses_broken",
      host: {
        compatibility: () =>
          Effect.succeed({
            status: "broken" as const,
            message: null,
            recommendedVersion: null,
            recommendedRange: ">=2.0.18",
          }),
      },
    }).pipe(Effect.flip);
    assert.include(JSON.stringify(error), "OpenCode 1.14.19 does not work");
  }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "omits Git/worktree orchestration guidance in OpenCode v1 for non-Git Work while preserving it for Git Work",
  () =>
    Effect.gen(function* () {
      const runCase = Effect.fnUntraced(function* (isGitRepository: boolean) {
        const suffix = isGitRepository ? "work-git" : "work-non-git";
        const instanceId = ProviderInstanceId.make(`opencode-${suffix}`);
        const threadId = ThreadId.make(`thread-opencode-${suffix}`);
        const mcpSessions = yield* McpProviderSessions.McpProviderSessions;
        yield* mcpSessions.set({
          environmentId: EnvironmentId.make(`env-${suffix}`),
          threadId,
          providerSessionId: `session-opencode-${suffix}`,
          providerInstanceId: instanceId,
          endpoint: "http://127.0.0.1:43123/mcp/agent",
          authorizationHeader: "Bearer token",
          browserToolsAvailable: true,
          workPresentation: true,
        });
        const capturedSystems: Array<string> = [];
        const { thread, nativeEvents } = yield* openHarness({
          suffix,
          sid: `ses_${suffix}`,
          isGitRepository,
          exitCode: Effect.never,
          sdk: { mcp: { add: async () => ok(true) } },
          session: {
            promptAsync: async (input: { system?: string }) => {
              capturedSystems.push(input.system ?? "");
              return ok(true);
            },
          },
        });
        yield* thread.startTurn("Draft an outline", {
          runtimePolicy: policyOf("full-access", { cwd: "/workspace", isGitRepository }),
        });
        nativeEvents.close();
        return capturedSystems[0] ?? "";
      });

      const nonGitSystem = yield* runCase(false);
      assert.include(nonGitSystem, "## Atum Work orientation & orchestration");
      assert.notInclude(nonGitSystem, 'isolation:"worktree"');
      assert.notInclude(nonGitSystem, "<pull_request_linking>");

      const gitSystem = yield* runCase(true);
      assert.include(gitSystem, "## Atum Work orientation & orchestration");
      assert.include(gitSystem, 'isolation:"worktree"');
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);

it.effect(
  "forwards appContext entries into OpenCode 1.x startTurn and steerTurn while preserving leading slash commands",
  () =>
    Effect.gen(function* () {
      const promptParts: Array<ReadonlyArray<{ readonly type?: string; readonly text?: string }>> =
        [];
      const commandCalls: Array<{ readonly command?: string; readonly arguments?: string }> = [];
      const { thread, nativeEvents } = yield* openHarness({
        suffix: "work-app-context",
        sid: "root",
        sdk: {
          command: {
            list: async () => ok([{ name: "review" }]),
          },
        },
        session: {
          promptAsync: async (input: {
            parts?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
          }) => {
            promptParts.push(input.parts ?? []);
            return ok(true);
          },
          command: async (input: { command?: string; arguments?: string }) => {
            commandCalls.push(input);
            return ok(true);
          },
        },
      });
      const appContext = [
        { key: "work_active_panel", text: "Active file: pitch.pptx\nCurrent slide: 2 / 9" },
        { key: "work_authoring_runtime", text: "Atum Work deliverable authoring context" },
      ] as const;

      const turn = yield* thread.startTurn("Tighten slide 2", { appContext });
      yield* turn.steer("Also add a Q4 revenue table", { appContext });
      yield* turn.steer("/review staged changes", { appContext });
      yield* turn.steer("/custom-slash keep raw", { appContext });
      nativeEvents.close();

      const startText = promptParts[0]?.find((part) => part.type === "text")?.text ?? "";
      const steerText = promptParts[1]?.find((part) => part.type === "text")?.text ?? "";
      const unknownSlashSteerText =
        promptParts[2]?.find((part) => part.type === "text")?.text ?? "";
      for (const [label, sent] of [
        ["startTurn", startText],
        ["steerTurn", steerText],
      ] as const) {
        assert.include(
          sent,
          "<external_work_active_panel>Active file: pitch.pptx\nCurrent slide: 2 / 9</external_work_active_panel>",
          `${label} should include work_active_panel`,
        );
        assert.include(
          sent,
          "<external_work_authoring_runtime>Atum Work deliverable authoring context</external_work_authoring_runtime>",
          `${label} should include work_authoring_runtime`,
        );
      }
      assert.include(startText, "Tighten slide 2");
      assert.include(steerText, "Also add a Q4 revenue table");
      assert.deepInclude(commandCalls[0], { command: "review", arguments: "staged changes" });
      assert.equal(unknownSlashSteerText, "/custom-slash keep raw");

      const slashStartParts: Array<
        ReadonlyArray<{ readonly type?: string; readonly text?: string }>
      > = [];
      const slash = yield* openHarness({
        suffix: "work-app-context-slash",
        sid: "root2",
        session: {
          promptAsync: async (input: {
            parts?: ReadonlyArray<{ readonly type?: string; readonly text?: string }>;
          }) => {
            slashStartParts.push(input.parts ?? []);
            return ok(true);
          },
        },
      });
      yield* slash.thread.startTurn("/review staged changes", { appContext });
      slash.nativeEvents.close();
      assert.equal(
        slashStartParts[0]?.find((part) => part.type === "text")?.text,
        "/review staged changes",
      );
    }).pipe(Effect.scoped, Effect.provide(testLayer)),
);
