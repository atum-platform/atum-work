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

import { AtumOpenCodeDriver } from "./AtumOpenCodeDriver.ts";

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
