/**
 * REQ-SPACE-WORK-SPLIT-01 Phase 2 — Wave W1b test suite: loopback identity/countersign/erasure,
 * Company Door `/atum/company/v1/*`, G-ACP HOLD (`allowOnce: false`), iOS diff refusal, and frozen vectors.
 */
// oxlint-disable effecttsgo/node-builtin-import, effecttsgo/global-fetch-in-effect -- These fixtures sign requests and send them over real loopback HTTP.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as EffectNodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  EnvironmentId,
  MessageId,
  NodeId,
  ProjectId,
  ProviderDriverKind,
  ProviderInstanceId,
  ProviderThreadId,
  RunId,
  RuntimeRequestId,
  ThreadId,
  TurnItemId,
  type CompanyWorkActor,
  type ManagedPolicyDocument,
  type OrchestrationV2AppThread,
  type OrchestrationV2ConversationMessage,
  type OrchestrationV2Run,
  type OrchestrationV2RuntimeRequest,
  type OrchestrationV2StoredEvent,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
} from "@t3tools/provider-acp/server/adapter";
import * as DateTime from "effect/DateTime";
import * as Deferred from "effect/Deferred";
import * as Effect from "effect/Effect";
import * as Fiber from "effect/Fiber";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Stream from "effect/Stream";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import * as SqlClient from "effect/sql/SqlClient";
import { describe, expect, it } from "@effect/vitest";

import * as ServerSecretStore from "../../auth/ServerSecretStore.ts";
import * as EnvironmentKeys from "../../cloud/environmentKeys.ts";
import { makeCompanySigningKey } from "./companySigningKey.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";
import * as Sqlite from "../../persistence/Sqlite.ts";
import { makeCompanyConnectorClient } from "./companyConnectorClient.ts";
import {
  makeCompanyDoorRawHandler,
  makeCompanyDoorRoutesLayer,
  makeCompanyLocalRoutesLayer,
} from "./companyDoorHttp.ts";
import {
  makeCompanyDoorService,
  makeRefCountedKeyLock,
  type CompanyDoorServiceDeps,
  type CompanyTurnDiffProvider,
} from "./companyDoorService.ts";
import {
  COMPANY_MODE_ENV_KEYS,
  computeCompanyProfileDigest,
  isCompanyDoorMountRequestedEnv,
  parseCompanyModeStartInputFromEnv,
  type CompanyModeActive,
} from "./companyMode.ts";
import {
  buildCompanyActionBytes,
  COMPANY_WORK_AUTH_SCHEME,
  COMPANY_WORK_CONTRACT,
  COMPANY_WORK_CONTRACT_HEADER,
  COMPANY_WORK_CONTRACT_HEADER_VALUE,
  COMPANY_WORK_DOOR_PREFIX,
  COMPANY_WORK_LIMITS,
  companyKeyIdFromSpkiDer,
  companySha256Hex,
  companyWorkSignedBytes,
  extractUnverifiedCompanyReadAssertion,
  normalizeCompanyEnvironmentKeyPem,
  parseReplyAction,
  verifyCompanyEnvironmentSignature,
  verifyCompanyJwkSignature,
  type CompanyWorkAuthority,
  type CompanyWorkClientKind,
  type CompanyWorkEcP256Jwk,
  type CompanyWorkRole,
} from "./companyProtocol.ts";
import {
  COMPANY_LOOPBACK_IDENTITY_PATH,
  evaluateCompanyHttpSurfaceGate,
  layerCompanyRemoteSurfaceMiddleware,
  startCompanyManagedTunnelIngress,
} from "./companyRemoteSurface.ts";
import { makeCompanyDoorStore } from "./companyStore.ts";
import { layerActive as layerCompanyModeActive } from "./companyMode.ts";
import { CompanyQueueFullError } from "./companyStartGate.ts";

const COMPANY_ID = "c1111111-1111-4111-8111-111111111111";
const DESIGNATION_ID = "c3333333-3333-4333-8333-333333333333";
const HOME_ID = "c4444444-4444-4444-8444-444444444444";
const HOST_ID = "c5555555-5555-4555-8555-555555555551";
const ENV_ID = "c7777777-7777-4777-8777-777777777777";
const DESKTOP_CLIENT_ID = "c6666666-6666-4666-8666-666666666661";
const IOS_CLIENT_ID = "c6666666-6666-4666-8666-666666666662";
const ALICE_REF = "mref_alice_company_work_test_00000000000001";
const BOB_REF = "mref_bob_company_work_test_0000000000000002";
const CONNECTOR_TOKEN = "cw-local-connector-secret-token-w1b";
const BOUND_PROJECT_ID = ProjectId.make("proj_company_01");
const OTHER_PROJECT_ID = ProjectId.make("proj_other_99");
const THREAD_ID = ThreadId.make("thr_company_01");
const OTHER_THREAD_ID = ThreadId.make("thr_foreign_99");
const ACTIVE_RUN_ID = RunId.make("run_cw_01");
const APPROVAL_REQ_ID = RuntimeRequestId.make("req_cw_01");
const APPROVAL_REQ_NO_EVIDENCE_ID = RuntimeRequestId.make("req_cw_02");
const QUESTION_REQ_ID = RuntimeRequestId.make("req_cw_q_01");
const NOW_SEC = 1_797_200_010;
const NOW_MS = NOW_SEC * 1_000;

const VALID_COMPANY_PROFILE: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Acme Corp",
  limits: {
    maxRuntimeMode: "approval-required",
    webhookTasks: false,
    browserCookieImport: false,
    previewTunnel: false,
    providers: {
      allowedDrivers: [ProviderDriverKind.make("acpRegistry")],
    },
  },
};

function makeTestP256KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ec", {
    namedCurve: "prime256v1",
  });
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const jwkRaw = publicKey.export({ format: "jwk" }) as { x: string; y: string };
  const jwk: CompanyWorkEcP256Jwk = { kty: "EC", crv: "P-256", x: jwkRaw.x, y: jwkRaw.y };
  const jkt = companyKeyIdFromSpkiDer(spkiDer);
  const sign = (bytes: Uint8Array): string =>
    NodeCrypto.sign("sha256", bytes, { key: privateKey, dsaEncoding: "ieee-p1363" }).toString(
      "base64url",
    );
  return { jwk, jkt, spkiDer, sign };
}

function makeTestEd25519KeyPair() {
  const { publicKey, privateKey } = NodeCrypto.generateKeyPairSync("ed25519");
  const spkiDer = publicKey.export({ type: "spki", format: "der" }) as Buffer;
  const pem = normalizeCompanyEnvironmentKeyPem(
    publicKey.export({ type: "spki", format: "pem" }).toString(),
  );
  const kid = companyKeyIdFromSpkiDer(spkiDer);
  const signJwt = (payload: Record<string, unknown>, typ = "atum-company-work+jwt"): string => {
    const headerPart = Buffer.from(JSON.stringify({ alg: "EdDSA", typ, kid }), "utf8").toString(
      "base64url",
    );
    const payloadPart = Buffer.from(JSON.stringify(payload), "utf8").toString("base64url");
    const sig = NodeCrypto.sign(
      null,
      Buffer.from(`${headerPart}.${payloadPart}`, "ascii"),
      privateKey,
    ).toString("base64url");
    return `${headerPart}.${payloadPart}.${sig}`;
  };
  const signDigest = (digest: Uint8Array): string =>
    NodeCrypto.sign(null, digest, privateKey).toString("base64url");
  return { pem, kid, signJwt, signDigest };
}

function makeReadAssertionJwt(
  platformKey: ReturnType<typeof makeTestEd25519KeyPair>,
  clientKey: ReturnType<typeof makeTestP256KeyPair>,
  overrides: {
    readonly sub?: string;
    readonly authority?: CompanyWorkAuthority;
    readonly clientKind?: CompanyWorkClientKind;
    readonly clientId?: string;
    readonly typ?: string;
    readonly space?: string;
    readonly purpose?: string;
    readonly exp?: number;
  } = {},
): string {
  return platformKey.signJwt(
    {
      iss: "https://api.atum.test",
      aud: `atum-company-work:${HOST_ID}`,
      sub: overrides.sub ?? ALICE_REF,
      iat: NOW_SEC - 10,
      exp: overrides.exp ?? NOW_SEC + 50,
      jti: NodeCrypto.randomUUID(),
      space: overrides.space ?? "company",
      purpose: overrides.purpose ?? "read",
      company: COMPANY_ID,
      cgen: 41,
      inc: 3,
      host: { id: HOST_ID, epoch: 3, link: 12 },
      designation: { id: DESIGNATION_ID, epoch: 2, agen: 5 },
      env: ENV_ID,
      authority: overrides.authority ?? "reply",
      client: {
        kind: overrides.clientKind ?? "desktop",
        id:
          overrides.clientId ??
          (overrides.clientKind === "ios" ? IOS_CLIENT_ID : DESKTOP_CLIENT_ID),
        epoch: 4,
        jkt: clientKey.jkt,
      },
    },
    overrides.typ ?? "atum-company-work+jwt",
  );
}

function makeTicketJwt(
  platformKey: ReturnType<typeof makeTestEd25519KeyPair>,
  clientKey: ReturnType<typeof makeTestP256KeyPair>,
  input: {
    readonly purpose: "Reply" | "Deny" | "Stop" | "AllowOnce" | "Answer";
    readonly ticketId: string;
    readonly actionId: string;
    readonly actionDigest: string;
    readonly sub?: string;
    readonly role?: CompanyWorkRole;
    readonly authority?: "reply" | "approve";
    readonly clientKind?: CompanyWorkClientKind;
    readonly keyPurpose?: "identity" | "approval";
  },
): string {
  const sub = input.sub ?? ALICE_REF;
  const authority = input.authority ?? "reply";
  const clientKind = input.clientKind ?? "desktop";
  return platformKey.signJwt({
    iss: "https://api.atum.test",
    aud: `atum-company-work:${HOST_ID}`,
    sub,
    iat: NOW_SEC - 10,
    exp: NOW_SEC + 110,
    jti: NodeCrypto.randomUUID(),
    space: "company",
    purpose: input.purpose,
    company: COMPANY_ID,
    cgen: 41,
    inc: 3,
    host: { id: HOST_ID, epoch: 3, link: 12 },
    designation: { id: DESIGNATION_ID, epoch: 2, agen: 5 },
    env: ENV_ID,
    authority,
    client: {
      kind: clientKind,
      id: clientKind === "ios" ? IOS_CLIENT_ID : DESKTOP_CLIENT_ID,
      epoch: 4,
      jkt: clientKey.jkt,
    },
    act: {
      ticket: input.ticketId,
      actionId: input.actionId,
      digest: input.actionDigest,
    },
    actor: {
      ref: sub,
      role: input.role ?? "member",
      authority,
    },
    cnf: {
      purpose: input.keyPurpose ?? "identity",
      jkt: clientKey.jkt,
      jwk: clientKey.jwk,
    },
    stampedAt: "2026-12-14T01:00:00Z",
  });
}

function makeActionCommon(
  clientKey: ReturnType<typeof makeTestP256KeyPair>,
  overrides: {
    readonly actionId?: string;
    readonly clientKind?: CompanyWorkClientKind;
    readonly keyPurpose?: "identity" | "approval";
    readonly iat?: number;
    readonly exp?: number;
  } = {},
) {
  const iat = overrides.iat ?? NOW_SEC - 10;
  const exp = overrides.exp ?? iat + 120;
  const clientKind = overrides.clientKind ?? "desktop";
  return {
    actionId: overrides.actionId ?? NodeCrypto.randomUUID(),
    company: COMPANY_ID,
    designation: { id: DESIGNATION_ID, epoch: 2, agen: 5 },
    host: { id: HOST_ID, epoch: 3, link: 12 },
    env: ENV_ID,
    cgen: 41,
    inc: 3,
    client: {
      id: clientKind === "ios" ? IOS_CLIENT_ID : DESKTOP_CLIENT_ID,
      epoch: 4,
      keyPurpose: overrides.keyPurpose ?? "identity",
      jkt: clientKey.jkt,
    },
    thread: String(THREAD_ID),
    iat,
    exp,
  };
}

interface TestHarnessState {
  threads: Map<string, OrchestrationV2AppThread>;
  runs: Map<string, Array<OrchestrationV2Run>>;
  messages: Map<string, Array<OrchestrationV2ConversationMessage>>;
  turnItems: Map<string, Array<OrchestrationV2TurnItem>>;
  runtimeRequests: Map<string, Array<OrchestrationV2RuntimeRequest>>;
  storedEvents: Map<string, Array<OrchestrationV2StoredEvent>>;
  prunedThrough: number;
  queueFullMode: boolean;
  sentReplies: Array<{ readonly text: string; readonly companyActor?: CompanyWorkActor }>;
  stoppedRuns: Array<{ readonly runId: string }>;
  respondedRequests: Array<{ readonly requestId: string; readonly decision?: string }>;
  settledTickets: Array<{ readonly ticketId: string; readonly hostReportedOutcome: string }>;
  redeemCalls: Array<{ readonly kind: string; readonly ticket: string }>;
  scopePollCalls: number;
  diffByOrdinal: Map<number, string>;
}

function createHarnessState(workspaceRoot: string): TestHarnessState {
  const nowUtc = DateTime.makeUnsafe(NOW_MS);
  const providerThreadId = ProviderThreadId.make("pthr_cw_01");
  const rootNodeId = NodeId.make("node_cw_01");
  const memberMsgId = MessageId.make("11111111-1111-4111-8111-111111111101");
  const ownerMsgId = MessageId.make("11111111-1111-4111-8111-111111111102");
  const assistantMsgId = MessageId.make("11111111-1111-4111-8111-111111111103");
  const queuedMsgId = MessageId.make("11111111-1111-4111-8111-111111111104");
  const withdrawnMsgId = MessageId.make("11111111-1111-4111-8111-111111111105");
  const queuedRunId = RunId.make("run_cw_queued");
  const withdrawnRunId = RunId.make("run_cw_withdrawn");

  const aliceActor: CompanyWorkActor = {
    ref: ALICE_REF,
    role: "member",
    authority: "reply",
    via: "desktop",
    ticket: "cb111111-1111-4111-8111-111111111111",
    stampedAt: "2026-12-14T01:00:00Z",
  };
  const bobActor: CompanyWorkActor = {
    ref: BOB_REF,
    role: "member",
    authority: "reply",
    via: "desktop",
    ticket: "cb111111-1111-4111-8111-111111111112",
    stampedAt: "2026-12-14T01:00:01Z",
  };

  const boundThread = {
    id: THREAD_ID,
    projectId: BOUND_PROJECT_ID,
    title: "Fix gateway hold settlement race",
    branch: "feat/settlement-fix",
    worktreePath: workspaceRoot,
    archivedAt: null,
    deletedAt: null,
    hidden: false,
    createdAt: nowUtc,
    updatedAt: nowUtc,
    companyBinding: { designation: DESIGNATION_ID, homeId: HOME_ID },
  } as unknown as OrchestrationV2AppThread;

  const foreignThread = {
    id: OTHER_THREAD_ID,
    projectId: OTHER_PROJECT_ID,
    title: "Personal secret thread",
    branch: "main",
    worktreePath: "/tmp/personal-other",
    archivedAt: null,
    deletedAt: null,
    hidden: false,
    createdAt: nowUtc,
    updatedAt: nowUtc,
  } as unknown as OrchestrationV2AppThread;

  const activeRun = {
    id: ACTIVE_RUN_ID,
    threadId: THREAD_ID,
    ordinal: 1,
    providerInstanceId: ProviderInstanceId.make(COMPANY_MANAGED_INSTANCE_ID),
    providerThreadId,
    userMessageId: memberMsgId,
    rootNodeId,
    status: "running",
    createdAt: nowUtc,
    updatedAt: nowUtc,
    companyBinding: { designation: DESIGNATION_ID, homeId: HOME_ID },
    companyDesignationEpoch: 2,
    companyActor: aliceActor,
  } as unknown as OrchestrationV2Run;

  const queuedRun = {
    id: queuedRunId,
    threadId: THREAD_ID,
    ordinal: 2,
    providerInstanceId: ProviderInstanceId.make(COMPANY_MANAGED_INSTANCE_ID),
    providerThreadId,
    userMessageId: queuedMsgId,
    rootNodeId,
    status: "queued",
    createdAt: nowUtc,
    updatedAt: nowUtc,
    companyActor: aliceActor,
  } as unknown as OrchestrationV2Run;

  const withdrawnRun = {
    id: withdrawnRunId,
    threadId: THREAD_ID,
    ordinal: 3,
    providerInstanceId: ProviderInstanceId.make(COMPANY_MANAGED_INSTANCE_ID),
    providerThreadId,
    userMessageId: withdrawnMsgId,
    rootNodeId,
    status: "cancelled",
    createdAt: nowUtc,
    updatedAt: nowUtc,
    companyActor: bobActor,
    companyWithdrawn: { reason: "funding_unavailable" },
  } as unknown as OrchestrationV2Run;

  const messages: Array<OrchestrationV2ConversationMessage> = [
    {
      id: ownerMsgId,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      role: "user",
      text: "Host local prompt.",
      attachments: [],
      createdAt: nowUtc,
      updatedAt: nowUtc,
      createdBy: "user",
      creationSource: "web",
    } as unknown as OrchestrationV2ConversationMessage,
    {
      id: memberMsgId,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      role: "user",
      text: "Please run pnpm test and share the summary.",
      attachments: [],
      createdAt: nowUtc,
      updatedAt: nowUtc,
      createdBy: "user",
      creationSource: "mobile",
      companyActor: aliceActor,
    } as unknown as OrchestrationV2ConversationMessage,
    {
      id: assistantMsgId,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      role: "assistant",
      text: "Running tests now.",
      attachments: [],
      createdAt: nowUtc,
      updatedAt: nowUtc,
      createdBy: "agent",
      creationSource: "provider",
    } as unknown as OrchestrationV2ConversationMessage,
    {
      id: queuedMsgId,
      threadId: THREAD_ID,
      runId: queuedRunId,
      role: "user",
      text: "Also verify pgTAP.",
      attachments: [],
      createdAt: nowUtc,
      updatedAt: nowUtc,
      createdBy: "user",
      creationSource: "mobile",
      companyActor: aliceActor,
    } as unknown as OrchestrationV2ConversationMessage,
    {
      id: withdrawnMsgId,
      threadId: THREAD_ID,
      runId: withdrawnRunId,
      role: "user",
      text: "Withdrawn reply from Bob.",
      attachments: [],
      createdAt: nowUtc,
      updatedAt: nowUtc,
      createdBy: "user",
      creationSource: "mobile",
      companyActor: bobActor,
    } as unknown as OrchestrationV2ConversationMessage,
  ];

  const turnItems: Array<OrchestrationV2TurnItem> = [
    {
      id: TurnItemId.make("ti_owner_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 1,
      status: "completed",
      startedAt: nowUtc,
      completedAt: nowUtc,
      updatedAt: nowUtc,
      type: "user_message",
      messageId: ownerMsgId,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_member_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 2,
      status: "completed",
      startedAt: nowUtc,
      completedAt: nowUtc,
      updatedAt: nowUtc,
      type: "user_message",
      messageId: memberMsgId,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_assistant_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 3,
      status: "completed",
      startedAt: nowUtc,
      completedAt: nowUtc,
      updatedAt: nowUtc,
      type: "assistant_message",
      messageId: assistantMsgId,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_queued_01"),
      threadId: THREAD_ID,
      runId: queuedRunId,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 4,
      status: "pending",
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
      type: "user_message",
      messageId: queuedMsgId,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_withdrawn_01"),
      threadId: THREAD_ID,
      runId: withdrawnRunId,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 5,
      status: "cancelled",
      startedAt: nowUtc,
      completedAt: nowUtc,
      updatedAt: nowUtc,
      type: "user_message",
      messageId: withdrawnMsgId,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_cmd_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 6,
      status: "running",
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
      type: "command_execution",
      command: "pnpm test",
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_approval_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 7,
      status: "waiting",
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
      type: "approval_request",
      requestId: APPROVAL_REQ_ID,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_approval_02"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 8,
      status: "waiting",
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
      type: "approval_request",
      requestId: APPROVAL_REQ_NO_EVIDENCE_ID,
    } as unknown as OrchestrationV2TurnItem,
    {
      id: TurnItemId.make("ti_question_01"),
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      nodeId: rootNodeId,
      providerThreadId,
      providerTurnId: null,
      nativeItemRef: null,
      parentItemId: null,
      ordinal: 9,
      status: "waiting",
      startedAt: nowUtc,
      completedAt: null,
      updatedAt: nowUtc,
      type: "user_input_request",
      requestId: QUESTION_REQ_ID,
      questions: [],
    } as unknown as OrchestrationV2TurnItem,
  ];

  const runtimeRequests: Array<OrchestrationV2RuntimeRequest> = [
    {
      id: APPROVAL_REQ_ID,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      kind: "command",
      status: "pending",
      createdAt: nowUtc,
      updatedAt: nowUtc,
      responseCapability: { type: "live" },
    } as unknown as OrchestrationV2RuntimeRequest,
    {
      id: APPROVAL_REQ_NO_EVIDENCE_ID,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      kind: "permission",
      status: "pending",
      createdAt: nowUtc,
      updatedAt: nowUtc,
      responseCapability: { type: "live" },
    } as unknown as OrchestrationV2RuntimeRequest,
    {
      id: QUESTION_REQ_ID,
      threadId: THREAD_ID,
      runId: ACTIVE_RUN_ID,
      kind: "user_input",
      status: "pending",
      createdAt: nowUtc,
      updatedAt: nowUtc,
      responseCapability: { type: "live" },
    } as unknown as OrchestrationV2RuntimeRequest,
  ];

  return {
    threads: new Map([
      [String(THREAD_ID), boundThread],
      [String(OTHER_THREAD_ID), foreignThread],
    ]),
    runs: new Map([[String(THREAD_ID), [activeRun, queuedRun, withdrawnRun]]]),
    messages: new Map([[String(THREAD_ID), messages]]),
    turnItems: new Map([[String(THREAD_ID), turnItems]]),
    runtimeRequests: new Map([[String(THREAD_ID), runtimeRequests]]),
    storedEvents: new Map([[String(THREAD_ID), []]]),
    prunedThrough: 0,
    queueFullMode: false,
    sentReplies: [],
    stoppedRuns: [],
    respondedRequests: [],
    settledTickets: [],
    redeemCalls: [],
    scopePollCalls: 0,
    diffByOrdinal: new Map([
      [
        1,
        "diff --git a/src/settlement.ts b/src/settlement.ts\n--- a/src/settlement.ts\n+++ b/src/settlement.ts\n@@ -1,2 +1,3 @@\n-old\n+new1\n+new2\n",
      ],
    ]),
  };
}

function startMockCompanyConnectorServer(
  state: TestHarnessState,
  options: { readonly scope?: number } = {},
) {
  return Effect.acquireRelease(
    Effect.callback<{ readonly server: NodeHttp.Server; readonly origin: string }>((resume) => {
      const server = NodeHttp.createServer(async (req, res) => {
        if (req.headers.authorization !== `Bearer ${CONNECTOR_TOKEN}`) {
          res.statusCode = 401;
          res.end(JSON.stringify({ error: "unauthorized" }));
          return;
        }
        const chunks: Array<Buffer> = [];
        for await (const chunk of req) {
          chunks.push(Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk as string));
        }
        const raw = Buffer.concat(chunks).toString("utf8");
        const body = raw.trim().length > 0 ? (JSON.parse(raw) as Record<string, unknown>) : {};

        if (req.url === "/company-admission" && req.method === "POST") {
          const assertion =
            (req.headers["x-atum-company-work-assertion"] as string | undefined) ??
            (body.assertion as string | undefined) ??
            "";
          const meta = extractUnverifiedCompanyReadAssertion(assertion);
          if (meta === null) {
            res.statusCode = 400;
            res.end(JSON.stringify({ error: "bad_signature" }));
            return;
          }
          if (NOW_SEC >= meta.exp) {
            res.statusCode = 401;
            res.end(JSON.stringify({ error: "expired" }));
            return;
          }
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              admitted: true,
              company: meta.company,
              designation: meta.designation,
              env: meta.env,
              sub: meta.sub,
              authority: meta.authority,
              client: meta.client,
              exp: meta.exp,
              scope: options.scope ?? 14,
            }),
          );
          return;
        }

        if (req.url?.startsWith("/company-scope?") && req.method === "GET") {
          state.scopePollCalls += 1;
          res.statusCode = 200;
          res.end(JSON.stringify({ scope: options.scope ?? 14, changed: false }));
          return;
        }

        if (req.url === "/company-redeem" && req.method === "POST") {
          const kind = String(body.kind ?? "");
          const ticket = String(body.ticket ?? "");
          state.redeemCalls.push({ kind, ticket });
          if (kind === "AllowOnce" || kind === "Answer") {
            res.statusCode = 403;
            res.end(JSON.stringify({ error: "kind_not_enabled" }));
            return;
          }
          const payloadPart = ticket.split(".")[1] ?? "";
          const claims = JSON.parse(Buffer.from(payloadPart, "base64url").toString("utf8")) as {
            act: { ticket: string; actionId: string; digest: string };
            actor: { ref: string; role: CompanyWorkRole; authority: "reply" | "approve" };
            client: { id: string };
          };
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              outcome: "redeemed",
              ticketId: claims.act.ticket,
              actionId: claims.act.actionId,
              kind,
              actor: claims.actor,
              redeemedAt: "2026-12-14T01:00:02Z",
              actionDigest: claims.act.digest,
              clientId: claims.client.id,
            }),
          );
          return;
        }

        if (req.url === "/company-ticket-settle" && req.method === "POST") {
          state.settledTickets.push({
            ticketId: String(body.ticketId ?? ""),
            hostReportedOutcome: String(body.hostReportedOutcome ?? ""),
          });
          res.statusCode = 200;
          res.end(
            JSON.stringify({
              ticketId: body.ticketId,
              settled: true,
              settledAt: "2026-12-14T01:00:03Z",
              hostReportedOutcome: body.hostReportedOutcome,
              hostReportedAt: body.hostReportedAt,
            }),
          );
          return;
        }

        res.statusCode = 404;
        res.end(JSON.stringify({ error: "unavailable" }));
      });
      server.listen(0, "127.0.0.1", () => {
        const addr = server.address();
        if (addr && typeof addr !== "string") {
          resume(Effect.succeed({ server, origin: `http://127.0.0.1:${addr.port}` }));
        }
      });
    }),
    ({ server }) =>
      Effect.callback<void>((resume) => {
        server.close(() => resume(Effect.void));
      }),
  );
}

const startTestCompanyDoorServer = (options: {
  readonly mountDoor: boolean;
  readonly withoutToken?: boolean;
  readonly state: TestHarnessState;
  readonly workspaceRoot: string;
  readonly connectorOrigin: string;
  readonly envKey: ReturnType<typeof makeTestEd25519KeyPair>;
}) =>
  Effect.gen(function* () {
    const sqlCtx = yield* Layer.build(Sqlite.layerMemory);
    const sql = sqlCtx.mapUnsafe.get(SqlClient.SqlClient.key) as SqlClient.SqlClient;
    const companyStore = yield* makeCompanyDoorStore.pipe(
      Effect.provideService(SqlClient.SqlClient, sql),
    );

    const profileDigest = computeCompanyProfileDigest(VALID_COMPANY_PROFILE);
    const active: CompanyModeActive = {
      companyId: COMPANY_ID,
      designation: { id: DESIGNATION_ID, epoch: 2 },
      homeId: HOME_ID,
      binding: { designation: DESIGNATION_ID, homeId: HOME_ID },
      boundProjectId: BOUND_PROJECT_ID,
      workspaceRoot: options.workspaceRoot,
      trustedLaunch: {
        instanceId: COMPANY_MANAGED_INSTANCE_ID,
        driver: COMPANY_MANAGED_DRIVER_KIND,
        commandPath: "/usr/bin/python3",
        commandArgs: ["-m", "acp_adapter.managed"],
        environment: { PATH: "/usr/bin:/bin" },
      },
      profileDigest,
      effectivePolicyDocument: VALID_COMPANY_PROFILE,
      mountDoor: options.mountDoor,
      connectorUrl: options.mountDoor ? options.connectorOrigin : undefined,
      connectorToken: CONNECTOR_TOKEN,
    };

    const connector = makeCompanyConnectorClient({
      connectorUrl: options.mountDoor ? options.connectorOrigin : undefined,
      connectorToken: CONNECTOR_TOKEN,
      now: () => NOW_MS,
      admissionCacheTtlMs: 0,
    });

    const { state } = options;
    const nowUtc = DateTime.makeUnsafe(NOW_MS);

    const projectionStore = {
      listActiveThreads: (projectId?: ProjectId) =>
        Effect.succeed(
          [...state.threads.values()]
            .filter((t) => projectId === undefined || t.projectId === projectId)
            .map((t) => ({
              id: t.id,
              projectId: t.projectId,
              title: t.title,
              updatedAt: t.updatedAt,
            })),
        ),
      findThread: (threadId: ThreadId) =>
        Effect.succeed(state.threads.get(String(threadId)) ?? null),
      getTimelinePage: (
        threadId: ThreadId,
        input: { itemId?: TurnItemId; beforePosition?: number; limit: number },
      ) => {
        const items = (state.turnItems.get(threadId) ?? []).map((item, position) => ({
          position,
          sourceThreadId: threadId,
          sourceItemId: item.id,
          item,
        }));
        return Effect.succeed({
          items: input.itemId
            ? items.filter((row) => row.sourceItemId === input.itemId)
            : items.slice(0, input.beforePosition).slice(-input.limit),
        });
      },
      getThreadRecords: (threadId: ThreadId) =>
        Effect.succeed({
          thread: state.threads.get(String(threadId)),
          runs: state.runs.get(String(threadId)) ?? [],
          messages: state.messages.get(String(threadId)) ?? [],
          turnItems: state.turnItems.get(String(threadId)) ?? [],
          runtimeRequests: state.runtimeRequests.get(String(threadId)) ?? [],
        }),
      getRuntimeResponseContext: (threadId: ThreadId, requestId: RuntimeRequestId) =>
        Effect.sync(() => {
          const req = (state.runtimeRequests.get(String(threadId)) ?? []).find(
            (r) => r.id === requestId,
          );
          const item = (state.turnItems.get(String(threadId)) ?? []).find(
            (ti) =>
              (ti.type === "approval_request" || ti.type === "user_input_request") &&
              ti.requestId === requestId,
          );
          return req && item ? { request: req, item } : null;
        }),
    } as unknown as CompanyDoorServiceDeps["projectionStore"];

    const projectStore = {
      get: (projectId: ProjectId) =>
        Effect.sync(() => {
          if (projectId === BOUND_PROJECT_ID) {
            return Option.some({
              projectId: BOUND_PROJECT_ID,
              title: "atum-platform",
              workspaceRoot: options.workspaceRoot,
            });
          }
          if (projectId === OTHER_PROJECT_ID) {
            return Option.some({
              projectId: OTHER_PROJECT_ID,
              title: "personal-repo",
              workspaceRoot: "/tmp/personal-other",
            });
          }
          return Option.none();
        }),
    } as unknown as CompanyDoorServiceDeps["projectStore"];

    const threadManagement = {
      getThreadSnapshotWindow: (threadId: ThreadId, { rowLimit }: { rowLimit: number }) =>
        Effect.sync(() => {
          const thread = state.threads.get(String(threadId));
          if (!thread) return null;
          const projection = {
            thread,
            runs: state.runs.get(String(threadId)) ?? [],
            messages: state.messages.get(String(threadId)) ?? [],
            turnItems: (state.turnItems.get(String(threadId)) ?? []).slice(-rowLimit),
            visibleTurnItems: (state.turnItems.get(String(threadId)) ?? [])
              .slice(-rowLimit)
              .map((item, idx) => ({
                id: `vis:${item.id}`,
                sourceThreadId: threadId,
                sourceItemId: item.id,
                ordinal: idx + 1,
                item,
              })),
            runtimeRequests: state.runtimeRequests.get(String(threadId)) ?? [],
            providerThreads: [],
            providerTurns: [],
            checkpoints: [],
            nodes: [],
            plans: [],
            contextHandoffs: [],
            subagents: [],
            delegatedTasks: [],
            peerLinks: [],
            artifacts: [],
            backgroundTasks: [],
          } as unknown as OrchestrationV2ThreadProjection;
          return { projection, snapshotSequence: 40 };
        }),
      sendToThread: (input: {
        readonly threadId: ThreadId;
        readonly messageId: MessageId;
        readonly text: string;
        readonly companyActor?: CompanyWorkActor;
      }) => {
        if (state.queueFullMode) {
          return Effect.fail(
            new CompanyQueueFullError({
              code: "queue_full",
              status: 429,
              scope: "thread",
              limit: 8,
              current: 8,
              threadId: String(input.threadId),
            }),
          );
        }
        state.sentReplies.push({
          text: input.text,
          ...(input.companyActor !== undefined ? { companyActor: input.companyActor } : {}),
        });
        const newRunId = RunId.make(`run_reply_${state.sentReplies.length}`);
        const newRun = {
          id: newRunId,
          threadId: input.threadId,
          status: "queued",
          companyActor: input.companyActor,
        } as unknown as OrchestrationV2Run;
        const storedEvent = {
          sequence: 41,
          event: {
            type: "run.created",
            occurredAt: nowUtc,
            payload: newRun,
          },
        } as unknown as OrchestrationV2StoredEvent;
        return Effect.succeed({
          dispatch: { storedEvents: [storedEvent] },
          message: { id: input.messageId, createdAt: nowUtc },
          run: newRun,
          turnItem: null,
          delivery: "queued" as const,
        });
      },
      interruptThread: (input: { readonly threadId: ThreadId; readonly runId?: RunId }) => {
        const runs = state.runs.get(String(input.threadId)) ?? [];
        const target = runs.find((r) => r.id === input.runId);
        if (!target || (target.status !== "running" && target.status !== "waiting")) {
          return Effect.succeed({ type: "no_active_run" as const });
        }
        (target as { status: string }).status = "interrupted";
        state.stoppedRuns.push({ runId: String(target.id) });
        return Effect.succeed({
          type: "interrupt_requested" as const,
          run: target,
          dispatch: { storedEvents: [] },
        });
      },
      dispatch: (command: {
        readonly type: string;
        readonly threadId: ThreadId;
        readonly requestId: RuntimeRequestId;
        readonly decision?: string;
      }) => {
        if (command.type === "runtime-request.respond") {
          const reqs = state.runtimeRequests.get(String(command.threadId)) ?? [];
          const target = reqs.find((r) => r.id === command.requestId);
          if (target && target.status === "pending") {
            (target as { status: string; decision?: string | undefined }).status = "resolved";
            (target as { status: string; decision?: string | undefined }).decision =
              command.decision;
            state.respondedRequests.push({
              requestId: String(command.requestId),
              ...(command.decision !== undefined ? { decision: command.decision } : {}),
            });
            const storedEvent = {
              sequence: 42,
              event: {
                type: "runtime-request.updated",
                occurredAt: nowUtc,
                payload: target,
              },
            } as unknown as OrchestrationV2StoredEvent;
            return Effect.succeed({ storedEvents: [storedEvent] });
          }
        }
        return Effect.fail("request_already_resolved" as const);
      },
      streamStoredEventsFrom: () => Stream.empty,
    } as unknown as CompanyDoorServiceDeps["threadManagement"];

    const orchestrator = {} as unknown as CompanyDoorServiceDeps["orchestrator"];
    const commandReceipts = {
      getByCommandId: () => Effect.succeedNone,
    } as unknown as CompanyDoorServiceDeps["commandReceipts"];
    const eventSink = {
      readByCommandId: () => Stream.empty,
    } as unknown as CompanyDoorServiceDeps["eventSink"];
    const applicationEvents = {
      prunedThroughSequence: Effect.sync(() => state.prunedThrough),
      latestAgentSequence: (threadId: ThreadId) =>
        Effect.sync(() => {
          const list = state.storedEvents.get(String(threadId)) ?? [];
          return list.at(-1)?.sequence ?? 40;
        }),
      readAgentEvents: (query: { readonly threadId: ThreadId; readonly afterSequence: number }) =>
        Stream.fromIterable(
          (state.storedEvents.get(String(query.threadId)) ?? []).filter(
            (e) => e.sequence > query.afterSequence,
          ),
        ),
    } as unknown as CompanyDoorServiceDeps["applicationEvents"];
    const serverSettings = {
      getSettings: Effect.succeed(DEFAULT_SERVER_SETTINGS),
    } as unknown as CompanyDoorServiceDeps["serverSettings"];
    const serverEnvironment = {
      getEnvironmentId: Effect.succeed(EnvironmentId.make(ENV_ID)),
    } as unknown as CompanyDoorServiceDeps["serverEnvironment"];
    const environmentSigningKey = {
      publicKey: options.envKey.pem,
      sign: () => Effect.succeed("unused"),
      signDigest: (digest: Uint8Array) => Effect.succeed(options.envKey.signDigest(digest)),
    } as unknown as CompanyDoorServiceDeps["environmentSigningKey"];
    const turnDiffProvider: CompanyTurnDiffProvider = {
      getTurnDiff: ({ ordinal }) =>
        Effect.sync(() => {
          const diffText = state.diffByOrdinal.get(ordinal);
          return diffText === undefined ? null : { diffText };
        }),
    };

    const door = yield* makeCompanyDoorService({
      active,
      connector,
      companyStore,
      threadManagement,
      orchestrator,
      projectionStore,
      projectStore,
      commandReceipts,
      eventSink,
      applicationEvents,
      serverSettings,
      sql,
      serverEnvironment,
      environmentSigningKey,
      turnDiffProvider,
      now: () => NOW_MS,
    });

    const routesLayer = Layer.mergeAll(
      makeCompanyLocalRoutesLayer({
        door,
        connectorToken: options.withoutToken ? undefined : CONNECTOR_TOKEN,
      }),
      options.mountDoor ? makeCompanyDoorRoutesLayer({ door }) : Layer.empty,
      layerCompanyRemoteSurfaceMiddleware,
    ).pipe(Layer.provide(layerCompanyModeActive(active)));

    // Production also serves the web shell for otherwise unmatched GETs.
    const withShell = Layer.merge(
      routesLayer,
      HttpRouter.add("GET", "*", Effect.succeed(HttpServerResponse.text("shell"))),
    );
    const serverLayer = HttpRouter.serve(withShell, { disableLogger: true }).pipe(
      Layer.provideMerge(
        NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 }),
      ),
    );
    const ctx = yield* Layer.build(serverLayer);
    const httpServer = ctx.mapUnsafe.get(
      HttpServer.HttpServer.key,
    ) as HttpServer.HttpServer["Service"];
    const addr = httpServer.address;
    if (typeof addr === "string" || !("port" in addr)) {
      throw new Error("expected TCP address");
    }
    return {
      origin: `http://127.0.0.1:${addr.port}`,
      door,
      active,
      companyStore,
    };
  });

describe("W1b Deliverable 1 — Durable company keypair (0600), mountDoor flag, & loopback host control routes", () => {
  it.live(
    "persists durable UUID environmentId and Ed25519 keypair (0600 private key) across restarts inside company home",
    () =>
      Effect.gen(function* () {
        const companyHome = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-cw-w1b-id-"));
        const bootIdentity = () => {
          const configLayer = ServerConfig.layerTest(companyHome, companyHome);
          const baseLayer = Layer.mergeAll(
            ServerEnvironment.layerIdentity,
            EnvironmentKeys.layer,
          ).pipe(
            Layer.provideMerge(ServerSecretStore.layer),
            Layer.provide(configLayer),
            Layer.provideMerge(EffectNodeCrypto.layer),
            Layer.provide(NodeServices.layer),
          );
          return Effect.gen(function* () {
            const envId = yield* ServerEnvironment.ServerEnvironmentIdentity.pipe(
              Effect.flatMap((s) => s.getEnvironmentId),
            );
            const signingKey = yield* makeCompanySigningKey;
            const digest = companySha256Hex("host-statement-canonical-bytes");
            const sig = yield* signingKey.signDigest(Buffer.from(digest, "hex"));
            return {
              environmentId: String(envId),
              environmentKeyPem: normalizeCompanyEnvironmentKeyPem(signingKey.publicKey),
              digest,
              sig,
            };
          }).pipe(Effect.provide(baseLayer));
        };

        const first = yield* bootIdentity();
        const second = yield* bootIdentity();
        expect(second.environmentId).toBe(first.environmentId);
        expect(second.environmentKeyPem).toBe(first.environmentKeyPem);
        expect(
          verifyCompanyEnvironmentSignature(
            first.environmentKeyPem,
            Buffer.from(first.digest, "hex"),
            first.sig,
          ),
        ).toBe(true);

        // Verify keypair file mode is strictly 0600 on disk inside the company home.
        const keyFile = NodePath.join(
          companyHome,
          "userdata",
          "secrets",
          "cloud-link-ed25519-key-pair.bin",
        );
        expect(NodeFS.existsSync(keyFile)).toBe(true);
        const mode = NodeFS.statSync(keyFile).mode & 0o777;
        expect(mode).toBe(0o600);
      }),
  );

  it.effect(
    "parses mountDoor from ATUM_COMPANY_WORK_DOOR and ATUM_COMPANY_MOUNT_DOOR (fail-closed default false)",
    () =>
      Effect.gen(function* () {
        expect(isCompanyDoorMountRequestedEnv({})).toBe(false);
        expect(isCompanyDoorMountRequestedEnv({ [COMPANY_MODE_ENV_KEYS.mountDoor]: "0" })).toBe(
          false,
        );
        expect(isCompanyDoorMountRequestedEnv({ [COMPANY_MODE_ENV_KEYS.mountDoor]: "false" })).toBe(
          false,
        );
        expect(isCompanyDoorMountRequestedEnv({ [COMPANY_MODE_ENV_KEYS.mountDoor]: "1" })).toBe(
          true,
        );
        expect(
          isCompanyDoorMountRequestedEnv({ [COMPANY_MODE_ENV_KEYS.mountDoorAlias]: "true" }),
        ).toBe(true);

        const unmounted = yield* parseCompanyModeStartInputFromEnv({
          ATUM_COMPANY_MODE: "1",
          ATUM_COMPANY_ID: COMPANY_ID,
          ATUM_COMPANY_DESIGNATION_ID: DESIGNATION_ID,
          ATUM_COMPANY_DESIGNATION_EPOCH: "2",
          ATUM_COMPANY_HOME_ID: HOME_ID,
          ATUM_COMPANY_WORKSPACE_ROOT: NodeOS.tmpdir(),
          ATUM_COMPANY_LAUNCH_COMMAND_PATH: "/usr/bin/python3",
          ATUM_COMPANY_LAUNCH_COMMAND_ARGS_JSON: "[]",
          ATUM_COMPANY_LAUNCH_ENV_JSON: "{}",
          ATUM_COMPANY_WORK_DOOR: "0",
          ATUM_CONNECTOR_TOKEN: "personal-only",
          ATUM_CONNECTOR_URL: "http://127.0.0.1:18000",
        });
        expect(unmounted?.mountDoor).toBe(false);
        expect(unmounted?.connectorToken).toBeUndefined();
        expect(unmounted?.connectorUrl).toBeUndefined();

        const mounted = yield* parseCompanyModeStartInputFromEnv({
          ATUM_COMPANY_MODE: "1",
          ATUM_COMPANY_ID: COMPANY_ID,
          ATUM_COMPANY_DESIGNATION_ID: DESIGNATION_ID,
          ATUM_COMPANY_DESIGNATION_EPOCH: "2",
          ATUM_COMPANY_HOME_ID: HOME_ID,
          ATUM_COMPANY_WORKSPACE_ROOT: NodeOS.tmpdir(),
          ATUM_COMPANY_LAUNCH_COMMAND_PATH: "/usr/bin/python3",
          ATUM_COMPANY_LAUNCH_COMMAND_ARGS_JSON: "[]",
          ATUM_COMPANY_LAUNCH_ENV_JSON: "{}",
          ATUM_COMPANY_WORK_DOOR: "1",
        });
        expect(mounted?.mountDoor).toBe(true);
      }),
  );

  it.live(
    "serves loopback /local/identity, /identity, /local/countersign, /local/member-erased even when mountDoor=false, and 404s all external door routes + tunnel requests",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-cw-w1b-ws-"));
        const state = createHarnessState(workspaceRoot);
        const envKey = makeTestEd25519KeyPair();
        const platformKey = makeTestEd25519KeyPair();
        const clientKey = makeTestP256KeyPair();
        const mockConnector = yield* startMockCompanyConnectorServer(state);
        const srv = yield* startTestCompanyDoorServer({
          mountDoor: false,
          state,
          workspaceRoot,
          connectorOrigin: mockConnector.origin,
          envKey,
        });

        // 1. Missing/wrong bearer -> 401 on /local/*
        const unauthId = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/identity`),
        );
        expect(unauthId.status).toBe(401);

        // 2. Valid loopback GET /atum/company/v1/local/identity matches Desktop readCompanyChildIdentity
        const idResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/identity`, {
            headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
          }),
        );
        expect(idResp.status).toBe(200);
        const idBody = (yield* Effect.promise(() => idResp.json())) as {
          environmentId: string;
          environmentKeyPem: string;
          reportedProfileDigest: string;
          profileDigest: string;
        };
        expect(idBody.environmentId).toBe(ENV_ID);
        expect(idBody.environmentKeyPem).toBe(envKey.pem);
        expect(idBody.reportedProfileDigest).toBe(srv.active.profileDigest);
        expect(idBody.profileDigest).toBe(srv.active.profileDigest);

        // W1a compatibility alias GET /atum/company/v1/identity returns identical identity payload.
        const aliasResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_LOOPBACK_IDENTITY_PATH}`, {
            headers: { authorization: `Bearer ${CONNECTOR_TOKEN}` },
          }),
        );
        expect(aliasResp.status).toBe(200);
        expect(yield* Effect.promise(() => aliasResp.json())).toEqual(idBody);

        // 3. Valid loopback POST /atum/company/v1/local/countersign
        const digestHex = companySha256Hex("statement-bytes-to-countersign");
        const csResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/countersign`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${CONNECTOR_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ digestSha256: digestHex }),
          }),
        );
        expect(csResp.status).toBe(200);
        const csBody = (yield* Effect.promise(() => csResp.json())) as { environmentSig: string };
        expect(
          verifyCompanyEnvironmentSignature(
            idBody.environmentKeyPem,
            Buffer.from(digestHex, "hex"),
            csBody.environmentSig,
          ),
        ).toBe(true);

        // Bad hex -> 400
        const badCs = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/countersign`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${CONNECTOR_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ digestSha256: "not-a-sha256" }),
          }),
        );
        expect(badCs.status).toBe(400);

        // 4. Valid loopback POST /atum/company/v1/local/member-erased
        const eraseResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/member-erased`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${CONNECTOR_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ memberRef: ALICE_REF }),
          }),
        );
        expect(eraseResp.status).toBe(200);
        expect(yield* Effect.promise(() => eraseResp.json())).toEqual({ ok: true });
        expect(yield* srv.companyStore.isMemberErased(ALICE_REF)).toBe(true);

        // 5. Tunnel/forwarded headers to ALL /local/* routes MUST return 404 (even with valid bearer!).
        for (const path of [
          `${COMPANY_WORK_DOOR_PREFIX}/local/identity`,
          `${COMPANY_WORK_DOOR_PREFIX}/local/countersign`,
          `${COMPANY_WORK_DOOR_PREFIX}/local/member-erased`,
          COMPANY_LOOPBACK_IDENTITY_PATH,
        ]) {
          const tunneled = yield* Effect.promise(() =>
            fetch(`${srv.origin}${path}`, {
              method: path.endsWith("identity") ? "GET" : "POST",
              headers: {
                authorization: `Bearer ${CONNECTOR_TOKEN}`,
                "cf-ray": "ray-123",
                "content-type": "application/json",
              },
              ...(path.endsWith("identity") ? {} : { body: "{}" }),
            }),
          );
          expect(tunneled.status).toBe(404);
        }

        // 6. When mountDoor=false, ALL external Company Door routes MUST return 404!
        const readJwt = makeReadAssertionJwt(platformKey, clientKey);
        for (const externalPath of [
          `${COMPANY_WORK_DOOR_PREFIX}/status`,
          `${COMPANY_WORK_DOOR_PREFIX}/threads?group=recent`,
          `${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}`,
          `${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/turns/1/diff`,
        ]) {
          const resp = yield* Effect.promise(() =>
            fetch(`${srv.origin}${externalPath}`, {
              headers: {
                [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
                authorization: `${COMPANY_WORK_AUTH_SCHEME} ${readJwt}`,
              },
            }),
          );
          expect(resp.status).toBe(404);
        }
        const proxied = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_LOOPBACK_IDENTITY_PATH}`, {
            headers: { via: "1.1 proxy", authorization: `Bearer ${CONNECTOR_TOKEN}` },
          }),
        );
        expect(proxied.status).toBe(404);
        expect(state.scopePollCalls).toBe(0);
        const unconfigured = yield* startTestCompanyDoorServer({
          mountDoor: false,
          withoutToken: true,
          state,
          workspaceRoot,
          connectorOrigin: mockConnector.origin,
          envKey,
        });
        const alias = yield* Effect.promise(() =>
          fetch(`${unconfigured.origin}${COMPANY_LOOPBACK_IDENTITY_PATH}`),
        );
        expect(alias.status).toBe(401);
      }).pipe(Effect.scoped),
  );
});

describe("W1b Deliverable 2 — Company Door /atum/company/v1/* (reads, Reply, Stop, Deny, G-ACP HOLD, Diff, Erasure)", () => {
  it("requires plain action records, exact nested fields and safe counters", () => {
    const action = {
      ...makeActionCommon(makeTestP256KeyPair()),
      messageId: NodeCrypto.randomUUID(),
      textSha256: companySha256Hex("Reply"),
    };
    expect(parseReplyAction(action)).toEqual(action);
    for (const key of ["host", "client", "designation"] as const) {
      const record = action[key];
      expect(parseReplyAction({ ...action, [key]: Object.assign(new Map(), record) })).toBeNull();
      expect(parseReplyAction({ ...action, [key]: { ...record, extra: true } })).toBeNull();
      expect(parseReplyAction({ ...action, [key]: { ...record, epoch: 2 ** 53 } })).toBeNull();
    }
  });

  it.live(
    "enforces headers, cross-surface auth isolation, single-project isolation, member-erasure redaction, cursors, and Personal /atum/phone/v1/* 404",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "atum-cw-w1b-door-"),
        );
        const state = createHarnessState(workspaceRoot);
        const envKey = makeTestEd25519KeyPair();
        const platformKey = makeTestEd25519KeyPair();
        const clientKey = makeTestP256KeyPair();
        const mockConnector = yield* startMockCompanyConnectorServer(state);
        const srv = yield* startTestCompanyDoorServer({
          mountDoor: true,
          state,
          workspaceRoot,
          connectorOrigin: mockConnector.origin,
          envKey,
        });

        const desktopJwt = makeReadAssertionJwt(platformKey, clientKey, {
          authority: "reply",
          clientKind: "desktop",
        });
        const readOnlyJwt = makeReadAssertionJwt(platformKey, clientKey, {
          authority: "read",
          clientKind: "desktop",
        });
        const phoneTypJwt = makeReadAssertionJwt(platformKey, clientKey, {
          typ: "atum-work-phone+jwt",
          space: "personal",
        });

        // Personal Work phone door MUST stay 404 in company mode.
        const phoneDoorResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}/atum/phone/v1/threads?group=recent`),
        );
        expect(phoneDoorResp.status).toBe(404);

        // Missing contract header -> 426 contract_unsupported.
        const noContract = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/status`, {
            headers: { authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}` },
          }),
        );
        expect(noContract.status).toBe(426);
        expect(yield* Effect.promise(() => noContract.json())).toEqual({
          error: "contract_unsupported",
        });

        // Wrong auth scheme (AtumWorkPhone / Bearer) -> 403 authority_changed.
        const wrongScheme = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/status`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `AtumWorkPhone ${desktopJwt}`,
            },
          }),
        );
        expect(wrongScheme.status).toBe(403);

        // Cross-surface RD-7 JWT (`atum-work-phone+jwt`) rejected fail-closed!
        const crossTyp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/status`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${phoneTypJwt}`,
            },
          }),
        );
        expect(crossTyp.status).toBe(400);
        expect(yield* Effect.promise(() => crossTyp.json())).toEqual({ error: "bad_signature" });

        // GET /status -> exact door.status.response shape (`allowOnce: false`).
        const statusResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/status`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        expect(statusResp.status).toBe(200);
        const statusBody = (yield* Effect.promise(() => statusResp.json())) as Record<
          string,
          unknown
        >;
        expect(statusBody.contract).toBe(COMPANY_WORK_CONTRACT);
        expect(statusBody.company).toBe(COMPANY_ID);
        expect(statusBody.env).toBe(ENV_ID);
        expect(statusBody.allowOnce).toBe(false);
        expect(statusBody.authority).toBe("reply");

        // GET /threads forbids `ifView` (frozen reject fixture).
        const forbiddenIfView = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads?group=recent&ifView=v1:abc`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        expect(forbiddenIfView.status).toBe(400);

        // GET /threads returns ONLY the bound company thread (never OTHER_THREAD_ID) and NEVER `unchanged`.
        const listResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads?group=recent`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        expect(listResp.status).toBe(200);
        const listBody = (yield* Effect.promise(() => listResp.json())) as {
          view: string;
          counts: { needs_you: number; running: number; recent: number };
          threads: Array<{ id: string }>;
          next: string | null;
        };
        expect("unchanged" in listBody).toBe(false);
        expect(listBody.threads.map((t) => t.id)).toEqual([String(THREAD_ID)]);
        expect(listBody.counts.recent).toBe(1);

        // Accessing foreign/non-bound thread directly returns 404 not_available.
        const foreignDetail = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${OTHER_THREAD_ID}`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        expect(foreignDetail.status).toBe(404);

        // GET /threads/:id returns exact thread detail with G-ACP HOLD remote actions.
        const detailResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        expect(detailResp.status).toBe(200);
        const detailBody = (yield* Effect.promise(() => detailResp.json())) as {
          companyBinding: { designation: string; homeId: string };
          activeRunId: string | null;
          items: Array<Record<string, unknown>>;
          events: string;
        };
        expect(detailBody.companyBinding).toEqual({
          designation: DESIGNATION_ID,
          homeId: HOME_ID,
        });
        expect(detailBody.activeRunId).toBe(String(ACTIVE_RUN_ID));

        const approvalItem = detailBody.items.find((i) => i.id === String(APPROVAL_REQ_ID));
        expect(approvalItem?.remote).toEqual({
          allow: false,
          deny: true,
          answer: false,
          reason: "review_on_host",
        });
        expect("evidence" in (approvalItem ?? {})).toBe(false);

        const questionItem = detailBody.items.find((i) => i.id === String(QUESTION_REQ_ID));
        expect(questionItem?.remote).toEqual({
          allow: false,
          deny: false,
          answer: false,
          reason: "review_on_host",
        });

        // Read-only caller sees `deny: false, reason: "not_granted"` on pending approval.
        const readOnlyDetail = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${readOnlyJwt}`,
            },
          }),
        );
        const readOnlyBody = (yield* Effect.promise(() => readOnlyDetail.json())) as {
          items: Array<Record<string, unknown>>;
        };
        expect(readOnlyBody.items.find((i) => i.id === String(APPROVAL_REQ_ID))?.remote).toEqual({
          allow: false,
          deny: false,
          answer: false,
          reason: "not_granted",
        });

        // Before erasure, Alice's ref is present on member message & queued reply.
        const memberMsgBefore = detailBody.items.find((i) => i.id === "ti_member_01") as {
          actor?: { ref: string | null };
        };
        expect(memberMsgBefore.actor?.ref).toBe(ALICE_REF);

        // Erase Alice via loopback POST /local/member-erased -> live redaction across Company Door!
        const eraseResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/local/member-erased`, {
            method: "POST",
            headers: {
              authorization: `Bearer ${CONNECTOR_TOKEN}`,
              "content-type": "application/json",
            },
            body: JSON.stringify({ memberRef: ALICE_REF }),
          }),
        );
        expect(eraseResp.status).toBe(200);

        // Old events cursor is now stale (`409 cursor_stale`) because erasure bumped view rev!
        const staleEvents = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/events?after=${encodeURIComponent(detailBody.events)}&wait=0`,
            {
              headers: {
                [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
                authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
              },
            },
          ),
        );
        expect(staleEvents.status).toBe(409);
        expect(yield* Effect.promise(() => staleEvents.json())).toEqual({ error: "cursor_stale" });

        // Re-fetching thread detail shows Alice redacted (`ref: null`) while Bob remains unredacted.
        const detailAfterResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}`, {
            headers: {
              [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
              authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
            },
          }),
        );
        const detailAfter = (yield* Effect.promise(() => detailAfterResp.json())) as {
          items: Array<Record<string, unknown>>;
          events: string;
        };
        const memberMsgAfter = detailAfter.items.find((i) => i.id === "ti_member_01") as {
          actor?: { ref: string | null };
        };
        const queuedAfter = detailAfter.items.find((i) => i.id === "ti_queued_01") as {
          type?: string;
          state?: string;
          actor?: { ref: string | null };
        };
        const withdrawnAfter = detailAfter.items.find((i) => i.id === "ti_withdrawn_01") as {
          type?: string;
          state?: string;
          actor?: { ref: string | null };
        };
        expect(memberMsgAfter.actor?.ref).toBeNull();
        expect(queuedAfter.type).toBe("queued_reply");
        expect(queuedAfter.state).toBe("queued");
        expect(queuedAfter.actor?.ref).toBeNull();
        expect(withdrawnAfter.type).toBe("queued_reply");
        expect(withdrawnAfter.state).toBe("withdrawn");
        expect(withdrawnAfter.actor?.ref).toBe(BOB_REF);

        // Native queued and withdrawn messages can exist without a turn item.
        // The snapshot contains only the last 80 rows of this longer timeline.
        const initialItems = state.turnItems.get(THREAD_ID)!;
        const memberItem = initialItems.find((item) => item.id === "ti_member_01")!;
        const history = Array.from({ length: 133 }, (_, idx) => ({
          ...memberItem,
          ordinal: idx + 1,
          id: TurnItemId.make(`history_${idx}`),
        }));
        state.turnItems.set(THREAD_ID, history);
        const queued = state.messages.get(THREAD_ID)!.find((m) => m.text === "Also verify pgTAP.")!;
        const withdrawn = state.runs.get(THREAD_ID)!.find((run) => run.companyWithdrawn)!;
        state.storedEvents.set(THREAD_ID, [
          { sequence: 41, event: { type: "message.updated", payload: queued } },
          { sequence: 42, event: { type: "run.updated", payload: withdrawn } },
          { sequence: 43, event: { type: "turn-item.updated", payload: memberItem } },
        ] as unknown as Array<OrchestrationV2StoredEvent>);
        const read = (suffix: string) =>
          Effect.promise(async () => {
            const response = await fetch(
              `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}${suffix}`,
              {
                headers: {
                  [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
                  authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
                },
              },
            );
            expect(response.status).toBe(200);
            return (await response.json()) as {
              items: Array<{ id: string; actor?: { ref: string | null } }>;
              events: Array<{ item: unknown }>;
              older: string | null;
            };
          });
        const replay = yield* read(
          `/events?after=${encodeURIComponent(detailAfter.events)}&wait=0`,
        );
        const queueRows = [
          expect.objectContaining({
            type: "queued_reply",
            state: "queued",
            actor: expect.objectContaining({ ref: null }),
          }),
          expect.objectContaining({
            type: "queued_reply",
            state: "withdrawn",
            actor: expect.objectContaining({ ref: BOB_REF }),
          }),
        ];
        expect(replay.events.map((event) => event.item)).toEqual([
          ...queueRows,
          expect.objectContaining({ actor: expect.objectContaining({ ref: null }) }),
        ]);
        let page = yield* read("");
        expect(page.items.slice(-2)).toEqual(queueRows);
        const allItems = page.items.slice(0, -2);
        for (let index = 0; page.older !== null && index < 4; index++) {
          page = yield* read(`/history?cursor=${encodeURIComponent(page.older)}`);
          allItems.unshift(...page.items);
        }
        expect(page.older).toBeNull();
        expect(allItems.map((item) => item.id)).toEqual(history.map((item) => item.id));
        expect(allItems.every((item) => item.actor?.ref === null)).toBe(true);

        // Fresh events poll works and returns `{ replaced: true }` when pruned.
        state.prunedThrough = 999;
        const prunedResp = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/events?after=${encodeURIComponent(detailAfter.events)}&wait=0`,
            {
              headers: {
                [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
                authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopJwt}`,
              },
            },
          ),
        );
        expect(prunedResp.status).toBe(200);
        expect(yield* Effect.promise(() => prunedResp.json())).toEqual({ replaced: true });
      }).pipe(Effect.scoped),
  );

  it.live(
    "executes Reply (with queue bound & idempotency), Stop, Deny (with & without evidence), strictly refuses AllowOnce & Answer with 403 kind_not_enabled, and enforces iOS diff refusal + 1 MiB diff cap",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = NodeFS.mkdtempSync(
          NodePath.join(NodeOS.tmpdir(), "atum-cw-w1b-mut-"),
        );
        const state = createHarnessState(workspaceRoot);
        const envKey = makeTestEd25519KeyPair();
        const platformKey = makeTestEd25519KeyPair();
        const desktopKey = makeTestP256KeyPair();
        const iosKey = makeTestP256KeyPair();
        const mockConnector = yield* startMockCompanyConnectorServer(state);
        const srv = yield* startTestCompanyDoorServer({
          mountDoor: true,
          state,
          workspaceRoot,
          connectorOrigin: mockConnector.origin,
          envKey,
        });

        const desktopApproveJwt = makeReadAssertionJwt(platformKey, desktopKey, {
          authority: "approve",
          clientKind: "desktop",
        });
        const iosJwt = makeReadAssertionJwt(platformKey, iosKey, {
          authority: "reply",
          clientKind: "ios",
          clientId: IOS_CLIENT_ID,
        });

        const desktopHeaders = {
          [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
          authorization: `${COMPANY_WORK_AUTH_SCHEME} ${desktopApproveJwt}`,
          "content-type": "application/json",
        };
        const iosHeaders = {
          [COMPANY_WORK_CONTRACT_HEADER]: COMPANY_WORK_CONTRACT_HEADER_VALUE,
          authorization: `${COMPANY_WORK_AUTH_SCHEME} ${iosJwt}`,
          "content-type": "application/json",
        };

        // 1. Turn Diff: Desktop allowed, bounded <= 1 MiB, iOS strictly refused (403 diff_forbidden).
        const desktopDiffResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/turns/1/diff`, {
            headers: desktopHeaders,
          }),
        );
        expect(desktopDiffResp.status).toBe(200);
        const desktopDiff = (yield* Effect.promise(() => desktopDiffResp.json())) as {
          thread: string;
          ordinal: number;
          byteLength: number;
          files: Array<{ path: string; additions: number; deletions: number }>;
          diffText: string;
        };
        expect(desktopDiff.thread).toBe(String(THREAD_ID));
        expect(desktopDiff.ordinal).toBe(1);
        expect(desktopDiff.byteLength).toBe(Buffer.byteLength(desktopDiff.diffText, "utf8"));
        expect(desktopDiff.files).toEqual([
          { path: "src/settlement.ts", additions: 2, deletions: 1 },
        ]);

        // iOS client MUST receive 403 diff_forbidden!
        const iosDiffResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/turns/1/diff`, {
            headers: iosHeaders,
          }),
        );
        expect(iosDiffResp.status).toBe(403);
        expect(yield* Effect.promise(() => iosDiffResp.json())).toEqual({
          error: "diff_forbidden",
        });

        // Diff > 1 MiB -> 413 body_too_large!
        state.diffByOrdinal.set(2, "x".repeat(COMPANY_WORK_LIMITS.diffMaxBytes + 1));
        const oversizedDiff = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/turns/2/diff`, {
            headers: desktopHeaders,
          }),
        );
        expect(oversizedDiff.status).toBe(413);
        expect(yield* Effect.promise(() => oversizedDiff.json())).toEqual({
          error: "body_too_large",
        });

        // 2. Reply: valid, idempotent, conflict, forbidden `mode: "steer"`, and queue_full.
        const replyText = "Please run the unit tests.";
        const replyAction = {
          ...makeActionCommon(desktopKey),
          messageId: NodeCrypto.randomUUID(),
          textSha256: companySha256Hex(replyText),
        };
        const replyBuilt = buildCompanyActionBytes("Reply", replyAction)!;
        const replyTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Reply",
          ticketId: NodeCrypto.randomUUID(),
          actionId: replyAction.actionId,
          actionDigest: replyBuilt.sha256,
          authority: "approve",
        });
        const replySig = desktopKey.sign(replyBuilt.bytes);

        // Forbidden extra field `mode: "steer"` -> 400 bad_signature.
        const steerReply = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/reply`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: replyTicket,
              action: replyAction,
              sig: replySig,
              text: replyText,
              mode: "steer",
            }),
          }),
        );
        expect(steerReply.status).toBe(400);

        // Valid Reply succeeds and dispatches with server-written companyActor.
        const replyResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/reply`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: replyTicket,
              action: replyAction,
              sig: replySig,
              text: replyText,
            }),
          }),
        );
        expect(replyResp.status).toBe(200);
        const replyBody = (yield* Effect.promise(() => replyResp.json())) as {
          recorded: { state: string; messageId: string; runId: string; at: string };
        };
        expect(replyBody.recorded.state).toBe("queued");
        expect(replyBody.recorded.messageId).toBe(replyAction.messageId);
        expect(state.sentReplies).toHaveLength(1);
        expect(state.sentReplies[0]?.companyActor?.ref).toBe(ALICE_REF);

        // Idempotent replay returns identical outcome WITHOUT calling sendToThread again.
        const replayResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/reply`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: replyTicket,
              action: replyAction,
              sig: replySig,
              text: replyText,
            }),
          }),
        );
        expect(replayResp.status).toBe(200);
        expect(yield* Effect.promise(() => replayResp.json())).toEqual(replyBody);
        expect(state.sentReplies).toHaveLength(1);

        // Conflicting body with same actionId -> 409 idempotency_conflict.
        const conflictText = "Different payload for same actionId";
        const conflictAction = {
          ...replyAction,
          textSha256: companySha256Hex(conflictText),
        };
        const conflictBuilt = buildCompanyActionBytes("Reply", conflictAction)!;
        const conflictTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Reply",
          ticketId: NodeCrypto.randomUUID(),
          actionId: conflictAction.actionId,
          actionDigest: conflictBuilt.sha256,
          authority: "approve",
        });
        const conflictResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/reply`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: conflictTicket,
              action: conflictAction,
              sig: desktopKey.sign(conflictBuilt.bytes),
              text: conflictText,
            }),
          }),
        );
        expect(conflictResp.status).toBe(409);
        expect(yield* Effect.promise(() => conflictResp.json())).toEqual({
          error: "idempotency_conflict",
        });

        // Queue full -> 429 queue_full.
        state.queueFullMode = true;
        const qFullText = "Queued while full";
        const qFullAction = {
          ...makeActionCommon(desktopKey),
          messageId: NodeCrypto.randomUUID(),
          textSha256: companySha256Hex(qFullText),
        };
        const qFullBuilt = buildCompanyActionBytes("Reply", qFullAction)!;
        const qFullTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Reply",
          ticketId: NodeCrypto.randomUUID(),
          actionId: qFullAction.actionId,
          actionDigest: qFullBuilt.sha256,
          authority: "approve",
        });
        const qFullResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/reply`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: qFullTicket,
              action: qFullAction,
              sig: desktopKey.sign(qFullBuilt.bytes),
              text: qFullText,
            }),
          }),
        );
        expect(qFullResp.status).toBe(429);
        expect(yield* Effect.promise(() => qFullResp.json())).toEqual({ error: "queue_full" });
        state.queueFullMode = false;

        // 3. Approval actions: Deny with/without evidence; AllowOnce/Answer 403 kind_not_enabled.
        // A. Deny WITH evidenceSha256
        const denyWithEvAction = {
          ...makeActionCommon(desktopKey),
          request: String(APPROVAL_REQ_ID),
          evidenceSha256: "d93b7ff989e37c3b2b6d43a833167c94c33ebf13d0a4aec9bba735bd251a5f56",
          cause: "user" as const,
        };
        const denyWithEvBuilt = buildCompanyActionBytes("Deny", denyWithEvAction)!;
        const denyWithEvTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Deny",
          ticketId: NodeCrypto.randomUUID(),
          actionId: denyWithEvAction.actionId,
          actionDigest: denyWithEvBuilt.sha256,
          authority: "approve",
        });
        const denyWithEvResp = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_ID}/deny`,
            {
              method: "POST",
              headers: desktopHeaders,
              body: JSON.stringify({
                ticket: denyWithEvTicket,
                action: denyWithEvAction,
                sig: desktopKey.sign(denyWithEvBuilt.bytes),
              }),
            },
          ),
        );
        expect(denyWithEvResp.status).toBe(200);
        const denyWithEvBody = (yield* Effect.promise(() => denyWithEvResp.json())) as {
          recorded: { decision: string; request: string };
          delivery: string;
        };
        expect(denyWithEvBody.recorded.decision).toBe("deny");
        expect(denyWithEvBody.recorded.request).toBe(String(APPROVAL_REQ_ID));
        expect(denyWithEvBody.delivery).toBe("pending");

        // Second deny on already-resolved request (new actionId) -> 409 already_resolved with resolver!
        const secondDenyAction = {
          ...makeActionCommon(desktopKey),
          request: String(APPROVAL_REQ_ID),
          evidenceSha256: null,
          cause: "user" as const,
        };
        const secondDenyBuilt = buildCompanyActionBytes("Deny", secondDenyAction)!;
        const secondDenyTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Deny",
          ticketId: NodeCrypto.randomUUID(),
          actionId: secondDenyAction.actionId,
          actionDigest: secondDenyBuilt.sha256,
          authority: "approve",
        });
        const alreadyResolvedResp = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_ID}/deny`,
            {
              method: "POST",
              headers: desktopHeaders,
              body: JSON.stringify({
                ticket: secondDenyTicket,
                action: secondDenyAction,
                sig: desktopKey.sign(secondDenyBuilt.bytes),
              }),
            },
          ),
        );
        expect(alreadyResolvedResp.status).toBe(409);
        expect(yield* Effect.promise(() => alreadyResolvedResp.json())).toEqual({
          error: "already_resolved",
          decision: "deny",
          resolver: { ref: ALICE_REF, role: "member" },
        });

        // B. Deny WITHOUT evidence (`evidenceSha256: null`) MUST succeed!
        const denyNoEvAction = {
          ...makeActionCommon(desktopKey),
          request: String(APPROVAL_REQ_NO_EVIDENCE_ID),
          evidenceSha256: null,
          cause: "prompt_cancelled" as const,
        };
        const denyNoEvBuilt = buildCompanyActionBytes("Deny", denyNoEvAction)!;
        const denyNoEvTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Deny",
          ticketId: NodeCrypto.randomUUID(),
          actionId: denyNoEvAction.actionId,
          actionDigest: denyNoEvBuilt.sha256,
          authority: "approve",
        });
        const denyNoEvResp = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_NO_EVIDENCE_ID}/deny`,
            {
              method: "POST",
              headers: desktopHeaders,
              body: JSON.stringify({
                ticket: denyNoEvTicket,
                action: denyNoEvAction,
                sig: desktopKey.sign(denyNoEvBuilt.bytes),
              }),
            },
          ),
        );
        expect(denyNoEvResp.status).toBe(200);

        // C. Strictly refuse AllowOnce and Answer with 403 kind_not_enabled across ALL approval/question routes!
        for (const reservedSegment of ["allow", "allow-once", "answer", "challenge"]) {
          const res = yield* Effect.promise(() =>
            fetch(
              `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_ID}/${reservedSegment}`,
              {
                method: "POST",
                headers: desktopHeaders,
                body: JSON.stringify({}),
              },
            ),
          );
          expect(res.status).toBe(403);
          expect(yield* Effect.promise(() => res.json())).toEqual({ error: "kind_not_enabled" });
        }

        // Even POST /decision carrying AllowOnce payload/ticket -> 403 kind_not_enabled!
        const allowOnceAction = {
          ...makeActionCommon(desktopKey, { keyPurpose: "approval" }),
          request: String(APPROVAL_REQ_ID),
          evidenceSha256: "d93b7ff989e37c3b2b6d43a833167c94c33ebf13d0a4aec9bba735bd251a5f56",
          cause: "user" as const,
        };
        const allowOnceBuilt = buildCompanyActionBytes("AllowOnce", allowOnceAction)!;
        expect(allowOnceBuilt.enabled).toBe(false);
        const allowOnceTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "AllowOnce",
          ticketId: NodeCrypto.randomUUID(),
          actionId: allowOnceAction.actionId,
          actionDigest: allowOnceBuilt.sha256,
          authority: "approve",
          keyPurpose: "approval",
        });
        const decisionAllowResp = yield* Effect.promise(() =>
          fetch(
            `${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_ID}/decision`,
            {
              method: "POST",
              headers: desktopHeaders,
              body: JSON.stringify({
                ticket: allowOnceTicket,
                action: allowOnceAction,
                sig: desktopKey.sign(allowOnceBuilt.bytes),
              }),
            },
          ),
        );
        expect(decisionAllowResp.status).toBe(403);
        expect(yield* Effect.promise(() => decisionAllowResp.json())).toEqual({
          error: "kind_not_enabled",
        });

        // A pending approval leaves an interruptible run in the native waiting state.
        const active = state.runs.get(THREAD_ID)!.find((run) => run.id === ACTIVE_RUN_ID)!;
        Object.assign(active, { status: "waiting" });
        const stopAction = {
          ...makeActionCommon(desktopKey),
          run: String(ACTIVE_RUN_ID),
        };
        const stopBuilt = buildCompanyActionBytes("Stop", stopAction)!;
        const stopTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Stop",
          ticketId: NodeCrypto.randomUUID(),
          actionId: stopAction.actionId,
          actionDigest: stopBuilt.sha256,
          authority: "approve",
        });
        const stopResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/stop`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: stopTicket,
              action: stopAction,
              sig: desktopKey.sign(stopBuilt.bytes),
            }),
          }),
        );
        expect(stopResp.status).toBe(200);
        const stopBody = (yield* Effect.promise(() => stopResp.json())) as {
          recorded: { run: string; stopped: boolean; at: string };
        };
        expect(stopBody.recorded.run).toBe(String(ACTIVE_RUN_ID));
        expect(stopBody.recorded.stopped).toBe(true);
        expect(state.stoppedRuns).toEqual([{ runId: String(ACTIVE_RUN_ID) }]);

        // Stopping an already-stopped run with a new actionId -> 409 run_changed!
        const stopAgainAction = {
          ...makeActionCommon(desktopKey),
          run: String(ACTIVE_RUN_ID),
        };
        const stopAgainBuilt = buildCompanyActionBytes("Stop", stopAgainAction)!;
        const stopAgainTicket = makeTicketJwt(platformKey, desktopKey, {
          purpose: "Stop",
          ticketId: NodeCrypto.randomUUID(),
          actionId: stopAgainAction.actionId,
          actionDigest: stopAgainBuilt.sha256,
          authority: "approve",
        });
        const stopAgainResp = yield* Effect.promise(() =>
          fetch(`${srv.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/stop`, {
            method: "POST",
            headers: desktopHeaders,
            body: JSON.stringify({
              ticket: stopAgainTicket,
              action: stopAgainAction,
              sig: desktopKey.sign(stopAgainBuilt.bytes),
            }),
          }),
        );
        expect(stopAgainResp.status).toBe(409);
        expect(yield* Effect.promise(() => stopAgainResp.json())).toEqual({
          error: "run_changed",
        });

        // An in-flight settlement must not restore a member after erasure was acknowledged.
        const actionKey = `reply:${replyAction.actionId}`;
        const resolver = yield* srv.companyStore.getRequestResolver(APPROVAL_REQ_ID);
        expect(resolver?.actorRef).toBe(ALICE_REF);
        yield* srv.companyStore.recordMemberErased(ALICE_REF);
        yield* srv.companyStore.recordActionOutcome({
          key: actionKey,
          outcomeJson: JSON.stringify(replyBody),
          actorRef: ALICE_REF,
        });
        yield* srv.companyStore.recordRequestResolver(resolver!);
        expect((yield* srv.companyStore.getAction(actionKey))?.actorRef).toBeNull();
        expect((yield* srv.companyStore.getRequestResolver(APPROVAL_REQ_ID))?.actorRef).toBeNull();

        // 5. Managed tunnel ingress with raw Company Door handler.
        const tunnelIngress = yield* startCompanyManagedTunnelIngress({
          doorHandler: makeCompanyDoorRawHandler(srv.door),
        });
        // Loopback-only /local/* routes MUST return 404 over managed tunnel ingress!
        for (const blockedPath of [
          `${COMPANY_WORK_DOOR_PREFIX}/local/identity`,
          `${COMPANY_WORK_DOOR_PREFIX}/local/countersign`,
          `${COMPANY_WORK_DOOR_PREFIX}/local/member-erased`,
          COMPANY_LOOPBACK_IDENTITY_PATH,
          "/atum/phone/v1/threads",
          "/mcp",
          "/",
        ]) {
          const resp = yield* Effect.promise(() => fetch(`${tunnelIngress.origin}${blockedPath}`));
          expect(resp.status).toBe(404);
        }
        // External Company Door routes work through managed tunnel ingress with exact enforcement!
        const tunnelStatus = yield* Effect.promise(() =>
          fetch(`${tunnelIngress.origin}${COMPANY_WORK_DOOR_PREFIX}/status`, {
            headers: desktopHeaders,
          }),
        );
        expect(tunnelStatus.status).toBe(200);
        const tunnelIosDiff = yield* Effect.promise(() =>
          fetch(
            `${tunnelIngress.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/turns/1/diff`,
            {
              headers: iosHeaders,
            },
          ),
        );
        expect(tunnelIosDiff.status).toBe(403);
        const tunnelAllow = yield* Effect.promise(() =>
          fetch(
            `${tunnelIngress.origin}${COMPANY_WORK_DOOR_PREFIX}/threads/${THREAD_ID}/requests/${APPROVAL_REQ_ID}/allow`,
            { method: "POST", headers: desktopHeaders, body: "{}" },
          ),
        );
        expect(tunnelAllow.status).toBe(403);
        expect(yield* Effect.promise(() => tunnelAllow.json())).toEqual({
          error: "kind_not_enabled",
        });
      }).pipe(Effect.scoped),
  );
});

describe("W1b Deliverable 3 — Frozen spec/company-work/v1 vector conformance (PINNED-SHA256 ea76cb7f...)", () => {
  const DESKTOP_ID_JWK: CompanyWorkEcP256Jwk = {
    kty: "EC",
    crv: "P-256",
    x: "5LMYRKAIZ30EXYQ2V2CxhgepsdQkxM3QN4hXLHi8xpk",
    y: "kXy3d5ZFp8IkgUorbQR4M24Ca4PCU6R3qdhHbdx7-ik",
  };
  const DESKTOP_APPROVAL_JWK: CompanyWorkEcP256Jwk = {
    kty: "EC",
    crv: "P-256",
    x: "Gb8geojlkBa9lC-9c7rjW5n-3DzqyLik2TgVg6l8Dp4",
    y: "8KT4CcwdcDPPt5mywTqN5zdMmLOoP6IptyLLGkylCAc",
  };
  const PHONE_ID_JWK: CompanyWorkEcP256Jwk = {
    kty: "EC",
    crv: "P-256",
    x: "ha4UYMs9saSAXVVrujmW4dz9SFH-QAtc9e9le4wwKcY",
    y: "oq9y6nrrWTsi-omGjsgOiwYAGcv0DZHYDuZYD6pTNL4",
  };

  const FROZEN_ACTION_VECTORS = [
    {
      id: "reply-desktop",
      kind: "Reply" as const,
      enabled: true,
      jwk: DESKTOP_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca111111-1111-4111-8111-111111111111",
        client: {
          id: "c6666666-6666-4666-8666-666666666661",
          epoch: 4,
          keyPurpose: "identity",
          jkt: "VPD60sQ60IiTvwlEmzgIGGuBupnAP9AlE8En_UZCwOQ",
        },
        messageId: "cc111111-1111-4111-8111-111111111111",
        textSha256: "1ecd2b3a282e1d3e4a60ab0f483285f180cb4f94f4a1308805f9361b14957c72",
      },
      sha256: "e4f27a16eb327e34eeac0267bec3a1389bb72b0ad39c7ccfd64569e644bbdfdb",
      sig: "l_vPajfb9wGy-1swYL5M8j_YYu-xh-VcwX8DqeVuAj45Q94Lw8eHkGM37_DeDjRzUQwhUNZ2y9Gs30a3zCP-OQ",
      tamperedSig:
        "lvvPajfb9wGy-1swYL5M8j_YYu-xh-VcwX8DqeVuAj45Q94Lw8eHkGM37_DeDjRzUQwhUNZ2y9Gs30a3zCP-OQ",
    },
    {
      id: "reply-ios",
      kind: "Reply" as const,
      enabled: true,
      jwk: PHONE_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca111111-1111-4111-8111-111111111112",
        client: {
          id: "c6666666-6666-4666-8666-666666666662",
          epoch: 1,
          keyPurpose: "identity",
          jkt: "Z2Yd0rxQvR7WkG2j8YbClIT4-OS0ZDPL91c6YtftTRc",
        },
        messageId: "cc111111-1111-4111-8111-111111111112",
        textSha256: "202ee463fdf8d5d63eb5f076f40a0195731146058b30d7a7c3fccdb53b16db98",
      },
      sha256: "673b8a350b26e464fd6b09b209077f803805baf448fa0bfbe6fb738eb47545c5",
      sig: "l5GMFg-gNos5yihUH0qMzoZ_tu84gEYwm9GtCty3T-d9k3bvlD94L_J8fgLM49lA5uOoPjjKsK7qEFbX8ZMSTw",
      tamperedSig:
        "lpGMFg-gNos5yihUH0qMzoZ_tu84gEYwm9GtCty3T-d9k3bvlD94L_J8fgLM49lA5uOoPjjKsK7qEFbX8ZMSTw",
    },
    {
      id: "deny-with-evidence",
      kind: "Deny" as const,
      enabled: true,
      jwk: DESKTOP_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca222222-2222-4222-8222-222222222221",
        client: {
          id: "c6666666-6666-4666-8666-666666666661",
          epoch: 4,
          keyPurpose: "identity",
          jkt: "VPD60sQ60IiTvwlEmzgIGGuBupnAP9AlE8En_UZCwOQ",
        },
        request: "req_cw_01",
        evidenceSha256: "d93b7ff989e37c3b2b6d43a833167c94c33ebf13d0a4aec9bba735bd251a5f56",
        cause: "user",
      },
      sha256: "2469ac7154c5b729588a5a4a6e6a1477ffec3b8f68088b39cbb45a89ddc846ba",
      sig: "JL6kfsMhxjK-0LMVrDiC7Bp7Rq5AxnwWr4Hha5jYTTiZ1D8oI5V0mHqHDBzUuaaXkdiQSdiOLkSB6lHoU4T-hg",
      tamperedSig:
        "Jb6kfsMhxjK-0LMVrDiC7Bp7Rq5AxnwWr4Hha5jYTTiZ1D8oI5V0mHqHDBzUuaaXkdiQSdiOLkSB6lHoU4T-hg",
    },
    {
      id: "deny-null-evidence-prompt-cancelled",
      kind: "Deny" as const,
      enabled: true,
      jwk: PHONE_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca222222-2222-4222-8222-222222222222",
        client: {
          id: "c6666666-6666-4666-8666-666666666662",
          epoch: 1,
          keyPurpose: "identity",
          jkt: "Z2Yd0rxQvR7WkG2j8YbClIT4-OS0ZDPL91c6YtftTRc",
        },
        request: "req_cw_02",
        evidenceSha256: null,
        cause: "prompt_cancelled",
      },
      sha256: "abd93671aa63eb944719a9211e2dbff91b2176f95a0549d7d3d7f0a11fb4cd9e",
      sig: "C9eXFbDb6SG8xuslQQYpyQoA6FrBaUDKZdYDhqDgJvfggco1wxYd6T84E9FMxXjWS6O00B0SV4M_3bRV7W1q0A",
      tamperedSig:
        "CteXFbDb6SG8xuslQQYpyQoA6FrBaUDKZdYDhqDgJvfggco1wxYd6T84E9FMxXjWS6O00B0SV4M_3bRV7W1q0A",
    },
    {
      id: "stop-run",
      kind: "Stop" as const,
      enabled: true,
      jwk: DESKTOP_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca333333-3333-4333-8333-333333333331",
        client: {
          id: "c6666666-6666-4666-8666-666666666661",
          epoch: 4,
          keyPurpose: "identity",
          jkt: "VPD60sQ60IiTvwlEmzgIGGuBupnAP9AlE8En_UZCwOQ",
        },
        run: "run_cw_01",
      },
      sha256: "2b3676dacf2f1e91b224bf2189a5eef630e602d91239ea3d2757b539811de449",
      sig: "VzktPlUV7i-KeljK_6ZsXl01CvkbxQRJCh7FfcYf7n7kxXxN4Rpn-EigyY7cNC8m8qvU52xs2ml8ccQcOYoMjg",
      tamperedSig:
        "VjktPlUV7i-KeljK_6ZsXl01CvkbxQRJCh7FfcYf7n7kxXxN4Rpn-EigyY7cNC8m8qvU52xs2ml8ccQcOYoMjg",
    },
    {
      id: "allow-once-reserved-not-enabled",
      kind: "AllowOnce" as const,
      enabled: false,
      jwk: DESKTOP_APPROVAL_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca444444-4444-4444-8444-444444444441",
        client: {
          id: "c6666666-6666-4666-8666-666666666661",
          epoch: 4,
          keyPurpose: "approval",
          jkt: "lnBNJmHJgn_fizVLy9Ykh9ieS7f3kuMdNZLYe-Ifm_I",
        },
        request: "req_cw_01",
        evidenceSha256: "d93b7ff989e37c3b2b6d43a833167c94c33ebf13d0a4aec9bba735bd251a5f56",
        cause: "user",
      },
      sha256: "4fab73c6ded1016560bf6420199b5e19b39a4db56d4cd001f8f64d46397bfafa",
      sig: "fI_pppbtTz5YkllG6cgSY8SVfPgAwAkovNwWjeNFOzwTBYSvGqPaammwaBqamrPn3YQA5MB7fNVv8FAOGPCDuA",
      tamperedSig:
        "fY_pppbtTz5YkllG6cgSY8SVfPgAwAkovNwWjeNFOzwTBYSvGqPaammwaBqamrPn3YQA5MB7fNVv8FAOGPCDuA",
    },
    {
      id: "answer-reserved-not-enabled",
      kind: "Answer" as const,
      enabled: false,
      jwk: DESKTOP_ID_JWK,
      payload: {
        company: "c1111111-1111-4111-8111-111111111111",
        designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2, agen: 5 },
        host: { id: "c5555555-5555-4555-8555-555555555551", epoch: 3, link: 12 },
        env: "c7777777-7777-4777-8777-777777777777",
        cgen: 41,
        inc: 3,
        thread: "thr_company_01",
        iat: 1797200000,
        exp: 1797200120,
        actionId: "ca555555-5555-4555-8555-555555555551",
        client: {
          id: "c6666666-6666-4666-8666-666666666661",
          epoch: 4,
          keyPurpose: "identity",
          jkt: "VPD60sQ60IiTvwlEmzgIGGuBupnAP9AlE8En_UZCwOQ",
        },
        request: "req_cw_q_01",
        answersSha256: "ba36eb21f01662c0acdd2cde74bbfd7a0180027711d203de50a48bdf0791405e",
      },
      sha256: "0322cbf5c4d5539a5c119ee715f9e77889a7d5ccf688ad35a509df5375f68a43",
      sig: "xIjCHBv8iFK-wEB_jXO4Moa53q9wrKXPhlHrpgBr9w8RkBA2osQhA9ZJs1brzSKF8pLCEbBR_9uBkJMUpeOnOg",
      tamperedSig:
        "xYjCHBv8iFK-wEB_jXO4Moa53q9wrKXPhlHrpgBr9w8RkBA2osQhA9ZJs1brzSKF8pLCEbBR_9uBkJMUpeOnOg",
    },
  ] as const;

  it("matches all 7 frozen canonical action vectors (bytes, SHA-256, P-256 signatures, and G-ACP enabled flags)", () => {
    for (const vec of FROZEN_ACTION_VECTORS) {
      const built = buildCompanyActionBytes(vec.kind, vec.payload);
      expect(built, vec.id).not.toBeNull();
      expect(built!.sha256, vec.id).toBe(vec.sha256);
      expect(built!.enabled, vec.id).toBe(vec.enabled);
      expect(verifyCompanyJwkSignature(vec.jwk, built!.bytes, vec.sig), vec.id).toBe(true);
      expect(verifyCompanyJwkSignature(vec.jwk, built!.bytes, vec.tamperedSig), vec.id).toBe(false);
    }
  });

  it("matches the frozen HostStatement canonical bytes, SHA-256, and Ed25519 environment countersignature vector", () => {
    const envPem =
      "-----BEGIN PUBLIC KEY-----\nMCowBQYDK2VwAyEAUSsJp8+iHBJo9aKewVP/WWzh24WcEvvLq3e9HLVWtIk=\n-----END PUBLIC KEY-----";
    const payload = {
      deviceServiceId: "c5555555-5555-4555-8555-555555555551",
      enrollmentEpoch: 3,
      company: "c1111111-1111-4111-8111-111111111111",
      designation: { id: "c3333333-3333-4333-8333-333333333333", epoch: 2 },
      linkEpoch: 12,
      environmentId: "c7777777-7777-4777-8777-777777777777",
      environmentKeyPem: envPem,
      endpoint: "https://cw-host-a.work-tunnel.atum.test",
      doorContract: "atum.company-work/1",
      homeId: "c4444444-4444-4444-8444-444444444444",
      rootDigest: "d99f863515cfe919831e26cc8eb1bcd6b95a5b2052585b550d88e7ed1d40756e",
      profileDigest: "f477247e94230af6412ba5200371c5e99207c33415e7d49143f933e4ebb15d3b",
      custodyAttestation: "dedicated_account_single_project",
      issuedAt: 1797200000000,
      expiresAt: 1797200900000,
    };
    const bytes = companyWorkSignedBytes("HostStatement", payload);
    const sha = companySha256Hex(bytes);
    expect(sha).toBe("3f8077a2ec76229e407ee21de615ffb3c5eacff5d6cb32a47f7ce098a911159e");
    expect(
      verifyCompanyEnvironmentSignature(
        envPem,
        Buffer.from(sha, "hex"),
        "aLjDLFkzkOjuqJRsXTTK7YL967D3CfjnA0YRARS5vFzcWoo_TJwgT18dU3frOTy0E27RJBS_Gyp2pbj7BzhBAA",
      ),
    ).toBe(true);
    expect(
      verifyCompanyEnvironmentSignature(
        envPem,
        Buffer.from(sha, "hex"),
        "abjDLFkzkOjuqJRsXTTK7YL967D3CfjnA0YRARS5vFzcWoo_TJwgT18dU3frOTy0E27RJBS_Gyp2pbj7BzhBAA",
      ),
    ).toBe(false);
  });

  it("blocks /atum/company/v1/local/* in evaluateCompanyHttpSurfaceGate for forwarded/tunnel requests", () => {
    for (const localPath of [
      "/atum/company/v1/local/identity",
      "/atum/company/v1/local/countersign",
      "/atum/company/v1/local/member-erased",
      "/atum/company/v1/identity",
    ]) {
      expect(
        evaluateCompanyHttpSurfaceGate({
          pathname: localPath,
          headers: { host: "127.0.0.1:3773" },
          remoteAddress: "127.0.0.1",
        }).blocked,
      ).toBe(false);
      expect(
        evaluateCompanyHttpSurfaceGate({
          pathname: localPath,
          headers: { host: "127.0.0.1:3773", "x-forwarded-for": "198.51.100.10" },
          remoteAddress: "127.0.0.1",
        }).blocked,
      ).toBe(true);
    }
  });

  it.effect(
    "makeRefCountedKeyLock preserves strict mutual exclusion across >4,096 distinct keys and evicts idle entries immediately",
    () =>
      Effect.gen(function* () {
        const keyLock = makeRefCountedKeyLock();
        const enteredFirst = yield* Deferred.make<void>();
        const releaseFirst = yield* Deferred.make<void>();
        let concurrentOverlap = 0;
        let inFlightHot = 0;
        const order: Array<string> = [];

        const first = yield* keyLock
          .withLock(
            "hot-action-key",
            Effect.gen(function* () {
              inFlightHot += 1;
              if (inFlightHot > 1) concurrentOverlap += 1;
              order.push("first-start");
              yield* Deferred.succeed(enteredFirst, undefined);
              yield* Deferred.await(releaseFirst);
              order.push("first-end");
              inFlightHot -= 1;
            }),
          )
          .pipe(Effect.forkChild);

        yield* Deferred.await(enteredFirst);
        expect(keyLock.activeKeyCount()).toBe(1);

        // Churn >4,096 unrelated keys while `hot-action-key` is still held.
        // Previously `if (keySemaphores.size > 4_096) keySemaphores.clear()` wiped the in-flight lock!
        for (let i = 0; i < 4_200; i += 1) {
          yield* keyLock.withLock(`other-key-${i}`, Effect.void);
        }
        // Only the still-held key remains in the map (idle keys were evicted on release).
        expect(keyLock.activeKeyCount()).toBe(1);

        const second = yield* keyLock
          .withLock(
            "hot-action-key",
            Effect.sync(() => {
              inFlightHot += 1;
              if (inFlightHot > 1) concurrentOverlap += 1;
              order.push("second-start");
              order.push("second-end");
              inFlightHot -= 1;
            }),
          )
          .pipe(Effect.forkChild);

        // Yield several times so `second` would overlap if the lock had been cleared.
        yield* Effect.yieldNow;
        yield* Effect.yieldNow;
        expect(order).toEqual(["first-start"]);

        yield* Deferred.succeed(releaseFirst, undefined);
        yield* Fiber.join(first);
        yield* Fiber.join(second);

        expect(concurrentOverlap).toBe(0);
        expect(order).toEqual(["first-start", "first-end", "second-start", "second-end"]);
        expect(keyLock.activeKeyCount()).toBe(0);

        // Failing effects must still release and evict their key entry.
        const failed = yield* keyLock
          .withLock("failing-key", Effect.fail("boom"))
          .pipe(Effect.flip);
        expect(failed).toBe("boom");
        expect(keyLock.activeKeyCount()).toBe(0);
      }),
  );

  it.effect(
    "listEligibleCompanyThreadIds and listThreads resolve boundProjectId once without per-thread projectStore.get N+1 queries",
    () =>
      Effect.gen(function* () {
        const workspaceRoot = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "cw-w1e-nplus1-"));
        try {
          const threads = new Map<string, OrchestrationV2AppThread>();
          const binding = {
            companyId: COMPANY_ID,
            designation: DESIGNATION_ID,
            homeId: HOME_ID,
          };
          for (let i = 0; i < 12; i += 1) {
            const id = ThreadId.make(`thr_company_batch_${i}`);
            threads.set(String(id), {
              id,
              projectId: BOUND_PROJECT_ID,
              title: `Company thread ${i}`,
              branch: null,
              archivedAt: null,
              deletedAt: null,
              hidden: false,
              workflowRun: undefined,
              companyBinding: binding,
              createdAt: DateTime.makeUnsafe(NOW_MS - 1_000 * (i + 1)),
              updatedAt: DateTime.makeUnsafe(NOW_MS - 100 * i),
            } as unknown as OrchestrationV2AppThread);
          }

          let projectGetCalls = 0;
          let findThreadCalls = 0;
          let summaryBatchCalls = 0;
          const summaryBatchSizes: Array<number> = [];

          const active: CompanyModeActive = {
            companyId: COMPANY_ID,
            designation: { id: DESIGNATION_ID, epoch: 2 },
            homeId: HOME_ID,
            binding,
            boundProjectId: BOUND_PROJECT_ID,
            workspaceRoot,
            trustedLaunch: {} as CompanyModeActive["trustedLaunch"],
            profileDigest: computeCompanyProfileDigest(VALID_COMPANY_PROFILE),
            effectivePolicyDocument: VALID_COMPANY_PROFILE,
            mountDoor: false,
            connectorUrl: undefined,
            connectorToken: undefined,
          };
          const platformKey = makeTestEd25519KeyPair();
          const clientKey = makeTestP256KeyPair();
          const envKey = makeTestEd25519KeyPair();

          const service = yield* makeCompanyDoorService({
            active,
            connector: {
              admit: () => Effect.die("unused"),
              redeem: () => Effect.die("unused"),
              settleTicket: () => Effect.succeed(true),
              scopeLongPoll: (() =>
                Effect.die(
                  "unused",
                )) as unknown as CompanyDoorServiceDeps["connector"]["scopeLongPoll"],
              currentScope: () => 1,
              invalidateCache: () => undefined,
            },
            companyStore: yield* makeCompanyDoorStore.pipe(Effect.provide(Sqlite.layerMemory)),
            threadManagement: {} as CompanyDoorServiceDeps["threadManagement"],
            orchestrator: {} as unknown as CompanyDoorServiceDeps["orchestrator"],
            selectCompanyRowSummaries: (ids: ReadonlyArray<ThreadId>) =>
              Effect.sync(() => {
                summaryBatchCalls += 1;
                summaryBatchSizes.push(ids.length);
                return ids.map((id) => ({
                  id,
                  projectId: BOUND_PROJECT_ID,
                  title: threads.get(String(id))?.title ?? String(id),
                  branch: null,
                  state: "idle" as const,
                  itemCount: 0,
                  updatedAt: "2026-12-14T00:00:00.000Z",
                  pending: null,
                  pendingCount: 0,
                }));
              }),
            projectionStore: {
              listActiveThreads: () =>
                Effect.succeed(
                  [...threads.values()].map((t) => ({
                    id: t.id,
                    projectId: t.projectId,
                    title: t.title,
                    updatedAt: t.updatedAt,
                  })),
                ),
              findThread: (id: ThreadId) =>
                Effect.sync(() => {
                  findThreadCalls += 1;
                  return threads.get(String(id)) ?? null;
                }),
            } as unknown as CompanyDoorServiceDeps["projectionStore"],
            projectStore: {
              get: (projectId: ProjectId) =>
                Effect.sync(() => {
                  projectGetCalls += 1;
                  if (projectId === BOUND_PROJECT_ID) {
                    return Option.some({
                      projectId: BOUND_PROJECT_ID,
                      title: "atum-platform",
                      workspaceRoot,
                    });
                  }
                  return Option.none();
                }),
            } as unknown as CompanyDoorServiceDeps["projectStore"],
            commandReceipts: {} as CompanyDoorServiceDeps["commandReceipts"],
            eventSink: {} as CompanyDoorServiceDeps["eventSink"],
            applicationEvents: {} as CompanyDoorServiceDeps["applicationEvents"],
            serverSettings: {} as CompanyDoorServiceDeps["serverSettings"],
            sql: yield* SqlClient.SqlClient.pipe(Effect.provide(Sqlite.layerMemory)),
            serverEnvironment: {
              getEnvironmentId: Effect.succeed(EnvironmentId.make(ENV_ID)),
            } as unknown as CompanyDoorServiceDeps["serverEnvironment"],
            environmentSigningKey: {
              publicKey: envKey.pem,
              signDigest: (digest: Uint8Array) => Effect.succeed(envKey.signDigest(digest)),
            } as unknown as CompanyDoorServiceDeps["environmentSigningKey"],
            now: () => NOW_MS,
          });

          const assertionJwt = makeReadAssertionJwt(platformKey, clientKey);
          const assertion = extractUnverifiedCompanyReadAssertion(assertionJwt)!;
          const admitted = {
            assertion,
            answer: {
              admitted: true as const,
              sub: ALICE_REF,
              company: COMPANY_ID,
              designation: { id: DESIGNATION_ID, epoch: 2, agen: 5 },
              env: ENV_ID,
              authority: "reply" as const,
              client: {
                kind: "desktop" as const,
                id: DESKTOP_CLIENT_ID,
                epoch: 4,
                jkt: clientKey.jkt,
              },
              exp: NOW_SEC + 50,
              scope: 1,
            },
          };

          const statusRes = yield* service.getStatus(admitted);
          expect(statusRes.status).toBe(200);
          // 12 threads -> projectStore.get called ONCE (not 12 times!).
          expect(projectGetCalls).toBe(1);
          expect(findThreadCalls).toBe(12);

          projectGetCalls = 0;
          findThreadCalls = 0;
          const listRes = yield* service.listThreads({
            admitted,
            group: "recent",
            cursor: null,
          });
          expect(listRes.status).toBe(200);
          expect((listRes.body as { threads: unknown[] }).threads).toHaveLength(12);
          // 1 initial + 1 recheck = 2 projectStore.get calls total (previously 36!).
          expect(projectGetCalls).toBe(2);
          // 12 initial + 12 recheck = 24 findThread calls total (no per-thread eligibility re-check!).
          expect(findThreadCalls).toBe(24);
          // Single batched selectCompanyRowSummaries call for all 12 threads (previously 12 separate calls!).
          expect(summaryBatchCalls).toBe(1);
          expect(summaryBatchSizes).toEqual([12]);
        } finally {
          NodeFS.rmSync(workspaceRoot, { recursive: true, force: true });
        }
      }).pipe(Effect.scoped),
  );
});
