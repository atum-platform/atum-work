import { assert, it } from "@effect/vitest";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { ThreadId } from "@t3tools/contracts";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import { SecureRandom } from "effect/crypto/SecureRandom";
import * as Clock from "effect/Clock";
import * as Exit from "effect/Exit";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import * as Receipts from "../persistence/McpLaunchReceipts.ts";
import {
  companySha256Bytes,
  companySha256Hex,
  verifyCompanyEnvironmentSignature,
  normalizeCompanyEnvironmentKeyPem,
} from "./company/companyProtocol.ts";
import { makeCompanySigningKey } from "./company/companySigningKey.ts";
import { syntheticDocument, syntheticInput } from "./personalDocumentDriver.ts";
import {
  makePersonalDocumentTestGraph,
  withPersonalDocumentFixture,
} from "./personalDocumentHost.testkit.ts";
import {
  makePersonalDocumentHost,
  personalProbeBytes,
  personalLaunchFingerprint,
  type PersonalDocumentConnection,
} from "./personalDocumentHost.ts";
import { openPersonalDocumentRuntime } from "./personalDocumentRuntime.ts";
import vector from "./personalDocumentProbe.fixture.json" with { type: "json" };

const { challenge, connectionId, providerBindingSha256 } = vector;
const requestId = "33333333-3333-4333-8333-333333333333";
const workspaceId = "44444444-4444-4444-8444-444444444444";
const documentId = "55555555-5555-4555-8555-555555555555";
const owner = "owner",
  agent = "agent";
it("matches the pinned personal PEM proof and sealed-input fingerprint", () => {
  const probe = { challenge, connectionId };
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
  scenario: "stop" | "lost" | "complete" | "revoke" | "credits" | "wrong-output",
) {
  const hold = scenario === "stop";
  const interruptReceipt = scenario === "lost";
  const denied = scenario === "revoke" || scenario === "credits";

  const {
    layer,
    services,
    scope,
    base,
    model,
    expiresAt,
    readDocument,
    hasDocument,
    turnCount,
    adapter,
    started,
    controls,
    login,
    usage,
    runtime,
    replies,
  } = yield* makePersonalDocumentTestGraph({ owner, agent }, scenario);
  const probe = { challenge, connectionId: base.connectionId };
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
    stopped = false;
  const connection: PersonalDocumentConnection = {
    ...base,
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
          adapter: { ...adapter },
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
    controls.permitted = false;
    yield* host.probe(probe).pipe(Effect.flip);
    controls.permitted = true;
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
        "account/rateLimits/read",
        {
          ...usage,
          rateLimits: {
            ...usage.rateLimits,
            planType: "plus",
            primary: { ...usage.rateLimits.primary, windowDurationMins: 10080 },
            secondary: null,
          },
        },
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
      probe.connectionId,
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
      assert.equal(turnCount(), 0);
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
      assert.equal(turnCount(), 1);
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
    if (denied || scenario === "wrong-output") {
      assert.equal(terminal.run?.status, denied ? "failed" : "completed");
      assert.equal(turnCount(), denied ? 0 : 1);
      if (scenario === "credits") {
        assert.deepEqual(replies["account/rateLimits/read"], {
          ...usage,
          rateLimits: {
            ...usage.rateLimits,
            credits: { hasCredits: true, unlimited: false, balance: "1" },
          },
        });
      }
      replies["account/rateLimits/read"] = usage;
      const original = yield* host.launch(requestId);
      assert.equal(original.runId, run.runId);
      assert.isNull(original.work);
      yield* host.document(requestId).pipe(Effect.flip);
      assert.isFalse(claimed.has("document"));
      assert.isFalse(yield* hasDocument(documentId));
      if (denied) assert.equal(turnCount(), 0);
      return;
    }
    assert.equal(terminal.run?.status, "completed");
    const recovered = yield* host.launch(requestId);
    assert.equal(recovered.runId, run.runId);
    assert.equal(recovered.work?.documentSha256, companySha256Hex(syntheticDocument));
    assert.equal(turnCount(), 1);
    assert.equal(opened, 1);
    controls.connected = false;
    yield* host.document(requestId).pipe(Effect.flip);
    controls.connected = true;
    assert.equal((yield* host.document(requestId)).documentId, documentId);
    yield* host.document(requestId).pipe(Effect.flip);
    assert.equal(yield* readDocument(documentId), syntheticDocument);
    binding.inputDigest = "e".repeat(64);
    yield* host.launch(requestId).pipe(Effect.flip);
    assert.equal(opened, 1);
    binding.inputDigest = vector.inputDigest;
  }).pipe(Effect.provide(layer), Effect.provideService(McpInvocationContext, scope), Effect.scoped);
  if (denied || scenario === "wrong-output") return;
  // Even a still-valid adapter cannot restart this connection's outbox.
  const closed = yield* Effect.gen(function* () {
    const restarted = yield* openPersonalDocumentRuntime(
      scenario === "complete"
        ? connection
        : {
            ...connection,
            enabled: false,
            eligibility: Effect.die("recovery requested eligibility"),
          },
    );
    yield* restarted.probe(probe).pipe(Effect.flip);
    yield* restarted.launch(requestId).pipe(Effect.flip);
    yield* restarted.document(requestId).pipe(Effect.flip);
    const recorded = yield* restarted.reconcile(requestId);
    assert.equal(recorded.threadId, workspaceId);
    assert.equal((yield* restarted.reconcile(requestId)).runId, recorded.runId);
    assert.equal(turnCount(), 1);
    assert.equal(recorded.status, hold ? "interrupted" : "completed");
    assert.equal(
      recorded.work?.documentSha256,
      hold ? undefined : companySha256Hex(syntheticDocument),
    );
    assert.equal(opened, 1);
    return restarted;
  }).pipe(
    Effect.provide(services),
    Effect.provideService(McpInvocationContext, scope),
    Effect.scoped,
  );
  assert.equal(yield* closed.reconcile(requestId).pipe(Effect.flip), "personal_document_refused");
  assert.equal(yield* closed.stop(requestId).pipe(Effect.flip), "personal_document_refused");
});
it.live("refuses a disabled, disconnected or mismatched connection before opening the graph", () =>
  Effect.gen(function* () {
    const { base, scope, services, turnCount } = yield* makePersonalDocumentTestGraph(
      { owner, agent },
      "fixture",
    );
    const unexpected = () => Effect.die("unexpected authority call");
    const connection = {
      ...base,
      resolve: unexpected,
      original: unexpected,
      claim: unexpected,
      fenceStop: unexpected,
      unseal: unexpected,
    };
    for (const override of [
      { enabled: false, eligibility: Effect.die("disabled provider") },
      { authenticate: Effect.succeed(null), eligibility: Effect.die("disconnected provider") },
      { connectionId: requestId },
    ]) {
      const result = yield* openPersonalDocumentRuntime({ ...connection, ...override }).pipe(
        Effect.provide(services),
        Effect.provideService(McpInvocationContext, scope),
        Effect.scoped,
        Effect.flip,
      );
      assert.equal(result, "personal_document_refused");
    }
    assert.equal(turnCount(), 0);
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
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
it.live("never dispatches or replays a Pro turn if credits appear after thread creation", () =>
  exercise("credits").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("withholds a response differing only by a missing final newline", () =>
  exercise("wrong-output").pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);
it.live("admits Pro on a single weekly window and refuses any other missing window", () =>
  Effect.gen(function* () {
    const { layer, scope, base, usage, replies } = yield* makePersonalDocumentTestGraph(
      { owner, agent },
      "pro",
    );
    const unexpected = () => Effect.die("unexpected authority call");
    const { primary } = usage.rateLimits;
    yield* Effect.gen(function* () {
      const host = yield* makePersonalDocumentHost({
        ...base,
        resolve: unexpected,
        original: unexpected,
        claim: unexpected,
        fenceStop: unexpected,
        unseal: unexpected,
      });
      const probe = { challenge, connectionId: base.connectionId };
      for (const change of [
        { primary: null },
        { primary: { usedPercent: primary.usedPercent, resetsAt: primary.resetsAt } },
        { primary: { ...primary, windowDurationMins: 300 } },
        { primary: { ...primary, usedPercent: 100 } },
        { credits: { hasCredits: true, unlimited: false, balance: "1" } },
        { credits: null },
        { planType: "plus" },
      ]) {
        replies["account/rateLimits/read"] = {
          ...usage,
          rateLimits: { ...usage.rateLimits, ...change },
        };
        yield* host.probe(probe).pipe(Effect.flip);
      }
      replies["account/rateLimits/read"] = { ...usage, ordinaryUsageAllowed: false };
      yield* host.probe(probe).pipe(Effect.flip);
      replies["account/rateLimits/read"] = usage;
      assert.equal((yield* host.probe(probe)).host.environmentId, scope.environmentId);
    }).pipe(
      Effect.provide(layer),
      Effect.provideService(McpInvocationContext, scope),
      Effect.scoped,
    );
  }).pipe(Effect.provide(NodeServices.layer), Effect.scoped),
);

it.live("accepts late binding and a fresh probe during each claim in one disposable graph", () =>
  Effect.gen(function* () {
    const random = yield* SecureRandom.pipe(Effect.provide(NodeCrypto.layer));
    const id = yield* random.uuidV4();
    const workspace = yield* random.uuidV4();
    const file = yield* random.uuidV4();
    const expiresAt = (yield* Clock.currentTimeMillis) + 60000;
    const signal = yield* Effect.abortSignal;
    const principals = { owner: "fixture-owner", agent: "fixture-agent" };
    const sealed = Buffer.from("separate synthetic intake");
    const inputDigest = companySha256Hex(sealed);
    const phases: string[] = [];
    const challenges = yield* Effect.forEach([0, 1, 2], () =>
      random.randomBytes(32).pipe(Effect.map((bytes) => Buffer.from(bytes).toString("hex"))),
    );
    let binding: Effect.Success<ReturnType<PersonalDocumentConnection["resolve"]>> = null;
    let reenter: () => Promise<void>;
    const resolve = async (id: string) => (binding?.requestId === id ? binding : null);
    const after = yield* Effect.promise(() =>
      withPersonalDocumentFixture(
        {
          ...principals,
          resolve,
          original: resolve,
          fenceStop: resolve,
          unseal: async () => ({ sealed, body: Buffer.from(syntheticInput) }),
          claim: async (check) => {
            await reenter();
            assert.equal(check.inputDigest, inputDigest);
            phases.push(check.phase);
            return "admit";
          },
        },
        async (work) => {
          const fresh = async () => {
            const request = {
              connectionId: work.connectionId,
              challenge: challenges.shift()!,
            };
            const { host, signature } = await work.probe(request, signal);
            assert.equal(host.environmentId, work.environmentId);
            assert.equal(host.environmentKeySha256, companySha256Hex(work.environmentKeyPem));
            assert.isTrue(
              verifyCompanyEnvironmentSignature(
                work.environmentKeyPem,
                companySha256Bytes(personalProbeBytes(host, request)),
                signature,
              ),
            );
            return host;
          };
          const host = await fresh();
          reenter = async () => {
            assert.deepEqual(await fresh(), host);
          };
          binding = {
            ...principals,
            requestId: id,
            workspaceId: workspace,
            documentId: file,
            model: work.model,
            expiresAt,
            inputDigest,
            fingerprint: personalLaunchFingerprint(
              host,
              work.connectionId,
              work.providerBindingSha256,
              inputDigest,
            ),
          };
          const launch = await work.launch(id);
          assert.equal(launch.threadId, workspace);
          const terminal = await work.waitForTerminal(id);
          assert.equal(terminal.status, "completed");
          assert.equal(terminal.work?.runId, launch.runId);
          assert.deepEqual(await work.lookup(id), terminal);
          const written = await work.document(id);
          assert.equal(written.documentId, binding.documentId);
          assert.equal(await work.readDocument(written.documentId), syntheticDocument);
          assert.deepEqual(phases, ["launch", "document"]);
          assert.isEmpty(challenges);
          assert.equal(work.turnCount(), 1);
          return work.current;
        },
      ),
    );
    assert.isFalse(after());
  }),
);
