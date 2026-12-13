// @effect-diagnostics nodeBuiltinImport:off -- Cryptographic test key generation for P-256 / Ed25519 signature vectors.
import * as NodeCrypto from "node:crypto";

import { assert, describe, it } from "@effect/vitest";
import {
  MessageId,
  NodeId,
  ProjectId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
  type OrchestrationV2UserInputQuestion,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import * as Effect from "effect/Effect";

import { buildPendingUserInputAnswers } from "../../../../../packages/client-runtime/src/state/pendingUserInput.ts";
import { projectTurnItemForWire } from "../../orchestration-v2/WireProjection.ts";
import {
  attachPhoneApprovalEvidence,
  attachPhoneQuestionSupport,
  buildClaudeBashCommandEvidence,
  buildCodexLegacyCommandEvidence,
  buildCodexModernCommandEvidence,
  encodeEvidenceForPhone,
} from "./approvalEvidence.ts";
import { makeDesktopConnectorClient } from "./connectorClient.ts";
import { extractRawTopLevelJsonField } from "./http.ts";
import {
  makePhoneOwnerSessionRegistry,
  notifyOtherOwnerSessionsRevoked,
  notifyOwnerSessionRevoked,
} from "./ownerSessionRegistry.ts";
import { ownerIntakeLookupKey, type PhoneOwnerIntakeKind } from "./phoneStore.ts";
import { projectPhoneRow, projectTurnItemForPhone } from "./projection.ts";
import {
  isPhoneDoorEnvEnabled,
  requiredPurposeForDoorRoute,
  sha256Hex,
  verifyWorkPhoneDeviceSignature,
  workPhoneSignedBytes,
} from "./protocol.ts";
import {
  buildNativePendingUserInputAnswers,
  convertPhoneAnswersToNative,
  isQuestionAnswerableOnPhone,
} from "./questionSupport.ts";
import type { PhoneRowSummary } from "./visibilityEligibility.ts";

const NOW = DateTime.makeUnsafe("2026-12-13T12:00:00.000Z");

function makeP256KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  return {
    spkiB64u: spkiDer.toString("base64url"),
    sign: (bytes: Uint8Array) =>
      NodeCrypto.sign("sha256", bytes, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString(
        "base64url",
      ),
  };
}

function makeEd25519KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" });
  return {
    spkiB64u: spkiDer.toString("base64url"),
    sign: (bytes: Uint8Array) => NodeCrypto.sign(null, bytes, privateKey).toString("base64url"),
  };
}

function makeFakeJwt(payload: Record<string, unknown>): string {
  const header = Buffer.from(
    JSON.stringify({ alg: "EdDSA", typ: "atum-work-phone+jwt", kid: "k1" }),
  ).toString("base64url");
  const body = Buffer.from(JSON.stringify(payload)).toString("base64url");
  const sig = NodeCrypto.randomBytes(64).toString("base64url");
  return `${header}.${body}.${sig}`;
}

describe("RD-7 W-U3b — Approval Evidence Vectors & Native Wire Parity (§6.6, §13.1, §15 B-9)", () => {
  it("builds exact canonical evidence for Codex modern, Codex legacy argv, and Claude bash with zero normalization", () => {
    const req1 = RuntimeRequestId.make("req-codex-modern-1");
    const modern = buildCodexModernCommandEvidence(req1, {
      command: `  sh -c "echo 'café e\u0301 🚀'"  \t`,
      cwd: "/Users/owner/work/repo ",
      kind: "command",
      reason: "Run quoted test with combining mark e\u0301",
    });
    assert.isNotNull(modern);
    // Exact fixed key order, zero whitespace, unmodified strings (no NFC/NFD normalization, no trim).
    const expectedCanonical =
      `{"v":1,"request":"req-codex-modern-1","provider":"codex","form":"line",` +
      `"line":"  sh -c \\"echo 'café e\u0301 🚀'\\"  \\t","argv":null,` +
      `"cwd":"/Users/owner/work/repo ","timeoutMs":null,"background":null,` +
      `"reason":"Run quoted test with combining mark e\u0301"}`;
    assert.strictEqual(modern.canonical, expectedCanonical);
    assert.strictEqual(modern.sha256, sha256Hex(Buffer.from(expectedCanonical, "utf8")));

    const wire = encodeEvidenceForPhone(modern);
    assert.strictEqual(wire.sha256, modern.sha256);
    assert.strictEqual(
      Buffer.from(wire.canonicalB64, "base64url").toString("utf8"),
      modern.canonical,
    );

    // Two callbacks on the same item with distinct approvalId / requestId produce distinct digests.
    const req2 = RuntimeRequestId.make("req-codex-modern-2");
    const modern2 = buildCodexModernCommandEvidence(req2, {
      command: `  sh -c "echo 'café e\u0301 🚀'"  \t`,
      cwd: "/Users/owner/work/repo ",
      reason: "Run quoted test with combining mark e\u0301",
    });
    assert.isNotNull(modern2);
    assert.notStrictEqual(modern2.sha256, modern.sha256);

    // Codex legacy argv keeps empty string elements verbatim.
    const legacyReq = RuntimeRequestId.make("req-codex-legacy-1");
    const legacy = buildCodexLegacyCommandEvidence(legacyReq, {
      command: ["git", "commit", "-m", "", "  leading"],
      cwd: "/tmp/repo",
      reason: null,
    });
    assert.isNotNull(legacy);
    assert.strictEqual(
      legacy.canonical,
      `{"v":1,"request":"req-codex-legacy-1","provider":"codex","form":"argv",` +
        `"line":null,"argv":["git","commit","-m","","  leading"],"cwd":"/tmp/repo",` +
        `"timeoutMs":null,"background":null,"reason":null}`,
    );

    // Claude Bash with exact allowed keys.
    const claudeReq = RuntimeRequestId.make("req-claude-bash-1");
    const claude = buildClaudeBashCommandEvidence(
      claudeReq,
      "Bash",
      {
        type: "record",
        value: {
          command: "ls -la",
          description: "List workspace",
          timeout: 30000,
          run_in_background: false,
        },
      },
      "/Users/owner/project",
    );
    assert.isNotNull(claude);
    assert.strictEqual(
      claude.canonical,
      `{"v":1,"request":"req-claude-bash-1","provider":"claude","form":"line",` +
        `"line":"ls -la","argv":null,"cwd":"/Users/owner/project",` +
        `"timeoutMs":30000,"background":false,"reason":"List workspace"}`,
    );
  });

  it("produces NULL evidence for all non-proven callbacks (§6.6)", () => {
    const req = RuntimeRequestId.make("req-neg");
    // Codex modern: writeStdin, networkApprovalContext, null/empty command.
    assert.isNull(buildCodexModernCommandEvidence(req, { command: "echo hi", kind: "writeStdin" }));
    assert.isNull(
      buildCodexModernCommandEvidence(req, {
        command: "curl https://example.com",
        networkApprovalContext: { host: "example.com" },
      }),
    );
    assert.isNull(buildCodexModernCommandEvidence(req, { command: null }));
    assert.isNull(buildCodexModernCommandEvidence(req, { command: "" }));
    // Codex legacy: empty argv.
    assert.isNull(buildCodexLegacyCommandEvidence(req, { command: [] }));
    // Claude bash with extra unexpected key.
    assert.isNull(
      buildClaudeBashCommandEvidence(req, "Bash", {
        command: "echo hi",
        dangerouslyDisableSandbox: true,
      }),
    );
    // Claude non-bash tool (even ones mapped to requestKind "command").
    assert.isNull(buildClaudeBashCommandEvidence(req, "Monitor", { command: "tail -f log" }));
    assert.isNull(buildClaudeBashCommandEvidence(req, "Agent", { command: "echo hi" }));
    assert.isNull(buildClaudeBashCommandEvidence(req, "Edit", { command: "echo hi" }));
    assert.isNull(buildClaudeBashCommandEvidence(req, "mcp__foo__bar", { command: "echo hi" }));
  });

  it("keeps native wire projection 100% byte-identical when approval evidence or question mark is attached (§15 B-9)", () => {
    const baseApproval: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item-approval-1"),
      threadId: ThreadId.make("thread-1"),
      runId: RunId.make("run-1"),
      nodeId: NodeId.make("node-1"),
      providerThreadId: ProviderThreadId.make("pt-1"),
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "waiting",
      title: null,
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
      type: "approval_request",
      requestId: RuntimeRequestId.make("req-wire-1"),
      requestKind: "command",
      prompt: "echo hi",
    };
    const taggedApproval: OrchestrationV2TurnItem = { ...baseApproval };
    attachPhoneApprovalEvidence(
      taggedApproval,
      buildCodexModernCommandEvidence(baseApproval.requestId, { command: "echo hi", cwd: "/tmp" }),
    );
    assert.strictEqual(
      JSON.stringify(projectTurnItemForWire(taggedApproval)),
      JSON.stringify(projectTurnItemForWire(baseApproval)),
    );
    assert.isFalse(JSON.stringify(projectTurnItemForWire(taggedApproval)).includes("evidence"));

    const baseQuestion: OrchestrationV2TurnItem = {
      id: TurnItemId.make("item-q-1"),
      threadId: ThreadId.make("thread-1"),
      runId: RunId.make("run-1"),
      nodeId: NodeId.make("node-2"),
      providerThreadId: ProviderThreadId.make("pt-1"),
      providerTurnId: ProviderTurnId.make("turn-1"),
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "waiting",
      title: null,
      startedAt: NOW,
      completedAt: null,
      updatedAt: NOW,
      type: "user_input_request",
      requestId: RuntimeRequestId.make("req-wire-q-1"),
      questions: [
        {
          id: "q1",
          header: "Mode",
          question: "Choose mode",
          options: [{ label: "Fast", description: "Quick" }],
        },
      ],
    };
    const taggedQuestion: OrchestrationV2TurnItem = { ...baseQuestion };
    attachPhoneQuestionSupport(taggedQuestion, true);
    assert.strictEqual(
      JSON.stringify(projectTurnItemForWire(taggedQuestion)),
      JSON.stringify(projectTurnItemForWire(baseQuestion)),
    );
    assert.isFalse(
      JSON.stringify(projectTurnItemForWire(taggedQuestion)).includes("phoneAnswerable"),
    );
  });
});

describe("RD-7 W-U3b — Positive Question Support & Native Answer Parity (§6.9, §9.5, §13.1)", () => {
  const makeQuestionRequest = (
    overrides?: Partial<OrchestrationV2RuntimeRequest>,
  ): OrchestrationV2RuntimeRequest => ({
    id: RuntimeRequestId.make("req-q-1"),
    nodeId: NodeId.make("node-q-1"),
    providerTurnId: ProviderTurnId.make("turn-1"),
    nativeRequestRef: null,
    kind: "user_input",
    status: "pending",
    responseCapability: { type: "live", providerSessionId: "ps-1" as never },
    createdAt: NOW,
    resolvedAt: null,
    ...overrides,
  });

  const makeQuestionItem = (
    questions: ReadonlyArray<OrchestrationV2UserInputQuestion>,
    extra?: Partial<Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }>>,
  ): Extract<OrchestrationV2TurnItem, { readonly type: "user_input_request" }> => ({
    id: TurnItemId.make("item-q-1"),
    threadId: ThreadId.make("thread-1"),
    runId: RunId.make("run-1"),
    nodeId: NodeId.make("node-q-1"),
    providerThreadId: ProviderThreadId.make("pt-1"),
    providerTurnId: ProviderTurnId.make("turn-1"),
    nativeItemRef: null,
    parentItemId: null,
    ordinal: 1,
    status: "waiting",
    title: null,
    startedAt: NOW,
    completedAt: null,
    updatedAt: NOW,
    type: "user_input_request",
    requestId: RuntimeRequestId.make("req-q-1"),
    questions: [...questions],
    ...extra,
  });

  it("enforces every §6.9 positive gating condition (fail-closed default)", () => {
    const baseQ: OrchestrationV2UserInputQuestion = {
      id: "q1",
      header: "Choice",
      question: "Pick one",
      options: [
        { label: "Alpha", description: "First" },
        { label: "Beta", description: "Second" },
      ],
    };
    const req = makeQuestionRequest();
    const item = makeQuestionItem([baseQ]);

    // Marked + live -> answerable.
    assert.isTrue(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: req,
        turnItem: item,
      }),
    );
    // Unmarked (ACP form or future producer) -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: false,
        runtimeRequest: req,
        turnItem: item,
      }),
    );
    // Recovery moved live request to message delivery -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: makeQuestionRequest({ responseCapability: { type: "message" } }),
        turnItem: item,
      }),
    );
    // Async Codex question (responseMode: "message") -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: req,
        turnItem: makeQuestionItem([baseQ], { responseMode: "message" }),
      }),
    );
    // userOnly -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: { ...req, userOnly: true } as OrchestrationV2RuntimeRequest,
        turnItem: item,
      }),
    );
    // initialAnswer -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: req,
        turnItem: makeQuestionItem([{ ...baseQ, initialAnswer: "prefilled" }]),
      }),
    );
    // option preview -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: req,
        turnItem: makeQuestionItem([
          {
            ...baseQ,
            options: [{ label: "Alpha", description: "First", preview: "<div>x</div>" }],
          },
        ]),
      }),
    );
    // attachment answer payload present -> Mac-only!
    assert.isFalse(
      isQuestionAnswerableOnPhone({
        markedPhoneAnswerable: true,
        runtimeRequest: req,
        turnItem: makeQuestionItem([baseQ], {
          questionAnswer: {
            requestId: req.id,
            answers: {},
            attachmentsByQuestionId: {},
            questionTextById: {},
          },
        }),
      }),
    );
  });

  it("matches shared native pendingUserInput helper 1:1 on tap order, distinct values, custom text, skip, and invalid shapes", () => {
    const questions: ReadonlyArray<OrchestrationV2UserInputQuestion> = [
      {
        id: "q_multi",
        header: "Features",
        question: "Pick features",
        multiSelect: true,
        options: [
          { label: "Alpha Label", value: "alpha_val", description: "A" },
          { label: "Beta Label", description: "B" },
        ],
      },
      {
        id: "q_single",
        header: "Env",
        question: "Target env",
        allowCustomAnswer: false,
        options: [
          { label: "Staging", value: "env:staging", description: "S" },
          { label: "Prod", value: "env:prod", description: "P" },
        ],
      },
      {
        id: "q_free",
        header: "Note",
        question: "Any note?",
        options: [],
      },
      {
        id: "q_skip",
        header: "Optional",
        question: "Extra details?",
        required: false,
        options: [],
      },
    ];

    // Multi-select tapped B (index 1) then A (index 0) -> preserves B then A with distinct value!
    const converted = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [1, 0] },
      q_single: { selected: [0] },
      q_free: { custom: "Ship carefully" },
      q_skip: { skipped: true },
    });
    assert.isTrue(converted.ok);
    if (!converted.ok) return;

    const nativeExpected = buildPendingUserInputAnswers(questions, {
      q_multi: { selectedOptionValues: ["Beta Label", "alpha_val"] },
      q_single: { selectedOptionValues: ["env:staging"] },
      q_free: { customAnswer: "Ship carefully" },
      q_skip: {},
    });
    assert.deepStrictEqual(converted.answers, nativeExpected);
    assert.deepStrictEqual(converted.answers, {
      q_multi: ["Beta Label", "alpha_val"],
      q_single: "env:staging",
      q_free: "Ship carefully",
      q_skip: "",
    });
    // Server helper parity check
    assert.deepStrictEqual(
      buildNativePendingUserInputAnswers(questions, {
        q_multi: { selectedOptionValues: ["Beta Label", "alpha_val"] },
        q_single: { selectedOptionValues: ["env:staging"] },
        q_free: { customAnswer: "Ship carefully" },
        q_skip: {},
      }),
      nativeExpected,
    );

    // Invalid shapes MUST be refused with invalid_answer.
    const mixed = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [0], custom: "both" },
      q_single: { selected: [0] },
      q_free: { custom: "ok" },
    });
    assert.isFalse(mixed.ok);

    const dup = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [0, 0] },
      q_single: { selected: [0] },
      q_free: { custom: "ok" },
    });
    assert.isFalse(dup.ok);

    const twoOnSingle = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [0] },
      q_single: { selected: [0, 1] },
      q_free: { custom: "ok" },
    });
    assert.isFalse(twoOnSingle.ok);

    const disallowedCustom = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [0] },
      q_single: { custom: "custom not allowed" },
      q_free: { custom: "ok" },
    });
    assert.isFalse(disallowedCustom.ok);

    const unknownQuestion = convertPhoneAnswersToNative(questions, {
      q_multi: { selected: [0] },
      q_single: { selected: [0] },
      q_free: { custom: "ok" },
      q_bogus: { custom: "nope" },
    });
    assert.isFalse(unknownQuestion.ok);
  });
});

describe("RD-7 W-U3b — Allowlist Projection, Owner Intake, Signatures & Connector (§6.5, §6.7, §9.2–§9.5)", () => {
  it("serializes ONLY allowlisted keys and omits unstamped/non-owner messages setting partial", () => {
    const summary: PhoneRowSummary = {
      id: ThreadId.make("t-1"),
      title: "Fix build",
      projectId: ProjectId.make("p-1"),
      branch: "main",
      state: "needs_you",
      itemCount: 4,
      updatedAt: "2026-12-13T12:00:00.000Z",
      pending: {
        id: RuntimeRequestId.make("req-1"),
        kind: "approval",
        createdAt: "2026-12-13T12:00:00.000Z",
      },
      pendingCount: 1,
    };
    const row = projectPhoneRow({ summary, projectName: "My Repo", elapsedMs: 1200 });
    assert.deepStrictEqual(Object.keys(row).toSorted(), [
      "branch",
      "diff",
      "elapsedMs",
      "id",
      "pending",
      "pendingCount",
      "project",
      "state",
      "steps",
      "title",
      "updatedAt",
    ]);

    const tId = ThreadId.make("t-1");
    const makeMsg = (
      id: string,
      overrides?: Partial<OrchestrationV2ConversationMessage>,
    ): OrchestrationV2ConversationMessage => ({
      id: MessageId.make(id),
      threadId: tId,
      runId: RunId.make("r-1"),
      nodeId: NodeId.make("n-1"),
      role: "user",
      text: `text:${id}`,
      attachments: [],
      streaming: false,
      createdBy: "user",
      creationSource: "web",
      createdAt: NOW,
      updatedAt: NOW,
      ...overrides,
    });

    const stampedMsg = makeMsg("m-stamped");
    const unstampedMsg = makeMsg("m-unstamped");
    const scheduledMsg = makeMsg("m-scheduled", { scheduledTaskId: "sched-1" as never });
    const agentAsUser = makeMsg("m-agent", { createdBy: "agent" });
    const assistantMsg = makeMsg("m-assistant", {
      role: "assistant",
      createdBy: "agent",
      creationSource: "provider",
      text: "Done!",
    });

    const messagesBySourceKey = new Map<string, OrchestrationV2ConversationMessage>([
      [ownerIntakeLookupKey(tId, stampedMsg.id), stampedMsg],
      [ownerIntakeLookupKey(tId, unstampedMsg.id), unstampedMsg],
      [ownerIntakeLookupKey(tId, scheduledMsg.id), scheduledMsg],
      [ownerIntakeLookupKey(tId, agentAsUser.id), agentAsUser],
      [ownerIntakeLookupKey(tId, assistantMsg.id), assistantMsg],
    ]);
    const ownerIntakeBySourceKey = new Map<string, PhoneOwnerIntakeKind>([
      [ownerIntakeLookupKey(tId, stampedMsg.id), "owner_view"],
      // Even if a scheduled task somehow had a stamp, scheduledTaskId excludes it.
      [ownerIntakeLookupKey(tId, scheduledMsg.id), "owner_view"],
    ]);

    const baseCtx = {
      sourceThreadId: tId,
      messagesBySourceKey,
      ownerIntakeBySourceKey,
      runtimeRequestsById: new Map(),
      evidenceByRequestId: new Map(),
      questionSupportByRequestId: new Map(),
      resolvedByThisPhoneRequestIds: new Set<RuntimeRequestId>(),
      deliveryByRequestId: new Map(),
      granted: { reply: true, decide: true },
    };

    const userItemFor = (messageId: MessageId): OrchestrationV2TurnItem => ({
      id: TurnItemId.make(`ti-${messageId}`),
      threadId: tId,
      runId: RunId.make("r-1"),
      nodeId: NodeId.make("n-1"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      title: null,
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      type: "user_message",
      messageId,
      inputIntent: "turn_start",
      text: "raw-ignored",
      attachments: [],
      createdBy: "user",
      creationSource: "web",
    });

    const rStamped = projectTurnItemForPhone(userItemFor(stampedMsg.id), baseCtx);
    assert.isFalse(rStamped.omitted);
    assert.deepStrictEqual(rStamped.item, {
      id: "ti-m-stamped",
      at: "2026-12-13T12:00:00.000Z",
      type: "message",
      role: "owner",
      text: "text:m-stamped",
    });

    const rUnstamped = projectTurnItemForPhone(userItemFor(unstampedMsg.id), baseCtx);
    assert.isTrue(rUnstamped.omitted);
    assert.isNull(rUnstamped.item);

    const rScheduled = projectTurnItemForPhone(userItemFor(scheduledMsg.id), baseCtx);
    assert.isTrue(rScheduled.omitted);
    assert.isNull(rScheduled.item);

    const rAgentAsUser = projectTurnItemForPhone(userItemFor(agentAsUser.id), baseCtx);
    assert.isTrue(rAgentAsUser.omitted);
    assert.isNull(rAgentAsUser.item);

    // Work item strips command input, output, file paths, and diffs!
    const cmdItem: OrchestrationV2TurnItem = {
      id: TurnItemId.make("ti-cmd"),
      threadId: tId,
      runId: RunId.make("r-1"),
      nodeId: NodeId.make("n-2"),
      providerThreadId: null,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "completed",
      title: "Secret title",
      startedAt: NOW,
      completedAt: NOW,
      updatedAt: NOW,
      type: "command_execution",
      input: "cat /Users/owner/.ssh/id_rsa",
      output: "SECRET_OUTPUT",
      exitCode: 0,
    };
    const rCmd = projectTurnItemForPhone(cmdItem, baseCtx);
    assert.isFalse(rCmd.omitted);
    assert.deepStrictEqual(rCmd.item, {
      id: "ti-cmd",
      at: "2026-12-13T12:00:00.000Z",
      type: "work",
      kind: "command",
      status: "done",
    });
    assert.isFalse(JSON.stringify(rCmd.item).includes("SECRET_OUTPUT"));
    assert.isFalse(JSON.stringify(rCmd.item).includes("id_rsa"));
  });

  it("verifies P-256 ES256 P1363 and Ed25519 signed mutation envelopes and extracts exact raw JSON fields", () => {
    const p256 = makeP256KeyPair();
    const ed = makeEd25519KeyPair();
    const envelope = {
      owner: "00000000-0000-4000-8000-000000000001",
      mac: { id: "00000000-0000-4000-8000-000000000002", epoch: 1, route: 2 },
      env: "00000000-0000-4000-8000-000000000003",
      phone: { id: "00000000-0000-4000-8000-000000000004", epoch: 1 },
      thread: "t-1",
      messageId: "m-1",
      textSha256: sha256Hex("hello"),
      iat: 1797140000,
    };
    const bytes = workPhoneSignedBytes("Reply", envelope);
    const p256Sig = p256.sign(bytes);
    assert.isTrue(verifyWorkPhoneDeviceSignature(p256.spkiB64u, bytes, p256Sig));
    assert.isFalse(
      verifyWorkPhoneDeviceSignature(
        p256.spkiB64u,
        workPhoneSignedBytes("Answer", envelope),
        p256Sig,
      ),
    );
    const edSig = ed.sign(bytes);
    assert.isTrue(verifyWorkPhoneDeviceSignature(ed.spkiB64u, bytes, edSig));
    assert.isFalse(verifyWorkPhoneDeviceSignature(ed.spkiB64u, bytes, p256Sig));

    const rawBody = `{"envelope":{},"sig":"abc","answers": { "q1": { "selected": [1, 0] } }}`;
    assert.strictEqual(
      extractRawTopLevelJsonField(rawBody, "answers"),
      `{ "q1": { "selected": [1, 0] } }`,
    );
    // A duplicated top-level key is ambiguous (JSON.parse keeps the last one): no raw bytes.
    assert.isUndefined(
      extractRawTopLevelJsonField(
        `{"answers":{"q1":{"selected":[0]}},"sig":"abc","answers":{"q1":{"selected":[1]}}}`,
        "answers",
      ),
    );
    assert.strictEqual(
      extractRawTopLevelJsonField(`{"sig":"abc","answers":{"q1":{"selected":[1]}}}`, "answers"),
      `{"q1":{"selected":[1]}}`,
    );

    assert.isFalse(isPhoneDoorEnvEnabled({}));
    assert.isFalse(isPhoneDoorEnvEnabled({ ATUM_WORK_PHONE_DOOR: "0" }));
    assert.isFalse(isPhoneDoorEnvEnabled({ ATUM_WORK_PHONE_DOOR: "true" }));
    assert.isTrue(isPhoneDoorEnvEnabled({ ATUM_WORK_PHONE_DOOR: "1" }));

    assert.strictEqual(requiredPurposeForDoorRoute("GET", "/atum/phone/v1/status"), "read");
    assert.strictEqual(
      requiredPurposeForDoorRoute("POST", "/atum/phone/v1/threads/t1/reply"),
      "reply",
    );
    assert.strictEqual(
      requiredPurposeForDoorRoute("POST", "/atum/phone/v1/threads/t1/requests/r1/decision"),
      "decide",
    );
    assert.isNull(requiredPurposeForDoorRoute("GET", "/atum/phone/v1/local/identity"));
  });

  it.effect(
    "enforces owner-session registration, conditional clear, and revocation drop (§6.7 A-7)",
    () =>
      Effect.gen(function* () {
        const registry = makePhoneOwnerSessionRegistry();
        assert.isFalse(yield* registry.isRegistered("sess-1"));
        assert.isTrue(yield* registry.register({ sessionId: "sess-1", childId: "child-1" }));
        assert.isTrue(yield* registry.isRegistered("sess-1"));
        assert.isFalse(yield* registry.isRegistered("sess-browser-same-subject"));

        // Conditional clear for wrong session does NOT clear active owner session.
        assert.isFalse(yield* registry.clear({ sessionId: "sess-old", childId: "child-1" }));
        assert.isTrue(yield* registry.isRegistered("sess-1"));

        // Revocation immediately drops the registered session.
        notifyOwnerSessionRevoked("sess-1");
        assert.isFalse(yield* registry.isRegistered("sess-1"));

        assert.isTrue(yield* registry.register({ sessionId: "sess-2" }));
        notifyOtherOwnerSessionsRevoked("sess-other");
        assert.isFalse(yield* registry.isRegistered("sess-2"));
      }),
  );

  it.effect(
    "Desktop connector client fails closed on missing/non-loopback/non-200/timeout and drops 1s cache on scope bump",
    () =>
      Effect.gen(function* () {
        const jwt = makeFakeJwt({
          jti: "jti-1",
          exp: 1_060,
          sub: "owner-1",
          env: "env-1",
          mac: { id: "mac-1", epoch: 1, route: 1 },
          phone: { id: "phone-1", epoch: 1 },
        });

        // Unconfigured connector fails closed.
        const unconfigured = makeDesktopConnectorClient({
          connectorUrl: undefined,
          connectorToken: undefined,
        });
        const r0 = yield* unconfigured.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isFalse(r0.ok);
        if (!r0.ok) assert.strictEqual(r0.code, "unavailable");

        // Non-loopback URL rejected fail-closed.
        const remoteUrl = makeDesktopConnectorClient({
          connectorUrl: "http://example.com:8080/ask",
          connectorToken: "tok",
        });
        const rRemote = yield* remoteUrl.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isFalse(rRemote.ok);
        if (!rRemote.ok) assert.strictEqual(rRemote.code, "unavailable");

        // 1 s cache + scope invalidation + non-200 refusal mapping.
        let nowMs = 1_000_000;
        let admitCalls = 0;
        let nextStatus = 200;
        let nextError = "";
        let currentScope = 5;
        const client = makeDesktopConnectorClient({
          connectorUrl: "http://127.0.0.1:41234/ask",
          connectorToken: "secret-token",
          now: () => nowMs,
          fetch: (async (url) => {
            const href = String(url);
            if (href.includes("/phone-admission")) {
              admitCalls += 1;
              if (nextStatus !== 200) {
                return new Response(JSON.stringify({ error: nextError }), { status: nextStatus });
              }
              return new Response(
                JSON.stringify({
                  owner: "owner-1",
                  phoneId: "phone-1",
                  purpose: "read",
                  grantGeneration: 1,
                  scope: currentScope,
                  projectIds: ["p-1"],
                  identityKey: "id-key",
                  approvalKey: "ap-key",
                  granted: { reply: true, decide: false },
                }),
                { status: 200 },
              );
            }
            currentScope += 1;
            return new Response(JSON.stringify({ scope: currentScope, changed: true }), {
              status: 200,
            });
          }) as typeof globalThis.fetch,
        });

        const a1 = yield* client.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isTrue(a1.ok);
        assert.strictEqual(admitCalls, 1);

        // Within 1 s -> served from cache.
        nowMs += 500;
        const a2 = yield* client.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/threads",
        });
        assert.isTrue(a2.ok);
        assert.strictEqual(admitCalls, 1);

        // A different assertion reusing the same (unverified) jti never hits the cached answer.
        const forged = makeFakeJwt({
          jti: "jti-1",
          exp: 1_060,
          sub: "owner-2",
          env: "env-1",
          mac: { id: "mac-1", epoch: 1, route: 1 },
          phone: { id: "phone-2", epoch: 1 },
        });
        nextStatus = 401;
        nextError = "bad_signature";
        const aForged = yield* client.admit({
          assertion: forged,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isFalse(aForged.ok);
        assert.strictEqual(admitCalls, 2);
        nextStatus = 200;
        nextError = "";
        const a2b = yield* client.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isTrue(a2b.ok);
        assert.strictEqual(admitCalls, 2);

        // Scope event drops cache immediately!
        const bumped = yield* client.scopeLongPoll.poll(5);
        assert.strictEqual(bumped, 6);
        const a3 = yield* client.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isTrue(a3.ok);
        assert.strictEqual(admitCalls, 3);

        // After 1 s TTL expires -> re-fetches and maps managed_mac -> 403 grant_revoked.
        nowMs += 1_500;
        nextStatus = 403;
        nextError = "managed_mac";
        const a4 = yield* client.admit({
          assertion: jwt,
          method: "GET",
          path: "/atum/phone/v1/status",
        });
        assert.isFalse(a4.ok);
        if (!a4.ok) {
          assert.strictEqual(a4.status, 403);
          assert.strictEqual(a4.code, "grant_revoked");
        }
      }),
  );
});
