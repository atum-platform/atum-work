import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { EnvironmentId, ThreadId, ProviderInstanceId } from "@t3tools/contracts";
import * as Exit from "effect/Exit";
import * as Clock from "effect/Clock";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Ref from "effect/Ref";
import {
  makeCapturingCodexAdapter,
  type CapturedTurn,
} from "../../testkit/CapturingCodexAdapter.ts";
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
  makeSyntheticDocumentAdapter,
  syntheticDocument,
  syntheticInput,
  syntheticModel,
} from "./personalDocumentDriver.ts";
import {
  makePersonalDocumentHost,
  personalProbeBytes,
  personalLaunchFingerprint,
  type PersonalDocumentConnection,
} from "./personalDocumentHost.ts";
import vector from "./personalDocumentProbe.fixture.json" with { type: "json" };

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
  hold: boolean,
  interruptReceipt = false,
) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const directory = yield* fs.makeTempDirectoryScoped();
  const turns = yield* Ref.make<ReadonlyArray<CapturedTurn>>([]);
  const modelSelection = { instanceId: ProviderInstanceId.make("codex"), model: syntheticModel };
  const base = makeCapturingCodexAdapter(turns, {
    modelSelection,
    response: syntheticDocument,
    ...(hold ? { holdTurn: Effect.never } : {}),
  });
  const started = yield* Deferred.make<void>();
  const adapter = makeSyntheticDocumentAdapter(
    turns,
    hold ? Deferred.succeed(started, undefined).pipe(Effect.andThen(Effect.never)) : undefined,
  );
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
      assert.equal((yield* Ref.get(turns)).length, 0);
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
      assert.equal((yield* Ref.get(turns)).length, 1);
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
      yield* Deferred.await(started);
      assert.equal(yield* host.stop(requestId), "interrupt_requested");
      yield* host.lookup(requestId).pipe(Effect.flip);
      yield* host.document(requestId).pipe(Effect.flip);
      assert.equal((yield* threads.waitForThread(target)).run?.status, "interrupted");
      return;
    }
    const terminal = yield* threads.waitForThread(target);
    assert.equal(terminal.run?.status, "completed");
    const recovered = yield* host.launch(requestId);
    assert.equal(recovered.runId, run.runId);
    assert.equal(recovered.work?.documentSha256, companySha256Hex(syntheticDocument));
    assert.equal((yield* Ref.get(turns)).length, 1);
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
    assert.equal((yield* Ref.get(turns)).length, 1);
    assert.equal(recorded.status, hold ? "interrupted" : "completed");
    assert.equal(
      recorded.work?.documentSha256,
      hold ? undefined : companySha256Hex(syntheticDocument),
    );
    assert.equal(opened, 1);
  }).pipe(Effect.provideService(McpInvocationContext, scope), Effect.provide(layer));
});
it.live("fences before native Stop and reconciles after replacement", () =>
  exercise(true).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live(
  "reconstructs a lost acknowledgement from the original committed native run after restart",
  () => exercise(false, true).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("replays one native launch and creates one verified file", () =>
  exercise(false).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
