// oxlint-disable-next-line effecttsgo/node-builtin-import -- One opaque process incarnation, independent of any bridge connection or persisted snapshot.
import * as NodeCrypto from "node:crypto";
import { CommandId, MessageId, ThreadId, type RunId } from "@t3tools/contracts";
import type { ProviderAdapter } from "@t3tools/provider-core/server/ProviderAdapter";
import * as Clock from "effect/Clock";
import { Signature } from "effect/crypto/Signature";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import type * as FileSystem from "effect/FileSystem";
import type * as Scope from "effect/Scope";
import { ServerSecretStore } from "../auth/ServerSecretStore.ts";
import { ServerEnvironment } from "../environment/ServerEnvironment.ts";
import { McpInvocationContext } from "../mcp/McpInvocationContext.ts";
import { consentFingerprint } from "../mcp/toolkits/atum/forwardAdmission.ts";
import { ThreadLaunchService } from "../orchestration-v2/ThreadLaunchService.ts";
import { ThreadManagementService } from "../orchestration-v2/ThreadManagementService.ts";
import { ProviderAdapterRegistryV2 } from "../orchestration-v2/ProviderAdapterRegistry.ts";
import { McpLaunchReceipts } from "../persistence/McpLaunchReceipts.ts";
import { ManagedPolicy } from "../policy/ManagedPolicy.ts";
import { ManagedProjectFolders } from "../project/ManagedProjectFolders.ts";
import { CompanyMode } from "./company/companyMode.ts";
import {
  normalizeCompanyEnvironmentKeyPem,
  companySha256Bytes,
  companySha256Hex,
  companyWorkCanonicalJson as canonical,
  isCompanySha256Hex as digest,
  isCompanyUuid as uuid,
} from "./company/companyProtocol.ts";
import { makeCompanySigningKey } from "./company/companySigningKey.ts";
import { asAtumMcpScope, type AtumMcpInvocationScope } from "./mcpInvocationHelpers.ts";
import {
  personalDocumentDriver,
  syntheticDocument,
  documentInstance,
  syntheticInput,
} from "./personalDocumentDriver.ts";
import { launchAtumThread } from "./workThreadLaunchWrapper.ts";

const profile = "atum.personal-admission/1";
const processGeneration = NodeCrypto.randomInt(1, 2 ** 47);

const documentSha256 = companySha256Hex(syntheticDocument);
const denied = Effect.fail("personal_document_refused" as const);
const unknown = Effect.fail("personal_document_unknown" as const);

interface Host {
  readonly profile: typeof profile;
  readonly capability: "encrypted_owner_dm_document";
  readonly environmentId: string;
  readonly environmentKeySha256: string;
  readonly processGeneration: number;
}
interface Challenge {
  readonly connectionId: string;
  readonly challenge: string;
}
export const personalProbeBytes = (host: Host, { challenge, connectionId }: Challenge) =>
  profile + ":probe\n" + canonical({ challenge, connectionId, host });
export const personalLaunchFingerprint = (
  host: Host,
  connectionId: string,
  providerBindingSha256: string,
  inputDigest: string,
) =>
  companySha256Hex(canonical({ profile, host, connectionId, inputDigest, providerBindingSha256 }));

type Work = {
  principal: string;
  fingerprint: string;
  threadId: ThreadId;
  runId: RunId;
  documentSha256: string;
};
type Check = { profile: typeof profile; requestId: string; inputDigest: string } & (
  | { phase: "launch" }
  | { phase: "document"; threadId: ThreadId; runId: RunId; documentSha256: string }
);
type Binding = {
  inputDigest: string;
  requestId: string;
  owner: string;
  agent: string;
  workspaceId: string;
  documentId: string;
  model: string;
  fingerprint: string;
  expiresAt: number;
};
type Live<A> = Effect.Effect<A | null, "unavailable">;

// Private composition only. None of these ports, proof results or handles are tool arguments.
export interface PersonalDocumentConnection {
  readonly enabled?: boolean;
  readonly connectionId: string;
  readonly authenticate: Live<AtumMcpInvocationScope>;
  readonly eligibility: Live<{
    adapter: ProviderAdapter["Service"];
    providerBindingSha256: string;
    owner: string;
    consentRevision: number;
  }>;
  readonly resolve: (requestId: string) => Live<Binding>;
  readonly unseal: (requestId: string) => Live<{ sealed: Uint8Array; body: Uint8Array }>;
  readonly claim: (check: Check) => Live<"admit" | "lookup" | "refused">;
  readonly original: (requestId: string) => Live<Binding>;
  readonly fenceStop: (requestId: string) => Live<Binding>;
  readonly openNew: (
    documentId: string,
  ) => Effect.Effect<FileSystem.File, "unavailable", Scope.Scope>;
}

function personalClient(scope: AtumMcpInvocationScope | null | undefined) {
  const client = scope?.client;
  if (
    !scope ||
    scope.origin !== undefined ||
    scope.thread ||
    scope.scopedRelay ||
    scope.toolAllowList ||
    !scope.capabilities.has("orchestration") ||
    !client?.sessionId ||
    client.linked ||
    client.access === "read-only" ||
    client.senderThread ||
    client.narrowedTo ||
    client.nativeConsent?.audience !== "owner_dm" ||
    client.nativeConsent.enabled !== true
  )
    return;
  return {
    sessionId: client.sessionId,
    environmentId: scope.environmentId,
    grant: client.nativeConsent,
  };
}

export const personalDocumentAuthority = Effect.fn("PersonalDocument.authority")(function* (
  connection: Pick<
    PersonalDocumentConnection,
    "connectionId" | "enabled" | "authenticate" | "eligibility"
  >,
) {
  const native = personalClient(asAtumMcpScope(yield* McpInvocationContext));
  if (!native) return yield* denied;
  const lifetime = yield* Effect.abortSignal;
  const originalConsent = consentFingerprint(native.grant);
  const environment = yield* ServerEnvironment;
  const company = yield* CompanyMode;
  const policy = yield* ManagedPolicy;
  const environmentId = yield* environment.getEnvironmentId;
  const { connectionId } = connection;

  const authenticate = Effect.gen(function* () {
    if (lifetime.aborted) return yield* denied;
    const client = personalClient(yield* connection.authenticate);
    if (!client) return yield* denied;
    const { grant } = client;
    if (
      !uuid(connectionId) ||
      !uuid(environmentId) ||
      company.isCompanyMode ||
      company.active !== null ||
      policy.document ||
      client.environmentId !== environmentId ||
      native.environmentId !== environmentId ||
      client.sessionId !== native.sessionId ||
      consentFingerprint(grant) !== originalConsent ||
      !grant.binding.owner ||
      grant.actor !== grant.binding.owner ||
      !grant.binding.agent ||
      !grant.binding.mac ||
      !grant.binding.generation ||
      !grant.clientId ||
      !Number.isSafeInteger(grant.binding.consent_revision) ||
      grant.binding.consent_revision <= 0 ||
      !Number.isFinite(grant.expiresAt) ||
      grant.expiresAt <= (yield* Clock.currentTimeMillis)
    )
      return yield* denied;
    return { grant };
  });
  const eligible = Effect.gen(function* () {
    if (connection.enabled !== true || connection.connectionId !== connectionId)
      return yield* denied;
    const { grant } = yield* authenticate;
    const current = yield* connection.eligibility;
    const driver = current && personalDocumentDriver(current.adapter);
    if (
      !current ||
      current.owner !== grant.binding.owner ||
      current.consentRevision !== grant.binding.consent_revision ||
      !digest(current.providerBindingSha256) ||
      !driver ||
      driver.approval.connectionId !== connectionId ||
      driver.approval.owner !== current.owner ||
      driver.approval.agent !== grant.binding.agent ||
      driver.approval.consentRevision !== current.consentRevision ||
      driver.approval.providerBindingSha256 !== current.providerBindingSha256 ||
      !(yield* driver.current)
    )
      return yield* denied;
    return {
      adapter: current.adapter,
      driver,
      providerBindingSha256: current.providerBindingSha256,
      owner: grant.binding.owner,
      agent: grant.binding.agent,
    };
  });
  return { authenticate, eligible, connectionId, environmentId };
});

export const makePersonalDocumentHost = Effect.fn("PersonalDocument.make")(function* (
  connection: PersonalDocumentConnection,
) {
  const authority = yield* personalDocumentAuthority(connection);
  const { authenticate, connectionId, environmentId } = authority;
  const principal = "personal-document:" + environmentId;
  const signingKey = makeCompanySigningKey.pipe(
    Effect.provideService(ServerSecretStore, yield* ServerSecretStore),
    Effect.provideService(Signature, yield* Signature),
  );
  const registry = yield* ProviderAdapterRegistryV2;
  const receipts = yield* McpLaunchReceipts;
  const threads = yield* ThreadManagementService;
  const folders = yield* ManagedProjectFolders;
  const launcher = yield* ThreadLaunchService;
  const eligible = Effect.gen(function* () {
    const live = yield* authority.eligible;
    if (
      (yield* registry.list()).length !== 1 ||
      (yield* registry.get(live.adapter.instanceId)) !== live.adapter
    )
      return yield* denied;
    return live;
  });
  let pinned: Effect.Success<typeof eligible> | undefined;
  let identity: Host | undefined;
  const probe = Effect.fn("PersonalDocument.probe")(function* (challenge: Challenge) {
    if (
      !challenge ||
      Object.keys(challenge).length !== 2 ||
      !digest(challenge.challenge) ||
      challenge.connectionId !== connectionId
    )
      return yield* denied;
    const live = yield* eligible;
    if (!(yield* live.driver.preflight)) return yield* denied;
    const key = yield* signingKey;
    const host: Host = {
      profile,
      capability: "encrypted_owner_dm_document",
      environmentId,
      environmentKeySha256: companySha256Hex(normalizeCompanyEnvironmentKeyPem(key.publicKey)),
      processGeneration,
    };
    const signature = yield* key.signDigest(
      companySha256Bytes(personalProbeBytes(host, challenge)),
    );
    if (
      pinned &&
      (live.adapter !== pinned.adapter ||
        live.providerBindingSha256 !== pinned.providerBindingSha256 ||
        identity?.environmentKeySha256 !== host.environmentKeySha256)
    )
      return yield* denied;
    pinned = live;
    identity = Object.freeze(host);
    return { host, signature };
  });

  const active = Effect.fn("PersonalDocument.active")(function* (requestId: string) {
    if (!identity || !pinned || !uuid(requestId)) return yield* denied;
    const live = yield* eligible;

    if (
      identity.environmentKeySha256 !==
        companySha256Hex(normalizeCompanyEnvironmentKeyPem((yield* signingKey).publicKey)) ||
      live.adapter !== pinned.adapter ||
      live.providerBindingSha256 !== pinned.providerBindingSha256
    )
      return yield* denied;
    const binding = yield* connection.resolve(requestId);
    const now = yield* Clock.currentTimeMillis;
    if (
      !binding ||
      binding.requestId !== requestId ||
      binding.agent !== live.agent ||
      binding.model !== live.driver.approval.model ||
      binding.owner !== live.owner ||
      !uuid(binding.documentId) ||
      !uuid(binding.workspaceId) ||
      !digest(binding.inputDigest) ||
      binding.fingerprint !==
        personalLaunchFingerprint(
          identity,
          connectionId,
          live.providerBindingSha256,
          binding.inputDigest,
        ) ||
      !Number.isSafeInteger(binding.expiresAt) ||
      binding.expiresAt <= now ||
      binding.expiresAt > now + 900000
    )
      return yield* denied;
    return { binding: { ...binding }, adapter: live.adapter };
  });

  const read = Effect.fn("PersonalDocument.read")(function* (binding: Binding) {
    const saved = yield* receipts.get({
      principalScope: principal,
      clientRequestId: binding.requestId,
      nowMs: yield* Clock.currentTimeMillis,
    });
    if (Option.isNone(saved)) return null;
    const row = saved.value;
    if (
      row.requestFingerprint !== binding.fingerprint ||
      row.threadId !== binding.workspaceId ||
      row.messageId !== binding.documentId
    )
      return yield* denied;
    const projection = yield* threads.getThreadProjection(row.threadId).pipe(Effect.option);
    if (Option.isNone(projection)) return yield* unknown;
    const { thread, runs, turnItems } = projection.value;
    const run = runs.find((r) => r.userMessageId === row.messageId);
    if (
      !thread.unattended ||
      !thread.hidden ||
      !thread.worktreePath ||
      thread.projectId !== row.projectId ||
      thread.modelSelection.model !== binding.model ||
      thread.modelSelection.instanceId !== documentInstance ||
      !run ||
      runs.length !== 1 ||
      (row.runId !== null && row.runId !== run.id)
    )
      return yield* unknown;
    if (row.runId === null) {
      yield* receipts.recordRun({ ...row, runId: run.id });
      const savedRun = yield* receipts.get({ ...row, nowMs: yield* Clock.currentTimeMillis });
      if (
        Option.isNone(savedRun) ||
        savedRun.value.commandId !== row.commandId ||
        savedRun.value.runId !== run.id
      )
        return yield* unknown;
    }
    const result = turnItems.filter((i) => i.type === "assistant_message" && i.runId === run.id);
    const item = result[0];
    const work: Work | null =
      run.status === "completed" &&
      result.length === 1 &&
      item?.type === "assistant_message" &&
      item.status === "completed" &&
      !item.streaming &&
      item.text === syntheticDocument
        ? {
            principal,
            fingerprint: row.requestFingerprint,
            threadId: row.threadId,
            runId: run.id,
            documentSha256,
          }
        : null;
    return {
      threadId: row.threadId,
      runId: run.id,
      status: run.status,
      work,
      projectId: row.projectId,
    };
  });
  const lookup = Effect.fn("PersonalDocument.lookup")(function* (requestId: string) {
    const { binding } = yield* active(requestId);
    const receipt = yield* read(binding);
    if (!receipt) return yield* unknown;
    if (canonical((yield* active(requestId)).binding) !== canonical(binding)) return yield* denied;
    const { threadId, runId, status, work } = receipt;
    return { threadId, runId, status, work };
  });

  const launch = Effect.fn("PersonalDocument.launch")(function* (requestId: string) {
    const { binding, adapter } = yield* active(requestId);
    const driver = personalDocumentDriver(adapter);
    if (!driver || !driver.bind(requestId)) return yield* denied;
    if (yield* read(binding)) return yield* lookup(requestId);
    if (
      (yield* connection.claim({
        profile,
        phase: "launch",
        requestId,
        inputDigest: binding.inputDigest,
      })) !== "admit"
    )
      return yield* unknown;
    const recheck = active(requestId).pipe(
      Effect.map(
        (next) => next.adapter === adapter && canonical(next.binding) === canonical(binding),
      ),
      Effect.orElseSucceed(() => false),
    );
    if (!(yield* driver.preflight) || !(yield* recheck)) return yield* denied;
    const opened = yield* connection.unseal(requestId);
    if (
      !opened ||
      companySha256Hex(opened.sealed) !== binding.inputDigest ||
      opened.body.byteLength !== Buffer.byteLength(syntheticInput) ||
      !Buffer.from(opened.body).equals(Buffer.from(syntheticInput)) ||
      !(yield* recheck)
    )
      return yield* denied;
    const { projectId } = yield* folders.ensureScratchProject;
    const commandId = CommandId.make(NodeCrypto.randomUUID());
    const threadId = ThreadId.make(binding.workspaceId);
    const messageId = MessageId.make(binding.documentId);
    const claim = yield* receipts.claim({
      principalScope: principal,
      clientRequestId: requestId,
      requestFingerprint: binding.fingerprint,
      commandId,
      threadId,
      messageId,
      projectId,
      nowMs: yield* Clock.currentTimeMillis,
    });
    if (!claim.claimed) return yield* lookup(requestId);
    if (!(yield* recheck) || !driver.arm(threadId, recheck)) return yield* denied;
    yield* launchAtumThread(launcher, {
      commandId,
      threadId,
      projectId,
      title: "Document",
      generateTitle: false,
      titleRenamed: true,
      modelSelection: { instanceId: adapter.instanceId, model: binding.model },
      runtimeMode: "approval-required",
      interactionMode: "default",
      hidden: true,
      unattended: true,
      workspaceStrategy: { type: "root" },
      initialMessage: { messageId, text: syntheticInput, attachments: [] },
      createdBy: "agent",
      creationSource: "server",
    }).pipe(
      Effect.onError(() =>
        Effect.sync(() => {
          driver.disarm(threadId);
        }),
      ),
      Effect.mapError(() => "personal_document_unknown" as const),
    );
    return yield* lookup(requestId);
  });

  const document = Effect.fn("PersonalDocument.document")(function* (requestId: string) {
    const { work } = yield* lookup(requestId);
    if (!work) return yield* denied;
    const { threadId, runId } = work;
    const current = yield* active(requestId);
    if (current.binding.fingerprint !== work.fingerprint) return yield* denied;
    const { inputDigest } = current.binding;
    if (
      (yield* connection.claim({
        profile,
        phase: "document",
        requestId,
        inputDigest,
        threadId,
        runId,
        documentSha256,
      })) !== "admit"
    )
      return yield* unknown;
    const { binding } = yield* active(requestId);
    if (canonical(binding) !== canonical(current.binding) || !(yield* read(binding))?.work)
      return yield* denied;
    const file = yield* connection.openNew(binding.documentId);
    const before = yield* file.stat;
    if (before.type !== "File" || before.size !== 0n || Option.getOrNull(before.nlink) !== 1n)
      return yield* denied;
    if (canonical((yield* active(requestId)).binding) !== canonical(binding)) return yield* denied;
    yield* file.writeAll(new TextEncoder().encode(syntheticDocument));
    yield* file.sync;
    yield* file.seek(0n, "start");
    const bytes = yield* file.readAlloc(64);
    const after = yield* file.stat;
    if (
      Option.isNone(bytes) ||
      companySha256Hex(bytes.value) !== documentSha256 ||
      after.size !== BigInt(bytes.value.byteLength) ||
      Option.getOrNull(after.nlink) !== 1n
    )
      return yield* unknown;
    if (canonical((yield* active(requestId)).binding) !== canonical(binding)) return yield* unknown;
    return { documentId: binding.documentId, documentSha256 };
  }, Effect.scoped);

  // Only the private reconciler can resolve a previous generation. This grants
  // no new launch, handle or publication and exposes no message or path.
  const original = Effect.fn("PersonalDocument.original")(function* (
    requestId: string,
    stop: boolean,
  ) {
    const { grant } = yield* authenticate;
    if (!uuid(requestId)) return yield* denied;
    const binding = yield* stop ? connection.fenceStop(requestId) : connection.original(requestId);
    if (
      !binding ||
      binding.requestId !== requestId ||
      binding.owner !== grant.actor ||
      binding.agent !== grant.binding.agent
    )
      return yield* denied;
    const target = yield* read(binding);
    if (!target) return yield* unknown;
    return target;
  });
  const reconcile = Effect.fn("PersonalDocument.reconcile")(function* (requestId: string) {
    const { threadId, runId, status, work } = yield* original(requestId, false);
    return { threadId, runId, status, work };
  });
  const stop = Effect.fn("PersonalDocument.stop")(function* (requestId: string) {
    const target = yield* original(requestId, true);
    if (pinned) pinned.driver.disarm(target.threadId);
    const result = yield* threads.interruptThread({
      threadId: target.threadId,
      runId: target.runId,
      projectId: target.projectId,
      commandId: CommandId.make("personal-stop:" + requestId),
      followRestart: false,
    });
    return result.type;
  });
  return { probe, launch, lookup, document, stop, reconcile };
});
