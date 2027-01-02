// oxlint-disable effecttsgo/node-builtin-import -- Creates isolated temp WorkService fixtures and verifies 0o600/0o700 permissions and Ed25519 DER keys.
import * as NodeCrypto from "node:crypto";
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { describe, expect, it } from "@effect/vitest";
import {
  AuthAccessReadScope,
  AuthOrchestrationOperateScope,
  AuthOrchestrationReadScope,
  AuthRelayReadScope,
  type ManagedPolicyDocument,
  ProjectId,
  ProviderDriverKind,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
} from "@t3tools/provider-acp/server/adapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import { HttpBody, HttpClient, HttpClientRequest, HttpRouter } from "effect/http";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import { getOrCreateEnvironmentKeyPairFromSecretStore } from "../cloud/environmentKeys.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  type CompanyModeActive,
  computeCompanyProfileDigest,
  layerActive as layerCompanyModeActive,
} from "./company/companyMode.ts";
import { wrapEnvironmentAuthForAtum } from "./environmentAuthWrapper.ts";
import {
  PERSONAL_AGENT_CONTROL_PATH,
  PersonalAgentRuntime,
  type PersonalAgentRuntimeHooks,
  type PersonalAgentState,
  layerPersonalAgentRoute,
} from "./personalAgentHttp.ts";
import { mainSubject, workServiceLabel } from "./workService.ts";

const EXECUTOR_ID = "12345678-1234-4321-8000-123456789abc";
const OTHER_EXECUTOR_ID = "22345678-1234-4321-8000-123456789def";
const OWNER_FINGERPRINT = "A".repeat(43);
const AGENT_FINGERPRINT = "B".repeat(43);
const SECRET_ACCESS_TOKEN = "syt_personal_agent_top_secret_token_do_not_persist";

const VALID_COMPANY_PROFILE: ManagedPolicyDocument = {
  schemaVersion: 1,
  organization: "Acme Corp",
  limits: {
    maxRuntimeMode: "approval-required",
    webhookTasks: false,
    browserCookieImport: false,
    previewTunnel: false,
    providers: { allowedDrivers: [ProviderDriverKind.make("acpRegistry")] },
  },
};

function makeCompanyActive(workspaceRoot: string): CompanyModeActive {
  return {
    companyId: "comp_c3_http",
    designation: { id: "desig_c3", epoch: 1 },
    homeId: "home_c3",
    binding: { designation: "desig_c3", homeId: "home_c3" },
    boundProjectId: ProjectId.make("project:company-c3"),
    workspaceRoot,
    trustedLaunch: {
      instanceId: COMPANY_MANAGED_INSTANCE_ID,
      driver: COMPANY_MANAGED_DRIVER_KIND,
      commandPath: "/Applications/Atum.app/Contents/Resources/bin/hermes-acp",
      commandArgs: ["--company-managed"],
      environment: { PATH: "/usr/bin:/bin" },
    },
    profileDigest: computeCompanyProfileDigest(VALID_COMPANY_PROFILE),
    effectivePolicyDocument: VALID_COMPANY_PROFILE,
    connectorUrl: undefined,
    connectorToken: undefined,
  };
}

function createWorkServiceFixture() {
  const home = NodeFS.realpathSync(
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-c3-http-")),
  );
  const baseDir = NodePath.join(
    home,
    "Library/Application Support/Atum/WorkServices",
    "c".repeat(64),
  );
  for (const dir of [
    baseDir,
    NodePath.join(baseDir, "runtime"),
    NodePath.join(baseDir, "runtime/versions"),
    NodePath.join(baseDir, "runtime/launcher"),
    NodePath.join(baseDir, "userdata"),
    NodePath.join(baseDir, "userdata/secrets"),
  ]) {
    NodeFS.mkdirSync(dir, { recursive: true, mode: 0o700 });
    NodeFS.chmodSync(dir, 0o700);
  }
  const statePath = NodePath.join(baseDir, "runtime/service-state.json");
  NodeFS.writeFileSync(statePath, JSON.stringify({ protocol: 4, activeVersion: "1.2.3" }), {
    mode: 0o600,
  });
  NodeFS.chmodSync(statePath, 0o600);
  const env: NodeJS.ProcessEnv = {
    HOME: home,
    T3CODE_HOME: baseDir,
    T3_BOOT_SERVICE_UNIT: `${workServiceLabel(baseDir)}.plist`,
  };
  return { home, baseDir, stateDir: NodePath.join(baseDir, "userdata"), env };
}

const makeTestServer = (input: {
  readonly baseDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly hooks?: PersonalAgentRuntimeHooks;
  readonly companyMode?: CompanyModeActive;
  readonly bypassAuthWrapper?: boolean;
}) =>
  Effect.gen(function* () {
    const baseDeps = Layer.mergeAll(
      NodeServices.layer,
      NodePlatformCrypto.layer,
      Layer.succeed(HostProcess.Environment, input.env),
    );
    const layerConfig = Layer.effect(
      ServerConfig.ServerConfig,
      Effect.gen(function* () {
        const cfg = yield* ServerConfig.ServerConfig;
        return {
          ...cfg,
          mode: "desktop" as const,
          host: "127.0.0.1",
          port: 3773,
          baseDir: input.baseDir,
          stateDir: NodePath.join(input.baseDir, "userdata"),
          dbPath: NodePath.join(input.baseDir, "userdata/statev2.sqlite"),
          secretsDir: NodePath.join(input.baseDir, "userdata/secrets"),
        };
      }),
    ).pipe(Layer.provide(ServerConfig.layerTest(input.baseDir, input.baseDir)));

    const secretStoreLayer = ServerSecretStore.layer.pipe(
      Layer.provide(layerConfig),
      Layer.provide(baseDeps),
    );
    const companyLayer = input.companyMode
      ? layerCompanyModeActive(input.companyMode)
      : Layer.empty;
    const authLayer = input.bypassAuthWrapper
      ? EnvironmentAuth.layer.pipe(
          Layer.provideMerge(SessionStore.layer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(secretStoreLayer),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provide(layerConfig),
          Layer.provide(baseDeps),
        )
      : wrapEnvironmentAuthForAtum().pipe(
          Layer.provide(companyLayer),
          Layer.provide(ManagedPolicy.layerTest()),
          Layer.provideMerge(SqlitePersistence.layerMemory),
          Layer.provide(secretStoreLayer),
          Layer.provide(ServerEnvironment.layerIdentity),
          Layer.provide(layerConfig),
          Layer.provide(baseDeps),
        );
    const runtimeLayer = (
      input.hooks ? PersonalAgentRuntime.layerWithHooks(input.hooks) : PersonalAgentRuntime.layer
    ).pipe(Layer.provide(secretStoreLayer), Layer.provide(layerConfig));

    const routeLayer = layerPersonalAgentRoute.pipe(
      Layer.provideMerge(authLayer),
      Layer.provideMerge(runtimeLayer),
      Layer.provideMerge(secretStoreLayer),
      Layer.provide(companyLayer),
      Layer.provide(layerConfig),
      Layer.provide(baseDeps),
    );

    const services = yield* Layer.build(
      HttpRouter.serve(routeLayer, { disableListenLog: true, disableLogger: true }).pipe(
        Layer.provideMerge(NodeHttpServer.layerTest),
        Layer.provide(baseDeps),
      ),
    );
    return {
      httpClient: Context.get(services, HttpClient.HttpClient),
      sessions: Context.get(services, SessionStore.SessionStore),
      secrets: Context.get(services, ServerSecretStore.ServerSecretStore),
    };
  });

const postJson = (
  httpClient: HttpClient.HttpClient,
  body: unknown,
  opts?: {
    readonly token?: string;
    readonly contentType?: string;
    readonly rawBody?: string;
    readonly extraHeaders?: Record<string, string>;
  },
) => {
  const payload = opts?.rawBody ?? JSON.stringify(body);
  let req = HttpClientRequest.post(PERSONAL_AGENT_CONTROL_PATH).pipe(
    HttpClientRequest.setBody(
      HttpBody.text(payload, opts?.contentType ?? "application/json; charset=utf-8"),
    ),
  );
  if (opts?.token !== undefined) {
    req = HttpClientRequest.bearerToken(req, opts.token);
  }
  if (opts?.extraHeaders) {
    for (const [k, v] of Object.entries(opts.extraHeaders)) {
      req = HttpClientRequest.setHeader(req, k, v);
    }
  }
  return httpClient.execute(req);
};

describe("Contract C3 personal-agent HTTP route (POST /api/atum/personal-agent)", () => {
  it.live(
    "completes full lifecycle status -> prepare -> put -> confirm -> status -> remove with strict secret isolation",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* Effect.acquireRelease(
            Effect.sync(() => createWorkServiceFixture()),
            ({ home }) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
          );
          const events: Array<string> = [];
          let capturedPutStoreKey: Uint8Array | undefined;
          let capturedPutToken: string | undefined;
          let capturedConfirmState: PersonalAgentState | undefined;

          const { httpClient, sessions, secrets } = yield* makeTestServer({
            baseDir: fixture.baseDir,
            env: fixture.env,
            hooks: {
              onPut: (state, credential, storeKey) =>
                Effect.sync(() => {
                  events.push(`put:${state.state}`);
                  capturedPutToken = credential.accessToken;
                  capturedPutStoreKey = storeKey;
                }),
              onConfirm: (state) =>
                Effect.sync(() => {
                  events.push(`confirm:${state.state}`);
                  capturedConfirmState = state;
                }),
              onRemove: (executorId) =>
                Effect.sync(() => {
                  events.push(`remove:${executorId}`);
                }),
            },
          });

          const c3 = yield* sessions.issue({
            subject: mainSubject(fixture.baseDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });

          // 1. Initial status -> off
          const status0 = yield* postJson(httpClient, { op: "status" }, { token: c3.token });
          expect(status0.status).toBe(200);
          expect(status0.headers["cache-control"]).toBe("no-store");
          expect(yield* status0.json).toEqual({ state: "off" });

          // 2. prepare -> generates dedicated Ed25519 key distinct from environment key
          const envKeyPair = yield* getOrCreateEnvironmentKeyPairFromSecretStore(secrets).pipe(
            Effect.provide(NodePlatformCrypto.layer),
          );
          const envSpkiDer = NodeCrypto.createPublicKey(envKeyPair.publicKey).export({
            format: "der",
            type: "spki",
          });

          const prep1 = yield* postJson(httpClient, { op: "prepare" }, { token: c3.token });
          expect(prep1.status).toBe(200);
          expect(prep1.headers["cache-control"]).toBe("no-store");
          const key1 = (yield* prep1.json) as { servicePublicKey: string; keyId: string };
          const spki1 = Buffer.from(key1.servicePublicKey, "base64");
          expect(spki1.toString("base64")).toBe(key1.servicePublicKey);
          expect(key1.keyId).toBe(
            NodeCrypto.createHash("sha256").update(spki1).digest("base64url"),
          );
          expect(key1.keyId).toMatch(/^[A-Za-z0-9_-]{43}$/u);
          expect(spki1.equals(envSpkiDer)).toBe(false);
          expect(
            NodeCrypto.createPublicKey({ key: spki1, format: "der", type: "spki" })
              .asymmetricKeyType,
          ).toBe("ed25519");

          // Second prepare is stable
          const prep2 = yield* postJson(httpClient, { op: "prepare" }, { token: c3.token });
          expect(prep2.status).toBe(200);
          expect(yield* prep2.json).toEqual(key1);

          // Secret stored under dedicated name
          const storedPkcs8 = yield* secrets.get("personal-agent-ed25519-pkcs8");
          expect(Option.isSome(storedPkcs8)).toBe(true);

          // 3. put -> pending_confirm, workload key created, accessToken NEVER written to disk
          const now = yield* Clock.currentTimeMillis;
          const putRes = yield* postJson(
            httpClient,
            {
              op: "put",
              assignment: {
                executorId: EXECUTOR_ID,
                baseUrl: "https://matrix.example.com",
                userId: "@agent:example.com",
                roomId: "!room123:example.com",
                keyId: key1.keyId,
              },
              ownerDevice: "OWNERDEV01",
              ownerFingerprint: OWNER_FINGERPRINT,
              credential: {
                accessToken: SECRET_ACCESS_TOKEN,
                expiresAt: now + 600_000,
              },
            },
            { token: c3.token },
          );
          expect(putRes.status).toBe(200);
          expect(putRes.headers["cache-control"]).toBe("no-store");
          expect(yield* putRes.json).toEqual({ state: "pending_confirm" });
          expect(capturedPutToken).toBe(SECRET_ACCESS_TOKEN);
          expect(capturedPutStoreKey?.byteLength).toBe(32);

          // Verify 32-byte store key exists in ServerSecretStore
          const storedMatrixKey = yield* secrets.get("personal-agent-matrix-store-key");
          expect(Option.isSome(storedMatrixKey)).toBe(true);
          if (Option.isSome(storedMatrixKey)) {
            expect(storedMatrixKey.value.byteLength).toBe(32);
            expect(
              Buffer.from(storedMatrixKey.value).equals(Buffer.from(capturedPutStoreKey!)),
            ).toBe(true);
          }

          // Verify state file permissions (0o600 inside 0o700 dir) and zero token leakage on disk
          const stateFile = NodePath.join(fixture.stateDir, "personal-agent-state.json");
          const dirStat = NodeFS.statSync(fixture.stateDir);
          const fileStat = NodeFS.statSync(stateFile);
          expect(dirStat.mode & 0o777).toBe(0o700);
          expect(fileStat.mode & 0o777).toBe(0o600);
          const rawStateOnDisk = NodeFS.readFileSync(stateFile, "utf8");
          expect(rawStateOnDisk).not.toContain(SECRET_ACCESS_TOKEN);
          expect(rawStateOnDisk).not.toContain("accessToken");
          expect(rawStateOnDisk).not.toContain("credential");
          const persisted = JSON.parse(rawStateOnDisk) as PersonalAgentState;
          expect(persisted.state).toBe("pending_confirm");
          expect(persisted.ownerDevice).toBe("OWNERDEV01");
          expect(persisted.ownerFingerprint).toBe(OWNER_FINGERPRINT);

          // 4. confirm rejects same fingerprint as ownerFingerprint or wrong executorId
          const sameFpRes = yield* postJson(
            httpClient,
            {
              op: "confirm",
              executorId: EXECUTOR_ID,
              agentFingerprint: OWNER_FINGERPRINT,
            },
            { token: c3.token },
          );
          expect(sameFpRes.status).toBe(409);
          expect(sameFpRes.headers["cache-control"]).toBe("no-store");

          const wrongExecRes = yield* postJson(
            httpClient,
            {
              op: "confirm",
              executorId: OTHER_EXECUTOR_ID,
              agentFingerprint: AGENT_FINGERPRINT,
            },
            { token: c3.token },
          );
          expect(wrongExecRes.status).toBe(409);
          expect(wrongExecRes.headers["cache-control"]).toBe("no-store");

          // Valid confirm -> ready
          const confirmRes = yield* postJson(
            httpClient,
            {
              op: "confirm",
              executorId: EXECUTOR_ID,
              agentFingerprint: AGENT_FINGERPRINT,
            },
            { token: c3.token },
          );
          expect(confirmRes.status).toBe(200);
          expect(confirmRes.headers["cache-control"]).toBe("no-store");
          expect(yield* confirmRes.json).toEqual({ state: "ready" });
          expect(capturedConfirmState?.agentFingerprint).toBe(AGENT_FINGERPRINT);

          // 5. status -> ready (zero secrets/tokens/keys/assignment echoed)
          const statusReady = yield* postJson(httpClient, { op: "status" }, { token: c3.token });
          expect(statusReady.status).toBe(200);
          expect(statusReady.headers["cache-control"]).toBe("no-store");
          expect(yield* statusReady.json).toEqual({ state: "ready" });

          // 6. remove -> off, wipes state file and both dedicated secrets
          const removeRes = yield* postJson(
            httpClient,
            { op: "remove", executorId: EXECUTOR_ID },
            { token: c3.token },
          );
          expect(removeRes.status).toBe(200);
          expect(removeRes.headers["cache-control"]).toBe("no-store");
          expect(yield* removeRes.json).toEqual({ state: "off" });
          expect(NodeFS.existsSync(stateFile)).toBe(false);
          expect(Option.isNone(yield* secrets.get("personal-agent-ed25519-pkcs8"))).toBe(true);
          expect(Option.isNone(yield* secrets.get("personal-agent-matrix-store-key"))).toBe(true);
          // Environment key pair remains untouched
          expect(Option.isSome(yield* secrets.get("cloud-link-ed25519-key-pair"))).toBe(true);

          const statusAfter = yield* postJson(httpClient, { op: "status" }, { token: c3.token });
          expect(statusAfter.status).toBe(200);
          expect(yield* statusAfter.json).toEqual({ state: "off" });
          expect(events).toEqual(["put:pending_confirm", "confirm:ready", `remove:${EXECUTOR_ID}`]);
        }),
      ),
  );

  it.live("enforces auth, framing, schema, HTTPS, keyId, and expiry security denials", () =>
    Effect.scoped(
      Effect.gen(function* () {
        const fixture = yield* Effect.acquireRelease(
          Effect.sync(() => createWorkServiceFixture()),
          ({ home }) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
        );
        const { httpClient, sessions } = yield* makeTestServer({
          baseDir: fixture.baseDir,
          env: fixture.env,
        });

        const c3 = yield* sessions.issue({
          subject: mainSubject(fixture.baseDir),
          method: "bearer-access-token",
          scopes: [AuthOrchestrationOperateScope],
        });
        const readOnlyMain = yield* sessions.issue({
          subject: mainSubject(fixture.baseDir),
          method: "bearer-access-token",
          scopes: [AuthOrchestrationReadScope, AuthRelayReadScope, AuthAccessReadScope],
        });
        const pairedPhone = yield* sessions.issue({
          subject: "paired-phone",
          method: "bearer-access-token",
          scopes: [AuthOrchestrationOperateScope],
        });

        // Auth denials: unauthenticated, read-only $LABEL.main, paired session
        for (const token of [undefined, readOnlyMain.token, pairedPhone.token]) {
          const res = yield* postJson(httpClient, { op: "status" }, token ? { token } : undefined);
          expect(res.status).toBe(401);
          expect(res.headers["cache-control"]).toBe("no-store");
        }

        // Excess JSON property (top-level)
        const excessTop = yield* postJson(
          httpClient,
          { op: "status", extra: true },
          { token: c3.token },
        );
        expect(excessTop.status).toBe(400);
        expect(excessTop.headers["cache-control"]).toBe("no-store");

        // Oversized body (> 4096 bytes)
        const oversized = yield* postJson(
          httpClient,
          {},
          {
            token: c3.token,
            rawBody: JSON.stringify({ op: "status", pad: "x".repeat(4100) }),
          },
        );
        expect(oversized.status).toBe(413);
        expect(oversized.headers["cache-control"]).toBe("no-store");

        // Wrong content-type
        const badCt = yield* postJson(
          httpClient,
          { op: "status" },
          { token: c3.token, contentType: "text/plain" },
        );
        expect(badCt.status).toBe(400);
        expect(badCt.headers["cache-control"]).toBe("no-store");

        // put before prepare -> 409 (no stored key yet)
        const now = yield* Clock.currentTimeMillis;
        const basePut = {
          op: "put" as const,
          assignment: {
            executorId: EXECUTOR_ID,
            baseUrl: "https://matrix.example.com",
            userId: "@agent:example.com",
            roomId: "!opaqueRoomId",
            keyId: "C".repeat(43),
          },
          ownerDevice: "OWNER01",
          ownerFingerprint: OWNER_FINGERPRINT,
          credential: { accessToken: SECRET_ACCESS_TOKEN, expiresAt: now + 60_000 },
        };
        const putBeforePrepare = yield* postJson(httpClient, basePut, { token: c3.token });
        expect(putBeforePrepare.status).toBe(409);
        expect(putBeforePrepare.headers["cache-control"]).toBe("no-store");

        // Prepare key for remaining put validation tests
        const prepRes = yield* postJson(httpClient, { op: "prepare" }, { token: c3.token });
        const { keyId } = (yield* prepRes.json) as { keyId: string };

        // Non-HTTPS baseUrl -> 400
        const httpBaseUrl = yield* postJson(
          httpClient,
          {
            ...basePut,
            assignment: { ...basePut.assignment, keyId, baseUrl: "http://matrix.example.com" },
          },
          { token: c3.token },
        );
        expect(httpBaseUrl.status).toBe(400);
        expect(httpBaseUrl.headers["cache-control"]).toBe("no-store");

        // Excess property nested in assignment -> 400
        const excessNested = yield* postJson(
          httpClient,
          {
            ...basePut,
            assignment: { ...basePut.assignment, keyId, unexpected: "nope" },
          },
          { token: c3.token },
        );
        expect(excessNested.status).toBe(400);
        expect(excessNested.headers["cache-control"]).toBe("no-store");

        // Mismatched keyId -> 409
        const badKeyId = yield* postJson(
          httpClient,
          {
            ...basePut,
            assignment: { ...basePut.assignment, keyId: "Z".repeat(43) },
          },
          { token: c3.token },
        );
        expect(badKeyId.status).toBe(409);
        expect(badKeyId.headers["cache-control"]).toBe("no-store");

        // Expired credential.expiresAt -> 400
        const expired = yield* postJson(
          httpClient,
          {
            ...basePut,
            assignment: { ...basePut.assignment, keyId },
            credential: { accessToken: SECRET_ACCESS_TOKEN, expiresAt: now - 1000 },
          },
          { token: c3.token },
        );
        expect(expired.status).toBe(400);
        expect(expired.headers["cache-control"]).toBe("no-store");
        expect(yield* expired.text).toBe("");
      }),
    ),
  );

  it.live(
    "enforces defense-in-depth inside the route handler even without wrapEnvironmentAuthForAtum and in company mode",
    () =>
      Effect.scoped(
        Effect.gen(function* () {
          const fixture = yield* Effect.acquireRelease(
            Effect.sync(() => createWorkServiceFixture()),
            ({ home }) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
          );

          // 1. Unwrapped EnvironmentAuth: paired session, read-only main, and proxied C3 request -> 403
          const unwrapped = yield* makeTestServer({
            baseDir: fixture.baseDir,
            env: fixture.env,
            bypassAuthWrapper: true,
          });
          const c3 = yield* unwrapped.sessions.issue({
            subject: mainSubject(fixture.baseDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });
          const paired = yield* unwrapped.sessions.issue({
            subject: "paired-phone",
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });
          const readOnly = yield* unwrapped.sessions.issue({
            subject: mainSubject(fixture.baseDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationReadScope],
          });

          for (const res of [
            yield* postJson(unwrapped.httpClient, { op: "status" }, { token: paired.token }),
            yield* postJson(unwrapped.httpClient, { op: "status" }, { token: readOnly.token }),
            yield* postJson(
              unwrapped.httpClient,
              { op: "status" },
              { token: c3.token, extraHeaders: { "x-forwarded-for": "127.0.0.1" } },
            ),
          ]) {
            expect(res.status).toBe(403);
            expect(res.headers["cache-control"]).toBe("no-store");
          }

          // 2. Company mode active even with unwrapped auth -> 403
          const company = yield* makeTestServer({
            baseDir: fixture.baseDir,
            env: fixture.env,
            bypassAuthWrapper: true,
            companyMode: makeCompanyActive(fixture.home),
          });
          const c3Company = yield* company.sessions.issue({
            subject: mainSubject(fixture.baseDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });
          const companyRes = yield* postJson(
            company.httpClient,
            { op: "status" },
            { token: c3Company.token },
          );
          expect(companyRes.status).toBe(403);
          expect(companyRes.headers["cache-control"]).toBe("no-store");

          // 3. Hook failure returns 503 with no-store and empty body (never leaks error text/stack)
          const failingHook = yield* makeTestServer({
            baseDir: fixture.baseDir,
            env: fixture.env,
            hooks: {
              onRemove: () => Effect.fail("sensitive internal database path /secret"),
            },
          });
          const c3Fail = yield* failingHook.sessions.issue({
            subject: mainSubject(fixture.baseDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });
          const errRes = yield* postJson(
            failingHook.httpClient,
            { op: "remove", executorId: EXECUTOR_ID },
            { token: c3Fail.token },
          );
          expect(errRes.status).toBe(503);
          expect(errRes.headers["cache-control"]).toBe("no-store");
          expect(yield* errRes.text).toBe("");
        }),
      ),
  );
});
