import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Protocol from "effect-codex-app-server/schema";
import * as Exit from "effect/Exit";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import { ServerConfig } from "../config.ts";
import * as ServerSettings from "../serverSettings.ts";
import { makeReplayServerConfig } from "../../testkit/ProviderReplayHarness.ts";
import { makeFakeCodexClient } from "../orchestration-v2/Adapters/CodexFakeClient.ts";
import { CODEX_UNATTENDED_APP_SERVER_CONFIG } from "../provider/codexUnattendedLaunchArgs.ts";
import { makeMcpTestBaseLayer } from "../../testkit/McpToolkitSupport.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import * as Registry from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Receipts from "../persistence/McpLaunchReceipts.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import * as Company from "./company/companyMode.ts";
import {
  companySha256Bytes,
  companySha256Hex,
  verifyCompanyEnvironmentSignature,
  normalizeCompanyEnvironmentKeyPem,
} from "./company/companyProtocol.ts";
import { makeCompanySigningKey } from "./company/companySigningKey.ts";
import * as Db from "./atumSqlitePersistence.ts";
import type { AtumMcpInvocationScope } from "./mcpInvocationHelpers.ts";
import {
  makePersonalDocumentAdapter,
  type PersonalCodexApproval,
  syntheticDocument,
  syntheticInput,
} from "./personalDocumentDriver.ts";
import {
  makePersonalDocumentHost,
  personalProbeBytes,
  personalLaunchFingerprint,
  type PersonalDocumentConnection,
} from "./personalDocumentHost.ts";
import vector from "./personalDocumentProbe.fixture.json" with { type: "json" };

const isGetAccount = Schema.is(Protocol.V2GetAccountResponse);
const isGetAccountRateLimits = Schema.is(Protocol.V2GetAccountRateLimitsResponse);
const isConfigRead = Schema.is(Protocol.V2ConfigReadResponse);
const isThreadStart = Schema.is(Protocol.V2ThreadStartResponse);
const { challenge, connectionId, providerBindingSha256 } = vector;
const requestId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "44444444-4444-4444-8444-444444444444";
const documentId = "55555555-5555-4555-8555-555555555555";
const environmentId = EnvironmentId.make(vector.host.environmentId);
const owner = "owner",
  agent = "agent";
const probe = { challenge, connectionId };
it("matches the pinned personal PEM proof and sealed-input fingerprint", () => {
  const host = {
    ...vector.host,
    profile: "atum.personal-admission/1",
    capability: "encrypted_owner_dm_document",
  } as const;
  assert.equal(
    companySha256Hex(normalizeCompanyEnvironmentKeyPem(vector.environmentKeyPem + "\r\n")),
    host.environmentKeySha256,
  );
  assert.equal(personalProbeBytes(host, probe), vector.bytes);
  assert.isTrue(
    verifyCompanyEnvironmentSignature(
      vector.environmentKeyPem,
      companySha256Bytes(vector.bytes),
      vector.signature,
    ),
  );
  assert.equal(
    personalLaunchFingerprint(host, connectionId, providerBindingSha256, vector.inputDigest),
    vector.launchFingerprint,
  );
});

const exercise = Effect.fn("PersonalDocumentTest.exercise")(function* (
  scenario: "stop" | "lost" | "complete" | "revoke" | "wrong-output",
) {
  const hold = scenario === "stop";
  const interruptReceipt = scenario === "lost";
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const model = "gpt-5.4";
  const started = yield* Deferred.make<void>();
  const config = yield* makeReplayServerConfig("personal");
  const accountId = "disposable-account";
  const approval: PersonalCodexApproval = {
    connectionId,
    owner,
    agent,
    consentRevision: 1,
    providerBindingSha256,
    model,
    driver: "codex",
    buildSha256: "a".repeat(64),
    version: "0.166.0",
    plan: "plus",
    permission: "encrypted_owner_dm_document",
    accountIdSha256: companySha256Hex(accountId),
    liveOwnerOnlyRecipient: true,
    isolatedToolFreeProcess: true,
    exclusiveChatgptLogin: true,
    enforcedSpendLimit: 0,
    paidFallback: false,
    automaticRetry: false,
  };
  const features = Object.fromEntries(
    Object.entries(CODEX_UNATTENDED_APP_SERVER_CONFIG)
      .filter(([key]) => key.startsWith("features."))
      .map(([key, value]) => [key.slice(9), value]),
  );
  const runtime = {
    forced_login_method: "chatgpt",
    model_provider: "openai",
    model,
    approval_policy: "never",
    sandbox_mode: "read-only",
    web_search: "disabled",
    features,
    sandbox_workspace_write: { network_access: false },
  };
  const window = {
    usedPercent: 10,
    resetsAt: Math.floor((yield* Clock.currentTimeMillis) / 1000) + 300,
  };
  const usage = {
    accountId,
    ordinaryUsageAllowed: true,
    rateLimits: {
      limitId: "codex",
      planType: "plus",
      primary: window,
      secondary: window,
      spendControlReached: false,
      credits: { hasCredits: false, unlimited: false, balance: "0" },
    },
  };
  const login = {
    requiresOpenaiAuth: true,
    account: { type: "chatgpt", planType: "plus", email: null },
  };
  const replies: Record<string, unknown> = {
    "config/read": {
      config: runtime,
      origins: {},
      layers: [{ name: { type: "sessionFlags" }, version: "1", config: runtime }],
    },
    "account/read": login,
    "account/rateLimits/read": usage,
  };
  assert.isTrue(isGetAccount(login));
  assert.isTrue(isGetAccountRateLimits(usage));
  assert.isTrue(isConfigRead(replies["config/read"]));
  let calls = 0;
  let permitted = true;
  const support = Layer.mergeAll(
    Layer.succeed(ServerConfig, config),
    ServerSettings.layerTest(),
    IdAllocator.layer,
  ).pipe(Layer.provideMerge(NodeCrypto.layer));
  if (scenario === "complete") {
    for (const change of [
      { plan: "enterprise" },
      { permission: null },
      { enforcedSpendLimit: null },
      { paidFallback: true },
      { automaticRetry: true },
      { exclusiveChatgptLogin: false },
      { isolatedToolFreeProcess: false },
      { liveOwnerOnlyRecipient: false },
    ]) {
      yield* makePersonalDocumentAdapter({
        enabled: true,
        authorize: () => Effect.succeed({ ...approval, ...change } as PersonalCodexApproval),
        openIsolated: () => Effect.die("unexpected application open"),
      }).pipe(Effect.provide(support), Effect.flip);
    }
  }
  const adapter = yield* makePersonalDocumentAdapter({
    enabled: true,
    authorize: (client, id) =>
      Effect.sync(() => (permitted && (!id || (client && id === requestId)) ? approval : null)),
    openIsolated: ({ cwd, environment, args }) =>
      Effect.gen(function* () {
        assert.deepEqual(Object.keys(environment).sort(), ["CODEX_HOME", "HOME"]);
        assert.include(args, 'forced_login_method="chatgpt"');
        assert.deepEqual(yield* fs.readDirectory(environment.CODEX_HOME), ["config.toml"]);
        assert.deepEqual(yield* fs.readDirectory(cwd), []);
        const fake = yield* makeFakeCodexClient({
          userAgent: "codex/" + approval.version,
          codexHome: environment.CODEX_HOME,
          onRequest: (method, params, _controller, fallback) => {
            if (method in replies) return Effect.succeed(replies[method]);
            if (method === "thread/start") {
              if (scenario === "revoke")
                replies["account/rateLimits/read"] = { ...usage, ordinaryUsageAllowed: false };
              assert.include(params as object, {
                cwd,
                ephemeral: true,
                sandbox: "read-only",
                model,
              });
              const response = {
                thread: {
                  id: "private-thread",
                  cwd,
                  turns: [],
                  ephemeral: true,
                  cliVersion: approval.version,
                  modelProvider: "openai",
                  createdAt: 1,
                  updatedAt: 1,
                  preview: "",
                  projectId: null,
                  source: "appServer",
                  sessionId: "private",
                  status: { type: "idle" },
                },
                cwd,
                model,
                modelProvider: "openai",
                approvalPolicy: "never",
                approvalsReviewer: "user",
                sandbox: { type: "readOnly", networkAccess: false },
              };
              assert.isTrue(isThreadStart(response));
              return Effect.succeed(response);
            }
            if (method === "turn/start") {
              calls++;
              assert.deepEqual(params, {
                threadId: "private-thread",
                cwd,
                model,
                input: [{ type: "text", text: syntheticInput }],
                approvalPolicy: "never",
                sandboxPolicy: { type: "readOnly", networkAccess: false },
              });
            }
            assert.include(["initialize", "turn/start", "turn/interrupt"], method);
            return fallback();
          },
          onTurnStart: ({ controller, threadId, turnId }) =>
            hold
              ? Deferred.succeed(started, undefined).pipe(Effect.asVoid)
              : controller.emitTextTurn({
                  threadId,
                  turnId,
                  text: scenario === "wrong-output" ? "One document" : syntheticDocument,
                }),
          onTurnInterrupt: ({ controller, threadId, turnId }) =>
            controller.completeTurn({ threadId, turnId, status: "interrupted" }),
        });
        return fake.client;
      }).pipe(Effect.orDie),
  }).pipe(Effect.provide(support));
  const base = { ...adapter };
  const db = Db.layerFromPath(path.join(directory, "statev2.sqlite")).pipe(
    Layer.provide(NodeServices.layer),
    Layer.orDie,
  );
  const native = makeMcpTestBaseLayer({
    adapterRegistry: Registry.layerSingle(adapter),
    databaseLayer: db,
    settings: {
      providerInstances: { [adapter.instanceId]: { driver: adapter.driver, enabled: true } },
    },
    environmentDescriptor: {
      environmentId,
      label: "Synthetic",
      platform: { os: "linux", arch: "x64" },
      serverVersion: "0.0.0",
      capabilities: { repositoryIdentity: false },
    },
    runEffectWorker: true,
  });
  const layer = Layer.mergeAll(
    native,
    Receipts.layer.pipe(Layer.provide(db)),
    Company.layerInactive,
    ManagedPolicy.layerTest(),
  );
  const expiresAt = (yield* Clock.currentTimeMillis) + 600000;
  const scope: AtumMcpInvocationScope = {
    environmentId,
    requestNamespace: "fixture",
    thread: undefined,
    client: {
      sessionId: "fixture",
      label: "fixture",
      access: "approval-required",
      nativeConsent: {
        clientId: "client",
        actor: owner,
        enabled: true,
        expiresAt,
        audience: "owner_dm",
        binding: { owner, agent, generation: "1", mac: "mac", consent_revision: 1 },
      },
    },
    capabilities: new Set(["orchestration"]),
    issuedAt: 1,
  };
  const sealed = Buffer.from("synthetic-sealed-input-1231");
  const binding = {
    model,
    requestId,
    agent,
    owner,
    workspaceId,
    documentId,
    inputDigest: companySha256Hex(sealed),
    fingerprint: "",
    expiresAt,
  };
  const claimed = new Set<string>();
  let opened = 0,
    stopped = false,
    connected = true;
  const connection: PersonalDocumentConnection = {
    enabled: true,
    connectionId,
    authenticate: Effect.sync(() => (connected ? scope : null)),
    eligibility: Effect.succeed({ adapter, owner, consentRevision: 1, providerBindingSha256 }),
    resolve: () => Effect.sync(() => (stopped ? null : { ...binding })),
    claim: (check) =>
      Effect.sync(() => {
        assert.equal(check.inputDigest, binding.inputDigest);
        if (claimed.has(check.phase)) return "lookup" as const;
        claimed.add(check.phase);
        return "admit" as const;
      }),
    unseal: () =>
      Effect.sync(() => {
        opened++;
        return { sealed, body: Buffer.from(syntheticInput) };
      }),
    openNew: (id) =>
      fs
        .open(path.join(directory, id), { flag: "wx+", mode: 0o600 })
        .pipe(Effect.mapError(() => "unavailable" as const)),
    original: () => Effect.sync(() => ({ ...binding })),
    fenceStop: () =>
      Effect.sync(() => {
        stopped = true;
        return { ...binding };
      }),
  };
  yield* Effect.gen(function* () {
    const host = yield* makePersonalDocumentHost(connection);
    const key = yield* makeCompanySigningKey;
    yield* host.launch(requestId).pipe(Effect.flip);
    for (const change of [
      { enabled: false },
      { eligibility: Effect.succeed(null) },
      {
        eligibility: Effect.succeed({
          adapter: base,
          owner,
          consentRevision: 1,
          providerBindingSha256,
        }),
      },
      { authenticate: Effect.succeed({ ...scope, scopedRelay: true }) },
      { authenticate: Effect.succeed({ ...scope, origin: "https://example.invalid" }) },
      {
        authenticate: Effect.succeed({
          ...scope,
          client: { ...scope.client!, sessionId: "other" },
        }),
      },
      {
        eligibility: Effect.succeed({
          adapter,
          owner: "different",
          consentRevision: 1,
          providerBindingSha256,
        }),
      },
      { authenticate: Effect.succeed({ ...scope, client: { ...scope.client!, linked: true } }) },
      {
        authenticate: Effect.succeed({
          ...scope,
          client: {
            ...scope.client!,
            nativeConsent: { ...scope.client!.nativeConsent!, audience: "owner_schedule" as const },
          },
        }),
      },
    ]) {
      const blocked = yield* makePersonalDocumentHost({ ...connection, ...change });
      yield* blocked.probe(probe).pipe(Effect.flip);
    }
    assert.equal(opened, 0);
    permitted = false;
    yield* host.probe(probe).pipe(Effect.flip);
    permitted = true;
    for (const [method, value] of [
      ["account/read", { ...login, account: { type: "apiKey" } }],
      ["account/read", { ...login, account: { ...login.account, planType: "enterprise" } }],
      ["account/rateLimits/read", { ...usage, accountId: "different" }],
      ["account/rateLimits/read", { ...usage, ordinaryUsageAllowed: null }],
      [
        "account/rateLimits/read",
        { ...usage, rateLimits: { ...usage.rateLimits, credits: { hasCredits: true } } },
      ],
      [
        "config/read",
        {
          ...(replies["config/read"] as object),
          config: { ...runtime, forced_login_method: "api" },
        },
      ],
      [
        "config/read",
        {
          ...(replies["config/read"] as object),
          config: { ...runtime, mcp_servers: { other: {} } },
        },
      ],
      [
        "config/read",
        { ...(replies["config/read"] as object), layers: [{ name: { type: "system" } }] },
      ],
    ] as const) {
      const previous = replies[method];
      replies[method] = value;
      yield* host.probe(probe).pipe(Effect.flip);
      replies[method] = previous;
    }
    const signed = yield* host.probe(probe);
    assert.isTrue(
      verifyCompanyEnvironmentSignature(
        key.publicKey,
        companySha256Bytes(personalProbeBytes(signed.host, probe)),
        signed.signature,
      ),
    );
    assert.equal(
      signed.host.environmentKeySha256,
      companySha256Hex(normalizeCompanyEnvironmentKeyPem(key.publicKey)),
    );
    binding.fingerprint = personalLaunchFingerprint(
      signed.host,
      connectionId,
      providerBindingSha256,
      binding.inputDigest,
    );
    if (!hold) {
      for (const changed of [
        { body: Buffer.from("other"), sealed },
        { body: Buffer.from(syntheticInput), sealed: Buffer.from("other") },
      ]) {
        const rejected = yield* makePersonalDocumentHost({
          ...connection,
          claim: () => Effect.succeed("admit" as const),
          unseal: () => Effect.succeed(changed),
        });
        yield* rejected.probe(probe);
        yield* rejected.launch(requestId).pipe(Effect.flip);
      }
      const uncertain = yield* makePersonalDocumentHost({
        ...connection,
        claim: () => Effect.succeed("lookup" as const),
      });
      yield* uncertain.probe(probe);
      yield* uncertain.launch(requestId).pipe(Effect.flip);
      assert.equal(opened, 0);
      assert.equal(calls, 0);
    }
    const threads = yield* ThreadManagementService;
    if (interruptReceipt) {
      const store = yield* Receipts.McpLaunchReceipts;
      const interrupted = yield* makePersonalDocumentHost(connection).pipe(
        Effect.provideService(Receipts.McpLaunchReceipts, {
          ...store,
          recordRun: () => Effect.interrupt,
        }),
      );
      yield* interrupted.probe(probe);
      assert.isTrue(Exit.hasInterrupts(yield* Effect.exit(interrupted.launch(requestId))));
      const launched = yield* threads.getThreadProjection(ThreadId.make(workspaceId));
      const done = yield* threads.waitForThread({
        threadId: launched.thread.id,
        projectId: launched.thread.projectId,
        runId: launched.runs[0]!.id,
        timeoutMs: 5000,
      });
      assert.equal(done.run?.status, "completed");
      assert.equal(calls, 1);
      return;
    }
    const run = yield* host.launch(requestId);
    const projection = yield* threads.getThreadProjection(run.threadId);
    const target = {
      threadId: run.threadId,
      runId: run.runId,
      projectId: projection.thread.projectId,
      timeoutMs: 5000,
    };
    if (hold) {
      yield* Deferred.await(started).pipe(Effect.timeout("8 seconds"));
      assert.equal(yield* host.stop(requestId), "interrupt_requested");
      yield* host.lookup(requestId).pipe(Effect.flip);
      yield* host.document(requestId).pipe(Effect.flip);
      assert.equal((yield* threads.waitForThread(target)).run?.status, "interrupted");
      return;
    }
    const terminal = yield* threads.waitForThread(target);
    if (scenario === "revoke" || scenario === "wrong-output") {
      assert.equal(terminal.run?.status, scenario === "revoke" ? "failed" : "completed");
      assert.equal(calls, scenario === "revoke" ? 0 : 1);
      replies["account/rateLimits/read"] = usage;
      const original = yield* host.launch(requestId);
      assert.equal(original.runId, run.runId);
      assert.isNull(original.work);
      yield* host.document(requestId).pipe(Effect.flip);
      assert.isFalse(yield* fs.exists(path.join(directory, documentId)));
      return;
    }
    assert.equal(terminal.run?.status, "completed");
    const recovered = yield* host.launch(requestId);
    assert.equal(recovered.runId, run.runId);
    assert.equal(recovered.work?.documentSha256, companySha256Hex(syntheticDocument));
    assert.equal(calls, 1);
    assert.equal(opened, 1);
    connected = false;
    yield* host.document(requestId).pipe(Effect.flip);
    connected = true;
    assert.equal((yield* host.document(requestId)).documentId, documentId);
    yield* host.document(requestId).pipe(Effect.flip);
    assert.equal(yield* fs.readFileString(path.join(directory, documentId)), syntheticDocument);
    binding.inputDigest = "e".repeat(64);
    yield* host.launch(requestId).pipe(Effect.flip);
    assert.equal(opened, 1);
    binding.inputDigest = vector.inputDigest;
  }).pipe(Effect.provideService(McpInvocationContext, scope), Effect.provide(layer), Effect.scoped);
  if (scenario === "revoke" || scenario === "wrong-output") return;
  // A new graph reopens the same SQLite database. No probe or live driver
  // eligibility exists after replacement, only privileged read-back.
  yield* Effect.gen(function* () {
    const restarted = yield* makePersonalDocumentHost({
      ...connection,
      enabled: false,
      eligibility: Effect.succeed(null),
    });
    yield* restarted.launch(requestId).pipe(Effect.flip);
    yield* restarted.document(requestId).pipe(Effect.flip);
    const recorded = yield* restarted.reconcile(requestId);
    assert.equal(recorded.threadId, workspaceId);
    assert.equal((yield* restarted.reconcile(requestId)).runId, recorded.runId);
    assert.equal(calls, 1);
    assert.equal(recorded.status, hold ? "interrupted" : "completed");
    assert.equal(
      recorded.work?.documentSha256,
      hold ? undefined : companySha256Hex(syntheticDocument),
    );
    assert.equal(opened, 1);
  }).pipe(Effect.provideService(McpInvocationContext, scope), Effect.provide(layer));
});
it.live("fences before native Stop and reconciles after replacement", () =>
  exercise("stop").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live(
  "reconstructs a lost acknowledgement from the original committed native run after restart",
  () => exercise("lost").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("replays one native launch and creates one verified file", () =>
  exercise("complete").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("rechecks included allowance after thread creation and never retries", () =>
  exercise("revoke").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("withholds a response differing only by a missing final newline", () =>
  exercise("wrong-output").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
