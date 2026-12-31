import { CodexSettings, ProviderInstanceId, type ThreadId } from "@t3tools/contracts";
import * as IdAllocator from "@t3tools/provider-core/server/IdAllocator";
import * as McpProviderSessions from "@t3tools/provider-core/server/McpProviderSessions";
import * as ProviderAdapter from "@t3tools/provider-core/server/ProviderAdapter";
import type { CodexAppServerClient } from "effect-codex-app-server/client";
import { CodexAppServerRequestError } from "effect-codex-app-server/errors";
import type * as Codex from "effect-codex-app-server/schema";
import * as Clock from "effect/Clock";
import * as Digest from "effect/crypto/Digest";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Schema from "effect/Schema";
import type * as Scope from "effect/Scope";
import { ServerConfig } from "../config.ts";
import { makeCodexAdapter } from "../orchestration-v2/Adapters/CodexAdapter.ts";
import { buildCodexInitializeParams } from "../provider/CodexProvider.ts";
import { wrapCodexAdapterForAtum } from "../provider/Drivers/AtumCodexDriver.ts";
import {
  codexUnattendedTempRoot,
  prepareUnattendedCodexHome,
} from "../provider/Drivers/CodexUnattendedHomeLayout.ts";
import {
  CODEX_UNATTENDED_APP_SERVER_CONFIG,
  codexUnattendedAppServerArgs,
} from "../provider/codexUnattendedLaunchArgs.ts";
import {
  companySha256Hex,
  companyWorkCanonicalJson as canonical,
  isCompanySha256Hex as digest,
  isCompanyUuid as uuid,
} from "./company/companyProtocol.ts";

const settings = Schema.decodeSync(CodexSettings)({});
const unattended = { unattended: true } as const;
export const syntheticInput = "Create one document\n";
export const syntheticDocument = "One document\n";
export const documentInstance = ProviderInstanceId.make("personal-document");

type Adapter = ProviderAdapter.ProviderAdapter["Service"];
type Client = CodexAppServerClient["Service"];
type Fence = Effect.Effect<boolean>;
type Live<A> = Effect.Effect<A | null, "unavailable">;

// Private authority. Never accept a selection or a process from a request.
// The application must attest the same isolated process after opening it.
export interface PersonalCodexApproval {
  connectionId: string;
  owner: string;
  agent: string;
  consentRevision: number;
  providerBindingSha256: string;
  accountIdSha256: string;
  driver: "codex";
  buildSha256: string;
  version: string;
  model: string;
  plan: "plus" | "pro";
  permission: "encrypted_owner_dm_document";
  exclusiveChatgptLogin: true;
  isolatedToolFreeProcess: true;
  liveOwnerOnlyRecipient: true;
  enforcedSpendLimit: 0;
  paidFallback: false;
  automaticRetry: false;
}

export interface PersonalCodexApplication {
  readonly enabled?: boolean;
  readonly authorize: (
    client: Client | null,
    requestId: string | null,
  ) => Live<PersonalCodexApproval>;
  readonly openIsolated: (launch: {
    readonly buildSha256: string;
    readonly cwd: string;
    readonly args: readonly string[];
    readonly environment: { HOME: string; CODEX_HOME: string };
  }) => Effect.Effect<Client, "unavailable", Scope.Scope>;
}

const denied = Effect.fail("personal_document_refused" as const);
const armed = new WeakMap<
  Adapter,
  {
    approval: Readonly<PersonalCodexApproval>;
    current: Fence;
    preflight: Fence;
    bind: (requestId: string) => boolean;
    arm: (id: ThreadId, fence: Fence) => boolean;
    disarm: (id: ThreadId) => void;
  }
>();
export const personalDocumentDriver = (adapter: Adapter) => armed.get(adapter);

function allowance(
  response: Codex.V2GetAccountRateLimitsResponse,
  approval: PersonalCodexApproval,
  now: number,
) {
  const limits = response.rateLimits;
  const valid = (window: typeof limits.primary) =>
    window &&
    Number.isInteger(window.usedPercent) &&
    window.usedPercent >= 0 &&
    window.usedPercent < 100 &&
    Number.isSafeInteger(window.resetsAt) &&
    (window.resetsAt ?? 0) > now / 1000;
  return (
    response.accountId &&
    companySha256Hex(response.accountId) === approval.accountIdSha256 &&
    response.ordinaryUsageAllowed === true &&
    limits.limitId === "codex" &&
    limits.planType === approval.plan &&
    limits.rateLimitReachedType == null &&
    (response.rateLimitResetCredits == null ||
      response.rateLimitResetCredits.availableCount === 0) &&
    limits.individualLimit == null &&
    limits.spendControlReached === false &&
    limits.credits?.hasCredits === false &&
    limits.credits.unlimited === false &&
    limits.credits.balance === "0" &&
    valid(limits.primary) &&
    // Pro reports one weekly window and no secondary. Any other missing window is ambiguous.
    (valid(limits.secondary) ||
      (approval.plan === "pro" &&
        limits.secondary == null &&
        limits.primary?.windowDurationMins === 10080)) &&
    (!response.rateLimitsByLimitId ||
      canonical(response.rateLimitsByLimitId) === canonical({ codex: limits }))
  );
}

function cleanConfig(
  { config, layers, origins }: Codex.V2ConfigReadResponse,
  home: string,
  model: string,
) {
  const allowed = ({ name }: Codex.V2ConfigReadResponse__ConfigLayerMetadata) =>
    name.type === "sessionFlags" ||
    (name.type === "user" && !name.profile && name.file === home + "/config.toml");
  const features = config.features;
  return (
    layers?.some((l) => l.name.type === "sessionFlags") &&
    layers.every(allowed) &&
    Object.values(origins).every(allowed) &&
    config.forced_login_method === "chatgpt" &&
    config.model_provider === "openai" &&
    config.model === model &&
    config.service_tier == null &&
    !config.instructions &&
    !config.tools?.web_search &&
    !config.developer_instructions &&
    config.sandbox_mode === "read-only" &&
    config.approval_policy === "never" &&
    config.web_search === "disabled" &&
    config.sandbox_workspace_write?.network_access === false &&
    ["mcp_servers", "plugins", "hooks", "model_providers", "profiles"].every(
      (key) => config[key] == null || canonical(config[key]) === "{}",
    ) &&
    features &&
    typeof features === "object" &&
    !Array.isArray(features) &&
    Object.entries(features).every(
      ([key, value]) => value === false || key === "skip_host_skill_discovery",
    ) &&
    Object.entries(CODEX_UNATTENDED_APP_SERVER_CONFIG).every(
      ([key, value]) =>
        !key.startsWith("features.") || Reflect.get(features, key.slice(9)) === value,
    )
  );
}

export const makePersonalDocumentAdapter = Effect.fn("PersonalDocument.adapter")(function* (
  application: PersonalCodexApplication,
) {
  if (application.enabled !== true) return yield* denied;
  const approved = yield* application.authorize(null, null);
  if (
    !approved ||
    !uuid(approved.connectionId) ||
    !approved.owner ||
    !approved.agent ||
    !Number.isSafeInteger(approved.consentRevision) ||
    approved.consentRevision <= 0 ||
    !digest(approved.providerBindingSha256) ||
    !digest(approved.accountIdSha256) ||
    !digest(approved.buildSha256) ||
    approved.driver !== "codex" ||
    !/^\d+\.\d+\.\d+$/u.test(approved.version) ||
    !/^gpt-[a-z0-9.-]+$/u.test(approved.model) ||
    (approved.plan !== "pro" && approved.plan !== "plus") ||
    approved.permission !== "encrypted_owner_dm_document" ||
    approved.exclusiveChatgptLogin !== true ||
    approved.isolatedToolFreeProcess !== true ||
    approved.liveOwnerOnlyRecipient !== true ||
    approved.enforcedSpendLimit !== 0 ||
    approved.automaticRetry !== false ||
    approved.paidFallback !== false
  )
    return yield* denied;
  const approval = Object.freeze({ ...approved });
  const { model } = approval;
  const path = yield* Path.Path;
  const serverConfig = yield* ServerConfig;
  const fs = yield* FileSystem.FileSystem;
  const home = yield* prepareUnattendedCodexHome({
    sourceHomePath: null,
    runtimeTempRoot: codexUnattendedTempRoot(path, serverConfig.stateDir, documentInstance),
  });
  const cwd = yield* fs.makeTempDirectoryScoped({
    directory: path.dirname(home),
    prefix: "empty-",
  });
  const client = yield* application.openIsolated({
    buildSha256: approval.buildSha256,
    cwd,
    environment: { HOME: home, CODEX_HOME: home },
    args: [
      ...codexUnattendedAppServerArgs(),
      "-c",
      'forced_login_method="chatgpt"',
      "-c",
      'model_provider="openai"',
      "-c",
      "model=" + canonical(model),
    ],
  });
  let closed = false;
  let opened = false;
  let requestId: string | null = null;
  let pending: { id: ThreadId; fence: Fence } | undefined;
  const bind = (id: string) => (requestId ??= id) === id;
  const arm = (id: ThreadId, fence: Fence) => {
    if (!requestId || pending || opened || closed) return false;
    pending = { id, fence };
    return true;
  };
  const disarm = (id: ThreadId) => {
    if (pending?.id === id) pending = undefined;
  };
  const close = Effect.sync(() => {
    closed = true;
    pending = undefined;
  });
  yield* Effect.addFinalizer(() => close);
  yield* client.awaitTermination.pipe(Effect.ignore, Effect.ensuring(close), Effect.forkScoped);
  const current = Effect.suspend(() => application.authorize(client, requestId)).pipe(
    Effect.timeout("2 seconds"),
    Effect.map(
      (live) =>
        application.enabled === true &&
        !closed &&
        live !== null &&
        canonical(live) === canonical(approval),
    ),
    Effect.orElseSucceed(() => false),
  );
  if (!(yield* current)) return yield* denied;
  const initialized = yield* client
    .request("initialize", buildCodexInitializeParams())
    .pipe(Effect.timeout("3 seconds"));
  if (
    initialized.codexHome !== home ||
    /\/(\S+)/u.exec(initialized.userAgent)?.[1] !== approval.version
  )
    return yield* denied;
  yield* client.notify("initialized", undefined);

  const readConfig = client.request("config/read", { cwd, includeLayers: true });
  const preflight = Effect.gen(function* () {
    if (!(yield* current) || !cleanConfig(yield* readConfig, home, model)) return false;
    const login = yield* client.request("account/read", { refreshToken: false });
    if (
      !login.requiresOpenaiAuth ||
      login.account?.type !== "chatgpt" ||
      login.account.planType !== approval.plan
    )
      return false;
    const usage = yield* client.request("account/rateLimits/read", null);
    if (!allowance(usage, approval, yield* Clock.currentTimeMillis)) return false;
    return yield* current;
  }).pipe(
    Effect.timeout("2 seconds"),
    Effect.orElseSucceed(() => false),
  );

  const refuse = Effect.fail(
    new CodexAppServerRequestError({
      method: "personal",
      code: -32600,
      errorMessage: "personal_document_refused",
    }),
  );
  const adapter: Adapter = wrapCodexAdapterForAtum(
    yield* makeCodexAdapter({
      instanceId: documentInstance,
      settings,
      environment: {},
      digest: yield* Digest.Digest,
      fileSystem: fs,
      idAllocator: yield* IdAllocator.IdAllocatorV2,
      serverConfig,
      sampleUsage: { record: () => Effect.void },
      clientFactory: {
        open: Effect.fn("PersonalDocument.open")(function* (input) {
          const fence = pending?.id === input.threadId ? pending.fence : undefined;
          if (
            opened ||
            !fence ||
            input.runtimePolicy.workspace ||
            input.runtimePolicy.environment
          ) {
            return yield* new ProviderAdapter.ProviderAdapterOpenSessionError({
              driver: adapter.driver,
              providerSessionId: input.providerSessionId,
              cause: "personal_document_refused",
            });
          }
          opened = true;
          let threadId: string | undefined;
          let started = false;
          // Reconstruct the two allowed writes. Drop context, shared permissions,
          // tools, prompts, service tiers, provider overrides and resume state.
          const request = Effect.fn("PersonalDocument.request")(function* (
            method: string,
            params: unknown,
          ) {
            if (method === "initialize") return initialized;
            if (method === "config/read") return yield* readConfig;
            if (method === "thread/start" && !started) {
              started = true;
              if (!(yield* preflight) || !(yield* fence)) return yield* refuse;
              const response = yield* client.request("thread/start", {
                cwd,
                model,
                modelProvider: "openai",
                ephemeral: true,
                approvalPolicy: "never",
                sandbox: "read-only",
                config: { ...CODEX_UNATTENDED_APP_SERVER_CONFIG, forced_login_method: "chatgpt" },
                developerInstructions: "Return exactly One document followed by one newline.",
              });
              const { thread, sandbox } = response;
              if (
                response.model !== model ||
                response.modelProvider !== "openai" ||
                response.serviceTier != null ||
                response.cwd !== cwd ||
                response.approvalPolicy !== "never" ||
                response.approvalsReviewer !== "user" ||
                sandbox.type !== "readOnly" ||
                sandbox.networkAccess !== false ||
                response.instructionSources?.length ||
                !thread.id ||
                thread.cliVersion !== approval.version ||
                thread.modelProvider !== "openai" ||
                (thread.model != null && thread.model !== model) ||
                thread.projectId !== null ||
                thread.path != null ||
                thread.gitInfo != null ||
                thread.cwd !== cwd ||
                !thread.ephemeral ||
                thread.turns.length ||
                thread.parentThreadId ||
                thread.forkedFromId
              )
                return yield* refuse;
              threadId = thread.id;
              return response;
            }
            if (
              !threadId ||
              !params ||
              typeof params !== "object" ||
              !("threadId" in params) ||
              params.threadId !== threadId
            )
              return yield* refuse;
            if (
              method === "turn/interrupt" &&
              "turnId" in params &&
              typeof params.turnId === "string"
            )
              return yield* client.request("turn/interrupt", { threadId, turnId: params.turnId });
            if (method !== "turn/start" || pending?.id !== input.threadId) return yield* refuse;
            pending = undefined;
            const turn = params as Codex.V2TurnStartParams;
            const item = turn.input[0];
            if (
              turn.model !== model ||
              turn.input.length !== 1 ||
              item?.type !== "text" ||
              item.text !== syntheticInput ||
              !(yield* preflight) ||
              !(yield* fence)
            )
              return yield* refuse;
            return yield* client.request("turn/start", {
              threadId,
              cwd,
              model,
              input: [{ type: "text", text: syntheticInput }],
              approvalPolicy: "never",
              sandboxPolicy: { type: "readOnly", networkAccess: false },
            });
          });
          const restricted: Client = {
            ...client,
            request: request as Client["request"],
            notify: () => Effect.void,
            raw: { ...client.raw, request: () => refuse, notify: () => refuse },
            handleServerRequest: (method) => client.handleServerRequest(method, () => refuse),
            handleUnknownServerRequest: () => client.handleUnknownServerRequest(() => refuse),
          };
          return restricted;
        }),
      },
    }).pipe(Effect.provide(McpProviderSessions.layer)),
    new Map(),
  );
  const guarded: Adapter = {
    ...adapter,
    openSession: (input) =>
      adapter.openSession({ ...input, ...unattended }).pipe(
        Effect.map((session) => ({
          ...session,
          startTurn: (turn) => {
            if (
              !turn.appThread.unattended ||
              !turn.appThread.hidden ||
              !turn.appThread.worktreePath ||
              turn.runtimePolicy.cwd !== turn.appThread.worktreePath ||
              turn.threadId !== input.threadId ||
              turn.resume ||
              turn.restartContinuationOfRunId ||
              turn.nativeThreadHasTurns ||
              turn.appContext?.length ||
              turn.message.attachments.length ||
              turn.message.text !== syntheticInput ||
              turn.modelSelection.model !== model ||
              turn.runtimePolicy.environment ||
              turn.runtimePolicy.workspace
            )
              return Effect.fail(
                new ProviderAdapter.ProviderAdapterProtocolError({
                  driver: adapter.driver,
                  detail: "personal_document_refused",
                }),
              );
            return session.startTurn(turn);
          },
        })),
      ),
  };
  Object.freeze(guarded);
  armed.set(guarded, Object.freeze({ approval, current, preflight, bind, arm, disarm }));
  return guarded;
});
