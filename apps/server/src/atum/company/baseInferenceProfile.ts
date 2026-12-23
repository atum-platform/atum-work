/**
 * Isolated Company Base Inference Profile, Credential Store, Bidirectional Reuse Verifier,
 * and Allowlist Subprocess Environment Sanitizer (REQ-TEAMSPACE-SIMPLE-BASE-01, S3 §3).
 *
 * Purely additive module: leaves Personal Work and existing 0646 Company Work paths untouched.
 */
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Cryptographic credential/account fingerprinting and key derivation.
import * as NodeCrypto from "node:crypto";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- POSIX 0o700/0o600 directory/file provisioning and symlink containment verification.
import * as NodeFS from "node:fs";
import * as NodeModule from "node:module";
import * as NodeOS from "node:os";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- Canonical path resolution and containment checks.
import * as NodePath from "node:path";

import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Schema from "effect/Schema";

import { canonicalizeCompanyPath } from "./companyMode.ts";

/** Dedicated OS keychain service exclusively for Company Base inference credentials. */
export const COMPANY_BASE_KEYCHAIN_SERVICE = "Atum Company Base Auth" as const;

/**
 * Personal OS keychain services that Company Base inference MUST NEVER read or write.
 * Mirrors upstream `CodexHomeLayout.ts` (`"Codex Auth"`) and Claude Code keychain namespaces.
 */
export const FORBIDDEN_PERSONAL_KEYCHAIN_SERVICES: ReadonlySet<string> = new Set([
  "Codex Auth",
  "Claude Code-credentials",
  "Claude Code",
  "com.anthropic.claudefordesktop",
  "com.openai.codex",
  "openai",
  "anthropic",
]);

/** Explicit file-only Codex config so Codex CLI never falls back to macOS Keychain or personal `~/.codex`. */
export const COMPANY_BASE_CODEX_FILE_ONLY_CONFIG = [
  "# Isolated Atum Company Base Codex configuration.",
  'cli_auth_credentials_store = "file"',
  "",
].join("\n");

/** Explicit locked-down Claude settings inside company `CLAUDE_CONFIG_DIR` disabling hooks, plugins, and MCPs. */
export const COMPANY_BASE_CLAUDE_LOCKED_SETTINGS = `${JSON.stringify(
  {
    disableAllHooks: true,
    enableAllProjectMcpServers: false,
    enabledMcpjsonServers: [],
    disabledMcpjsonServers: ["*"],
    autoUpdates: false,
    env: {},
    permissions: {
      allow: [],
      deny: ["*"],
      defaultMode: "plan",
    },
  },
  null,
  2,
)}\n`;

export const COMPANY_BASE_PROVIDERS = ["codex", "claude"] as const;
export type CompanyBaseInferenceProvider = (typeof COMPANY_BASE_PROVIDERS)[number];

export function isCompanyBaseInferenceProvider(
  value: unknown,
): value is CompanyBaseInferenceProvider {
  return value === "codex" || value === "claude";
}

export type BaseInferenceProfileErrorCode =
  | "invalid_identifier"
  | "invalid_epoch"
  | "path_overlap_with_personal"
  | "symlink_escape"
  | "invalid_permissions"
  | "forbidden_keychain_service"
  | "missing_signin"
  | "unverified_signin"
  | "revoked_signin"
  | "expired_signin"
  | "company_mismatch"
  | "epoch_mismatch"
  | "provider_mismatch"
  | "credential_digest_mismatch"
  | "personal_credential_reused_in_company_path"
  | "company_credential_reused_in_personal_path"
  | "company_path_overlap_in_personal_path"
  | "forbidden_env_key"
  | "invalid_env_path";

export class BaseInferenceProfileError extends Schema.TaggedError<BaseInferenceProfileError>()(
  "BaseInferenceProfileError",
  {
    code: Schema.String,
    reason: Schema.String,
    cause: Schema.optional(Schema.Defect()),
  },
) {
  override get message(): string {
    return `[${this.code}] ${this.reason}`;
  }
}

export const isBaseInferenceProfileError = Schema.is(BaseInferenceProfileError);

function currentEpochMs(): number {
  return Effect.runSync(Clock.currentTimeMillis);
}

function hostPlatform(): NodeJS.Platform {
  return Effect.runSync(HostProcess.Platform);
}

const SAFE_SEGMENT_ID_RE = /^[A-Za-z0-9._-]{1,128}$/u;
const SHA256_HEX_RE = /^[0-9a-f]{64}$/u;

export function assertValidCompanyBaseId(value: string, label: string): string {
  const trimmed = value.trim();
  if (
    trimmed.length === 0 ||
    trimmed === "." ||
    trimmed === ".." ||
    !SAFE_SEGMENT_ID_RE.test(trimmed)
  ) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: `Invalid ${label}: must match ${SAFE_SEGMENT_ID_RE.source} and never contain path separators.`,
    });
  }
  return trimmed;
}

export function assertValidCompanyBaseEpoch(epoch: number, label = "epoch"): number {
  if (!Number.isSafeInteger(epoch) || epoch < 1) {
    throw new BaseInferenceProfileError({
      code: "invalid_epoch",
      reason: `Invalid ${label}: expected a positive safe integer (>= 1).`,
    });
  }
  return epoch;
}

function sha256Hex(input: string): string {
  return NodeCrypto.createHash("sha256").update(input, "utf8").digest("hex");
}

function constantTimeHexEqual(left: string, right: string): boolean {
  if (left.length !== right.length) return false;
  const leftBuf = Buffer.from(left, "utf8");
  const rightBuf = Buffer.from(right, "utf8");
  return leftBuf.length === rightBuf.length && NodeCrypto.timingSafeEqual(leftBuf, rightBuf);
}

/** Deterministic account fingerprint scoped by provider and canonical account ID. */
export function computeCompanyBaseAccountFingerprint(
  provider: CompanyBaseInferenceProvider,
  accountId: string,
): string {
  const normalized = accountId.trim().toLowerCase();
  if (normalized.length === 0) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: "accountId must be a non-empty string.",
    });
  }
  return sha256Hex(`atum-company-base:acct:v1:${provider}\0${normalized}`);
}

/** Deterministic SHA-256 hex digest of raw credential material (trimmed UTF-8). */
export function computeCredentialPayloadDigest(rawCredentialPayload: string): string {
  const trimmed = rawCredentialPayload.trim();
  if (trimmed.length === 0) {
    throw new BaseInferenceProfileError({
      code: "credential_digest_mismatch",
      reason: "Credential payload must be non-empty.",
    });
  }
  return sha256Hex(`atum-company-base:cred:v1:${trimmed}`);
}

const SECRET_FIELD_KEYS: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "apiKey",
  "api_key",
  "access_token",
  "accessToken",
  "refresh_token",
  "refreshToken",
  "id_token",
  "idToken",
  "oauthToken",
  "oauth_token",
  "sessionKey",
  "session_key",
  "token",
]);

function collectSecretValuesFromJson(value: unknown, out: Set<string>, depth = 0): void {
  if (depth > 6 || value === null || typeof value !== "object") return;
  if (Array.isArray(value)) {
    for (const item of value) {
      collectSecretValuesFromJson(item, out, depth + 1);
    }
    return;
  }
  for (const [key, entry] of Object.entries(value as Record<string, unknown>)) {
    if (typeof entry === "string" && SECRET_FIELD_KEYS.has(key)) {
      const trimmed = entry.trim();
      if (trimmed.length >= 6) {
        out.add(trimmed);
      }
    } else if (entry !== null && typeof entry === "object") {
      collectSecretValuesFromJson(entry, out, depth + 1);
    }
  }
}

export function credentialSecretValues(raw: string): ReadonlySet<string> {
  const values = new Set([raw.trim()]);
  try {
    collectSecretValuesFromJson(JSON.parse(raw), values);
  } catch {
    // A bare API key is itself the secret.
  }
  return values;
}

export function extractCredentialSecretFingerprints(
  rawCredentialPayload: string,
): ReadonlySet<string> {
  const fingerprints = new Set<string>();
  const trimmed = rawCredentialPayload.trim();
  if (trimmed.length === 0) return fingerprints;
  fingerprints.add(computeCredentialPayloadDigest(trimmed));
  for (const value of credentialSecretValues(trimmed)) {
    fingerprints.add(sha256Hex(`atum-company-base:secret:v1:${value}`));
  }
  return fingerprints;
}

/** True when `candidate` equals `root` or lies strictly inside `root`. */
export function isPathEqualOrWithin(candidate: string, root: string): boolean {
  const canonicalCandidate = canonicalizeCompanyPath(candidate);
  const canonicalRoot = canonicalizeCompanyPath(root);
  const rel = NodePath.relative(canonicalRoot, canonicalCandidate);
  return rel === "" || (!rel.startsWith("..") && !NodePath.isAbsolute(rel));
}

/** True when two paths overlap in either direction (equal, parent, or child). */
export function doPathsOverlap(left: string, right: string): boolean {
  return isPathEqualOrWithin(left, right) || isPathEqualOrWithin(right, left);
}

/**
 * Rejects any symlink at or below `stopAtBoundary` up to `targetPath`.
 * Allows OS-level symlinks strictly ABOVE `stopAtBoundary` (e.g. macOS `/var -> /private/var`).
 */
export function assertNoSymlinkWithinBoundary(targetPath: string, boundaryRoot: string): void {
  if (NodeFS.lstatSync(boundaryRoot, { throwIfNoEntry: false })?.isSymbolicLink()) {
    throw new BaseInferenceProfileError({
      code: "symlink_escape",
      reason: "Company Base boundary must not be a symlink.",
    });
  }
  const canonicalBoundary = canonicalizeCompanyPath(boundaryRoot);
  const resolvedTarget = NodePath.resolve(targetPath);
  const relFromCanonical = NodePath.relative(canonicalBoundary, resolvedTarget);
  const resolvedBoundary = NodePath.resolve(boundaryRoot);
  const relFromResolved = NodePath.relative(resolvedBoundary, resolvedTarget);

  let base: string;
  let relative: string;
  if (!relFromCanonical.startsWith("..") && !NodePath.isAbsolute(relFromCanonical)) {
    base = canonicalBoundary;
    relative = relFromCanonical;
  } else if (!relFromResolved.startsWith("..") && !NodePath.isAbsolute(relFromResolved)) {
    base = resolvedBoundary;
    relative = relFromResolved;
  } else {
    throw new BaseInferenceProfileError({
      code: "symlink_escape",
      reason: `Path "${targetPath}" escapes boundary "${boundaryRoot}".`,
    });
  }

  const segments = relative.length === 0 ? [] : relative.split(NodePath.sep).filter(Boolean);
  let cursor = base;
  for (const segment of segments) {
    cursor = NodePath.join(cursor, segment);
    try {
      const stat = NodeFS.lstatSync(cursor);
      if (stat.isSymbolicLink()) {
        throw new BaseInferenceProfileError({
          code: "symlink_escape",
          reason: `Symlink forbidden inside isolated company base root: "${cursor}".`,
        });
      }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code !== "ENOENT") throw error;
      // Non-existent trailing segment: stop walking; remaining segments do not exist yet.
      break;
    }
  }

  // Final canonical containment verification against resolved realpath.
  const canonicalTarget = canonicalizeCompanyPath(resolvedTarget);
  if (!isPathEqualOrWithin(canonicalTarget, canonicalBoundary)) {
    throw new BaseInferenceProfileError({
      code: "symlink_escape",
      reason: `Canonical path "${canonicalTarget}" escapes isolated boundary "${canonicalBoundary}".`,
    });
  }
}

export interface PersonalRootsReference {
  readonly personalHomeDir?: string | undefined;
  readonly personalCodexHomeDir?: string | undefined;
  readonly personalClaudeConfigDir?: string | undefined;
  readonly personalWorkStateDir?: string | undefined;
  readonly additionalForbiddenRoots?: ReadonlyArray<string> | undefined;
}

export function resolvePersonalForbiddenRoots(reference: PersonalRootsReference = {}): {
  readonly personalHome: string;
  readonly forbiddenCredentialAndStateRoots: ReadonlyArray<string>;
} {
  const personalHome = canonicalizeCompanyPath(reference.personalHomeDir ?? NodeOS.homedir());
  const roots = new Set<string>([
    canonicalizeCompanyPath(
      reference.personalCodexHomeDir ?? NodePath.join(personalHome, ".codex"),
    ),
    canonicalizeCompanyPath(
      reference.personalClaudeConfigDir ?? NodePath.join(personalHome, ".claude"),
    ),
    canonicalizeCompanyPath(NodePath.join(personalHome, ".config", "codex")),
    canonicalizeCompanyPath(NodePath.join(personalHome, ".config", "claude")),
  ]);
  if (reference.personalWorkStateDir) {
    roots.add(canonicalizeCompanyPath(reference.personalWorkStateDir));
  }
  for (const extra of reference.additionalForbiddenRoots ?? []) {
    if (extra.trim().length > 0) {
      roots.add(canonicalizeCompanyPath(extra));
    }
  }
  return {
    personalHome,
    forbiddenCredentialAndStateRoots: [...roots],
  };
}

/**
 * Verifies that a company base path never equals or contains personal `$HOME` and never overlaps
 * personal `~/.codex`, `~/.claude`, or personal Work state in either direction.
 */
export function assertPathDisjointFromPersonalRoots(
  candidatePath: string,
  personalRoots: PersonalRootsReference = {},
): void {
  const canonicalCandidate = canonicalizeCompanyPath(candidatePath);
  const { personalHome, forbiddenCredentialAndStateRoots } =
    resolvePersonalForbiddenRoots(personalRoots);

  if (
    canonicalCandidate === personalHome ||
    isPathEqualOrWithin(personalHome, canonicalCandidate)
  ) {
    throw new BaseInferenceProfileError({
      code: "path_overlap_with_personal",
      reason: `Isolated company path "${canonicalCandidate}" must not equal or enclose personal HOME "${personalHome}".`,
    });
  }
  for (const forbidden of forbiddenCredentialAndStateRoots) {
    if (doPathsOverlap(canonicalCandidate, forbidden)) {
      throw new BaseInferenceProfileError({
        code: "path_overlap_with_personal",
        reason: `Isolated company path "${canonicalCandidate}" overlaps forbidden personal root "${forbidden}".`,
      });
    }
  }
}

export interface CompanyBaseDirectoryLayout {
  readonly companyId: string;
  readonly epoch: number;
  readonly baseStateRoot: string;
  readonly companyRoot: string;
  readonly homeDir: string;
  readonly codexHomeDir: string;
  readonly claudeConfigDir: string;
  readonly xdgConfigHome: string;
  readonly xdgStateHome: string;
  readonly xdgCacheHome: string;
  readonly tmpDir: string;
  readonly logsDir: string;
  readonly scratchRoot: string;
  readonly stateDir: string;
  readonly dbPath: string;
  readonly socketDir: string;
  readonly codexConfigPath: string;
  readonly claudeSettingsPath: string;
}

export function resolveCompanyBaseDirectoryLayout(input: {
  readonly baseStateRoot: string;
  readonly companyId: string;
  readonly epoch: number;
  readonly personalRoots?: PersonalRootsReference | undefined;
}): CompanyBaseDirectoryLayout {
  const companyId = assertValidCompanyBaseId(input.companyId, "companyId");
  const epoch = assertValidCompanyBaseEpoch(input.epoch, "epoch");
  if (!NodePath.isAbsolute(input.baseStateRoot)) {
    throw new BaseInferenceProfileError({
      code: "invalid_identifier",
      reason: "baseStateRoot must be an absolute path.",
    });
  }
  assertNoSymlinkWithinBoundary(input.baseStateRoot, input.baseStateRoot);
  const canonicalBaseStateRoot = canonicalizeCompanyPath(input.baseStateRoot);
  assertPathDisjointFromPersonalRoots(canonicalBaseStateRoot, input.personalRoots);

  const companyRoot = NodePath.join(
    canonicalBaseStateRoot,
    "company-base",
    encodeURIComponent(companyId),
    `epoch-${epoch}`,
  );
  assertPathDisjointFromPersonalRoots(companyRoot, input.personalRoots);

  const homeDir = NodePath.join(companyRoot, "home");
  const codexHomeDir = NodePath.join(companyRoot, "codex-home");
  const claudeConfigDir = NodePath.join(companyRoot, "claude-config");
  const xdgRoot = NodePath.join(companyRoot, "xdg");
  const xdgConfigHome = NodePath.join(xdgRoot, "config");
  const xdgStateHome = NodePath.join(xdgRoot, "state");
  const xdgCacheHome = NodePath.join(xdgRoot, "cache");
  const tmpDir = NodePath.join(companyRoot, "tmp");
  const logsDir = NodePath.join(companyRoot, "logs");
  const scratchRoot = NodePath.join(companyRoot, "scratch");
  const stateDir = NodePath.join(companyRoot, "state");
  const dbPath = NodePath.join(stateDir, "company-base.sqlite");
  const socketDir = NodePath.join(companyRoot, "run");

  return {
    companyId,
    epoch,
    baseStateRoot: canonicalBaseStateRoot,
    companyRoot,
    homeDir,
    codexHomeDir,
    claudeConfigDir,
    xdgConfigHome,
    xdgStateHome,
    xdgCacheHome,
    tmpDir,
    logsDir,
    scratchRoot,
    stateDir,
    dbPath,
    socketDir,
    codexConfigPath: NodePath.join(codexHomeDir, "config.toml"),
    claudeSettingsPath: NodePath.join(claudeConfigDir, "settings.json"),
  };
}

export function ensurePrivateDir0700(dirPath: string, boundaryRoot: string): void {
  assertNoSymlinkWithinBoundary(dirPath, boundaryRoot);
  NodeFS.mkdirSync(dirPath, { recursive: true, mode: 0o700 });
  if (hostPlatform() !== "win32") {
    NodeFS.chmodSync(dirPath, 0o700);
  }
  assertNoSymlinkWithinBoundary(dirPath, boundaryRoot);
}

export function writePrivateFile0600(
  filePath: string,
  content: string,
  boundaryRoot: string,
): void {
  assertNoSymlinkWithinBoundary(filePath, boundaryRoot);
  const parent = NodePath.dirname(filePath);
  ensurePrivateDir0700(parent, boundaryRoot);
  // Replace atomically so a crash cannot truncate the epoch fence or overwrite a hard link.
  const temp = NodePath.join(parent, `.${NodeCrypto.randomUUID()}.tmp`);
  NodeFS.writeFileSync(temp, content, { encoding: "utf8", mode: 0o600, flag: "wx", flush: true });
  try {
    NodeFS.renameSync(temp, filePath);
  } finally {
    NodeFS.rmSync(temp, { force: true });
  }
}

export function assertDirectoryMode0700(dirPath: string): void {
  if (hostPlatform() === "win32") return;
  const stat = NodeFS.lstatSync(dirPath);
  if (stat.isSymbolicLink() || !stat.isDirectory()) {
    throw new BaseInferenceProfileError({
      code: "invalid_permissions",
      reason: `Expected regular directory at "${dirPath}".`,
    });
  }
  const mode = stat.mode & 0o777;
  if (mode !== 0o700) {
    throw new BaseInferenceProfileError({
      code: "invalid_permissions",
      reason: `Directory "${dirPath}" has mode 0o${mode.toString(8)}, expected 0o700.`,
    });
  }
}

/**
 * Provisions a `0o700` company-scoped directory tree per `(companyId, epoch)` with explicit
 * file-only Codex config (`cli_auth_credentials_store = "file"`) and locked Claude settings.
 */
export function provisionCompanyBaseLayout(input: {
  readonly baseStateRoot: string;
  readonly companyId: string;
  readonly epoch: number;
  readonly personalRoots?: PersonalRootsReference | undefined;
}): CompanyBaseDirectoryLayout {
  const layout = resolveCompanyBaseDirectoryLayout(input);
  NodeFS.mkdirSync(layout.baseStateRoot, { recursive: true, mode: 0o700 });
  if (hostPlatform() !== "win32") {
    NodeFS.chmodSync(layout.baseStateRoot, 0o700);
  }

  const dirs = [
    NodePath.join(layout.baseStateRoot, "company-base"),
    NodePath.join(layout.baseStateRoot, "company-base", encodeURIComponent(layout.companyId)),
    layout.companyRoot,
    layout.homeDir,
    layout.codexHomeDir,
    layout.claudeConfigDir,
    NodePath.join(layout.companyRoot, "xdg"),
    layout.xdgConfigHome,
    layout.xdgStateHome,
    layout.xdgCacheHome,
    layout.tmpDir,
    layout.logsDir,
    layout.scratchRoot,
    layout.stateDir,
    layout.socketDir,
  ];

  for (const dir of dirs) {
    ensurePrivateDir0700(dir, layout.baseStateRoot);
  }

  writePrivateFile0600(
    layout.codexConfigPath,
    COMPANY_BASE_CODEX_FILE_ONLY_CONFIG,
    layout.companyRoot,
  );
  writePrivateFile0600(
    layout.claudeSettingsPath,
    COMPANY_BASE_CLAUDE_LOCKED_SETTINGS,
    layout.companyRoot,
  );

  return layout;
}

/**
 * Dedicated company keychain account key derived from `(companyId, provider, canonicalHomePath)`.
 * Deliberately distinct from Codex's `cli|<hash>` and Claude's personal keychain formats.
 */
export function companyBaseKeychainAccount(input: {
  readonly companyId: string;
  readonly provider: CompanyBaseInferenceProvider;
  readonly canonicalHomePath: string;
}): string {
  const companyId = assertValidCompanyBaseId(input.companyId, "companyId");
  const canonicalHome = canonicalizeCompanyPath(input.canonicalHomePath);
  const digest = sha256Hex(
    `company-base-keychain:v1:${companyId}\0${input.provider}\0${canonicalHome}`,
  );
  return `company-base|v1|${input.provider}|${digest.slice(0, 32)}`;
}

export interface CompanyBaseKeyringAdapter {
  readonly getPassword: (service: string, account: string) => Promise<string | undefined>;
  readonly setPassword: (service: string, account: string, secret: string) => Promise<void>;
  readonly deletePassword: (service: string, account: string) => Promise<boolean>;
}

function assertAllowedCompanyKeychainService(service: string): void {
  if (
    service !== COMPANY_BASE_KEYCHAIN_SERVICE ||
    FORBIDDEN_PERSONAL_KEYCHAIN_SERVICES.has(service)
  ) {
    throw new BaseInferenceProfileError({
      code: "forbidden_keychain_service",
      reason: `Company Base credential store refused keychain service "${service}"; only "${COMPANY_BASE_KEYCHAIN_SERVICE}" is permitted.`,
    });
  }
}

/**
 * Wraps any keyring adapter with a hard guard so Company Base code can NEVER read, write,
 * or delete `"Codex Auth"` or any personal Claude keychain entry.
 */
export function createGuardedCompanyBaseKeyring(
  inner: CompanyBaseKeyringAdapter,
): CompanyBaseKeyringAdapter {
  return {
    getPassword: async (service, account) => {
      assertAllowedCompanyKeychainService(service);
      return inner.getPassword(service, account);
    },
    setPassword: async (service, account, secret) => {
      assertAllowedCompanyKeychainService(service);
      await inner.setPassword(service, account, secret);
    },
    deletePassword: async (service, account) => {
      assertAllowedCompanyKeychainService(service);
      return inner.deletePassword(service, account);
    },
  };
}

interface NativeKeyringModule {
  readonly AsyncEntry: new (
    service: string,
    account: string,
  ) => {
    getPassword(): Promise<string | null>;
    setPassword(secret: string): Promise<void>;
    deletePassword(): Promise<boolean>;
  };
}

const requireExternal = NodeModule.createRequire(import.meta.url);

/** Production OS keyring adapter locked strictly to `COMPANY_BASE_KEYCHAIN_SERVICE`. */
export function createNativeCompanyBaseKeyring(): CompanyBaseKeyringAdapter {
  return createGuardedCompanyBaseKeyring({
    getPassword: async (service, account) => {
      const mod = requireExternal("@napi-rs/keyring") as NativeKeyringModule;
      const secret = await new mod.AsyncEntry(service, account).getPassword();
      return secret && secret.trim().length > 0 ? secret : undefined;
    },
    setPassword: async (service, account, secret) => {
      const mod = requireExternal("@napi-rs/keyring") as NativeKeyringModule;
      await new mod.AsyncEntry(service, account).setPassword(secret);
    },
    deletePassword: async (service, account) => {
      const mod = requireExternal("@napi-rs/keyring") as NativeKeyringModule;
      return new mod.AsyncEntry(service, account).deletePassword();
    },
  });
}

/** Deterministic in-memory keyring for tests and isolated verification harnesses. */
export function createInMemoryKeyring(
  initialEntries?: ReadonlyArray<{
    readonly service: string;
    readonly account: string;
    readonly secret: string;
  }>,
): {
  readonly raw: CompanyBaseKeyringAdapter;
  readonly companyGuarded: CompanyBaseKeyringAdapter;
  readonly accessLog: Array<{
    readonly op: "get" | "set" | "delete";
    readonly service: string;
    readonly account: string;
  }>;
  readonly snapshot: () => ReadonlyArray<{
    readonly service: string;
    readonly account: string;
    readonly secret: string;
  }>;
} {
  const entries = new Map<string, { service: string; account: string; secret: string }>();
  for (const item of initialEntries ?? []) {
    entries.set(`${item.service}\0${item.account}`, { ...item });
  }
  const accessLog: Array<{
    readonly op: "get" | "set" | "delete";
    readonly service: string;
    readonly account: string;
  }> = [];

  const raw: CompanyBaseKeyringAdapter = {
    getPassword: async (service, account) => {
      accessLog.push({ op: "get", service, account });
      return entries.get(`${service}\0${account}`)?.secret;
    },
    setPassword: async (service, account, secret) => {
      accessLog.push({ op: "set", service, account });
      entries.set(`${service}\0${account}`, { service, account, secret });
    },
    deletePassword: async (service, account) => {
      accessLog.push({ op: "delete", service, account });
      return entries.delete(`${service}\0${account}`);
    },
  };

  return {
    raw,
    companyGuarded: createGuardedCompanyBaseKeyring(raw),
    accessLog,
    snapshot: () => [...entries.values()],
  };
}

export interface CompanyBaseSignInRecord {
  readonly companyId: string;
  readonly epoch: number;
  readonly provider: CompanyBaseInferenceProvider;
  readonly accountId: string;
  readonly accountFingerprint: string;
  readonly credentialDigest: string;
  readonly secretFingerprints?: ReadonlyArray<string> | undefined;
  readonly signedInAtMs: number;
  readonly verifiedAtMs: number;
  readonly expiresAtMs: number;
  readonly revokedAtMs?: number | undefined;
}

export interface PersonalIdentityRegistry {
  readonly accountIds?: ReadonlyArray<string> | undefined;
  readonly accountFingerprints?: ReadonlyArray<string> | undefined;
  readonly credentialDigests?: ReadonlyArray<string> | undefined;
  readonly secretFingerprints?: ReadonlyArray<string> | undefined;
  readonly personalRoots?: PersonalRootsReference | undefined;
}

export type SignInVerificationResult =
  | {
      readonly ok: true;
      readonly record: CompanyBaseSignInRecord;
    }
  | {
      readonly ok: false;
      readonly code: BaseInferenceProfileErrorCode;
      readonly reason: string;
    };

function readPersonalDiskSecretFingerprints(
  personalRoots: PersonalRootsReference | undefined,
): ReadonlySet<string> {
  const result = new Set<string>();
  const { personalHome, forbiddenCredentialAndStateRoots } =
    resolvePersonalForbiddenRoots(personalRoots);
  const candidateFiles = new Set<string>([
    NodePath.join(personalHome, ".codex", "auth.json"),
    NodePath.join(personalHome, ".claude", ".credentials.json"),
    NodePath.join(personalHome, ".claude", "credentials.json"),
  ]);
  for (const root of forbiddenCredentialAndStateRoots) {
    candidateFiles.add(NodePath.join(root, "auth.json"));
    candidateFiles.add(NodePath.join(root, ".credentials.json"));
  }
  for (const filePath of candidateFiles) {
    try {
      const raw = NodeFS.readFileSync(filePath, "utf8");
      for (const fp of extractCredentialSecretFingerprints(raw)) {
        result.add(fp);
      }
    } catch {
      // Missing or unreadable personal auth file is normal.
    }
  }
  return result;
}

/**
 * Direction 1 verifier: validates an explicit verified company sign-in record for company base
 * inference and rejects expired, revoked, unverified, mismatched-epoch, or personal credentials.
 */
export function verifyCompanyBaseSignIn(input: {
  readonly signIn: CompanyBaseSignInRecord | null | undefined;
  readonly expectedCompanyId: string;
  readonly expectedEpoch: number;
  readonly expectedProvider: CompanyBaseInferenceProvider;
  readonly nowMs: number;
  readonly rawCredentialPayload?: string | undefined;
  readonly personalIdentity?: PersonalIdentityRegistry | undefined;
}): SignInVerificationResult {
  const { signIn } = input;
  if (!signIn) {
    return {
      ok: false,
      code: "missing_signin",
      reason: "No verified company sign-in record is present for this company and provider.",
    };
  }
  if (!isCompanyBaseInferenceProvider(signIn.provider)) {
    return {
      ok: false,
      code: "provider_mismatch",
      reason: `Unsupported company base provider "${String(signIn.provider)}".`,
    };
  }
  if (signIn.companyId !== input.expectedCompanyId) {
    return {
      ok: false,
      code: "company_mismatch",
      reason: `Sign-in companyId "${signIn.companyId}" does not match expected "${input.expectedCompanyId}".`,
    };
  }
  if (signIn.epoch !== input.expectedEpoch) {
    return {
      ok: false,
      code: "epoch_mismatch",
      reason: `Sign-in epoch ${signIn.epoch} does not match active epoch ${input.expectedEpoch}.`,
    };
  }
  if (signIn.provider !== input.expectedProvider) {
    return {
      ok: false,
      code: "provider_mismatch",
      reason: `Sign-in provider "${signIn.provider}" does not match requested "${input.expectedProvider}".`,
    };
  }
  if (signIn.revokedAtMs !== undefined) {
    return {
      ok: false,
      code: "revoked_signin",
      reason: `Company sign-in was revoked at ${signIn.revokedAtMs}.`,
    };
  }
  if (
    !Number.isFinite(signIn.signedInAtMs) ||
    !Number.isFinite(signIn.verifiedAtMs) ||
    !Number.isFinite(signIn.expiresAtMs) ||
    signIn.verifiedAtMs <= 0 ||
    signIn.verifiedAtMs < signIn.signedInAtMs
  ) {
    return {
      ok: false,
      code: "unverified_signin",
      reason: "Company sign-in record is unverified or has invalid timestamps.",
    };
  }
  if (signIn.expiresAtMs <= signIn.signedInAtMs || input.nowMs >= signIn.expiresAtMs) {
    return {
      ok: false,
      code: "expired_signin",
      reason: `Company sign-in expired at ${signIn.expiresAtMs} (now=${input.nowMs}).`,
    };
  }
  if (
    !SHA256_HEX_RE.test(signIn.accountFingerprint) ||
    !SHA256_HEX_RE.test(signIn.credentialDigest)
  ) {
    return {
      ok: false,
      code: "unverified_signin",
      reason: "Company sign-in record has malformed accountFingerprint or credentialDigest.",
    };
  }
  const expectedFingerprint = computeCompanyBaseAccountFingerprint(
    signIn.provider,
    signIn.accountId,
  );
  if (!constantTimeHexEqual(signIn.accountFingerprint, expectedFingerprint)) {
    return {
      ok: false,
      code: "unverified_signin",
      reason: "Company sign-in accountFingerprint does not match (provider, accountId).",
    };
  }

  const candidateSecretFingerprints = new Set<string>([
    signIn.credentialDigest,
    ...(signIn.secretFingerprints ?? []),
  ]);
  if (input.rawCredentialPayload !== undefined) {
    const actualDigest = computeCredentialPayloadDigest(input.rawCredentialPayload);
    if (!constantTimeHexEqual(actualDigest, signIn.credentialDigest)) {
      return {
        ok: false,
        code: "credential_digest_mismatch",
        reason: "Materialized company credential payload does not match verified sign-in digest.",
      };
    }
    for (const fp of extractCredentialSecretFingerprints(input.rawCredentialPayload)) {
      candidateSecretFingerprints.add(fp);
    }
  }

  // Reject personal account or credential reuse in company path.
  const personal = input.personalIdentity;
  if (personal !== undefined) {
    const normalizedCompanyAccountId = signIn.accountId.trim().toLowerCase();
    for (const personalAccountId of personal.accountIds ?? []) {
      const normalizedPersonal = personalAccountId.trim().toLowerCase();
      if (normalizedPersonal.length > 0 && normalizedPersonal === normalizedCompanyAccountId) {
        return {
          ok: false,
          code: "personal_credential_reused_in_company_path",
          reason: `Personal account "${personalAccountId}" cannot be reused for company base inference.`,
        };
      }
      if (normalizedPersonal.length > 0) {
        const personalFp = computeCompanyBaseAccountFingerprint(
          signIn.provider,
          normalizedPersonal,
        );
        if (constantTimeHexEqual(personalFp, signIn.accountFingerprint)) {
          return {
            ok: false,
            code: "personal_credential_reused_in_company_path",
            reason: "Personal account fingerprint matches company base sign-in.",
          };
        }
      }
    }
    for (const personalFp of personal.accountFingerprints ?? []) {
      if (constantTimeHexEqual(personalFp.toLowerCase(), signIn.accountFingerprint)) {
        return {
          ok: false,
          code: "personal_credential_reused_in_company_path",
          reason: "Personal account fingerprint cannot be reused in company base inference.",
        };
      }
    }
    const personalSecretSet = new Set<string>([
      ...(personal.credentialDigests ?? []).map((d) => d.toLowerCase()),
      ...(personal.secretFingerprints ?? []).map((d) => d.toLowerCase()),
      ...readPersonalDiskSecretFingerprints(personal.personalRoots),
    ]);
    for (const candidateFp of candidateSecretFingerprints) {
      if (personalSecretSet.has(candidateFp.toLowerCase())) {
        return {
          ok: false,
          code: "personal_credential_reused_in_company_path",
          reason: "Personal credential material cannot be reused in company base inference.",
        };
      }
    }
  }

  return { ok: true, record: signIn };
}

export type PersonalPathVerificationResult =
  | { readonly ok: true }
  | {
      readonly ok: false;
      readonly code: BaseInferenceProfileErrorCode;
      readonly reason: string;
    };

/**
 * Direction 2 verifier: ensures a credential or auth path used by Personal Work NEVER matches
 * any company base sign-in record or points inside the isolated company base state root.
 */
export function verifyPersonalCredentialNotCompanyScoped(input: {
  readonly provider: CompanyBaseInferenceProvider;
  readonly accountId?: string | undefined;
  readonly accountFingerprint?: string | undefined;
  readonly credentialDigest?: string | undefined;
  readonly rawCredentialPayload?: string | undefined;
  readonly credentialPath?: string | undefined;
  readonly companySignIns: ReadonlyArray<CompanyBaseSignInRecord>;
  readonly companyBaseStateRoot?: string | undefined;
}): PersonalPathVerificationResult {
  if (input.credentialPath !== undefined && input.companyBaseStateRoot !== undefined) {
    const canonicalCredPath = canonicalizeCompanyPath(input.credentialPath);
    const canonicalCompanyBaseRoot = canonicalizeCompanyPath(input.companyBaseStateRoot);
    if (isPathEqualOrWithin(canonicalCredPath, canonicalCompanyBaseRoot)) {
      return {
        ok: false,
        code: "company_path_overlap_in_personal_path",
        reason: `Personal credential path "${canonicalCredPath}" overlaps isolated company base root "${canonicalCompanyBaseRoot}".`,
      };
    }
  }

  const candidateAccountId = input.accountId?.trim().toLowerCase();
  const candidateAccountFps = new Set<string>();
  if (input.accountFingerprint) {
    candidateAccountFps.add(input.accountFingerprint.toLowerCase());
  }
  if (candidateAccountId && candidateAccountId.length > 0) {
    candidateAccountFps.add(
      computeCompanyBaseAccountFingerprint(input.provider, candidateAccountId),
    );
  }

  const candidateSecretFps = new Set<string>();
  if (input.credentialDigest) {
    candidateSecretFps.add(input.credentialDigest.toLowerCase());
  }
  if (input.rawCredentialPayload !== undefined && input.rawCredentialPayload.trim().length > 0) {
    for (const fp of extractCredentialSecretFingerprints(input.rawCredentialPayload)) {
      candidateSecretFps.add(fp);
    }
  }

  for (const companyRecord of input.companySignIns) {
    if (
      candidateAccountId &&
      companyRecord.accountId.trim().toLowerCase() === candidateAccountId &&
      companyRecord.provider === input.provider
    ) {
      return {
        ok: false,
        code: "company_credential_reused_in_personal_path",
        reason: `Company account "${companyRecord.accountId}" (company ${companyRecord.companyId}) cannot be reused in Personal Work.`,
      };
    }
    for (const fp of candidateAccountFps) {
      if (constantTimeHexEqual(fp, companyRecord.accountFingerprint)) {
        return {
          ok: false,
          code: "company_credential_reused_in_personal_path",
          reason: `Company account fingerprint for company "${companyRecord.companyId}" cannot be reused in Personal Work.`,
        };
      }
    }
    const companySecrets = new Set<string>([
      companyRecord.credentialDigest.toLowerCase(),
      ...(companyRecord.secretFingerprints ?? []).map((s) => s.toLowerCase()),
    ]);
    for (const secretFp of candidateSecretFps) {
      if (companySecrets.has(secretFp)) {
        return {
          ok: false,
          code: "company_credential_reused_in_personal_path",
          reason: `Company credential material for company "${companyRecord.companyId}" cannot be reused in Personal Work.`,
        };
      }
    }
  }

  return { ok: true };
}

/**
 * Dedicated Company Base Credential Store managing per-company epoch-scoped sign-ins,
 * isolated keychain entries (`"Atum Company Base Auth"`), and bidirectional reuse checks.
 */
export class CompanyBaseCredentialStore {
  private readonly keyring: CompanyBaseKeyringAdapter;
  private readonly baseStateRoot: string;
  private readonly personalIdentity: PersonalIdentityRegistry;
  private readonly epochFloors = new Map<string, number>();
  private readonly signIns = new Map<string, CompanyBaseSignInRecord>();

  constructor(options: {
    readonly baseStateRoot: string;
    readonly keyring?: CompanyBaseKeyringAdapter | undefined;
    readonly personalIdentity?: PersonalIdentityRegistry | undefined;
  }) {
    assertNoSymlinkWithinBoundary(options.baseStateRoot, options.baseStateRoot);
    this.baseStateRoot = canonicalizeCompanyPath(options.baseStateRoot);
    this.keyring = createGuardedCompanyBaseKeyring(
      options.keyring ?? createNativeCompanyBaseKeyring(),
    );
    this.personalIdentity = options.personalIdentity ?? {};
    assertPathDisjointFromPersonalRoots(this.baseStateRoot, this.personalIdentity.personalRoots);
  }

  private signInKey(companyId: string, provider: CompanyBaseInferenceProvider): string {
    return `${companyId}\0${provider}`;
  }

  async storeVerifiedCompanySignIn(input: {
    readonly companyId: string;
    readonly epoch: number;
    readonly provider: CompanyBaseInferenceProvider;
    readonly accountId: string;
    readonly rawCredentialPayload: string;
    readonly signedInAtMs: number;
    readonly verifiedAtMs: number;
    readonly expiresAtMs: number;
    readonly nowMs?: number | undefined;
  }): Promise<{
    readonly record: CompanyBaseSignInRecord;
    readonly layout: CompanyBaseDirectoryLayout;
    readonly keychainAccount: string;
  }> {
    const layout = provisionCompanyBaseLayout({
      baseStateRoot: this.baseStateRoot,
      companyId: input.companyId,
      epoch: input.epoch,
      personalRoots: this.personalIdentity.personalRoots,
    });
    const accountFingerprint = computeCompanyBaseAccountFingerprint(
      input.provider,
      input.accountId,
    );
    const credentialDigest = computeCredentialPayloadDigest(input.rawCredentialPayload);
    const secretFingerprints = [...extractCredentialSecretFingerprints(input.rawCredentialPayload)];

    const candidate: CompanyBaseSignInRecord = {
      companyId: layout.companyId,
      epoch: layout.epoch,
      provider: input.provider,
      accountId: input.accountId.trim(),
      accountFingerprint,
      credentialDigest,
      secretFingerprints,
      signedInAtMs: input.signedInAtMs,
      verifiedAtMs: input.verifiedAtMs,
      expiresAtMs: input.expiresAtMs,
    };

    const verdict = verifyCompanyBaseSignIn({
      signIn: candidate,
      expectedCompanyId: layout.companyId,
      expectedEpoch: layout.epoch,
      expectedProvider: input.provider,
      nowMs: input.nowMs ?? currentEpochMs(),
      rawCredentialPayload: input.rawCredentialPayload,
      personalIdentity: this.personalIdentity,
    });
    if (!verdict.ok) {
      throw new BaseInferenceProfileError({
        code: verdict.code,
        reason: verdict.reason,
      });
    }

    const canonicalHomePath =
      input.provider === "codex" ? layout.codexHomeDir : layout.claudeConfigDir;
    const keychainAccount = companyBaseKeychainAccount({
      companyId: layout.companyId,
      provider: input.provider,
      canonicalHomePath,
    });

    await this.keyring.setPassword(
      COMPANY_BASE_KEYCHAIN_SERVICE,
      keychainAccount,
      input.rawCredentialPayload,
    );
    if (input.epoch < (this.epochFloors.get(input.companyId) ?? 0)) {
      await this.keyring.deletePassword(COMPANY_BASE_KEYCHAIN_SERVICE, keychainAccount);
      throw new BaseInferenceProfileError({
        code: "epoch_mismatch",
        reason: "Sign-in revoked while writing to keyring.",
      });
    }
    this.signIns.set(this.signInKey(layout.companyId, input.provider), candidate);

    return { record: candidate, layout, keychainAccount };
  }

  getSignInRecord(
    companyId: string,
    provider: CompanyBaseInferenceProvider,
  ): CompanyBaseSignInRecord | undefined {
    return this.signIns.get(this.signInKey(companyId, provider));
  }

  listCompanySignIns(): ReadonlyArray<CompanyBaseSignInRecord> {
    return [...this.signIns.values()];
  }

  /**
   * Verifies active company sign-in and loads the raw company credential exclusively from
   * `COMPANY_BASE_KEYCHAIN_SERVICE`, rejecting expired, revoked, unverified, or personal reuse.
   */
  async loadVerifiedCompanyCredential(input: {
    readonly companyId: string;
    readonly epoch: number;
    readonly provider: CompanyBaseInferenceProvider;
    readonly nowMs?: number | undefined;
  }): Promise<{
    readonly record: CompanyBaseSignInRecord;
    readonly layout: CompanyBaseDirectoryLayout;
    readonly rawCredentialPayload: string;
  }> {
    const layout = resolveCompanyBaseDirectoryLayout({
      baseStateRoot: this.baseStateRoot,
      companyId: input.companyId,
      epoch: input.epoch,
      personalRoots: this.personalIdentity.personalRoots,
    });
    const record = this.getSignInRecord(layout.companyId, input.provider);
    const nowMs = input.nowMs ?? currentEpochMs();
    const preCheck = verifyCompanyBaseSignIn({
      signIn: record,
      expectedCompanyId: layout.companyId,
      expectedEpoch: layout.epoch,
      expectedProvider: input.provider,
      nowMs,
      personalIdentity: this.personalIdentity,
    });
    if (!preCheck.ok) {
      throw new BaseInferenceProfileError({
        code: preCheck.code,
        reason: preCheck.reason,
      });
    }

    const canonicalHomePath =
      input.provider === "codex" ? layout.codexHomeDir : layout.claudeConfigDir;
    const keychainAccount = companyBaseKeychainAccount({
      companyId: layout.companyId,
      provider: input.provider,
      canonicalHomePath,
    });

    const rawCredentialPayload = await this.keyring.getPassword(
      COMPANY_BASE_KEYCHAIN_SERVICE,
      keychainAccount,
    );
    if (rawCredentialPayload === undefined || rawCredentialPayload.trim().length === 0) {
      throw new BaseInferenceProfileError({
        code: "missing_signin",
        reason: `Company keychain entry missing in "${COMPANY_BASE_KEYCHAIN_SERVICE}" for (${layout.companyId}, ${input.provider}, epoch ${layout.epoch}).`,
      });
    }

    const postCheck = verifyCompanyBaseSignIn({
      signIn: this.getSignInRecord(layout.companyId, input.provider),
      expectedCompanyId: layout.companyId,
      expectedEpoch: layout.epoch,
      expectedProvider: input.provider,
      nowMs,
      rawCredentialPayload,
      personalIdentity: this.personalIdentity,
    });
    if (!postCheck.ok) {
      throw new BaseInferenceProfileError({
        code: postCheck.code,
        reason: postCheck.reason,
      });
    }

    return {
      record: postCheck.record,
      layout,
      rawCredentialPayload,
    };
  }

  /**
   * Direction 2 convenience check: verifies a personal credential/path does not reuse any
   * company credential registered in this store or point inside `baseStateRoot`.
   */
  verifyPersonalCredentialIsolation(input: {
    readonly provider: CompanyBaseInferenceProvider;
    readonly accountId?: string | undefined;
    readonly accountFingerprint?: string | undefined;
    readonly credentialDigest?: string | undefined;
    readonly rawCredentialPayload?: string | undefined;
    readonly credentialPath?: string | undefined;
  }): PersonalPathVerificationResult {
    return verifyPersonalCredentialNotCompanyScoped({
      ...input,
      companySignIns: this.listCompanySignIns(),
      companyBaseStateRoot: this.baseStateRoot,
    });
  }

  /** Revokes and purges stored company credentials for all epochs strictly below `newEpoch`. */
  async revokeCompanyEpochsBelow(
    companyId: string,
    newEpoch: number,
    revokedAtMs: number = currentEpochMs(),
    persistedEpoch?: number,
    persistedProvider?: CompanyBaseInferenceProvider | null,
  ): Promise<number> {
    const safeCompanyId = assertValidCompanyBaseId(companyId, "companyId");
    const safeNewEpoch = assertValidCompanyBaseEpoch(newEpoch, "newEpoch");
    this.epochFloors.set(
      safeCompanyId,
      Math.max(safeNewEpoch, this.epochFloors.get(safeCompanyId) ?? 0),
    );
    const deletions: Promise<boolean>[] = [];
    let revokedCount = 0;

    for (const provider of COMPANY_BASE_PROVIDERS) {
      const key = this.signInKey(safeCompanyId, provider);
      const existing = this.signIns.get(key);
      const epoch =
        existing?.epoch ?? (provider === persistedProvider ? persistedEpoch : undefined);
      if (!epoch || epoch >= safeNewEpoch) continue;

      if (existing) this.signIns.set(key, { ...existing, revokedAtMs });
      const layout = resolveCompanyBaseDirectoryLayout({
        baseStateRoot: this.baseStateRoot,
        companyId: safeCompanyId,
        epoch,
        personalRoots: this.personalIdentity.personalRoots,
      });
      const canonicalHomePath = provider === "codex" ? layout.codexHomeDir : layout.claudeConfigDir;
      const keychainAccount = companyBaseKeychainAccount({
        companyId: safeCompanyId,
        provider,
        canonicalHomePath,
      });
      deletions.push(this.keyring.deletePassword(COMPANY_BASE_KEYCHAIN_SERVICE, keychainAccount));
      revokedCount += 1;
    }

    await Promise.all(deletions);
    return revokedCount;
  }
}

const SAFE_POSIX_HOST_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  "PATH",
  "LANG",
  "LC_ALL",
  "LC_CTYPE",
  "TZ",
  "TERM",
]);

const SAFE_WIN32_HOST_ENV_ALLOWLIST: ReadonlySet<string> = new Set([
  ...SAFE_POSIX_HOST_ENV_ALLOWLIST,
  "SYSTEMROOT",
  "COMSPEC",
  "WINDIR",
]);

/** Environment variables explicitly managed and stamped by the sanitizer; callers cannot override them. */
const ISOLATED_OWNED_ENV_KEYS: ReadonlySet<string> = new Set([
  "HOME",
  "USERPROFILE",
  "TMPDIR",
  "TMP",
  "TEMP",
  "XDG_CONFIG_HOME",
  "XDG_STATE_HOME",
  "XDG_CACHE_HOME",
  "XDG_RUNTIME_DIR",
  "CODEX_HOME",
  "CLAUDE_CONFIG_DIR",
  "ATUM_COMPANY_BASE_ISOLATED",
  "ATUM_COMPANY_BASE_COMPANY_ID",
  "ATUM_COMPANY_BASE_EPOCH",
  "ATUM_COMPANY_BASE_TURN_ID",
]);

const FORBIDDEN_ENV_EXACT_KEYS: ReadonlySet<string> = new Set([
  "OPENAI_API_KEY",
  "ANTHROPIC_API_KEY",
  "CLAUDE_CODE_OAUTH_TOKEN",
  "CLAUDECODE",
  "GITHUB_TOKEN",
  "GH_TOKEN",
  "GITLAB_TOKEN",
  "NPM_TOKEN",
  "NODE_AUTH_TOKEN",
  "PYPI_TOKEN",
  "HF_TOKEN",
  "ELECTRON_RUN_AS_NODE",
  "NODE_OPTIONS",
  "NODE_EXTRA_CA_CERTS",
  "NODE_PATH",
  "NODE_TLS_REJECT_UNAUTHORIZED",
  "BASH_ENV",
  "ZDOTDIR",
  "GIT_ASKPASS",
  "GIT_SSH_COMMAND",
  "GIT_CONFIG_GLOBAL",
  "GIT_CONFIG_SYSTEM",
  "LD_PRELOAD",
  "LD_LIBRARY_PATH",
  "HTTP_PROXY",
  "HTTPS_PROXY",
  "ALL_PROXY",
  "NO_PROXY",
  "SSL_CERT_FILE",
  "SSL_CERT_DIR",
  "CURL_CA_BUNDLE",
  "REQUESTS_CA_BUNDLE",
  "SSH_AUTH_SOCK",
  "SSH_AGENT_PID",
  "GPG_AGENT_INFO",
  "SECURITYSESSIONID",
]);

const FORBIDDEN_ENV_PREFIXES: ReadonlyArray<string> = [
  "OPENAI_",
  "ANTHROPIC_",
  "CLAUDE_",
  "CODEX_",
  "AWS_",
  "AZURE_",
  "GOOGLE_",
  "GCP_",
  "GCLOUD_",
  "DOCKER_",
  "HUGGING_FACE_",
  "DYLD_",
  "ATUM_",
  "T3_",
  "KEYCHAIN_",
  "HERMES_",
  "MCP_",
];

/**
 * Returns true if `key` is a personal secret, provider/session override, proxy, loader,
 * or host-credential variable that MUST NEVER leak from the host environment into a
 * Company Base inference subprocess.
 */
export function isForbiddenBaseInferenceEnvKey(key: string): boolean {
  const upper = key.toUpperCase();
  if (FORBIDDEN_ENV_EXACT_KEYS.has(upper)) return true;
  for (const prefix of FORBIDDEN_ENV_PREFIXES) {
    if (upper.startsWith(prefix)) return true;
  }
  return false;
}

export interface IsolatedTurnDirectories {
  readonly turnRoot: string;
  readonly homeDir: string;
  readonly codexHomeDir: string;
  readonly claudeConfigDir: string;
  readonly xdgConfigHome: string;
  readonly xdgStateHome: string;
  readonly xdgCacheHome: string;
  readonly tmpDir: string;
  readonly runDir: string;
  readonly workDir: string;
}

/**
 * Allowlist-based subprocess environment builder for Company Base inference.
 * Starts from an empty map (never `{ ...process.env }`), copies only minimal safe OS runtime vars,
 * stamps all synthetic home/XDG/tmp/provider paths strictly inside the per-turn `0o700` directory,
 * and asserts zero forbidden secret/session/host keys or personal-path overlaps.
 */
export function buildIsolatedBaseInferenceEnv(input: {
  readonly hostEnv?: Readonly<Record<string, string | undefined>> | undefined;
  readonly turnDirs: IsolatedTurnDirectories;
  readonly companyId: string;
  readonly epoch: number;
  readonly turnId: string;
  readonly personalRoots?: PersonalRootsReference | undefined;
  readonly extraAllowlistedEnv?: Readonly<Record<string, string>> | undefined;
}): Record<string, string> {
  const hostEnv = input.hostEnv ?? process.env;
  const allowlist =
    hostPlatform() === "win32" ? SAFE_WIN32_HOST_ENV_ALLOWLIST : SAFE_POSIX_HOST_ENV_ALLOWLIST;

  // Verify every isolated path lies strictly inside turnRoot and is disjoint from personal roots.
  const canonicalTurnRoot = canonicalizeCompanyPath(input.turnDirs.turnRoot);
  assertPathDisjointFromPersonalRoots(canonicalTurnRoot, input.personalRoots);

  const isolatedPaths: ReadonlyArray<readonly [string, string]> = [
    ["HOME", input.turnDirs.homeDir],
    ["USERPROFILE", input.turnDirs.homeDir],
    ["TMPDIR", input.turnDirs.tmpDir],
    ["TMP", input.turnDirs.tmpDir],
    ["TEMP", input.turnDirs.tmpDir],
    ["XDG_CONFIG_HOME", input.turnDirs.xdgConfigHome],
    ["XDG_STATE_HOME", input.turnDirs.xdgStateHome],
    ["XDG_CACHE_HOME", input.turnDirs.xdgCacheHome],
    ["XDG_RUNTIME_DIR", input.turnDirs.runDir],
    ["CODEX_HOME", input.turnDirs.codexHomeDir],
    ["CLAUDE_CONFIG_DIR", input.turnDirs.claudeConfigDir],
  ];

  const env: Record<string, string> = {};

  for (const key of allowlist) {
    const rawValue = hostEnv[key];
    if (typeof rawValue === "string" && rawValue.length > 0) {
      env[key] = rawValue;
    }
  }
  if (!env.PATH) {
    env.PATH =
      hostPlatform() === "win32" ? "C:\\Windows\\System32" : "/usr/bin:/bin:/usr/sbin:/sbin";
  }
  env.TERM = "dumb";

  if (input.extraAllowlistedEnv !== undefined) {
    for (const [key, value] of Object.entries(input.extraAllowlistedEnv)) {
      if (ISOLATED_OWNED_ENV_KEYS.has(key.toUpperCase()) || isForbiddenBaseInferenceEnvKey(key)) {
        throw new BaseInferenceProfileError({
          code: "forbidden_env_key",
          reason: `extraAllowlistedEnv cannot set forbidden or isolated-owned key "${key}".`,
        });
      }
      env[key] = value;
    }
  }

  for (const [envKey, targetPath] of isolatedPaths) {
    assertNoSymlinkWithinBoundary(targetPath, canonicalTurnRoot);
    assertPathDisjointFromPersonalRoots(targetPath, input.personalRoots);
    env[envKey] = canonicalizeCompanyPath(targetPath);
  }

  env.ATUM_COMPANY_BASE_ISOLATED = "1";
  env.ATUM_COMPANY_BASE_COMPANY_ID = assertValidCompanyBaseId(input.companyId, "companyId");
  env.ATUM_COMPANY_BASE_EPOCH = String(assertValidCompanyBaseEpoch(input.epoch, "epoch"));
  env.ATUM_COMPANY_BASE_TURN_ID = assertValidCompanyBaseId(input.turnId, "turnId");

  // Final defense-in-depth audit: no leaked forbidden key may exist except our owned isolated keys.
  for (const key of Object.keys(env)) {
    if (ISOLATED_OWNED_ENV_KEYS.has(key)) continue;
    if (isForbiddenBaseInferenceEnvKey(key)) {
      throw new BaseInferenceProfileError({
        code: "forbidden_env_key",
        reason: `Sanitizer invariant violated: forbidden env key "${key}" survived filtering.`,
      });
    }
  }

  return env;
}
