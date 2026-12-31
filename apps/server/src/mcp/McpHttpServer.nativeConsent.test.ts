// oxlint-disable-next-line effecttsgo/node-builtin-import -- Loopback connector fixture.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Desktop wire fixture.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- BigInt file identity on the Desktop wire.
import * as NodeFSP from "node:fs/promises";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import {
  CommandId,
  MessageId,
  OrchestratorMcpFailure,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import type * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import { RELAY_BINDING_HEADER, RELAY_ORIGINAL_HEADER } from "../atum/relayBindingProtocol.ts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as Queue from "effect/Queue";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient } from "effect/http";
import { vi } from "vite-plus/test";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import { wrapProjectionStoreForAtum } from "../atum/projectionStoreWrapper.ts";
import { relayKeyDigest } from "../atum/relayBinding.ts";
import { scopedWithdrawalWatchers } from "../atum/scopedRelayOriginal.ts";
import { serveAtumPeer } from "../atum/atumPeerTestkit.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
import * as ProjectionStore from "../orchestration-v2/ProjectionStore.ts";
import * as ProviderAdapterRegistry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import * as ThreadManagement from "../orchestration-v2/ThreadManagementService.ts";
import * as McpLaunchReceipts from "../persistence/McpLaunchReceipts.ts";
import * as ProviderRegistryMock from "../provider/testUtils/providerRegistryMock.ts";
import { descriptorOf } from "../peer/PeerLinks.testkit.ts";
import * as McpHttpServer from "../atum/atumMcpHttpServer.ts";
import * as McpInvocationContext from "./McpInvocationContext.ts";
import * as McpToolAccess from "./McpToolAccess.ts";
import * as Admission from "./toolkits/atum/forwardAdmission.ts";
import * as Connector from "./toolkits/atum/config.ts";

vi.hoisted(() => {
  vi.stubEnv("ATUM_WORK_MAC_ID", "mac-test");
});

it.live(
  "returns 503 desktop_connector_unresponsive when /native-consent hangs or returns 5xx in pre-call or post-call, and keeps 403 for revoked consent",
  () => {
    const capturedLogs: Array<{
      readonly logLevel: string;
      readonly message: unknown;
      readonly annotations: Readonly<Record<string, unknown>>;
    }> = [];
    // Set by the test body, run once the server it built has shut down.
    let afterShutdown = () => {};
    const logger = Logger.make(({ fiber, logLevel, message }) => {
      capturedLogs.push({
        logLevel,
        message,
        annotations: fiber.getRef(References.CurrentLogAnnotations),
      });
    });
    return Effect.scoped(
      Effect.gen(function* () {
        const fs = yield* FileSystem.FileSystem;
        const tempDir = yield* fs.makeTempDirectoryScoped({ prefix: "t3-mcp-native-consent-" });
        const grantsPath = `${tempDir}/grants.json`;
        const grant: Admission.ForwardGrant = {
          clientId: "native-http-client",
          binding: {
            owner: "owner-1",
            agent: "agent-1",
            generation: "1",
            mac: "mac-test",
            consent_revision: 1,
          },
          actor: "owner-1",
          audience: "owner_dm",
          expiresAt: 9_999_999_999_999,
          enabled: true,
        };
        type ConsentAction =
          | "valid"
          | "hang"
          | "body"
          | "503"
          | "revoked"
          | "missing"
          | "expired"
          | "changed"
          | "malformed"
          | "401"
          | "redirect";
        let consentQueue: Array<ConsentAction> = [];
        let onHang = () => {};
        const openSockets = new Set<import("node:net").Socket>();
        const consentServer = NodeHttp.createServer((_req, res) => {
          const action = consentQueue.shift() ?? "valid";
          if (action === "body") {
            res.writeHead(200, { "content-type": "application/json" });
            res.write('{"grants":');
            return;
          }
          if (action === "malformed") {
            res.end('{"grants":');
            return;
          }
          if (action === "401" || action === "redirect") {
            res.writeHead(action === "401" ? 401 : 302, { location: "/ask" });
            res.end();
            return;
          }
          if (action === "hang") {
            onHang();
            return;
          }
          if (action === "503") {
            res.writeHead(503, { "content-type": "application/json" });
            res.end('{"error":"unavailable"}');
            return;
          }
          const current = { ...grant };
          if (action === "revoked") current.enabled = false;
          if (action === "expired") current.expiresAt = 1;
          if (action === "changed") current.binding = { ...grant.binding, consent_revision: 2 };
          res.writeHead(200, { "content-type": "application/json" });
          res.end(JSON.stringify({ grants: action === "missing" ? [] : [current] }));
        });
        consentServer.on("connection", (socket) => {
          openSockets.add(socket);
          socket.on("close", () => openSockets.delete(socket));
        });
        yield* Effect.acquireRelease(
          Effect.promise(
            () =>
              new Promise<void>((resolve) => {
                consentServer.listen(0, "127.0.0.1", () => resolve());
              }),
          ),
          () =>
            Effect.promise(
              () =>
                new Promise<void>((resolve) => {
                  for (const socket of openSockets) socket.destroy();
                  consentServer.close(() => resolve());
                }),
            ),
        );
        const address = consentServer.address();
        if (address === null || typeof address === "string") {
          throw new Error("Expected loopback TCP server address");
        }
        yield* Effect.addFinalizer(() => Effect.sync(() => vi.restoreAllMocks()));
        vi.spyOn(Admission, "forwardGrantsFile", "get").mockReturnValue(grantsPath);
        vi.spyOn(Connector, "toolsEndpoint", "get").mockReturnValue(
          `http://127.0.0.1:${address.port}/ask`,
        );
        vi.spyOn(Connector, "token", "get").mockReturnValue("connector-test-token");
        let probeCalls = 0;
        const ProbeToolkit = Toolkit.make(
          Tool.make("probe", {
            description: "Counts admitted invocations.",
            success: Schema.Struct({ ok: Schema.Boolean }),
            failure: OrchestratorMcpFailure,
            failureMode: "return",
            dependencies: [McpInvocationContext.McpInvocationContext],
          }),
        );
        const publicKey = NodeCrypto.generateKeyPairSync("ed25519")
          .publicKey.export({
            type: "spki",
            format: "pem",
          })
          .toString();
        // The real launch path for the scoped relay: Work's own graph with a scripted provider.
        const modelSelection = {
          instanceId: ProviderInstanceId.make("claudeAgent"),
          model: "claude-test",
        };
        const driver = ProviderDriverKind.make("claudeAgent");
        const turns: Array<McpToolkitSupport.ScriptedStartedTurn> = [];
        const providerInterrupts = new Map<string, number>();
        // One waiter at a time: whatever the test waits on calls this when it changes.
        let wake = () => {};
        const providerStop = yield* Deferred.make<string | null>();
        const graph = yield* Layer.build(
          McpToolkitSupport.makeMcpTestBaseLayer({
            prefix: "t3-mcp-native-consent-",
            runEffectWorker: false,
            environmentDescriptor: descriptorOf("env-native", "Work"),
            adapterRegistry: ProviderAdapterRegistry.layerSingle(
              McpToolkitSupport.makeScriptedProviderAdapter({
                ...modelSelection,
                driver,
                cwd: tempDir,
                capabilities: ClaudeProviderCapabilities,
                turns,
                onInterrupt: ({ providerThread }) =>
                  Effect.sync(() => {
                    const stopped = providerThread.appThreadId ?? "";
                    providerInterrupts.set(stopped, (providerInterrupts.get(stopped) ?? 0) + 1);
                    wake();
                  }).pipe(
                    Effect.andThen(Deferred.succeed(providerStop, providerThread.appThreadId)),
                    Effect.asVoid,
                  ),
              }),
            ),
            providerRegistry: ProviderRegistryMock.layer([
              {
                instanceId: modelSelection.instanceId,
                driver,
                enabled: true,
                installed: true,
                version: "test",
                status: "ready",
                auth: { status: "authenticated" },
                checkedAt: "2026-06-17T00:00:00.000Z",
                models: [
                  {
                    slug: modelSelection.model,
                    name: modelSelection.model,
                    isCustom: false,
                    capabilities: null,
                  },
                ],
                slashCommands: [],
                skills: [],
              },
            ]),
          }),
        );
        const receipts = Context.get(
          yield* Layer.build(
            McpLaunchReceipts.layer.pipe(Layer.provide(Layer.succeedContext(graph))),
          ),
          McpLaunchReceipts.McpLaunchReceipts,
        );
        const layerReceipts = Layer.succeed(McpLaunchReceipts.McpLaunchReceipts, receipts);
        const peer = yield* serveAtumPeer(
          descriptorOf("env-native", "Work"),
          // Include the same discovery middleware as both production transports.
          Layer.mergeAll(
            McpHttpServer.layerProjectRegistration.pipe(
              Layer.provide(layerReceipts),
              Layer.provide(Layer.succeedContext(graph)),
            ),
            // The scoped relay's wait, read and stop reach the real orchestrator handlers.
            McpHttpServer.layerOrchestratorToolkit.pipe(
              Layer.provide(layerReceipts),
              Layer.provide(Layer.succeedContext(graph)),
            ),
            McpHttpServer.layerToolSearch,
            McpHttpServer.toolkitRegistration(
              ProbeToolkit,
              McpToolAccess.toLayer(ProbeToolkit, {
                probe: McpToolAccess.reads(() =>
                  Effect.sync(() => {
                    probeCalls += 1;
                    return { ok: true };
                  }),
                ),
              }),
            ),
          ),
        ).pipe(
          Effect.provideService(EnvironmentSigningKey, {
            publicKey,
            sign: () => Effect.die("MCP admission never signs credentials"),
          }),
          // Production gives the admission middleware the same launch receipts and runs.
          Effect.provideService(
            ProjectionStore.ProjectionStoreV2,
            Context.get(graph, ProjectionStore.ProjectionStoreV2),
          ),
          Effect.provide(layerReceipts),
        );
        const httpClient = yield* HttpClient.HttpClient;
        const postJson = (path: string, value: unknown) =>
          httpClient.post(path, { body: HttpBody.text(JSON.stringify(value), "application/json") });
        const redirect = "http://localhost:51234/callback";
        const registration = yield* postJson("/oauth/mcp/register", {
          client_name: "Native",
          redirect_uris: [redirect],
        });
        const { client_id } = (yield* registration.json) as { client_id: string };
        grant.clientId = client_id;
        yield* fs.writeFileString(grantsPath, "[]");
        yield* fs.chmod(grantsPath, 0o600);
        const approve = (approving = client_id) =>
          Effect.gen(function* () {
            const pairing = yield* peer.auth.issuePairingCredential();
            return yield* postJson("/oauth/mcp/decision", {
              authorization: {
                response_type: "code",
                client_id: approving,
                redirect_uri: redirect,
                code_challenge: "DeB41nTVkPwpbbYecrnqtVq7VXLezustdHAK4SWt13c",
                code_challenge_method: "S256",
              },
              decision: { _tag: "pairing-code", access: "auto", code: pairing.credential },
            });
          });
        const exchange = () =>
          Effect.gen(function* () {
            const approved = yield* approve();
            expect(approved.status).toBe(200);
            const { redirectTo } = (yield* approved.json) as { redirectTo: string };
            return yield* httpClient.post("/oauth/mcp/token", {
              body: HttpBody.text(
                new URLSearchParams({
                  grant_type: "authorization_code",
                  code: new URL(redirectTo).searchParams.get("code")!,
                  client_id,
                  redirect_uri: redirect,
                  code_verifier: "a".repeat(43) + "-verifier-for-tests",
                }).toString(),
                "application/x-www-form-urlencoded",
              ),
            });
          });

        // A failed cold lookup must never mint an ordinary, unbound token.
        consentQueue = ["503"];
        const cold = yield* approve();
        expect(cold.status).toBe(503);
        expect(cold.headers["x-atum-admission-error"]).toBe("desktop_connector_unresponsive");
        expect(yield* cold.json).toEqual({ error: "desktop_connector_unresponsive" });
        // A client that appears or disappears mid-approval cannot receive an unbound code.
        consentQueue = ["missing", "valid"];
        expect((yield* approve()).status).toBe(403);
        consentQueue = ["valid", "valid", "missing"];
        expect((yield* approve()).status).toBe(403);
        yield* fs.writeFileString(grantsPath, JSON.stringify([grant]));
        consentQueue = ["valid", "changed"];
        expect((yield* approve()).status).toBe(403);
        consentQueue = ["valid", "valid", "changed"];
        expect((yield* exchange()).status).toBe(403);
        for (const action of ["503", "revoked"] as const) {
          for (const phase of ["approve", "mint", "exchange"] as const) {
            consentQueue =
              phase === "approve"
                ? [action]
                : phase === "mint"
                  ? ["valid", action]
                  : ["valid", "valid", action];
            const refused = phase === "exchange" ? yield* exchange() : yield* approve();
            expect(refused.status).toBe(action === "503" ? 503 : 403);
            if (action === "503") {
              expect(refused.headers["x-atum-admission-error"]).toBe(
                "desktop_connector_unresponsive",
              );
              expect(yield* refused.json).toEqual({ error: "desktop_connector_unresponsive" });
            } else {
              expect(refused.headers["x-atum-admission-error"]).toBeUndefined();
            }
          }
        }
        // A malformed first exchange leaves the code unspent, so it must leave the consent
        // binding in place too: the retry is still checked against the native grant.
        consentQueue = ["valid", "valid"];
        const retried = yield* approve();
        expect(retried.status).toBe(200);
        const retriedCode = new URL(
          ((yield* retried.json) as { redirectTo: string }).redirectTo,
        ).searchParams.get("code")!;
        const exchangeRetried = (verifier?: string) =>
          httpClient.post("/oauth/mcp/token", {
            body: HttpBody.text(
              new URLSearchParams({
                grant_type: "authorization_code",
                code: retriedCode,
                client_id,
                redirect_uri: redirect,
                ...(verifier === undefined ? {} : { code_verifier: verifier }),
              }).toString(),
              "application/x-www-form-urlencoded",
            ),
          });
        expect((yield* exchangeRetried()).status).toBe(400);
        consentQueue = ["revoked"];
        expect((yield* exchangeRetried("a".repeat(43) + "-verifier-for-tests")).status).toBe(403);

        const token = yield* exchange();
        expect(token.status).toBe(200);
        const { access_token: clientToken } = (yield* token.json) as { access_token: string };
        const headers = {
          accept: "application/json, text/event-stream",
          authorization: `Bearer ${clientToken}`,
        };

        // Initialize one valid MCP session first (pre + post consent both succeed).
        consentQueue = ["valid", "valid"];
        const initResponse = yield* httpClient.post("/mcp", {
          headers,
          body: HttpBody.text(
            `{"jsonrpc":"2.0","id":1,"method":"initialize","params":{"protocolVersion":"2025-06-18","capabilities":{},"clientInfo":{"name":"probe","version":"1.0.0"}}}`,
            "application/json",
          ),
        });
        expect(initResponse.status).toBe(200);
        const sessionId = initResponse.headers["mcp-session-id"]!;

        const callProbe = (id: number) =>
          httpClient.post("/mcp", {
            headers: {
              ...headers,
              "mcp-session-id": sessionId,
              "mcp-protocol-version": "2025-06-18",
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id,
                method: "tools/call",
                params: { name: "probe", arguments: {} },
              }),
              "application/json",
            ),
          });

        // A valid user token is insufficient for an unattended turn. The server
        // must also match the linked installation and the live consent audience.
        const binding = "env-native." + relayKeyDigest(publicKey);
        const bound = (access: string, value: string) =>
          httpClient.post("/mcp", {
            headers: {
              ...headers,
              authorization: "Bearer " + access,
              [RELAY_BINDING_HEADER]: value,
            },
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 1,
                method: "initialize",
                params: {
                  protocolVersion: "2025-11-25",
                  capabilities: {},
                  clientInfo: { name: "atum-work", version: "1.0.0" },
                },
              }),
              "application/json",
            ),
          });
        expect((yield* bound(clientToken, binding)).status).toBe(403);
        grant.audience = "owner_schedule";
        const scheduled = yield* exchange();
        expect(scheduled.status).toBe(200);
        const scheduledToken = ((yield* scheduled.json) as { access_token: string }).access_token;
        expect((yield* bound(scheduledToken, "other." + relayKeyDigest(publicKey))).status).toBe(
          403,
        );
        const boundSession = yield* bound(scheduledToken, binding);
        expect(boundSession.status).toBe(200);
        expect(boundSession.headers[RELAY_BINDING_HEADER]).toBe("accepted");
        // Without signed consent this server cannot observe a withdrawal, so it claims nothing.
        expect(boundSession.headers[RELAY_ORIGINAL_HEADER]).toBeUndefined();
        const boundHeaders = {
          ...headers,
          authorization: "Bearer " + scheduledToken,
          [RELAY_BINDING_HEADER]: binding,
          "mcp-session-id": boundSession.headers["mcp-session-id"]!,
          "mcp-protocol-version": "2025-06-18",
        };
        const listed = yield* httpClient.post("/mcp", {
          headers: boundHeaders,
          body: HttpBody.text(
            JSON.stringify({ jsonrpc: "2.0", id: 3, method: "tools/list", params: {} }),
            "application/json",
          ),
        });
        expect(listed.status).toBe(200);
        const catalog = yield* listed.text;
        expect(catalog).toContain('"tools"');
        expect(catalog).not.toContain('"probe"');
        const restricted = yield* httpClient.post("/mcp", {
          headers: boundHeaders,
          body: HttpBody.text(
            JSON.stringify({
              jsonrpc: "2.0",
              id: 2,
              method: "tools/call",
              params: { name: "probe", arguments: {} },
            }),
            "application/json",
          ),
        });
        expect(restricted.status).toBe(200);
        expect(restricted.headers[RELAY_BINDING_HEADER]).toBe("accepted");
        expect(yield* restricted.text).toContain("McpToolNotAllowed");
        expect(probeCalls).toBe(0);

        // The relay learns its thread only from the launch reply and never asks twice. A launch
        // whose reply never leaves is stopped; one acknowledged before it keeps running.
        const launch = (key: string) =>
          httpClient.post("/mcp", {
            headers: boundHeaders,
            body: HttpBody.text(
              JSON.stringify({
                jsonrpc: "2.0",
                id: 4,
                method: "tools/call",
                params: {
                  name: "t3_thread_launch",
                  arguments: {
                    clientRequestId: "relay:" + key,
                    title: "Relay",
                    hidden: true,
                    scratch: true,
                    unattended: true,
                    modelSelection,
                    message: "Synthetic relay turn",
                  },
                },
              }),
              "application/json",
            ),
          });
        const orchestrator = Context.get(graph, Orchestrator.OrchestratorV2);
        const launchedRuns = (count: number) =>
          orchestrator.streamStoredEventsFrom({ eventType: "thread.created" }).pipe(
            Stream.take(count),
            Stream.mapEffect(({ event }) => orchestrator.getThreadProjection(event.threadId)),
            Stream.map(({ thread, runs }) => [thread.id, runs[0]?.status] as const),
            Stream.runCollect,
          );
        const awaitRuns = (
          type: "run.updated" | "provider-turn.updated",
          status: string,
          count: number,
        ) =>
          orchestrator.streamDomainEventsFrom(0).pipe(
            Stream.filter((event) => event.type === type && event.payload.status === status),
            Stream.take(count),
            Stream.runDrain,
          );
        consentQueue = ["valid", "valid"];
        expect((yield* launch("acknowledged")).status).toBe(200);
        consentQueue = ["valid", "revoked"];
        expect((yield* launch("acknowledged")).status).toBe(403);
        consentQueue = ["valid", "revoked"];
        const revoked = yield* launch("revoked");
        expect(revoked.status).toBe(403);
        expect(yield* revoked.text).toBe("");
        consentQueue = ["valid", "503"];
        const unresponsive = yield* launch("unresponsive");
        expect(unresponsive.status).toBe(503);
        expect(yield* unresponsive.json).toEqual({ error: "desktop_connector_unresponsive" });
        expect((yield* launchedRuns(3)).slice(1).map(([, status]) => status)).toEqual([
          "interrupted",
          "interrupted",
        ]);
        // The caller goes away while the reply still waits on consent.
        const hung = new Promise<void>((resolve) => {
          onHang = resolve;
        });
        consentQueue = ["valid", "hang"];
        const abandoned = yield* launch("abandoned").pipe(Effect.forkChild);
        yield* Effect.promise(() => hung);
        yield* Fiber.interrupt(abandoned);
        yield* awaitRuns("run.updated", "interrupted", 3);
        // Exercise pre-start interruption without racing the worker against the loopback socket.
        yield* EffectWorker.runDaemon.pipe(Effect.provideContext(graph), Effect.forkScoped);
        yield* awaitRuns("provider-turn.updated", "running", 1);
        const relayRuns = yield* launchedRuns(4);
        expect(relayRuns.map(([, status]) => status)).toEqual([
          "running",
          "interrupted",
          "interrupted",
          "interrupted",
        ]);
        expect(turns.map(({ turn }) => turn.threadId)).toEqual([relayRuns[0]![0]]);
        // The HTTP request can end while launch is still reading its committed projection.
        const threads = Context.get(graph, ThreadManagement.ThreadManagementService);
        const projection = threads.getThreadProjection;
        const committed = yield* Deferred.make<Fiber.Fiber<unknown, unknown>>();
        const release = yield* Deferred.make<void>();
        vi.spyOn(threads, "getThreadProjection").mockImplementationOnce((id) =>
          projection(id).pipe(
            Effect.tap(() =>
              Effect.withFiber((fiber) =>
                Deferred.succeed(committed, fiber).pipe(Effect.andThen(Deferred.await(release))),
              ),
            ),
          ),
        );
        const interruptRun = threads.interruptThread;
        const stop = vi.spyOn(threads, "interruptThread");
        consentQueue = ["valid"];
        const lost = yield* launch("during-commit").pipe(Effect.forkChild);
        const handler = yield* Deferred.await(committed);
        const interrupt = handler.interruptUnsafe.bind(handler);
        vi.spyOn(handler, "interruptUnsafe").mockImplementationOnce((...args) => {
          interrupt(...args);
          Deferred.doneUnsafe(release, Effect.void);
        });
        const [lostId] = (yield* launchedRuns(5))[4]!;
        yield* orchestrator.streamDomainEventsFrom(0).pipe(
          Stream.filter(
            (event) =>
              event.threadId === lostId &&
              event.type === "provider-turn.updated" &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
        yield* Fiber.interrupt(lost);
        yield* Fiber.await(handler);
        const lostRun = yield* orchestrator.getThreadProjection(lostId);
        expect(
          lostRun.turnItems.filter((item) => item.type === "run_interrupt_request"),
        ).toHaveLength(1);
        expect(stop).toHaveBeenCalledTimes(1);
        expect(stop.mock.calls[0]![0]).toMatchObject({
          threadId: lostId,
          runId: lostRun.runs[0]!.id,
        });
        expect(yield* Deferred.await(providerStop)).toBe(lostId);
        consentQueue = ["valid", "revoked"];
        expect((yield* bound(scheduledToken, binding)).status).toBe(403);
        grant.audience = "owner_dm";

        let id = 2;
        let expectedCalls = 0;
        for (const action of [
          "hang",
          "body",
          "503",
          "revoked",
          "missing",
          "expired",
          "changed",
          "malformed",
          "401",
          "redirect",
        ] as const) {
          for (const phase of ["pre", "post"] as const) {
            // Exercise one real deadline each before headers and mid-body.
            if ((action === "hang" && phase === "post") || (action === "body" && phase === "pre"))
              continue;
            capturedLogs.length = 0;
            consentQueue = phase === "post" ? ["valid", action] : [action];
            const response = yield* callProbe(id++);
            if (phase === "post") expectedCalls += 1;
            expect(probeCalls).toBe(expectedCalls);
            if (action === "hang" || action === "body" || action === "503") {
              expect(response.status).toBe(503);
              expect(response.headers["x-atum-admission-error"]).toBe(
                "desktop_connector_unresponsive",
              );
              expect(yield* response.json).toEqual({ error: "desktop_connector_unresponsive" });
              expect(capturedLogs).toContainEqual(
                expect.objectContaining({
                  logLevel: "Warn",
                  message: ["desktop_connector_unresponsive"],
                  annotations: expect.objectContaining({
                    phase,
                    reason: action === "503" ? "http_503" : "timeout",
                    elapsedMs: expect.any(Number),
                  }),
                }),
              );
            } else {
              expect(response.status).toBe(403);
              expect(response.headers["x-atum-admission-error"]).toBeUndefined();
              expect(yield* response.text).toBe("");
            }
          }
        }

        // A new Desktop pins the owner at startup. Neither a cold OAuth flow nor dispatch
        // (including its post-check) should touch a frozen Electron connector.
        vi.spyOn(Connector, "policyOwner", "get").mockReturnValue("owner-1");
        consentQueue = ["hang"];
        const policy = `${grantsPath}.policy`;
        let sequence = 0;
        const publish = (
          changes: Record<string, unknown> = {},
          rows: ReadonlyArray<unknown> = [grant],
        ) =>
          Effect.gen(function* () {
            const stat = yield* Effect.promise(() => NodeFSP.lstat(grantsPath, { bigint: true }));
            const body = {
              version: 1,
              accountId: "owner-1",
              hostId: "mac-test",
              generation: 1,
              sequence: ++sequence,
              updatedAt: 1,
              expiresAt: grant.expiresAt,
              consentGranted: true,
              revoked: false,
              stamp: `${stat.dev}:${stat.ino}:${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}:${stat.mode}`,
              ...changes,
            };
            const hmac = NodeCrypto.createHmac("sha256", "connector-test-token")
              .update("atum-forward-policy-v1\n")
              .update(JSON.stringify([body, rows]))
              .digest("hex");
            yield* fs.writeFileString(`${policy}.next`, JSON.stringify({ body, hmac }), {
              mode: 0o600,
            });
            yield* fs.rename(`${policy}.next`, policy);
          });
        yield* publish();
        expect((yield* exchange()).status).toBe(200);
        const benchmark = yield* Config.Boolean("ATUM_CONSENT_BENCH").pipe(
          Config.withDefault(false),
        );
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Opt-in end-to-end loopback latency benchmark.
        const start = benchmark ? performance.now() : 0;
        const admitted = yield* callProbe(id++);
        expect(admitted.status).toBe(200);
        // oxlint-disable-next-line t3code/no-wall-clock-in-tests -- Opt-in real HTTP latency including both admission reads.
        if (benchmark) expect(performance.now() - start).toBeLessThan(50);
        expect(probeCalls).toBe(++expectedCalls);

        // Desktop renames the array first and its signature second. A request landing between
        // the two re-reads the pair instead of answering a healthy Mac with 403.
        const replaceRows = (rows: ReadonlyArray<unknown>) =>
          Effect.gen(function* () {
            yield* fs.writeFileString(`${grantsPath}.next`, JSON.stringify(rows), { mode: 0o600 });
            yield* fs.rename(`${grantsPath}.next`, grantsPath);
          });
        yield* replaceRows([grant]);
        const signature = yield* Effect.forkChild(
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- The torn window is a real-time race between two processes, and the reader's re-read is a real timer.
          Effect.sleep("20 millis").pipe(Effect.andThen(publish())),
        );
        expect((yield* callProbe(id++)).status).toBe(200);
        yield* Fiber.join(signature);
        expect(probeCalls).toBe(++expectedCalls);

        // With no grants Desktop signs an empty, not-granted list. An ordinary OAuth client
        // must still read as ordinary; a listed client under a revoked signature never does.
        const ordinary = yield* postJson("/oauth/mcp/register", {
          client_name: "Ordinary",
          redirect_uris: [redirect],
        });
        const { client_id: ordinaryId } = (yield* ordinary.json) as { client_id: string };
        const notGranted = { consentGranted: false, revoked: true };
        yield* replaceRows([]);
        yield* publish(notGranted, []);
        expect((yield* approve(ordinaryId)).status).toBe(200);
        yield* replaceRows([grant]);
        yield* publish(notGranted);
        expect((yield* approve()).status).toBe(403);
        expect((yield* approve(ordinaryId)).status).toBe(200);
        yield* publish();
        expect((yield* approve()).status).toBe(200);

        const original = yield* fs.readFileString(policy);
        for (const changes of [
          { revoked: true },
          { consentGranted: false },
          { accountId: "wrong-owner" },
          { hostId: "other-host" },
          { generation: 2 },
          { expiresAt: 1 },
        ]) {
          yield* publish(changes);
          expect((yield* callProbe(id++)).status).toBe(403);
        }
        yield* fs.writeFileString(policy, original);
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* publish();
        const fresh = yield* fs.readFileString(policy);
        yield* fs.writeFileString(policy, fresh.replace('"updatedAt":1', '"updatedAt":2'));
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* fs.writeFileString(policy, "{}");
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* publish();
        yield* fs.chmod(policy, 0o644);
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* fs.chmod(policy, 0o600);
        yield* fs.rename(policy, `${policy}.target`);
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* fs.symlink(`${policy}.target`, policy);
        expect((yield* callProbe(id++)).status).toBe(403);
        yield* publish();
        yield* fs.writeFileString(grantsPath, JSON.stringify([{ ...grant, enabled: false }]));
        expect((yield* callProbe(id++)).status).toBe(403);
        expect(probeCalls).toBe(expectedCalls);
        expect(consentQueue).toEqual(["hang"]);

        // Scoped launches under signed consent. Once the owner withdraws the grant a scoped launch
        // started under, Work stops exactly the run that launch started, with no further call.
        vi.spyOn(Admission, "WITHDRAWAL_RECHECK_MS", "get").mockReturnValue(20);
        const readWithdrawal = Admission.originalGrantWithdrawn;
        // One entry per watched launch: each watches the grant object its own request was admitted with.
        const watches: Array<{ grant: Admission.ForwardGrant; reads: number; last: boolean }> = [];
        vi.spyOn(Admission, "originalGrantWithdrawn").mockImplementation(async (path, original) => {
          const value = await readWithdrawal(path, original);
          let watch = watches.find((entry) => entry.grant === original);
          if (watch === undefined)
            watches.push((watch = { grant: original, reads: 0, last: value }));
          watch.reads += 1;
          watch.last = value;
          wake();
          return value;
        });
        const until = (done: () => boolean) =>
          Effect.promise(async () => {
            while (!done())
              await new Promise<void>((resolve) => {
                wake = resolve;
              });
          });
        // Production hydrates `unattended` onto the thread shell a launch replay compares against.
        const hydrated = Context.get(
          yield* Layer.build(
            wrapProjectionStoreForAtum(
              Layer.succeed(
                ProjectionStore.ProjectionStoreV2,
                Context.get(graph, ProjectionStore.ProjectionStoreV2),
              ),
            ).pipe(Layer.provide(Layer.succeedContext(graph))),
          ),
          ProjectionStore.ProjectionStoreV2,
        );
        vi.spyOn(threads, "getThreadShell").mockImplementation((threadId) =>
          hydrated.getThreadShell(threadId).pipe(Effect.orDie),
        );

        const publishRows = (rows: ReadonlyArray<unknown>, changes: Record<string, unknown> = {}) =>
          replaceRows(rows).pipe(Effect.andThen(publish(changes, rows)));
        const mint = (clientId: string) =>
          Effect.gen(function* () {
            const approved = yield* approve(clientId);
            expect(approved.status).toBe(200);
            const { redirectTo } = (yield* approved.json) as { redirectTo: string };
            const issued = yield* httpClient.post("/oauth/mcp/token", {
              body: HttpBody.text(
                new URLSearchParams({
                  grant_type: "authorization_code",
                  code: new URL(redirectTo).searchParams.get("code")!,
                  client_id: clientId,
                  redirect_uri: redirect,
                  code_verifier: "a".repeat(43) + "-verifier-for-tests",
                }).toString(),
                "application/x-www-form-urlencoded",
              ),
            });
            expect(issued.status).toBe(200);
            return ((yield* issued.json) as { access_token: string }).access_token;
          });
        const originalProbe = (parts: ReadonlyArray<string>) =>
          Buffer.from(JSON.stringify(parts)).toString("base64url");
        // Byte for byte what the relay's MCP client sends: this key order, and `id` 0 on `initialize`.
        const rpc = (method: string, params?: unknown, id?: number) =>
          HttpBody.text(
            JSON.stringify({
              method,
              ...(params === undefined ? {} : { params }),
              jsonrpc: "2.0",
              ...(id === undefined ? {} : { id }),
            }),
            "application/json",
          );
        const initialize = (access: string, extra: Record<string, string> = {}) =>
          httpClient.post("/mcp", {
            headers: { ...headers, authorization: "Bearer " + access, ...extra },
            body: rpc(
              "initialize",
              {
                protocolVersion: "2025-11-25",
                capabilities: {},
                clientInfo: { name: "atum-work", version: "1.0.0" },
              },
              0,
            ),
          });
        const probe = (access: string, original: string) =>
          initialize(access, {
            [RELAY_BINDING_HEADER]: binding,
            [RELAY_ORIGINAL_HEADER]: original,
          }).pipe(Effect.map((response) => response.headers[RELAY_ORIGINAL_HEADER]));
        const open = (access: string, relay = true) =>
          Effect.gen(function* () {
            const relayBinding = relay ? { [RELAY_BINDING_HEADER]: binding } : {};
            const opened = yield* initialize(access, relayBinding);
            expect(opened.status).toBe(200);
            expect(opened.headers[RELAY_ORIGINAL_HEADER]).toBe(relay ? "v1" : undefined);
            // The relay's client goes on only with a version it knows, and then sends that one.
            const { protocolVersion } = (
              (yield* opened.json) as { result: { protocolVersion: string } }
            ).result;
            expect([
              "2025-11-25",
              "2025-06-18",
              "2025-03-26",
              "2024-11-05",
              "2024-10-07",
            ]).toContain(protocolVersion);
            const session = {
              ...headers,
              authorization: "Bearer " + access,
              ...relayBinding,
              "mcp-session-id": opened.headers["mcp-session-id"]!,
              "mcp-protocol-version": protocolVersion,
            };
            const ready = yield* httpClient.post("/mcp", {
              headers: session,
              body: rpc("notifications/initialized"),
            });
            expect(ready.status).toBe(202);
            expect(ready.headers[RELAY_ORIGINAL_HEADER]).toBeUndefined();
            return session;
          });
        let rpcId = 0;
        const call = (session: Record<string, string>, name: string, args: unknown) =>
          httpClient.post("/mcp", {
            headers: session,
            body: rpc("tools/call", { name, arguments: args }, ++rpcId),
          });
        // The tool's own answer: `failed` is a refusal the tool returned, not an HTTP one.
        const tool = (session: Record<string, string>, name: string, args: unknown) =>
          Effect.gen(function* () {
            const response = yield* call(session, name, args);
            expect(response.status).toBe(200);
            expect(response.headers[RELAY_BINDING_HEADER]).toBe(
              session[RELAY_BINDING_HEADER] === undefined ? undefined : "accepted",
            );
            const raw = yield* response.text;
            const line = raw
              .split("\n")
              .map((entry) => entry.trim())
              .findLast((entry) => entry.startsWith("data:"));
            const { result } = JSON.parse(line === undefined ? raw : line.slice(5)) as {
              readonly result?: {
                readonly isError?: boolean;
                readonly content?: unknown;
                readonly structuredContent?: Record<string, unknown>;
              };
            };
            expect(Array.isArray(result?.content)).toBe(true);
            return {
              failed: result?.isError !== false && result?.isError !== undefined,
              value: result?.structuredContent ?? {},
            };
          });
        const launchInput = (turn: string) => ({
          clientRequestId: "relay:" + turn,
          title: "Relay",
          hidden: true,
          scratch: true,
          unattended: true,
          modelSelection,
          message: "Synthetic relay turn",
        });
        const relayLaunch = (session: Record<string, string>, turn: string) =>
          tool(session, "t3_thread_launch", launchInput(turn));
        // A fresh scoped launch, its provider turn running and its watcher reading consent.
        const launchWatched = (session: Record<string, string>, turn: string) =>
          Effect.gen(function* () {
            const index = watches.length;
            const launched = yield* relayLaunch(session, turn);
            expect(launched.failed).toBe(false);
            const { threadId, runId } = launched.value as { threadId: string; runId: string };
            yield* orchestrator.streamDomainEventsFrom(0).pipe(
              Stream.filter(
                (event) =>
                  event.threadId === threadId &&
                  event.type === "provider-turn.updated" &&
                  event.payload.status === "running",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
            yield* until(() => watches.length > index);
            return { turn, threadId, runId, watch: watches[index]! };
          });
        type Launched = Effect.Success<ReturnType<typeof launchWatched>>;
        const relayStop = (
          session: Record<string, string>,
          target: Pick<Launched, "turn" | "threadId" | "runId">,
        ) =>
          tool(session, "t3_thread_interrupt", {
            threadId: target.threadId,
            runId: target.runId,
            clientRequestId: "relay:" + target.turn + ":stop",
          });
        // What the broker takes as a stop of exactly this run, pending or already ended.
        const brokerStop = (
          session: Record<string, string>,
          target: Pick<Launched, "turn" | "threadId" | "runId">,
        ) =>
          relayStop(session, target).pipe(
            Effect.map(({ failed, value }) =>
              !failed &&
              value.threadId === target.threadId &&
              value.runId === target.runId &&
              [
                "interrupt_requested",
                "completed",
                "failed",
                "cancelled",
                "interrupted",
                "rolled_back",
              ].includes(String(value.status))
                ? value.status
                : undefined,
            ),
          );
        const stopRequests = (threadId: string) =>
          orchestrator
            .getThreadProjection(threadId as never)
            .pipe(
              Effect.map(
                (thread) =>
                  thread.turnItems.filter((item) => item.type === "run_interrupt_request").length,
              ),
            );
        const stoppedOnce = (target: Pick<Launched, "threadId">) =>
          Effect.gen(function* () {
            yield* orchestrator.streamDomainEventsFrom(0).pipe(
              Stream.filter(
                (event) =>
                  event.threadId === target.threadId &&
                  event.type === "turn-item.updated" &&
                  event.payload.type === "run_interrupt_request",
              ),
              Stream.take(1),
              Stream.runDrain,
            );
            yield* until(() => providerInterrupts.get(target.threadId) === 1);
            expect(yield* stopRequests(target.threadId)).toBe(1);
          });
        // The scripted provider ends a turn only when told to.
        const endTurn = (target: Pick<Launched, "threadId">, status: "completed" | "interrupted") =>
          Effect.gen(function* () {
            const started = turns.find(({ turn }) => turn.threadId === target.threadId)!;
            const providerTurn = (yield* orchestrator.getThreadProjection(target.threadId as never))
              .providerTurns[0]!;
            const completedAt = yield* DateTime.now;
            yield* Effect.forEach(
              [
                {
                  type: "provider_turn.updated",
                  driver,
                  providerTurn: { ...providerTurn, status, completedAt },
                },
                {
                  type: "turn.terminal",
                  driver,
                  providerThreadId: providerTurn.providerThreadId,
                  providerTurnId: providerTurn.id,
                  runOrdinal: started.turn.runOrdinal,
                  status,
                  failure: null,
                  threadDisposition: "reusable",
                },
              ] satisfies ReadonlyArray<ProviderAdapter.ProviderAdapterEvent>,
              (event) => Queue.offer(started.events, event),
              { discard: true },
            );
            yield* orchestrator.streamDomainEventsFrom(0).pipe(
              Stream.filter(
                (event) =>
                  event.threadId === target.threadId &&
                  event.type === "run.updated" &&
                  event.payload.status === status,
              ),
              Stream.take(1),
              Stream.runDrain,
            );
          });
        const runsOf = (threadId: string) =>
          orchestrator
            .getThreadProjection(threadId as never)
            .pipe(Effect.map(({ runs }) => runs.map(({ id, status }) => [id, status] as const)));
        // A later run of the same thread, queued behind the original.
        const queueLater = (threadId: string) =>
          orchestrator.dispatch({
            type: "message.dispatch",
            commandId: CommandId.make("later:" + threadId),
            threadId: threadId as never,
            messageId: MessageId.make("message:later:" + threadId),
            text: "Later",
            attachments: [],
            dispatchMode: { type: "queue_after_active" },
            createdBy: "user",
            creationSource: "web",
          });
        const watchersLeft = (count: number) =>
          // oxlint-disable-next-line t3code/no-real-time-wait-in-tests -- A watcher leaves on its own fiber after its stop returns; nothing signals that.
          Effect.sleep("10 millis").pipe(
            Effect.repeat({ until: () => scopedWithdrawalWatchers() === count, times: 500 }),
            Effect.andThen(Effect.sync(() => expect(scopedWithdrawalWatchers()).toBe(count))),
          );
        // Two completed reads after a change: the first may have begun before it.
        const stillGranted = (target: Launched) =>
          Effect.gen(function* () {
            const reads = target.watch.reads;
            yield* until(() => target.watch.reads >= reads + 2 || target.watch.last);
            expect(target.watch.last).toBe(false);
            expect(yield* stopRequests(target.threadId)).toBe(0);
          });

        const other = yield* postJson("/oauth/mcp/register", {
          client_name: "Other native",
          redirect_uris: [redirect],
        });
        const { client_id: otherId } = (yield* other.json) as { client_id: string };
        const scheduledGrant: Admission.ForwardGrant = { ...grant, audience: "owner_schedule" };
        const otherGrant: Admission.ForwardGrant = { ...scheduledGrant, clientId: otherId };
        const rows = [scheduledGrant, otherGrant];
        yield* publishRows(rows);
        const otherToken = yield* mint(otherId);
        const relay = yield* open(scheduledToken);
        const otherRelay = yield* open(otherToken);
        expect(scopedWithdrawalWatchers()).toBe(0);

        const quiet = yield* launchWatched(relay, "quiet");
        const bystander = yield* launchWatched(otherRelay, "bystander");
        expect(scopedWithdrawalWatchers()).toBe(2);
        // The same client without the relay binding is an ordinary scheduled caller, whatever its
        // request ID looks like: nothing watches its launch and no relay can adopt it.
        const plainSession = yield* open(scheduledToken, false);
        const plain = (yield* relayLaunch(plainSession, "ordinary")).value as {
          threadId: string;
          runId: string;
        };
        expect(plain.runId).toEqual(expect.any(String));
        expect((yield* relayLaunch(relay, "ordinary")).failed).toBe(true);
        expect((yield* relayLaunch(plainSession, "ordinary")).value.threadId).toBe(plain.threadId);

        // The relay names its launch on `initialize`. Only its own original launch is verified.
        const named = (target: { turn: string; threadId: string; runId: string }) =>
          originalProbe([target.turn, target.threadId, target.runId]);
        expect(yield* probe(scheduledToken, named(quiet))).toBe("verified");
        expect(yield* probe(otherToken, named(bystander))).toBe("verified");
        // The broker's whole late check is that reply and a teardown: no tool, no content.
        const confirming = yield* initialize(scheduledToken, {
          [RELAY_BINDING_HEADER]: binding,
          [RELAY_ORIGINAL_HEADER]: named(quiet),
        });
        expect(confirming.headers[RELAY_BINDING_HEADER]).toBe("accepted");
        expect(confirming.headers[RELAY_ORIGINAL_HEADER]).toBe("verified");
        const closed = yield* httpClient.del("/mcp", {
          headers: {
            authorization: "Bearer " + scheduledToken,
            [RELAY_BINDING_HEADER]: binding,
            "mcp-session-id": confirming.headers["mcp-session-id"]!,
            "mcp-protocol-version": confirming.headers["mcp-protocol-version"]!,
          },
        });
        expect(closed.status).toBeLessThan(500);
        expect(closed.headers[RELAY_ORIGINAL_HEADER]).toBeUndefined();
        for (const refused of [
          named({ ...quiet, turn: "other" }),
          named({ ...quiet, runId: bystander.runId }),
          named({ ...quiet, threadId: bystander.threadId }),
          named(bystander),
          named({ turn: "ordinary", ...plain }),
          originalProbe([quiet.turn, quiet.threadId]),
          originalProbe([quiet.turn, quiet.threadId, quiet.runId, "extra"]),
          Buffer.from(JSON.stringify({ turn: quiet.turn })).toString("base64url"),
          named(quiet) + "=",
          "not base64url",
        ])
          expect(yield* probe(scheduledToken, refused)).toBe("v1");
        // Only the reply to `initialize` carries the answer.
        const listedBound = yield* httpClient.post("/mcp", {
          headers: { ...relay, [RELAY_ORIGINAL_HEADER]: named(quiet) },
          body: HttpBody.text(
            JSON.stringify({ jsonrpc: "2.0", id: ++rpcId, method: "tools/list", params: {} }),
            "application/json",
          ),
        });
        expect(listedBound.headers[RELAY_BINDING_HEADER]).toBe("accepted");
        expect(listedBound.headers[RELAY_ORIGINAL_HEADER]).toBeUndefined();

        // A replay returns the original launch and starts neither a turn nor a second watcher.
        expect((yield* relayLaunch(relay, "quiet")).value).toMatchObject({
          threadId: quiet.threadId,
          runId: quiet.runId,
        });
        expect(scopedWithdrawalWatchers()).toBe(2);
        // The relay reads and waits on its own launch only.
        expect((yield* tool(relay, "t3_thread_read", { threadId: quiet.threadId })).failed).toBe(
          false,
        );
        expect(
          (yield* tool(relay, "t3_thread_wait", { threadId: quiet.threadId, timeoutMs: 1 })).value,
        ).toMatchObject({ runId: quiet.runId, timedOut: true });
        for (const refused of [
          tool(relay, "t3_thread_wait", {
            threadId: quiet.threadId,
            runId: bystander.runId,
            timeoutMs: 1,
          }),
          tool(relay, "t3_thread_wait", { threadId: bystander.threadId, timeoutMs: 1 }),
          tool(relay, "t3_thread_read", { threadId: bystander.threadId }),
          tool(relay, "t3_thread_read", { threadId: plain.threadId }),
          // A stop names the original pair under its own key, and nothing broader.
          relayStop(relay, bystander),
          relayStop(otherRelay, quiet),
          relayStop(relay, { ...quiet, turn: "other" }),
          relayStop(relay, { ...quiet, runId: bystander.runId }),
          relayStop(relay, { turn: "ordinary", ...plain }),
          tool(relay, "t3_thread_interrupt", { threadId: quiet.threadId, runId: quiet.runId }),
          tool(relay, "t3_thread_interrupt", {
            threadId: quiet.threadId,
            clientRequestId: "relay:quiet:stop",
          }),
          tool(relay, "t3_thread_interrupt", {
            threadId: quiet.threadId,
            runId: quiet.runId,
            stop: true,
            clientRequestId: "relay:quiet:stop",
          }),
        ])
          expect((yield* refused).failed).toBe(true);

        // None of these says the owner withdrew this grant: expiry, a signature that no longer
        // grants, a pruned, duplicated or re-bound row, and a pair that cannot be verified.
        const signedPair = yield* fs.readFileString(policy);
        for (const ambiguous of [
          publish({ expiresAt: 1 }, rows),
          publish({ consentGranted: false, revoked: true }, rows),
          publishRows([otherGrant]),
          publishRows([scheduledGrant, scheduledGrant, otherGrant]),
          publishRows([
            { ...scheduledGrant, enabled: false, binding: { ...grant.binding, agent: "agent-2" } },
            otherGrant,
          ]),
          publishRows(rows).pipe(
            Effect.andThen(fs.readFileString(policy)),
            Effect.flatMap((signed) =>
              fs.writeFileString(policy, signed.replace('"generation":1', '"generation":2')),
            ),
          ),
          fs.writeFileString(policy, signedPair),
          fs.remove(policy),
        ]) {
          yield* ambiguous;
          yield* stillGranted(quiet);
        }
        yield* publishRows(rows);
        yield* stillGranted(bystander);

        // The owner turns off this one client. Its run is stopped by this server alone; the
        // other client's run, the ordinary launch and the earlier relay runs are untouched.
        const stopsBefore = stop.mock.calls.length;
        yield* publishRows([{ ...scheduledGrant, enabled: false }, otherGrant]);
        yield* stoppedOnce(quiet);
        const stopCommand = (target: Launched) =>
          [
            "command:mcp",
            encodeURIComponent(`scoped-relay-stop:${target.threadId}:${target.runId}`),
            "thread-interrupt",
            encodeURIComponent(`relay:${target.turn}:stop`),
          ].join(":");
        expect(stop.mock.calls.slice(stopsBefore).map(([input]) => input)).toEqual([
          expect.objectContaining({
            commandId: stopCommand(quiet),
            threadId: quiet.threadId,
            runId: quiet.runId,
            followRestart: false,
            reason: "Stopped by an agent",
          }),
        ]);
        // A refused call stays an empty 403 without the binding header.
        const refusedStop = yield* call(relay, "t3_thread_interrupt", {
          threadId: quiet.threadId,
          runId: quiet.runId,
          clientRequestId: "relay:quiet:stop",
        });
        expect(refusedStop.status).toBe(403);
        expect(refusedStop.headers[RELAY_BINDING_HEADER]).toBeUndefined();
        expect(refusedStop.headers[RELAY_ORIGINAL_HEADER]).toBeUndefined();
        expect(yield* refusedStop.text).toBe("");
        yield* stillGranted(bystander);

        // A newer signed generation retires every older grant, even when the same clients are
        // granted again at once. It never stops what the newer grant starts.
        const newer = (
          row: Admission.ForwardGrant,
          consent_revision = 2,
        ): Admission.ForwardGrant => ({
          ...row,
          binding: { ...row.binding, consent_revision },
        });
        const newerRows = [newer(scheduledGrant), newer(otherGrant)];
        yield* publishRows(newerRows, { generation: 2 });
        yield* stoppedOnce(bystander);
        const newerToken = yield* mint(client_id);
        const newerRelay = yield* open(newerToken);
        const regranted = yield* launchWatched(newerRelay, "regranted");
        const finished = yield* launchWatched(newerRelay, "finished");
        yield* stillGranted(regranted);
        // The newer grant is the same principal, but the older launch is not its own.
        expect(yield* probe(newerToken, named(regranted))).toBe("verified");
        expect(yield* probe(newerToken, named(quiet))).toBe("v1");
        for (const refused of [
          relayLaunch(newerRelay, "quiet"),
          relayStop(newerRelay, quiet),
          tool(newerRelay, "t3_thread_read", { threadId: quiet.threadId }),
          tool(newerRelay, "t3_thread_wait", { threadId: quiet.threadId, timeoutMs: 1 }),
        ])
          expect((yield* refused).failed).toBe(true);
        expect((yield* call(relay, "t3_thread_read", { threadId: quiet.threadId })).status).toBe(
          403,
        );

        // A run that ended is neither stopped nor watched any longer.
        yield* endTurn(finished, "completed");
        expect(yield* brokerStop(newerRelay, finished)).toBe("completed");

        // However often the relay asks, one run gets one stop request.
        const asked = yield* Effect.all(
          [
            brokerStop(newerRelay, regranted),
            brokerStop(newerRelay, regranted),
            brokerStop(newerRelay, regranted),
          ],
          { concurrency: "unbounded" },
        );
        expect(asked).toEqual([
          "interrupt_requested",
          "interrupt_requested",
          "interrupt_requested",
        ]);
        yield* stoppedOnce(regranted);
        // The owner revokes everything while another stop is in flight. That call is refused,
        // and the watcher's own stop lands on the same command.
        stop.mockImplementationOnce((input) =>
          publishRows([], {
            generation: 3,
            consentGranted: false,
            revoked: true,
            expiresAt: 1,
          }).pipe(Effect.orDie, Effect.andThen(interruptRun(input))),
        );
        const revokedStop = yield* call(newerRelay, "t3_thread_interrupt", {
          threadId: regranted.threadId,
          runId: regranted.runId,
          clientRequestId: "relay:regranted:stop",
        });
        expect(revokedStop.status).toBe(403);
        expect(revokedStop.headers[RELAY_BINDING_HEADER]).toBeUndefined();
        expect(yield* revokedStop.text).toBe("");
        yield* until(() => regranted.watch.last);
        yield* watchersLeft(0);
        expect(watches).toHaveLength(4);
        // Three racing calls, the refused one and the watcher all sent the same command.
        const regrantedStops = stop.mock.calls
          .map(([input]) => input)
          .filter((input) => input.threadId === regranted.threadId);
        expect(regrantedStops).toHaveLength(5);
        expect(regrantedStops.at(-1)?.followRestart).toBe(false);
        expect(
          new Set(
            regrantedStops.map(({ commandId, runId, reason }) => `${commandId} ${runId} ${reason}`),
          ),
        ).toEqual(new Set([`${stopCommand(regranted)} ${regranted.runId} Stopped by an agent`]));
        expect(
          capturedLogs.filter(({ message }) => String(message).includes("withdrawal check failed")),
        ).toEqual([]);

        const requests = yield* Effect.forEach(
          [quiet, bystander, regranted, finished, plain, { threadId: lostId }],
          ({ threadId }) => stopRequests(threadId),
        );
        expect(requests).toEqual([1, 1, 1, 0, 0, 1]);
        expect(
          [quiet, bystander, regranted, finished, plain].map(
            ({ threadId }) => providerInterrupts.get(threadId) ?? 0,
          ),
        ).toEqual([1, 1, 1, 0, 0]);
        expect(providerInterrupts.get(lostId)).toBe(1);
        expect(turns.map(({ turn }) => turn.threadId).slice(2)).toEqual([
          quiet.threadId,
          bystander.threadId,
          plain.threadId,
          regranted.threadId,
          finished.threadId,
        ]);
        expect(consentQueue).toEqual(["hang"]);

        // Round two, under a fourth generation granted to both clients again.
        const fourth = [newer(scheduledGrant, 4), newer(otherGrant, 4)];
        yield* publishRows(fourth, { generation: 4 });
        const fourthToken = yield* mint(client_id);
        const fourthRelay = yield* open(fourthToken);
        const otherFourthToken = yield* mint(otherId);
        const otherFourth = yield* open(otherFourthToken);
        const rolled = yield* launchWatched(fourthRelay, "rolled");
        // An authentic older pair put back over a newer one proves nothing, whatever it says.
        for (const stale of [
          publishRows([{ ...fourth[0]!, enabled: false }, fourth[1]!], {
            generation: 4,
            sequence: 1,
          }),
          publishRows([], {
            generation: 5,
            sequence: 1,
            consentGranted: false,
            revoked: true,
            expiresAt: 1,
          }),
        ]) {
          yield* stale;
          yield* stillGranted(rolled);
        }
        yield* publishRows(fourth, { generation: 4 });
        yield* stillGranted(rolled);

        // A later run queued on the relay's thread is not the relay's: it cannot be named, and
        // stopping the original neither cancels it nor, once it runs, reaches it.
        yield* queueLater(rolled.threadId);
        const successor = (yield* runsOf(rolled.threadId))[1]![0];
        expect(yield* runsOf(rolled.threadId)).toEqual([
          [rolled.runId, "running"],
          [successor, "queued"],
        ]);
        expect(yield* probe(fourthToken, named(rolled))).toBe("verified");
        expect(yield* probe(fourthToken, named({ ...rolled, runId: successor }))).toBe("v1");
        // The native wait can follow a restart or find a later answer. Neither can be
        // returned to a relay that asked for its original run.
        const queued = yield* orchestrator.getThreadProjection(rolled.threadId as never);
        const nativeWait = vi.spyOn(threads, "waitForThread");
        for (const includeFinalMessage of [false, true]) {
          nativeWait.mockReturnValueOnce(
            Effect.succeed({
              threadId: queued.thread.id,
              run: queued.runs[includeFinalMessage ? 0 : 1]!,
              ...(includeFinalMessage ? { resultRun: queued.runs[1]! } : {}),
              timedOut: false,
            }),
          );
          const answer = yield* tool(fourthRelay, "t3_thread_wait", {
            threadId: rolled.threadId,
            runId: rolled.runId,
            includeFinalMessage,
            timeoutMs: 1,
          });
          expect(answer.failed).toBe(true);
        }
        nativeWait.mockRestore();
        for (const refused of [
          relayStop(fourthRelay, { ...rolled, runId: successor }),
          tool(fourthRelay, "t3_thread_wait", {
            threadId: rolled.threadId,
            runId: successor,
            timeoutMs: 1,
          }),
          tool(fourthRelay, "t3_thread_read", { threadId: rolled.threadId }),
        ])
          expect((yield* refused).failed).toBe(true);
        expect(yield* brokerStop(fourthRelay, rolled)).toBe("interrupt_requested");
        yield* stoppedOnce(rolled);
        expect(yield* runsOf(rolled.threadId)).toEqual([
          [rolled.runId, "running"],
          [successor, "queued"],
        ]);
        yield* endTurn(rolled, "interrupted");
        yield* orchestrator.streamDomainEventsFrom(0).pipe(
          Stream.filter(
            (event) =>
              event.threadId === rolled.threadId &&
              event.type === "run.updated" &&
              event.runId === successor &&
              event.payload.status === "running",
          ),
          Stream.take(1),
          Stream.runDrain,
        );
        yield* watchersLeft(0);
        // The original is over. Asking again reports that, and the run that replaced it runs on.
        expect(yield* brokerStop(fourthRelay, rolled)).toBe("interrupted");
        expect(yield* runsOf(rolled.threadId)).toEqual([
          [rolled.runId, "interrupted"],
          [successor, "running"],
        ]);

        // Three more launches of the first client, watched until the fifth generation below.
        const recovered = yield* launchWatched(fourthRelay, "recovered");
        const answeredLate = yield* launchWatched(fourthRelay, "answered-late");
        const twice = yield* launchWatched(fourthRelay, "twice");
        yield* queueLater(recovered.threadId);

        // Holds the next launch at its commit until its provider turn runs, then lets `record`
        // decide what its receipt learns.
        const recordRun = receipts.recordRun;
        const record = vi.spyOn(receipts, "recordRun");
        const committing = <E>(
          recordAs: (
            input: Parameters<typeof recordRun>[0],
            threadId: string,
          ) => Effect.Effect<unknown, E>,
        ) => {
          const started = new Set<string>(turns.map(({ turn }) => turn.threadId));
          const launch = { threadId: "" };
          record.mockImplementationOnce((input) =>
            orchestrator.streamDomainEventsFrom(0).pipe(
              Stream.filter(
                (event) =>
                  event.type === "provider-turn.updated" &&
                  event.payload.status === "running" &&
                  !started.has(event.threadId),
              ),
              Stream.take(1),
              Stream.runForEach((event) =>
                Effect.sync(() => {
                  launch.threadId = event.threadId;
                }),
              ),
              Effect.andThen(Effect.suspend(() => recordAs(input, launch.threadId))),
              Effect.orDie,
              Effect.asVoid,
            ),
          );
          return launch;
        };
        const cleanups = (since: number) =>
          stop.mock.calls
            .slice(since)
            .map(([input]) => [input.threadId, input.commandId, input.followRestart]);
        const unacknowledged = expect.stringMatching(/:unacknowledged$/);

        // A committed launch must read its own receipt back with its run. Recording reports
        // neither a row it did not write nor a run it did not replace, and the tool's failure
        // still travels as an accepted HTTP 200. Work fails the launch and stops exactly that run
        // itself: never watched, never replayed, and the run queued behind it is left alone.
        for (const turn of ["unrecorded", "misrecorded"]) {
          const before = { watches: watches.length, stops: stop.mock.calls.length };
          const lost = committing((input, threadId) =>
            Effect.gen(function* () {
              yield* queueLater(threadId);
              if (turn === "misrecorded") {
                const { runs } = yield* orchestrator.getThreadProjection(threadId as never);
                yield* recordRun({ ...input, runId: runs[1]!.id });
              }
            }),
          );
          expect((yield* relayLaunch(otherFourth, turn)).failed).toBe(true);
          yield* stoppedOnce(lost);
          const [first, later] = yield* runsOf(lost.threadId);
          expect([first![1], later![1]]).toEqual(["running", "queued"]);
          expect(cleanups(before.stops)).toEqual([[lost.threadId, unacknowledged, false]]);
          expect(watches).toHaveLength(before.watches);
          const unconfirmed = { turn, threadId: lost.threadId, runId: first![0] as string };
          expect(yield* probe(otherFourthToken, named(unconfirmed))).toBe("v1");
          const wrongRun = { ...unconfirmed, runId: later![0] as string };
          expect(yield* probe(otherFourthToken, named(wrongRun))).toBe("v1");
          for (const refused of [
            relayLaunch(otherFourth, turn),
            relayStop(otherFourth, unconfirmed),
            relayStop(otherFourth, wrongRun),
            tool(otherFourth, "t3_thread_read", { threadId: lost.threadId }),
            tool(otherFourth, "t3_thread_wait", { threadId: lost.threadId, timeoutMs: 1 }),
          ])
            expect((yield* refused).failed).toBe(true);
          expect(turns.filter((started) => started.turn.threadId === lost.threadId)).toHaveLength(
            1,
          );
          expect(yield* stopRequests(lost.threadId)).toBe(1);
          expect((yield* runsOf(lost.threadId))[1]).toEqual(later);
        }
        yield* stillGranted(recovered);

        // A launch that fails before it commits leaves nothing to stop or watch, and its key free.
        const beforeEarly = { turns: turns.length, stops: stop.mock.calls.length };
        vi.spyOn(Admission, "bindNativeThread").mockRejectedValueOnce(new Error("disk"));
        expect((yield* relayLaunch(otherFourth, "early")).failed).toBe(true);
        expect([turns.length, stop.mock.calls.length]).toEqual([
          beforeEarly.turns,
          beforeEarly.stops,
        ]);
        const early = yield* launchWatched(otherFourth, "early");

        // The owner turns that client off while another of its launches is committing. The
        // launch already committed is refused and stopped as unacknowledged, never watched; the
        // watched one is stopped by its watcher.
        const beforeDenial = { watches: watches.length, stops: stop.mock.calls.length };
        const denied = committing((input) =>
          publishRows([fourth[0]!, { ...fourth[1]!, enabled: false }], { generation: 4 }).pipe(
            Effect.andThen(recordRun(input)),
          ),
        );
        const deniedLaunch = yield* call(otherFourth, "t3_thread_launch", launchInput("denied"));
        expect(deniedLaunch.status).toBe(403);
        expect(deniedLaunch.headers[RELAY_BINDING_HEADER]).toBeUndefined();
        expect(yield* deniedLaunch.text).toBe("");
        yield* stoppedOnce(denied);
        yield* stoppedOnce(early);
        expect(watches).toHaveLength(beforeDenial.watches);
        expect(cleanups(beforeDenial.stops)).toHaveLength(2);
        expect(cleanups(beforeDenial.stops)).toEqual(
          expect.arrayContaining([
            [denied.threadId, unacknowledged, false],
            [early.threadId, stopCommand(early), false],
          ]),
        );

        // A fifth generation retires the first client's grant. A stop that fails is asked for
        // once more, as the same command: a lost first attempt is made good, one that was
        // recorded after all is replayed without a second request, and two failures end it.
        const lostStop = () => Effect.die("lost");
        const failing = new Map<string, Array<typeof interruptRun>>([
          [recovered.threadId, [lostStop]],
          [
            answeredLate.threadId,
            [(input) => interruptRun(input).pipe(Effect.andThen(Effect.die("lost reply")))],
          ],
          [twice.threadId, [lostStop, lostStop]],
        ]);
        stop.mockImplementation((input) =>
          (failing.get(input.threadId)?.shift() ?? interruptRun)(input),
        );
        const fifth = [newer(scheduledGrant, 5), newer(otherGrant, 5)];
        yield* publishRows(fifth, { generation: 5 });
        yield* stoppedOnce(recovered);
        yield* stoppedOnce(answeredLate);
        yield* watchersLeft(0);
        stop.mockImplementation(interruptRun);
        for (const [target, requests] of [
          [recovered, 1],
          [answeredLate, 1],
          [twice, 0],
        ] as const) {
          expect(
            stop.mock.calls
              .map(([input]) => input)
              .filter((input) => input.threadId === target.threadId)
              .map(({ commandId, runId, followRestart }) => [commandId, runId, followRestart]),
          ).toEqual([
            [stopCommand(target), target.runId, false],
            [stopCommand(target), target.runId, false],
          ]);
          expect(yield* stopRequests(target.threadId)).toBe(requests);
          expect(providerInterrupts.get(target.threadId) ?? 0).toBe(requests);
        }
        expect(
          capturedLogs.filter(({ message }) =>
            String(message).includes("Scoped launch stop failed"),
          ),
        ).toHaveLength(4);
        // Nothing follows a thread: the runs queued or started after an original are untouched.
        expect((yield* runsOf(recovered.threadId)).map(([, status]) => status)).toEqual([
          "running",
          "queued",
        ]);
        expect(yield* runsOf(rolled.threadId)).toEqual([
          [rolled.runId, "interrupted"],
          [successor, "running"],
        ]);
        expect(providerInterrupts.get(rolled.threadId)).toBe(1);
        expect(
          capturedLogs.filter(({ message }) => String(message).includes("withdrawal check failed")),
        ).toEqual([]);

        // A launch still running and still granted when the server stops takes its watcher with it.
        const lingering = yield* launchWatched(yield* open(yield* mint(client_id)), "lingering");
        yield* stillGranted(lingering);
        expect(scopedWithdrawalWatchers()).toBe(1);
        afterShutdown = () => {
          expect(scopedWithdrawalWatchers()).toBe(0);
          expect(
            stop.mock.calls.filter(([input]) => input.threadId === lingering.threadId),
          ).toEqual([]);
        };
      }),
    ).pipe(
      Effect.tap(() => Effect.sync(() => afterShutdown())),
      Effect.provide(
        Layer.mergeAll(
          NodeHttpServer.layerTest,
          NodeServices.layer,
          Logger.layer([logger], { mergeWithExisting: false }),
        ),
      ),
    );
  },
);
