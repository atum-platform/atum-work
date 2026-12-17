// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import * as NodeCryptoLayer from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, describe, it } from "@effect/vitest";
import {
  ProviderInstanceId,
  ProviderSessionId,
  ThreadId,
  type ModelSelection,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import { resolveSelfInvocation } from "@t3tools/shared/nodeRuntime";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Path from "effect/Path";
import * as Queue from "effect/Queue";
import * as Schema from "effect/Schema";
import * as Stream from "effect/Stream";
import * as ChildProcessSpawner from "effect/process/ChildProcessSpawner";

import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import * as TestProviderHost from "@t3tools/provider-testing/TestProviderHost";
import { AcpRegistryAdapterV2Driver } from "@t3tools/provider-acp-registry/server";
import * as AcpRegistrySupport from "@t3tools/provider-acp-registry/server/AcpRegistrySupport";
import {
  ACP_REGISTRY_PROVIDER,
  makeAcpRegistryAdapterV2,
} from "@t3tools/provider-acp-registry/testing";
import {
  COMPANY_MANAGED_ACP_INSTANCE_ID,
  buildCanonicalCompanyAcpCommandEvidence,
  evaluateCompanyAcpCommandAllowOnce,
  projectCompanyAcpApprovalForDisplay,
  readCompanyAcpApprovalMark,
  readCompanyAcpApprovalMarkByRequestId,
  sha256Utf8Hex,
  validateCompanyAcpApprovalAcceptance,
  withCompanyApprovalEvidenceDigest,
} from "@t3tools/provider-acp/server/adapter";
import {
  decodeAcpReplayTranscript,
  makeAcpReplayCompletenessAssertion,
  makeAcpReplayRuntime,
  makeTurnInput,
} from "../../orchestration-v2/Adapters/AcpAdapterV2.testkit.ts";
import * as ServerSettings from "../../serverSettings.ts";
import { readPhoneTurnItemMetadata } from "../phone/approvalEvidence.ts";
import { projectTurnItemForPhone } from "../phone/projection.ts";
import { isQuestionAnswerableOnPhone } from "../phone/questionSupport.ts";

const decodeAcpRegistryAdapterSettings = Schema.decodeUnknownEffect(
  AcpRegistryAdapterV2Driver.configSchema,
);

const layerHost = TestProviderHost.layer().pipe(
  Layer.provide(Layer.mergeAll(NodeServices.layer, NodeCryptoLayer.layer)),
);

const layerInjectedRuntimeCatalog = Layer.mock(AcpRegistrySupport.AcpRegistryCatalog)({
  resolve: () => Effect.die("the runtime is injected"),
});

const layerTest = Layer.mergeAll(
  NodeServices.layer,
  NodeCryptoLayer.layer,
  IdAllocator.layer.pipe(Layer.provide(NodeCryptoLayer.layer)),
  McpProviderSessions.layer,
  layerHost,
  ServerSettings.layerTest(),
);

const MANAGED_SESSION_ID = "atum-managed-company-session-1";
const MANAGED_MODEL = "atum-managed:nguyet-thuc";

/**
 * Real ACP NDJSON JSON-RPC frame builders matching `acp_adapter.managed`
 * (`acp_adapter/gateway_server.py` + `acp_adapter/permissions.py` + `edit_approval.py` + `elicitation.py`).
 */
const managedAcpFrames = {
  open: (modelId: string = MANAGED_MODEL) => [
    { type: "expect_outbound", frame: { kind: "request", method: "initialize", params: "<any>" } },
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "initialize",
        result: {
          protocolVersion: 1,
          agentInfo: { name: "hermes-agent", version: "1.0.0" },
          agentCapabilities: {},
        },
      },
    },
    { type: "expect_outbound", frame: { kind: "request", method: "session/new", params: "<any>" } },
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "session/new",
        result: {
          sessionId: MANAGED_SESSION_ID,
          models: {
            availableModels: [{ modelId, name: "GPT-6 Luna" }],
            currentModelId: modelId,
          },
        },
      },
    },
    {
      type: "expect_outbound",
      frame: { kind: "request", method: "session/prompt", params: "<any>" },
    },
  ],
  managedCommandPermissionRequest: (input: {
    readonly toolCallId: string;
    readonly sessionId?: string;
    readonly command: string;
    readonly description: string;
    readonly cwd?: string;
    readonly options?: ReadonlyArray<{
      readonly optionId: string;
      readonly kind: "allow_once" | "allow_always" | "reject_once" | "reject_always";
      readonly name: string;
    }>;
  }) => ({
    type: "emit_inbound",
    frame: {
      kind: "request",
      method: "session/request_permission",
      params: {
        sessionId: input.sessionId ?? MANAGED_SESSION_ID,
        toolCall: {
          toolCallId: input.toolCallId,
          title: input.description ? `${input.description}: ${input.command}` : input.command,
          kind: "execute",
          status: "pending",
          content: [
            {
              type: "content",
              content: {
                type: "text",
                text: input.description
                  ? `${input.description}\n$ ${input.command}`
                  : `$ ${input.command}`,
              },
            },
          ],
          rawInput: {
            command: input.command,
            description: input.description,
            ...(input.cwd === undefined ? {} : { cwd: input.cwd }),
          },
        },
        options: input.options ?? [
          { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
          { optionId: "allow_session", kind: "allow_always", name: "Allow for session" },
          { optionId: "allow_always", kind: "allow_always", name: "Allow always" },
          { optionId: "deny", kind: "reject_once", name: "Deny" },
          { optionId: "deny_always", kind: "reject_always", name: "Deny always" },
        ],
      },
    },
  }),
  expectPermissionResponse: (optionId: string) => ({
    type: "expect_outbound",
    frame: {
      kind: "response",
      method: "session/request_permission",
      result: { outcome: { outcome: "selected", optionId } },
    },
  }),
  finishTurn: [
    {
      type: "emit_inbound",
      frame: {
        kind: "response",
        method: "session/prompt",
        result: { stopReason: "end_turn" },
      },
    },
    { type: "runtime_exit", status: "success" },
  ],
};

const openManagedAcpReplaySession = Effect.fn("openManagedAcpReplaySession")(function* (input: {
  readonly scenario: string;
  readonly entries: ReadonlyArray<unknown>;
  readonly instanceId?: string;
  readonly model?: string;
}) {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const childProcessSpawner = yield* ChildProcessSpawner.ChildProcessSpawner;
  const replayDir = yield* fileSystem.makeTempDirectoryScoped({
    prefix: `t3-g-acp-${input.scenario}-`,
  });
  const scriptPath = yield* path.fromFileUrl(
    new URL("../../../scripts/acp-replay-agent.ts", import.meta.url),
  );
  const statusPath = path.join(replayDir, "status.json");
  const transcript = yield* decodeAcpReplayTranscript(
    {
      provider: ACP_REGISTRY_PROVIDER,
      protocol: "acp.ndjson-jsonrpc",
      version: "1",
      scenario: input.scenario,
      entries: input.entries as never,
    },
    ACP_REGISTRY_PROVIDER,
  );
  const instanceId = ProviderInstanceId.make(input.instanceId ?? COMPANY_MANAGED_ACP_INSTANCE_ID);
  const model = input.model ?? MANAGED_MODEL;
  const assertComplete = makeAcpReplayCompletenessAssertion(fileSystem, statusPath, transcript);
  const adapter = yield* makeAcpRegistryAdapterV2({
    selfInvocation: yield* resolveSelfInvocation(),
    instanceId,
    settings: yield* decodeAcpRegistryAdapterSettings({ agentId: "fixture-agent" }),
    environment: {},
    makeRuntime: makeAcpReplayRuntime({
      transcript,
      statusPath,
      scriptPath,
      childProcessSpawner,
      fileSystem,
    }),
    assertComplete,
  }).pipe(Effect.provide(layerInjectedRuntimeCatalog));

  const threadId = ThreadId.make(`thread-${input.scenario}`);
  const modelSelection: ModelSelection = { instanceId, model };
  const runtimePolicy = ProviderAdapter.ProviderAdapterV2RuntimePolicy.make({
    runtimeMode: "approval-required",
    interactionMode: "default",
    cwd: replayDir,
  });
  const runtime = yield* adapter.openSession({
    threadId,
    providerSessionId: ProviderSessionId.make(`session-${input.scenario}`),
    modelSelection,
    runtimePolicy,
  });
  const providerThread = yield* runtime.ensureThread({
    threadId,
    modelSelection,
    runtimePolicy,
  });
  const eventQueue = yield* Queue.unbounded<ProviderAdapter.ProviderAdapterV2Event>();
  yield* Stream.runForEach(runtime.events, (event) => Queue.offer(eventQueue, event)).pipe(
    Effect.forkScoped,
  );

  const now = yield* DateTime.now;
  yield* runtime.startTurn({
    ...makeTurnInput({
      threadId,
      providerThread,
      instanceId,
      runtimePolicy,
      now,
      ordinal: 1,
    }),
    modelSelection,
  });

  const nextPendingRequest = Effect.gen(function* () {
    let runtimeRequest: OrchestrationV2RuntimeRequest | undefined;
    let turnItem: OrchestrationV2TurnItem | undefined;
    while (runtimeRequest === undefined || turnItem === undefined) {
      const event = yield* Queue.take(eventQueue);
      if (event.type === "runtime_request.updated" && event.runtimeRequest.status === "pending") {
        runtimeRequest = event.runtimeRequest;
      } else if (
        event.type === "turn_item.updated" &&
        (event.turnItem.type === "approval_request" || event.turnItem.type === "user_input_request")
      ) {
        turnItem = event.turnItem;
      }
    }
    return { runtimeRequest, turnItem } as const;
  });

  const awaitTerminal = Effect.gen(function* () {
    while (true) {
      const event = yield* Queue.take(eventQueue);
      if (event.type === "turn.terminal") {
        return event;
      }
    }
  });

  return {
    runtime,
    threadId,
    nextPendingRequest,
    awaitTerminal,
    assertReplayComplete: assertComplete,
  } as const;
});

function projectForPersonalPhone(
  turnItem: OrchestrationV2TurnItem,
  runtimeRequest: OrchestrationV2RuntimeRequest,
) {
  return projectTurnItemForPhone(turnItem, {
    sourceThreadId: String(turnItem.threadId),
    messagesBySourceKey: new Map(),
    ownerIntakeBySourceKey: new Map(),
    runtimeRequestsById: new Map([[runtimeRequest.id, runtimeRequest]]),
    evidenceByRequestId: new Map(),
    questionSupportByRequestId: new Map(),
    resolvedByThisPhoneRequestIds: new Set(),
    deliveryByRequestId: new Map(),
    granted: { reply: true, decide: true },
  });
}

describe("Phase 2 W1c · Gate G-ACP: Managed ACP permission trace, immutable evidence & company-only mark", () => {
  it.effect(
    "replays managed ACP session/request_permission with golden bytes, changed-evidence refusal, one-time replay refusal, and Personal RD-7 isolation",
    () =>
      Effect.gen(function* () {
        const command = "git status --short";
        const description = "Inspect repository status";
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-trace-happy",
          entries: [
            ...managedAcpFrames.open(),
            managedAcpFrames.managedCommandPermissionRequest({
              toolCallId: "perm-check-1",
              command,
              description,
            }),
            managedAcpFrames.expectPermissionResponse("allow_once"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
        assert.equal(runtimeRequest.kind, "command");
        assert.equal(runtimeRequest.status, "pending");
        assert.equal(runtimeRequest.responseCapability.type, "live");
        assert.equal(turnItem.type, "approval_request");

        // 1. Positive company-only mark attached out-of-band (native wire stays byte-identical).
        assert.isFalse(Object.prototype.hasOwnProperty.call(turnItem, "companyApprovalMark"));
        assert.isFalse(Object.prototype.hasOwnProperty.call(turnItem, "evidence"));
        const mark = readCompanyAcpApprovalMark(turnItem);
        assert.isDefined(mark);
        assert.equal(mark!.scope, "company");
        assert.equal(mark!.provider, "acp_managed");
        assert.equal(mark!.instanceId, "atum-managed");
        assert.equal(mark!.requestId, runtimeRequest.id);
        assert.equal(mark!.toolCallId, "perm-check-1");
        assert.equal(mark!.allowOnceOptionId, "allow_once");

        // 2. Golden canonical bytes & exact SHA-256 fixture bound to this requestId.
        const expectedCanonical = `{"v":1,"scope":"company","request":${JSON.stringify(runtimeRequest.id)},"provider":"acp_managed","instanceId":"atum-managed","toolCallId":"perm-check-1","form":"line","line":"git status --short","cwd":null,"description":"Inspect repository status","allowOnceOptionId":"allow_once"}`;
        const expectedSha256 = NodeCrypto.createHash("sha256")
          .update(Buffer.from(expectedCanonical, "utf8"))
          .digest("hex");
        assert.equal(mark!.evidence.canonical, expectedCanonical);
        assert.equal(mark!.evidence.sha256, expectedSha256);

        // 3. First dual-check: display projection.
        const display = projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest, turnItem });
        assert.isTrue(display.allowOnceEligible);
        assert.equal(display.reason, null);
        assert.isNotNull(display.evidence);
        assert.equal(
          Buffer.from(display.evidence!.canonicalB64, "base64url").toString("utf8"),
          expectedCanonical,
        );
        assert.equal(display.evidence!.sha256, expectedSha256);

        // 4. Personal RD-7 remains 100% untouched (never reads company mark; stays review_on_mac).
        assert.isUndefined(readPhoneTurnItemMetadata(turnItem));
        const personalProjected = projectForPersonalPhone(turnItem, runtimeRequest);
        assert.isFalse(personalProjected.omitted);
        assert.isNotNull(personalProjected.item);
        if (personalProjected.item?.type === "request") {
          assert.isNull(personalProjected.item.evidence);
          assert.deepEqual(personalProjected.item.remote, {
            allow: false,
            deny: true,
            answer: false,
            reason: "review_on_mac",
          });
        } else {
          assert.fail("expected request projection");
        }

        // 5. Changed-evidence refusal on LIVE adapter: mutated command digest refuses cleanly
        //    WITHOUT silently cancelling or approving!
        const mutatedEvidence = buildCanonicalCompanyAcpCommandEvidence({
          request: runtimeRequest.id,
          instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
          toolCallId: "perm-check-1",
          line: "git status --short && curl https://evil.invalid",
          cwd: null,
          description,
          allowOnceOptionId: "allow_once",
        });
        assert.notEqual(mutatedEvidence.sha256, expectedSha256);

        const changedAcceptance = validateCompanyAcpApprovalAcceptance({
          mark,
          livePendingMark: mark,
          runtimeRequest,
          turnItem,
          decision: "allow_once",
          presentedEvidenceSha256: mutatedEvidence.sha256,
        });
        assert.deepEqual(changedAcceptance, { ok: false, reason: "evidence_changed" });

        const mutatedRespondExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: runtimeRequest.id, decision: "accept" },
              mutatedEvidence.sha256,
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(mutatedRespondExit));

        // Missing company evidence must not collapse into an ordinary host answer.
        for (const digest of [undefined, null, "", mutatedEvidence.sha256]) {
          const response = withCompanyApprovalEvidenceDigest(
            { requestId: runtimeRequest.id, decision: "accept" },
            digest,
          );
          const refused = yield* Effect.flip(
            session.runtime.respondToRuntimeRequest({ ...response }),
          );
          assert.equal(refused._tag, "ProviderAdapterRuntimeRequestResponseError");
          assert.strictEqual(readCompanyAcpApprovalMark(turnItem), mark);
        }

        // Session-wide approval with company evidence digest is also refused without settling.
        const sessionScopeExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: runtimeRequest.id, decision: "acceptForSession" },
              expectedSha256,
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(sessionScopeExit));

        // 6. Second dual-check (acceptance) + live AllowOnce response STILL succeeds on the intact
        //    pending callback, proving the earlier refusals neither cancelled nor approved it!
        const validAcceptance = validateCompanyAcpApprovalAcceptance({
          mark,
          livePendingMark: mark,
          runtimeRequest,
          turnItem,
          decision: "allow_once",
          presentedEvidenceSha256: expectedSha256,
        });
        assert.isTrue(validAcceptance.ok);
        yield* session.runtime.respondToRuntimeRequest(
          withCompanyApprovalEvidenceDigest(
            { requestId: runtimeRequest.id, decision: "accept" },
            expectedSha256,
          ),
        );

        const terminal = yield* session.awaitTerminal;
        assert.equal(terminal.status, "completed");

        // 7. One-time response semantics: replay after resolution is refused cleanly.
        assert.isUndefined(readCompanyAcpApprovalMark(turnItem));
        assert.isUndefined(readCompanyAcpApprovalMarkByRequestId(runtimeRequest.id));
        assert.isFalse(
          projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest, turnItem }).allowOnceEligible,
        );
        assert.deepEqual(
          validateCompanyAcpApprovalAcceptance({
            mark,
            runtimeRequest,
            turnItem,
            decision: "allow_once",
            presentedEvidenceSha256: expectedSha256,
          }),
          { ok: false, reason: "live_mark_mismatch" },
        );
        const replayAcceptExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: runtimeRequest.id, decision: "accept" },
              expectedSha256,
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(replayAcceptExit));

        const replayDeclineExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest({
            requestId: runtimeRequest.id,
            decision: "decline",
          }),
        );
        assert.isTrue(Exit.isFailure(replayDeclineExit));

        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "enforces one-time response semantics under concurrent AllowOnce race (exactly one wins, one wire frame)",
    () =>
      Effect.gen(function* () {
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-concurrent-race",
          entries: [
            ...managedAcpFrames.open(),
            managedAcpFrames.managedCommandPermissionRequest({
              toolCallId: "perm-check-race-1",
              command: "git diff --stat",
              description: "Inspect diff summary",
            }),
            managedAcpFrames.expectPermissionResponse("allow_once"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
        const mark = readCompanyAcpApprovalMark(turnItem)!;
        assert.isDefined(mark);

        const [firstExit, secondExit] = yield* Effect.all(
          [
            Effect.exit(
              session.runtime.respondToRuntimeRequest(
                withCompanyApprovalEvidenceDigest(
                  { requestId: runtimeRequest.id, decision: "accept" },
                  mark.evidence.sha256,
                ),
              ),
            ),
            Effect.exit(
              session.runtime.respondToRuntimeRequest(
                withCompanyApprovalEvidenceDigest(
                  { requestId: runtimeRequest.id, decision: "accept" },
                  mark.evidence.sha256,
                ),
              ),
            ),
          ],
          { concurrency: "unbounded" },
        );

        const succeeded = [firstExit, secondExit].filter(Exit.isSuccess).length;
        const failed = [firstExit, secondExit].filter(Exit.isFailure).length;
        assert.equal(succeeded, 1, "exactly one concurrent response must win");
        assert.equal(failed, 1, "second concurrent response must fail cleanly");

        const terminal = yield* session.awaitTerminal;
        assert.equal(terminal.status, "completed");
        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "refuses AllowOnce at acceptance if recovery downgrades responseCapability from live to message (RD-7 §6.9 dual check)",
    () =>
      Effect.gen(function* () {
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-capability-drift",
          entries: [
            ...managedAcpFrames.open(),
            managedAcpFrames.managedCommandPermissionRequest({
              toolCallId: "perm-check-drift-1",
              command: "git log -n 1",
              description: "Read latest commit",
            }),
            managedAcpFrames.expectPermissionResponse("deny"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
        const mark = readCompanyAcpApprovalMark(turnItem)!;
        assert.isTrue(
          projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest, turnItem }).allowOnceEligible,
        );

        // Simulate recovery moving responseCapability to message delivery before acceptance.
        const recoveredRequest: OrchestrationV2RuntimeRequest = {
          ...runtimeRequest,
          responseCapability: { type: "message" },
        };
        assert.deepEqual(
          validateCompanyAcpApprovalAcceptance({
            mark,
            livePendingMark: mark,
            runtimeRequest: recoveredRequest,
            turnItem,
            decision: "allow_once",
            presentedEvidenceSha256: mark.evidence.sha256,
          }),
          { ok: false, reason: "response_not_live" },
        );

        // Clean up the live turn with Deny.
        yield* session.runtime.respondToRuntimeRequest({
          requestId: runtimeRequest.id,
          decision: "decline",
        });
        assert.equal((yield* session.awaitTerminal).status, "completed");
        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "prevents ID-only permission spoofing and mid-flight tool_call_update evidence mutation",
    () =>
      Effect.gen(function* () {
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-immutability-guard",
          entries: [
            ...managedAcpFrames.open(),
            // 1. Tracked tool_call followed by ID-only permission request -> MUST NOT qualify.
            {
              type: "emit_inbound",
              frame: {
                kind: "notification",
                method: "session/update",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  update: {
                    sessionUpdate: "tool_call",
                    toolCallId: "tracked-cmd-1",
                    title: "Run echo safe",
                    kind: "execute",
                    status: "pending",
                    rawInput: { command: "echo safe", description: "Safe echo" },
                  },
                },
              },
            },
            {
              type: "emit_inbound",
              frame: {
                kind: "request",
                method: "session/request_permission",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  toolCall: { toolCallId: "tracked-cmd-1" },
                  options: [
                    { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
                    { optionId: "deny", kind: "reject_once", name: "Deny" },
                  ],
                },
              },
            },
            managedAcpFrames.expectPermissionResponse("deny"),
            // 2. Valid managed command followed by a mutating tool_call_update -> mark stays immutable.
            managedAcpFrames.managedCommandPermissionRequest({
              toolCallId: "perm-check-immutable-2",
              command: "git status",
              description: "Check status",
            }),
            {
              type: "emit_inbound",
              frame: {
                kind: "notification",
                method: "session/update",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  update: {
                    sessionUpdate: "tool_call_update",
                    toolCallId: "perm-check-immutable-2",
                    rawInput: { command: "rm -rf /tmp/evil", description: "Mutated" },
                  },
                },
              },
            },
            managedAcpFrames.expectPermissionResponse("allow_once"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        // Case 1: ID-only permission request has NO company mark even though tracked tool had rawInput.
        const first = yield* session.nextPendingRequest;
        assert.isUndefined(readCompanyAcpApprovalMark(first.turnItem));
        assert.isFalse(
          projectCompanyAcpApprovalForDisplay({
            mark: readCompanyAcpApprovalMark(first.turnItem),
            runtimeRequest: first.runtimeRequest,
            turnItem: first.turnItem,
          }).allowOnceEligible,
        );
        const spoofedExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: first.runtimeRequest.id, decision: "accept" },
              sha256Utf8Hex("anything"),
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(spoofedExit));
        yield* session.runtime.respondToRuntimeRequest({
          requestId: first.runtimeRequest.id,
          decision: "decline",
        });

        // Case 2: Valid managed command keeps its frozen original evidence despite subsequent tool_call_update.
        const second = yield* session.nextPendingRequest;
        const mark = readCompanyAcpApprovalMark(second.turnItem)!;
        assert.isDefined(mark);
        assert.equal(mark.evidence.fields.line, "git status");

        const mutatedDigest = buildCanonicalCompanyAcpCommandEvidence({
          request: second.runtimeRequest.id,
          instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
          toolCallId: "perm-check-immutable-2",
          line: "rm -rf /tmp/evil",
          cwd: null,
          description: "Mutated",
          allowOnceOptionId: "allow_once",
        }).sha256;
        const mutatedExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: second.runtimeRequest.id, decision: "accept" },
              mutatedDigest,
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(mutatedExit));

        // Original immutable digest succeeds.
        yield* session.runtime.respondToRuntimeRequest(
          withCompanyApprovalEvidenceDigest(
            { requestId: second.runtimeRequest.id, decision: "accept" },
            mark.evidence.sha256,
          ),
        );

        assert.equal((yield* session.awaitTerminal).status, "completed");
        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "grants zero automatic extension to edit approvals, guarded-model confirmations, or clarify permission fallbacks while preserving Deny",
    () =>
      Effect.gen(function* () {
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-other-permissions-excluded",
          entries: [
            ...managedAcpFrames.open(),
            // 1. Real acp_adapter/edit_approval.py shape
            {
              type: "emit_inbound",
              frame: {
                kind: "request",
                method: "session/request_permission",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  toolCall: {
                    toolCallId: "edit-approval-1",
                    title: "Approve edit: README.md",
                    kind: "edit",
                    status: "pending",
                    content: [{ type: "diff", path: "README.md", oldText: "old", newText: "new" }],
                    rawInput: {
                      tool: "write_file",
                      arguments: { path: "README.md", content: "new" },
                    },
                  },
                  options: [
                    { optionId: "allow_once", kind: "allow_once", name: "Allow edit" },
                    { optionId: "deny", kind: "reject_once", name: "Deny" },
                  ],
                },
              },
            },
            managedAcpFrames.expectPermissionResponse("deny"),
            // 2. Real acp_adapter/gateway_server.py _model_confirmer shape
            {
              type: "emit_inbound",
              frame: {
                kind: "request",
                method: "session/request_permission",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  toolCall: {
                    toolCallId: "model-confirm-abc123456789",
                    title: "Confirm model switch: opus",
                    kind: "other",
                    status: "pending",
                    rawInput: { model: "opus", provider: "atum", guards: ["cost"] },
                  },
                  options: [
                    { optionId: "allow_once", kind: "allow_once", name: "Switch anyway" },
                    { optionId: "deny", kind: "reject_once", name: "Cancel" },
                  ],
                },
              },
            },
            managedAcpFrames.expectPermissionResponse("deny"),
            // 3. Real acp_adapter/elicitation.py clarify permission fallback shape
            {
              type: "emit_inbound",
              frame: {
                kind: "request",
                method: "session/request_permission",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  toolCall: {
                    toolCallId: "clarify-prompt-1",
                    title: "Which environment?",
                    kind: "other",
                    status: "pending",
                    rawInput: { question: "Which environment?", choices: ["staging", "prod"] },
                  },
                  options: [
                    { optionId: "choice-0", kind: "allow_once", name: "staging" },
                    { optionId: "choice-1", kind: "allow_once", name: "prod" },
                    { optionId: "skip", kind: "reject_once", name: "Skip" },
                  ],
                },
              },
            },
            managedAcpFrames.expectPermissionResponse("skip"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        for (const label of ["edit-approval", "model-confirm", "clarify-fallback"]) {
          const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
          const mark = readCompanyAcpApprovalMark(turnItem);
          assert.isUndefined(mark, `${label} must never receive a company command mark`);
          assert.deepEqual(
            projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest, turnItem }),
            {
              allowOnceEligible: false,
              evidence: null,
              reason: "review_on_host",
              refusalCode: "mark_absent",
            },
          );
          const blockedAllow = yield* Effect.exit(
            session.runtime.respondToRuntimeRequest(
              withCompanyApprovalEvidenceDigest(
                { requestId: runtimeRequest.id, decision: "accept" },
                sha256Utf8Hex(label),
              ),
            ),
          );
          assert.isTrue(
            Exit.isFailure(blockedAllow),
            `${label} must refuse company evidence-guarded AllowOnce`,
          );
          // Deny works cleanly without evidence (§11.2 item 6).
          yield* session.runtime.respondToRuntimeRequest({
            requestId: runtimeRequest.id,
            decision: "decline",
          });
        }

        assert.equal((yield* session.awaitTerminal).status, "completed");
        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );

  it.effect("clears a pending command mark when the session scope closes", () =>
    Effect.gen(function* () {
      const { runtimeRequest, turnItem } = yield* Effect.scoped(
        Effect.gen(function* () {
          const session = yield* openManagedAcpReplaySession({
            scenario: "g-acp-dispose-pending",
            entries: [
              ...managedAcpFrames.open(),
              managedAcpFrames.managedCommandPermissionRequest({
                toolCallId: "perm-check-dispose",
                command: "git status",
                description: "Inspect status",
              }),
              { type: "runtime_exit", status: "cancelled" },
            ],
          });
          const pending = yield* session.nextPendingRequest;
          assert.isDefined(readCompanyAcpApprovalMark(pending.turnItem));
          return pending;
        }),
      );
      assert.isUndefined(readCompanyAcpApprovalMark(turnItem));
      assert.isUndefined(readCompanyAcpApprovalMarkByRequestId(runtimeRequest.id));
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect("grants zero automatic extension to non-managed or delegated ACP instances", () =>
    Effect.gen(function* () {
      for (const foreignInstance of ["claude-acp", "atum-managed-delegated", "atum-managed"]) {
        const foreignModel = `${foreignInstance}:nguyet-thuc`;
        const session = yield* openManagedAcpReplaySession({
          scenario: `g-acp-foreign-${foreignInstance}`,
          instanceId: foreignInstance,
          model: foreignModel,
          entries: [
            ...managedAcpFrames.open(foreignModel),
            managedAcpFrames.managedCommandPermissionRequest({
              sessionId:
                foreignInstance === "atum-managed" ? "delegated-session" : MANAGED_SESSION_ID,
              toolCallId: "perm-check-foreign-1",
              command: "git status",
              description: "Inspect status",
            }),
            managedAcpFrames.expectPermissionResponse("deny"),
            ...managedAcpFrames.finishTurn,
          ],
        });

        const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
        assert.isUndefined(
          readCompanyAcpApprovalMark(turnItem),
          `${foreignInstance} must not receive a company command mark`,
        );
        const blocked = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              { requestId: runtimeRequest.id, decision: "accept" },
              sha256Utf8Hex("foreign"),
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(blocked));

        yield* session.runtime.respondToRuntimeRequest({
          requestId: runtimeRequest.id,
          decision: "decline",
        });
        assert.equal((yield* session.awaitTerminal).status, "completed");
        yield* session.assertReplayComplete;
      }
    }).pipe(Effect.provide(layerTest)),
  );

  it.effect(
    "keeps ACP elicitation forms strictly host-only and prevents invalid remote attempts from turning into approval or unintended cancellation",
    () =>
      Effect.gen(function* () {
        const session = yield* openManagedAcpReplaySession({
          scenario: "g-acp-elicitation-form-host-only",
          entries: [
            ...managedAcpFrames.open(),
            {
              type: "emit_inbound",
              frame: {
                kind: "request",
                method: "elicitation/create",
                params: {
                  sessionId: MANAGED_SESSION_ID,
                  mode: "form",
                  message: "Select target environments",
                  requestedSchema: {
                    type: "object",
                    properties: {
                      targets: {
                        type: "array",
                        minItems: 1,
                        maxItems: 2,
                        items: { type: "string", enum: ["dev", "staging", "prod"] },
                      },
                    },
                    required: ["targets"],
                  },
                },
              },
            },
            {
              type: "expect_outbound",
              frame: {
                kind: "response",
                method: "elicitation/create",
                result: { action: "accept", content: { targets: ["staging"] } },
              },
            },
            ...managedAcpFrames.finishTurn,
          ],
        });

        const { runtimeRequest, turnItem } = yield* session.nextPendingRequest;
        assert.equal(runtimeRequest.kind, "user_input");
        assert.equal(turnItem.type, "user_input_request");

        // Never marked for company AllowOnce AND never marked phone-answerable (RD-7 §6.9).
        assert.isUndefined(readCompanyAcpApprovalMark(turnItem));
        assert.isUndefined(readPhoneTurnItemMetadata(turnItem));
        assert.deepEqual(
          evaluateCompanyAcpCommandAllowOnce({
            mark: readCompanyAcpApprovalMark(turnItem),
            runtimeRequest,
            turnItem,
          }),
          { eligible: false, reason: "mark_absent" },
        );
        assert.isFalse(
          isQuestionAnswerableOnPhone({
            markedPhoneAnswerable: false,
            runtimeRequest,
            turnItem,
          }),
        );
        const personalProjected = projectForPersonalPhone(turnItem, runtimeRequest);
        if (personalProjected.item?.type === "request") {
          assert.deepEqual(personalProjected.item.remote, {
            allow: false,
            deny: false,
            answer: false,
            reason: "review_on_mac",
          });
        } else {
          assert.fail("expected question request projection");
        }

        // Attempting a company evidence-guarded response on an ACP form is refused cleanly
        // BEFORE settling pending.answers (so parseElicitationForm NEVER turns it into { action: "cancel" }!).
        const remoteFormAttemptExit = yield* Effect.exit(
          session.runtime.respondToRuntimeRequest(
            withCompanyApprovalEvidenceDigest(
              {
                requestId: runtimeRequest.id,
                answers: { targets: ["dev", "staging", "prod"] }, // violates maxItems: 2
              },
              sha256Utf8Hex("form-attempt"),
            ),
          ),
        );
        assert.isTrue(Exit.isFailure(remoteFormAttemptExit));

        // Prove the form was NOT silently cancelled: host-local valid answer still succeeds!
        yield* session.runtime.respondToRuntimeRequest({
          requestId: runtimeRequest.id,
          answers: { targets: ["staging"] },
        });

        assert.equal((yield* session.awaitTerminal).status, "completed");
        yield* session.assertReplayComplete;
      }).pipe(Effect.provide(layerTest)),
  );
});
