import { assert } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId } from "@t3tools/contracts";
import * as Schema from "effect/Schema";
import * as Protocol from "effect-codex-app-server/schema";
import { SecureRandom } from "effect/crypto/SecureRandom";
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
  isCompanyUuid,
  companySha256Hex,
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
  type PersonalDocumentConnection,
} from "./personalDocumentHost.ts";
import vector from "./personalDocumentProbe.fixture.json" with { type: "json" };

const isGetAccount = Schema.is(Protocol.V2GetAccountResponse);
const isGetAccountRateLimits = Schema.is(Protocol.V2GetAccountRateLimitsResponse);
const isConfigRead = Schema.is(Protocol.V2ConfigReadResponse);
const isThreadStart = Schema.is(Protocol.V2ThreadStartResponse);

type Authority = Pick<
  PersonalDocumentConnection,
  "resolve" | "original" | "unseal" | "claim" | "fenceStop"
>;
type FixtureOptions = { owner: string; agent: string } & {
  [K in keyof Authority]: (
    ...args: Parameters<Authority[K]>
  ) => Promise<Effect.Success<ReturnType<Authority[K]>>>;
};

export const makePersonalDocumentTestGraph = Effect.fn("PersonalDocumentTest.graph")(function* (
  { owner, agent }: Pick<FixtureOptions, "owner" | "agent">,
  scenario: "stop" | "lost" | "complete" | "revoke" | "wrong-output" | "fixture",
) {
  const random = yield* SecureRandom.pipe(Effect.provide(NodeCrypto.layer));
  const connectionId = yield* random.uuidV4();
  const environmentId = EnvironmentId.make(yield* random.uuidV4());
  const { providerBindingSha256 } = vector;
  const hold = scenario === "stop";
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
  const controls = { permitted: true, connected: true };
  let requestId: string | null = null;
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
      Effect.sync(() =>
        controls.permitted && (id === null || (client && id === (requestId ??= id)))
          ? approval
          : null,
      ),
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
  const files = yield* fs.makeTempDirectoryScoped();
  const base = {
    enabled: true,
    connectionId,
    authenticate: Effect.sync(() => (controls.connected ? scope : null)),
    eligibility: Effect.succeed({ adapter, owner, consentRevision: 1, providerBindingSha256 }),
    openNew: (id) =>
      fs
        .open(path.join(files, id), { flag: "wx+", mode: 0o600 })
        .pipe(Effect.mapError(() => "unavailable" as const)),
  } satisfies Omit<PersonalDocumentConnection, keyof Authority>;
  const readDocument = Effect.fn("PersonalDocumentTest.read")(function* (id: string) {
    if (!isCompanyUuid(id)) return yield* Effect.fail("invalid_document" as const);
    return yield* fs.readFileString(path.join(files, id));
  });
  return {
    layer,
    scope,
    base,
    model,
    expiresAt,
    readDocument,
    hasDocument: (id: string) => fs.exists(path.join(files, id)),
    turnCount: () => calls,
    adapter,
    started,
    controls,
    login,
    usage,
    runtime,
    replies,
  };
});

const live =
  <A, B>(callback: (input: A) => Promise<B>) =>
  (input: A) =>
    Effect.tryPromise({ try: () => callback(input), catch: () => "unavailable" as const });

const openFixture = Effect.fn("PersonalDocumentTest.open")(function* (options: FixtureOptions) {
  const { base, scope, layer, model, readDocument, turnCount } =
    yield* makePersonalDocumentTestGraph(options, "fixture");
  // Keep the worker and SQLite pool alive across asynchronous and nested calls.
  const { host, keyPem, threads } = yield* Effect.gen(function* () {
    const host = yield* makePersonalDocumentHost({
      ...base,
      resolve: live(options.resolve),
      original: live(options.original),
      claim: live(options.claim),
      fenceStop: live(options.fenceStop),
      unseal: live(options.unseal),
    });
    const keyPem = normalizeCompanyEnvironmentKeyPem((yield* makeCompanySigningKey).publicKey);
    return { host, keyPem, threads: yield* ThreadManagementService };
  }).pipe(
    Effect.provideService(McpInvocationContext, scope),
    Effect.provide(yield* Layer.build(layer)),
  );
  const wait = Effect.fn("PersonalDocumentTest.wait")(function* (id: string) {
    const { threadId, runId } = yield* host.lookup(id);
    const { thread } = yield* threads.getThreadProjection(threadId);
    const result = yield* threads.waitForThread({
      threadId,
      runId,
      projectId: thread.projectId,
      timeoutMs: 10000,
    });
    if (result.timedOut || result.run?.id !== runId)
      return yield* Effect.fail("original_run_unsettled");
    return yield* host.lookup(id);
  });
  const lifetime = yield* Effect.abortSignal;
  const run = Effect.runPromiseWith(yield* Effect.context());
  const call =
    <A, B, E>(operation: (input: A) => Effect.Effect<B, E>) =>
    (input: A, signal?: AbortSignal) =>
      run(operation(input), {
        signal: signal ? AbortSignal.any([signal, lifetime]) : lifetime,
      });
  return {
    connectionId: base.connectionId,
    environmentId: scope.environmentId,
    environmentKeyPem: keyPem,
    providerBindingSha256: vector.providerBindingSha256,
    model,
    turnCount,
    current: () => !lifetime.aborted,
    probe: call(host.probe),
    launch: call(host.launch),
    waitForTerminal: call(wait),
    lookup: call(host.lookup),
    document: call(host.document),
    readDocument: call(readDocument),
    stop: call(host.stop),
    reconcile: call(host.reconcile),
  };
});

export type PersonalDocumentFixture = Effect.Success<ReturnType<typeof openFixture>>;

/** One disposable graph. The callback may re-enter probe during either phase claim. */
export function withPersonalDocumentFixture<A>(
  options: FixtureOptions,
  use: (work: PersonalDocumentFixture) => Promise<A>,
) {
  return openFixture(options).pipe(
    Effect.flatMap((work) => Effect.promise(() => use(work))),
    Effect.provide(NodeServices.layer),
    Effect.scoped,
    Effect.runPromise,
  );
}
