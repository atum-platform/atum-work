# REQ-SPACE-WORK-SPLIT-01 Phase 2 — Wave W1c · Gate `G-ACP` Report

**Date:** 2026-12-14 (ICT)
**Branch:** `feat/work-company-w1c-g-acp-1214` (base `origin/feat/work-runtime-0.1.16` @ `29dbb44dd8`)
**Spec Reference:** `plan-space-work-split-phase2-v1-20261213.md` §11.3 (Gate `G-ACP`), §5.3, §6.1–§6.5, §17; RD-7 Rev 3 §6.6, §6.9.

---

## Executive Verdict

| Layer                                                         | Verdict                                                             | Summary                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                                               |
| ------------------------------------------------------------- | ------------------------------------------------------------------- | ------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Work-side (`atum-work`) W1c proof**                         | **PASS**                                                            | Real managed ACP `session/request_permission` traced end-to-end over NDJSON JSON-RPC (`acp-replay-agent.ts` -> `AcpSessionRuntime` -> `makeAcpAdapterV2` -> `makeAcpRegistryAdapterV2("atum-managed")`), with frozen immutable canonical command evidence, pinned golden bytes + SHA-256 vectors, live changed-evidence refusal without cancelling or approving, one-time & concurrent-race response semantics, dual-checked positive company-only adapter mark (display + acceptance against live response capability), strict exclusion of all non-command permissions and ACP elicitation forms, and 100% untouched Personal RD-7. |
| **End-to-end Gate `G-ACP` for `spec/company-work/v1` freeze** | **HOLD (`G-ACP` NOT OPENED YET — FREEZE `v1` WITHOUT `AllowOnce`)** | Tracing the real upstream managed ACP producer (`acp_adapter.managed` / `GatewayACPAgent` in `hermes-agent`, packaged via Desktop `work/sidecar/process.ts:82-94`) uncovered **three concrete producer-side evidence gaps** outside `atum-work` (detailed below). Until those ~20 lines are closed in `acp_adapter` / `tools/approval.py`, `spec/company-work/v1` should freeze **without** remote `AllowOnce` (keeping `AllowOnce` and `Answer` reserved as Plan §11.3 defaults, and shipping `AllowOnce` in `v1.1` once the producer patch lands and is re-verified).                                                               |

---

## 1. Exact Traced Managed ACP Permission Callback Shape

The packaged managed ACP agent launched by Desktop (`work/sidecar/process.ts:82-94`, instance `atum-managed`, driver `acpRegistry`) executes `python3 -P -B -X utf8 -m acp_adapter.managed --wait-for-gateway` (`GatewayACPAgent(managed=True)`).

### Inbound JSON-RPC Request (`session/request_permission`)

Emitted by `acp_adapter/gateway_server.py:1158-1186` via `acp_adapter/permissions.py:33-65`:

```json
{
  "jsonrpc": "2.0",
  "id": "<transportRequestId>",
  "method": "session/request_permission",
  "params": {
    "sessionId": "atum-managed-company-session-1",
    "toolCall": {
      "toolCallId": "perm-check-1",
      "title": "Inspect repository status: git status --short",
      "kind": "execute",
      "status": "pending",
      "content": [
        {
          "type": "content",
          "content": {
            "type": "text",
            "text": "Inspect repository status\n$ git status --short"
          }
        }
      ],
      "rawInput": {
        "command": "git status --short",
        "description": "Inspect repository status"
      }
    },
    "options": [
      { "optionId": "allow_once", "kind": "allow_once", "name": "Allow once" },
      { "optionId": "allow_session", "kind": "allow_always", "name": "Allow for session" },
      { "optionId": "allow_always", "kind": "allow_always", "name": "Allow always" },
      { "optionId": "deny", "kind": "reject_once", "name": "Deny" },
      { "optionId": "deny_always", "kind": "reject_always", "name": "Deny always" }
    ]
  }
}
```

### Adapter Path Traced (`atum-work`)

1. `AcpSessionRuntime` receives the NDJSON JSON-RPC `session/request_permission` frame and invokes `handleRequestPermission` in `packages/provider-acp/src/server/adapter.ts`.
2. `beginApprovalRequest` allocates a callback-scoped `RuntimeRequestId`, builds the pending `OrchestrationV2RuntimeRequest` (`kind: "command"`, `status: "pending"`, `responseCapability: { type: "live", providerSessionId }`), and emits `node.updated`, `runtime_request.updated`, and `turn_item.updated` (`type: "approval_request"`).
3. Because `packages/provider-acp-registry/src/server/adapter.ts` sets `flavor.companyManagedCommandEvidence = true` **exclusively** for `instanceId === "atum-managed"`, `beginApprovalRequest` evaluates `buildManagedAcpCommandApprovalMark` strictly on the **raw native `session/request_permission` payload** (`nativeParams`, before `withTrackedPermissionToolCall` merges mutable tracked tool state) and `answerableParams.options`.
4. The frozen `CompanyAcpCommandApprovalMark` is stored:
   - on the live `pendingRuntimeRequests` entry in `packages/provider-acp/src/server/adapter.ts`, and
   - out-of-band in `companyApprovalEvidence.ts`'s dedicated `WeakMap` + bounded `Map` (never as an enumerable property on `turnItem`, keeping native wire bytes 100% identical and leaving Personal RD-7's `approvalEvidence.ts` completely untouched).
5. On valid `AllowOnce` acceptance, `respondToRuntimeRequest` verifies the presented SHA-256 digest in constant time against the live frozen mark, settles the one-shot `Deferred` (`decision = "accept"`), and writes the exact outbound JSON-RPC response:

```json
{
  "jsonrpc": "2.0",
  "id": "<transportRequestId>",
  "result": {
    "outcome": {
      "outcome": "selected",
      "optionId": "allow_once"
    }
  }
}
```

In `acp_adapter/gateway_server.py:1182-1185` (`_OPTION_ID_TO_HERMES["allow_once"] == "once"`), that resolves the canonical waiter via `approval.respond(..., choice="once")`. Note also that `atum-managed` does not enable `clientTerminals` (`packages/provider-acp-registry/src/server/adapter.ts:429` enables `clientTerminals` only for Devin), so `clientPolicyGrants.recordApproval({ scope: "turn" })` opens no client-terminal execution channel.

---

## 2. Immutable Command Evidence & Golden Bytes Fixtures

Defined in `packages/provider-acp/src/server/companyApprovalEvidence.ts` (`buildCanonicalCompanyAcpCommandEvidence`), fixed key order, UTF-8 JSON with zero whitespace, zero trimming/quoting/normalization:

```text
{"v":1,"scope":"company","request":<RuntimeRequestId>,"provider":"acp_managed","instanceId":"atum-managed","toolCallId":<string>,"form":"line","line":<string>,"cwd":<string|null>,"description":<string|null>,"allowOnceOptionId":<string>}
```

### Pinned Golden Vectors (verified in `companyApprovalEvidence.test.ts` & `acpPermissionGate.g-acp.test.ts`)

1. **Unmodified edge characters (`cwd` present, leading/trailing spaces, quotes, `\\n`, `\\r`, `\\t`):**
   - Canonical UTF-8 bytes:
     ```json
     {
       "v": 1,
       "scope": "company",
       "request": "req-g-acp-golden-1",
       "provider": "acp_managed",
       "instanceId": "atum-managed",
       "toolCallId": "perm-check-1",
       "form": "line",
       "line": "  git status --short && printf \"ok\\n\" \r",
       "cwd": "/Users/company/project",
       "description": "Inspect status (unmodified)\t",
       "allowOnceOptionId": "allow_once"
     }
     ```
   - SHA-256 (hex): `088274e1488dcf0673f2af45636c6a7e1cca83ac314f9d54c041788e927dcf8f`

2. **Traced `acp_adapter/permissions.py` wire shape (`cwd: null`):**
   - Canonical UTF-8 bytes:
     ```json
     {
       "v": 1,
       "scope": "company",
       "request": "req-g-acp-traced-1",
       "provider": "acp_managed",
       "instanceId": "atum-managed",
       "toolCallId": "perm-check-1",
       "form": "line",
       "line": "git status --short",
       "cwd": null,
       "description": "Inspect repository status",
       "allowOnceOptionId": "allow_once"
     }
     ```
   - SHA-256 (hex): `8d929721c69c8270124a21106d030477b1770e03fdc840fcb78acf884397a79d`

---

## 3. Security Proofs Implemented & Verified

| Requirement (§11.3)                                   | Proof in Automated Tests                                                                                                                                                                                                                                                                                                                                                                                                                                                                              |
| ----------------------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- |
| **Real ACP callback trace**                           | `acpPermissionGate.g-acp.test.ts` runs real `makeAcpRegistryAdapterV2("atum-managed")` + `makeAcpAdapterV2` + `AcpSessionRuntime` against real `acp-replay-agent.ts` NDJSON JSON-RPC stdio subprocess frames and verifies completeness (`makeAcpReplayCompletenessAssertion`).                                                                                                                                                                                                                        |
| **Immutable command evidence**                        | `Object.isFrozen` on mark, evidence, and fields; mutating caller `rawInput` after mark creation or sending a subsequent `tool_call_update` with a hostile `rawInput.command` leaves the frozen mark and digest unchanged; ID-only permission callbacks inheriting from a tracked `tool_call` never qualify.                                                                                                                                                                                           |
| **Changed-evidence refusal**                          | Presenting a mutated command digest or `decision: "acceptForSession"` to `respondToRuntimeRequest` (via `withCompanyApprovalEvidenceDigest`) fails with `ProviderAdapterRuntimeRequestResponseError` **before** settling `pending.decision` — emitting neither `selected` nor `cancelled` — and leaves the live request intact so a valid matching digest still succeeds.                                                                                                                             |
| **One-time response semantics**                       | Post-resolution replay (`accept` or `decline`) is refused with `ProviderAdapterRuntimeRequestResponseError`; a concurrent race of two `respondToRuntimeRequest` calls yields **exactly 1 success, 1 failure, and 1 outbound JSON-RPC frame**.                                                                                                                                                                                                                                                         |
| **Dual-check positive company-only mark (RD-7 §6.9)** | `projectCompanyAcpApprovalForDisplay` and `validateCompanyAcpApprovalAcceptance` both call `evaluateCompanyAcpCommandAllowOnce` checking mark scope/provider/instance, `turnItem.type === "approval_request"`, `runtimeRequest.kind === "command"`, `status === "pending"`, `responseCapability.type === "live"`, and canonical SHA-256 self-check. Recovery drift (`live` -> `message`) between display and acceptance fails closed (`response_not_live`).                                           |
| **Zero automatic extension**                          | Verified fail-closed (`mark === undefined`, `review_on_host`, refused AllowOnce) for: (a) `edit-approval-*` (`kind: "edit"`, `diff` content), (b) `model-confirm-*` (`kind: "other"`), (c) `clarify-*` permission fallback (`kind: "other"`, multiple `allow_once` options), (d) non-managed & delegated instances (`claude-acp`, `atum-managed-delegated`), (e) unknown `rawInput` keys / missing `allow_once` / missing `reject_once`. Plain `Deny` (`decline`) stays working on unmarked requests. |
| **ACP elicitation forms host-only**                   | Real `elicitation/create` (`mode: "form"`, `minItems`/`maxItems` constraints) receives no company mark and no phone mark; attempting a company evidence-guarded response refuses cleanly **before** settling `pending.answers`, so `parseElicitationForm` never silently turns an invalid remote attempt into `{ action: "cancel" }` or approval; host-local valid answers still succeed.                                                                                                             |
| **Personal RD-7 untouched**                           | Zero files under `apps/server/src/atum/phone/` modified. For the exact traced `atum-managed` approval item, `readPhoneTurnItemMetadata(turnItem)` is `undefined` and `projectTurnItemForPhone` returns `evidence: null` and `remote: { allow: false, deny: true, answer: false, reason: "review_on_mac" }`.                                                                                                                                                                                           |

---

## 4. Honest Upstream Producer Findings (Why Gate `G-ACP` Stays `HOLD` for `v1` Freeze)

Inspection of the real packaged managed ACP producer (`acp_adapter` / `tools` in `hermes-agent`, read-only audit) surfaced **three producer-side blockers outside `atum-work`** that prevent honestly certifying `AllowOnce` for `spec/company-work/v1` today:

1. **Conflated non-command prompts on `_build_permission_tool_call` (`acp_adapter/gateway_server.py:1168-1172`):**
   `GatewayACPAgent._answer_permission` branches only on `'edit' in prompt`. Every non-edit approval prompt is wrapped in `_build_permission_tool_call(prompt.get('command', ''), prompt.get('description', ''))` with `kind="execute"` and `rawInput={"command": ..., "description": ...}`. Today, **three distinct gates** enter that exact branch with identical wire shape:
   - Dangerous shell commands (`tools/approval.py:978-994`),
   - Protected agent-instruction file writes (`tools/file_tools_write_guards.py:272,299-306`, sending `command="<write to AGENTS.md>"`, `pattern_key="protected_instruction_file"`), and
   - MCP elicitation consent (`tools/approval_prompt.py:327-330`, sending `command=message`, `pattern_key="mcp_elicitation"`).
     Without an explicit producer-side action discriminator (e.g., excluding non-command `pattern_key`s from `kind="execute"` or emitting an explicit `actionKind: "shell_command"` field), an ACP client cannot tell a shell command apart from a protected-file write or MCP consent prompt on the wire alone.

2. **Pre-wire secret redaction breaks exact command fidelity (`tools/approval.py:978-986`):**
   On the gateway approval surface, `tools/approval.py:978` computes `display_command = redact_sensitive_text(command)` and sends `display_command` in `approval.request`, while executing the unredacted `command` after approval. If a command contains a substring matching any redaction rule, the wire payload does not match the exact bytes that will execute.

3. **Missing working directory (`cwd`) binding (`acp_adapter/permissions.py:54-65`):**
   `_build_permission_tool_call` emits `raw_input={"command": command, "description": description}` with no `cwd`. Per RD-7 §6.6, a relative shell command is not exact without its execution `cwd`.

### Recommendation for Platform MASTER & Owner

- **Freeze `spec/company-work/v1` WITHOUT `AllowOnce`** (matching Plan §11.3 default: v1 ships read, reply, stop, and Deny; `AllowOnce` and `Answer` stay reserved `kind_not_enabled`).
- **To open `G-ACP` for `v1.1`:** land a targeted ~20-line producer patch in `hermes-agent` (`acp_adapter/gateway_server.py` + `acp_adapter/permissions.py` + `tools/approval.py`) that:
  1. Emits `kind="execute"` **only** for actual shell command approvals (routing `protected_instruction_file` to `kind="edit"` and `mcp_elicitation` to `kind="other"`),
  2. Attaches exact `cwd` and sets a boolean `exactUnredacted: true` flag (omitting it or routing to host-only whenever `redact_sensitive_text(command) != command`),
  3. Require `cwd !== null` and `exactUnredacted === true` in `buildManagedAcpCommandApprovalMark`, then re-run W1c against the live `acp_adapter.managed` binary.
- Personal RD-7 remains 100% untouched either way.
