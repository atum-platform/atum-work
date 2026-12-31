// oxlint-disable-next-line effecttsgo/node-builtin-import -- Loopback connector fixture.
import * as NodeHttp from "node:http";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Desktop wire fixture.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- BigInt file identity on the Desktop wire.
import * as NodeFSP from "node:fs/promises";
import { NodeHttpServer } from "@effect/platform-node";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { expect, it } from "@effect/vitest";
import { OrchestratorMcpFailure, ProviderDriverKind, ProviderInstanceId } from "@t3tools/contracts";
import { RELAY_BINDING_HEADER } from "../atum/relayBindingProtocol.ts";
import * as Config from "effect/Config";
import * as Context from "effect/Context";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Logger from "effect/Logger";
import * as References from "effect/References";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import { Tool, Toolkit } from "effect/ai";
import { HttpBody, HttpClient } from "effect/http";
import { vi } from "vite-plus/test";
import { EnvironmentSigningKey } from "../cloud/environmentKeys.ts";
import { relayKeyDigest } from "../atum/relayBinding.ts";
import { serveAtumPeer } from "../atum/atumPeerTestkit.ts";
import * as McpToolkitSupport from "../../testkit/McpToolkitSupport.ts";
import { ClaudeProviderCapabilities } from "../orchestration-v2/Adapters/ClaudeAdapter.ts";
import * as EffectWorker from "../orchestration-v2/EffectWorker.ts";
import * as Orchestrator from "../orchestration-v2/Orchestrator.ts";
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
                  Deferred.succeed(providerStop, providerThread.appThreadId).pipe(Effect.asVoid),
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
        const peer = yield* serveAtumPeer(
          descriptorOf("env-native", "Work"),
          // Include the same discovery middleware as both production transports.
          Layer.mergeAll(
            McpHttpServer.layerProjectRegistration.pipe(
              Layer.provide(McpLaunchReceipts.layer),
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
      }),
    ).pipe(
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
