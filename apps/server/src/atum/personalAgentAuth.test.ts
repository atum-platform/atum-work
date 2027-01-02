// oxlint-disable effecttsgo/node-builtin-import -- Creates isolated temp WorkService home directories with exact permissions.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodePlatformCrypto from "@effect/platform-node/NodeCrypto";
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
import { currentDesktopBootstrapToken } from "@t3tools/shared/desktopBootstrapToken";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import * as Layer from "effect/Layer";
import * as Mac from "effect/crypto/Mac";
import type * as HttpServerRequest from "effect/http/HttpServerRequest";

import * as EnvironmentAuth from "../auth/EnvironmentAuth.ts";
import * as ServerSecretStore from "../auth/ServerSecretStore.ts";
import * as SessionStore from "../auth/SessionStore.ts";
import * as ServerConfig from "../config.ts";
import * as ServerEnvironment from "../environment/ServerEnvironment.ts";
import * as SqlitePersistence from "../persistence/Sqlite.ts";
import * as ManagedPolicy from "../policy/ManagedPolicy.ts";
import {
  type CompanyModeActive,
  computeCompanyProfileDigest,
  layerActive as layerCompanyModeActive,
} from "./company/companyMode.ts";
import {
  DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT,
  PERSONAL_AGENT_CONTROL_PATH,
  isPersonalAgentControlRoute,
  wrapEnvironmentAuthForAtum,
} from "./environmentAuthWrapper.ts";
import { mainSubject, workServiceLabel } from "./workService.ts";

const ROTATING_BOOTSTRAP_SECRET = "personal-agent-c3-bootstrap-secret";
const STATIC_BOOTSTRAP_TOKEN = "personal-agent-c3-static-token";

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

function makeCompanyActive(workspaceRoot: string): CompanyModeActive {
  return {
    companyId: "comp_c3",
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
    NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-c3-auth-")),
  );
  const baseDir = NodePath.join(
    home,
    "Library/Application Support/Atum/WorkServices",
    "b".repeat(64),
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
  return { home, baseDir, env };
}

function makeLoopbackHttpRequest(input: {
  readonly method?: "GET" | "POST" | "PUT";
  readonly url: string;
  readonly token?: string;
  readonly host?: string;
  readonly remoteAddress?: string;
  readonly extraHeaders?: Record<string, string>;
}): HttpServerRequest.HttpServerRequest {
  const host = input.host ?? "127.0.0.1:3773";
  const req = {
    url: input.url,
    originalUrl: input.url,
    protocol: "http",
    method: input.method ?? "GET",
    cookies: {},
    headers: {
      host,
      ...(input.token === undefined ? {} : { authorization: `Bearer ${input.token}` }),
      ...input.extraHeaders,
    },
    source:
      input.remoteAddress === undefined ? {} : { socket: { remoteAddress: input.remoteAddress } },
    modify: (patch: Record<string, unknown>) => ({ ...req, ...patch }),
  };
  return req as unknown as HttpServerRequest.HttpServerRequest;
}

function buildAuthLayer(input: {
  readonly baseDir: string;
  readonly env: NodeJS.ProcessEnv;
  readonly companyMode?: CompanyModeActive;
}) {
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
        desktopBootstrapToken: STATIC_BOOTSTRAP_TOKEN,
        desktopBootstrapSecret: ROTATING_BOOTSTRAP_SECRET,
      };
    }),
  ).pipe(Layer.provide(ServerConfig.layerTest(input.baseDir, input.baseDir)));

  const wrappedAuth = input.companyMode
    ? wrapEnvironmentAuthForAtum().pipe(Layer.provide(layerCompanyModeActive(input.companyMode)))
    : wrapEnvironmentAuthForAtum();
  const authLayer = wrappedAuth.pipe(
    Layer.provide(ManagedPolicy.layerTest()),
    Layer.provideMerge(SqlitePersistence.layerMemory),
    Layer.provide(ServerSecretStore.layer),
    Layer.provide(ServerEnvironment.layerIdentity),
    Layer.provide(layerConfig),
    Layer.provide(baseDeps),
  );
  return Layer.mergeAll(authLayer, baseDeps);
}

describe("Contract C3 personal-agent auth gate (POST /api/atum/personal-agent)", () => {
  it.effect("route predicate matches only POST /api/atum/personal-agent with no query string", () =>
    Effect.sync(() => {
      expect(PERSONAL_AGENT_CONTROL_PATH).toBe("/api/atum/personal-agent");
      expect(
        isPersonalAgentControlRoute(
          makeLoopbackHttpRequest({
            method: "POST",
            url: PERSONAL_AGENT_CONTROL_PATH,
            remoteAddress: "127.0.0.1",
          }),
        ),
      ).toBe(true);
      expect(
        isPersonalAgentControlRoute(
          makeLoopbackHttpRequest({
            method: "POST",
            url: `${PERSONAL_AGENT_CONTROL_PATH}?x=1`,
            remoteAddress: "127.0.0.1",
          }),
        ),
      ).toBe(false);
      expect(
        isPersonalAgentControlRoute(
          makeLoopbackHttpRequest({
            method: "GET",
            url: PERSONAL_AGENT_CONTROL_PATH,
            remoteAddress: "127.0.0.1",
          }),
        ),
      ).toBe(false);
      expect(
        isPersonalAgentControlRoute(
          makeLoopbackHttpRequest({
            method: "POST",
            url: "/api/auth/sessions",
            remoteAddress: "127.0.0.1",
          }),
        ),
      ).toBe(false);
    }),
  );

  it.effect(
    "allows exact $LABEL.main single-scope orchestration:operate bearer token on direct loopback POST /api/atum/personal-agent and rejects it everywhere else",
    () =>
      Effect.gen(function* () {
        const fixture = yield* Effect.acquireRelease(
          Effect.sync(() => createWorkServiceFixture()),
          ({ home }) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
        );

        yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const mac = yield* Mac.Mac;
          const expectedMainSubject = mainSubject(fixture.baseDir);

          // C3 token: exact $LABEL.main with exact single scope orchestration:operate
          const c3Issued = yield* sessions.issue({
            subject: expectedMainSubject,
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });

          // Read-only desktop loopback $LABEL.main token
          const readOnlyMainIssued = yield* sessions.issue({
            subject: expectedMainSubject,
            method: "bearer-access-token",
            scopes: [AuthOrchestrationReadScope, AuthRelayReadScope, AuthAccessReadScope],
          });

          // Over-scoped $LABEL.main token (more than single orchestration:operate scope)
          const overScopedMainIssued = yield* sessions.issue({
            subject: expectedMainSubject,
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope, AuthOrchestrationReadScope],
          });

          // Foreign work service $OTHER_LABEL.main token
          const foreignMainIssued = yield* sessions.issue({
            subject: mainSubject(`${fixture.baseDir}-other`),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });

          // Paired browser/phone session with orchestration:operate
          const pairedSession = yield* sessions.issue({
            subject: "paired-phone",
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });

          // 1. Valid C3 token on direct loopback POST /api/atum/personal-agent -> ALLOWED, subject preserved
          const allowed = yield* auth.authenticateHttpRequest(
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
          );
          expect(allowed.subject).toBe(expectedMainSubject);
          expect(allowed.subject).not.toBe(DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT);
          expect(allowed.scopes).toEqual([AuthOrchestrationOperateScope]);

          // 2. Same C3 token on GET /api/auth/sessions, GET /api/connect/link-state, or WebSocket upgrade -> REJECTED (401)
          for (const forbiddenRoute of [
            makeLoopbackHttpRequest({
              method: "GET",
              url: "/api/auth/sessions",
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
            makeLoopbackHttpRequest({
              method: "GET",
              url: "/api/connect/link-state",
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
          ]) {
            const exit = yield* Effect.exit(auth.authenticateHttpRequest(forbiddenRoute));
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const err = exit.cause.reasons[0];
              expect(err?._tag).toBe("Fail");
              if (err?._tag === "Fail") {
                expect(err.error._tag).toBe("ServerAuthInvalidCredentialError");
              }
            }
          }

          const wsExit = yield* Effect.exit(
            auth.authenticateWebSocketUpgrade(
              makeLoopbackHttpRequest({
                method: "GET",
                url: "/ws",
                token: c3Issued.token,
                remoteAddress: "127.0.0.1",
              }),
              "rpc",
            ),
          );
          expect(Exit.isFailure(wsExit)).toBe(true);

          // 3. Existing read-only $LABEL.main still works on GET /api/auth/sessions (remapped)
          const readOnlyAllowed = yield* auth.authenticateHttpRequest(
            makeLoopbackHttpRequest({
              method: "GET",
              url: "/api/auth/sessions",
              token: readOnlyMainIssued.token,
              remoteAddress: "127.0.0.1",
            }),
          );
          expect(readOnlyAllowed.subject).toBe(DESKTOP_BOOTSTRAP_LOOPBACK_SUBJECT);

          // 4. Rejections on /api/atum/personal-agent:
          const nowMs = yield* Clock.currentTimeMillis;
          const rotatingBootstrap = yield* currentDesktopBootstrapToken(
            ROTATING_BOOTSTRAP_SECRET,
            nowMs,
          ).pipe(Effect.provideService(Mac.Mac, mac));

          const rejectedRequests = [
            // Read-only $LABEL.main token
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: readOnlyMainIssued.token,
              remoteAddress: "127.0.0.1",
            }),
            // Over-scoped $LABEL.main token
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: overScopedMainIssued.token,
              remoteAddress: "127.0.0.1",
            }),
            // Foreign $LABEL.main token
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: foreignMainIssued.token,
              remoteAddress: "127.0.0.1",
            }),
            // Paired browser/phone session
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: pairedSession.token,
              remoteAddress: "127.0.0.1",
            }),
            // Paired browser/phone session with query string bypass attempt
            makeLoopbackHttpRequest({
              method: "POST",
              url: `${PERSONAL_AGENT_CONTROL_PATH}?x=1`,
              token: pairedSession.token,
              remoteAddress: "127.0.0.1",
            }),
            // Desktop bootstrap rotating secret
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: rotatingBootstrap,
              remoteAddress: "127.0.0.1",
            }),
            // Desktop bootstrap static token
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: STATIC_BOOTSTRAP_TOKEN,
              remoteAddress: "127.0.0.1",
            }),
            // Query string ?x=1 with valid C3 token
            makeLoopbackHttpRequest({
              method: "POST",
              url: `${PERSONAL_AGENT_CONTROL_PATH}?x=1`,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
            // GET method with valid C3 token
            makeLoopbackHttpRequest({
              method: "GET",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
            // Origin header present (browser request)
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
              extraHeaders: { origin: "http://127.0.0.1:5173" },
            }),
            // Proxied X-Forwarded-For header
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
              extraHeaders: { "x-forwarded-for": "127.0.0.1" },
            }),
            // Non-loopback remote peer IP
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "198.51.100.5",
            }),
          ];

          for (const req of rejectedRequests) {
            const exit = yield* Effect.exit(auth.authenticateHttpRequest(req));
            expect(Exit.isFailure(exit)).toBe(true);
            if (Exit.isFailure(exit)) {
              const reason = exit.cause.reasons[0];
              expect(reason?._tag).toBe("Fail");
              if (reason?._tag === "Fail") {
                expect(reason.error._tag).toBe("ServerAuthInvalidCredentialError");
              }
            }
          }
        }).pipe(Effect.provide(buildAuthLayer({ baseDir: fixture.baseDir, env: fixture.env })));
      }).pipe(Effect.scoped),
  );

  it.effect("rejects valid C3 token on POST /api/atum/personal-agent in company mode", () =>
    Effect.gen(function* () {
      const fixture = yield* Effect.acquireRelease(
        Effect.sync(() => createWorkServiceFixture()),
        ({ home }) => Effect.sync(() => NodeFS.rmSync(home, { recursive: true, force: true })),
      );
      const companyActive = makeCompanyActive(fixture.home);

      yield* Effect.gen(function* () {
        const auth = yield* EnvironmentAuth.EnvironmentAuth;
        const sessions = yield* SessionStore.SessionStore;
        const c3Issued = yield* sessions.issue({
          subject: mainSubject(fixture.baseDir),
          method: "bearer-access-token",
          scopes: [AuthOrchestrationOperateScope],
        });

        const exit = yield* Effect.exit(
          auth.authenticateHttpRequest(
            makeLoopbackHttpRequest({
              method: "POST",
              url: PERSONAL_AGENT_CONTROL_PATH,
              token: c3Issued.token,
              remoteAddress: "127.0.0.1",
            }),
          ),
        );
        expect(Exit.isFailure(exit)).toBe(true);
        if (Exit.isFailure(exit)) {
          const reason = exit.cause.reasons[0];
          expect(reason?._tag).toBe("Fail");
          if (reason?._tag === "Fail") {
            expect(reason.error._tag).toBe("ServerAuthInvalidCredentialError");
          }
        }
      }).pipe(
        Effect.provide(
          buildAuthLayer({
            baseDir: fixture.baseDir,
            env: fixture.env,
            companyMode: companyActive,
          }),
        ),
      );
    }).pipe(Effect.scoped),
  );

  it.effect(
    "rejects valid C3 token on POST /api/atum/personal-agent when not running as Work localService",
    () =>
      Effect.gen(function* () {
        const stockDir = yield* Effect.acquireRelease(
          Effect.sync(() =>
            NodeFS.realpathSync(
              NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), "atum-c3-stock-")),
            ),
          ),
          (dir) => Effect.sync(() => NodeFS.rmSync(dir, { recursive: true, force: true })),
        );

        yield* Effect.gen(function* () {
          const auth = yield* EnvironmentAuth.EnvironmentAuth;
          const sessions = yield* SessionStore.SessionStore;
          const c3Issued = yield* sessions.issue({
            subject: mainSubject(stockDir),
            method: "bearer-access-token",
            scopes: [AuthOrchestrationOperateScope],
          });

          const exit = yield* Effect.exit(
            auth.authenticateHttpRequest(
              makeLoopbackHttpRequest({
                method: "POST",
                url: PERSONAL_AGENT_CONTROL_PATH,
                token: c3Issued.token,
                remoteAddress: "127.0.0.1",
              }),
            ),
          );
          expect(Exit.isFailure(exit)).toBe(true);
          if (Exit.isFailure(exit)) {
            const reason = exit.cause.reasons[0];
            expect(reason?._tag).toBe("Fail");
            if (reason?._tag === "Fail") {
              expect(reason.error._tag).toBe("ServerAuthInvalidCredentialError");
            }
          }
        }).pipe(Effect.provide(buildAuthLayer({ baseDir: stockDir, env: {} })));
      }).pipe(Effect.scoped),
  );
});
