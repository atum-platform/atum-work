import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import { CommandId, ProjectId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { resolveAtumWorkProjectSettings } from "@t3tools/shared/workSettings";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";

import * as AtumWorkSettingsService from "../atum/atumWorkSettingsService.ts";

import * as ServerConfig from "../config.ts";
import * as LegacyV1ThreadImporter from "../orchestration-v2/legacy/LegacyV1ThreadImporter.ts";
import * as ProjectStore from "../orchestration-v2/ProjectStore.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as RuntimeLayer from "../atum/atumRuntimeLayer.ts";
import * as ThreadCommandExecutor from "../orchestration-v2/ThreadCommandExecutor.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ProcessRunner from "../processRunner.ts";
import * as ServerSettings from "../serverSettings.ts";
import * as WorkspacePaths from "../workspace/WorkspacePaths.ts";
import * as ProjectEnrichmentService from "./ProjectEnrichmentService.ts";
import * as ProjectFaviconResolver from "./ProjectFaviconResolver.ts";
import * as ProjectService from "./ProjectService.ts";
import * as RepositoryIdentityResolver from "./RepositoryIdentityResolver.ts";

const layerWorkspacePaths = Layer.succeed(WorkspacePaths.WorkspacePaths, {
  normalizeWorkspaceRoot: (workspaceRoot) => Effect.succeed(workspaceRoot.replace(/\/$/, "")),
  resolveRelativePathWithinRoot: ({ workspaceRoot, relativePath }) =>
    Effect.succeed({ absolutePath: `${workspaceRoot}/${relativePath}`, relativePath }),
});

const layerMetadata = Layer.merge(
  Layer.succeed(RepositoryIdentityResolver.RepositoryIdentityResolver, {
    resolve: (workspaceRoot) =>
      Effect.succeed({
        canonicalKey: `github.com/t3tools/${workspaceRoot.split("/").at(-1)}`,
        locator: {
          source: "git-remote" as const,
          remoteName: "origin",
          remoteUrl: `git@github.com:t3tools/${workspaceRoot.split("/").at(-1)}.git`,
        },
        rootPath: workspaceRoot,
      }),
  }),
  Layer.succeed(ProjectFaviconResolver.ProjectFaviconResolver, {
    invalidate: () => Effect.void,
    resolvePath: (workspaceRoot) => Effect.succeed(`${workspaceRoot}/favicon.svg`),
  }),
);

const layerProjectServiceDependencies = Layer.mergeAll(
  RuntimeLayer.layerEventSink,
  ProjectStore.layer,
  ProjectionStore.layer,
  IdAllocator.layer,
  ThreadCommandExecutor.layer,
).pipe(
  Layer.provideMerge(LegacyV1ThreadImporter.layer.pipe(Layer.provide(RuntimeLayer.layerEventSink))),
  Layer.provideMerge(ProjectEnrichmentService.layer),
  Layer.provideMerge(layerWorkspacePaths),
  Layer.provideMerge(layerMetadata),
  Layer.provideMerge(SqlitePersistence.layerMemory),
  Layer.provideMerge(ServerSettings.layerTest()),
  Layer.provideMerge(AtumWorkSettingsService.layerTest()),
  Layer.provideMerge(
    ServerConfig.layerTest(process.cwd(), { prefix: "project-service-atum-test-" }),
  ),
  Layer.provideMerge(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer)),
);

it.effect("defaults projects to Work and keeps the owner's later Code choice", () =>
  Effect.gen(function* () {
    const fs = yield* FileSystem.FileSystem;
    const runner = yield* ProcessRunner.ProcessRunner.pipe(Effect.provide(ProcessRunner.layer));
    const service = yield* ProjectService.make;
    const workSettings = yield* AtumWorkSettingsService.AtumWorkSettingsService;
    const root = yield* fs.makeTempDirectoryScoped({ prefix: "atum-mode-" });
    yield* runner.run({ command: "git", args: ["init", root] });
    const projectId = ProjectId.make("atum-mode-repo");
    const input = {
      projectId,
      commandId: CommandId.make("atum-mode-create"),
      workspaceRoot: root,
      title: "Repository",
    };
    yield* service.create(input);
    assert.equal(
      resolveAtumWorkProjectSettings(yield* workSettings.getSettings, projectId).atumSurfaceMode,
      "work",
    );
    yield* workSettings.updateSettings({
      projectSettingsOverrides: { [projectId]: { atumSurfaceMode: "code" } },
    });
    yield* service.create(input);
    assert.equal(
      resolveAtumWorkProjectSettings(yield* workSettings.getSettings, projectId).atumSurfaceMode,
      "code",
    );
    const docs = `${root}/documents`;
    yield* fs.makeDirectory(docs);
    const nested = ProjectId.make("atum-mode-nested");
    yield* service.create({
      projectId: nested,
      commandId: CommandId.make("atum-mode-nested-create"),
      workspaceRoot: docs,
      title: "Nested",
    });
    assert.equal(
      resolveAtumWorkProjectSettings(yield* workSettings.getSettings, nested).atumSurfaceMode,
      "work",
    );
    const scratchRoot = yield* fs.makeTempDirectoryScoped({ prefix: "atum-mode-scratch-" });
    const { project: scratch } = yield* service.bootstrap({
      projectId: ProjectId.make("atum-mode-scratch"),
      commandId: CommandId.make("atum-mode-scratch-create"),
      workspaceRoot: scratchRoot,
      title: "No project",
    });
    assert.equal(
      resolveAtumWorkProjectSettings(yield* workSettings.getSettings, scratch.id).atumSurfaceMode,
      "work",
    );
  }).pipe(Effect.scoped, Effect.provide(layerProjectServiceDependencies)),
);
