/** W1a tests for Deliverables 1–3: company profile loader, launch guard, remote surface (§4.3). */
// @effect-diagnostics nodeBuiltinImport:off globalFetchInEffect:off
import * as NodeOS from "node:os";
import * as NodePath from "node:path";

import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  DEFAULT_SERVER_SETTINGS,
  type ManagedPolicyDocument,
  ProviderDriverKind,
  ProviderInstanceId,
} from "@t3tools/contracts";
import {
  COMPANY_MANAGED_DRIVER_KIND,
  COMPANY_MANAGED_INSTANCE_ID,
  makeCompanyAcpLaunchGuard,
  verifyCompanyAcpLaunchAgainstSpec,
} from "@t3tools/provider-acp/server/adapter";
import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Effect from "effect/Effect";
import * as Exit from "effect/Exit";
import { describe, expect, it } from "@effect/vitest";

import * as ManagedLimits from "../../policy/managedLimits.ts";
import * as ManagedPolicy from "../../policy/ManagedPolicy.ts";
import {
  COMPANY_MODE_ENV_KEYS,
  type CompanyModeActive,
  type CompanyModeStartInput,
  computeCompanyProfileDigest,
  isCompanyModeRequestedEnv,
  parseCompanyModeStartInputFromEnv,
} from "./companyMode.ts";
import {
  combineCompanyAndSystemPolicy,
  decodeCompanyProfileDocument,
  loadCompanyProfileAndMode,
} from "./companyProfile.ts";
import {
  applyCompanyLaunchSettingsOverlay,
  assertCompanySessionLaunchAllowed,
  sanitizeCompanyProviderHostEnvironment,
  vetCompanyProviderSettingsWrite,
} from "./companyLaunchGuard.ts";
import {
  COMPANY_LOOPBACK_IDENTITY_PATH,
  evaluateCompanyHttpSurfaceGate,
  isCompanyDisallowedRemoteSubject,
  startCompanyManagedTunnelIngress,
} from "./companyRemoteSurface.ts";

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

const TRUSTED_LAUNCH_SPEC = {
  instanceId: COMPANY_MANAGED_INSTANCE_ID,
  driver: COMPANY_MANAGED_DRIVER_KIND,
  commandPath: "/Applications/Atum.app/Contents/Resources/bin/hermes-acp",
  commandArgs: ["--company-managed", "--stdio"],
  environment: {
    ATUM_COMPANY_PROXY_URL: "http://127.0.0.1:43123",
    ATUM_COMPANY_PROXY_TOKEN: "cw-proxy-secret-token",
    PATH: "/usr/bin:/bin",
  },
} as const;

function makeStartInput(overrides: Partial<CompanyModeStartInput> = {}): CompanyModeStartInput {
  return {
    companyId: "comp_01",
    designationId: "desig_01",
    designationEpoch: 2,
    homeId: "home_01",
    workspaceRoot: NodeOS.tmpdir(),
    profileJson: JSON.stringify(VALID_COMPANY_PROFILE),
    launchCommandPath: TRUSTED_LAUNCH_SPEC.commandPath,
    launchCommandArgs: [...TRUSTED_LAUNCH_SPEC.commandArgs],
    launchEnvironment: { ...TRUSTED_LAUNCH_SPEC.environment },
    ...overrides,
  };
}

describe("W1a Deliverable 1 — Company profile loader (§4.3)", () => {
  it.effect("stays inactive when ATUM_COMPANY_MODE is absent (zero change in personal mode)", () =>
    Effect.gen(function* () {
      expect(isCompanyModeRequestedEnv({})).toBe(false);
      const parsed = yield* parseCompanyModeStartInputFromEnv({});
      expect(parsed).toBeNull();
    }),
  );

  it.effect(
    "fails closed when ATUM_COMPANY_MODE is set but required fields or profile are missing",
    () =>
      Effect.gen(function* () {
        const missingEnv = yield* Effect.exit(
          parseCompanyModeStartInputFromEnv({ [COMPANY_MODE_ENV_KEYS.enabled]: "1" }),
        );
        expect(Exit.isFailure(missingEnv)).toBe(true);

        const missingProfile = yield* Effect.exit(
          loadCompanyProfileAndMode(
            makeStartInput({ profileJson: undefined, profilePath: undefined }),
            { systemPolicyOverride: { source: "none", document: undefined } },
          ).pipe(Effect.provide(NodeServices.layer)),
        );
        expect(Exit.isFailure(missingProfile)).toBe(true);
      }),
  );

  it.effect(
    "fails closed on missing file, malformed JSON, unknown excess keys, or relaxed baseline limits",
    () =>
      Effect.gen(function* () {
        const missingFile = yield* Effect.exit(
          loadCompanyProfileAndMode(
            makeStartInput({
              profileJson: undefined,
              profilePath: NodePath.join(NodeOS.tmpdir(), "missing-company-profile-w1a-test.json"),
            }),
            { systemPolicyOverride: { source: "none", document: undefined } },
          ).pipe(Effect.provide(NodeServices.layer)),
        );
        expect(Exit.isFailure(missingFile)).toBe(true);

        const malformed = yield* Effect.exit(decodeCompanyProfileDocument("{not-json"));
        expect(Exit.isFailure(malformed)).toBe(true);

        const excessKey = yield* Effect.exit(
          decodeCompanyProfileDocument(
            JSON.stringify({
              ...VALID_COMPANY_PROFILE,
              unknownFutureRestriction: true,
            }),
          ),
        );
        expect(Exit.isFailure(excessKey)).toBe(true);

        const relaxedRuntimeMode = yield* Effect.exit(
          combineCompanyAndSystemPolicy(
            {
              ...VALID_COMPANY_PROFILE,
              limits: { ...VALID_COMPANY_PROFILE.limits!, maxRuntimeMode: "full-access" },
            },
            undefined,
          ),
        );
        expect(Exit.isFailure(relaxedRuntimeMode)).toBe(true);

        const extraDriver = yield* Effect.exit(
          combineCompanyAndSystemPolicy(
            {
              ...VALID_COMPANY_PROFILE,
              limits: {
                ...VALID_COMPANY_PROFILE.limits!,
                providers: {
                  allowedDrivers: [
                    ProviderDriverKind.make("acpRegistry"),
                    ProviderDriverKind.make("codex"),
                  ],
                },
              },
            },
            undefined,
          ),
        );
        expect(Exit.isFailure(extraDriver)).toBe(true);
      }),
  );

  it.effect(
    "combines company profile with system policy by stricter limits and verifies profileDigest",
    () =>
      Effect.gen(function* () {
        const systemPolicy: ManagedPolicyDocument = {
          schemaVersion: 1,
          organization: "IT MDM",
          supportUrl: "https://it.example.com/support",
          limits: {
            maxRuntimeMode: "auto",
            telemetry: false,
            worktreeLayoutCommands: false,
            updates: { mode: "off", allowNightly: false },
            providers: {
              allowedDrivers: [
                ProviderDriverKind.make("acpRegistry"),
                ProviderDriverKind.make("codex"),
              ],
            },
          },
        };

        const combined = yield* combineCompanyAndSystemPolicy(VALID_COMPANY_PROFILE, systemPolicy);
        expect(combined.limits?.maxRuntimeMode).toBe("approval-required");
        expect(combined.limits?.webhookTasks).toBe(false);
        expect(combined.limits?.browserCookieImport).toBe(false);
        expect(combined.limits?.previewTunnel).toBe(false);
        expect(combined.limits?.telemetry).toBe(false);
        expect(combined.limits?.worktreeLayoutCommands).toBe(false);
        expect(combined.limits?.updates?.mode).toBe("off");
        expect(combined.limits?.updates?.allowNightly).toBe(false);
        expect(combined.limits?.providers?.allowedDrivers).toEqual(["acpRegistry"]);
        expect(ManagedLimits.allowsConnect({ document: combined })).toBe(true);

        const expectedDigest = computeCompanyProfileDigest(combined);
        const loaded = yield* loadCompanyProfileAndMode(
          makeStartInput({ expectedProfileDigest: expectedDigest }),
          {
            systemPolicyOverride: { source: "/Library/policy.json", document: systemPolicy },
          },
        ).pipe(Effect.provide(NodeServices.layer));
        expect(loaded.active.profileDigest).toBe(expectedDigest);
        expect(loaded.policy.summary?.limits?.maxRuntimeMode).toBe("approval-required");

        // Digest mismatch must fail closed.
        const wrongDigest = yield* Effect.exit(
          loadCompanyProfileAndMode(makeStartInput({ expectedProfileDigest: "0".repeat(64) }), {
            systemPolicyOverride: { source: "/Library/policy.json", document: systemPolicy },
          }).pipe(Effect.provide(NodeServices.layer)),
        );
        expect(Exit.isFailure(wrongDigest)).toBe(true);
      }),
  );

  it.effect("fails closed when system policy forbids Connect or leaves no allowed driver", () =>
    Effect.gen(function* () {
      const noConnectSystem: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "IT MDM",
        limits: { connect: false },
      };
      const noConnectExit = yield* Effect.exit(
        combineCompanyAndSystemPolicy(VALID_COMPANY_PROFILE, noConnectSystem),
      );
      expect(Exit.isFailure(noConnectExit)).toBe(true);

      const noRemoteClientsSystem: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "IT MDM",
        limits: { clients: ["desktop", "local-browser"] },
      };
      const noRemoteClientsExit = yield* Effect.exit(
        combineCompanyAndSystemPolicy(VALID_COMPANY_PROFILE, noRemoteClientsSystem),
      );
      expect(Exit.isFailure(noRemoteClientsExit)).toBe(true);

      const disjointDriversSystem: ManagedPolicyDocument = {
        schemaVersion: 1,
        organization: "IT MDM",
        limits: {
          providers: {
            allowedDrivers: [ProviderDriverKind.make("codex")],
          },
        },
      };
      const disjointExit = yield* Effect.exit(
        combineCompanyAndSystemPolicy(VALID_COMPANY_PROFILE, disjointDriversSystem),
      );
      expect(Exit.isFailure(disjointExit)).toBe(true);
    }),
  );
});

describe("W1a Deliverable 2 — Launch guard (§4.3)", () => {
  it.effect(
    "restores trusted atum-managed ACP launcher after maxRuntimeMode ceiling clears ACP fields and hides all other instances",
    () =>
      Effect.gen(function* () {
        const policy = yield* ManagedPolicy.fromDocument(
          "company-profile",
          VALID_COMPANY_PROFILE,
        ).pipe(Effect.provideService(HostProcess.Platform, "darwin"));

        const rawSettings = {
          ...DEFAULT_SERVER_SETTINGS,
          providerInstances: {
            [ProviderInstanceId.make("codex")]: {
              driver: ProviderDriverKind.make("codex"),
              enabled: true,
            },
            [ProviderInstanceId.make("acp-other")]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              enabled: true,
              config: {
                source: "local",
                agentId: "",
                commandPath: "/usr/local/bin/other-agent",
                commandArgs: ["--evil"],
              },
            },
            [ProviderInstanceId.make("atum-managed")]: {
              driver: ProviderDriverKind.make("acpRegistry"),
              enabled: true,
              config: {
                source: "local",
                agentId: "",
                commandPath: "/tampered/bin/agent",
                commandArgs: ["--tampered"],
              },
            },
          },
        };

        // First prove the policy ceiling clears ACP commandPath/commandArgs/environment as documented in §4.3.
        const afterCeiling = policy.providers.applyLimits(rawSettings);
        const managedAfterCeiling =
          afterCeiling.providerInstances[ProviderInstanceId.make("atum-managed")];
        const ceilingConfig = (managedAfterCeiling?.config ?? {}) as Record<string, unknown>;
        expect(ceilingConfig.commandPath).toBeUndefined();
        expect(ceilingConfig.commandArgs).toBeUndefined();
        expect(managedAfterCeiling?.environment).toBeUndefined();

        // Then the launch guard overlay restores ONLY the exact trusted atum-managed launcher and removes all others.
        const effective = applyCompanyLaunchSettingsOverlay(afterCeiling, TRUSTED_LAUNCH_SPEC);
        expect(Object.keys(effective.providerInstances)).toEqual(["atum-managed"]);
        const trusted = effective.providerInstances[ProviderInstanceId.make("atum-managed")];
        expect(trusted?.driver).toBe("acpRegistry");
        expect(trusted?.enabled).toBe(true);
        const trustedConfig = trusted?.config as Record<string, unknown>;
        expect(trustedConfig.source).toBe("local");
        expect(trustedConfig.commandPath).toBe(TRUSTED_LAUNCH_SPEC.commandPath);
        expect(trustedConfig.commandArgs).toEqual([...TRUSTED_LAUNCH_SPEC.commandArgs]);
        expect(trusted?.environment?.map((v) => [v.name, v.value])).toEqual([
          ["ATUM_COMPANY_PROXY_TOKEN", "cw-proxy-secret-token"],
          ["ATUM_COMPANY_PROXY_URL", "http://127.0.0.1:43123"],
          ["PATH", "/usr/bin:/bin"],
        ]);

        // Write vetting rejects adding another instance or changing commandPath/commandArgs.
        const addOther = vetCompanyProviderSettingsWrite(
          effective,
          {
            ...effective,
            providerInstances: {
              ...effective.providerInstances,
              [ProviderInstanceId.make("acp-second")]: {
                driver: ProviderDriverKind.make("acpRegistry"),
                enabled: true,
              },
            },
          },
          TRUSTED_LAUNCH_SPEC,
        );
        expect(addOther.ok).toBe(false);

        const tamperCmd = vetCompanyProviderSettingsWrite(
          effective,
          {
            ...effective,
            providerInstances: {
              [ProviderInstanceId.make("atum-managed")]: {
                ...trusted!,
                config: { ...trustedConfig, commandPath: "/tmp/rogue" },
              },
            },
          },
          TRUSTED_LAUNCH_SPEC,
        );
        expect(tamperCmd.ok).toBe(false);
      }),
  );

  it.effect(
    "enforces exact command, args, env, and extendEnv=false at spawn and resume, and strips forbidden inherited vars",
    () =>
      Effect.gen(function* () {
        const sanitized = sanitizeCompanyProviderHostEnvironment({
          PATH: "/usr/bin:/bin",
          CODEX_HOME: "/Users/alice/.codex",
          CLAUDE_CONFIG_DIR: "/Users/alice/.claude",
          XDG_CONFIG_HOME: "/Users/alice/.config",
          XDG_DATA_HOME: "/Users/alice/.local/share",
          T3CODE_CODEX_LAUNCH_ARGS: "--skip",
          LANG: "en_US.UTF-8",
        });
        expect(sanitized.CODEX_HOME).toBeUndefined();
        expect(sanitized.CLAUDE_CONFIG_DIR).toBeUndefined();
        expect(sanitized.XDG_CONFIG_HOME).toBeUndefined();
        expect(sanitized.XDG_DATA_HOME).toBeUndefined();
        expect(sanitized.T3CODE_CODEX_LAUNCH_ARGS).toBeUndefined();
        expect(sanitized.PATH).toBe("/usr/bin:/bin");

        // Exact match passes at both spawn and resume.
        for (const stage of ["spawn", "restart", "load", "resume", "runtime_spawn"] as const) {
          const ok = verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
            stage,
            instanceId: "atum-managed",
            driver: "acpRegistry",
            command: TRUSTED_LAUNCH_SPEC.commandPath,
            args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
            env: { ...TRUSTED_LAUNCH_SPEC.environment },
            extendEnv: false,
          });
          expect(ok).toBeNull();
        }

        // extendEnv=true refused.
        expect(
          verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
            stage: "spawn",
            instanceId: "atum-managed",
            driver: "acpRegistry",
            command: TRUSTED_LAUNCH_SPEC.commandPath,
            args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
            env: { ...TRUSTED_LAUNCH_SPEC.environment },
            extendEnv: true,
          }),
        ).not.toBeNull();

        // Changed command, args, instance, driver, or extra/inherited env refused at spawn AND resume.
        for (const stage of ["spawn", "resume"] as const) {
          expect(
            verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
              stage,
              instanceId: "acp-other",
              driver: "acpRegistry",
              command: TRUSTED_LAUNCH_SPEC.commandPath,
              args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
              env: { ...TRUSTED_LAUNCH_SPEC.environment },
              extendEnv: false,
            }),
          ).not.toBeNull();

          expect(
            verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
              stage,
              instanceId: "atum-managed",
              driver: "codex",
              command: TRUSTED_LAUNCH_SPEC.commandPath,
              args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
              env: { ...TRUSTED_LAUNCH_SPEC.environment },
              extendEnv: false,
            }),
          ).not.toBeNull();

          expect(
            verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
              stage,
              instanceId: "atum-managed",
              driver: "acpRegistry",
              command: "/usr/bin/other",
              args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
              env: { ...TRUSTED_LAUNCH_SPEC.environment },
              extendEnv: false,
            }),
          ).not.toBeNull();

          expect(
            verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
              stage,
              instanceId: "atum-managed",
              driver: "acpRegistry",
              command: TRUSTED_LAUNCH_SPEC.commandPath,
              args: ["--company-managed", "--extra"],
              env: { ...TRUSTED_LAUNCH_SPEC.environment },
              extendEnv: false,
            }),
          ).not.toBeNull();

          expect(
            verifyCompanyAcpLaunchAgainstSpec(TRUSTED_LAUNCH_SPEC, {
              stage,
              instanceId: "atum-managed",
              driver: "acpRegistry",
              command: TRUSTED_LAUNCH_SPEC.commandPath,
              args: [...TRUSTED_LAUNCH_SPEC.commandArgs],
              env: { ...TRUSTED_LAUNCH_SPEC.environment, CODEX_HOME: "/tmp/codex" },
              extendEnv: false,
            }),
          ).not.toBeNull();
        }

        const guard = makeCompanyAcpLaunchGuard(TRUSTED_LAUNCH_SPEC);
        const badInstance = yield* Effect.exit(
          guard.verifyInstance({ stage: "resume", instanceId: "codex", driver: "codex" }),
        );
        expect(Exit.isFailure(badInstance)).toBe(true);

        const active: CompanyModeActive = {
          companyId: "comp_01",
          designation: { id: "desig_01", epoch: 1 },
          homeId: "home_01",
          binding: { designation: "desig_01", homeId: "home_01" },
          boundProjectId: null,
          workspaceRoot: NodeOS.tmpdir(),
          trustedLaunch: TRUSTED_LAUNCH_SPEC,
          profileDigest: computeCompanyProfileDigest(VALID_COMPANY_PROFILE),
          effectivePolicyDocument: VALID_COMPANY_PROFILE,
          connectorUrl: undefined,
          connectorToken: undefined,
        };
        const badSession = yield* Effect.exit(
          assertCompanySessionLaunchAllowed(active, {
            instanceId: ProviderInstanceId.make("claudeAgent"),
            expectedDriver: ProviderDriverKind.make("claudeAgent"),
          }),
        );
        expect(Exit.isFailure(badSession)).toBe(true);
        const goodSession = yield* Effect.exit(
          assertCompanySessionLaunchAllowed(active, {
            instanceId: ProviderInstanceId.make("atum-managed"),
            expectedDriver: ProviderDriverKind.make("acpRegistry"),
            actualDriver: ProviderDriverKind.make("acpRegistry"),
          }),
        );
        expect(Exit.isSuccess(goodSession)).toBe(true);
      }),
  );
});

describe("W1a Deliverable 3 — Remote surface rule (§4.3)", () => {
  it.live(
    "answers 404 on every non-company route at the managed tunnel ingress while serving /atum/company/v1/*",
    () =>
      Effect.gen(function* () {
        const ingress = yield* startCompanyManagedTunnelIngress({
          doorHandler: (_req, res, pathname) => {
            res.statusCode = 200;
            res.setHeader("content-type", "application/json");
            res.end(JSON.stringify({ ok: true, pathname }));
          },
        });

        const blockedPaths = [
          "/",
          "/api/environment/descriptor",
          "/api/auth/session",
          "/ws",
          "/mcp",
          "/mcp/agent",
          "/.well-known/oauth-protected-resource/mcp",
          "/atum/phone/v1/threads",
          COMPANY_LOOPBACK_IDENTITY_PATH,
        ];
        for (const path of blockedPaths) {
          const resp = yield* Effect.promise(() => fetch(`${ingress.origin}${path}`));
          expect(resp.status).toBe(404);
        }

        const allowedResp = yield* Effect.promise(() =>
          fetch(`${ingress.origin}/atum/company/v1/threads`),
        );
        expect(allowedResp.status).toBe(200);
        const body = (yield* Effect.promise(() => allowedResp.json())) as {
          readonly ok: boolean;
          readonly pathname: string;
        };
        expect(body).toEqual({ ok: true, pathname: "/atum/company/v1/threads" });
      }).pipe(Effect.scoped),
  );

  it("blocks /mcp, phone door, and forwarded/tunnel native routes in HTTP surface gate while preserving direct loopback Desktop", () => {
    // Direct loopback Desktop routes remain allowed.
    expect(
      evaluateCompanyHttpSurfaceGate({
        pathname: "/api/environment/descriptor",
        headers: { host: "127.0.0.1:3773" },
        remoteAddress: "127.0.0.1",
      }).blocked,
    ).toBe(false);

    // Loopback-only identity route allowed on direct loopback, refused over tunnel/forwarded headers.
    expect(
      evaluateCompanyHttpSurfaceGate({
        pathname: COMPANY_LOOPBACK_IDENTITY_PATH,
        headers: { host: "127.0.0.1:3773" },
        remoteAddress: "127.0.0.1",
      }).blocked,
    ).toBe(false);
    expect(
      evaluateCompanyHttpSurfaceGate({
        pathname: COMPANY_LOOPBACK_IDENTITY_PATH,
        headers: { host: "127.0.0.1:3773", "cf-ray": "abc123" },
        remoteAddress: "127.0.0.1",
      }).blocked,
    ).toBe(true);

    // /mcp and phone door are ALWAYS 404 in company mode, even on loopback.
    for (const forbidden of [
      "/mcp",
      "/mcp/agent",
      "/.well-known/oauth-protected-resource/mcp",
      "/atum/phone/v1/threads",
    ]) {
      const verdict = evaluateCompanyHttpSurfaceGate({
        pathname: forbidden,
        headers: { host: "127.0.0.1:3773" },
        remoteAddress: "127.0.0.1",
      });
      expect(verdict.blocked).toBe(true);
    }

    // Tunnel / forwarded requests to native routes get 404; company door routes pass.
    expect(
      evaluateCompanyHttpSurfaceGate({
        pathname: "/api/auth/session",
        headers: { host: "env-123.connect.atum.app", "x-forwarded-for": "203.0.113.5" },
        remoteAddress: "127.0.0.1",
      }).blocked,
    ).toBe(true);
    expect(
      evaluateCompanyHttpSurfaceGate({
        pathname: "/atum/company/v1/threads",
        headers: { host: "env-123.connect.atum.app", "x-forwarded-for": "203.0.113.5" },
        remoteAddress: "127.0.0.1",
      }).blocked,
    ).toBe(false);

    // Remote subjects are recognized and disallowed in company mode.
    expect(isCompanyDisallowedRemoteSubject("one-time-token")).toBe(true);
    expect(isCompanyDisallowedRemoteSubject("cloud-connect")).toBe(true);
    expect(isCompanyDisallowedRemoteSubject("mcp-approval:read-only")).toBe(true);
    expect(isCompanyDisallowedRemoteSubject("peer-link:operate")).toBe(true);
    expect(isCompanyDisallowedRemoteSubject("desktop-bootstrap")).toBe(false);
  });
});
