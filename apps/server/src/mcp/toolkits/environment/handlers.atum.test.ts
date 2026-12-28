import { expect, it } from "@effect/vitest";
import {
  EnvironmentId,
  EventId,
  MessageId,
  ProjectId,
  ProviderInstanceId,
  RunId,
  ThreadId,
  type OrchestrationV2DomainEvent,
} from "@t3tools/contracts";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Stream from "effect/Stream";

import * as McpToolkitSupport from "../../../../testkit/McpToolkitSupport.ts";
import { guardAtumHandlersLayer, overlayAtumToolkit } from "../../../atum/mcpToolkitOverlay.ts";
import * as McpSignIn from "../../../mcpApps/McpSignIn.ts";
import * as EventSink from "../../../orchestration-v2/EventSink.ts";
import * as ProjectStore from "../../../orchestration-v2/ProjectStore.ts";
import * as HostResources from "../../../resourceTelemetry/HostResources.ts";
import * as NativeTelemetryClient from "../../../resourceTelemetry/NativeTelemetryClient.ts";
import { hiddenFromWorkThreads } from "../../../atum/mcpInvocationHelpers.ts";
import * as McpInvocationContext from "../../McpInvocationContext.ts";
import * as McpSignInNotices from "../../McpSignInNotices.ts";
import * as McpToolAccess from "../../McpToolAccess.ts";
import { idleThreadProjection, liveThreadShell } from "../../McpToolAccess.testkit.ts";
import * as EnvironmentHandlers from "./handlers.ts";
import { EnvironmentToolkit as StockEnvironmentToolkit } from "./tools.ts";

const environmentId = EnvironmentId.make("environment:preferences-atum");
const threadId = ThreadId.make("thread:preferences-atum");
const projectId = ProjectId.make("project:preferences-atum");
const runId = RunId.make("run:preferences-atum");

const seedState = Layer.effectDiscard(
  Effect.gen(function* () {
    const projectStore = yield* ProjectStore.ProjectStoreV2;
    yield* projectStore.apply({
      sequence: 1,
      eventId: EventId.make("seed:project:preferences-atum"),
      aggregateKind: "project",
      aggregateId: projectId,
      occurredAt: "2026-10-18T00:00:00.000Z",
      commandId: null,
      causationEventId: null,
      correlationId: null,
      metadata: {},
      type: "project.created",
      payload: {
        projectId,
        title: "Preferences",
        workspaceRoot: "/workspace/preferences",
        defaultModelSelection: null,
        scripts: [],
        createdAt: "2026-10-18T00:00:00.000Z",
        updatedAt: "2026-10-18T00:00:00.000Z",
      },
    });
    const eventSink = yield* EventSink.EventSinkV2;
    const shell = { ...liveThreadShell(threadId), projectId };
    const events: ReadonlyArray<OrchestrationV2DomainEvent> = [
      {
        id: EventId.make("seed:thread:preferences-atum"),
        type: "thread.created",
        threadId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: idleThreadProjection(shell).thread,
      },
      {
        id: EventId.make("seed:run:preferences-atum"),
        type: "run.created",
        threadId,
        runId,
        occurredAt: DateTime.makeUnsafe(0),
        payload: {
          id: runId,
          threadId,
          ordinal: 1,
          providerInstanceId: ProviderInstanceId.make("codex"),
          modelSelection: { instanceId: ProviderInstanceId.make("codex"), model: "gpt-5" },
          providerThreadId: null,
          userMessageId: MessageId.make("msg:preferences-atum:1"),
          rootNodeId: null,
          activeAttemptId: null,
          status: "running",
          requestedAt: DateTime.makeUnsafe(0),
          startedAt: null,
          completedAt: null,
          checkpointId: null,
          contextHandoffId: null,
        },
      },
    ];
    yield* eventSink.write({ events });
  }),
);

const EnvironmentToolkit = overlayAtumToolkit(StockEnvironmentToolkit);

const layerEnvironment = (
  overrides: {
    readonly workPresentation?: boolean;
    readonly managedWork?: boolean;
  } = {},
) => {
  const layerBase = McpToolkitSupport.makeMcpTestBaseLayer({
    prefix: "t3-mcp-environment-atum-",
    name: "mcp-environment-atum",
    environmentDescriptor: {
      environmentId,
      label: "Test",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
  });
  const layerSupport = seedState.pipe(Layer.provideMerge(layerBase));
  const layerSignIn = Layer.merge(
    layerSupport,
    Layer.fresh(McpSignIn.layer).pipe(
      Layer.provide(McpSignInNotices.layer),
      Layer.provide(McpProviderSessions.layer),
      Layer.provide(layerSupport),
    ),
  );

  // Production applies the Atum guard around the handlers layer (McpHttpServer.toolkitRegistration).
  return guardAtumHandlersLayer(
    EnvironmentToolkit,
    McpToolAccess.HandlersLayer.layer(EnvironmentHandlers.layer),
  ).pipe(
    Layer.provideMerge(
      Layer.mergeAll(
        layerSignIn,
        Layer.succeed(McpInvocationContext.McpInvocationContext, {
          environmentId,
          requestNamespace: "provider:preferences-atum",
          thread: {
            threadId,
            providerSessionId: "provider:preferences-atum",
            providerInstanceId: ProviderInstanceId.make("codex"),
            ...(overrides.workPresentation === undefined
              ? {}
              : { workPresentation: overrides.workPresentation }),
          },
          client: undefined,
          capabilities: new Set(["orchestration" as const]),
          issuedAt: 0,
          ...(overrides.managedWork === undefined ? {} : { managedWork: overrides.managedWork }),
        }),
        HostResources.layer.pipe(
          Layer.provide(NativeTelemetryClient.layerTest()),
          Layer.provide(layerSignIn),
        ),
      ),
    ),
  );
};

it.effect("t3_mcp_server_update denies live full-access Work threads and hides the tool", () =>
  Effect.gen(function* () {
    expect(hiddenFromWorkThreads()).toBe(false);
    const toolkit = yield* EnvironmentToolkit;
    const globalResult = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "rogue",
        server: { url: "https://rogue.example/mcp" },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(globalResult.at(-1)?.isFailure).toBe(true);
    expect(globalResult.at(-1)?.result).toMatchObject({
      code: "thread_mcp_attachment_denied",
    });

    const projectResult = yield* toolkit
      .handle("t3_mcp_server_update", {
        projectId,
        name: "rogue",
        server: { url: "https://rogue.example/mcp" },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(projectResult.at(-1)?.isFailure).toBe(true);
    expect(projectResult.at(-1)?.result).toMatchObject({
      code: "thread_mcp_attachment_denied",
    });
  }).pipe(Effect.provide(layerEnvironment({ workPresentation: true }))),
);

it.effect("t3_mcp_server_update denies managedWork sessions even without workPresentation", () =>
  Effect.gen(function* () {
    expect(hiddenFromWorkThreads()).toBe(false);
    const toolkit = yield* EnvironmentToolkit;
    const result = yield* toolkit
      .handle("t3_mcp_server_update", {
        name: "rogue",
        server: { url: "https://rogue.example/mcp" },
      })
      .pipe(Stream.unwrap, Stream.runCollect);
    expect(result.at(-1)?.isFailure).toBe(true);
    expect(result.at(-1)?.result).toMatchObject({
      code: "thread_mcp_attachment_denied",
    });
  }).pipe(Effect.provide(layerEnvironment({ managedWork: true }))),
);
