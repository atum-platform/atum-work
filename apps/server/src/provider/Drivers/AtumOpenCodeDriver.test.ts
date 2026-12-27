// oxlint-disable effecttsgo/node-builtin-import -- seeds sqlite fixture synchronously
import * as NodePath from "node:path";
import * as NodeSqlite from "node:sqlite";

import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { ProviderInstanceId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderEventLoggers from "@t3tools/provider-core/server/ProviderEventLoggers";
import { ProviderHost } from "@t3tools/provider-core/server/ProviderHost";
import * as ProviderLatestVersions from "@t3tools/provider-core/server/ProviderLatestVersions";
import * as OpenCodeRuntime from "@t3tools/provider-opencode/server/OpenCodeRuntime";
import * as OpenCode2Client from "@t3tools/provider-opencode/server/v2/OpenCode2Client";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import * as HttpClient from "effect/http/HttpClient";

import { AtumOpenCodeDriver, verifyOpenRouterFreeServerProcess } from "./AtumOpenCodeDriver.ts";

type PolicyClient = Parameters<typeof verifyOpenRouterFreeServerProcess>[0];

const policyClient = (plugins: ReadonlyArray<{ id: string; status: string }>) => {
  const connected: Array<string> = [];
  const client = {
    connect: (input: { readonly baseUrl: string }) => {
      connected.push(input.baseUrl);
      return Effect.succeed({
        client: {
          model: { list: () => Effect.succeed({ data: [] }) },
          plugin: {
            list: () =>
              Effect.succeed({
                data: plugins.map(({ id, status }) => ({ id, state: { status } })),
              }),
          },
        },
      });
    },
  } as unknown as PolicyClient;
  return { client, connected };
};

const sessionServer = (version: string) => ({
  url: "http://127.0.0.1:4096",
  serverPassword: "secret",
  version,
});

const reachedServer = (operation: string) =>
  Effect.fail(
    new OpenCodeRuntime.OpenCodeRuntimeError({
      operation,
      detail: "reached a 1.x server path",
    }),
  );

const openCode2Runtime = {
  runOpenCodeCommand: () => Effect.succeed({ stdout: "opencode v2.0.18\n", stderr: "", code: 0 }),
  startOpenCodeServerProcess: () => reachedServer("start"),
  connectToOpenCodeServer: () => reachedServer("connect"),
} as unknown as OpenCodeRuntime.OpenCodeRuntime["Service"];

const noHttp = HttpClient.make(() => Effect.die("A local binary must not be probed over HTTP"));

const layer = Layer.mergeAll(
  IdAllocator.layer,
  McpProviderSessions.layer,
  ProviderLatestVersions.layer,
  TestProviderHost.layer(),
  Layer.succeed(
    ProviderEventLoggers.ProviderEventLoggers,
    ProviderEventLoggers.NoOpProviderEventLoggers,
  ),
  Layer.succeed(OpenCodeRuntime.OpenCodeRuntime, openCode2Runtime),
).pipe(Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)));

it.layer(layer, { excludeTestServices: true })("OpenRouter Free (AtumOpenCodeDriver)", (it) => {
  it.effect("verifies the pricing policy on the exact server process that was started", () =>
    Effect.gen(function* () {
      const active = policyClient([{ id: "atum.openrouter-free", status: "active" }]);
      yield* verifyOpenRouterFreeServerProcess(active.client, sessionServer("2.3.2"), "/work");
      assert.deepEqual(active.connected, ["http://127.0.0.1:4096"]);

      for (const [plugins, version] of [
        [[], "2.3.2"],
        [[{ id: "atum.openrouter-free", status: "error" }], "2.3.2"],
        [[{ id: "atum.openrouter-free", status: "active" }], "2.4.0"],
      ] as const) {
        const error = yield* verifyOpenRouterFreeServerProcess(
          policyClient(plugins).client,
          sessionServer(version),
          "/work",
        ).pipe(Effect.flip);
        assert.equal(error.detail, "OpenRouter Free could not verify its pricing policy.");
      }
    }),
  );

  it.effect("accepts a 2.3 patch but leaves the server off before the first connection", () =>
    Effect.gen(function* () {
      const { paths } = yield* ProviderHost;
      const fs = yield* FileSystem.FileSystem;
      const directory = NodePath.join(paths.baseDir, "openrouter-free", "data", "opencode");
      yield* fs.makeDirectory(directory, { recursive: true });
      yield* Effect.sync(() => {
        const database = new NodeSqlite.DatabaseSync(NodePath.join(directory, "opencode.db"));
        try {
          database.exec("CREATE TABLE credential (integration_id TEXT, active INTEGER)");
          database.exec("INSERT INTO credential VALUES ('openrouter', 0)");
        } finally {
          database.close();
        }
      });
      let starts = 0;
      const runtime = {
        ...openCode2Runtime,
        runOpenCodeCommand: () =>
          Effect.succeed({ stdout: "opencode v2.3.99\n", stderr: "", code: 0 }),
        startOpenCodeServerProcess: () => {
          starts++;
          return reachedServer("start");
        },
      };
      const provider = yield* AtumOpenCodeDriver.create({
        instanceId: ProviderInstanceId.make("openrouter-free"),
        displayName: undefined,
        environment: [],
        enabled: true,
        config: AtumOpenCodeDriver.defaultConfig(),
      }).pipe(
        Effect.provideService(OpenCodeRuntime.OpenCodeRuntime, runtime),
        Effect.provideService(HttpClient.HttpClient, noHttp),
      );
      const checked = yield* provider.snapshot.streamChanges.pipe(
        Stream.filter((snapshot) => snapshot.version === "2.3.99"),
        Stream.runHead,
        Effect.forkScoped({ startImmediately: true }),
      );
      yield* provider.snapshot.refresh;
      assert.deepInclude(Option.getOrThrow(yield* Fiber.join(checked)), {
        installed: true,
        auth: { status: "unauthenticated", canLogout: false },
        models: [],
      });
      assert.equal(starts, 0);
    }),
  );
});
