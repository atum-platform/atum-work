/**
 * Unit + real HTTP integration tests for `atum.company-base-mac/1` (Slice S3).
 * Covers Desktop resolveEnvironment, bidirectional auth isolation, stateless dispatch, and revocation.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Cryptographic verification of Ed25519 countersignatures and SHA-256 digests.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real filesystem mode checks and temporary isolated roots.
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real loopback Node HTTP server for integration tests.
import * as NodeHttp from "node:http";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Path joining for isolated test fixtures.
import * as NodePath from "node:path";

import * as NodeHttpServer from "@effect/platform-node/NodeHttpServer";
import * as NodeServices from "@effect/platform-node/NodeServices";
import { it as effectIt } from "@effect/vitest";
import { EnvironmentId, ProviderDriverKind } from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
} from "@t3tools/provider-acp/server/adapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import { HttpRouter, HttpServer, HttpServerResponse } from "effect/http";
import { afterEach, describe, expect } from "vite-plus/test";

import {
  assertDirectoryMode0700,
  createInMemoryKeyring,
  type PersonalRootsReference,
} from "./baseInferenceProfile.ts";
import {
  assertCompanyBaseSecretFree,
  COMPANY_BASE_MAC_CONTRACT,
  COMPANY_BASE_MAC_CONTRACT_HEADER,
  COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
  COMPANY_BASE_MAC_LOCAL_PREFIX,
  COMPANY_BASE_MAC_ROUTE_PREFIX,
  companyBaseMacRequestInputDigest,
  FORBIDDEN_DISPATCH_FIELDS,
  makeCompanyBaseInferenceService,
  type CompanyBaseInferenceServiceOptions,
  type CompanyBaseInferenceServiceShape,
  type CompanyBaseStatelessRequest,
} from "./baseInferenceService.ts";
import {
  COMPANY_BASE_MAC_ENV_KEYS,
  isCompanyBaseMacEnabledEnv,
  layer as baseInferenceHttpLayer,
  makeCompanyBaseBrokerRoutesLayer,
  makeCompanyBaseLocalRoutesLayer,
} from "./baseInferenceHttp.ts";
import {
  layerActive as layerCompanyModeActive,
  layerInactive as layerCompanyModeInactive,
  type CompanyModeActive,
} from "./companyMode.ts";
import * as ServerConfig from "../../config.ts";
import * as ServerEnvironment from "../../environment/ServerEnvironment.ts";

const COMPANY_A = "11111111-1111-4111-8111-111111111111";
const COMPANY_B = "22222222-2222-4222-8222-222222222222";
const AGENT_ID = "33333333-3333-4333-8333-333333333333";
const ROOM_INCARNATION = "44444444-4444-4444-8444-444444444444";
const DEVICE_SERVICE_ID = "55555555-5555-4555-8555-555555555555";
const OTHER_DEVICE_ID = "66666666-6666-4666-8666-666666666666";
const VALID_ENDPOINT = "https://base-mac-01.atumplatform.com";
const LOCAL_TOKEN = "local-desktop-control-secret-token-s3-0001";
const COMPANY_A_CREDENTIAL = `cbm_${"A".repeat(43)}`;
const COMPANY_B_CREDENTIAL = `cbm_${"B".repeat(43)}`;

const FIXED_NOW_MS = 1_798_000_000_000;
const tempDirs: Array<string> = [];

function makeTempDir(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  tempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop();
    if (!dir) continue;
    try {
      NodeFS.rmSync(dir, { recursive: true, force: true });
    } catch {
      // Best-effort cleanup.
    }
  }
});

function isPidAlive(pid: number): boolean {
  try {
    process.kill(pid, 0);
    return true;
  } catch (error) {
    return (error as NodeJS.ErrnoException | undefined)?.code === "EPERM";
  }
}

function makeGrantToken(seed: string): string {
  const suffix = NodeCrypto.createHash("sha256").update(seed).digest("base64url");
  return `cbmg_${suffix}`;
}

function makePersonalFixtures(rootDir: string): {
  readonly personalRoots: PersonalRootsReference;
  readonly personalCodexPayload: string;
  readonly personalAccountId: string;
} {
  const personalHome = NodePath.join(rootDir, "personal-home");
  const personalCodex = NodePath.join(personalHome, ".codex");
  const personalClaude = NodePath.join(personalHome, ".claude");
  const personalWorkState = NodePath.join(rootDir, "personal-work-state");
  NodeFS.mkdirSync(personalCodex, { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(personalClaude, { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(personalWorkState, { recursive: true, mode: 0o700 });

  const personalCodexPayload = JSON.stringify({
    OPENAI_API_KEY: "sk-personal-openai-secret-do-not-reuse",
    tokens: { access_token: "personal-access-token-xyz12345" },
  });
  NodeFS.writeFileSync(NodePath.join(personalCodex, "auth.json"), personalCodexPayload, {
    encoding: "utf8",
    mode: 0o600,
  });

  return {
    personalRoots: {
      personalHomeDir: personalHome,
      personalCodexHomeDir: personalCodex,
      personalClaudeConfigDir: personalClaude,
      personalWorkStateDir: personalWorkState,
    },
    personalCodexPayload,
    personalAccountId: "alice.personal@example.com",
  };
}

function makeDispatchBody(overrides?: {
  readonly companyId?: string;
  readonly deviceServiceId?: string;
  readonly epoch?: number;
  readonly processGeneration?: number;
  readonly model?: string;
  readonly grantToken?: string;
  readonly request?: CompanyBaseStatelessRequest;
  readonly inputDigest?: string;
}) {
  const request: CompanyBaseStatelessRequest = overrides?.request ?? {
    messages: [
      { role: "system", content: "You are a stateless company assistant." },
      { role: "user", content: "Summarize Q4 metrics." },
    ],
    maxTokens: 256,
  };
  return {
    contract: COMPANY_BASE_MAC_CONTRACT,
    phase: "dispatch",
    companyId: overrides?.companyId ?? COMPANY_A,
    agentId: AGENT_ID,
    roomIncarnation: ROOM_INCARNATION,
    processGeneration: overrides?.processGeneration ?? 7,
    deviceServiceId: overrides?.deviceServiceId ?? DEVICE_SERVICE_ID,
    epoch: overrides?.epoch ?? 1,
    model: overrides?.model ?? "gpt-5-codex",
    inputDigest: overrides?.inputDigest ?? companyBaseMacRequestInputDigest(request),
    grantToken: overrides?.grantToken ?? makeGrantToken(`grant-${NodeCrypto.randomUUID()}`),
    request,
  };
}

function httpFetch(input: string, init?: RequestInit): Promise<Response> {
  // oxlint-disable-next-line effecttsgo/global-fetch -- Real loopback HTTP integration assertions against live test server.
  return fetch(input, init);
}

function withTestHttpServer<A, E = never>(
  routesLayer: Layer.Layer<never, E, HttpRouter.HttpRouter>,
  fn: (baseUrl: string) => Promise<A>,
) {
  const appLayer = HttpRouter.serve(routesLayer, {
    disableLogger: true,
    disableListenLog: true,
  }).pipe(
    Layer.provideMerge(NodeHttpServer.layer(NodeHttp.createServer, { host: "127.0.0.1", port: 0 })),
  );

  return Effect.scoped(
    Effect.gen(function* () {
      const ctx = yield* Layer.build(appLayer);
      const server = yield* Effect.serviceOption(HttpServer.HttpServer).pipe(Effect.provide(ctx));
      if (server._tag !== "Some") {
        throw new Error("Expected HttpServer in test layer");
      }
      const addr = server.value.address;
      if (typeof addr === "string" || !("port" in addr)) {
        throw new Error("Expected TCP address");
      }
      const baseUrl = `http://127.0.0.1:${addr.port}`;
      return yield* Effect.promise(() => fn(baseUrl));
    }),
  );
}

function snapshotCompanyBaseEnv() {
  return {
    enabled: process.env[COMPANY_BASE_MAC_ENV_KEYS.enabled],
    stateDir: process.env[COMPANY_BASE_MAC_ENV_KEYS.stateDir],
    localToken: process.env[COMPANY_BASE_MAC_ENV_KEYS.localToken],
  };
}

function applyCompanyBaseEnv(values: {
  readonly enabled?: string | undefined;
  readonly stateDir?: string | undefined;
  readonly localToken?: string | undefined;
}) {
  if ("enabled" in values) {
    if (values.enabled === undefined) delete process.env[COMPANY_BASE_MAC_ENV_KEYS.enabled];
    else process.env[COMPANY_BASE_MAC_ENV_KEYS.enabled] = values.enabled;
  }
  if ("stateDir" in values) {
    if (values.stateDir === undefined) delete process.env[COMPANY_BASE_MAC_ENV_KEYS.stateDir];
    else process.env[COMPANY_BASE_MAC_ENV_KEYS.stateDir] = values.stateDir;
  }
  if ("localToken" in values) {
    if (values.localToken === undefined) delete process.env[COMPANY_BASE_MAC_ENV_KEYS.localToken];
    else process.env[COMPANY_BASE_MAC_ENV_KEYS.localToken] = values.localToken;
  }
}

function makeTestService(
  rootDir: string,
  overrides?: Partial<CompanyBaseInferenceServiceOptions>,
): {
  readonly service: CompanyBaseInferenceServiceShape;
  readonly baseStateRoot: string;
  readonly personal: ReturnType<typeof makePersonalFixtures>;
  readonly auditEvents: Array<Readonly<Record<string, unknown>>>;
} {
  const personal = makePersonalFixtures(rootDir);
  const baseStateRoot = NodePath.join(rootDir, "company-base-state");
  const keyring = createInMemoryKeyring();
  const auditEvents: Array<Readonly<Record<string, unknown>>> = [];
  const service = makeCompanyBaseInferenceService({
    baseStateRoot,
    deviceServiceId: DEVICE_SERVICE_ID,
    keyring: keyring.companyGuarded,
    personalIdentity: {
      accountIds: [personal.personalAccountId],
      personalRoots: personal.personalRoots,
    },
    nowMs: () => FIXED_NOW_MS,
    checkAuthority: (request) => ({ allowed: true, activeEpoch: request.epoch }),
    onAuditEvent: (evt) => auditEvents.push(evt),
    resolveCommand: ({ grant, promptText, constraints }) => {
      expect(constraints.toolsEnabled).toBe(false);
      expect(constraints.projectAccessEnabled).toBe(false);
      expect(constraints.persistentThreadsEnabled).toBe(false);
      return {
        command: process.execPath,
        args: [
          "-e",
          [
            "let input = '';",
            "process.stdin.setEncoding('utf8');",
            "process.stdin.on('data', c => { input += c; });",
            "process.stdin.on('end', () => {",
            "  const out = `reply:${process.env.ATUM_COMPANY_BASE_COMPANY_ID}:${process.env.ATUM_COMPANY_BASE_EPOCH}:${input.trim()}`;",
            "  process.stdout.write(out);",
            "});",
          ].join(" "),
        ],
        stdinPayload: `${grant.model}|${promptText}`,
      };
    },
    ...overrides,
  });
  return { service, baseStateRoot, personal, auditEvents };
}

describe("REQ-TEAMSPACE-SIMPLE-BASE-01 — Work S3 Server Wiring (atum.company-base-mac/1)", () => {
  effectIt.live(
    "supports read-only Desktop resolveEnvironment, persisted 0o700/0o600 provisioning, Ed25519 countersigning, and loopback-only guards",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir("atum-s3-resolve-");
        const { service, baseStateRoot } = makeTestService(rootDir);
        const platform = yield* HostProcess.Platform;

        const routes = Layer.mergeAll(
          makeCompanyBaseLocalRoutesLayer({ service, localToken: LOCAL_TOKEN }),
          makeCompanyBaseBrokerRoutesLayer({ service }),
        );

        yield* withTestHttpServer(routes, async (baseUrl) => {
          // 1. Read-only GET before provisioning MUST NOT create state on disk.
          const beforeRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
            {
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              },
            },
          );
          expect(beforeRes.status).toBe(200);
          const beforeJson = (await beforeRes.json()) as {
            ok: boolean;
            environment: Record<string, unknown>;
          };
          expect(beforeJson.ok).toBe(true);
          expect(beforeJson.environment).toMatchObject({
            companyId: COMPANY_A,
            environmentId: null,
            endpoint: null,
            companySignedIn: false,
            provider: null,
            ready: false,
            reason: "environment_not_provisioned",
          });
          expect(NodeFS.existsSync(baseStateRoot)).toBe(false);

          // 2. Rejects tunnel/forwarded headers on /local/* with 404 even with valid bearer!
          const forwardedRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
            {
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "x-forwarded-for": "203.0.113.10",
              },
            },
          );
          expect(forwardedRes.status).toBe(404);
          const crossOrigin = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
            {
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: "1",
                Origin: "https://example.org",
              },
            },
          );
          expect(crossOrigin.status).toBe(404);

          // 3. Rejects arbitrary / untrusted endpoints on provision.
          for (const badEndpoint of [
            "http://base-mac-01.atumplatform.com",
            "https://evil.trycloudflare.com",
            "https://127.0.0.1:3773",
            "https://base-mac-01.atumplatform.com/path",
            "https://attacker.example.com",
          ]) {
            const badRes = await httpFetch(
              `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/provision`,
              {
                method: "POST",
                headers: {
                  Authorization: `Bearer ${LOCAL_TOKEN}`,
                  [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                  "Content-Type": "application/json",
                },
                body: JSON.stringify({ endpoint: badEndpoint }),
              },
            );
            expect(badRes.status).toBe(400);
          }

          // 4. Provision with valid canonical endpoint & register company sign-in.
          const provRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/provision`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                endpoint: VALID_ENDPOINT,
                epoch: 1,
                brokerCredential: COMPANY_A_CREDENTIAL,
              }),
            },
          );
          expect(provRes.status).toBe(200);
          const provJson = (await provRes.json()) as {
            ok: boolean;
            environment: {
              environmentId: string;
              environmentKeyPem: string;
              environmentKeySha256: string;
              ready: boolean;
              reason: string;
            };
          };
          expect(provJson.ok).toBe(true);
          expect(provJson.environment.ready).toBe(false);
          expect(provJson.environment.reason).toBe("missing_signin");
          assertCompanyBaseSecretFree(provJson);

          // Verify 0o700 directory & 0o600 identity file permissions on POSIX.
          const companyDir = NodePath.join(baseStateRoot, "company-base", COMPANY_A);
          assertDirectoryMode0700(companyDir);
          if (platform !== "win32") {
            const identityStat = NodeFS.lstatSync(NodePath.join(companyDir, "identity.json"));
            expect(identityStat.mode & 0o777).toBe(0o600);
          }

          // 5. Countersign refused before company sign-in.
          const digestHex = NodeCrypto.createHash("sha256").update("proof-bytes").digest("hex");
          const preSignCounter = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/countersign`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ digestSha256: digestHex }),
            },
          );
          expect(preSignCounter.status).toBe(409);

          // 6. Register verified company-only sign-in -> resolveEnvironment becomes ready=true and countersign verifies!
          const signInRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/sign-in`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({
                provider: "codex",
                accountId: "company-base-bot@acme.corp",
                rawCredentialPayload: JSON.stringify({
                  OPENAI_API_KEY: "sk-company-acme-isolated-key-0001",
                }),
                expiresAtMs: FIXED_NOW_MS + 3_600_000,
              }),
            },
          );
          expect(signInRes.status).toBe(200);
          const signInJson = (await signInRes.json()) as {
            ok: boolean;
            environment: {
              environmentId: string;
              endpoint: string;
              companySignedIn: boolean;
              provider: string;
              ready: boolean;
              reason: string | null;
            };
          };
          expect(signInJson.environment).toMatchObject({
            environmentId: provJson.environment.environmentId,
            endpoint: VALID_ENDPOINT,
            companySignedIn: true,
            provider: "codex",
            ready: true,
            reason: null,
          });
          assertCompanyBaseSecretFree(signInJson);

          const counterRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/countersign`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${LOCAL_TOKEN}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ digestSha256: digestHex }),
            },
          );
          expect(counterRes.status).toBe(200);
          const counterJson = (await counterRes.json()) as {
            ok: boolean;
            environmentId: string;
            environmentKeyPem: string;
            environmentKeySha256: string;
            signature: string;
          };
          expect(counterJson.environmentId).toBe(provJson.environment.environmentId);
          const pubKey = NodeCrypto.createPublicKey(counterJson.environmentKeyPem);
          expect(
            NodeCrypto.verify(
              null,
              Buffer.from(digestHex, "hex"),
              pubKey,
              Buffer.from(counterJson.signature, "base64url"),
            ),
          ).toBe(true);

          // 7. Broker status probe succeeds with company-scoped cbm_* credential, rejects Personal/invalid token!
          const badAuthStatus = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/status/${COMPANY_A}`,
            {
              headers: {
                Authorization: "Bearer personal-work-session-token-999",
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              },
            },
          );
          expect(badAuthStatus.status).toBe(401);

          const okStatus = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/status/${COMPANY_A}`,
            {
              headers: {
                Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              },
            },
          );
          expect(okStatus.status).toBe(200);
          const statusJson = (await okStatus.json()) as Record<string, unknown>;
          expect(statusJson).toMatchObject({
            ok: true,
            contract: COMPANY_BASE_MAC_CONTRACT,
            companyId: COMPANY_A,
            environmentId: provJson.environment.environmentId,
            endpoint: VALID_ENDPOINT,
            companySignedIn: true,
            provider: "codex",
            ready: true,
          });
          assertCompanyBaseSecretFree(statusJson);
        });
      }),
  );

  effectIt.live("enforces bidirectional Personal <-> Company credential refusal", () =>
    Effect.gen(function* () {
      const rootDir = makeTempDir("atum-s3-bidir-");
      const { service, baseStateRoot, personal } = makeTestService(rootDir);
      const routes = makeCompanyBaseLocalRoutesLayer({ service, localToken: LOCAL_TOKEN });

      yield* withTestHttpServer(routes, async (baseUrl) => {
        // Direction 1a: Personal accountId rejected on company sign-in.
        const reuseAccountRes = await httpFetch(
          `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/sign-in`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${LOCAL_TOKEN}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              provider: "codex",
              accountId: personal.personalAccountId,
              rawCredentialPayload: JSON.stringify({ OPENAI_API_KEY: "sk-company-distinct-001" }),
              expiresAtMs: FIXED_NOW_MS + 3_600_000,
              endpoint: VALID_ENDPOINT,
            }),
          },
        );
        expect(reuseAccountRes.status).toBe(403);
        expect(await reuseAccountRes.json()).toMatchObject({
          ok: false,
          error: "authority_denied",
          reason: "personal_credential_reused_in_company_path",
        });

        // Direction 1b: Distinct accountId carrying Personal on-disk auth.json secret rejected!
        const reuseSecretRes = await httpFetch(
          `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}/sign-in`,
          {
            method: "POST",
            headers: {
              Authorization: `Bearer ${LOCAL_TOKEN}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              provider: "codex",
              accountId: "company-alias@acme.corp",
              rawCredentialPayload: personal.personalCodexPayload,
              expiresAtMs: FIXED_NOW_MS + 3_600_000,
              endpoint: VALID_ENDPOINT,
            }),
          },
        );
        expect(reuseSecretRes.status).toBe(403);
        expect(service.resolveEnvironment(COMPANY_A).ready).toBe(false);

        // Register valid company credential, then prove Direction 2 (Company -> Personal) refusal.
        const companyPayload = JSON.stringify({ OPENAI_API_KEY: "sk-company-only-secret-7777" });
        await service.registerCompanySignIn({
          companyId: COMPANY_A,
          provider: "codex",
          accountId: "company-only@acme.corp",
          rawCredentialPayload: companyPayload,
          expiresAtMs: FIXED_NOW_MS + 3_600_000,
          endpoint: VALID_ENDPOINT,
        });

        const dir2Secret = service.verifyPersonalCredentialIsolation({
          provider: "codex",
          accountId: "someone-else@personal.test",
          rawCredentialPayload: companyPayload,
        });
        expect(dir2Secret.ok).toBe(false);
        if (!dir2Secret.ok) {
          expect(dir2Secret.code).toBe("company_credential_reused_in_personal_path");
        }

        const dir2Path = service.verifyPersonalCredentialIsolation({
          provider: "codex",
          credentialPath: NodePath.join(
            baseStateRoot,
            "company-base",
            COMPANY_A,
            "epoch-1",
            "codex-home",
          ),
        });
        expect(dir2Path.ok).toBe(false);
        if (!dir2Path.ok) {
          expect(dir2Path.code).toBe("company_path_overlap_in_personal_path");
        }
      });
    }),
  );

  effectIt.live(
    "executes stateless dispatch, rejects all FORBIDDEN_DISPATCH_FIELDS, prevents grant replay, and blocks secret leaks in receipts/logs",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir("atum-s3-dispatch-");
        const companySecret = "sk-company-codex-ultra-secret-8888";
        const { service, auditEvents } = makeTestService(rootDir);

        yield* Effect.promise(() =>
          service.registerCompanySignIn({
            companyId: COMPANY_A,
            provider: "codex",
            accountId: "company-base@acme.corp",
            rawCredentialPayload: JSON.stringify({ OPENAI_API_KEY: companySecret }),
            expiresAtMs: FIXED_NOW_MS + 3_600_000,
            endpoint: VALID_ENDPOINT,
            brokerCredential: COMPANY_A_CREDENTIAL,
            epoch: 1,
          }),
        );

        const routes = makeCompanyBaseBrokerRoutesLayer({ service });

        yield* withTestHttpServer(routes, async (baseUrl) => {
          // 1. Missing contract header -> 426 contract_unsupported.
          const noContract = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(makeDispatchBody()),
            },
          );
          expect(noContract.status).toBe(426);
          expect(await noContract.json()).toEqual({
            ok: false,
            error: "contract_unsupported",
            dispatched: false,
          });

          // 2. Smuggled header -> 403 capability_off.
          const smuggled = await httpFetch(`${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "x-atum-principal": "forged-actor",
              "Content-Type": "application/json",
            },
            body: JSON.stringify(makeDispatchBody()),
          });
          expect(smuggled.status).toBe(403);

          // 3. Reject every FORBIDDEN_DISPATCH_FIELDS key inside request with 400 + dispatched:false.
          for (const forbiddenField of FORBIDDEN_DISPATCH_FIELDS) {
            const badBody = makeDispatchBody();
            const tamperedRequest = {
              ...badBody.request,
              [forbiddenField]: "forbidden-value",
            };
            const res = await httpFetch(`${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`, {
              method: "POST",
              headers: {
                Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify({ ...badBody, request: tamperedRequest }),
            });
            expect(res.status).toBe(400);
            expect(await res.json()).toEqual({
              ok: false,
              error: "invalid_request",
              dispatched: false,
            });
          }

          // 4. Reject inputDigest mismatch with 400 + dispatched:false.
          const badDigest = makeDispatchBody({ inputDigest: "0".repeat(64) });
          const badDigestRes = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`,
            {
              method: "POST",
              headers: {
                Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                "Content-Type": "application/json",
              },
              body: JSON.stringify(badDigest),
            },
          );
          expect(badDigestRes.status).toBe(400);
          expect(await badDigestRes.json()).toEqual({
            ok: false,
            error: "invalid_request",
            dispatched: false,
          });

          // 5. Valid stateless dispatch succeeds with closed Bridge receipt & zero secrets.
          const validBody = makeDispatchBody();
          const okRes = await httpFetch(`${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(validBody),
          });
          expect(okRes.status).toBe(200);
          const receipt = (await okRes.json()) as Record<string, unknown>;
          expect(receipt).toMatchObject({
            ok: true,
            companyId: COMPANY_A,
            agentId: AGENT_ID,
            roomIncarnation: ROOM_INCARNATION,
            processGeneration: 7,
            deviceServiceId: DEVICE_SERVICE_ID,
            epoch: 1,
            route: "company_base_mac",
            model: "gpt-5-codex",
            inputDigest: validBody.inputDigest,
          });
          expect(typeof receipt.outputText).toBe("string");
          expect(String(receipt.outputText)).toContain(`reply:${COMPANY_A}:1:`);
          assertCompanyBaseSecretFree(receipt, [
            companySecret,
            COMPANY_A_CREDENTIAL,
            validBody.grantToken,
          ]);

          // Verify zero secrets in audit logs.
          const serializedLogs = JSON.stringify(auditEvents);
          expect(serializedLogs).not.toContain(companySecret);
          expect(serializedLogs).not.toContain(COMPANY_A_CREDENTIAL);
          expect(serializedLogs).not.toContain(validBody.grantToken);

          // 6. Replaying the same grantToken is rejected with 409 grant_replayed.
          const replayRes = await httpFetch(`${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/dispatch`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "Content-Type": "application/json",
            },
            body: JSON.stringify(validBody),
          });
          expect(replayRes.status).toBe(409);
          expect(await replayRes.json()).toEqual({
            ok: false,
            error: "grant_replayed",
            dispatched: false,
          });
        });

        // 7. Defense-in-depth: if a subprocess attempts to echo a token pattern in outputText, fail closed!
        const leakRoot = makeTempDir("atum-s3-leak-");
        const leakyGrant = makeGrantToken("leaky-grant");
        let leak = `prefix${leakyGrant}suffix`;
        const { service: leakyService } = makeTestService(leakRoot, {
          resolveCommand: () => ({
            command: process.execPath,
            args: ["-e", `process.stdout.write("leaked token: ${leak}");`],
          }),
        });
        yield* Effect.promise(() =>
          leakyService.registerCompanySignIn({
            companyId: COMPANY_A,
            provider: "codex",
            accountId: "company-base@acme.corp",
            rawCredentialPayload: JSON.stringify({
              OPENAI_API_KEY: "sk-company-distinct-secret-999",
            }),
            expiresAtMs: FIXED_NOW_MS + 3_600_000,
            endpoint: VALID_ENDPOINT,
            brokerCredential: COMPANY_A_CREDENTIAL,
            epoch: 1,
          }),
        );
        const leakyOutcome = yield* Effect.promise(() =>
          leakyService.dispatchInference(makeDispatchBody({ grantToken: leakyGrant })),
        );
        expect(leakyOutcome.status).toBe(503);
        leak = "sk-company-distinct-secret-999";
        expect(
          (yield* Effect.promise(() => leakyService.dispatchInference(makeDispatchBody()))).body,
        ).toMatchObject({ ok: false, dispatched: true });
        expect(leakyOutcome.body).toEqual({
          ok: false,
          error: "authority_unavailable",
          dispatched: true,
        });
      }),
  );

  effectIt.live(
    "persists replay and revocation fences across restarts and rejects unsafe identity files",
    () =>
      Effect.promise(async () => {
        const root = makeTempDir("atum-s3-restart-");
        const keyring = createInMemoryKeyring();
        const open = () => makeTestService(root, { keyring: keyring.companyGuarded }).service;
        const input = {
          companyId: COMPANY_A,
          provider: "codex" as const,
          accountId: "company",
          rawCredentialPayload: '{"OPENAI_API_KEY":"sk-company-restart"}',
          expiresAtMs: FIXED_NOW_MS + 10000,
          epoch: 1,
          endpoint: VALID_ENDPOINT,
          brokerCredential: COMPANY_A_CREDENTIAL,
        };
        const body = makeDispatchBody();
        const initial = open();
        await initial.registerCompanySignIn(input);
        expect((await initial.dispatchInference(body)).status).toBe(200);
        const restarted = open();
        expect(restarted.resolveEnvironment(COMPANY_A).ready).toBe(false);
        await restarted.registerCompanySignIn(input);
        expect((await restarted.dispatchInference(body)).body).toMatchObject({
          error: "grant_replayed",
        });
        const afterRestart = open();
        const revoking = afterRestart.revokeEpoch({
          companyId: COMPANY_A,
          newEpoch: 1,
          reason: "custodian_role_lost",
        });
        expect(open().verifyCompanyBrokerCredential(COMPANY_A, COMPANY_A_CREDENTIAL)).toBe(false);
        expect((await revoking).receipt).toMatchObject({ previousEpoch: 1, newEpoch: 2 });
        expect(keyring.snapshot()).toHaveLength(0);
        expect(() => open().provisionEnvironment({ ...input, epoch: 2 })).toThrow();
        const identity = NodePath.join(
          root,
          "company-base-state",
          "company-base",
          COMPANY_A,
          "identity.json",
        );
        NodeFS.chmodSync(identity, 0o644);
        expect(open().resolveEnvironment(COMPANY_A).environmentId).toBeNull();
        expect(() => open().provisionEnvironment(input)).toThrow();
      }),
  );

  effectIt.live(
    "fences pending keyring writes on clear and refuses unisolated or offline sign-in",
    () =>
      Effect.promise(async () => {
        const root = makeTempDir("atum-s3-signin-");
        const keyring = createInMemoryKeyring();
        const input = {
          companyId: COMPANY_A,
          provider: "codex" as const,
          accountId: "company",
          rawCredentialPayload: "sk-pending-company",
          expiresAtMs: FIXED_NOW_MS + 10000,
          epoch: 1,
          endpoint: VALID_ENDPOINT,
          brokerCredential: COMPANY_A_CREDENTIAL,
        };
        for (const missing of [{ checkAuthority: undefined }, { resolveCommand: undefined }]) {
          await expect(
            makeTestService(root, missing).service.registerCompanySignIn(input),
          ).rejects.toThrow("isolated_runtime_unavailable");
        }
        const gate = Promise.withResolvers<void>();
        const { service } = makeTestService(root, {
          keyring: {
            ...keyring.raw,
            setPassword: async (...args) => {
              await gate.promise;
              await keyring.raw.setPassword(...args);
            },
          },
        });
        const pending = service.registerCompanySignIn(input);
        const clearing = service.revokeEpoch({ companyId: COMPANY_A, newEpoch: 2 });
        gate.resolve();
        await expect(pending).rejects.toMatchObject({ code: "epoch_mismatch" });
        await clearing;
        expect(keyring.snapshot()).toHaveLength(0);
        expect(service.resolveEnvironment(COMPANY_A)).toMatchObject({
          epoch: 2,
          ready: false,
          companySignedIn: false,
        });
      }),
  );

  effectIt.live(
    "strictly separates definite pre-dispatch refusals (dispatched:false) from ambiguous post-dispatch failures (dispatched:true)",
    () =>
      Effect.promise(async () => {
        const rootDir = makeTempDir("atum-s3-phases-");
        let now = FIXED_NOW_MS;
        let spawnCount = 0;
        let failChild = false;

        const { service } = makeTestService(rootDir, {
          nowMs: () => now,
          resolveCommand: () => {
            spawnCount += 1;
            if (failChild) {
              return {
                command: process.execPath,
                args: ["-e", "process.stdout.write('partial'); process.exit(1);"],
              };
            }
            return {
              command: process.execPath,
              args: ["-e", "process.stdout.write('ok');"],
            };
          },
        });

        // Pre-dispatch 1: unprovisioned company -> 409 base_mac_inactive, dispatched:false, 0 spawns.
        const unprov = await service.dispatchInference(makeDispatchBody());
        expect(unprov).toEqual({
          status: 409,
          body: { ok: false, error: "base_mac_inactive", dispatched: false },
        });
        expect(spawnCount).toBe(0);

        // Provision + sign-in.
        await service.registerCompanySignIn({
          companyId: COMPANY_A,
          provider: "codex",
          accountId: "company@acme.corp",
          rawCredentialPayload: JSON.stringify({ OPENAI_API_KEY: "sk-company-phase-key-1" }),
          expiresAtMs: FIXED_NOW_MS + 10_000,
          endpoint: VALID_ENDPOINT,
          epoch: 1,
        });

        // Pre-dispatch 2: stale epoch -> 409 epoch_revoked, dispatched:false, 0 spawns.
        const staleEpoch = await service.dispatchInference(makeDispatchBody({ epoch: 2 }));
        expect(staleEpoch).toEqual({
          status: 409,
          body: { ok: false, error: "epoch_revoked", dispatched: false },
        });
        expect(spawnCount).toBe(0);

        // Pre-dispatch 3: mismatched deviceServiceId -> 403 grant_scope_mismatch, dispatched:false, 0 spawns.
        const wrongDevice = await service.dispatchInference(
          makeDispatchBody({ deviceServiceId: OTHER_DEVICE_ID }),
        );
        expect(wrongDevice).toEqual({
          status: 403,
          body: { ok: false, error: "grant_scope_mismatch", dispatched: false },
        });
        expect(spawnCount).toBe(0);

        // Pre-dispatch 4: expired company sign-in -> 409 base_mac_expired, dispatched:false, 0 spawns.
        now = FIXED_NOW_MS + 20_000;
        const expired = await service.dispatchInference(makeDispatchBody());
        expect(expired).toEqual({
          status: 409,
          body: { ok: false, error: "base_mac_expired", dispatched: false },
        });
        expect(spawnCount).toBe(0);

        // Post-dispatch failure: restore clock, trigger failing subprocess -> MUST return dispatched:true!
        now = FIXED_NOW_MS;
        failChild = true;
        const postDispatchFail = await service.dispatchInference(makeDispatchBody());
        expect(postDispatchFail).toEqual({
          status: 503,
          body: { ok: false, error: "authority_unavailable", dispatched: true },
        });
        expect(spawnCount).toBe(1);
      }),
  );

  effectIt.live(
    "kills a SIGTERM-ignoring in-flight child via HTTP POST /revoke, bumps epoch, clears pins, and returns dispatched:true to caller",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir("atum-s3-revoke-");
        let resolveReady!: () => void;
        const readyPromise = new Promise<void>((resolve) => {
          resolveReady = resolve;
        });
        let spawnedPid = 0;

        const { service } = makeTestService(rootDir, {
          sigkillGraceMs: 120,
          sigkillConfirmMs: 1_000,
          resolveCommand: () => ({
            command: process.execPath,
            args: [
              "-e",
              [
                "process.on('SIGTERM', () => {});",
                "process.stdout.write('READY:' + process.pid + '\\n');",
                "setInterval(() => {}, 1000);",
              ].join(" "),
            ],
          }),
        });

        yield* Effect.promise(() =>
          service.registerCompanySignIn({
            companyId: COMPANY_A,
            provider: "codex",
            accountId: "company-revoke@acme.corp",
            rawCredentialPayload: JSON.stringify({ OPENAI_API_KEY: "sk-company-revoke-key-1" }),
            expiresAtMs: FIXED_NOW_MS + 3_600_000,
            endpoint: VALID_ENDPOINT,
            brokerCredential: COMPANY_A_CREDENTIAL,
            epoch: 1,
          }),
        );

        // Also register Company B to prove revoking Company A never affects Company B!
        yield* Effect.promise(() =>
          service.registerCompanySignIn({
            companyId: COMPANY_B,
            provider: "claude",
            accountId: "company-b@other.corp",
            rawCredentialPayload: JSON.stringify({
              claudeAiOauth: { accessToken: "company-b-isolated-oauth-token" },
            }),
            expiresAtMs: FIXED_NOW_MS + 3_600_000,
            endpoint: VALID_ENDPOINT,
            brokerCredential: COMPANY_B_CREDENTIAL,
            epoch: 1,
          }),
        );

        const routes = makeCompanyBaseBrokerRoutesLayer({ service });

        yield* withTestHttpServer(routes, async (baseUrl) => {
          const dispatchPromise = service.dispatchInference(makeDispatchBody(), {
            onChildSpawned: (pid) => {
              spawnedPid = pid;
            },
            onChunk: (chunk) => {
              if (chunk.includes("READY:")) {
                resolveReady();
              }
            },
          });

          await readyPromise;
          const pid = spawnedPid;
          expect(pid).toBeGreaterThan(0);
          expect(isPidAlive(pid)).toBe(true);

          // Call HTTP POST /atum/company-base/v1/revoke to bump epoch 1 -> 2.
          const revokeRes = await httpFetch(`${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/revoke`, {
            method: "POST",
            headers: {
              Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
              [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              "Content-Type": "application/json",
            },
            body: JSON.stringify({
              contract: COMPANY_BASE_MAC_CONTRACT,
              companyId: COMPANY_A,
              newEpoch: 2,
              reason: "manual_clear",
            }),
          });
          expect(revokeRes.status).toBe(200);
          const revokeJson = (await revokeRes.json()) as {
            ok: boolean;
            previousEpoch: number;
            newEpoch: number;
            clearedPins: boolean;
            allAcknowledged: boolean;
            cancelledTurns: ReadonlyArray<{
              status: string;
              signalSequence: ReadonlyArray<string>;
              scratchCleaned: boolean;
            }>;
            environment: {
              epoch: number;
              companySignedIn: boolean;
              provider: string | null;
              ready: boolean;
            };
          };
          expect(revokeJson).toMatchObject({
            ok: true,
            previousEpoch: 1,
            newEpoch: 2,
            clearedPins: true,
            allAcknowledged: true,
            environment: {
              epoch: 2,
              companySignedIn: false,
              provider: null,
              ready: false,
            },
          });
          expect(revokeJson.cancelledTurns).toHaveLength(1);
          expect(revokeJson.cancelledTurns[0]?.status).toBe("acknowledged");
          expect(revokeJson.cancelledTurns[0]?.signalSequence).toEqual(["SIGTERM", "SIGKILL"]);
          expect(revokeJson.cancelledTurns[0]?.scratchCleaned).toBe(true);

          // Child PID is actually dead.
          expect(isPidAlive(pid)).toBe(false);

          // Interrupted dispatch settles with epoch_revoked and dispatched:true (never retries on another payer).
          const dispatchOutcome = await dispatchPromise;
          expect(dispatchOutcome).toEqual({
            status: 409,
            body: { ok: false, error: "epoch_revoked", dispatched: true },
          });

          // Old Company A broker credential is immediately invalidated (401).
          const staleAuthStatus = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/status/${COMPANY_A}`,
            {
              headers: {
                Authorization: `Bearer ${COMPANY_A_CREDENTIAL}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              },
            },
          );
          expect(staleAuthStatus.status).toBe(401);

          // Company B remains completely unaffected and ready!
          const companyBStatus = await httpFetch(
            `${baseUrl}${COMPANY_BASE_MAC_ROUTE_PREFIX}/status/${COMPANY_B}`,
            {
              headers: {
                Authorization: `Bearer ${COMPANY_B_CREDENTIAL}`,
                [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
              },
            },
          );
          expect(companyBStatus.status).toBe(200);
          expect(await companyBStatus.json()).toMatchObject({
            ok: true,
            companyId: COMPANY_B,
            epoch: 1,
            companySignedIn: true,
            provider: "claude",
            ready: true,
          });
        });
      }),
  );

  effectIt.live(
    "mounts zero routes when disabled or in 0646 Company Mode, and leaves Personal Work routes untouched when enabled",
    () =>
      Effect.gen(function* () {
        const rootDir = makeTempDir("atum-s3-isolation-");
        const savedEnv = snapshotCompanyBaseEnv();
        for (const flag of ["yes", "on", "true", " 1 "]) {
          expect(isCompanyBaseMacEnabledEnv({ ATUM_COMPANY_BASE_MAC_ENABLED: flag })).toBe(false);
        }

        const personalRoute = HttpRouter.add(
          "GET",
          "/api/personal-health",
          Effect.succeed(HttpServerResponse.text("personal-ok", { status: 200 })),
        );

        const mockServerConfig = ServerConfig.ServerConfig.layerTest(
          rootDir,
          NodePath.join(rootDir, "personal-work-base"),
        ).pipe(Layer.provide(NodeServices.layer));
        const mockServerEnv = Layer.succeed(
          ServerEnvironment.ServerEnvironment,
          ServerEnvironment.ServerEnvironment.of({
            getEnvironmentId: Effect.succeed(EnvironmentId.make(DEVICE_SERVICE_ID)),
            getDescriptor: Effect.die("unused"),
          }),
        );

        const runCases = Effect.gen(function* () {
          // Case 1: Disabled by default -> Personal Work route is 200, Company Base routes are 404.
          applyCompanyBaseEnv({ enabled: undefined });
          const disabledLayer = Layer.mergeAll(
            personalRoute,
            baseInferenceHttpLayer.pipe(
              Layer.provide(
                Layer.mergeAll(layerCompanyModeInactive, mockServerConfig, mockServerEnv),
              ),
            ),
          );
          yield* withTestHttpServer(disabledLayer, async (baseUrl) => {
            expect((await httpFetch(`${baseUrl}/api/personal-health`)).status).toBe(200);
            const res = await httpFetch(
              `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
              {
                headers: {
                  Authorization: `Bearer ${LOCAL_TOKEN}`,
                  [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                },
              },
            );
            expect(res.status).toBe(404);
          });

          // Case 2: Active 0646 Company Mode -> NEVER widens 0646 gates even if env var is set.
          applyCompanyBaseEnv({
            enabled: "1",
            stateDir: NodePath.join(rootDir, "base-state-0646"),
            localToken: LOCAL_TOKEN,
          });
          const companyModeStub: CompanyModeActive = {
            companyId: COMPANY_A,
            designation: { id: "des_1", epoch: 1 },
            homeId: "home_1",
            binding: {
              designation: "des_1",
              homeId: "home_1",
            },
            boundProjectId: null,
            workspaceRoot: rootDir,
            trustedLaunch: {
              instanceId: COMPANY_MANAGED_INSTANCE_ID,
              driver: COMPANY_MANAGED_DRIVER_KIND,
              commandPath: "/bin/echo",
              commandArgs: [],
              environment: {},
            },
            profileDigest: "a".repeat(64),
            effectivePolicyDocument: {
              schemaVersion: 1,
              organization: "Acme",
              limits: {
                maxRuntimeMode: "approval-required",
                webhookTasks: false,
                browserCookieImport: false,
                previewTunnel: false,
                providers: { allowedDrivers: [ProviderDriverKind.make("acpRegistry")] },
              },
            },
            mountDoor: false,
            connectorUrl: undefined,
            connectorToken: undefined,
          };
          const companyModeLayer = Layer.mergeAll(
            personalRoute,
            baseInferenceHttpLayer.pipe(
              Layer.provide(
                Layer.mergeAll(
                  layerCompanyModeActive(companyModeStub),
                  mockServerConfig,
                  mockServerEnv,
                ),
              ),
            ),
          );
          yield* withTestHttpServer(companyModeLayer, async (baseUrl) => {
            const res = await httpFetch(
              `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
              {
                headers: {
                  Authorization: `Bearer ${LOCAL_TOKEN}`,
                  [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                },
              },
            );
            expect(res.status).toBe(404);
          });

          // Case 3: Enabled outside 0646 Company Mode -> Personal Work route stays 200 AND Company Base routes work!
          applyCompanyBaseEnv({ stateDir: NodePath.join(rootDir, "base-state-enabled") });
          const enabledLayer = Layer.mergeAll(
            personalRoute,
            baseInferenceHttpLayer.pipe(
              Layer.provide(
                Layer.mergeAll(layerCompanyModeInactive, mockServerConfig, mockServerEnv),
              ),
            ),
          );
          yield* withTestHttpServer(enabledLayer, async (baseUrl) => {
            const personalRes = await httpFetch(`${baseUrl}/api/personal-health`);
            expect(personalRes.status).toBe(200);
            expect(await personalRes.text()).toBe("personal-ok");

            const envRes = await httpFetch(
              `${baseUrl}${COMPANY_BASE_MAC_LOCAL_PREFIX}/environments/${COMPANY_A}`,
              {
                headers: {
                  Authorization: `Bearer ${LOCAL_TOKEN}`,
                  [COMPANY_BASE_MAC_CONTRACT_HEADER]: COMPANY_BASE_MAC_CONTRACT_HEADER_VALUE,
                },
              },
            );
            expect(envRes.status).toBe(200);
            expect(await envRes.json()).toMatchObject({
              ok: true,
              contract: COMPANY_BASE_MAC_CONTRACT,
              environment: {
                companyId: COMPANY_A,
                ready: false,
                reason: "environment_not_provisioned",
              },
            });
          });
        });

        yield* runCases.pipe(
          Effect.ensuring(
            Effect.sync(() => {
              applyCompanyBaseEnv(savedEnv);
            }),
          ),
        );
      }),
  );
});
