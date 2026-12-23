/**
 * Real-process isolation, bidirectional credential reuse rejection, authority partition,
 * and SIGTERM -> SIGKILL cancellation / epoch revocation proof suite for
 * REQ-TEAMSPACE-SIMPLE-BASE-01 (Work S3).
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Real filesystem inspection, 0o700 mode assertions, and symlink escape tests.
import * as NodeFS from "node:fs";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Path joining for isolated test fixtures.
import * as NodePath from "node:path";

import { afterEach, describe, expect, it } from "vite-plus/test";

import {
  assertDirectoryMode0700,
  assertPathDisjointFromPersonalRoots,
  BaseInferenceProfileError,
  buildIsolatedBaseInferenceEnv,
  COMPANY_BASE_CODEX_FILE_ONLY_CONFIG,
  COMPANY_BASE_KEYCHAIN_SERVICE,
  CompanyBaseCredentialStore,
  computeCompanyBaseAccountFingerprint,
  computeCredentialPayloadDigest,
  createInMemoryKeyring,
  isForbiddenBaseInferenceEnvKey,
  provisionCompanyBaseLayout,
  verifyCompanyBaseSignIn,
  verifyPersonalCredentialNotCompanyScoped,
} from "./baseInferenceProfile.ts";
import {
  CompanyBaseInferenceRunner,
  computeBaseInferenceInputDigest,
  type CompanyBaseInferenceGrant,
  type CompanyBaseInferenceRequest,
  STATELESS_BASE_INFERENCE_CONSTRAINTS,
  validateCompanyBaseInferenceRequest,
} from "./baseInferenceRunner.ts";

const digestScript = `const digest = raw => raw === null ? null :
  require("node:crypto").createHash("sha256").update("atum-company-base:cred:v1:" + raw).digest("hex");`;

const FIXED_TEST_NOW_MS = 1_766_390_400_000;
const fixedClock = () => FIXED_TEST_NOW_MS;

const createdTempDirs: Array<string> = [];

function makeTempRoot(prefix: string): string {
  const dir = NodeFS.mkdtempSync(NodePath.join(NodeOS.tmpdir(), prefix));
  createdTempDirs.push(dir);
  return dir;
}

afterEach(() => {
  while (createdTempDirs.length > 0) {
    const dir = createdTempDirs.pop();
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

function makeFakePersonalEnvironment(rootDir: string) {
  const personalHome = NodePath.join(rootDir, "personal-home");
  const personalCodex = NodePath.join(personalHome, ".codex");
  const personalClaude = NodePath.join(personalHome, ".claude");
  const personalWorkState = NodePath.join(rootDir, "personal-work-state");

  NodeFS.mkdirSync(personalCodex, { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(personalClaude, { recursive: true, mode: 0o700 });
  NodeFS.mkdirSync(personalWorkState, { recursive: true, mode: 0o700 });

  const personalCodexPayload = JSON.stringify(
    {
      OPENAI_API_KEY: "sk-personal-openai-secret-999999",
      tokens: {
        access_token: "personal-codex-access-token-aaaa",
        refresh_token: "personal-codex-refresh-token-bbbb",
      },
    },
    null,
    2,
  );
  const personalClaudePayload = JSON.stringify(
    {
      claudeAiOauth: {
        accessToken: "personal-claude-oauth-access-cccc",
        refreshToken: "personal-claude-oauth-refresh-dddd",
      },
    },
    null,
    2,
  );

  NodeFS.writeFileSync(NodePath.join(personalCodex, "auth.json"), personalCodexPayload, {
    encoding: "utf8",
    mode: 0o600,
  });
  NodeFS.writeFileSync(NodePath.join(personalClaude, ".credentials.json"), personalClaudePayload, {
    encoding: "utf8",
    mode: 0o600,
  });

  const hostEnvWithPersonalSecrets: Record<string, string> = {
    PATH: process.env.PATH ?? "/usr/bin:/bin",
    LANG: "en_US.UTF-8",
    HOME: personalHome,
    TMPDIR: NodePath.join(personalHome, "tmp"),
    CODEX_HOME: personalCodex,
    CLAUDE_CONFIG_DIR: personalClaude,
    OPENAI_API_KEY: "sk-personal-env-openai-leak",
    ANTHROPIC_API_KEY: "sk-ant-personal-env-leak",
    CLAUDE_CODE_OAUTH_TOKEN: "oauth-personal-env-leak",
    CLAUDECODE: "1",
    CLAUDE_CODE_SESSION_ID: "personal-session-123",
    CODEX_INTERNAL_ORIGINATOR_OVERRIDE: "personal-codex",
    AWS_SECRET_ACCESS_KEY: "aws-secret-personal-leak",
    GITHUB_TOKEN: "ghp_personal_secret_token",
    GH_TOKEN: "gho_personal_secret_token",
    NPM_TOKEN: "npm_personal_secret_token",
    ELECTRON_RUN_AS_NODE: "1",
    ATUM_PERSONAL_BEARER: "atum-personal-bearer-leak",
    HTTP_PROXY: "http://127.0.0.1:9999",
    HTTPS_PROXY: "http://127.0.0.1:9999",
    SSH_AUTH_SOCK: "/tmp/personal-ssh-agent.sock",
    DYLD_INSERT_LIBRARIES: "/tmp/malicious.dylib",
    T3_AUTH_TOKEN: "t3-personal-token-leak",
  };

  return {
    personalHome,
    personalCodex,
    personalClaude,
    personalWorkState,
    personalCodexPayload,
    personalClaudePayload,
    hostEnvWithPersonalSecrets,
    personalRoots: {
      personalHomeDir: personalHome,
      personalCodexHomeDir: personalCodex,
      personalClaudeConfigDir: personalClaude,
      personalWorkStateDir: personalWorkState,
    },
  };
}

function makeGrantRequest(overrides: {
  readonly companyId?: string;
  readonly botId?: string;
  readonly roomIncarnation?: string;
  readonly processGeneration?: number;
  readonly deviceId?: string;
  readonly epoch?: number;
  readonly provider?: "codex" | "claude";
  readonly model?: string;
  readonly turnId?: string;
  readonly deadlineMs?: number;
  readonly promptText?: string;
  readonly systemInstructions?: string;
  readonly maxOutputBytes?: number;
}): CompanyBaseInferenceRequest {
  const promptText = overrides.promptText ?? "Summarize today's company standup.";
  const inputDigest = computeBaseInferenceInputDigest({
    promptText,
    ...(overrides.systemInstructions !== undefined
      ? { systemInstructions: overrides.systemInstructions }
      : {}),
  });
  const grant: CompanyBaseInferenceGrant = {
    companyId: overrides.companyId ?? "company-acme",
    botId: overrides.botId ?? "bot-cos-01",
    roomIncarnation: overrides.roomIncarnation ?? "room-inc-01",
    processGeneration: overrides.processGeneration ?? 7,
    deviceId: overrides.deviceId ?? "mac-base-01",
    epoch: overrides.epoch ?? 1,
    provider: overrides.provider ?? "codex",
    model: overrides.model ?? "gpt-5.4",
    inputDigest,
    turnId: overrides.turnId ?? "turn-001",
    deadlineMs: overrides.deadlineMs ?? FIXED_TEST_NOW_MS + 30_000,
  };
  return {
    grant,
    promptText,
    ...(overrides.systemInstructions !== undefined
      ? { systemInstructions: overrides.systemInstructions }
      : {}),
    ...(overrides.maxOutputBytes !== undefined ? { maxOutputBytes: overrides.maxOutputBytes } : {}),
  };
}

describe("REQ-TEAMSPACE-SIMPLE-BASE-01 — Work S3 Isolated Company Base Inference", () => {
  it("proves zero personal credential leakage in a real Node subprocess (Codex + Claude)", async () => {
    const root = makeTempRoot("atum-s3-iso-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);

    const keyring = createInMemoryKeyring([
      {
        service: "Codex Auth",
        account: "cli|personal12345678",
        secret: personal.personalCodexPayload,
      },
      {
        service: "Claude Code-credentials",
        account: "personal-claude-user",
        secret: personal.personalClaudePayload,
      },
    ]);

    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: {
        accountIds: ["alice-personal@example.com"],
        personalRoots: personal.personalRoots,
      },
    });

    const companyCodexSecret = JSON.stringify({
      OPENAI_API_KEY: "sk-company-acme-only-codex-0001",
    });
    const companyClaudeSecret = JSON.stringify({
      claudeAiOauth: {
        accessToken: "company-acme-only-claude-token-0002",
        refreshToken: "company-acme-only-claude-refresh-0002",
      },
    });

    const now = FIXED_TEST_NOW_MS;
    await store.storeVerifiedCompanySignIn({
      companyId: "company-acme",
      epoch: 1,
      provider: "codex",
      accountId: "acme-bot-codex@acme.example",
      rawCredentialPayload: companyCodexSecret,
      signedInAtMs: now - 1_000,
      verifiedAtMs: now - 500,
      expiresAtMs: now + 3_600_000,
      nowMs: now,
    });
    await store.storeVerifiedCompanySignIn({
      companyId: "company-acme",
      epoch: 1,
      provider: "claude",
      accountId: "acme-bot-claude@acme.example",
      rawCredentialPayload: companyClaudeSecret,
      signedInAtMs: now - 1_000,
      verifiedAtMs: now - 500,
      expiresAtMs: now + 3_600_000,
      nowMs: now,
    });

    // Real Node inspection script executed inside the isolated subprocess.
    const inspectScript = `
      ${digestScript}
      const fs = require("node:fs");
      const path = require("node:path");
      const readMaybe = (p) => { try { return fs.readFileSync(p, "utf8"); } catch { return null; } };
      const modeOf = (p) => process.platform === "win32" ? 0o700 : (fs.statSync(p).mode & 0o777);
      const report = {
        cwd: process.cwd(),
        env: process.env,
        cwdEntries: fs.readdirSync(process.cwd()),
        modes: {
          home: modeOf(process.env.HOME),
          codexHome: modeOf(process.env.CODEX_HOME),
          claudeConfig: modeOf(process.env.CLAUDE_CONFIG_DIR),
          tmpdir: modeOf(process.env.TMPDIR),
          cwd: modeOf(process.cwd()),
        },
        codexConfig: readMaybe(path.join(process.env.CODEX_HOME, "config.toml")),
        codexAuth: digest(readMaybe(path.join(process.env.CODEX_HOME, "auth.json"))),
        claudeSettings: readMaybe(path.join(process.env.CLAUDE_CONFIG_DIR, "settings.json")),
        claudeCreds: digest(readMaybe(path.join(process.env.CLAUDE_CONFIG_DIR, ".credentials.json"))),
        homeDotCodexExists: fs.existsSync(path.join(process.env.HOME, ".codex")),
        homeDotClaudeExists: fs.existsSync(path.join(process.env.HOME, ".claude")),
      };
      process.stdout.write(JSON.stringify(report));
    `;

    const runner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      nowMs: fixedClock,
      checkAuthority: (grant) => ({ allowed: true, activeEpoch: grant.epoch }),
      resolveCommand: ({ constraints }) => {
        expect(constraints).toEqual(STATELESS_BASE_INFERENCE_CONSTRAINTS);
        return {
          command: process.execPath,
          args: ["-e", inspectScript],
        };
      },
    });
    runner.setActiveEpoch("company-acme", 1);

    let codexTurnRoot = "";
    const codexResult = await runner.executeTurn(
      makeGrantRequest({ provider: "codex", turnId: "turn-codex-iso" }),
      {
        onTurnDirsProvisioned: (dirs) => {
          codexTurnRoot = dirs.turnRoot;
          assertDirectoryMode0700(dirs.turnRoot);
          assertDirectoryMode0700(dirs.codexHomeDir);
          assertDirectoryMode0700(dirs.workDir);
        },
      },
    );

    expect(codexResult.ok).toBe(true);
    if (!codexResult.ok) return;
    expect(codexResult.turnRootCleaned).toBe(true);
    expect(NodeFS.existsSync(codexTurnRoot)).toBe(false);

    const codexReport = JSON.parse(codexResult.outputText) as {
      cwd: string;
      env: Record<string, string>;
      cwdEntries: Array<string>;
      modes: Record<string, number>;
      codexConfig: string | null;
      codexAuth: string | null;
      claudeSettings: string | null;
      claudeCreds: string | null;
      homeDotCodexExists: boolean;
      homeDotClaudeExists: boolean;
    };

    // Subprocess saw ONLY company-scoped 0o700 paths inside turnRoot.
    expect(codexReport.env.HOME?.startsWith(codexTurnRoot)).toBe(true);
    expect(codexReport.env.CODEX_HOME?.startsWith(codexTurnRoot)).toBe(true);
    expect(codexReport.env.CLAUDE_CONFIG_DIR?.startsWith(codexTurnRoot)).toBe(true);
    expect(codexReport.env.TMPDIR?.startsWith(codexTurnRoot)).toBe(true);
    expect(codexReport.cwd.startsWith(codexTurnRoot)).toBe(true);
    expect(codexReport.cwdEntries).toEqual([]);
    expect(codexReport.modes.home).toBe(0o700);
    expect(codexReport.modes.codexHome).toBe(0o700);
    expect(codexReport.modes.claudeConfig).toBe(0o700);
    expect(codexReport.modes.tmpdir).toBe(0o700);
    expect(codexReport.modes.cwd).toBe(0o700);

    // ZERO personal env secrets or session overrides survived.
    for (const forbidden of [
      "OPENAI_API_KEY",
      "ANTHROPIC_API_KEY",
      "CLAUDE_CODE_OAUTH_TOKEN",
      "CLAUDECODE",
      "CLAUDE_CODE_SESSION_ID",
      "CODEX_INTERNAL_ORIGINATOR_OVERRIDE",
      "AWS_SECRET_ACCESS_KEY",
      "GITHUB_TOKEN",
      "GH_TOKEN",
      "NPM_TOKEN",
      "ELECTRON_RUN_AS_NODE",
      "ATUM_PERSONAL_BEARER",
      "HTTP_PROXY",
      "HTTPS_PROXY",
      "SSH_AUTH_SOCK",
      "DYLD_INSERT_LIBRARIES",
      "T3_AUTH_TOKEN",
    ]) {
      expect(codexReport.env[forbidden]).toBeUndefined();
      expect(isForbiddenBaseInferenceEnvKey(forbidden)).toBe(true);
    }

    // Explicit file-only config, ONLY company Codex auth materialized, zero personal files.
    expect(codexReport.codexConfig).toBe(COMPANY_BASE_CODEX_FILE_ONLY_CONFIG);
    expect(codexReport.codexAuth).toBe(computeCredentialPayloadDigest(companyCodexSecret));
    expect(codexReport.claudeCreds).toBeNull();
    expect(codexReport.homeDotCodexExists).toBe(false);
    expect(codexReport.homeDotClaudeExists).toBe(false);
    expect(codexResult.outputText).not.toContain("sk-personal");
    expect(codexResult.outputText).not.toContain("personal-codex");
    expect(codexResult.outputText).not.toContain("personal-claude");

    // Verify Claude isolated turn materializes ONLY company Claude credentials & locked settings.
    const claudeResult = await runner.executeTurn(
      makeGrantRequest({
        provider: "claude",
        model: "claude-sonnet-4-6",
        turnId: "turn-claude-iso",
      }),
    );
    expect(claudeResult.ok).toBe(true);
    if (!claudeResult.ok) return;
    const claudeReport = JSON.parse(claudeResult.outputText) as typeof codexReport;
    expect(claudeReport.claudeCreds).toBe(computeCredentialPayloadDigest(companyClaudeSecret));
    expect(claudeReport.codexAuth).toBeNull();
    expect(claudeReport.claudeSettings).not.toBeNull();
    const parsedClaudeSettings = JSON.parse(claudeReport.claudeSettings ?? "{}") as {
      disableAllHooks?: boolean;
      enableAllProjectMcpServers?: boolean;
    };
    expect(parsedClaudeSettings.disableAllHooks).toBe(true);
    expect(parsedClaudeSettings.enableAllProjectMcpServers).toBe(false);

    // Keychain audit: ONLY "Atum Company Base Auth" was ever accessed; never personal "Codex Auth" or Claude keychain.
    expect(keyring.accessLog.length).toBeGreaterThan(0);
    for (const entry of keyring.accessLog) {
      expect(entry.service).toBe(COMPANY_BASE_KEYCHAIN_SERVICE);
    }
    await expect(
      keyring.companyGuarded.getPassword("Codex Auth", "cli|personal12345678"),
    ).rejects.toThrow(BaseInferenceProfileError);
    await expect(
      keyring.companyGuarded.getPassword("Claude Code-credentials", "personal-claude-user"),
    ).rejects.toThrow(BaseInferenceProfileError);
  });

  it("rejects personal path overlap and symlink escape attempts", () => {
    const root = makeTempRoot("atum-s3-symlink-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);

    // Reject company base state overlapping personal HOME, ~/.codex, ~/.claude, or personal Work state.
    expect(() =>
      assertPathDisjointFromPersonalRoots(personal.personalHome, personal.personalRoots),
    ).toThrow(BaseInferenceProfileError);
    expect(() =>
      assertPathDisjointFromPersonalRoots(personal.personalCodex, personal.personalRoots),
    ).toThrow(BaseInferenceProfileError);
    expect(() =>
      assertPathDisjointFromPersonalRoots(personal.personalClaude, personal.personalRoots),
    ).toThrow(BaseInferenceProfileError);
    expect(() =>
      assertPathDisjointFromPersonalRoots(personal.personalWorkState, personal.personalRoots),
    ).toThrow(BaseInferenceProfileError);

    // Provision valid layout, then plant a symlink inside codex-home pointing to personal ~/.codex/auth.json.
    const layout = provisionCompanyBaseLayout({
      baseStateRoot,
      companyId: "company-acme",
      epoch: 1,
      personalRoots: personal.personalRoots,
    });
    const symlinkedCodexHome = NodePath.join(layout.scratchRoot, "escaped-codex");
    NodeFS.symlinkSync(personal.personalCodex, symlinkedCodexHome);

    expect(() =>
      buildIsolatedBaseInferenceEnv({
        hostEnv: personal.hostEnvWithPersonalSecrets,
        turnDirs: {
          turnRoot: layout.scratchRoot,
          homeDir: layout.homeDir,
          codexHomeDir: symlinkedCodexHome,
          claudeConfigDir: layout.claudeConfigDir,
          xdgConfigHome: layout.xdgConfigHome,
          xdgStateHome: layout.xdgStateHome,
          xdgCacheHome: layout.xdgCacheHome,
          tmpDir: layout.tmpDir,
          runDir: layout.socketDir,
          workDir: layout.scratchRoot,
        },
        companyId: "company-acme",
        epoch: 1,
        turnId: "turn-symlink-escape",
        personalRoots: personal.personalRoots,
      }),
    ).toThrow(BaseInferenceProfileError);

    // Planting a symlink directly on config.toml inside companyRoot is rejected on re-provision.
    NodeFS.rmSync(layout.codexConfigPath, { force: true });
    NodeFS.symlinkSync(NodePath.join(personal.personalCodex, "auth.json"), layout.codexConfigPath);
    expect(() =>
      provisionCompanyBaseLayout({
        baseStateRoot,
        companyId: "company-acme",
        epoch: 1,
        personalRoots: personal.personalRoots,
      }),
    ).toThrow(BaseInferenceProfileError);
  });

  it("enforces bidirectional credential reuse rejection and fail-closed sign-in verification", async () => {
    const root = makeTempRoot("atum-s3-bidir-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);
    const keyring = createInMemoryKeyring();

    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: {
        accountIds: ["founder-personal@gmail.com"],
        personalRoots: personal.personalRoots,
      },
    });

    const now = FIXED_TEST_NOW_MS;

    // Direction 1A: Personal accountId rejected in company path.
    await expect(
      store.storeVerifiedCompanySignIn({
        companyId: "company-acme",
        epoch: 1,
        provider: "codex",
        accountId: "Founder-Personal@gmail.com",
        rawCredentialPayload: JSON.stringify({ OPENAI_API_KEY: "sk-distinct-company-key-1" }),
        signedInAtMs: now - 1_000,
        verifiedAtMs: now - 500,
        expiresAtMs: now + 60_000,
        nowMs: now,
      }),
    ).rejects.toThrow(/personal_credential_reused_in_company_path/);

    // Direction 1B: Personal secret token copied into differently formatted JSON rejected in company path.
    await expect(
      store.storeVerifiedCompanySignIn({
        companyId: "company-acme",
        epoch: 1,
        provider: "codex",
        accountId: "distinct-company-account@acme.example",
        rawCredentialPayload: JSON.stringify({
          OPENAI_API_KEY: "sk-personal-openai-secret-999999",
          note: "reformatted-copy",
        }),
        signedInAtMs: now - 1_000,
        verifiedAtMs: now - 500,
        expiresAtMs: now + 60_000,
        nowMs: now,
      }),
    ).rejects.toThrow(/personal_credential_reused_in_company_path/);

    // Valid distinct company sign-in succeeds.
    const companySecret = JSON.stringify({
      OPENAI_API_KEY: "sk-company-exclusive-key-777777",
    });
    const stored = await store.storeVerifiedCompanySignIn({
      companyId: "company-acme",
      epoch: 1,
      provider: "codex",
      accountId: "cos-bot@acme.example",
      rawCredentialPayload: companySecret,
      signedInAtMs: now - 1_000,
      verifiedAtMs: now - 500,
      expiresAtMs: now + 60_000,
      nowMs: now,
    });

    // Direction 2A: Company accountId rejected in personal path.
    const personalCheckAccount = store.verifyPersonalCredentialIsolation({
      provider: "codex",
      accountId: "COS-BOT@acme.example",
    });
    expect(personalCheckAccount.ok).toBe(false);
    if (!personalCheckAccount.ok) {
      expect(personalCheckAccount.code).toBe("company_credential_reused_in_personal_path");
    }

    // Direction 2B: Company secret token (even reformatted JSON) rejected in personal path.
    const personalCheckSecret = store.verifyPersonalCredentialIsolation({
      provider: "codex",
      accountId: "founder-personal@gmail.com",
      rawCredentialPayload: JSON.stringify({ apiKey: "sk-company-exclusive-key-777777" }),
    });
    expect(personalCheckSecret.ok).toBe(false);
    if (!personalCheckSecret.ok) {
      expect(personalCheckSecret.code).toBe("company_credential_reused_in_personal_path");
    }

    // Direction 2C: Personal credential path pointing inside (or symlinking into) company-base state root rejected.
    const personalCheckPath = verifyPersonalCredentialNotCompanyScoped({
      provider: "codex",
      accountId: "founder-personal@gmail.com",
      credentialPath: NodePath.join(stored.layout.codexHomeDir, "auth.json"),
      companySignIns: store.listCompanySignIns(),
      companyBaseStateRoot: baseStateRoot,
    });
    expect(personalCheckPath.ok).toBe(false);
    if (!personalCheckPath.ok) {
      expect(personalCheckPath.code).toBe("company_path_overlap_in_personal_path");
    }

    const personalSymlinkToCompany = NodePath.join(personal.personalCodex, "linked-company.json");
    NodeFS.symlinkSync(stored.layout.codexConfigPath, personalSymlinkToCompany);
    const personalCheckSymlink = store.verifyPersonalCredentialIsolation({
      provider: "codex",
      accountId: "founder-personal@gmail.com",
      credentialPath: personalSymlinkToCompany,
    });
    expect(personalCheckSymlink.ok).toBe(false);
    if (!personalCheckSymlink.ok) {
      expect(personalCheckSymlink.code).toBe("company_path_overlap_in_personal_path");
    }

    // Direction 2D: Genuine distinct personal credential & personal path passes.
    const personalCheckClean = store.verifyPersonalCredentialIsolation({
      provider: "codex",
      accountId: "founder-personal@gmail.com",
      rawCredentialPayload: personal.personalCodexPayload,
      credentialPath: NodePath.join(personal.personalCodex, "auth.json"),
    });
    expect(personalCheckClean.ok).toBe(true);

    // Fail-closed sign-in edge cases: missing, unverified, expired, revoked, epoch mismatch.
    expect(
      verifyCompanyBaseSignIn({
        signIn: null,
        expectedCompanyId: "company-acme",
        expectedEpoch: 1,
        expectedProvider: "codex",
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "missing_signin" });

    expect(
      verifyCompanyBaseSignIn({
        signIn: { ...stored.record, verifiedAtMs: 0 },
        expectedCompanyId: "company-acme",
        expectedEpoch: 1,
        expectedProvider: "codex",
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "unverified_signin" });

    expect(
      verifyCompanyBaseSignIn({
        signIn: stored.record,
        expectedCompanyId: "company-acme",
        expectedEpoch: 1,
        expectedProvider: "codex",
        nowMs: stored.record.expiresAtMs,
      }),
    ).toMatchObject({ ok: false, code: "expired_signin" });

    expect(
      verifyCompanyBaseSignIn({
        signIn: { ...stored.record, revokedAtMs: now - 10 },
        expectedCompanyId: "company-acme",
        expectedEpoch: 1,
        expectedProvider: "codex",
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "revoked_signin" });

    expect(
      verifyCompanyBaseSignIn({
        signIn: stored.record,
        expectedCompanyId: "company-acme",
        expectedEpoch: 2,
        expectedProvider: "codex",
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "epoch_mismatch" });

    // Tampered fingerprint check.
    expect(
      verifyCompanyBaseSignIn({
        signIn: {
          ...stored.record,
          accountFingerprint: computeCompanyBaseAccountFingerprint("codex", "other@acme.example"),
        },
        expectedCompanyId: "company-acme",
        expectedEpoch: 1,
        expectedProvider: "codex",
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "unverified_signin" });

    // Tampered keychain secret check.
    await keyring.raw.setPassword(
      COMPANY_BASE_KEYCHAIN_SERVICE,
      stored.keychainAccount,
      JSON.stringify({ OPENAI_API_KEY: "sk-tampered-key-888888" }),
    );
    await expect(
      store.loadVerifiedCompanyCredential({
        companyId: "company-acme",
        epoch: 1,
        provider: "codex",
        nowMs: now,
      }),
    ).rejects.toThrow(/credential_digest_mismatch/);
    expect(computeCredentialPayloadDigest(companySecret)).toBe(stored.record.credentialDigest);
  });

  it("enforces closed-shape grant validation and stateless concurrent room/company isolation", async () => {
    const root = makeTempRoot("atum-s3-stateless-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);
    const keyring = createInMemoryKeyring();

    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: { personalRoots: personal.personalRoots },
    });

    const now = FIXED_TEST_NOW_MS;
    for (const [companyId, secret] of [
      ["company-alpha", '{"OPENAI_API_KEY":"sk-alpha-only-1111"}'],
      ["company-beta", '{"OPENAI_API_KEY":"sk-beta-only-2222"}'],
    ] as const) {
      await store.storeVerifiedCompanySignIn({
        companyId,
        epoch: 1,
        provider: "codex",
        accountId: `${companyId}@example.com`,
        rawCredentialPayload: secret,
        signedInAtMs: now - 1_000,
        verifiedAtMs: now - 500,
        expiresAtMs: now + 3_600_000,
        nowMs: now,
      });
    }

    // Reject extra/unknown fields on request or grant, stale epoch, expired grant, digest mismatch.
    const validReq = makeGrantRequest({ companyId: "company-alpha", turnId: "turn-validate-1" });
    expect(
      validateCompanyBaseInferenceRequest(
        { ...validReq, tools: ["bash"] },
        { deviceId: "mac-base-01", processGeneration: 7, activeEpoch: 1, nowMs: now },
      ),
    ).toMatchObject({ ok: false, code: "unknown_field" });

    expect(
      validateCompanyBaseInferenceRequest(
        { ...validReq, grant: { ...validReq.grant, continuationKey: "cross-room" } },
        { deviceId: "mac-base-01", processGeneration: 7, activeEpoch: 1, nowMs: now },
      ),
    ).toMatchObject({ ok: false, code: "unknown_field" });

    expect(
      validateCompanyBaseInferenceRequest(validReq, {
        deviceId: "mac-base-01",
        processGeneration: 7,
        activeEpoch: 2,
        nowMs: now,
      }),
    ).toMatchObject({ ok: false, code: "stale_epoch" });

    expect(
      validateCompanyBaseInferenceRequest(
        makeGrantRequest({ companyId: "company-alpha", deadlineMs: now - 1 }),
        { deviceId: "mac-base-01", processGeneration: 7, activeEpoch: 1, nowMs: now },
      ),
    ).toMatchObject({ ok: false, code: "expired_grant" });

    expect(
      validateCompanyBaseInferenceRequest(
        { ...validReq, promptText: "tampered prompt" },
        { deviceId: "mac-base-01", processGeneration: 7, activeEpoch: 1, nowMs: now },
      ),
    ).toMatchObject({ ok: false, code: "input_digest_mismatch" });

    // Run two concurrent stateless turns for disjoint companies/rooms and verify disjoint 0o700 scratch + cleanup.
    const concurrentScript = `
      ${digestScript}
      const fs = require("node:fs");
      const path = require("node:path");
      let input = "";
      process.stdin.setEncoding("utf8");
      process.stdin.on("data", (d) => { input += d; });
      process.stdin.on("end", () => {
        const canaryName = "canary-" + process.env.ATUM_COMPANY_BASE_COMPANY_ID + ".txt";
        fs.writeFileSync(path.join(process.cwd(), canaryName), input);
        fs.writeFileSync(path.join(process.env.TMPDIR, canaryName), input);
        setTimeout(() => {
          const payload = {
            companyId: process.env.ATUM_COMPANY_BASE_COMPANY_ID,
            turnId: process.env.ATUM_COMPANY_BASE_TURN_ID,
            cwd: process.cwd(),
            tmpdir: process.env.TMPDIR,
            workFiles: fs.readdirSync(process.cwd()),
            tmpFiles: fs.readdirSync(process.env.TMPDIR),
            codexAuth: digest(fs.readFileSync(path.join(process.env.CODEX_HOME, "auth.json"), "utf8")),
          };
          process.stdout.write(JSON.stringify(payload));
        }, 80);
      });
    `;

    const runner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      nowMs: fixedClock,
      checkAuthority: (grant) => ({ allowed: true, activeEpoch: grant.epoch }),
      resolveCommand: () => ({ command: process.execPath, args: ["-e", concurrentScript] }),
    });
    runner.setActiveEpoch("company-alpha", 1);
    runner.setActiveEpoch("company-beta", 1);

    const provisionedRoots = new Map<string, string>();
    const reqAlpha = makeGrantRequest({
      companyId: "company-alpha",
      roomIncarnation: "room-alpha-1",
      turnId: "turn-concurrent-alpha",
      promptText: "ALPHA_CANARY_SECRET",
    });
    const reqBeta = makeGrantRequest({
      companyId: "company-beta",
      roomIncarnation: "room-beta-1",
      turnId: "turn-concurrent-beta",
      promptText: "BETA_CANARY_SECRET",
    });

    const [resAlpha, resBeta] = await Promise.all([
      runner.executeTurn(reqAlpha, {
        onTurnDirsProvisioned: (dirs) => {
          assertDirectoryMode0700(dirs.turnRoot);
          provisionedRoots.set("alpha", dirs.turnRoot);
        },
      }),
      runner.executeTurn(reqBeta, {
        onTurnDirsProvisioned: (dirs) => {
          assertDirectoryMode0700(dirs.turnRoot);
          provisionedRoots.set("beta", dirs.turnRoot);
        },
      }),
    ]);

    expect(resAlpha.ok).toBe(true);
    expect(resBeta.ok).toBe(true);
    if (!resAlpha.ok || !resBeta.ok) return;

    const alphaRoot = provisionedRoots.get("alpha") ?? "";
    const betaRoot = provisionedRoots.get("beta") ?? "";
    expect(alphaRoot).not.toBe(betaRoot);
    expect(NodeFS.existsSync(alphaRoot)).toBe(false);
    expect(NodeFS.existsSync(betaRoot)).toBe(false);

    const alphaData = JSON.parse(resAlpha.outputText) as {
      workFiles: Array<string>;
      tmpFiles: Array<string>;
      codexAuth: string;
    };
    const betaData = JSON.parse(resBeta.outputText) as typeof alphaData;

    expect(alphaData.workFiles).toEqual(["canary-company-alpha.txt"]);
    expect(betaData.workFiles).toEqual(["canary-company-beta.txt"]);
    expect(alphaData.codexAuth).toBe(
      computeCredentialPayloadDigest('{"OPENAI_API_KEY":"sk-alpha-only-1111"}'),
    );
    expect(betaData.codexAuth).toBe(
      computeCredentialPayloadDigest('{"OPENAI_API_KEY":"sk-beta-only-2222"}'),
    );
    expect(alphaData.codexAuth).not.toBe(betaData.codexAuth);

    // Replayed turnId is rejected.
    const replayRes = await runner.executeTurn(reqAlpha);
    expect(replayRes).toMatchObject({ ok: false, code: "replayed_turn_id" });
  });

  it("terminates a SIGTERM-ignoring process group via SIGKILL escalation on cancelTurn with zero late chunks", async () => {
    const root = makeTempRoot("atum-s3-sigkill-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);
    const keyring = createInMemoryKeyring();
    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: { personalRoots: personal.personalRoots },
    });
    const now = FIXED_TEST_NOW_MS;
    await store.storeVerifiedCompanySignIn({
      companyId: "company-acme",
      epoch: 1,
      provider: "codex",
      accountId: "cos@acme.example",
      rawCredentialPayload: '{"OPENAI_API_KEY":"sk-company-sigkill-test"}',
      signedInAtMs: now - 1_000,
      verifiedAtMs: now - 500,
      expiresAtMs: now + 3_600_000,
      nowMs: now,
    });

    // Real Node subprocess that ignores SIGTERM and spawns a grandchild in the same process group.
    const stubbornScript = `
      const { spawn } = require("node:child_process");
      process.on("SIGTERM", () => { /* intentionally ignore SIGTERM to prove SIGKILL escalation */ });
      const grandchild = spawn(process.execPath, ["-e", "process.on('SIGTERM', () => {}); setInterval(() => {}, 1000);"], {
        stdio: "ignore",
      });
      process.stdout.write("READY:" + process.pid + ":" + grandchild.pid + "\\n");
      let n = 0;
      setInterval(() => {
        n += 1;
        process.stdout.write("LATE_CHUNK_" + n + "\\n");
      }, 40);
    `;

    const runner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      sigkillGraceMs: 150,
      sigkillConfirmMs: 1_500,
      nowMs: fixedClock,
      checkAuthority: (grant) => ({ allowed: true, activeEpoch: grant.epoch }),
      resolveCommand: () => ({ command: process.execPath, args: ["-e", stubbornScript] }),
    });
    runner.setActiveEpoch("company-acme", 1);

    let turnRoot = "";
    let childPid = 0;
    let grandchildPid = 0;
    let cancelIssued = false;
    const chunksAfterCancel: Array<string> = [];

    let resolveReady: (() => void) | null = null;
    const readyPromise = new Promise<void>((resolve) => {
      resolveReady = resolve;
    });

    const turnPromise = runner.executeTurn(
      makeGrantRequest({ companyId: "company-acme", turnId: "turn-sigkill-proof" }),
      {
        onTurnDirsProvisioned: (dirs) => {
          turnRoot = dirs.turnRoot;
        },
        onChunk: (chunk) => {
          if (cancelIssued) {
            chunksAfterCancel.push(chunk);
          }
          const match = /READY:(\d+):(\d+)/u.exec(chunk);
          if (match) {
            childPid = Number(match[1]);
            grandchildPid = Number(match[2]);
            resolveReady?.();
          }
        },
      },
    );

    await readyPromise;
    expect(childPid).toBeGreaterThan(0);
    expect(grandchildPid).toBeGreaterThan(0);
    expect(isPidAlive(childPid)).toBe(true);
    expect(isPidAlive(grandchildPid)).toBe(true);

    cancelIssued = true;
    const receipt = await runner.cancelTurn("turn-sigkill-proof", "operator_cancelled");
    const turnResult = await turnPromise;

    expect(receipt.status).toBe("acknowledged");
    expect(receipt.signalSequence).toEqual(["SIGTERM", "SIGKILL"]);
    expect(receipt.scratchCleaned).toBe(true);
    expect(isPidAlive(childPid)).toBe(false);
    expect(isPidAlive(grandchildPid)).toBe(false);
    expect(NodeFS.existsSync(turnRoot)).toBe(false);

    expect(turnResult.ok).toBe(false);
    if (!turnResult.ok) {
      expect(turnResult.code).toBe("cancelled");
      expect(turnResult.turnRootCleaned).toBe(true);
    }
    expect(chunksAfterCancel).toEqual([]);
  });

  it("atomically revokes an epoch across in-flight turns AND settled-publication windows without touching other companies", async () => {
    const root = makeTempRoot("atum-s3-epoch-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);
    const keyring = createInMemoryKeyring();
    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: { personalRoots: personal.personalRoots },
    });
    const now = FIXED_TEST_NOW_MS;
    for (const [companyId, secret] of [
      ["company-alpha", '{"OPENAI_API_KEY":"sk-alpha-epoch1-key"}'],
      ["company-beta", '{"OPENAI_API_KEY":"sk-beta-epoch1-key"}'],
    ] as const) {
      await store.storeVerifiedCompanySignIn({
        companyId,
        epoch: 1,
        provider: "codex",
        accountId: `${companyId}@example.com`,
        rawCredentialPayload: secret,
        signedInAtMs: now - 1_000,
        verifiedAtMs: now - 500,
        expiresAtMs: now + 3_600_000,
        nowMs: now,
      });
    }

    const longScript = `
      process.on("SIGTERM", () => {});
      process.stdout.write("STARTED:" + process.pid + "\\n");
      setInterval(() => { process.stdout.write("TICK\\n"); }, 50);
    `;
    const quickScript = `
      process.stdout.write("SETTLED_OUTPUT_CANDIDATE");
    `;

    const runner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      sigkillGraceMs: 120,
      sigkillConfirmMs: 1_500,
      nowMs: fixedClock,
      checkAuthority: (grant) => ({
        allowed: true,
        activeEpoch: runner.getActiveEpoch(grant.companyId),
      }),
      resolveCommand: ({ grant }) => ({
        command: process.execPath,
        args: ["-e", grant.turnId.includes("quick") ? quickScript : longScript],
      }),
    });
    runner.setActiveEpoch("company-alpha", 1);
    runner.setActiveEpoch("company-beta", 1);

    // Track 1: long-running SIGTERM-ignoring turn for company-alpha epoch 1.
    let alphaLongPid = 0;
    let alphaLongRoot = "";
    let resolveLongStarted: (() => void) | null = null;
    const longStarted = new Promise<void>((resolve) => {
      resolveLongStarted = resolve;
    });

    const alphaLongPromise = runner.executeTurn(
      makeGrantRequest({ companyId: "company-alpha", turnId: "turn-alpha-long" }),
      {
        onTurnDirsProvisioned: (dirs) => {
          alphaLongRoot = dirs.turnRoot;
        },
        onChunk: (chunk) => {
          const m = /STARTED:(\d+)/u.exec(chunk);
          if (m) {
            alphaLongPid = Number(m[1]);
            resolveLongStarted?.();
          }
        },
      },
    );

    // Track 2: quick turn for company-alpha epoch 1 that pauses in the settled-publication window!
    const enteredPubWindow = Promise.withResolvers<void>();
    const pubWindowGate = Promise.withResolvers<void>();

    const alphaSettledWindowPromise = runner.executeTurn(
      makeGrantRequest({ companyId: "company-alpha", turnId: "turn-alpha-quick-publish" }),
      {
        beforeFinalAccept: async () => {
          enteredPubWindow.resolve();
          await pubWindowGate.promise;
        },
      },
    );

    // Track 3: unaffected quick turn for company-beta epoch 1.
    const betaGate = Promise.withResolvers<void>();
    const betaPromise = runner.executeTurn(
      makeGrantRequest({ companyId: "company-beta", turnId: "turn-beta-quick-safe" }),
      {
        beforeFinalAccept: async () => {
          await betaGate.promise;
        },
      },
    );

    await Promise.all([longStarted, enteredPubWindow.promise]);
    expect(isPidAlive(alphaLongPid)).toBe(true);

    // Trigger atomic epoch revocation for company-alpha -> epoch 2!
    const revokePromise = runner.revokeEpoch("company-alpha", 2, "base_mac_cleared");
    pubWindowGate.resolve();
    betaGate.resolve();

    const [epochReceipt, alphaLongRes, alphaPubRes, betaRes] = await Promise.all([
      revokePromise,
      alphaLongPromise,
      alphaSettledWindowPromise,
      betaPromise,
    ]);

    expect(epochReceipt.previousEpoch).toBe(1);
    expect(epochReceipt.newEpoch).toBe(2);
    expect(epochReceipt.allAcknowledged).toBe(true);
    expect(epochReceipt.unresolvedCount).toBe(0);
    expect(epochReceipt.cancelledTurns.length).toBe(2);
    expect(runner.getActiveEpoch("company-alpha")).toBe(2);
    expect(runner.getActiveEpoch("company-beta")).toBe(1);

    // Long turn was SIGKILL-terminated and scratch cleaned.
    expect(isPidAlive(alphaLongPid)).toBe(false);
    expect(NodeFS.existsSync(alphaLongRoot)).toBe(false);
    expect(alphaLongRes.ok).toBe(false);
    if (!alphaLongRes.ok) {
      expect(alphaLongRes.code).toBe("epoch_revoked");
    }

    // Settled-publication-window turn emitted ZERO late/stale result!
    expect(alphaPubRes.ok).toBe(false);
    if (!alphaPubRes.ok) {
      expect(alphaPubRes.code).toBe("epoch_revoked");
      expect(alphaPubRes.stage).toBe("pre_accept");
      expect(alphaPubRes.turnRootCleaned).toBe(true);
    }

    // Company-beta turn remained completely unaffected and succeeded.
    expect(betaRes.ok).toBe(true);
    if (betaRes.ok) {
      expect(betaRes.outputText).toBe("SETTLED_OUTPUT_CANDIDATE");
    }

    // Old epoch-1 credential for company-alpha is revoked and removed from keychain.
    await expect(
      store.loadVerifiedCompanyCredential({
        companyId: "company-alpha",
        epoch: 1,
        provider: "codex",
        nowMs: now,
      }),
    ).rejects.toThrow(/revoked_signin/);

    // Subsequent epoch-1 grant for company-alpha is immediately rejected.
    const lateGrantRes = await runner.executeTurn(
      makeGrantRequest({ companyId: "company-alpha", epoch: 1, turnId: "turn-alpha-stale-late" }),
    );
    expect(lateGrantRes).toMatchObject({ ok: false, code: "stale_epoch" });
  });

  it("fails closed on authority partition at pre_dispatch, mid-stream chunk, and pre_accept with zero stale output", async () => {
    const root = makeTempRoot("atum-s3-auth-");
    const baseStateRoot = NodePath.join(root, "company-base-state");
    const personal = makeFakePersonalEnvironment(root);
    const keyring = createInMemoryKeyring();
    const store = new CompanyBaseCredentialStore({
      baseStateRoot,
      keyring: keyring.companyGuarded,
      personalIdentity: { personalRoots: personal.personalRoots },
    });
    const now = FIXED_TEST_NOW_MS;
    await store.storeVerifiedCompanySignIn({
      companyId: "company-acme",
      epoch: 1,
      provider: "codex",
      accountId: "cos@acme.example",
      rawCredentialPayload: '{"OPENAI_API_KEY":"sk-company-authority-test"}',
      signedInAtMs: now - 1_000,
      verifiedAtMs: now - 500,
      expiresAtMs: now + 3_600_000,
      nowMs: now,
    });

    // Case 1: Authority partition before dispatch -> child NEVER spawned.
    let spawnedCount = 0;
    const preDispatchRunner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      nowMs: fixedClock,
      checkAuthority: async () => {
        throw new Error("ECONNREFUSED broker unreachable");
      },
      resolveCommand: () => {
        spawnedCount += 1;
        return { command: process.execPath, args: ["-e", "process.stdout.write('NEVER')"] };
      },
    });
    preDispatchRunner.setActiveEpoch("company-acme", 1);

    const resPre = await preDispatchRunner.executeTurn(
      makeGrantRequest({ turnId: "turn-partition-pre" }),
    );
    expect(resPre).toMatchObject({
      ok: false,
      code: "authority_partition",
      stage: "pre_dispatch",
      turnRootCleaned: true,
    });
    expect(spawnedCount).toBe(0);

    // Case 2: Authority fails on 2nd chunk -> 1st chunk seen, 2nd chunk suppressed, child killed.
    let chunkChecks = 0;
    const midStreamScript = `
      process.stdout.write("CHUNK_1\\n");
      setTimeout(() => {
        process.stdout.write("CHUNK_2_FORBIDDEN\\n");
      }, 40);
      setTimeout(() => {
        process.stdout.write("CHUNK_3_FORBIDDEN\\n");
      }, 100);
    `;
    const midStreamRunner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      sigkillGraceMs: 120,
      nowMs: fixedClock,
      checkAuthority: (_grant, stage) => {
        if (stage === "chunk") {
          chunkChecks += 1;
          if (chunkChecks >= 2) {
            return {
              allowed: false,
              partition: true,
              reason: "online renewal partition mid-stream",
            };
          }
        }
        return { allowed: true, activeEpoch: 1 };
      },
      resolveCommand: () => ({ command: process.execPath, args: ["-e", midStreamScript] }),
    });
    midStreamRunner.setActiveEpoch("company-acme", 1);

    const deliveredChunks: Array<string> = [];
    let midStreamRoot = "";
    const resMid = await midStreamRunner.executeTurn(
      makeGrantRequest({ turnId: "turn-partition-mid" }),
      {
        onTurnDirsProvisioned: (dirs) => {
          midStreamRoot = dirs.turnRoot;
        },
        onChunk: (c) => deliveredChunks.push(c),
      },
    );
    expect(resMid.ok).toBe(false);
    if (!resMid.ok) {
      expect(resMid.code).toBe("authority_partition");
      expect(resMid.stage).toBe("chunk");
      expect(resMid.turnRootCleaned).toBe(true);
    }
    expect(deliveredChunks).toEqual(["CHUNK_1\n"]);
    expect(deliveredChunks.join("")).not.toContain("FORBIDDEN");
    expect(NodeFS.existsSync(midStreamRoot)).toBe(false);

    // Case 3: Authority fails (external epoch bump / partition) at pre_accept -> zero accepted output.
    const preAcceptRunner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      nowMs: fixedClock,
      checkAuthority: (_grant, stage) => {
        if (stage === "pre_accept") {
          return { allowed: true, activeEpoch: 3 };
        }
        return { allowed: true, activeEpoch: 1 };
      },
      resolveCommand: () => ({
        command: process.execPath,
        args: ["-e", "process.stdout.write('STALE_FINAL_RESULT')"],
      }),
    });
    preAcceptRunner.setActiveEpoch("company-acme", 1);

    const resPreAccept = await preAcceptRunner.executeTurn(
      makeGrantRequest({ turnId: "turn-partition-post" }),
    );
    expect(resPreAccept.ok).toBe(false);
    if (!resPreAccept.ok) {
      expect(resPreAccept.code).toBe("epoch_revoked");
      expect(resPreAccept.stage).toBe("pre_accept");
      expect(resPreAccept.turnRootCleaned).toBe(true);
    }
    // External epoch bump observed during pre_accept advances local fence immediately.
    expect(preAcceptRunner.getActiveEpoch("company-acme")).toBe(3);

    // Case 4: Authority partition (thrown error) at pre_accept -> fail closed, zero stale output.
    const preAcceptPartitionRunner = new CompanyBaseInferenceRunner({
      baseStateRoot,
      deviceId: "mac-base-01",
      processGeneration: 7,
      credentialStore: store,
      hostEnv: personal.hostEnvWithPersonalSecrets,
      personalRoots: personal.personalRoots,
      nowMs: fixedClock,
      checkAuthority: async (_grant, stage) => {
        if (stage === "pre_accept") {
          throw new Error("online renewal timed out");
        }
        return { allowed: true, activeEpoch: 1 };
      },
      resolveCommand: () => ({
        command: process.execPath,
        args: ["-e", "process.stdout.write('PARTITIONED_RESULT')"],
      }),
    });
    preAcceptPartitionRunner.setActiveEpoch("company-acme", 1);

    const resPreAcceptPartition = await preAcceptPartitionRunner.executeTurn(
      makeGrantRequest({ turnId: "turn-partition-post-error" }),
    );
    expect(resPreAcceptPartition).toMatchObject({
      ok: false,
      code: "authority_partition",
      stage: "pre_accept",
      turnRootCleaned: true,
    });
  });
});
