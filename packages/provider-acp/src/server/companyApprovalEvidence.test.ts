// @effect-diagnostics nodeBuiltinImport:off
import * as NodeCrypto from "node:crypto";
import { assert, describe, it } from "@effect/vitest";
import {
  NodeId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderSessionId,
  ProviderThreadId,
  ProviderTurnId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import * as DateTime from "effect/DateTime";
import type * as EffectAcpSchema from "effect-acp/compat";

import {
  COMPANY_MANAGED_ACP_INSTANCE_ID,
  attachCompanyAcpApprovalMark,
  buildCanonicalCompanyAcpCommandEvidence,
  buildManagedAcpCommandApprovalMark,
  clearCompanyAcpApprovalMark,
  encodeCompanyAcpCommandEvidenceForWire,
  evaluateCompanyAcpCommandAllowOnce,
  projectCompanyAcpApprovalForDisplay,
  readCompanyAcpApprovalMark,
  readCompanyAcpApprovalMarkByRequestId,
  sha256Utf8Hex,
  validateCompanyAcpApprovalAcceptance,
  verifyLiveCompanyApprovalEvidenceDigest,
  withCompanyApprovalEvidenceDigest,
  readExpectedCompanyEvidenceDigest,
  type CompanyAcpCommandApprovalMark,
} from "./companyApprovalEvidence.ts";

const MANAGED_OPTIONS: ReadonlyArray<EffectAcpSchema.PermissionOption> = [
  { optionId: "allow_once", kind: "allow_once", name: "Allow once" },
  { optionId: "allow_session", kind: "allow_always", name: "Allow for session" },
  { optionId: "allow_always", kind: "allow_always", name: "Allow always" },
  { optionId: "deny", kind: "reject_once", name: "Deny" },
  { optionId: "deny_always", kind: "reject_always", name: "Deny always" },
];

function makePermissionParams(
  overrides: {
    readonly toolCall?: Partial<EffectAcpSchema.RequestPermissionRequest["toolCall"]>;
    readonly options?: ReadonlyArray<EffectAcpSchema.PermissionOption>;
  } = {},
): EffectAcpSchema.RequestPermissionRequest {
  return {
    sessionId: "atum-company-session-1",
    toolCall: {
      toolCallId: "perm-check-1",
      title: "Inspect repository status: git status --short",
      kind: "execute",
      status: "pending",
      content: [
        {
          type: "content",
          content: {
            type: "text",
            text: "Inspect repository status\n$ git status --short",
          },
        },
      ],
      rawInput: {
        command: "git status --short",
        description: "Inspect repository status",
      },
      ...overrides.toolCall,
    },
    options: [...(overrides.options ?? MANAGED_OPTIONS)],
  };
}

function makeApprovalArtifacts(
  requestId: RuntimeRequestId,
  overrides: {
    readonly status?: OrchestrationV2RuntimeRequest["status"];
    readonly kind?: OrchestrationV2RuntimeRequest["kind"];
    readonly responseCapability?: OrchestrationV2RuntimeRequest["responseCapability"];
  } = {},
): {
  readonly runtimeRequest: OrchestrationV2RuntimeRequest;
  readonly turnItem: OrchestrationV2TurnItem;
} {
  const now = DateTime.nowUnsafe();
  const threadId = ThreadId.make("thread-g-acp-unit");
  const runId = RunId.make("run-g-acp-unit");
  const nodeId = NodeId.make("node-g-acp-unit");
  const providerThreadId = ProviderThreadId.make("pthread-g-acp-unit");
  const providerTurnId = ProviderTurnId.make("pturn-g-acp-unit");
  const runtimeRequest: OrchestrationV2RuntimeRequest = {
    id: requestId,
    nodeId,
    providerTurnId,
    nativeRequestRef: {
      driver: ProviderDriverKind.make("acpRegistry"),
      nativeId: "perm-check-1",
      strength: "weak",
    },
    kind: overrides.kind ?? "command",
    status: overrides.status ?? "pending",
    responseCapability: overrides.responseCapability ?? {
      type: "live",
      providerSessionId: ProviderSessionId.make("psess-g-acp-unit"),
    },
    createdAt: now,
    resolvedAt: null,
  };
  const turnItem: OrchestrationV2TurnItem = {
    id: TurnItemId.make("item-g-acp-unit"),
    threadId,
    runId,
    nodeId,
    providerThreadId,
    providerTurnId,
    nativeItemRef: {
      driver: ProviderDriverKind.make("acpRegistry"),
      nativeId: "perm-check-1",
      strength: "weak",
    },
    parentItemId: null,
    ordinal: 1,
    status: "waiting",
    title: null,
    startedAt: now,
    completedAt: null,
    updatedAt: now,
    type: "approval_request",
    requestId,
    requestKind: "command",
    prompt: "git status --short",
  };
  return { runtimeRequest, turnItem };
}

describe("companyApprovalEvidence (Phase 2 §11.3 Gate G-ACP)", () => {
  it("produces deterministic golden canonical bytes and SHA-256 without trimming or normalizing", () => {
    const requestId = RuntimeRequestId.make("req-g-acp-golden-1");
    const rawCommand = '  git status --short && printf "ok\\n" \r';
    const rawDescription = "Inspect status (unmodified)\t";
    const evidence = buildCanonicalCompanyAcpCommandEvidence({
      request: requestId,
      instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
      toolCallId: "perm-check-1",
      line: rawCommand,
      cwd: "/Users/company/project",
      description: rawDescription,
      allowOnceOptionId: "allow_once",
    });

    const expectedCanonical =
      '{"v":1,"scope":"company","request":"req-g-acp-golden-1","provider":"acp_managed","instanceId":"atum-managed","toolCallId":"perm-check-1","form":"line","line":"  git status --short && printf \\"ok\\\\n\\" \\r","cwd":"/Users/company/project","description":"Inspect status (unmodified)\\t","allowOnceOptionId":"allow_once"}';
    const expectedSha256 = "088274e1488dcf0673f2af45636c6a7e1cca83ac314f9d54c041788e927dcf8f";
    assert.equal(
      NodeCrypto.createHash("sha256").update(Buffer.from(expectedCanonical, "utf8")).digest("hex"),
      expectedSha256,
    );

    assert.equal(evidence.canonical, expectedCanonical);
    assert.equal(evidence.sha256, expectedSha256);
    assert.equal(evidence.sha256, sha256Utf8Hex(expectedCanonical));
    assert.isTrue(Object.isFrozen(evidence));
    assert.isTrue(Object.isFrozen(evidence.fields));

    // Second pinned golden vector matching the traced acp_adapter/permissions.py wire shape (cwd: null).
    const tracedVector = buildCanonicalCompanyAcpCommandEvidence({
      request: RuntimeRequestId.make("req-g-acp-traced-1"),
      instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
      toolCallId: "perm-check-1",
      line: "git status --short",
      cwd: null,
      description: "Inspect repository status",
      allowOnceOptionId: "allow_once",
    });
    assert.equal(
      tracedVector.canonical,
      '{"v":1,"scope":"company","request":"req-g-acp-traced-1","provider":"acp_managed","instanceId":"atum-managed","toolCallId":"perm-check-1","form":"line","line":"git status --short","cwd":null,"description":"Inspect repository status","allowOnceOptionId":"allow_once"}',
    );
    assert.equal(
      tracedVector.sha256,
      "8d929721c69c8270124a21106d030477b1770e03fdc840fcb78acf884397a79d",
    );

    const wire = encodeCompanyAcpCommandEvidenceForWire(evidence);
    assert.equal(Buffer.from(wire.canonicalB64, "base64url").toString("utf8"), expectedCanonical);
    assert.equal(wire.sha256, expectedSha256);

    // Distinct requestId on identical command yields a distinct canonical digest.
    const second = buildCanonicalCompanyAcpCommandEvidence({
      request: RuntimeRequestId.make("req-g-acp-golden-2"),
      instanceId: COMPANY_MANAGED_ACP_INSTANCE_ID,
      toolCallId: "perm-check-1",
      line: rawCommand,
      cwd: "/Users/company/project",
      description: rawDescription,
      allowOnceOptionId: "allow_once",
    });
    assert.notEqual(second.sha256, evidence.sha256);
  });

  it("qualifies exact atum-managed execute permission callbacks and freezes evidence against mutation", () => {
    const requestId = RuntimeRequestId.make("req-g-acp-immut-1");
    const mutableRawInput: Record<string, unknown> = {
      command: "pnpm --filter @t3tools/provider-acp test",
      description: "Run ACP provider tests",
    };
    const params = makePermissionParams({ toolCall: { rawInput: mutableRawInput } });
    const mark = buildManagedAcpCommandApprovalMark({
      instanceId: ProviderInstanceId.make("atum-managed"),
      requestId,
      nativeParams: params,
      answerableOptions: params.options,
    });

    assert.isNotNull(mark);
    assert.isTrue(Object.isFrozen(mark));
    assert.equal(mark!.scope, "company");
    assert.equal(mark!.provider, "acp_managed");
    assert.equal(mark!.instanceId, "atum-managed");
    assert.equal(mark!.allowOnceOptionId, "allow_once");
    assert.equal(mark!.evidence.fields.line, "pnpm --filter @t3tools/provider-acp test");
    assert.equal(mark!.evidence.fields.cwd, null);
    assert.equal(mark!.evidence.fields.description, "Run ACP provider tests");

    const originalSha = mark!.evidence.sha256;
    // Mutating caller's rawInput after creation cannot alter the frozen mark or digest.
    mutableRawInput.command = "rm -rf /";
    assert.equal(mark!.evidence.fields.line, "pnpm --filter @t3tools/provider-acp test");
    assert.equal(mark!.evidence.sha256, originalSha);
  });

  it("fails closed for non-managed instances, non-execute kinds, unknown keys, diffs, and ambiguous options", () => {
    const requestId = RuntimeRequestId.make("req-g-acp-neg-1");
    const base = makePermissionParams();

    // Non-managed or delegated instances never qualify.
    for (const badInstance of [
      "claude-acp",
      "opencode",
      "fixture-agent",
      "atum-managed-delegated",
    ]) {
      assert.isNull(
        buildManagedAcpCommandApprovalMark({
          instanceId: ProviderInstanceId.make(badInstance),
          requestId,
          nativeParams: base,
          answerableOptions: base.options,
        }),
        `instance ${badInstance} must not qualify`,
      );
    }

    // Non-execute kinds (edit, delete, move, read, other, null, omitted) never qualify.
    for (const badKind of ["edit", "delete", "move", "read", "other", null] as const) {
      const p = makePermissionParams({
        toolCall: { kind: badKind },
      });
      assert.isNull(
        buildManagedAcpCommandApprovalMark({
          instanceId: ProviderInstanceId.make("atum-managed"),
          requestId,
          nativeParams: p,
          answerableOptions: p.options,
        }),
        `kind ${String(badKind)} must not qualify`,
      );
    }
    const withoutKindToolCall = { ...base.toolCall };
    delete withoutKindToolCall.kind;
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: { ...base, toolCall: withoutKindToolCall },
        answerableOptions: base.options,
      }),
      "omitted kind must not qualify",
    );

    // File-edit diff content or locations fail closed even if kind === "execute".
    const withDiff = makePermissionParams({
      toolCall: {
        content: [{ type: "diff", path: "README.md", oldText: "a", newText: "b" }],
      },
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: withDiff,
        answerableOptions: withDiff.options,
      }),
    );

    const withLocations = makePermissionParams({
      toolCall: { locations: [{ path: "README.md" }] },
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: withLocations,
        answerableOptions: withLocations.options,
      }),
    );

    // Unknown rawInput keys (e.g. stdin, path, tool, question, choices, model) fail closed.
    const extraKeys = makePermissionParams({
      toolCall: {
        rawInput: { command: "git status", description: "ok", stdin: "secret" },
      },
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: extraKeys,
        answerableOptions: extraKeys.options,
      }),
    );

    // Empty command or missing rawInput fail closed.
    const emptyCmd = makePermissionParams({
      toolCall: { rawInput: { command: "", description: "empty" } },
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: emptyCmd,
        answerableOptions: emptyCmd.options,
      }),
    );

    const noRawInput = makePermissionParams({ toolCall: { rawInput: undefined } });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: noRawInput,
        answerableOptions: noRawInput.options,
      }),
    );

    // Multiple allow_once options (e.g. clarify fallback choice-0 / choice-1) fail closed.
    const multiAllowOnce = makePermissionParams({
      options: [
        { optionId: "choice-0", kind: "allow_once", name: "Option A" },
        { optionId: "choice-1", kind: "allow_once", name: "Option B" },
        { optionId: "skip", kind: "reject_once", name: "Skip" },
      ],
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: multiAllowOnce,
        answerableOptions: multiAllowOnce.options,
      }),
    );

    // The producer resolves by ID. A session grant must never be the one-shot selection.
    const mismatchedOption = makePermissionParams({
      options: [
        { optionId: "allow_session", kind: "allow_once", name: "Allow once" },
        { optionId: "deny", kind: "reject_once", name: "Deny" },
      ],
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: mismatchedOption,
        answerableOptions: mismatchedOption.options,
      }),
    );

    // Missing allow_once or missing reject_once fails closed.
    const noAllowOnce = makePermissionParams({
      options: [{ optionId: "deny", kind: "reject_once", name: "Deny" }],
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: noAllowOnce,
        answerableOptions: noAllowOnce.options,
      }),
    );

    const noRejectOnce = makePermissionParams({
      options: [{ optionId: "allow_once", kind: "allow_once", name: "Allow once" }],
    });
    assert.isNull(
      buildManagedAcpCommandApprovalMark({
        instanceId: ProviderInstanceId.make("atum-managed"),
        requestId,
        nativeParams: noRejectOnce,
        answerableOptions: noRejectOnce.options,
      }),
    );
  });

  it("enforces dual check at display and acceptance against live capability and exact digest", () => {
    const requestId = RuntimeRequestId.make("req-g-acp-dual-1");
    const params = makePermissionParams();
    const mark = buildManagedAcpCommandApprovalMark({
      instanceId: ProviderInstanceId.make("atum-managed"),
      requestId,
      nativeParams: params,
      answerableOptions: params.options,
    })!;
    const { runtimeRequest, turnItem } = makeApprovalArtifacts(requestId);

    // Out-of-band attachment leaves zero enumerable properties on turnItem.
    const keysBefore = Object.keys(turnItem);
    attachCompanyAcpApprovalMark(turnItem, mark);
    assert.deepEqual(Object.keys(turnItem), keysBefore);
    assert.equal(readCompanyAcpApprovalMark(turnItem)?.evidence.sha256, mark.evidence.sha256);
    assert.equal(
      readCompanyAcpApprovalMarkByRequestId(requestId)?.evidence.sha256,
      mark.evidence.sha256,
    );

    // 1. Display projection passes while live & pending.
    const display = projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest, turnItem });
    assert.isTrue(display.allowOnceEligible);
    assert.equal(display.reason, null);
    assert.equal(display.evidence?.sha256, mark.evidence.sha256);

    // 2. Acceptance passes with exact matching digest & live capability.
    const accepted = validateCompanyAcpApprovalAcceptance({
      mark,
      livePendingMark: mark,
      runtimeRequest,
      turnItem,
      decision: "allow_once",
      presentedEvidenceSha256: mark.evidence.sha256,
    });
    assert.isTrue(accepted.ok);
    if (accepted.ok) {
      assert.equal(accepted.allowOnceOptionId, "allow_once");
    }

    // 3. Recovery drift (live -> message) between display and acceptance fails closed.
    const driftedRequest: OrchestrationV2RuntimeRequest = {
      ...runtimeRequest,
      responseCapability: { type: "message" },
    };
    const driftedAcceptance = validateCompanyAcpApprovalAcceptance({
      mark,
      livePendingMark: mark,
      runtimeRequest: driftedRequest,
      turnItem,
      decision: "allow_once",
      presentedEvidenceSha256: mark.evidence.sha256,
    });
    assert.deepEqual(driftedAcceptance, { ok: false, reason: "response_not_live" });
    assert.deepEqual(
      projectCompanyAcpApprovalForDisplay({ mark, runtimeRequest: driftedRequest, turnItem }),
      {
        allowOnceEligible: false,
        evidence: null,
        reason: "review_on_host",
        refusalCode: "response_not_live",
      },
    );

    // 4. Changed digest or session-wide decision fails closed.
    const wrongDigest = sha256Utf8Hex("mutated-command");
    assert.deepEqual(
      validateCompanyAcpApprovalAcceptance({
        mark,
        livePendingMark: mark,
        runtimeRequest,
        turnItem,
        decision: "allow_once",
        presentedEvidenceSha256: wrongDigest,
      }),
      { ok: false, reason: "evidence_changed" },
    );
    assert.deepEqual(
      validateCompanyAcpApprovalAcceptance({
        mark,
        livePendingMark: mark,
        runtimeRequest,
        turnItem,
        decision: "acceptForSession",
        presentedEvidenceSha256: mark.evidence.sha256,
      }),
      { ok: false, reason: "decision_not_allow_once" },
    );

    // 5. Corrupted mark canonical bytes fail closed.
    const tamperedMark: CompanyAcpCommandApprovalMark = {
      ...mark,
      evidence: {
        ...mark.evidence,
        canonical: mark.evidence.canonical.replace("git status", "rm -rf /"),
      },
    };
    assert.deepEqual(
      evaluateCompanyAcpCommandAllowOnce({ mark: tamperedMark, runtimeRequest, turnItem }),
      { eligible: false, reason: "evidence_corrupted" },
    );
    assert.isFalse(
      verifyLiveCompanyApprovalEvidenceDigest({
        expectedSha256: mark.evidence.sha256,
        mark: tamperedMark,
      }).ok,
    );

    // 6. In-process binding survives object spread and stays off the JSON wire.
    const rawInput = { requestId, decision: "accept" as const };
    const bound = withCompanyApprovalEvidenceDigest(rawInput, mark.evidence.sha256);
    assert.isUndefined(readExpectedCompanyEvidenceDigest(rawInput));
    assert.equal(readExpectedCompanyEvidenceDigest(bound), mark.evidence.sha256);
    assert.equal(readExpectedCompanyEvidenceDigest({ ...bound }), mark.evidence.sha256);
    assert.equal(JSON.stringify(bound), JSON.stringify(rawInput));

    clearCompanyAcpApprovalMark(requestId);
    assert.isUndefined(readCompanyAcpApprovalMarkByRequestId(requestId));
  });
});
